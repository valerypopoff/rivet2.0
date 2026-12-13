import type { PersistWorkflowExecutionRecordingOptions, WorkflowRecordingPageQuery } from './data-backend.js';
import { recordingMemory, type RecordingCapture } from './recording-memory.js';
import { shouldSnapshotWorkflowRecordingDatasets } from './recordings-config.js';
import { getLLMProfileHealthStore } from './storage-backend.js';
import { getWorkflowStorageServices } from './storage-composition.js';

function getRecordingRepository() {
  return getWorkflowStorageServices().getRepository('recordings');
}

/** Expose only direct reads. Writes and filtered history must go through the policies below. */
export async function getWorkflowRecordingReader() {
  const recordings = await getRecordingRepository();
  return {
    listWorkflowRecordingWorkflows: recordings.listWorkflowRecordingWorkflows,
    listWorkflowRunStatisticsCatalog: recordings.listWorkflowRunStatisticsCatalog,
    getWorkflowRunStatistics: recordings.getWorkflowRunStatistics,
    getWorkflowRecordingSummary: recordings.getWorkflowRecordingSummary,
    readWorkflowRecordingArtifact: recordings.readWorkflowRecordingArtifact,
  };
}

export async function listWorkflowRecordingRunsPage(query: WorkflowRecordingPageQuery) {
  // Keep the caller's AbortSignal live, but take ownership of mutable filter data before acquisition.
  const inputFilter = query.inputFilter ? structuredClone(query.inputFilter) : null;
  const captured = { ...query, inputFilter };
  return (await getRecordingRepository()).listWorkflowRecordingRunsPage(captured);
}

export async function deleteWorkflowRecording(recordingId: string): Promise<void> {
  const recordings = await getRecordingRepository();
  await recordings.deleteWorkflowRecording(recordingId);
  // Explicit operator deletion deliberately overrides an active suspension's
  // temporary retention hold. The recording is already gone if the health-store
  // status update is temporarily unavailable, so do not turn a successful delete
  // into a false API failure.
  try {
    await (await getLLMProfileHealthStore()).markRecordingDeleted(recordingId);
  } catch (error) {
    console.error('[llm-profile-health] Failed to mark deleted recording evidence:', error);
  }
}

export async function persistWorkflowExecutionRecording(
  options: PersistWorkflowExecutionRecordingOptions,
  retainedCapture?: RecordingCapture,
): Promise<string | undefined> {
  // Every recording surface, including editor uploads and called-project runs,
  // must honor the same server-side dataset retention policy.
  const permittedOptions = shouldSnapshotWorkflowRecordingDatasets() ? options : { ...options, executedDatasets: [] };
  return await recordingMemory.prepared(
    [
      permittedOptions.recordingSerialized,
      permittedOptions.sourceProject,
      permittedOptions.executedProject,
      permittedOptions.executedAttachedData,
      permittedOptions.executedDatasets,
    ],
    async () => (await getRecordingRepository()).persistWorkflowExecutionRecording(permittedOptions),
    retainedCapture,
  );
}
