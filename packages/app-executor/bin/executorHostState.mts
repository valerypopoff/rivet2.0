import type { IncomingMessage } from 'node:http';
import type { GraphId, Project, RemoteRunRequestId, GraphProcessor } from '@valerypopoff/rivet2-core';
import type { NodeCreateProcessorOptions } from '@valerypopoff/rivet2-node';

export type AppExecutorProcessorOptionsContext = Readonly<{
  graphId: GraphId;
  isWebAppAction: boolean;
  recordSubgraphProjectRuns: boolean;
  llmProfileHealthExecutionCorrelationId?: string;
  project: Project;
  projectPath?: string;
  requestId: RemoteRunRequestId;
}>;

export type AppExecutorHostOptions = Readonly<{
  /** Settles optional host work within the enclosing process retirement budget. */
  onShutdown?: () => Promise<void> | void;
  /** Observes physical settlement; never owns transport terminal delivery or graph retry. */
  onRunSettled?: (input: {
    requestId: RemoteRunRequestId;
    state: 'succeeded' | 'failed' | 'suspicious' | 'unknown';
    durationMs: number;
    cost?: ReturnType<GraphProcessor['getRunCostSnapshot']>;
  }) => Promise<void> | void;
  /** Standalone desktop defaults on; hosts injecting authentication or processor facilities default off. */
  allowLocalProjectBundles?: boolean;
  /** Hosted transports can authenticate upgrades and periodically reauthorize sessions. */
  authorizeClient?: (request: IncomingMessage) => Promise<boolean>;
  /**
   * Adds host-owned processor facilities to every editor run handled by this
   * executor process. Rivet-owned execution identity, graph inputs, debugger,
   * registry, storage snapshot, and event callbacks take precedence over any
   * overlapping values returned here.
   */
  createProcessorOptions?: (
    context: AppExecutorProcessorOptionsContext,
  ) => Partial<NodeCreateProcessorOptions> | Promise<Partial<NodeCreateProcessorOptions>>;
}>;

let hostOptions: AppExecutorHostOptions = {};
let executorModuleLoaded = false;

export function configureAppExecutorHost(options: AppExecutorHostOptions): void {
  hostOptions = options;
}

export function getAppExecutorHostOptions(): AppExecutorHostOptions {
  return hostOptions;
}

export function hasAppExecutorModuleLoaded(): boolean {
  return executorModuleLoaded;
}

export function markAppExecutorModuleLoaded(): void {
  executorModuleLoaded = true;
}
