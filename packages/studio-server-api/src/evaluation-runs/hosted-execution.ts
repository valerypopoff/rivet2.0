import { randomUUID } from 'node:crypto';
import {
  createHostedRuntimeOptions,
  type HostedRuntimeDependencies,
} from '../routes/workflows/hosted-runtime-policy.js';
import { ExecutionSession } from '../routes/workflows/execution-session.js';

import {
  createProcessor,
  deserializeDatasets,
  NodeDatasetProvider,
  type LooseDataValue,
} from '@valerypopoff/rivet2-node';
import {
  assertPortableJson,
  createEvaluationEventCollector,
  EvaluationGraphExecutionError,
  type EvaluationRecordingReference,
  type EvaluationRecordingArtifact,
  type PortableJson,
} from '@valerypopoff/rivet2-evaluations';

import type { RivetStudioLLMProfileHealthStore } from '../llm-profile-health/store.js';
import type { RivetStudioEvaluationStore } from './store.js';
import type { HostedEvaluationGraphRunner } from './hosted-coordinator.js';
import {
  recordingMemory,
  EncodedRecordingCapture,
  type RecordingCapture,
} from '../routes/workflows/recording-memory.js';
import type { ExecutionLease } from '../hosted-execution/supervisor.js';
import { runIsolatedSession } from '../hosted-execution/session.js';

type HostedEvaluationExecutionDependencies = {
  executionLease?: ExecutionLease;
  evaluationStore: Pick<RivetStudioEvaluationStore, 'putRecording'> &
    Partial<Pick<RivetStudioEvaluationStore, 'getRecording'>>;
  llmProfileHealthStore: RivetStudioLLMProfileHealthStore | undefined;
  createSubgraphProjectLoader?: HostedRuntimeDependencies['createSubgraphProjectLoader'];
  createProjectReferenceLoader(): Promise<NonNullable<Parameters<typeof createProcessor>[1]['projectReferenceLoader']>>;
};

function toLooseInputValues(values: Record<string, PortableJson>): Record<string, LooseDataValue> {
  // Evaluation datasets carry raw portable values. Always wrap them, even when
  // a user value happens to look like a Rivet DataValue object.
  return Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { type: 'any', value }]));
}

function toLooseContextValues(values: Record<string, PortableJson>): Record<string, LooseDataValue> {
  // Project context is serialized from actual Rivet DataValues. Preserve that
  // envelope rather than accidentally wrapping it a second time.
  return Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value as LooseDataValue]));
}

function createTemporaryReference(): EvaluationRecordingReference {
  return {
    id: `evaluation-hosted-${randomUUID()}`,
    retention: 'temporary',
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
  };
}

/**
 * Runs an immutable snapshot with exactly the same Node GraphProcessor used by
 * published workflows. The only persistence it owns is the per-graph replay
 * artifact; the coordinator owns durable trial state and quality projection.
 */
export function createHostedEvaluationGraphRunner(
  dependencies: HostedEvaluationExecutionDependencies,
): HostedEvaluationGraphRunner {
  return async ({ project, graphId, inputs, signal, metadata, projectPath, datasetsContents, contextValues }) => {
    const startedAt = Date.now();
    const correlationId = `${metadata.evaluationRunId}:${metadata.caseId}:${metadata.trialIndex}:${metadata.phase}`;
    const captured = createEvaluationEventCollector('full');
    let recorder: RecordingCapture | undefined;
    const reference = createTemporaryReference();
    let persistedReference: EvaluationRecordingReference | undefined;
    let preparedRecording: EvaluationRecordingArtifact | undefined;
    let processor: ReturnType<typeof createProcessor> | undefined;
    let session: ExecutionSession | undefined;

    const persistRecording = async (): Promise<EvaluationRecordingReference | undefined> => {
      if (!recorder || (!(recorder instanceof EncodedRecordingCapture) && recorder.events.length === 0))
        return undefined;
      preparedRecording ??= {
        projectId: project.metadata.id,
        runId: metadata.evaluationRunId,
        trialId: `${metadata.caseId}:${metadata.trialIndex}:${metadata.phase}`,
        reference,
        serialized: recordingMemory.serialize(recorder, [project, datasetsContents]),
        createdAt: new Date().toISOString(),
      };
      // Freeze the bytes and identity before a write. A lost acknowledgement
      // may already have committed; only this exact artifact can be retried.
      for (let attempt = 0; ; attempt++) {
        try {
          await recordingMemory.prepared(
            [],
            () => dependencies.evaluationStore.putRecording(preparedRecording!),
            recorder,
          );
          break;
        } catch (error) {
          const saved = await dependencies.evaluationStore.getRecording?.({
            projectId: preparedRecording.projectId,
            recordingId: reference.id,
          });
          if (saved) {
            if (
              saved.runId !== preparedRecording.runId ||
              saved.trialId !== preparedRecording.trialId ||
              saved.serialized !== preparedRecording.serialized ||
              saved.createdAt !== preparedRecording.createdAt
            ) {
              throw new Error('Evaluation recording content differs from its accepted capture.');
            }
            break;
          }
          if (attempt === 1 || !dependencies.evaluationStore.getRecording) throw error;
        }
      }
      persistedReference = reference;
      return reference;
    };

    try {
      signal?.throwIfAborted();
      const runtime = await createHostedRuntimeOptions(
        {
          abortSignal: signal,
          projectPath,
          datasetProvider: new NodeDatasetProvider(datasetsContents ? deserializeDatasets(datasetsContents) : []),
          workflowEventSource: 'evaluation',
          correlationId,
        },
        {
          createProjectReferenceLoader: dependencies.createProjectReferenceLoader,
          createSubgraphProjectLoader: dependencies.createSubgraphProjectLoader,
          getProfileHealth: async () => dependencies.llmProfileHealthStore,
        },
      );
      const processorOptions = {
        ...runtime,
        graph: graphId,
        inputs: toLooseInputValues(inputs),
        context: toLooseContextValues(contextValues),
        evaluation: metadata,
      };
      let portableOutputs: Record<string, PortableJson>;
      if (dependencies.executionLease) {
        const outcome = await runIsolatedSession({
          reservation: dependencies.executionLease,
          definition: { key: randomUUID(), project, projectPath },
          request: {
            purpose: 'evaluation',
            evaluation: metadata,
            graph: graphId,
            inputs: processorOptions.inputs,
            context: processorOptions.context,
            environment: runtime.executionEnvironment,
            recording: true,
            recordingOptions: {},
            correlationId,
            requestStartedNs: process.hrtime.bigint(),
          },
          runtime,
          signal,
          options: { recording: true },
        });
        recorder = outcome.encodedRecording;
        if (outcome.evaluation) {
          Object.assign(captured.metrics, outcome.evaluation.metrics);
          if (Array.isArray(outcome.evaluation.providerAttempts))
            captured.providerAttempts.push(...outcome.evaluation.providerAttempts);
        }
        if (outcome.failure) throw outcome.failure.error;
        if (!outcome.evaluation) throw new Error('Evaluation execution did not return its outcome.');
        portableOutputs = outcome.evaluation.outputs;
      } else {
        processor = createProcessor(project, processorOptions);
        processor.processor.on('llmCallFinished', captured.llmCallFinished);
        processor.processor.on('llmProfileAttempt', captured.llmProfileAttempt);
        processor.processor.on('toolCallFinished', captured.toolCallFinished);
        session = new ExecutionSession(processor, {
          recording: true,
          recorderOptions: { createCapturePolicy: recordingMemory.createCapturePolicy },
        });
        recorder = session.recorder!;
        const outcome = await session.run();
        recorder = outcome.recorder ?? undefined;
        if (outcome.failure) throw outcome.failure.error;
        portableOutputs = Object.fromEntries(
          Object.entries(outcome.outputs!).map(([key, value]) => {
            assertPortableJson(value.value, `graph output ${key}`);
            return [key, value.value];
          }),
        );
      }
      captured.metrics.durationMs = Date.now() - startedAt;
      await persistRecording().catch(() => {
        console.warn('[hosted-evaluations] Graph completed, but its recording could not be saved.');
      });
      return {
        outputs: portableOutputs,
        metrics: captured.metrics,
        ...(persistedReference === undefined ? {} : { recording: persistedReference }),
        ...(captured.providerAttempts.length === 0 ? {} : { providerAttempts: captured.providerAttempts }),
      };
    } catch (error) {
      captured.metrics.durationMs = Math.max(captured.metrics.durationMs, Date.now() - startedAt);
      await persistRecording().catch(() => {
        console.warn('[hosted-evaluations] Failed graph recording could not be saved.');
      });
      if (signal?.aborted || (error instanceof DOMException && error.name === 'AbortError')) throw error;
      throw new EvaluationGraphExecutionError(error instanceof Error ? error.message : String(error), {
        metrics: captured.metrics,
        ...(persistedReference === undefined ? {} : { recording: persistedReference }),
        ...(captured.providerAttempts.length === 0 ? {} : { providerAttempts: captured.providerAttempts }),
      });
    } finally {
      if (recorder) recordingMemory.discard(recorder);
      if (session?.recorder) recordingMemory.discard(session.recorder);
      // The session owns disposal once constructed, including late failures.
      if (!session) processor?.dispose();
    }
  };
}
