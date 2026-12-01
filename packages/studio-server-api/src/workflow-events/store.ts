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
  type WorkflowEventQueryResult,
  type WorkflowEventFields,
  type WorkflowEventField,
  type WorkflowEventRow,
} from '@valerypopoff/rivet-studio-server-shared/workflow-events-types.js';
import { z } from 'zod';
import { compileEventQuery, eventTimeSql, EventQueryError, parseEventQuery } from './query.js';
import { WORKFLOW_EVENT_READER_LIMIT, WORKFLOW_EVENT_WRITER_LIMIT } from './config.js';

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
  readonly writes = new Admission(WORKFLOW_EVENT_WRITER_LIMIT, 64, 8 * 1024 * 1024);
  readonly reads = new Admission(WORKFLOW_EVENT_READER_LIMIT, 0, 64 * 1024);
  #closed = false;
  constructor(
    readonly writePool: Pool,
    readonly readPool: Pool,
    private readonly retention: number | (() => number),
  ) {}
  get retentionDays(): number {
    return typeof this.retention === 'function' ? this.retention() : this.retention;
  }
  closeAdmission() {
    this.#closed = true;
  }
  #available() {
    if (this.#closed) throw new EventBusyError('Workflow events are draining.');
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
              `INSERT INTO public.workflow_events(event_id,event_name,operation_id,source,project_id,root_project_id,metadata,payload) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb) ON CONFLICT(operation_id) DO NOTHING RETURNING event_id AS "eventId",${eventTimeSql} AS "recordedAt"`,
              values,
            );
            let receipt = result.rows[0];
            if (!receipt) {
              duplicate = true;
              await boundStatement();
              const original = await client.query<{ eventId: string; recordedAt: string; matches: boolean }>(
                `SELECT event_id AS "eventId",${eventTimeSql} AS "recordedAt",(event_name=$2 AND source=$3 AND metadata=$4::jsonb AND payload=$5::jsonb) AS matches FROM public.workflow_events WHERE operation_id=$1`,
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
  async query(input: unknown, signal?: AbortSignal): Promise<WorkflowEventQueryResult> {
    const q = parseEventQuery(input, this.retentionDays);
    const compiled = compileEventQuery(q);
    return this.#read(signal, async (client) => {
      const data = await client.query(compiled.text, compiled.values);
      if (q.mode === 'summary') {
        const totals = q.groupBy?.length ? data.rows.find((row) => row.total) : data.rows[0];
        const candidates = data.rows.filter((row) => !row.total);
        const groups: WorkflowEventQueryResult['groups'] = [];
        let bytes = 0;
        for (const row of candidates) {
          const group = { keys: (q.groupBy ?? []).map((_, i) => row[`g${i}`]), count: row.count };
          const size = Buffer.byteLength(JSON.stringify(group));
          if (groups.length >= 500 || bytes + size > 4 * 1024 * 1024) break;
          bytes += size;
          groups.push(group);
        }
        return {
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
      return {
        queriedAt: new Date().toISOString(),
        rows,
        groups: [],
        truncated: false,
        nextCursor:
          data.rows.length > rows.length && last
            ? Buffer.from(
                JSON.stringify({ hash: compiled.fingerprint, time: last.recordedAt, id: last.eventId }),
              ).toString('base64url')
            : null,
      };
    });
  }
  async fields(input: unknown, signal?: AbortSignal): Promise<WorkflowEventFields> {
    if (!input || typeof input !== 'object' || Array.isArray(input))
      throw new EventQueryError('Invalid field discovery query.');
    const q = parseEventQuery({ ...(input as object), mode: 'events', limit: 32 }, this.retentionDays);
    const result = await this.query(q, signal);
    const fields = new Map<string, { field: WorkflowEventField; types: Set<string> }>();
    const visit = (value: unknown, path: string[]) => {
      if (fields.size >= 256 || path.length > 8) return;
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        for (const [key, child] of Object.entries(value)) visit(child, [...path, key]);
      } else if (path.length && !Array.isArray(value)) {
        const key = JSON.stringify(path),
          item = fields.get(key) ?? { field: { kind: 'data' as const, path }, types: new Set<string>() };
        item.types.add(value === null ? 'null' : typeof value);
        fields.set(key, item);
      }
    };
    for (const row of result.rows) visit(row.data, []);
    return {
      sampled: true,
      fields: [...fields.values()].map((item) => ({ field: item.field, types: [...item.types] })),
      eventNames: [...new Set(result.rows.map((row) => row.eventName))],
      truncated: Boolean(result.nextCursor) || fields.size >= 256,
    };
  }
}
