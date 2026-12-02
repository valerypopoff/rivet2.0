import type { DataValue, ScalarOrArrayDataValue, StringArrayDataValue } from './DataValue.js';
import type { Dataset, DatasetId, DatasetMetadata, DatasetRow } from './Dataset.js';
import type { ChartNode, NodeConnection, NodeId, PortId } from './NodeBase.js';
import type { GraphId, NodeGraph } from './NodeGraph.js';
import type {
  ChatV2CallTraceEvent,
  EvaluationExecutionMetadata,
  GraphExecutionMetadata,
  LLMProfileAttemptTraceEvent,
  LLMChatOutputSnapshotEvent,
  ProcessId,
  ToolCallFinishedEvent,
} from './ProcessContext.js';
import type { Project, ProjectId } from './Project.js';
import type { Settings } from './Settings.js';
import type {
  EventOccurrenceTiming,
  FrozenNodeOutputsByGraph,
  NodeResultOrigin,
  ReplayEventTiming,
} from './GraphProcessor.js';
import type { GraphProgress } from './GraphProgress.js';
import type { StreamingOutputWatchHistorySummary } from './StreamingOutputWatchHistory.js';
import type { RivetWebAppStorage } from './UiGraphWebAppStorage.js';
import type { SubgraphTargetDisplaySnapshot } from './SubgraphProjectTarget.js';
import type { CombinedDataset } from '../utils/index.js';
import type { RootRunCompletion } from './GraphRunOutcome.js';

export type GraphInputs = Record<string, DataValue>;
export type GraphOutputs = Record<string, DataValue>;
export type Inputs = Record<PortId, DataValue | undefined>;
export type Outputs = Record<PortId, DataValue | undefined>;
export type RemoteRunRequestId = string;

export type CodeConsoleLevel = 'debug' | 'error' | 'info' | 'log' | 'warn';

export type CodeConsoleMessage = {
  args: unknown[];
  level: CodeConsoleLevel;
};

type WithExecution<T extends object> = T & { execution: GraphExecutionMetadata } & ReplayEventTiming &
  EventOccurrenceTiming;

export type SerializedProcessEventMap = {
  start: WithExecution<{
    project: Project;
    startGraph: NodeGraph;
    inputs: GraphInputs;
    contextValues: Record<string, DataValue>;
  }>;
  graphStart: WithExecution<{
    graph: NodeGraph;
    inputs: GraphInputs;
    subgraphTargets?: readonly SubgraphTargetDisplaySnapshot[];
  }>;
  graphError: WithExecution<{ graph: NodeGraph; error: Error | string }>;
  webAppStoragePatch: { storagePatch: RivetWebAppStorage };
  graphFinish: WithExecution<{ graph: NodeGraph; outputs: GraphOutputs }>;
  graphOutputsReady: WithExecution<{ graph: NodeGraph; outputs: GraphOutputs }>;
  graphAbort: WithExecution<{ successful: boolean; graph: NodeGraph; error?: Error | string }>;
  nodeStart: WithExecution<{
    node: ChartNode;
    inputs: Inputs;
    inputConnections?: NodeConnection[];
    processId: ProcessId;
    resultOrigin?: NodeResultOrigin;
  }>;
  nodeFinish: WithExecution<{
    node: ChartNode;
    outputs: Outputs;
    processId: ProcessId;
    resultOrigin?: NodeResultOrigin;
    durationMs?: number;
    splitRunDurationMs?: Record<number, number>;
    streamingWatchTerminal?: boolean;
  }>;
  nodeError: WithExecution<{
    node: ChartNode;
    error: Error | string;
    processId: ProcessId;
    /** Display-only outputs retained by a failed non-split invocation. */
    outputs?: Outputs;
    /** Display-only outputs retained by individual failed split invocations. */
    splitOutputs?: Record<number, Outputs>;
    resultOrigin?: NodeResultOrigin;
    durationMs?: number;
    splitRunDurationMs?: Record<number, number>;
  }>;
  nodeExcluded: WithExecution<{
    node: ChartNode;
    processId: ProcessId;
    inputs: Inputs;
    outputs: Outputs;
    reason: string;
    resultOrigin?: NodeResultOrigin;
  }>;
  userInput: WithExecution<{
    node: ChartNode;
    inputStrings: string[];
    inputs: Inputs;
    processId: ProcessId;
    renderingType: 'text' | 'markdown';
    /** See ProcessEvents.userInput.isReplay. */
    isReplay?: true;
  }>;
  partialOutput: WithExecution<{
    node: ChartNode;
    outputs: Outputs;
    index: number;
    processId: ProcessId;
    resultOrigin?: NodeResultOrigin;
  }>;
  progress: WithExecution<{
    node: ChartNode;
    processId: ProcessId;
    progress: GraphProgress;
  }>;
  llmCallFinished: WithExecution<ChatV2CallTraceEvent>;
  llmChatOutputSnapshot: WithExecution<LLMChatOutputSnapshotEvent>;
  llmProfileAttempt: WithExecution<LLMProfileAttemptTraceEvent>;
  toolCallFinished: WithExecution<ToolCallFinishedEvent>;
  nodeOutputsCleared: WithExecution<{ node: ChartNode; processId?: ProcessId }>;
  streamingOutputWatchSummary: WithExecution<{
    watchNode: ChartNode;
    summary: StreamingOutputWatchHistorySummary;
  }>;
  error: { error: Error | string; execution?: GraphExecutionMetadata } & ReplayEventTiming;
  done: { results: GraphOutputs; execution?: GraphExecutionMetadata } & ReplayEventTiming;
  abort: { successful: boolean; error?: string | Error; execution?: GraphExecutionMetadata } & ReplayEventTiming;
  finish: void;
  trace: string;
  /** Replay marker is recording-only; live debuggers may identify the owning root. */
  pause: { isReplay?: true; execution?: GraphExecutionMetadata } | undefined;
  /** Replay marker is recording-only; live debuggers may identify the owning root. */
  resume: { isReplay?: true; execution?: GraphExecutionMetadata } | undefined;
  globalSet: WithExecution<{ id: string; value: ScalarOrArrayDataValue; processId: ProcessId }>;
};

export type ProcessEventMessage = {
  [K in keyof ProcessEventMessageMap]: { message: K; data: ProcessEventMessageMap[K]; requestId?: RemoteRunRequestId };
}[keyof ProcessEventMessageMap];

export type ProcessEventMessageMap = {
  rootRunCompleted: RootRunCompletion;
  codeConsole: CodeConsoleMessage;
  nodeStart: SerializedProcessEventMap['nodeStart'];
  nodeFinish: SerializedProcessEventMap['nodeFinish'];
  nodeError: SerializedProcessEventMap['nodeError'];
  nodeExcluded: SerializedProcessEventMap['nodeExcluded'];
  userInput: SerializedProcessEventMap['userInput'];
  start: SerializedProcessEventMap['start'];
  done: SerializedProcessEventMap['done'];
  abort: SerializedProcessEventMap['abort'];
  graphAbort: SerializedProcessEventMap['graphAbort'];
  graphStart: SerializedProcessEventMap['graphStart'];
  webAppStoragePatch: SerializedProcessEventMap['webAppStoragePatch'];
  graphFinish: SerializedProcessEventMap['graphFinish'];
  graphOutputsReady: SerializedProcessEventMap['graphOutputsReady'];
  partialOutput: SerializedProcessEventMap['partialOutput'];
  progress: SerializedProcessEventMap['progress'];
  llmCallFinished: SerializedProcessEventMap['llmCallFinished'];
  llmChatOutputSnapshot: SerializedProcessEventMap['llmChatOutputSnapshot'];
  llmProfileAttempt: SerializedProcessEventMap['llmProfileAttempt'];
  toolCallFinished: SerializedProcessEventMap['toolCallFinished'];
  nodeOutputsCleared: SerializedProcessEventMap['nodeOutputsCleared'];
  streamingOutputWatchSummary: SerializedProcessEventMap['streamingOutputWatchSummary'];
  error: SerializedProcessEventMap['error'];
  graphError: SerializedProcessEventMap['graphError'];
  trace: string;
  pause: SerializedProcessEventMap['pause'];
  resume: SerializedProcessEventMap['resume'];
};

export type GraphUploadAllowedMessage = {
  message: 'graph-upload-allowed';
  data: undefined;
};

export type DatasetRequestMessage = {
  [K in keyof DatasetRequestMap]: { message: K; data: DatasetRequestPayload<DatasetRequestMap[K]> };
}[keyof DatasetRequestMap];

export type DatasetRequestPayload<T> = {
  requestId: string;
  payload: T;
};

export type DatasetRequestMap = {
  'datasets:get-metadata': { id: DatasetId };
  'datasets:get-for-project': { projectId: ProjectId };
  'datasets:get-data': { id: DatasetId };
  'datasets:put-data': { id: DatasetId; data: Dataset };
  'datasets:put-row': { id: DatasetId; row: DatasetRow };
  'datasets:put-metadata': { metadata: DatasetMetadata };
  'datasets:clear-data': { id: DatasetId };
  'datasets:delete': { id: DatasetId };
  'datasets:knn': { datasetId: DatasetId; k: number; vector: number[] };
  'datasets:export-for-project': { projectId: ProjectId };
};

export type IncomingMessage = ProcessEventMessage | GraphUploadAllowedMessage | DatasetRequestMessage;

export type OutgoingMessageMap = {
  'user-input': { nodeId: NodeId; answers: StringArrayDataValue; requestId?: RemoteRunRequestId };
  'set-dynamic-data': { project: Project; settings: Settings };
  run: {
    requestId: RemoteRunRequestId;
    graphId: GraphId;
    runToNodeIds?: NodeId[];
    preloadData?: Record<NodeId, Outputs>;
    frozenNodeOutputs?: FrozenNodeOutputsByGraph;
    contextValues: Record<string, DataValue>;
    inputs?: GraphInputs;
    projectPath?: string | null;
    /** Local desktop executor only. Hosted executors reject client filesystem bundle paths. */
    projectBundle?: { manifestPath: string; artifactId: string; entryDatasets: CombinedDataset[] };
    useEditorCache?: boolean;
    captureNodeTimings?: boolean;
    /** Hosted editor setting; only the authenticated Node executor uses it. */
    recordSubgraphProjectRuns?: boolean;
    evaluation?: EvaluationExecutionMetadata;
    /**
     * An opaque, host-owned ID that lets a trusted executor join an unhealthy
     * LLM Profile attempt to a recording persisted after this editor run.
     * It is not graph input and is never forwarded to a model provider.
     */
    llmProfileHealthExecutionCorrelationId?: string;
    returnWhenGraphOutputsReady?: boolean;
    webAppStorage?: RivetWebAppStorage;
  };
  abort: { requestId?: RemoteRunRequestId } | undefined;
  pause: { requestId?: RemoteRunRequestId } | undefined;
  resume: { requestId?: RemoteRunRequestId } | undefined;
  preload: { nodeData: Record<NodeId, Outputs>; requestId?: RemoteRunRequestId };
  'datasets:response': { requestId: string; payload: unknown };
};

export type OutgoingMessage = {
  [K in keyof OutgoingMessageMap]: { type: K; data: OutgoingMessageMap[K] };
}[keyof OutgoingMessageMap];
