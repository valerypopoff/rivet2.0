import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import {
  validateWorkflowEventPayload,
  validateWorkflowEventName,
  workflowEventFailure,
  workflowEventOperationId,
  validateWorkflowEventString,
  type WorkflowEventResult,
} from '@valerypopoff/rivet2-core';
import {
  maxSummaryGroups,
  needsOutcomeView,
  isWorkflowEventPathSegment,
  type EventComparisonResult,
  type ComparisonRows,
  type WorkflowEventQuery,
  type WorkflowEventQueryResult,
  type WorkflowEventFields,
  type WorkflowEventField,
  type WorkflowEventRow,
} from '../../../studio-server-shared/workflow-events-types.js';
import { z } from 'zod';
import { compileEventQuery } from './query.js';
import { beginEventRead } from './read-snapshot.js';
import { bindEventVariables } from './variables.js';
import { checkEventRange, EventQueryError, parseEventQueryDefinition } from './query-definition.js';
import type { CombineQuery } from '@valerypopoff/rivet-studio-server-shared/workflow-events-combine.js';
import { eventTimeSql } from './event-time-sql.js';
import { WORKFLOW_EVENT_READER_LIMIT, WORKFLOW_EVENT_WRITER_LIMIT } from './config.js';
import { parseWorkflowEventRunCompletion, WorkflowEventCompletionError } from './completion.js';
import { cursorOutcomeView, decodeOutcomeView, encodeOutcomeView, type OutcomeSnapshot } from './outcome-view.js';
import { analysisResult, compileAnalysis, parseAnalysis } from './analytics.js';

const outcomeSnapshotSql = 'SELECT pg_current_snapshot()::text AS snapshot, pg_postmaster_start_time()::text AS epoch';
const multiQueryTimeoutMs = 5000;

const metadataSchema = z.strictObject({
  rootRunId: z.string().min(1).max(128),
  graphRunId: z.string().min(1).max(128),
  processId: z.string().min(1).max(128),
  splitIndex: z.number().int().min(0),
  projectId: z.string().min(1).max(256),
  rootProjectId: z.string().min(1).max(256),
  graphId: z.string().min(1).max(256),
  nodeId: z.string().min(1).max(256),
  projectName: z.string().max(1024),
  graphName: z.string().max(1024),
  nodeName: z.string().max(1024),
  projectPath: z.string().max(4096).nullable().optional(),
  projectRevision: z.string().max(1024).nullable().optional(),
  correlationId: z.string().max(256).nullable().optional(),
});
const envelope = z.strictObject({
  operationId: z.string().max(1024),
  eventName: z.string(),
  payload: z.string().max(65536),
  metadata: metadataSchema,
});
export class EventBusyError extends Error {
  readonly status = 429;
}

/** Admission is held through actual PG completion, including abandoned reads. */
class Admission {
  active = 0;
  bytes = 0;
  readonly waiting: Array<() => void> = [];
  constructor(
    readonly maximum: number,
    readonly queueSize: number,
    readonly byteLimit: number,
  ) {}
  async run<T>(bytes: number, deadline: number, signal: AbortSignal | undefined, work: () => Promise<T>): Promise<T> {
    signal?.throwIfAborted();
    if (this.bytes + bytes > this.byteLimit || (this.active >= this.maximum && this.waiting.length >= this.queueSize))
      throw new EventBusyError('Workflow events are busy. Try again.');
    this.bytes += bytes;
    let owns = false;
    try {
      if (this.active >= this.maximum)
        await new Promise<void>((resolve, reject) => {
          let timer: ReturnType<typeof setTimeout>;
          const remove = () => {
            const i = this.waiting.indexOf(wake);
            if (i >= 0) this.waiting.splice(i, 1);
            clearTimeout(timer);
            signal?.removeEventListener('abort', abort);
          };
          const wake = () => {
            remove();
            this.active++;
            owns = true;
            resolve();
          };
          const abort = () => {
            remove();
            reject(signal?.reason ?? new EventBusyError('Event admission timed out.'));
          };
          timer = setTimeout(abort, Math.max(0, deadline - Date.now()));
          this.waiting.push(wake);
          signal?.addEventListener('abort', abort, { once: true });
        });
      else {
        this.active++;
        owns = true;
      }
      signal?.throwIfAborted();
      if (Date.now() >= deadline) throw new EventBusyError('Event admission timed out.');
      const result = await work();
      signal?.throwIfAborted();
      return result;
    } finally {
      this.bytes -= bytes;
      if (owns) {
        this.active--;
        this.waiting[0]?.();
      }
    }
  }
}

export class WorkflowEventStore {
  readonly completions = new Admission(1, 32, 1024 * 1024);
  readonly writes = new Admission(WORKFLOW_EVENT_WRITER_LIMIT, 64, 8 * 1024 * 1024);
  readonly reads = new Admission(WORKFLOW_EVENT_READER_LIMIT, 0, 64 * 1024);
  #closed = false;
  constructor(
    readonly writePool: Pool,
    readonly readPool: Pool,
  ) {}
  closeAdmission() {
    this.#closed = true;
  }
  #available() {
    if (this.#closed) throw new EventBusyError('Workflow events are draining.');
  }
  async completeRun(input: unknown, source: string, signal?: AbortSignal): Promise<void> {
    return this.completeRuns([{ completion: input, source }], signal);
  }
  /** One bounded INSERT amortizes completion I/O without changing event admission or writes. */
  async completeRuns(inputs: readonly { completion: unknown; source: string }[], signal?: AbortSignal): Promise<void> {
    this.#available();
    if (!inputs.length || inputs.length > 16) throw new WorkflowEventCompletionError('Invalid completion batch.', 400);
    const entries = inputs.map(({ completion, source }) => ({
      value: parseWorkflowEventRunCompletion(completion),
      source,
    }));
    const bytes = Buffer.byteLength(JSON.stringify(entries));
    const deadline = Date.now() + 3000;
    return this.completions.run(bytes, deadline, signal, () =>
      this.writes.run(bytes, deadline, signal, async () => {
        const client = await this.writePool.connect();
        let discard = false;
        try {
          this.#available();
          const boundStatement = async () => {
            signal?.throwIfAborted();
            const remaining = deadline - Date.now();
            if (remaining <= 0) throw new EventBusyError('Workflow event completion timed out.');
            await client.query("SELECT set_config('statement_timeout',$1,false)", [String(Math.min(2000, remaining))]);
            signal?.throwIfAborted();
            if (Date.now() >= deadline) throw new EventBusyError('Workflow event completion timed out.');
          };
          const parameters: unknown[] = [];
          const tuples = entries.map(({ value, source }) => {
            const offset = parameters.length;
            parameters.push(
              source,
              value.rootProjectId,
              value.rootRunId,
              value.result,
              value.durationMs,
              value.lastRecordedAt,
              JSON.stringify(value.unresolvedOperations),
              value.unresolvedOverflow,
            );
            return `(${Array.from({ length: 8 }, (_, i) => '$' + (offset + i + 1) + (i === 6 ? '::jsonb' : '')).join(',')})`;
          });
          // Do not race dispatched SQL against cancellation: keep its admission
          // until it settles, then check again before starting any follow-up.
          await boundStatement();
          const inserted = await client.query(
            `INSERT INTO workflow_event_run_results(source,root_project_id,root_run_id,result,duration_ms,last_recorded_at,unresolved_operations,unresolved_overflow)
             VALUES ${tuples.join(',')} ON CONFLICT(source,root_project_id,root_run_id) DO NOTHING RETURNING root_run_id`,
            parameters,
          );
          if (inserted.rowCount !== entries.length) {
            await boundStatement();
            const existing = await client.query<{
              source: string;
              root_project_id: string;
              root_run_id: string;
              result: string;
              duration_ms: number | null;
            }>(
              `SELECT source,root_project_id,root_run_id,result,duration_ms FROM workflow_event_run_results
               WHERE (source,root_project_id,root_run_id) IN (
                 SELECT source,project,run FROM jsonb_to_recordset($1::jsonb) AS ids(source text,project text,run text))`,
              [
                JSON.stringify(
                  entries.map(({ source, value }) => ({ source, project: value.rootProjectId, run: value.rootRunId })),
                ),
              ],
            );
            const byKey = new Map(
              existing.rows.map((row) => [JSON.stringify([row.source, row.root_project_id, row.root_run_id]), row]),
            );
            for (const { source, value } of entries) {
              const row = byKey.get(JSON.stringify([source, value.rootProjectId, value.rootRunId]));
              if (!row || row.result !== value.result || row.duration_ms !== value.durationMs)
                throw new WorkflowEventCompletionError('Conflicting workflow event run completion.', 409);
            }
          }
        } catch (error) {
          discard = true;
          throw error;
        } finally {
          client.release(discard);
        }
      }),
    );
  }
  async append(
    input: unknown,
    source: string,
    extra: Record<string, string> = {},
    timeoutMs = 3000,
    signal?: AbortSignal,
  ): Promise<WorkflowEventResult> {
    const deadline = Date.now() + Math.min(3000, Math.max(1, Number.isFinite(timeoutMs) ? timeoutMs : 1));
    let op: string | null = null;
    let dispatched = false;
    let duplicate = false;
    try {
      this.#available();
      signal?.throwIfAborted();
      const event = envelope.parse(input);
      op = event.operationId;
      validateWorkflowEventName(event.eventName);
      if (Buffer.byteLength(event.payload) > 65536) throw new Error('Oversized event');
      validateWorkflowEventPayload(JSON.parse(event.payload));
      const m = event.metadata;
      for (const value of Object.values(m)) if (typeof value === 'string') validateWorkflowEventString(value);
      if (op !== workflowEventOperationId(m)) throw new Error('Invalid operation identity');
      const metadata = JSON.stringify({ ...m, ...extra });
      return await this.writes.run(
        Buffer.byteLength(event.payload) + Buffer.byteLength(metadata),
        deadline,
        signal,
        async () => {
          const client = await this.writePool.connect();
          let discard = false;
          try {
            this.#available();
            signal?.throwIfAborted();
            const boundStatement = async () => {
              signal?.throwIfAborted();
              const remaining = deadline - Date.now();
              if (remaining <= 0) throw new EventBusyError('Event admission timed out.');
              await client.query("SELECT set_config('statement_timeout',$1,false)", [String(remaining)]);
              signal?.throwIfAborted();
              if (Date.now() >= deadline) throw new EventBusyError('Event admission timed out.');
            };
            await boundStatement();
            dispatched = true;
            const values = [
              randomUUID(),
              event.eventName,
              op,
              source,
              m.projectId,
              m.rootProjectId,
              metadata,
              event.payload,
            ];
            const result = await client.query<{ eventId: string; recordedAt: string }>(
              `INSERT INTO workflow_events(event_id,event_name,operation_id,source,project_id,root_project_id,metadata,payload) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb) ON CONFLICT(operation_id) DO NOTHING RETURNING event_id AS "eventId",${eventTimeSql} AS "recordedAt"`,
              values,
            );
            let receipt = result.rows[0];
            if (!receipt) {
              duplicate = true;
              await boundStatement();
              const original = await client.query<{ eventId: string; recordedAt: string; matches: boolean }>(
                `SELECT event_id AS "eventId",${eventTimeSql} AS "recordedAt",(event_name=$2 AND source=$3 AND metadata=$4::jsonb AND payload=$5::jsonb) AS matches FROM workflow_events WHERE operation_id=$1`,
                [op, event.eventName, source, metadata, event.payload],
              );
              const prior = original.rows[0];
              if (!prior)
                return workflowEventFailure(
                  op,
                  'unconfirmed',
                  'The original event receipt is no longer available.',
                  'unknown',
                );
              if (!prior.matches)
                return workflowEventFailure(
                  op,
                  'conflict',
                  'This event operation was already used with different data.',
                );
              receipt = { eventId: prior.eventId, recordedAt: prior.recordedAt };
            }
            return { operationId: op, ...receipt, error: null };
          } catch (error) {
            discard = true;
            throw error;
          } finally {
            client.release(discard);
          }
        },
      );
    } catch (error) {
      const code = (error as { code?: string })?.code;
      const rejected =
        !dispatched || (!duplicate && Boolean(code && code !== '40003' && (/^[234]/.test(code) || code === '57014')));
      return workflowEventFailure(
        op,
        error instanceof EventBusyError ? 'busy' : rejected ? 'rejected' : 'unconfirmed',
        rejected ? 'The event could not be recorded.' : 'The event write was not confirmed.',
        rejected ? 'rejected' : 'unknown',
      );
    }
  }
  async #read<T>(signal: AbortSignal | undefined, work: (client: PoolClient) => Promise<T>): Promise<T> {
    this.#available();
    return this.reads.run(65536, Date.now() + 6000, signal, async () => {
      const client = await this.readPool.connect();
      let discard = false;
      try {
        signal?.throwIfAborted();
        return await work(client);
      } catch (error) {
        discard = true;
        throw error;
      } finally {
        client.release(discard);
      }
    });
  }
  #readAccess(signal?: AbortSignal, verifyAvailable?: () => void) {
    return () => {
      this.#available();
      signal?.throwIfAborted();
      verifyAvailable?.();
    };
  }
  async analyze(input: unknown, signal?: AbortSignal, verifyAvailable?: () => void) {
    const parsed = parseAnalysis(input);
    await bindEventVariables(parsed);
    const query = compileAnalysis(parsed);
    const check = this.#readAccess(signal, verifyAvailable);
    return this.#read(signal, async (client) => {
      check();
      const { rows } = await client.query(query.text, query.values);
      check();
      return analysisResult(rows[0]);
    });
  }
  async combine(input: unknown, signal?: AbortSignal, verifyAvailable?: () => void) {
    const deadline = performance.now() + multiQueryTimeoutMs;
    const { parseCombine } = await import('./combine-definition.js');
    const { readCombine } = await import('./combine-read.js');
    const q = parseCombine(input);
    await bindEventVariables(q);
    const check = this.#readAccess(signal, verifyAvailable);
    return this.#read(signal, (client) => readCombine(client, q, deadline, check));
  }
  async combineFields(input: unknown, signal?: AbortSignal, verifyAvailable?: () => void) {
    const { scopeSchema } = await import('./combine-definition.js');
    const { candidateProbe } = await import('./combine-read.js');
    const parsed = scopeSchema.safeParse(input);
    if (!parsed.success) throw new EventQueryError('Choose a source and a date range for field discovery.');
    const q = parsed.data;
    checkEventRange(q);
    const check = this.#readAccess(signal, verifyAvailable);
    const probe = candidateProbe(q.selector, q.from, q.to, 33);
    let predicate = '';
    if (q.selector.kind === 'node') {
      predicate = "WHERE e.metadata->>'graphId'=$5 AND e.metadata->>'nodeId'=$6";
      probe.values.push(q.selector.graphId, q.selector.nodeId);
    }
    return this.#read(signal, async (client) => {
      check();
      const { rows } = await client.query<{
        eventName: string | null;
        data: Record<string, unknown> | null;
        more: boolean;
      }>(
        `WITH ids AS MATERIALIZED (SELECT ARRAY(${probe.text}) AS picked)
        SELECT found.*,cardinality(picked)>32 AS more FROM ids LEFT JOIN LATERAL
        (SELECT e.event_name AS "eventName",e.payload AS data FROM unnest(picked[1:32]) hit(id)
        CROSS JOIN LATERAL (SELECT event_name,metadata,payload FROM workflow_events WHERE event_id=hit.id LIMIT 1) e ${predicate}) found ON true`,
        probe.values,
      );
      check();
      return describeFields(
        rows.flatMap((r) =>
          r.eventName === null || r.data === null ? [] : [{ eventName: r.eventName, data: r.data }],
        ),
        Boolean(rows[0]?.more),
      );
    });
  }

  async compare(
    sources: (
      | { label: string; query: WorkflowEventQuery }
      | {
          label: string;
          queryId: string;
          rows: ComparisonRows;
          query: CombineQuery;
        }
    )[],
    signal: AbortSignal,
    verifyAvailable: () => void,
  ): Promise<EventComparisonResult> {
    const deadline = performance.now() + multiQueryTimeoutMs;
    const summaries: { index: number; query: WorkflowEventQuery }[] = [];
    const combinations = new Map<string, CombineQuery>();
    for (const [index, source] of sources.entries()) {
      if ('rows' in source) {
        if (!combinations.has(source.queryId)) {
          const { parseCombine } = await import('./combine-definition.js');
          combinations.set(source.queryId, parseCombine(source.query));
        }
      } else summaries.push({ index, query: parseEventQueryDefinition(source.query) });
    }
    await bindEventVariables(...summaries.map((s) => s.query), ...combinations.values());
    const check = this.#readAccess(signal, verifyAvailable);
    return this.#read(signal, async (client) => {
      const read = await beginEventRead(client, deadline, check);
      const snapshot = summaries.some(({ query }) => needsOutcomeView(query))
        ? (await read<OutcomeSnapshot>(outcomeSnapshotSql))[0]
        : undefined;
      const rows: EventComparisonResult['rows'] = [];
      const initialize = (periods: { bucketStart?: string }[]) => {
        if (periods.length > maxSummaryGroups)
          throw new EventQueryError(`More than ${maxSummaryGroups} periods. Use a larger split or shorter range.`);
        if (!periods.length) throw new EventQueryError('No time periods in this range.');
        for (const { bucketStart } of periods) rows.push({ bucketStart, counts: sources.map(() => '0') });
      };
      let excluded = false;
      for (const { index, query } of summaries) {
        // Ungrouped summaries include every bucket, even those with zero matches.
        const sql = compileEventQuery(query, snapshot);
        const groups = await read<{ bucketStart?: string; count: string; excluded: string }>(sql.text, sql.values);
        if (!rows.length) initialize(groups);
        else if (groups.length !== rows.length || groups.some((g, i) => g.bucketStart !== rows[i]!.bucketStart))
          throw new EventQueryError('The summaries returned different time periods.');
        excluded ||= groups[0]!.excluded !== '0';
        groups.forEach(({ count }, i) => (rows[i]!.counts[index] = count));
      }
      // Run joins last. Their planner settings are local to the transaction.
      if (combinations.size) {
        const { readCombinedCounts, combinePlannerSql, comparisonPeriods } = await import('./combine-read.js');
        if (!rows.length) initialize(await comparisonPeriods(read, sources[0]!.query));
        const byPeriod = new Map(rows.map((r) => [r.bucketStart, r]));
        await read(combinePlannerSql);
        for (const [id, q] of combinations) {
          const result = await readCombinedCounts(read, q);
          excluded ||= result.excluded;
          for (const [period, counts] of result.periods) {
            const row = byPeriod.get(period);
            if (!row) throw new EventQueryError('The combined query returned an unexpected time period.');
            sources.forEach((source, i) => {
              if ('rows' in source && source.queryId === id) row.counts[i] = String(counts[source.rows]);
            });
          }
        }
      }
      await read('COMMIT');
      return { labels: sources.map((s) => s.label), rows, excluded };
    });
  }

  async query(input: unknown, signal?: AbortSignal, verifyAvailable?: () => void): Promise<WorkflowEventQueryResult> {
    const q = parseEventQueryDefinition(input);
    await bindEventVariables(q);
    const check = this.#readAccess(signal, verifyAvailable);
    const result = await this.#read(signal, async (client) => {
      check();
      let transaction = false;
      let outcomeView: string | undefined;
      let snapshot: OutcomeSnapshot | undefined;
      try {
        if (needsOutcomeView(q)) {
          try {
            outcomeView = cursorOutcomeView(q);
            if (q.cursor && !outcomeView) throw new Error('Missing outcome view.');
            if (outcomeView) {
              snapshot = decodeOutcomeView(outcomeView, q);
              const epoch = (await client.query<{ epoch: string }>('SELECT pg_postmaster_start_time()::text AS epoch'))
                .rows[0]!.epoch;
              if (snapshot.epoch !== epoch) throw new Error('Database restarted; start a fresh outcome view.');
            } else {
              await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
              transaction = true;
              check();
              snapshot = (await client.query<OutcomeSnapshot>(outcomeSnapshotSql)).rows[0]!;
              outcomeView = encodeOutcomeView(q, snapshot);
            }
          } catch {
            check();
            throw new EventQueryError('Invalid or expired run-result view. Run the query again.');
          }
        }
        check();
        const compiled = compileEventQuery(q, snapshot);
        const data = await client.query(compiled.text, compiled.values);
        check();
        if (q.mode === 'summary') {
          const totals = q.groupBy?.length ? data.rows.find((row) => row.total) : data.rows[0];
          const candidates = data.rows.filter((row) => !row.total);
          const groups: WorkflowEventQueryResult['groups'] = [];
          let bytes = 0;
          for (const row of candidates) {
            const group = {
              ...(q.timeBucket && { bucketStart: row.bucketStart }),
              keys: (q.groupBy ?? []).map((_, i) => row[`g${i}`]),
              count: row.count,
            };
            const size = Buffer.byteLength(JSON.stringify(group));
            if (groups.length >= maxSummaryGroups || bytes + size > 4 * 1024 * 1024) break;
            bytes += size;
            groups.push(group);
          }
          return {
            ...(outcomeView ? { outcomeView } : {}),
            queriedAt: new Date().toISOString(),
            rows: [],
            groups,
            excludedCount: totals?.excluded ?? '0',
            nextCursor: null,
            truncated: candidates.length > groups.length,
          };
        }
        const rows: WorkflowEventRow[] = [];
        let bytes = 0;
        for (const row of data.rows) {
          const size = Buffer.byteLength(JSON.stringify(row));
          if (rows.length >= (q.limit ?? 50) || bytes + size > 4 * 1024 * 1024) break;
          bytes += size;
          rows.push(row as WorkflowEventRow);
        }
        const last = rows.at(-1);
        const nextCursor =
          data.rows.length > rows.length && last
            ? Buffer.from(
                JSON.stringify({
                  hash: compiled.fingerprint,
                  time: last.recordedAt,
                  id: last.eventId,
                  ...(outcomeView ? { outcomeView } : {}),
                }),
              ).toString('base64url')
            : null;
        if (nextCursor && nextCursor.length > 4096)
          throw new EventQueryError('The database is too busy to retain this outcome view. Run the query again.');
        return {
          ...(outcomeView ? { outcomeView } : {}),
          queriedAt: new Date().toISOString(),
          rows,
          groups: [],
          truncated: false,
          nextCursor,
        };
      } finally {
        if (transaction) await client.query('ROLLBACK');
      }
    });
    check();
    return result;
  }
  async fields(input: unknown, signal?: AbortSignal, verifyAvailable?: () => void): Promise<WorkflowEventFields> {
    if (!input || typeof input !== 'object' || Array.isArray(input))
      throw new EventQueryError('Invalid field discovery query.');
    const result = await this.query({ ...(input as object), mode: 'events', limit: 32 }, signal, verifyAvailable);
    return describeFields(result.rows, Boolean(result.nextCursor));
  }
}

function describeFields(rows: Pick<WorkflowEventRow, 'data' | 'eventName'>[], truncated: boolean): WorkflowEventFields {
  const fields = new Map<string, { field: WorkflowEventField; types: Set<string> }>();
  const visit = (value: unknown, path: string[]) => {
    if (Array.isArray(value)) return;
    if (value && typeof value === 'object') {
      if (path.length === 8) return;
      for (const [key, child] of Object.entries(value)) {
        if (isWorkflowEventPathSegment(key)) visit(child, [...path, key]);
      }
      return;
    }
    if (!path.length) return;
    const key = JSON.stringify(path);
    let item = fields.get(key);
    // Limit new paths, but keep observing types for the paths already offered.
    if (!item) {
      if (fields.size >= 256) {
        truncated = true;
        return;
      }
      item = { field: { kind: 'data', path }, types: new Set<string>() };
      fields.set(key, item);
    }
    item.types.add(value === null ? 'null' : typeof value);
  };
  for (const row of rows) visit(row.data, []);
  return {
    sampled: true,
    fields: [...fields.values()].map((item) => ({ field: item.field, types: [...item.types] })),
    eventNames: [...new Set(rows.map((row) => row.eventName))],
    truncated,
  };
}
