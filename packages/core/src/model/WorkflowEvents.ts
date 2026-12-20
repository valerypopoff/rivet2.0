/** Reads are a separate host capability. Each page carries its fixed continuation. */
export type WorkflowEventReader = (
  query: Record<string, unknown>,
  signal: AbortSignal,
) => Promise<{ rows: Record<string, unknown>[]; nextQuery: Record<string, unknown> | null }>;

export type WorkflowEventMetadata = {
  rootRunId: string;
  graphRunId: string;
  processId: string;
  splitIndex: number;
  projectId: string;
  rootProjectId: string;
  graphId: string;
  nodeId: string;
  projectName: string;
  graphName: string;
  nodeName: string;
  /** Historical host context, absent in older senders. Never an access authority. */
  projectPath?: string | null;
  projectRevision?: string | null;
  correlationId?: string | null;
};

export type WorkflowEventResult = {
  operationId: string | null;
  eventId: string | null;
  recordedAt: string | null;
  error: { code: string; message: string; outcome: 'rejected' | 'unknown' } | null;
};

export type EncodedWorkflowEvent = {
  operationId: string;
  eventName: string;
  payload: string;
  metadata: WorkflowEventMetadata;
};

export type WorkflowEventSink = {
  append(
    eventName: unknown,
    data: unknown,
    metadata: WorkflowEventMetadata,
    signal: AbortSignal,
  ): Promise<WorkflowEventResult>;
};
export type WorkflowEventSender = (
  event: EncodedWorkflowEvent,
  remainingMs: number,
  signal?: AbortSignal,
) => Promise<WorkflowEventResult>;

export const WORKFLOW_EVENT_MAX_BYTES = 64 * 1024;
export const WORKFLOW_EVENT_DEADLINE_MS = 3000;
const encoder = new TextEncoder();

export class WorkflowEventValidationError extends Error {}

export function workflowEventOperationId(metadata: WorkflowEventMetadata): string {
  return JSON.stringify([metadata.rootRunId, metadata.graphRunId, metadata.processId, metadata.splitIndex]);
}

export function workflowEventFailure(
  operationId: string | null,
  code: string,
  message: string,
  outcome: 'rejected' | 'unknown' = 'rejected',
): WorkflowEventResult {
  return { operationId, eventId: null, recordedAt: null, error: { code, message, outcome } };
}

export function validateWorkflowEventString(value: string): void {
  if (value.length > WORKFLOW_EVENT_MAX_BYTES || value.includes('\0'))
    throw new WorkflowEventValidationError('Event strings must fit 64 KiB and cannot contain NUL.');
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = value.charCodeAt(++i);
      if (!(next >= 0xdc00 && next <= 0xdfff))
        throw new WorkflowEventValidationError('Event strings require valid Unicode.');
    } else if (c >= 0xdc00 && c <= 0xdfff)
      throw new WorkflowEventValidationError('Event strings require valid Unicode.');
  }
}

export function validateWorkflowEventName(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !value.trim() || value.length > 128)
    throw new WorkflowEventValidationError('Event name must contain 1–128 characters.');
  validateWorkflowEventString(value);
}

function inspectPayload(value: unknown, encode: boolean): string {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new WorkflowEventValidationError('Event data must be a JSON object.');
  const ancestors = new Set<object>();
  let visited = 0;
  let properties = 0;
  let bytes = 0;
  const add = (count: number) => {
    bytes += count;
    if (bytes > WORKFLOW_EVENT_MAX_BYTES) throw new WorkflowEventValidationError('Event data exceeds 64 KiB.');
  };
  const chunks: string[] = [];
  const write = (text: string) => {
    add(encoder.encode(text).length);
    if (encode) chunks.push(text);
  };
  const visit = (item: unknown, depth: number): void => {
    if (++visited > 4096 || depth > 8)
      throw new WorkflowEventValidationError('Event data exceeds its depth or value limit.');
    if (item === null || typeof item === 'boolean') {
      write(String(item));
      return;
    }
    if (typeof item === 'number') {
      if (!Number.isFinite(item) || (Number.isInteger(item) && !Number.isSafeInteger(item)))
        throw new WorkflowEventValidationError('Event numbers must be finite; large integer IDs must be strings.');
      write(String(item));
      return;
    }
    if (typeof item === 'string') {
      validateWorkflowEventString(item);
      write(JSON.stringify(item));
      return;
    }
    if (typeof item !== 'object' || !item)
      throw new WorkflowEventValidationError('Event data must contain only JSON values.');
    if (ancestors.has(item)) throw new WorkflowEventValidationError('Event data cannot contain cycles.');
    const array = Array.isArray(item);
    if (
      !(array
        ? Object.getPrototypeOf(item) === Array.prototype
        : [Object.prototype, null].includes(Object.getPrototypeOf(item)))
    )
      throw new WorkflowEventValidationError('Event data must contain plain JSON objects.');
    if (array && item.length > 4096) throw new WorkflowEventValidationError('Event array exceeds its value limit.');
    ancestors.add(item);
    write(array ? '[' : '{');
    if (array) {
      if (Reflect.ownKeys(item).length !== item.length + 1)
        throw new WorkflowEventValidationError('Event arrays cannot have holes or extra properties.');
      for (let i = 0; i < item.length; i++) {
        const descriptor = Object.getOwnPropertyDescriptor(item, String(i));
        if (!descriptor || !('value' in descriptor))
          throw new WorkflowEventValidationError('Event arrays cannot have holes or accessors.');
        if (i) write(',');
        visit(descriptor.value, depth + 1);
      }
    } else {
      let first = true;
      for (const key of Reflect.ownKeys(item)) {
        if (typeof key !== 'string') throw new WorkflowEventValidationError('Event data cannot contain symbol keys.');
        if (++properties > 256) throw new WorkflowEventValidationError('Event data exceeds 256 properties.');
        validateWorkflowEventString(key);
        const descriptor = Object.getOwnPropertyDescriptor(item, key)!;
        if (!('value' in descriptor) || !descriptor.enumerable)
          throw new WorkflowEventValidationError('Event data requires enumerable value properties.');
        if (!first) write(',');
        first = false;
        write(JSON.stringify(key));
        write(':');
        visit(descriptor.value, depth + 1);
      }
    }
    write(array ? ']' : '}');
    ancestors.delete(item);
  };
  visit(value, 0);
  return chunks.join('');
}

export function encodeWorkflowEventPayload(value: unknown): string {
  return inspectPayload(value, true);
}
export function validateWorkflowEventPayload(value: unknown): void {
  inspectPayload(value, false);
}

/** An invalid acknowledgement cannot establish whether the write committed. */
export function validateWorkflowEventResult(value: unknown, operationId: string): WorkflowEventResult {
  if (value && typeof value === 'object') {
    const result = value as WorkflowEventResult;
    if (result.operationId === operationId) {
      if (
        result.error === null &&
        typeof result.eventId === 'string' &&
        /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(result.eventId) &&
        typeof result.recordedAt === 'string' &&
        /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3,6}Z$/.test(result.recordedAt) &&
        Number.isFinite(Date.parse(result.recordedAt))
      )
        return result;
      if (
        result.eventId === null &&
        result.recordedAt === null &&
        result.error &&
        typeof result.error.code === 'string' &&
        result.error.code.length <= 64 &&
        typeof result.error.message === 'string' &&
        result.error.message.length <= 512 &&
        ['rejected', 'unknown'].includes(result.error.outcome)
      )
        return result;
    }
  }
  return workflowEventFailure(operationId, 'invalid-acknowledgement', 'Event write was not confirmed.', 'unknown');
}

/** Bound producer work before encoding. A timed-out transport retains its slot
 * until it actually settles, so repeatedly timing out cannot grow the RPC queue. */
export function createWorkflowEventSink(send: WorkflowEventSender): WorkflowEventSink {
  let active = 0;
  const waiting = new Set<() => void>();
  return {
    async append(eventName, data, metadata, signal) {
      signal.throwIfAborted();
      const operationId = workflowEventOperationId(metadata);
      const began = Date.now();
      if (active >= 2) {
        if (waiting.size >= 8) return workflowEventFailure(operationId, 'busy', 'Too many simultaneous event writes.');
        const admitted = await new Promise<boolean>((resolve, reject) => {
          const finish = (accepted: boolean) => {
            clearTimeout(timer);
            waiting.delete(wake);
            signal.removeEventListener('abort', aborted);
            resolve(accepted);
          };
          const wake = () => {
            if (active < 2) {
              active++;
              finish(true);
            }
          };
          const aborted = () => {
            clearTimeout(timer);
            waiting.delete(wake);
            reject(signal.reason);
          };
          const timer = setTimeout(() => finish(false), WORKFLOW_EVENT_DEADLINE_MS);
          waiting.add(wake);
          signal.addEventListener('abort', aborted, { once: true });
        });
        if (!admitted) return workflowEventFailure(operationId, 'busy', 'Event write admission timed out.');
      } else active++;
      const release = () => {
        active--;
        for (const wake of waiting) {
          wake();
          if (active >= 2) break;
        }
      };
      let work: Promise<WorkflowEventResult> | undefined;
      let settled = false;
      try {
        signal.throwIfAborted();
        validateWorkflowEventName(eventName);
        const payload = encodeWorkflowEventPayload(data);
        const remaining = WORKFLOW_EVENT_DEADLINE_MS - (Date.now() - began);
        if (remaining <= 0) return workflowEventFailure(operationId, 'busy', 'Event write admission timed out.');
        work = Promise.resolve()
          .then(() => send({ operationId, eventName, payload, metadata }, remaining, signal))
          .then((result) => validateWorkflowEventResult(result, operationId));
        void work.then(
          () => {
            settled = true;
          },
          () => {
            settled = true;
          },
        );
        let timer: ReturnType<typeof setTimeout>;
        let abort: () => void;
        try {
          return await Promise.race([
            work,
            new Promise<WorkflowEventResult>((resolve, reject) => {
              timer = setTimeout(
                () =>
                  resolve(workflowEventFailure(operationId, 'timeout', 'Event write was not confirmed.', 'unknown')),
                remaining,
              );
              abort = () => reject(signal.reason);
              signal.addEventListener('abort', abort, { once: true });
            }),
          ]);
        } finally {
          clearTimeout(timer!);
          signal.removeEventListener('abort', abort!);
        }
      } catch (error) {
        signal.throwIfAborted();
        return error instanceof WorkflowEventValidationError
          ? workflowEventFailure(operationId, 'invalid-event', error.message)
          : workflowEventFailure(
              operationId,
              'unavailable',
              'Event write was not confirmed.',
              work ? 'unknown' : 'rejected',
            );
      } finally {
        if (work && !settled) void work.then(release, release);
        else release();
      }
    },
  };
}
