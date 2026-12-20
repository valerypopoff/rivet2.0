import type {
  DatasetProvider,
  NodeCreateProcessorOptions,
  ProjectReferenceLoader,
  SubgraphProjectLoader,
} from '@valerypopoff/rivet2-node';
import { NodeNativeApi } from '@valerypopoff/rivet2-node';
import { readExecutionEnvironmentVariables } from '../../environment-variable-settings.js';
import type { RivetStudioLLMProfileHealthStore } from '../../llm-profile-health/store.js';
import { ManagedCodeRunner, type ManagedCodeRunnerTelemetry } from '../../runtime-libraries/managed-code-runner.js';
import { getRootPath } from '../../runtime-libraries/manifest.js';
import { readWorkflowEventPage } from '../../workflow-events/node-reader.js';
import { createServerWorkflowEventService } from '../../workflow-events/runtime.js';
import type { HostedRunServices } from '../../hosted-execution/run-services.js';

export type HostedRuntimeDependencies = {
  createProjectReferenceLoader(projectPath: string): Promise<ProjectReferenceLoader>;
  createSubgraphProjectLoader?(): SubgraphProjectLoader;
  getProfileHealth(): Promise<RivetStudioLLMProfileHealthStore | undefined>;
  readEnvironment?: typeof readExecutionEnvironmentVariables;
};
export type HostedRuntimeInput = {
  workflowEventSource?: string;
  definitionKey?: string;
  projectPath: string;
  datasetProvider: DatasetProvider;
  frozenReferences?: { projectReferenceLoader: ProjectReferenceLoader; subgraphProjectLoader: SubgraphProjectLoader };
  abortSignal?: AbortSignal;
  telemetry?: ManagedCodeRunnerTelemetry | null;
  remoteDebugger?: NodeCreateProcessorOptions['remoteDebugger'];
  correlationId?: string;
  childRecording?: Pick<NodeCreateProcessorOptions, 'onSubgraphProjectRun' | 'subgraphRecordingOptions'>;
};

/** One runtime policy for endpoints, web apps, schedules and Evaluations.
 * No mutable processor/options/environment objects are reused between runs. */
export async function createHostedRuntimeOptions(
  input: HostedRuntimeInput,
  dependencies: HostedRuntimeDependencies,
): Promise<HostedRunServices> {
  const signal = input.abortSignal;
  signal?.throwIfAborted();
  const executionEnvironment = { ...(await (dependencies.readEnvironment ?? readExecutionEnvironmentVariables)()) };
  signal?.throwIfAborted();
  const projectReferenceLoader =
    input.frozenReferences?.projectReferenceLoader ??
    (await dependencies.createProjectReferenceLoader(input.projectPath));
  signal?.throwIfAborted();
  const llmProfileHealthStore = await dependencies.getProfileHealth();
  signal?.throwIfAborted();
  const events = createServerWorkflowEventService(
    input.workflowEventSource ?? 'server',
    {
      rootProjectPath: input.projectPath,
      ...(input.correlationId ? { correlationId: input.correlationId } : {}),
      ...(input.definitionKey ? { rootDefinitionKey: input.definitionKey } : {}),
    },
    true,
  );
  return {
    onRootRunCompleted: events.complete,
    workflowEventReader: readWorkflowEventPage,
    workflowEventSink: events.sink,
    appendWorkflowEvent: events.append,
    abortSignal: signal,
    codeRunner: new ManagedCodeRunner(getRootPath(), {
      executionEnvironment,
      ...(input.telemetry ? { telemetry: input.telemetry } : {}),
    }),
    executionEnvironment,
    projectPath: input.projectPath,
    datasetProvider: input.datasetProvider,
    nativeApi: new NodeNativeApi(),
    projectReferenceLoader,
    subgraphProjectLoader:
      input.frozenReferences?.subgraphProjectLoader ?? dependencies.createSubgraphProjectLoader?.(),
    llmProfileHealthStore,
    llmProfileHealthExecutionCorrelationId: input.correlationId,
    remoteDebugger: input.remoteDebugger,
    ...input.childRecording,
  };
}
