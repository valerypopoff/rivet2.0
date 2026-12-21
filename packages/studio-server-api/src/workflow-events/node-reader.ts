import type { WorkflowEventReader } from '@valerypopoff/rivet2-core';
import { recordStudioMetrics } from '../metrics.js';
import { EventQueryError, nodeQuery } from './query-definition.js';
import { getWorkflowEventStore } from './runtime.js';
import { EventBusyError } from './store.js';

/** Only trusted server runtimes receive this capability. The cursor carries the run snapshot. */
export const readWorkflowEventPage: WorkflowEventReader = async (input, signal) => {
  try {
    signal.throwIfAborted();
    const query = nodeQuery(input);
    const store = getWorkflowEventStore();
    const { rows, nextCursor } = await store.query(query, signal, () => {
      if (getWorkflowEventStore() !== store) throw new Error('Workflow event storage changed.');
    });
    recordStudioMetrics((metrics) => metrics.recordWorkflowEventQuery('completed'));
    return { rows, nextQuery: nextCursor ? { ...query, cursor: nextCursor } : null };
  } catch (error) {
    recordStudioMetrics((metrics) => metrics.recordWorkflowEventQuery(signal.aborted ? 'cancelled' : 'failed'));
    signal.throwIfAborted();
    if (error instanceof EventQueryError) throw error;
    if (error instanceof EventBusyError)
      throw new EventQueryError('Workflow events are busy. Wait a moment and try again.', 429);
    if (
      error instanceof Error &&
      (('code' in error && error.code === '57014') || error.message === 'Query read timeout')
    )
      throw new EventQueryError('The event query timed out. Try a shorter time range or more specific filters.', 504);
    throw new EventQueryError(
      'Workflow event storage is unavailable. Retry later or ask the server administrator to check the database.',
      503,
    );
  }
};
