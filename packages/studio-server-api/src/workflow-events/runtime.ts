import { createWorkflowEventSink, workflowEventFailure, type WorkflowEventSender } from '@valerypopoff/rivet2-core';
import { acquireManagedPostgresPool, type ManagedPostgresPoolLease } from '../managed-postgres-pool.js';
import { getManagedWorkflowStorageConfig } from '../routes/workflows/storage-config.js';
import { getManagedDbConnectionConfig } from '../routes/workflows/managed/db.js';
import { isLegacyRestorePaused } from '../legacy-restore/service.js';
import { isReleaseMaintenanceActive } from '../release-maintenance.js';
import { WorkflowEventStore } from './store.js';
import { WORKFLOW_EVENT_READER_LIMIT, WORKFLOW_EVENT_WRITER_LIMIT } from './config.js';
import { recordStudioMetrics } from '../metrics.js';
import { createHttpError } from '../utils/httpError.js';
import { isWorkflowEventRecordingEnabled, readLiveWorkflowEventSettings } from './settings.js';
import {
  createWorkflowEventRunTracker,
  WorkflowEventCompletionQueue,
  type WorkflowEventRunCompletion,
} from '../../../studio-server-shared/workflow-event-completion.js';

let store: WorkflowEventStore | undefined;
let leases: ManagedPostgresPoolLease[] = [];
let draining = false;
let disposing: Promise<void> | undefined;
let acceptedDrain: Promise<void> | undefined;
let completionQueue:
  | WorkflowEventCompletionQueue<{ source: string; completion: WorkflowEventRunCompletion }>
  | undefined;
const reportedCompletions = new Set<string>();
function reportCompletion(reason: 'full' | 'failed' | 'aborted' | 'owner-changed') {
  recordStudioMetrics((metrics) => metrics.recordWorkflowEventCompletion(reason));
  if (reportedCompletions.has(reason)) return;
  reportedCompletions.add(reason);
  console.warn(`[workflow-events] Run completion ${reason}; some event outcomes may be unavailable.`);
}

export function getWorkflowEventStore() {
  if (draining || isLegacyRestorePaused() || isReleaseMaintenanceActive())
    throw createHttpError(503, 'Workflow events are unavailable during maintenance.');
  if (!store) {
    const config = getManagedDbConnectionConfig(getManagedWorkflowStorageConfig());
    const writer = acquireManagedPostgresPool(
      {
        ...config,
        application_name: 'rivet-workflow-events-write',
        connectionTimeoutMillis: 1000,
        statement_timeout: 2000,
        query_timeout: 2500,
      },
      WORKFLOW_EVENT_WRITER_LIMIT,
    );
    try {
      const reader = acquireManagedPostgresPool(
        {
          ...config,
          application_name: 'rivet-workflow-events-read',
          connectionTimeoutMillis: 1000,
          statement_timeout: 5000,
          query_timeout: 6000,
          options: '-c default_transaction_read_only=on -c work_mem=4096',
        },
        WORKFLOW_EVENT_READER_LIMIT,
      );
      leases = [writer, reader];
      store = new WorkflowEventStore(writer.pool, reader.pool, () => readLiveWorkflowEventSettings().retentionDays);
    } catch (error) {
      void writer.release();
      throw error;
    }
  }
  return store;
}

/** Binding is pure: unused workflows do not acquire pools or query storage. */
export function createServerWorkflowEventService(
  source: string,
  extra: Record<string, string> = {},
  trackCompletion = false,
) {
  let owner: WorkflowEventStore | undefined;
  const tracker = trackCompletion
    ? createWorkflowEventRunTracker((completion) => {
        if (acceptedDrain) {
          reportCompletion('aborted');
          return;
        }
        if (!owner || owner !== store) {
          reportCompletion('owner-changed');
          return;
        }
        if (!completionQueue) {
          const target = owner;
          const send = async (
            values: readonly { source: string; completion: WorkflowEventRunCompletion }[],
            signal: AbortSignal,
          ) => {
            if (target !== store || isLegacyRestorePaused() || isReleaseMaintenanceActive()) {
              throw Object.assign(new Error('Workflow event completion is unavailable during maintenance.'), {
                retryable: false,
              });
            }
            await target.completeRuns(values, signal);
            for (let i = 0; i < values.length; i++)
              recordStudioMetrics((metrics) => metrics.recordWorkflowEventCompletion('recorded'));
          };
          completionQueue = new WorkflowEventCompletionQueue(send, reportCompletion, { maximum: 16, delayMs: 50 });
        }
        const value = { source, completion };
        if (completion.unresolvedOperations.length || completion.unresolvedOverflow)
          recordStudioMetrics((metrics) => metrics.recordWorkflowEventCompletion('unconfirmed-receipts'));
        completionQueue.enqueue(value, Buffer.byteLength(JSON.stringify(value)));
      })
    : undefined;
  const append: WorkflowEventSender = async (event, remainingMs, signal) => {
    let result;
    let writeStarted = false;
    try {
      if (draining || isLegacyRestorePaused() || isReleaseMaintenanceActive()) {
        result = workflowEventFailure(
          event.operationId,
          'unavailable',
          'Workflow event recording is unavailable during maintenance.',
        );
      } else if (!isWorkflowEventRecordingEnabled()) {
        result = workflowEventFailure(
          event.operationId,
          'unavailable',
          'Event recording is disabled in Settings → Workflow events.',
        );
      } else {
        const target = getWorkflowEventStore();
        owner = target;
        writeStarted = true;
        result = await target.append(event, source, extra, remainingMs, signal);
      }
    } catch {
      result = workflowEventFailure(
        event?.operationId ?? null,
        'unavailable',
        'Workflow event storage is unavailable.',
        writeStarted ? 'unknown' : 'rejected',
      );
    }
    recordStudioMetrics((metrics) => metrics.recordWorkflowEvent(result.error?.outcome ?? 'recorded'));
    return result;
  };
  const tracked = tracker ? tracker.wrap(append) : append;
  return { append: tracked, sink: createWorkflowEventSink(tracked), complete: tracker?.complete };
}

export function drainWorkflowEvents() {
  draining = true;
}

/** Called after accepted executions finish; retains the pools for inspection. */
export function drainWorkflowEventAcceptedWork(): Promise<void> {
  drainWorkflowEvents();
  return (acceptedDrain ??= completionQueue?.close() ?? Promise.resolve());
}

export function disposeWorkflowEvents() {
  drainWorkflowEvents();
  return (disposing ??= (async () => {
    const timer = completionQueue ? setTimeout(() => completionQueue?.abort(), 2500) : undefined;
    try {
      await drainWorkflowEventAcceptedWork();
    } finally {
      clearTimeout(timer);
    }
    store?.closeAdmission();
    await Promise.all(leases.map((lease) => lease.release()));
    store = undefined;
    leases = [];
  })());
}
