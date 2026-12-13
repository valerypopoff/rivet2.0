import {
  createProcessor,
  type Project,
  type DatasetProvider,
  type LooseDataValue,
  type NodeCreateProcessorOptions,
} from '@valerypopoff/rivet2-node';
import type { ManagedCodeRunnerTelemetry } from '../../runtime-libraries/managed-code-runner.js';
import {
  createHostedRuntimeOptions,
  type HostedRuntimeInput,
  type HostedRuntimeDependencies,
} from './hosted-runtime-policy.js';
import { createExecutionProjectReferenceLoader, createExecutionSubgraphProjectLoader } from './execution-storage.js';
import { getLLMProfileHealthStore } from './storage-backend.js';
import { getWorkflowExecutionRecorderOptions } from './recordings-config.js';
import { enqueueSubgraphProjectRecording } from './subgraph-recordings.js';
import type { HostedRunServices } from '../../hosted-execution/run-services.js';

/** Common server runtime policy. Request transport and durable scheduling are
 * callers; neither may invent alternate credentials, datasets or child loaders. */
export type HostedProcessorInput = {
  workflowEventSource?: string;
  project: Project;
  datasetProvider: DatasetProvider;
  frozenReferences?: HostedRuntimeInput['frozenReferences'];
  projectPath: string;
  inputs: Record<string, LooseDataValue>;
  context: Record<string, LooseDataValue>;
  abortSignal?: AbortSignal;
  recording: boolean;
  correlationId: string;
  remoteDebugger?: NodeCreateProcessorOptions['remoteDebugger'];
  telemetry?: ManagedCodeRunnerTelemetry | null;
  earlyOutputs?: boolean;
  /** Immutable resolved revision identity; absent for callers without a snapshot cache. */
  definitionKey?: string;
  requestStartedNs?: bigint;
  executionScope?: 'published' | 'control';
};
const servingRuntimeDependencies: HostedRuntimeDependencies = {
  createProjectReferenceLoader: createExecutionProjectReferenceLoader,
  createSubgraphProjectLoader: createExecutionSubgraphProjectLoader,
  getProfileHealth: getLLMProfileHealthStore,
};
export async function createServingRuntimeOptions(
  input: HostedRuntimeInput & { recording: boolean },
): Promise<HostedRunServices> {
  const runtime = await createHostedRuntimeOptions(
    {
      ...input,
      childRecording: input.recording
        ? {
            onSubgraphProjectRun: enqueueSubgraphProjectRecording,
            subgraphRecordingOptions: getWorkflowExecutionRecorderOptions(),
          }
        : undefined,
    },
    servingRuntimeDependencies,
  );
  return { ...runtime, ...(input.recording ? { onEncodedSubgraphProjectRun: enqueueSubgraphProjectRecording } : {}) };
}
export async function createHostedProcessor(input: HostedProcessorInput) {
  const runtime = await createServingRuntimeOptions({
    ...input,
    workflowEventSource:
      input.workflowEventSource ?? (input.executionScope === 'published' ? 'published-endpoint' : 'editor-server'),
  });
  return createProcessor(input.project, {
    ...runtime,
    returnWhenGraphOutputsReady: input.earlyOutputs ?? false,
    context: input.context,
    inputs: input.inputs,
  });
}
