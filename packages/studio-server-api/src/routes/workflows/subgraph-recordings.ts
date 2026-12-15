import type { RunEvidenceHandle } from '@valerypopoff/rivet-studio-server-shared/workflow-run-evidence.js';
import {
  deserializeDatasets,
  loadProjectAndAttachedDataFromString,
  type SubgraphProjectRun,
} from '@valerypopoff/rivet2-node';
import { getWorkflowRecordingCreatedAt } from '../../../../studio-server-shared/workflow-recording-time.js';
import { getManagedWorkflowRelativePathFromVirtualPath } from '../../../../studio-server-shared/workflow-types.js';
import { recordStudioMetrics } from '../../metrics.js';
import { reportRecordingFailure, type RecordingDiagnosticContext } from './recording-diagnostics.js';
import { EncodedRecordingCapture, isRecordingMemoryCapacityError, recordingMemory } from './recording-memory.js';
import { enqueueWorkflowExecutionRecordingPersistence } from './recording-persistence.js';
import { isWorkflowRecordingEnabled } from './recordings-config.js';
import {
  beginChildEvidence,
  incompleteChildEvidence,
  rootRunEvidence,
  unavailableRunEvidence,
} from './run-evidence.js';
import { persistWorkflowExecutionRecording } from './recording-storage.js';

export type EncodedSubgraphProjectRun = Omit<SubgraphProjectRun, 'recorder' | 'resolved'> & {
  recorder: EncodedRecordingCapture;
  recordingId: string;
  resolved: Pick<
    SubgraphProjectRun['resolved'],
    'projectContents' | 'datasetsContents' | 'sourceProjectPath' | 'revisionKey'
  >;
};

/** A called project owns its own replay, independently of the caller's run. */
export function enqueueSubgraphProjectRecording(run: SubgraphProjectRun | EncodedSubgraphProjectRun): void {
  const { recorder, graphId, correlationId, status, durationMs, errorMessage } = run;
  const { projectId, version } = run.target;
  const { projectContents, datasetsContents, sourceProjectPath, revisionKey } = run.resolved;
  const root = rootRunEvidence(correlationId);
  if (!root && !isWorkflowRecordingEnabled()) {
    recordingMemory.discard(recorder);
    return;
  }
  const recordingId = 'recordingId' in run ? run.recordingId : String(run.recorder.recordingId);
  const diagnostic: RecordingDiagnosticContext = {
    projectId,
    graphId,
    correlationId,
    recordingId,
    surface: 'subgraph_project',
    runKind: version,
    phase: 'serialization',
  };
  if (!projectContents || !sourceProjectPath) {
    void incompleteChildEvidence(root);
    reportRecordingFailure(new Error('Missing immutable Subgraph snapshot'), diagnostic);
    recordingMemory.discard(recorder);
    return;
  }
  const createdAt =
    run.createdAt ??
    (recorder instanceof EncodedRecordingCapture ? recorder.createdAt : getWorkflowRecordingCreatedAt(recorder.events));
  if (!recordingMemory.retain(recorder, [projectContents, datasetsContents])) {
    recordStudioMetrics((metrics) => metrics.recordWorkflowRecordingPersistenceDrop());
    reportRecordingFailure(undefined, { ...diagnostic, phase: 'admission' });
    void incompleteChildEvidence(root);
    return;
  }
  const accepted = enqueueWorkflowExecutionRecordingPersistence(
    async () => {
      let evidenceHandle: RunEvidenceHandle | undefined;
      try {
        const [executedProject, executedAttachedData] = loadProjectAndAttachedDataFromString(projectContents);
        if (executedProject.metadata.id !== projectId) {
          throw new Error('Subgraph recording project identity changed.');
        }
        const executedDatasets = datasetsContents ? deserializeDatasets(datasetsContents) : [];
        const recordingSerialized = recordingMemory.serialize(recorder, [
          projectContents,
          datasetsContents,
          executedProject,
          executedAttachedData,
          executedDatasets,
        ]);
        if (root) {
          evidenceHandle = await beginChildEvidence(
            root,
            {
              projectId,
              sourceProjectName: executedProject.metadata.title,
              sourceProjectRelativePath:
                getManagedWorkflowRelativePathFromVirtualPath(sourceProjectPath) ?? sourceProjectPath,
              createdAt,
              runKind: version,
              endpointName: `Subgraph: ${executedProject.graphs[graphId]?.metadata?.name ?? graphId}`,
              executionIdentity: {
                surface: 'subgraph_project',
                graphId,
                correlationId,
              },
            },
            recordingId,
          );
          await root.repository!.outcome(evidenceHandle, { state: status, durationMs });
        }
        diagnostic.phase = 'persistence';
        await persistWorkflowExecutionRecording(
          {
            evidenceHandle,
            createdAt,
            sourceProject: executedProject,
            sourceProjectPath,
            executedProject,
            executedAttachedData,
            executedDatasets,
            endpointName: `Subgraph: ${executedProject.graphs[graphId]?.metadata?.name ?? graphId}`,
            recordingSerialized,
            runKind: version,
            status,
            durationMs,
            errorMessage,
            executionIdentity: {
              surface: 'subgraph_project',
              graphId,
              graphName: executedProject.graphs[graphId]?.metadata?.name,
              revisionKey,
              correlationId,
            },
          },
          recorder,
        );
      } catch (error) {
        await incompleteChildEvidence(root);
        await unavailableRunEvidence(
          evidenceHandle,
          isRecordingMemoryCapacityError(error)
            ? 'capacity'
            : diagnostic.phase === 'serialization'
              ? 'serialization_failed'
              : 'persistence_failed',
        );
        throw error;
      }
    },
    diagnostic,
    recordingMemory.retainedBytes(recorder),
    { deferredCapture: 'child', acceptedEvidence: !!root, finalize: () => recordingMemory.discard(recorder) },
  );
  if (!accepted) {
    recordingMemory.discard(recorder);
    if (root) void incompleteChildEvidence(root);
    else reportRecordingFailure(undefined, { ...diagnostic, phase: 'admission' });
  }
}
