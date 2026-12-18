import type { PascalCase } from 'type-fest';
import type { AttachedData } from '../utils/serialization/serializationUtils.js';
import type { AudioProvider } from '../integrations/AudioProvider.js';
import type { DataValue } from '../model/DataValue.js';
import type { DatasetProvider } from '../integrations/DatasetProvider.js';
import type {
  ExternalFunction,
  GraphProcessorConcurrency,
  GraphProcessorExecutionPlanCacheMode,
  GraphProcessorRuntimeCache,
  GraphProcessorRuntimeProfiler,
  GraphProcessorScheduler,
  ProcessEvents,
} from '../model/GraphProcessor.js';
import type { GraphId } from '../model/NodeGraph.js';
import type { Project } from '../model/Project.js';
import type { MCPProvider } from '../integrations/mcp/MCPProvider.js';
import type { NativeApi } from '../native/NativeApi.js';
import type { NodeRegistration } from '../model/NodeRegistration.js';
import type { ProcessContext } from '../model/ProcessContext.js';
import type { RivetEventStreamFilterSpec } from './streaming.js';
import type { Settings } from '../model/Settings.js';
import { globalRivetNodeRegistry } from '../model/Nodes.js';
import { getProcessorEvents, getProcessorSSEStream, getSingleNodeStream } from './streaming.js';
// eslint-disable-next-line import/no-cycle -- GraphProcessor depends on CodeRunner, which exposes the package export surface.
import { GraphProcessor } from '../model/GraphProcessor.js';
import { deserializeProject } from '../utils/serialization/serialization.js';
import { normalizeClassifierProject } from '../model/classifier/migration.js';
import { GptTokenizerTokenizer } from '../integrations/GptTokenizerTokenizer.js';
import type { Tokenizer } from '../integrations/Tokenizer.js';
import { looseDataValuesToDataValues, type LooseDataValue } from './looseDataValue.js';
import type { ProjectReferenceLoader } from '../model/ProjectReferenceLoader.js';
import type { SubgraphProjectLoader } from '../model/SubgraphProjectTarget.js';
import { resolveProcessSettings } from './processSettings.js';
import type { RivetStoredValueStore } from '../model/StoredValueStore.js';
import type { RivetKnowledgeStoreRegistry } from '../integrations/KnowledgeStore.js';
import type { RivetLLMProfileHealthStore } from '../model/chat-v2/llmProfileHealthStore.js';

export type RunGraphOptions = {
  allowUserInput?: ProcessContext['allowUserInput'];
  workflowEventSink?: ProcessContext['workflowEventSink'];
  graph?: string;
  inputs?: Record<string, LooseDataValue>;
  context?: Record<string, LooseDataValue>;
  nativeApi?: NativeApi;
  datasetProvider?: DatasetProvider;
  audioProvider?: AudioProvider;
  mcpProvider?: MCPProvider;
  externalFunctions?: {
    [key: string]: ExternalFunction;
  };
  onUserEvent?: {
    [key: string]: (data: DataValue | undefined) => void;
  };
  abortSignal?: AbortSignal;
  captureNodeTimings?: boolean;
  registry?: NodeRegistration<any, any>;
  includeTrace?: boolean;
  concurrency?: GraphProcessorConcurrency;
  getChatNodeEndpoint?: ProcessContext['getChatNodeEndpoint'];
  onChatV2CallFinished?: ProcessContext['onChatV2CallFinished'];
  onLLMChatOutputSnapshot?: ProcessContext['onLLMChatOutputSnapshot'];
  llmProfileHealthStore?: RivetLLMProfileHealthStore;
  llmProfileHealthExecutionCorrelationId?: ProcessContext['llmProfileHealthExecutionCorrelationId'];
  evaluation?: ProcessContext['evaluation'];
  tokenizer?: Tokenizer;
  codeRunner?: ProcessContext['codeRunner'];
  projectPath?: string;
  projectReferenceLoader?: ProjectReferenceLoader;
  subgraphProjectLoader?: SubgraphProjectLoader;
  onSubgraphProjectRun?: ProcessContext['onSubgraphProjectRun'];
  subgraphRecordingOptions?: ProcessContext['subgraphRecordingOptions'];
  editorExecutionCache?: ProcessContext['editorExecutionCache'];
  storedValueStore?: RivetStoredValueStore;
  knowledgeStores?: RivetKnowledgeStoreRegistry;
  /** Return root graph outputs before managed async branches settle. */
  returnWhenGraphOutputsReady?: boolean;
} & {
  [P in keyof ProcessEvents as `on${PascalCase<P>}`]?: (params: ProcessEvents[P]) => void;
} & Settings &
  Record<string, unknown>;

export type CoreCreateProcessorInternalOptions = {
  cacheLoadedProjects?: boolean;
  executionPlanCacheMode?: GraphProcessorExecutionPlanCacheMode;
  runtimeCache?: GraphProcessorRuntimeCache;
  runtimeProfiler?: GraphProcessorRuntimeProfiler;
  scheduler?: GraphProcessorScheduler;
};

export function coreCreateProcessor(
  project: Project,
  options: RunGraphOptions,
  internalOptions: CoreCreateProcessorInternalOptions = {},
) {
  // Public programmatic callers can provide a Project object directly rather
  // than loading YAML through deserializeProject. Keep the legacy Jev
  // compatibility boundary intact for that route as well.
  normalizeClassifierProject(project);
  const { graph, inputs = {}, context = {} } = options;

  const graphId = graph
    ? graph in project.graphs
      ? graph
      : Object.values(project.graphs).find((g) => g.metadata?.name === graph)?.metadata?.id
    : project.metadata.mainGraphId;

  if (!graphId) {
    throw new Error(`Graph not found, and no main graph specified.`);
  }

  // TODO: Consolidate options into one object
  const processor = new GraphProcessor(
    project,
    graphId as GraphId,
    options.registry ?? globalRivetNodeRegistry,
    options.includeTrace,
    {
      cacheLoadedProjects: internalOptions.cacheLoadedProjects,
      captureNodeTimings: options.captureNodeTimings,
      concurrency: options.concurrency,
      executionPlanCacheMode: internalOptions.executionPlanCacheMode,
      runtimeCache: internalOptions.runtimeCache,
      runtimeProfiler: internalOptions.runtimeProfiler,
      scheduler: internalOptions.scheduler,
    },
  );

  if (options.onStart) {
    processor.on('start', options.onStart);
  }
  if (options.onRootRunCompleted) {
    processor.on('rootRunCompleted', options.onRootRunCompleted);
  }

  if (options.onNodeStart) {
    processor.on('nodeStart', options.onNodeStart);
  }

  if (options.onNodeFinish) {
    processor.on('nodeFinish', options.onNodeFinish);
  }

  if (options.onNodeError) {
    processor.on('nodeError', options.onNodeError);
  }

  if (options.onNodeExcluded) {
    processor.on('nodeExcluded', options.onNodeExcluded);
  }

  if (options.onGraphStart) {
    processor.on('graphStart', options.onGraphStart);
  }

  if (options.onGraphError) {
    processor.on('graphError', options.onGraphError);
  }

  if (options.onGraphFinish) {
    processor.on('graphFinish', options.onGraphFinish);
  }

  if (options.onGraphOutputsReady) {
    processor.on('graphOutputsReady', options.onGraphOutputsReady);
  }

  if (options.onPartialOutput) {
    processor.on('partialOutput', options.onPartialOutput);
  }

  if (options.onProgress) {
    processor.on('progress', options.onProgress);
  }

  if (options.onUserInput) {
    processor.on('userInput', options.onUserInput);
  }

  if (options.onDone) {
    processor.on('done', options.onDone);
  }

  if (options.onAbort) {
    processor.on('abort', options.onAbort);
  }

  if (options.onGraphAbort) {
    processor.on('graphAbort', options.onGraphAbort);
  }

  if (options.onTrace) {
    processor.on('trace', options.onTrace);
  }

  if (options.onNodeOutputsCleared) {
    processor.on('nodeOutputsCleared', options.onNodeOutputsCleared);
  }

  if (options.onStreamingOutputWatchSummary) {
    processor.on('streamingOutputWatchSummary', options.onStreamingOutputWatchSummary);
  }

  if (options.externalFunctions) {
    for (const [name, fn] of Object.entries(options.externalFunctions)) {
      processor.setExternalFunction(name, fn);
    }
  }

  processor.setStoredValueStore(options.storedValueStore);
  processor.setKnowledgeStores(options.knowledgeStores);

  if (options.onUserEvent) {
    for (const [name, fn] of Object.entries(options.onUserEvent)) {
      processor.onUserEvent(name, fn);
    }
  }

  const abortSignal = options.abortSignal;
  let abortSignalAttached = false;
  const abortProcessor = () => {
    abortSignalAttached = false;
    void processor.abort();
  };
  const attachAbortSignal = () => {
    if (!abortSignal || abortSignal.aborted || abortSignalAttached) {
      return;
    }
    abortSignal.addEventListener('abort', abortProcessor, { once: true });
    abortSignalAttached = true;
  };
  const detachAbortSignal = () => {
    if (!abortSignal || !abortSignalAttached) {
      return;
    }
    abortSignal.removeEventListener('abort', abortProcessor);
    abortSignalAttached = false;
  };
  attachAbortSignal();

  const resolvedInputs = looseDataValuesToDataValues(inputs);
  const resolvedContextValues = looseDataValuesToDataValues(context);

  return {
    processor,
    inputs: resolvedInputs,
    contextValues: resolvedContextValues,
    getEvents: (spec: RivetEventStreamFilterSpec) => getProcessorEvents(processor, spec),
    getSSEStream: (spec: RivetEventStreamFilterSpec) => getProcessorSSEStream(processor, spec),
    streamNode: (nodeIdOrTitle: string) => getSingleNodeStream(processor, nodeIdOrTitle),
    dispose() {
      detachAbortSignal();
    },
    async run() {
      abortSignal?.throwIfAborted();
      attachAbortSignal();
      const outputsPromise = processor.processGraph(
        {
          allowUserInput: options.allowUserInput,
          nativeApi: options.nativeApi,
          datasetProvider: options.datasetProvider,
          audioProvider: options.audioProvider,
          mcpProvider: options.mcpProvider,
          codeRunner: options.codeRunner,
          tokenizer: options.tokenizer ?? new GptTokenizerTokenizer(),
          projectPath: options.projectPath,
          projectReferenceLoader: options.projectReferenceLoader,
          subgraphProjectLoader: options.subgraphProjectLoader,
          onSubgraphProjectRun: options.onSubgraphProjectRun,
          workflowEventSink: options.workflowEventSink,
          subgraphRecordingOptions: options.subgraphRecordingOptions,
          editorExecutionCache: options.editorExecutionCache,
          settings: resolveProcessSettings(options),
          getChatNodeEndpoint: options.getChatNodeEndpoint,
          onChatV2CallFinished: options.onChatV2CallFinished,
          onLLMChatOutputSnapshot: options.onLLMChatOutputSnapshot,
          llmProfileHealthStore: options.llmProfileHealthStore,
          llmProfileHealthExecutionCorrelationId: options.llmProfileHealthExecutionCorrelationId,
          evaluation: options.evaluation,
        },
        resolvedInputs,
        resolvedContextValues,
        { returnWhenGraphOutputsReady: options.returnWhenGraphOutputsReady },
      );

      if (abortSignal?.aborted) {
        void processor.abort();
      }

      try {
        return await outputsPromise;
      } finally {
        if (processor.isRunning) {
          void processor
            .waitForRunCompletion()
            .catch(() => undefined)
            .finally(detachAbortSignal);
        } else {
          detachAbortSignal();
        }
      }
    },
  };
}

export async function coreRunGraph(project: Project, options: RunGraphOptions): Promise<Record<string, DataValue>> {
  options.abortSignal?.throwIfAborted();
  const processorInfo = coreCreateProcessor(project, options);
  return processorInfo.run();
}

export function loadProjectFromString(content: string, options: { logErrors?: boolean } = {}): Project {
  const [project] = deserializeProject(content, null, options);
  return project;
}

export function loadProjectAndAttachedDataFromString(content: string): [Project, AttachedData] {
  return deserializeProject(content);
}
