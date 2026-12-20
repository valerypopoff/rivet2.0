import {
  createWorkflowEventSink,
  workflowEventFailure,
  type WorkflowEventResult,
  type WorkflowEventSender,
  type WorkflowEventReader,
} from '@valerypopoff/rivet2-node';
import {
  createWorkflowEventRunTracker,
  WorkflowEventCompletionQueue,
  type WorkflowEventRunCompletion,
} from '../../studio-server-shared/workflow-event-completion.js';

function eventSender(origin: URL, authenticationHeaders: () => Record<string, string>): WorkflowEventSender {
  return async (event, remainingMs, signal) => {
    const response = await fetch(new URL('/internal/workflow-events', origin), {
      method: 'POST',
      headers: {
        ...authenticationHeaders(),
        'content-type': 'application/json',
        'x-rivet-event-timeout-ms': String(remainingMs),
      },
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(remainingMs)]) : AbortSignal.timeout(remainingMs),
      body: JSON.stringify(event),
    });
    if (!response.ok) throw new Error('Event storage did not confirm the write.');
    return (await response.json()) as WorkflowEventResult;
  };
}

/** Portable append adapter; it never creates a global completion owner. */
export function createEditorWorkflowEventSink(origin: URL, authenticationHeaders: () => Record<string, string>) {
  return createWorkflowEventSink(eventSender(origin, authenticationHeaders));
}

/** One configured executor owns its transport; each invocation owns its tracker. */
export function createEditorWorkflowEventClient(origin: URL, authenticationHeaders: () => Record<string, string>) {
  const read: WorkflowEventReader = async (query, signal) => {
    if (closed) throw new Error('Workflow event reader is closed.');
    const response = await fetch(new URL('/internal/workflow-events/query', origin), {
      method: 'POST',
      headers: { ...authenticationHeaders(), 'content-type': 'application/json' },
      signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
      body: JSON.stringify(query),
    });
    if (!response.ok) {
      if (response.status === 413) throw new Error('Workflow event query exceeds 64 KiB.');
      if (response.status === 401 || response.status === 403)
        throw new Error(
          'Rivet Server denied the event query. Ask the administrator to check the executor credentials.',
        );
      if ([400, 429, 503, 504].includes(response.status)) {
        const error = await response.json().catch(() => null);
        signal.throwIfAborted();
        if (typeof error?.message === 'string' && error.message) throw new Error(error.message);
      }
      throw new Error(`Could not read workflow events (HTTP ${response.status}). Check server availability.`);
    }
    return response.json() as ReturnType<WorkflowEventReader>;
  };
  const transport = eventSender(origin, authenticationHeaders);
  let closed = false;
  const sender: WorkflowEventSender = (event, remainingMs, signal) =>
    closed
      ? Promise.resolve(workflowEventFailure(event.operationId, 'unavailable', 'Event recording transport is closed.'))
      : transport(event, remainingMs, signal);
  let completions: WorkflowEventCompletionQueue<WorkflowEventRunCompletion> | undefined;
  let reported = false;
  return {
    createRunService() {
      const tracker = createWorkflowEventRunTracker((completion) => {
        if (closed) return;
        completions ??= new WorkflowEventCompletionQueue(
          async ([value], signal) => {
            const response = await fetch(new URL('/internal/workflow-events/complete', origin), {
              method: 'POST',
              headers: { ...authenticationHeaders(), 'content-type': 'application/json' },
              signal,
              body: JSON.stringify(value),
            });
            if (!response.ok)
              throw Object.assign(new Error('Run completion was not confirmed.'), {
                retryable: response.status >= 500 || response.status === 429,
              });
          },
          () => {
            if (!reported) {
              reported = true;
              console.warn('[workflow-events] Editor run completion unavailable.');
            }
          },
        );
        completions.enqueue(completion, new TextEncoder().encode(JSON.stringify(completion)).length);
      });
      return { read, complete: tracker.complete, sink: createWorkflowEventSink(tracker.wrap(sender)) };
    },
    async close() {
      // Retirement must not wait for analytics retries.
      closed = true;
      completions?.abort();
      await completions?.close();
    },
  };
}
