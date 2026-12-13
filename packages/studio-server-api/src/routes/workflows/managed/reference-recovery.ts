import { Client } from 'pg';
import { randomUUID } from 'node:crypto';
import type {
  WorkflowReferenceRecoveryResponse,
  WorkflowReferenceRecoveryScope,
  WorkflowReferenceRecoverySource,
} from '@valerypopoff/rivet-studio-server-shared/workflow-types.js';
import type { ManagedWorkflowStorageConfig } from '../storage-config.js';
import { getManagedDbConnectionConfig } from './db.js';
import { parseManagedArtifactDescriptor } from './artifact-descriptor.js';
import { MANAGED_WORKFLOW_EXECUTION_INVALIDATION_CHANNEL } from './execution-invalidation.js';
import {
  ReferenceInspectionTimeout,
  ReferenceInspector,
  ReferenceInspectorUnavailable,
  ReferenceWorkerHeapUnavailable,
} from '../reference-inspector.js';
import type { ReferenceInspection } from '../reference-inspection.js';
import { REFERENCE_RECOVERY_LIMITS as limits } from '../reference-recovery-limits.js';
import {
  discoverRecoveryCandidates,
  readRecoveryBindings,
  readRecoveryCatalogIssues,
  repairRecoverySummary,
  tryAcquireRecoverySession,
  type RecoveryQuery,
} from './reference-recovery-queries.js';

/** Process-wide, including old backend owners retiring after configuration replacement. */
export class ReferenceRecoveryAdmission {
  active = false;
  nextStart = -Infinity;
  enter(now: number): 'busy' | 'cooldown' | undefined {
    if (this.active) return 'busy';
    if (now < this.nextStart) return 'cooldown';
    this.active = true;
    this.nextStart = now + limits.startIntervalMs;
    return undefined;
  }
}
const admission = new ReferenceRecoveryAdmission();
type Cached = { value: ReferenceInspection; expires: number; bytes: number };

export function createRecoveryClient(config: Pick<ManagedWorkflowStorageConfig, 'databaseUrl' | 'databaseSslMode'>) {
  const settings = {
    connectionTimeoutMillis: limits.connectMs,
    statement_timeout: limits.statementMs,
    query_timeout: limits.queryMs,
    lock_timeout: limits.lockMs,
    application_name: 'rivet-reference-recovery',
  };
  // pg parses the connection string last. Keep the pass's deadlines and
  // identity authoritative without changing the shared pool's connection URL.
  const url = new URL(config.databaseUrl);
  for (const key of Object.keys(settings)) url.searchParams.delete(key);
  return new Client({ ...getManagedDbConnectionConfig({ ...config, databaseUrl: url.href }), ...settings });
}

export class ManagedReferenceRecovery {
  readonly #config: ManagedWorkflowStorageConfig;
  readonly #cache = new Map<string, Cached>();
  #cacheBytes = 0;
  #active?: { abort: AbortController; done: Promise<unknown> };
  #closed = false;
  #heapUnavailable = false;
  get isAvailable() {
    return !this.#closed && !this.#heapUnavailable;
  }
  constructor(
    config: ManagedWorkflowStorageConfig,
    readonly now: () => number = () => performance.now(),
  ) {
    this.#config = { ...config };
  }

  async run(
    scope: WorkflowReferenceRecoveryScope,
    parentSignal: AbortSignal,
    authorized: () => boolean,
  ): Promise<WorkflowReferenceRecoveryResponse> {
    const result: WorkflowReferenceRecoveryResponse = { scope, status: 'partial', sources: [], repaired: 0 };
    if (!this.isAvailable) return { ...result, status: 'unavailable' };
    parentSignal.throwIfAborted();
    if (!authorized()) throw new Error('Reference inspection is no longer authorized');
    const denied = admission.enter(this.now());
    if (denied)
      return {
        ...result,
        status: denied,
        retryAfterSeconds: Math.max(1, Math.ceil((admission.nextStart - this.now()) / 1000)),
      };
    const abort = new AbortController();
    const signal = AbortSignal.any([parentSignal, abort.signal, AbortSignal.timeout(limits.passMs)]);
    const done = this.#run(scope, signal, authorized, result);
    this.#active = { abort, done };
    try {
      const response = await done;
      // Cancellation or revocation can race the final query and worker shutdown.
      signal.throwIfAborted();
      if (!authorized()) throw new Error('Reference inspection is no longer authorized');
      return response;
    } finally {
      admission.active = false;
      this.#active = undefined;
    }
  }

  async #run(
    scope: WorkflowReferenceRecoveryScope,
    signal: AbortSignal,
    authorized: () => boolean,
    result: WorkflowReferenceRecoveryResponse,
  ): Promise<WorkflowReferenceRecoveryResponse> {
    const client = createRecoveryClient(this.#config);
    // Reserve final metadata checks within the overall deadline. An exhausted
    // parser budget can then return earlier facts without opening a new session.
    const workSignal = AbortSignal.any([signal, AbortSignal.timeout(limits.passMs - 2 * limits.queryMs)]);
    let inspector: ReferenceInspector | undefined;
    let disconnected = false;
    const check = () => {
      signal.throwIfAborted();
      if (disconnected || !authorized()) throw new Error('Reference inspection is unavailable');
    };
    // Cancellation and normal cleanup share one shutdown. Keep the installation
    // lock until the worker and its storage request have retired.
    let closing: Promise<void> | undefined;
    const close = () => (closing ??= shutdown());
    async function shutdown() {
      await inspector?.dispose();
      await client.end().catch(() => undefined);
    }
    const lost = () => {
      disconnected = true;
      void inspector?.dispose();
    };
    client.on('error', lost);
    signal.addEventListener('abort', close, { once: true });
    const query: RecoveryQuery = async (sql, values) => {
      check();
      return (await client.query(sql, values)).rows;
    };
    const attempted: string[] = [];
    let metadataBytes = 0,
      writeBytes = 0,
      storedBytes = 0,
      decodedBytes = 0,
      targetCount = 0,
      issueCount = 0;
    let binding: string | null = null;
    let pendingSource: WorkflowReferenceRecoverySource | undefined;
    try {
      await client.connect();
      if (!(await tryAcquireRecoverySession(query))) return { ...result, status: 'busy', retryAfterSeconds: 60 };
      binding = await readRecoveryBindings(query, scope);
      if (!binding) return { ...result, status: 'changed' };
      for (let round = 0; round < limits.rounds; round++) {
        const candidates = await discoverRecoveryCandidates(
          query,
          scope,
          attempted,
          limits.metadataBytes - metadataBytes,
        );
        result.remaining = candidates.length;
        if (!candidates.length) {
          result.status = result.sources.every((source) => source.complete && !source.truncated)
            ? 'checked'
            : 'partial';
          break;
        }
        let repairedInRound = false;
        for (const row of candidates) {
          check();
          if (workSignal.aborted) break;
          if (
            attempted.length >= limits.revisions ||
            result.sources.length >= limits.revisions ||
            targetCount >= limits.targets ||
            issueCount >= limits.issues
          )
            break;
          attempted.push(row.revision_id);
          metadataBytes += [row.previous ?? '', row.project_id, row.revision_id, row.blob_key].reduce(
            (bytes, value) => bytes + Buffer.byteLength(value),
            0,
          );
          const source: WorkflowReferenceRecoverySource = {
            projectId: row.project_id,
            revisionId: row.revision_id,
            role: scope.kind === 'contributes' ? 'publication' : 'saved',
            analysisVersion: 1,
            targets: [],
            complete: false,
            issues: [],
            truncated: false,
          };
          pendingSource = source;
          let analysis: ReferenceInspection | undefined;
          let cacheHit = false;
          const key = JSON.stringify([row.project_id, row.revision_id, row.blob_key, 1]);
          const cached = this.#cache.get(key);
          if (row.omitted || row.future)
            source.issues.push({ code: row.future ? 'unsupported-format' : 'work-limit', component: 'metadata' });
          else if (cached && cached.expires > this.now()) {
            analysis = cached.value;
            cacheHit = true;
          } else {
            let descriptor;
            try {
              descriptor = parseManagedArtifactDescriptor(row.blob_key);
            } catch {
              source.issues.push({ code: 'invalid-artifact', component: 'artifact' });
            }
            if (!source.issues.length) {
              const reserveStored = descriptor?.storedBytes ?? limits.artifactBytes;
              const reserveDecoded = descriptor?.decodedBytes ?? limits.artifactBytes;
              if (
                reserveStored > limits.artifactBytes ||
                reserveDecoded > limits.artifactBytes ||
                storedBytes + reserveStored > limits.aggregateBytes ||
                decodedBytes + reserveDecoded > limits.aggregateBytes
              ) {
                source.issues.push({ code: 'work-limit', component: 'artifact' });
              } else {
                storedBytes += reserveStored;
                decodedBytes += reserveDecoded;
                if (!inspector) {
                  inspector = new ReferenceInspector(randomUUID());
                  const { databaseUrl: _url, databaseMode: _mode, databaseSslMode: _ssl, ...storage } = this.#config;
                  await inspector.initialize(storage, workSignal);
                }
                check();
                const inspected = await inspector.inspect(
                  { projectId: row.project_id, revisionId: row.revision_id, key: row.blob_key },
                  workSignal,
                );
                analysis = inspected.value;
                if (inspected.storedBytes !== undefined)
                  storedBytes -= Math.max(0, reserveStored - inspected.storedBytes);
                if (inspected.decodedBytes !== undefined)
                  decodedBytes -= Math.max(0, reserveDecoded - inspected.decodedBytes);
              }
            }
          }
          if (analysis) {
            source.targets = analysis.targets.slice(0, limits.targets - targetCount);
            source.issues = analysis.issues.slice(0, limits.issues - issueCount);
            source.complete = analysis.complete;
            source.truncated =
              analysis.truncated ||
              source.targets.length < analysis.targets.length ||
              source.issues.length < analysis.issues.length;
            const canonical = analysis.canonical;
            const cost = Buffer.byteLength(canonical ?? '') + Buffer.byteLength(row.previous ?? '');
            if (canonical && writeBytes + cost <= limits.writeBytes) {
              check();
              writeBytes += cost;
              if (await repairRecoverySummary(query, row, canonical)) {
                result.repaired++;
                repairedInRound = true;
              }
            }
            // Reading a cached failure must not postpone its retry deadline.
            if (!cacheHit) this.#remember(key, analysis);
          }
          const responseSize = () => Buffer.byteLength(JSON.stringify([...result.sources, source]));
          if (responseSize() > limits.responseBytes - 2048) {
            source.truncated = true;
            source.complete = false;
            source.issues = source.issues.slice(
              0,
              Math.max(0, Math.min(limits.issues - issueCount, limits.issuesPerSource) - 1),
            );
            source.issues.push({ code: 'output-limit', component: 'metadata' });
            while (responseSize() > limits.responseBytes - 2048 && source.targets.length)
              source.targets.length = Math.floor(source.targets.length / 2);
            while (responseSize() > limits.responseBytes - 2048 && source.issues.length > 1)
              source.issues.length = Math.ceil(source.issues.length / 2);
          }
          if (responseSize() > limits.responseBytes - 2048) {
            result.remaining = Math.max(1, result.remaining ?? 0);
            break;
          }
          targetCount += source.targets.length;
          issueCount += source.issues.length;
          result.sources.push(source);
          pendingSource = undefined;
          result.remaining = Math.max(0, (result.remaining ?? 0) - 1);
        }
        if (!repairedInRound || scope.kind !== 'contributes' || workSignal.aborted) break;
      }
      check();
      if (!workSignal.aborted && result.sources.length < limits.revisions && issueCount < limits.issues) {
        for (const issue of await readRecoveryCatalogIssues(query, scope)) {
          if (result.sources.length >= limits.revisions || issueCount >= limits.issues) break;
          let source = result.sources.find(
            (s) => s.projectId === issue.project_id && s.revisionId === issue.revision_id,
          );
          if (!source) {
            source = {
              projectId: issue.project_id,
              revisionId: issue.revision_id,
              role: scope.kind === 'contributes' ? 'publication' : 'saved',
              analysisVersion: 1,
              targets: [],
              complete: false,
              issues: [],
              truncated: false,
            };
            result.sources.push(source);
          }
          if (source.issues.length >= limits.issuesPerSource) {
            source.truncated = true;
            continue;
          }
          source.issues.push({
            code: issue.code,
            component: 'metadata',
            ...(issue.target_id ? { targetProjectId: issue.target_id.slice(0, 256) } : {}),
          });
          if (Buffer.byteLength(JSON.stringify(result)) > limits.responseBytes - 1024) {
            source.issues.pop();
            if (!source.issues.length && !source.targets.length)
              result.sources = result.sources.filter((s) => s !== source);
            result.remaining = Math.max(1, result.remaining ?? 0);
            break;
          }
          source.complete = false;
          issueCount++;
          result.status = 'partial';
        }
      }
      if ((await readRecoveryBindings(query, scope)) !== binding) return { ...result, status: 'changed', sources: [] };
      if (result.repaired) {
        await client
          .query('SELECT pg_notify($1,$2)', [
            MANAGED_WORKFLOW_EXECUTION_INVALIDATION_CHANNEL,
            JSON.stringify({ eventType: 'catalog-changed', sourceInstanceId: 'reference-recovery' }),
          ])
          .catch(() => undefined);
      }
      check();
      return result;
    } catch (error) {
      if (error instanceof ReferenceWorkerHeapUnavailable) {
        this.#heapUnavailable = true;
        result.status = 'unavailable';
      }
      if (signal.aborted || !authorized())
        throw signal.reason ?? new Error('Reference inspection is no longer authorized');
      // Only an inspection failure permits a partial result. A failed query,
      // including an unconfirmed write, ends the session without further SQL.
      const inspectionFailed =
        error instanceof ReferenceInspectorUnavailable || (workSignal.aborted && error === workSignal.reason);
      if (disconnected || !binding || !inspectionFailed) return { ...result, sources: [], status: 'unavailable' };
      try {
        if ((await readRecoveryBindings(query, scope)) !== binding)
          return { ...result, sources: [], status: 'changed' };
      } catch {
        return { ...result, sources: [], status: 'unavailable' };
      }
      // A retired/timed-out worker cannot report its own failure. Preserve the
      // current source identity after fresh scope/access checks, without guessing
      // any missing reference or returning raw worker errors.
      if (
        !this.#heapUnavailable &&
        pendingSource &&
        result.sources.length < limits.revisions &&
        issueCount < limits.issues
      ) {
        const source: WorkflowReferenceRecoverySource = {
          ...pendingSource,
          complete: false,
          targets: [],
          issues: [
            {
              code:
                error instanceof ReferenceInspectionTimeout || workSignal.aborted
                  ? 'work-limit'
                  : 'unreadable-artifact',
              component: 'artifact',
            },
          ],
          truncated: false,
        };
        if (Buffer.byteLength(JSON.stringify([...result.sources, source])) <= limits.responseBytes - 2048) {
          result.sources.push(source);
          result.remaining = Math.max(0, (result.remaining ?? 0) - 1);
        }
      }
      return { ...result, status: this.#heapUnavailable ? 'unavailable' : 'partial' };
    } finally {
      signal.removeEventListener('abort', close);
      await close();
      client.off('error', lost);
    }
  }
  #remember(key: string, value: ReferenceInspection) {
    const bytes = Buffer.byteLength(key) + Buffer.byteLength(JSON.stringify(value));
    if (bytes > limits.cacheBytes) return;
    const previous = this.#cache.get(key);
    if (previous) {
      this.#cacheBytes -= previous.bytes;
      this.#cache.delete(key);
    }
    while (this.#cache.size >= limits.cacheEntries || this.#cacheBytes + bytes > limits.cacheBytes) {
      const first = this.#cache.entries().next().value;
      if (!first) break;
      this.#cacheBytes -= first[1].bytes;
      this.#cache.delete(first[0]);
    }
    const transient = value.issues.some((issue) => issue.code === 'unreadable-artifact');
    this.#cache.set(key, { value, bytes, expires: this.now() + (transient ? limits.failureCacheMs : limits.cacheMs) });
    this.#cacheBytes += bytes;
  }
  async dispose() {
    this.#closed = true;
    this.#active?.abort.abort();
    await this.#active?.done.catch(() => undefined);
    this.#cache.clear();
    this.#cacheBytes = 0;
  }
}
