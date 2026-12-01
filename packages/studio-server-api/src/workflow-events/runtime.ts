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

let store: WorkflowEventStore | undefined;
let leases: ManagedPostgresPoolLease[] = [];
let draining = false;
let disposing: Promise<void> | undefined;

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
export function createServerWorkflowEventService(source: string, extra: Record<string, string> = {}) {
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
  return { append, sink: createWorkflowEventSink(append) };
}

export function drainWorkflowEvents() {
  draining = true;
  store?.closeAdmission();
}
export function disposeWorkflowEvents() {
  drainWorkflowEvents();
  return (disposing ??= Promise.all(leases.map((lease) => lease.release())).then(() => {
    store = undefined;
    leases = [];
  }));
}
