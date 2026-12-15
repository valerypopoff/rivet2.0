import { recordStudioMetrics } from '../../metrics.js';
import { reportRecordingFailure, type RecordingDiagnosticContext } from './recording-diagnostics.js';
import { flushEvidenceWork } from './recording-evidence-work.js';
import { recordingMemory } from './recording-memory.js';
import { createWorkflowRecordingQueue, type RecordingQueueAdmission } from './recording-persistence-queue.js';

const persistenceQueue = createWorkflowRecordingQueue();

export function enqueueWorkflowExecutionRecordingPersistence(
  task: () => Promise<void>,
  context?: RecordingDiagnosticContext,
  retainedBytes = 0,
  admission?: RecordingQueueAdmission,
): boolean {
  try {
    return persistenceQueue.enqueuePersistence(task, context, retainedBytes, admission);
  } catch (error) {
    // Callers keep ownership of rejected captures. A closed/stale policy must
    // follow that same path without replacing the already-known graph outcome.
    recordStudioMetrics((metrics) => metrics.recordWorkflowRecordingPersistenceDrop());
    reportRecordingFailure(error, { ...context, phase: 'admission' });
    return false;
  }
}

export function initializeWorkflowRecordingQueuePolicy(): Promise<void> {
  return persistenceQueue.initializeQueuePolicy();
}

/** Called only after the serving storage owner has confirmed its drain/close. */
export function disposeWorkflowRecordingQueuePolicy(): void {
  persistenceQueue.disposeQueuePolicy();
}

export async function flushWorkflowExecutionRecordingPersistence(): Promise<void> {
  await persistenceQueue.flush();
  // Publication can enqueue delivery receipts after the first metadata drain.
  await flushEvidenceWork();
}

/** A process-local queue snapshot; it never performs I/O during a metrics scrape. */
export function getWorkflowExecutionRecordingPersistenceMetrics() {
  return { ...persistenceQueue.getPersistenceMetrics(), memory: recordingMemory.snapshot() };
}
