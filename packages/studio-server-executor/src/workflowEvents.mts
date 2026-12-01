import { createWorkflowEventSink, type WorkflowEventResult } from '@valerypopoff/rivet2-node';

/** Per admitted editor run. The browser never receives these service credentials. */
export function createEditorWorkflowEventSink(origin: URL, authenticationHeaders: () => Record<string, string>) {
  return createWorkflowEventSink(async (event, remainingMs, signal) => {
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
  });
}
