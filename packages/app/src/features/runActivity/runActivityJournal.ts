import { produce } from 'immer';
import {
  AGENT_RESPONSE_TRACE_MAX_MODEL_CALLS,
  AGENT_RESPONSE_TRACE_MAX_PROFILE_ATTEMPTS,
  AGENT_RESPONSE_TRACE_MAX_TOOL_CALLS,
  mergeAgentProfileAttempt,
  mergeAgentModelCall,
  type AgentModelCallTrace,
  type AgentToolCallTrace,
  type ChartNode,
  type GraphExecutionMetadata,
  type GraphId,
  type GraphRunId,
  type NodeGraph,
  type NodeId,
  type PortId,
  type ProcessEvents,
  type ProcessEventMessageMap,
  type ProcessId,
  type ProjectId,
  type GraphProgress,
  type LLMProfileAttemptTraceEvent,
  type RootRunId,
} from '@valerypopoff/rivet2-core';
import { getRecordedNodeTiming, getReplayRecordedAt, type RecordedNodeTiming } from '../../utils/recordedNodeTiming.js';

export type RunActivityRootStatus = 'running' | 'outputs-ready' | 'completed' | 'error' | 'aborted' | 'unavailable';
export type RunActivityGraphStatus = 'unknown' | 'running' | 'completed' | 'error' | 'aborted';
export type RunActivityNodeStatus = 'unknown' | 'waiting' | 'running' | 'completed' | 'error' | 'aborted' | 'excluded';
export type RunActivityResultOrigin = 'executed' | 'preloaded' | 'frozen' | 'editor-cache' | 'unknown';

export type RunActivityNodeKey = string & { readonly __runActivityNodeKey: unique symbol };

export type RunActivityModelCall = AgentModelCallTrace & {
  sequence: number;
};

export type RunActivityToolCall = AgentToolCallTrace & {
  sequence: number;
};

export type RunActivityProfileAttempt = LLMProfileAttemptTraceEvent & {
  sequence: number;
};

export type RunActivityNodeInvocation = {
  key: RunActivityNodeKey;
  sequence: number;
  rootRunId: RootRunId;
  graphRunId: GraphRunId;
  graphId: GraphId;
  nodeId: NodeId;
  processId: ProcessId;
  graphName?: string;
  nodeTitle?: string;
  nodeType?: string;
  status: RunActivityNodeStatus;
  resultOrigin: RunActivityResultOrigin;
  startedAt?: number;
  firstOutputAt?: number;
  latestOutputAt?: number;
  finishedAt?: number;
  /** Authoritative node bounds from replay or delayed Watch evidence, never local delivery time. */
  recordedTiming?: RecordedNodeTiming;
  durationMs?: number;
  splitRunDurationMs?: Record<number, number>;
  errorSummary?: string;
  terminalEventMissing?: boolean;
  exclusionReason?: string;
  waitingForUserInput?: { questionCount: number; renderingType: 'text' | 'markdown' };
  progress?: GraphProgress;
  inputPortIds: PortId[];
  outputPortIds: PortId[];
  splitOutputPortIds: Record<number, PortId[]>;
  splitOutputIndices: number[];
  partialOutputCount: number;
  outputRevision: number;
  outputsAvailable: boolean;
  outputsClearedAt?: number;
  modelCalls: RunActivityModelCall[];
  /** Additive for compatibility with journals persisted before circuit observability. */
  profileAttempts?: RunActivityProfileAttempt[];
  toolCalls: RunActivityToolCall[];
  modelCallCount: number;
  toolCallCount: number;
  omittedModelCallCount: number;
  /** Additive for compatibility with journals persisted before circuit observability. */
  omittedProfileAttemptCount?: number;
  omittedToolCallCount: number;
  /** Compact evidence accounting for a completed Watch Streaming Output node. */
  streamingOutputWatchSummary?: ProcessEvents['streamingOutputWatchSummary']['summary'];
};

export type RunActivityGraphRun = {
  sequence: number;
  rootRunId: RootRunId;
  graphRunId: GraphRunId;
  graphId: GraphId;
  /** Actual runtime owner; older journals may omit it. Never resolve foreign cloned IDs locally. */
  projectId?: ProjectId;
  graphName?: string;
  parentGraphRunId?: GraphRunId;
  executor?: GraphExecutionMetadata['executor'];
  status: RunActivityGraphStatus;
  startedAt?: number;
  finishedAt?: number;
  errorSummary?: string;
  terminalEventMissing?: boolean;
};

export type RunActivityRoot = {
  settledDurationMs?: number;
  sequence: number;
  rootRunId: RootRunId;
  rootGraphId?: GraphId;
  rootGraphName?: string;
  projectId?: ProjectId;
  projectTitle?: string;
  status: RunActivityRootStatus;
  startedAt?: number;
  graphOutputsReadyAt?: number;
  finishedAt?: number;
  /**
   * Original recording timeline, populated only by RecordingPlayer. The
   * ordinary timestamps above remain local receipt timestamps so live runs
   * and replay UI ordering retain their existing behavior.
   */
  recordedTiming?: {
    /** Omitted when a truncated replay has no historical lifecycle start. */
    startedAt?: number;
    latestAt: number;
    graphOutputsReadyAt?: number;
    finishedAt?: number;
  };
  paused: boolean;
  isPartial: boolean;
  terminalErrorSummary?: string;
  graphRunsById: Record<string, RunActivityGraphRun>;
  graphRunOrder: GraphRunId[];
  nodeInvocationsByKey: Record<string, RunActivityNodeInvocation>;
  nodeInvocationOrder: RunActivityNodeKey[];
  omittedNodeInvocationCount: number;
  omittedLegacyEventCount: number;
};

export type RunActivityJournalLimits = {
  completedRootCount: number;
  nodeInvocationsPerRoot: number;
  modelCallsPerInvocation: number;
  profileAttemptsPerInvocation: number;
  toolCallsPerInvocation: number;
};

export type RunActivityJournal = {
  nextSequence: number;
  rootsById: Record<string, RunActivityRoot>;
  rootOrder: RootRunId[];
  activeRootRunIds: RootRunId[];
  latestCompletedRootRunId?: RootRunId;
  /**
   * Exact root-graph terminal events are followed by an unscoped processor
   * done/error/abort event. Keep their confirmations separate so a terminal
   * event from one concurrent root can never settle another active root.
   */
  pendingUnscopedTerminalConfirmations: number;
  /** Bounded exact owners within that count; absent in older snapshots. */
  pendingTerminalRootRunIds?: RootRunId[];
  ignoredLegacyEventCount: number;
  limits: RunActivityJournalLimits;
};

type WithOptionalExecution<T> = T extends { execution: infer TExecution }
  ? Omit<T, 'execution'> & { execution?: TExecution }
  : T;

type ProcessEventName =
  | 'rootRunCompleted'
  | 'start'
  | 'graphStart'
  | 'graphOutputsReady'
  | 'graphFinish'
  | 'graphError'
  | 'graphAbort'
  | 'nodeStart'
  | 'userInput'
  | 'progress'
  | 'partialOutput'
  | 'nodeFinish'
  | 'nodeError'
  | 'nodeExcluded'
  | 'nodeOutputsCleared'
  | 'streamingOutputWatchSummary'
  | 'llmCallFinished'
  | 'llmProfileAttempt'
  | 'toolCallFinished'
  | 'done'
  | 'abort'
  | 'error'
  | 'pause'
  | 'resume';

type RunActivityEventByName = {
  [K in ProcessEventName]: {
    type: K;
    data: K extends 'done' | 'error' | 'abort' | 'pause' | 'resume'
      ? ProcessEventMessageMap[K]
      : WithOptionalExecution<ProcessEvents[K]>;
    /** Supplied by the event boundary so reduction stays deterministic. */
    occurredAt: number;
    resultOrigin?: RunActivityResultOrigin;
  };
};

export type RunActivityEvent = RunActivityEventByName[ProcessEventName];

export const DEFAULT_RUN_ACTIVITY_JOURNAL_LIMITS: RunActivityJournalLimits = {
  completedRootCount: 1,
  nodeInvocationsPerRoot: 2_000,
  modelCallsPerInvocation: AGENT_RESPONSE_TRACE_MAX_MODEL_CALLS,
  profileAttemptsPerInvocation: AGENT_RESPONSE_TRACE_MAX_PROFILE_ATTEMPTS,
  toolCallsPerInvocation: AGENT_RESPONSE_TRACE_MAX_TOOL_CALLS,
};

export function createRunActivityJournal(limits: Partial<RunActivityJournalLimits> = {}): RunActivityJournal {
  return {
    nextSequence: 0,
    rootsById: {},
    rootOrder: [],
    activeRootRunIds: [],
    pendingUnscopedTerminalConfirmations: 0,
    pendingTerminalRootRunIds: [],
    ignoredLegacyEventCount: 0,
    limits: normalizeLimits(limits),
  };
}

/**
 * Selects the root run that represents the editor's current activity surface.
 * A newer active run wins; once no run is active, the newest completed run is
 * retained. Keep this policy outside the drawer so compact runtime surfaces
 * and the full activity view cannot disagree about which run they describe.
 */
export function selectCurrentRunActivityRoot(journal: RunActivityJournal): RunActivityRoot | undefined {
  const newestActive = journal.activeRootRunIds
    .map((rootRunId) => journal.rootsById[rootRunId])
    .filter((root): root is RunActivityRoot => root != null)
    .sort((left, right) => left.sequence - right.sequence)
    .at(-1);

  if (newestActive) return newestActive;
  if (journal.latestCompletedRootRunId != null) return journal.rootsById[journal.latestCompletedRootRunId];
  return undefined;
}

export function reduceRunActivityJournal(journal: RunActivityJournal, event: RunActivityEvent): RunActivityJournal {
  return produce(journal, (draft) => {
    applyEvent(draft, event, event.occurredAt);
  });
}

/**
 * Resolve the duration shown for a root. Replayed recordings use their
 * original elapsed timeline; all ordinary runs continue to use local wall
 * time. An in-progress replay therefore advances only when its next
 * historical event is delivered, never at playback speed.
 */
export function getRunActivityRootDurationMs(root: RunActivityRoot, now: number): number | undefined {
  const recordedTiming = root.recordedTiming;
  if (recordedTiming != null) {
    if (recordedTiming.startedAt == null) return undefined;
    const end = recordedTiming.finishedAt ?? recordedTiming.latestAt;
    return end >= recordedTiming.startedAt ? end - recordedTiming.startedAt : undefined;
  }
  if (root.settledDurationMs !== undefined) return root.settledDurationMs;
  return root.startedAt == null ? undefined : Math.max(0, (root.finishedAt ?? now) - root.startedAt);
}

export function reduceRunActivityEvents(
  journal: RunActivityJournal,
  events: readonly RunActivityEvent[],
): RunActivityJournal {
  return events.reduce(reduceRunActivityJournal, journal);
}

export function createRunActivityNodeKey(identity: {
  rootRunId: RootRunId;
  graphRunId: GraphRunId;
  nodeId: NodeId;
  processId: ProcessId;
}): RunActivityNodeKey {
  return JSON.stringify([
    identity.rootRunId,
    identity.graphRunId,
    identity.nodeId,
    identity.processId,
  ]) as RunActivityNodeKey;
}

function applyEvent(journal: RunActivityJournal, event: RunActivityEvent, occurredAt: number): void {
  switch (event.type) {
    case 'rootRunCompleted': {
      const data = event.data;
      const execution = data.execution;
      if (
        !execution ||
        execution.parentGraphRunId != null ||
        data.durationMs == null ||
        !Number.isFinite(data.durationMs) ||
        data.durationMs < 0
      )
        break;
      const root = journal.rootsById[execution.rootRunId];
      if (
        !root ||
        root.recordedTiming ||
        !isTerminalRootStatus(root.status) ||
        (root.projectId && root.projectId !== execution.projectId) ||
        (root.rootGraphId && root.rootGraphId !== execution.graphId)
      )
        break;
      root.settledDurationMs = data.durationMs;
      break;
    }
    case 'start':
      applyStart(journal, event.data, occurredAt);
      break;
    case 'graphStart':
      applyGraphStart(journal, event.data, occurredAt);
      break;
    case 'graphOutputsReady':
      applyGraphOutputsReady(journal, event.data, occurredAt);
      break;
    case 'graphFinish':
      applyGraphTerminal(journal, event.data, occurredAt, 'completed');
      break;
    case 'graphError':
      applyGraphTerminal(journal, event.data, occurredAt, 'error');
      break;
    case 'graphAbort':
      applyGraphTerminal(journal, event.data, occurredAt, 'aborted');
      break;
    case 'nodeStart':
      applyNodeStart(journal, event.data, occurredAt, event.resultOrigin);
      break;
    case 'userInput':
      applyUserInput(journal, event.data, occurredAt);
      break;
    case 'progress':
      applyProgress(journal, event.data, occurredAt);
      break;
    case 'partialOutput':
      applyPartialOutput(journal, event.data, occurredAt, event.resultOrigin);
      break;
    case 'nodeFinish':
      applyNodeFinish(journal, event.data, occurredAt, event.resultOrigin);
      break;
    case 'nodeError':
      applyNodeError(journal, event.data, occurredAt, event.resultOrigin);
      break;
    case 'nodeExcluded':
      applyNodeExcluded(journal, event.data, occurredAt, event.resultOrigin);
      break;
    case 'nodeOutputsCleared':
      applyNodeOutputsCleared(journal, event.data, occurredAt);
      break;
    case 'streamingOutputWatchSummary':
      applyStreamingOutputWatchSummary(journal, event.data, occurredAt);
      break;
    case 'llmCallFinished':
      applyLlmCallFinished(journal, event.data, occurredAt);
      break;
    case 'llmProfileAttempt':
      applyLlmProfileAttempt(journal, event.data, occurredAt);
      break;
    case 'toolCallFinished':
      applyToolCallFinished(journal, event.data, occurredAt);
      break;
    case 'done':
      applyRootTerminal(
        journal,
        'completed',
        occurredAt,
        undefined,
        getReplayRecordedAt(event.data),
        getEventExecution(event.data),
      );
      break;
    case 'abort':
      applyRootTerminal(
        journal,
        'aborted',
        occurredAt,
        event.data?.error,
        getReplayRecordedAt(event.data),
        getEventExecution(event.data),
      );
      break;
    case 'error':
      applyRootTerminal(
        journal,
        'error',
        occurredAt,
        event.data?.error,
        getReplayRecordedAt(event.data),
        getEventExecution(event.data),
      );
      break;
    case 'pause':
      applyRootPause(journal, true, getEventExecution(event.data));
      break;
    case 'resume':
      applyRootPause(journal, false, getEventExecution(event.data));
      break;
  }

  applyRecordedTimingFromScopedEvent(journal, event);
}

function applyStart(journal: RunActivityJournal, data: RunActivityEventByName['start']['data'], at: number): void {
  const execution = getExactExecution(journal, 'start', data.execution);
  if (execution == null) return;

  const root = ensureRoot(journal, execution, at, data.startGraph, false);
  root.projectId = data.project.metadata.id;
  root.projectTitle = data.project.metadata.title;
  root.rootGraphId = data.startGraph.metadata?.id ?? execution.graphId;
  root.rootGraphName = data.startGraph.metadata?.name ?? root.rootGraphName;
  root.startedAt = minDefined(root.startedAt, at);
  root.isPartial = false;

  // Transport/replay delivery can surface a duplicate start after the exact
  // root terminal event. Enrich the already-recorded root, but never reopen
  // it: that would make a completed run look live without adding it back to
  // the active-root index.
  if (isTerminalRootStatus(root.status)) return;
}

function applyGraphStart(
  journal: RunActivityJournal,
  data: RunActivityEventByName['graphStart']['data'],
  at: number,
): void {
  const execution = getExactExecution(journal, 'graphStart', data.execution);
  if (execution == null) return;

  const root = ensureRoot(journal, execution, at, data.graph);
  const graph = ensureGraphRun(journal, root, execution, data.graph, at);
  if (isTerminalRootStatus(root.status)) {
    markGraphRunTerminalFromRoot(root, graph);
    return;
  }
  if (isTerminalGraphStatus(graph.status) || graph.terminalEventMissing) return;
  graph.status = 'running';
  graph.startedAt = minDefined(graph.startedAt, at);
}

function applyGraphOutputsReady(
  journal: RunActivityJournal,
  data: RunActivityEventByName['graphOutputsReady']['data'],
  at: number,
): void {
  const execution = getExactExecution(journal, 'graphOutputsReady', data.execution);
  if (execution == null) return;

  const root = ensureRoot(journal, execution, at, data.graph);
  const graph = ensureGraphRun(journal, root, execution, data.graph, at);
  if (isTerminalRootStatus(root.status)) {
    markGraphRunTerminalFromRoot(root, graph);
    return;
  }
  if (execution.parentGraphRunId == null) {
    root.graphOutputsReadyAt ??= at;
    if (!isTerminalRootStatus(root.status)) root.status = 'outputs-ready';
  }
}

function applyGraphTerminal(
  journal: RunActivityJournal,
  data:
    | RunActivityEventByName['graphFinish']['data']
    | RunActivityEventByName['graphError']['data']
    | RunActivityEventByName['graphAbort']['data'],
  at: number,
  status: 'completed' | 'error' | 'aborted',
): void {
  const execution = getExactExecution(journal, `graph-${status}`, data.execution);
  if (execution == null) return;

  const root = ensureRoot(journal, execution, at, data.graph);
  const graph = ensureGraphRun(journal, root, execution, data.graph, at);
  graph.status = status;
  graph.finishedAt = at;
  graph.terminalEventMissing = undefined;
  const error = 'error' in data ? data.error : undefined;
  if (error != null) graph.errorSummary = serializeErrorMessage(error);

  if (execution.parentGraphRunId == null) {
    const previousStatus = root.status;
    finishRoot(journal, root, status, at, error);
    // Abort is announced before cleanup; a later graphError/graphFinish has
    // its own processor confirmation even if the journal is already terminal.
    if (!isTerminalRootStatus(previousStatus) || previousStatus !== status) {
      journal.pendingUnscopedTerminalConfirmations = (journal.pendingUnscopedTerminalConfirmations ?? 0) + 1;
      const owners = (journal.pendingTerminalRootRunIds ??= []);
      owners.push(execution.rootRunId);
      // Preserve the count for legacy confirmations beyond the identity window.
      if (owners.length > 32) owners.shift();
    }
  }
}

function applyNodeStart(
  journal: RunActivityJournal,
  data: RunActivityEventByName['nodeStart']['data'],
  at: number,
  resultOrigin: RunActivityResultOrigin | undefined,
): void {
  const invocation = getOrCreateNodeInvocation(journal, 'nodeStart', data, at, resultOrigin);
  if (invocation == null) return;

  if (isTerminalNodeStatus(invocation.status) || invocation.terminalEventMissing) return;
  invocation.status = 'running';
  invocation.startedAt = minDefined(invocation.startedAt, at);
  mergeRecordedNodeTiming(invocation, getRecordedNodeTiming(data, 'start'));
  invocation.inputPortIds = mergePortIds(invocation.inputPortIds, Object.keys(data.inputs) as PortId[]);
  invocation.waitingForUserInput = undefined;
}

function applyUserInput(
  journal: RunActivityJournal,
  data: RunActivityEventByName['userInput']['data'],
  at: number,
): void {
  const invocation = getOrCreateNodeInvocation(journal, 'userInput', data, at, 'executed');
  if (invocation == null) return;
  if (isTerminalNodeStatus(invocation.status) || invocation.terminalEventMissing) return;

  invocation.status = 'waiting';
  invocation.inputPortIds = mergePortIds(invocation.inputPortIds, Object.keys(data.inputs) as PortId[]);
  invocation.waitingForUserInput = {
    questionCount: data.inputStrings.length,
    renderingType: data.renderingType,
  };
}

function applyProgress(
  journal: RunActivityJournal,
  data: RunActivityEventByName['progress']['data'],
  at: number,
): void {
  const invocation = getOrCreateNodeInvocation(journal, 'progress', data, at, 'executed');
  if (invocation == null) return;

  if (isTerminalNodeStatus(invocation.status) || invocation.terminalEventMissing) return;
  invocation.status = invocation.status === 'unknown' ? 'running' : invocation.status;
  invocation.progress = data.progress;
}

function applyPartialOutput(
  journal: RunActivityJournal,
  data: RunActivityEventByName['partialOutput']['data'],
  at: number,
  resultOrigin: RunActivityResultOrigin | undefined,
): void {
  const invocation = getOrCreateNodeInvocation(journal, 'partialOutput', data, at, resultOrigin);
  if (invocation == null) return;

  if (isTerminalNodeStatus(invocation.status) || invocation.terminalEventMissing) return;
  if (invocation.status === 'unknown') invocation.status = 'running';
  invocation.firstOutputAt ??= at;
  invocation.latestOutputAt = at;
  invocation.partialOutputCount += 1;
  invocation.outputRevision += 1;
  invocation.outputsAvailable = true;
  invocation.outputsClearedAt = undefined;

  const outputPortIds = Object.keys(data.outputs) as PortId[];
  if (data.node.isSplitRun) {
    invocation.splitOutputPortIds[data.index] = mergePortIds(
      invocation.splitOutputPortIds[data.index] ?? [],
      outputPortIds,
    );
    if (!invocation.splitOutputIndices.includes(data.index)) {
      invocation.splitOutputIndices.push(data.index);
      invocation.splitOutputIndices.sort((a, b) => a - b);
    }
  } else {
    invocation.outputPortIds = mergePortIds(invocation.outputPortIds, outputPortIds);
  }
}

function applyNodeFinish(
  journal: RunActivityJournal,
  data: RunActivityEventByName['nodeFinish']['data'],
  at: number,
  resultOrigin: RunActivityResultOrigin | undefined,
): void {
  const invocation = getOrCreateNodeInvocation(journal, 'nodeFinish', data, at, resultOrigin);
  if (invocation == null) return;

  invocation.status = 'completed';
  invocation.waitingForUserInput = undefined;
  invocation.progress = undefined;
  invocation.finishedAt = at;
  invocation.terminalEventMissing = undefined;
  mergeRecordedNodeTiming(invocation, getRecordedNodeTiming(data, 'terminal'));
  invocation.durationMs = resolveNodeDuration(data.durationMs, invocation, at);
  invocation.splitRunDurationMs = data.splitRunDurationMs;
  invocation.latestOutputAt = at;
  invocation.firstOutputAt ??= at;
  invocation.outputRevision += 1;
  invocation.outputsAvailable = true;
  invocation.outputsClearedAt = undefined;
  invocation.outputPortIds = mergePortIds(invocation.outputPortIds, Object.keys(data.outputs) as PortId[]);
}

function applyNodeError(
  journal: RunActivityJournal,
  data: RunActivityEventByName['nodeError']['data'],
  at: number,
  resultOrigin: RunActivityResultOrigin | undefined,
): void {
  const invocation = getOrCreateNodeInvocation(journal, 'nodeError', data, at, resultOrigin);
  if (invocation == null) return;

  invocation.status = 'error';
  invocation.waitingForUserInput = undefined;
  invocation.progress = undefined;
  invocation.finishedAt = at;
  invocation.terminalEventMissing = undefined;
  mergeRecordedNodeTiming(invocation, getRecordedNodeTiming(data, 'terminal'));
  invocation.durationMs = resolveNodeDuration(data.durationMs, invocation, at);
  invocation.splitRunDurationMs = data.splitRunDurationMs;
  invocation.errorSummary = serializeErrorMessage(data.error);

  // A terminal error can carry display-only evidence (for example an LLM
  // request body or attempt history). Preserve only its port metadata here;
  // the actual values remain in the node-run store selected by this journal.
  if (data.outputs !== undefined || data.splitOutputs !== undefined) {
    invocation.firstOutputAt ??= at;
    invocation.latestOutputAt = at;
    invocation.outputRevision += 1;
    invocation.outputsAvailable = true;
    invocation.outputsClearedAt = undefined;
  }

  if (data.outputs !== undefined) {
    invocation.outputPortIds = mergePortIds(invocation.outputPortIds, Object.keys(data.outputs) as PortId[]);
  }

  for (const [index, outputs] of Object.entries(data.splitOutputs ?? {})) {
    const splitIndex = Number(index);
    invocation.splitOutputPortIds[splitIndex] = mergePortIds(
      invocation.splitOutputPortIds[splitIndex] ?? [],
      Object.keys(outputs) as PortId[],
    );
    if (!invocation.splitOutputIndices.includes(splitIndex)) {
      invocation.splitOutputIndices.push(splitIndex);
    }
  }
  invocation.splitOutputIndices.sort((left, right) => left - right);
}

function applyNodeExcluded(
  journal: RunActivityJournal,
  data: RunActivityEventByName['nodeExcluded']['data'],
  at: number,
  resultOrigin: RunActivityResultOrigin | undefined,
): void {
  const invocation = getOrCreateNodeInvocation(journal, 'nodeExcluded', data, at, resultOrigin);
  if (invocation == null) return;

  invocation.status = 'excluded';
  invocation.waitingForUserInput = undefined;
  invocation.progress = undefined;
  invocation.startedAt ??= at;
  invocation.finishedAt = at;
  invocation.terminalEventMissing = undefined;
  mergeRecordedNodeTiming(invocation, getRecordedNodeTiming(data, 'excluded'));
  invocation.exclusionReason = data.reason;
  invocation.inputPortIds = mergePortIds(invocation.inputPortIds, Object.keys(data.inputs) as PortId[]);
  invocation.outputPortIds = mergePortIds(invocation.outputPortIds, Object.keys(data.outputs) as PortId[]);
  invocation.outputsAvailable = true;
  invocation.outputRevision += 1;
}

function applyNodeOutputsCleared(
  journal: RunActivityJournal,
  data: RunActivityEventByName['nodeOutputsCleared']['data'],
  at: number,
): void {
  const execution = getExactExecution(journal, 'nodeOutputsCleared', data.execution);
  if (execution == null) return;

  const root = journal.rootsById[execution.rootRunId];
  if (root == null) return;

  for (const key of root.nodeInvocationOrder) {
    const invocation = root.nodeInvocationsByKey[key];
    if (
      invocation == null ||
      invocation.graphRunId !== execution.graphRunId ||
      invocation.nodeId !== data.node.id ||
      (data.processId != null && invocation.processId !== data.processId)
    ) {
      continue;
    }

    invocation.outputsAvailable = false;
    invocation.outputsClearedAt = at;
    invocation.outputRevision += 1;
  }
}

/**
 * Watch Streaming Output is coordinated outside the ordinary node scheduler,
 * so it has no normal process() lifecycle to project into Run Activity. Give
 * its one terminal summary a stable synthetic process identity instead. This
 * keeps the summary visible for live, remote, and replayed runs without
 * retaining an invocation row for every streaming update.
 */
function applyStreamingOutputWatchSummary(
  journal: RunActivityJournal,
  data: RunActivityEventByName['streamingOutputWatchSummary']['data'],
  at: number,
): void {
  const invocation = getOrCreateNodeInvocation(
    journal,
    'streamingOutputWatchSummary',
    {
      node: data.watchNode,
      processId: `streaming-watch-summary:${data.watchNode.id}` as ProcessId,
      execution: data.execution,
    },
    at,
    'executed',
  );
  if (invocation == null) return;

  // The Watch coordinator has no ordinary node lifecycle. Its terminal
  // summary is therefore the authoritative status for the synthetic row.
  // A failed iteration must not appear as a successful green Watch beside the
  // root error that it caused.
  invocation.status = data.summary.failedIterations > 0 || data.summary.failureKind != null ? 'error' : 'completed';
  invocation.startedAt ??= at;
  invocation.finishedAt = at;
  invocation.streamingOutputWatchSummary = data.summary;
}

function applyLlmCallFinished(
  journal: RunActivityJournal,
  data: RunActivityEventByName['llmCallFinished']['data'],
  at: number,
): void {
  const invocation = getOrCreateTraceInvocation(
    journal,
    'llmCallFinished',
    data.execution,
    data.nodeId,
    data.processId,
    at,
  );
  if (invocation == null) return;

  const existingIndex = invocation.modelCalls.findIndex((call) => call.callId === data.callId);
  if (existingIndex >= 0) {
    const existing = invocation.modelCalls[existingIndex]!;
    data = mergeAgentModelCall({ ...existing, normalizedUsage: existing.usage }, data);
  }
  const call: RunActivityModelCall = {
    callId: data.callId,
    nodeId: data.nodeId,
    processId: data.processId,
    provider: data.provider,
    model: data.model,
    ...(data.customProviderApi == null ? {} : { customProviderApi: data.customProviderApi }),
    outcome: data.outcome,
    attemptIndex: data.attemptIndex,
    pricing: { ...data.pricing },
    ...(data.profileIndex == null ? {} : { profileIndex: data.profileIndex }),
    ...(data.profileName == null ? {} : { profileName: data.profileName }),
    ...(data.roundIndex == null ? {} : { roundIndex: data.roundIndex }),
    ...(data.startedAt == null ? {} : { startedAt: data.startedAt }),
    ...(data.durationMs == null ? {} : { durationMs: data.durationMs }),
    ...(data.finishReason == null ? {} : { finishReason: data.finishReason }),
    ...(data.normalizedUsage == null ? {} : { usage: { ...data.normalizedUsage } }),
    sequence: existingIndex < 0 ? takeSequence(journal) : invocation.modelCalls[existingIndex]!.sequence,
  };

  if (existingIndex >= 0) {
    invocation.modelCalls[existingIndex] = call;
    return;
  }

  invocation.modelCallCount += 1;
  if (invocation.modelCalls.length < journal.limits.modelCallsPerInvocation) {
    invocation.modelCalls.push(call);
  } else {
    invocation.omittedModelCallCount += 1;
  }
}

function applyLlmProfileAttempt(
  journal: RunActivityJournal,
  data: RunActivityEventByName['llmProfileAttempt']['data'],
  at: number,
): void {
  const invocation = getOrCreateTraceInvocation(
    journal,
    'llmProfileAttempt',
    data.execution,
    data.nodeId,
    data.processId,
    at,
  );
  if (invocation == null) return;

  invocation.profileAttempts ??= [];
  invocation.omittedProfileAttemptCount ??= 0;
  const existingIndex = invocation.profileAttempts.findIndex((attempt) => attempt.eventId === data.eventId);
  if (existingIndex >= 0) data = mergeAgentProfileAttempt(invocation.profileAttempts[existingIndex]!, data);
  const attempt: RunActivityProfileAttempt = {
    eventId: data.eventId,
    roundIndex: data.roundIndex,
    ...(data.profileIndex == null ? {} : { profileIndex: data.profileIndex }),
    ...(data.profileName == null ? {} : { profileName: data.profileName }),
    nodeId: data.nodeId,
    processId: data.processId,
    provider: data.provider,
    model: data.model,
    ...(data.customProviderApi == null ? {} : { customProviderApi: data.customProviderApi }),
    stage: data.stage,
    outcome: data.outcome,
    ...(data.attemptIndex == null ? {} : { attemptIndex: data.attemptIndex }),
    ...(data.status == null ? {} : { status: data.status }),
    ...(data.error == null ? {} : { error: data.error }),
    ...(data.profileHealthKey == null ? {} : { profileHealthKey: data.profileHealthKey }),
    ...(data.healthState == null ? {} : { healthState: data.healthState }),
    ...(data.healthDisposition == null ? {} : { healthDisposition: data.healthDisposition }),
    ...(data.healthOutcome == null ? {} : { healthOutcome: data.healthOutcome }),
    ...(data.retryAt == null ? {} : { retryAt: data.retryAt }),
    ...(data.timeoutKind == null ? {} : { timeoutKind: data.timeoutKind }),
    ...(data.family == null ? {} : { family: data.family }),
    ...(data.failureKind == null ? {} : { failureKind: data.failureKind }),
    ...(data.skipReason == null ? {} : { skipReason: data.skipReason }),
    ...(data.classifierUsage == null ? {} : { classifierUsage: { ...data.classifierUsage } }),
    ...(data.durationMs == null ? {} : { durationMs: data.durationMs }),
    sequence: existingIndex < 0 ? takeSequence(journal) : invocation.profileAttempts[existingIndex]!.sequence,
  };

  if (existingIndex >= 0) {
    invocation.profileAttempts[existingIndex] = attempt;
    return;
  }

  if (invocation.profileAttempts.length < journal.limits.profileAttemptsPerInvocation) {
    invocation.profileAttempts.push(attempt);
  } else {
    invocation.omittedProfileAttemptCount += 1;
  }
}

function applyToolCallFinished(
  journal: RunActivityJournal,
  data: RunActivityEventByName['toolCallFinished']['data'],
  at: number,
): void {
  const invocation = getOrCreateTraceInvocation(
    journal,
    'toolCallFinished',
    data.execution,
    data.sourceNodeId,
    data.sourceProcessId,
    at,
  );
  if (invocation == null) return;

  const existingIndex =
    data.toolCallId == null ? -1 : invocation.toolCalls.findIndex((call) => call.toolCallId === data.toolCallId);
  const existingCall = existingIndex < 0 ? undefined : invocation.toolCalls[existingIndex];
  const resultOwner =
    data.outcome === 'success' || data.outcome === 'passthrough-error'
      ? data.resultOwner ?? existingCall?.resultOwner
      : undefined;
  const call: RunActivityToolCall = {
    ...(data.toolCallId == null ? {} : { toolCallId: data.toolCallId }),
    toolName: data.toolName,
    sourceNodeId: data.sourceNodeId,
    sourceProcessId: data.sourceProcessId,
    ...(resultOwner == null ? {} : { resultOwner }),
    handlerKind: data.handlerKind,
    ...(data.handlerGraphId == null ? {} : { handlerGraphId: data.handlerGraphId }),
    ...(data.handlerName == null ? {} : { handlerName: data.handlerName }),
    outcome: data.outcome,
    ...(data.startedAt == null ? {} : { startedAt: data.startedAt }),
    ...(data.durationMs == null ? {} : { durationMs: data.durationMs }),
    sequence: existingIndex < 0 ? takeSequence(journal) : existingCall!.sequence,
  };

  if (existingIndex >= 0) {
    invocation.toolCalls[existingIndex] = call;
    return;
  }

  invocation.toolCallCount += 1;
  if (invocation.toolCalls.length < journal.limits.toolCallsPerInvocation) {
    invocation.toolCalls.push(call);
  } else {
    invocation.omittedToolCallCount += 1;
  }
}

function getOrCreateNodeInvocation(
  journal: RunActivityJournal,
  eventType: string,
  data: {
    execution?: GraphExecutionMetadata;
    node: ChartNode;
    processId: ProcessId;
  },
  at: number,
  resultOrigin: RunActivityResultOrigin | undefined,
): RunActivityNodeInvocation | undefined {
  const execution = getExactExecution(journal, eventType, data.execution);
  if (execution == null) return undefined;

  const root = ensureRoot(journal, execution, at);
  const graph = ensureGraphRun(journal, root, execution, undefined, at);
  const invocation = ensureNodeInvocation(journal, root, execution, data.node.id, data.processId);
  if (invocation == null) return undefined;

  markGraphRunTerminalFromRoot(root, graph);
  markNodeInvocationTerminalFromRoot(root, invocation);

  invocation.graphName = graph.graphName ?? invocation.graphName;
  invocation.nodeTitle = data.node.title;
  invocation.nodeType = data.node.type;
  invocation.resultOrigin = resultOrigin ?? invocation.resultOrigin;
  return invocation;
}

function getOrCreateTraceInvocation(
  journal: RunActivityJournal,
  eventType: string,
  execution: GraphExecutionMetadata | undefined,
  nodeId: NodeId,
  processId: ProcessId,
  at: number,
): RunActivityNodeInvocation | undefined {
  const exactExecution = getExactExecution(journal, eventType, execution);
  if (exactExecution == null) return undefined;

  const root = ensureRoot(journal, exactExecution, at);
  const graph = ensureGraphRun(journal, root, exactExecution, undefined, at);
  const invocation = ensureNodeInvocation(journal, root, exactExecution, nodeId, processId);
  if (invocation == null) return undefined;

  markGraphRunTerminalFromRoot(root, graph);
  markNodeInvocationTerminalFromRoot(root, invocation);
  return invocation;
}

function ensureRoot(
  journal: RunActivityJournal,
  execution: GraphExecutionMetadata,
  at: number,
  graph?: NodeGraph,
  isPartial = true,
): RunActivityRoot {
  let root = journal.rootsById[execution.rootRunId];
  if (root != null) {
    if (execution.parentGraphRunId == null) {
      root.rootGraphId = execution.graphId;
      root.rootGraphName = graph?.metadata?.name ?? root.rootGraphName;
    }
    return root;
  }

  root = {
    sequence: takeSequence(journal),
    rootRunId: execution.rootRunId,
    rootGraphId: execution.parentGraphRunId == null ? execution.graphId : undefined,
    rootGraphName: execution.parentGraphRunId == null ? graph?.metadata?.name : undefined,
    status: 'running',
    startedAt: at,
    paused: false,
    isPartial,
    graphRunsById: {},
    graphRunOrder: [],
    nodeInvocationsByKey: {},
    nodeInvocationOrder: [],
    omittedNodeInvocationCount: 0,
    omittedLegacyEventCount: 0,
  };
  journal.rootsById[execution.rootRunId] = root;
  journal.rootOrder.push(execution.rootRunId);
  addActiveRoot(journal, execution.rootRunId);
  return root;
}

function ensureGraphRun(
  journal: RunActivityJournal,
  root: RunActivityRoot,
  execution: GraphExecutionMetadata,
  graph: NodeGraph | undefined,
  at: number,
): RunActivityGraphRun {
  let graphRun = root.graphRunsById[execution.graphRunId];
  if (graphRun == null) {
    graphRun = {
      sequence: takeSequence(journal),
      rootRunId: execution.rootRunId,
      graphRunId: execution.graphRunId,
      graphId: execution.graphId,
      ...(execution.projectId == null ? {} : { projectId: execution.projectId }),
      graphName: graph?.metadata?.name,
      parentGraphRunId: execution.parentGraphRunId,
      executor: execution.executor,
      status: 'running',
      startedAt: at,
    };
    root.graphRunsById[execution.graphRunId] = graphRun;
    root.graphRunOrder.push(execution.graphRunId);
  } else {
    if (execution.projectId != null) graphRun.projectId = execution.projectId;
    graphRun.graphName = graph?.metadata?.name ?? graphRun.graphName;
    graphRun.parentGraphRunId = execution.parentGraphRunId ?? graphRun.parentGraphRunId;
    // Core and wire adapters legitimately emit fresh metadata objects. Equal
    // scalar fields are not an ancestry change: retaining this reference lets
    // immutable consumers reuse completed rows across unrelated node events.
    if (execution.executor != null && !haveSameExecutorFields(graphRun.executor, execution.executor)) {
      graphRun.executor = execution.executor;
    }
    graphRun.startedAt = minDefined(graphRun.startedAt, at);
  }

  return graphRun;
}

function haveSameExecutorFields(
  previous: GraphExecutionMetadata['executor'],
  next: NonNullable<GraphExecutionMetadata['executor']>,
): boolean {
  if (previous === next) return true;
  if (previous == null) return false;
  const keys = Object.keys(next) as (keyof typeof next)[];
  return (
    Object.keys(previous).length === keys.length &&
    keys.every((key) => Object.hasOwn(previous, key) && previous[key] === next[key])
  );
}

function ensureNodeInvocation(
  journal: RunActivityJournal,
  root: RunActivityRoot,
  execution: GraphExecutionMetadata,
  nodeId: NodeId,
  processId: ProcessId,
): RunActivityNodeInvocation | undefined {
  const key = createRunActivityNodeKey({
    rootRunId: execution.rootRunId,
    graphRunId: execution.graphRunId,
    nodeId,
    processId,
  });
  let invocation = root.nodeInvocationsByKey[key];
  if (invocation != null) return invocation;

  if (root.nodeInvocationOrder.length >= journal.limits.nodeInvocationsPerRoot) {
    root.omittedNodeInvocationCount += 1;
    return undefined;
  }

  invocation = {
    key,
    sequence: takeSequence(journal),
    rootRunId: execution.rootRunId,
    graphRunId: execution.graphRunId,
    graphId: execution.graphId,
    nodeId,
    processId,
    graphName: root.graphRunsById[execution.graphRunId]?.graphName,
    status: 'unknown',
    resultOrigin: 'unknown',
    inputPortIds: [],
    outputPortIds: [],
    splitOutputPortIds: {},
    splitOutputIndices: [],
    partialOutputCount: 0,
    outputRevision: 0,
    outputsAvailable: false,
    modelCalls: [],
    profileAttempts: [],
    toolCalls: [],
    modelCallCount: 0,
    toolCallCount: 0,
    omittedModelCallCount: 0,
    omittedProfileAttemptCount: 0,
    omittedToolCallCount: 0,
  };
  root.nodeInvocationsByKey[key] = invocation;
  root.nodeInvocationOrder.push(key);
  return invocation;
}

/** Finish a passive projection without inventing a root graph or processor event. */
export function settleObservedRunActivityRoot(
  journal: RunActivityJournal | undefined,
  rootRunId: RootRunId,
  status: 'completed' | 'error' | 'aborted',
  at = Date.now(),
): RunActivityJournal {
  if (!journal) return createRunActivityJournal();
  const root = journal.rootsById[rootRunId];
  if (!root || isTerminalRootStatus(root.status)) return journal;
  return produce(journal, (draft) => {
    finishRoot(draft, draft.rootsById[rootRunId]!, status, at);
  });
}

function finishRoot(
  journal: RunActivityJournal,
  root: RunActivityRoot,
  status: Exclude<RunActivityRootStatus, 'running' | 'outputs-ready'>,
  at: number,
  error?: unknown,
): void {
  root.status = status;
  root.finishedAt = at;
  root.paused = false;
  if (error != null) root.terminalErrorSummary = serializeErrorMessage(error);

  for (const graphRunId of root.graphRunOrder) {
    const graphRun = root.graphRunsById[graphRunId];
    if (graphRun == null || graphRun.status !== 'running') continue;
    graphRun.status = status === 'completed' ? 'unknown' : 'aborted';
    graphRun.finishedAt = at;
    graphRun.terminalEventMissing = true;
  }
  for (const key of root.nodeInvocationOrder) {
    const invocation = root.nodeInvocationsByKey[key];
    if (invocation != null) {
      markNodeInvocationTerminalFromRoot(root, invocation, at);
    }
  }

  journal.activeRootRunIds = journal.activeRootRunIds.filter((rootRunId) => rootRunId !== root.rootRunId);
  journal.latestCompletedRootRunId = root.rootRunId;
  pruneCompletedRoots(journal);
}

/**
 * A root terminal event may arrive before a delayed child graph event. Keep
 * that late graph visible, but mark it as terminally incomplete instead of
 * incorrectly presenting it as still running.
 */
function markGraphRunTerminalFromRoot(root: RunActivityRoot, graphRun: RunActivityGraphRun): void {
  if (!isTerminalRootStatus(root.status) || isTerminalGraphStatus(graphRun.status) || graphRun.terminalEventMissing) {
    return;
  }

  graphRun.status = root.status === 'completed' ? 'unknown' : 'aborted';
  graphRun.finishedAt = root.finishedAt ?? graphRun.finishedAt;
  graphRun.terminalEventMissing = true;
}

/**
 * Late node starts, waits, and progress updates must not resurrect an
 * invocation that the root already closed. A later exact node terminal event
 * is still allowed to replace this conservative missing-terminal marker.
 */
function markNodeInvocationTerminalFromRoot(
  root: RunActivityRoot,
  invocation: RunActivityNodeInvocation,
  finishedAt = root.finishedAt,
): void {
  if (
    !isTerminalRootStatus(root.status) ||
    isTerminalNodeStatus(invocation.status) ||
    invocation.terminalEventMissing
  ) {
    return;
  }

  invocation.status = root.status === 'completed' ? 'unknown' : 'aborted';
  invocation.finishedAt = finishedAt ?? invocation.finishedAt;
  invocation.durationMs = undefined;
  invocation.waitingForUserInput = undefined;
  invocation.progress = undefined;
  invocation.terminalEventMissing = true;
}

function consumeTerminalConfirmation(journal: RunActivityJournal, rootRunId?: RootRunId): boolean {
  const owners = journal.pendingTerminalRootRunIds ?? [];
  if (rootRunId != null) {
    const index = owners.indexOf(rootRunId);
    if (index < 0) return false;
    owners.splice(index, 1);
  } else {
    if (!(journal.pendingUnscopedTerminalConfirmations > 0)) return false;
    // Unattributed confirmations from older snapshots/evicted identities came
    // before the retained exact owners. Consume them without stealing an owner.
    if (journal.pendingUnscopedTerminalConfirmations <= owners.length) owners.shift();
  }
  journal.pendingUnscopedTerminalConfirmations = Math.max(0, journal.pendingUnscopedTerminalConfirmations - 1);
  return true;
}

function applyRootTerminal(
  journal: RunActivityJournal,
  status: Exclude<RunActivityRootStatus, 'running' | 'outputs-ready'>,
  at: number,
  error?: unknown,
  replayRecordedAt?: number,
  execution?: GraphExecutionMetadata,
): void {
  if (execution != null) {
    consumeTerminalConfirmation(journal, execution.rootRunId);
    const root = journal.rootsById[execution.rootRunId];
    if (!root) {
      noteLegacyEvent(journal);
      return;
    }
    // An exact graph terminal already owns the run's status and finish clock.
    // Duplicate processor confirmations must not settle another active root.
    if (!isTerminalRootStatus(root.status)) finishRoot(journal, root, status, at, error);
    applyRecordedTiming(root, replayRecordedAt, false, false, false);
    return;
  }
  if (consumeTerminalConfirmation(journal)) return;

  const root = getSingleActiveRoot(journal);
  if (root == null) {
    noteLegacyEvent(journal);
    return;
  }
  finishRoot(journal, root, status, at, error);
  applyRecordedTiming(root, replayRecordedAt, false, false, false);
}

function applyRecordedTimingFromScopedEvent(journal: RunActivityJournal, event: RunActivityEvent): void {
  // Model, profile, and tool events have their own physical timestamps. They
  // may be displayed as child diagnostics, but they must not establish the
  // historical lifecycle bounds of the parent node or root.
  if (event.type === 'llmCallFinished' || event.type === 'llmProfileAttempt' || event.type === 'toolCallFinished') {
    return;
  }

  // A delayed Watch event has a node-local occurrence timestamp, but it is
  // not a complete root timeline. Only recording playback can establish the
  // root's historical duration and Started value.
  const replayRecordedAt = getReplayRecordedAt(event.data);
  const execution = getEventExecution(event.data);
  if (replayRecordedAt == null || execution == null) return;

  const root = journal.rootsById[execution.rootRunId];
  if (root == null) return;

  const isRootGraphEvent = execution.parentGraphRunId == null;
  const isRootTerminal =
    isRootGraphEvent && (event.type === 'graphFinish' || event.type === 'graphError' || event.type === 'graphAbort');
  const isLifecycleStart = event.type === 'start' || event.type === 'graphStart' || event.type === 'nodeStart';
  applyRecordedTiming(
    root,
    replayRecordedAt,
    event.type === 'graphOutputsReady' && isRootGraphEvent,
    isRootTerminal,
    isLifecycleStart,
  );
}

function applyRecordedTiming(
  root: RunActivityRoot,
  replayRecordedAt: number | undefined,
  outputsReady: boolean,
  rootTerminal: boolean,
  lifecycleStarted: boolean,
): void {
  if (replayRecordedAt == null) return;

  const timing = (root.recordedTiming ??= {
    latestAt: replayRecordedAt,
  });
  if (lifecycleStarted) {
    timing.startedAt = Math.min(timing.startedAt ?? replayRecordedAt, replayRecordedAt);
  }
  timing.latestAt = Math.max(timing.latestAt, replayRecordedAt);
  if (outputsReady) {
    timing.graphOutputsReadyAt = Math.min(timing.graphOutputsReadyAt ?? replayRecordedAt, replayRecordedAt);
  }
  if (rootTerminal) {
    timing.finishedAt = timing.latestAt;
  } else if (root.status !== 'running' && root.status !== 'outputs-ready') {
    timing.finishedAt ??= timing.latestAt;
  }
}

function getEventExecution(data: unknown): GraphExecutionMetadata | undefined {
  if (data == null || typeof data !== 'object') return undefined;
  const execution = (data as { execution?: unknown }).execution;
  return execution != null && typeof execution === 'object' ? (execution as GraphExecutionMetadata) : undefined;
}

function applyRootPause(journal: RunActivityJournal, paused: boolean, execution?: GraphExecutionMetadata): void {
  const root = execution == null ? getSingleActiveRoot(journal) : journal.rootsById[execution.rootRunId];
  if (root == null) {
    noteLegacyEvent(journal);
    return;
  }
  if (!isTerminalRootStatus(root.status)) root.paused = paused;
}

function getExactExecution(
  journal: RunActivityJournal,
  _eventType: string,
  execution: GraphExecutionMetadata | undefined,
): GraphExecutionMetadata | undefined {
  if (
    execution == null ||
    !isNonEmptyString(execution.rootRunId) ||
    !isNonEmptyString(execution.graphRunId) ||
    !isNonEmptyString(execution.graphId)
  ) {
    noteLegacyEvent(journal);
    return undefined;
  }
  return execution;
}

function noteLegacyEvent(journal: RunActivityJournal): void {
  const root = getSingleActiveRoot(journal);
  if (root == null) journal.ignoredLegacyEventCount += 1;
  else root.omittedLegacyEventCount += 1;
}

function getSingleActiveRoot(journal: RunActivityJournal): RunActivityRoot | undefined {
  if (journal.activeRootRunIds.length !== 1) return undefined;
  return journal.rootsById[journal.activeRootRunIds[0]!];
}

function addActiveRoot(journal: RunActivityJournal, rootRunId: RootRunId): void {
  if (!journal.activeRootRunIds.includes(rootRunId)) journal.activeRootRunIds.push(rootRunId);
}

function pruneCompletedRoots(journal: RunActivityJournal): void {
  const completedRoots = journal.rootOrder.filter((rootRunId) => {
    const root = journal.rootsById[rootRunId];
    return root != null && isTerminalRootStatus(root.status);
  });
  const rootsToRemove = completedRoots.slice(0, Math.max(0, completedRoots.length - journal.limits.completedRootCount));
  if (rootsToRemove.length === 0) return;

  const rootsToRemoveSet = new Set(rootsToRemove);
  for (const rootRunId of rootsToRemove) delete journal.rootsById[rootRunId];
  journal.rootOrder = journal.rootOrder.filter((rootRunId) => !rootsToRemoveSet.has(rootRunId));
  if (journal.latestCompletedRootRunId != null && journal.rootsById[journal.latestCompletedRootRunId] == null) {
    journal.latestCompletedRootRunId = [...journal.rootOrder]
      .reverse()
      .find((rootRunId) => isTerminalRootStatus(journal.rootsById[rootRunId]!.status));
  }
}

function normalizeLimits(limits: Partial<RunActivityJournalLimits>): RunActivityJournalLimits {
  return {
    completedRootCount: normalizeLimit(
      limits.completedRootCount,
      DEFAULT_RUN_ACTIVITY_JOURNAL_LIMITS.completedRootCount,
    ),
    nodeInvocationsPerRoot: normalizeLimit(
      limits.nodeInvocationsPerRoot,
      DEFAULT_RUN_ACTIVITY_JOURNAL_LIMITS.nodeInvocationsPerRoot,
    ),
    modelCallsPerInvocation: normalizeLimit(
      limits.modelCallsPerInvocation,
      DEFAULT_RUN_ACTIVITY_JOURNAL_LIMITS.modelCallsPerInvocation,
    ),
    profileAttemptsPerInvocation: normalizeLimit(
      limits.profileAttemptsPerInvocation,
      DEFAULT_RUN_ACTIVITY_JOURNAL_LIMITS.profileAttemptsPerInvocation,
    ),
    toolCallsPerInvocation: normalizeLimit(
      limits.toolCallsPerInvocation,
      DEFAULT_RUN_ACTIVITY_JOURNAL_LIMITS.toolCallsPerInvocation,
    ),
  };
}

function normalizeLimit(value: number | undefined, fallback: number): number {
  return value == null || !Number.isFinite(value) ? fallback : Math.max(0, Math.floor(value));
}

function takeSequence(journal: RunActivityJournal): number {
  const sequence = journal.nextSequence;
  journal.nextSequence += 1;
  return sequence;
}

function mergePortIds(current: PortId[], incoming: PortId[]): PortId[] {
  if (incoming.length === 0) return current;
  const seen = new Set(current);
  const next = [...current];
  for (const portId of incoming) {
    if (seen.has(portId)) continue;
    seen.add(portId);
    next.push(portId);
  }
  return next;
}

function serializeErrorMessage(error: unknown): string {
  // `errorSummary` is a historic field name. Unlike ordinary output previews,
  // failure diagnostics must remain complete so the expanded activity row can
  // be used to diagnose the original provider or runtime failure.
  return error instanceof Error ? error.message : String(error);
}

function mergeRecordedNodeTiming(invocation: RunActivityNodeInvocation, timing: RecordedNodeTiming | undefined): void {
  if (timing == null) return;
  invocation.recordedTiming = {
    ...invocation.recordedTiming,
    ...timing,
  };
}

/**
 * A node terminal duration is exact only when the processor supplied it or
 * when both boundaries came from the same node lifecycle clock. In particular,
 * never combine a historical model-call timestamp with a replay receipt time.
 */
function resolveNodeDuration(
  durationMs: number | undefined,
  invocation: RunActivityNodeInvocation,
  finishedAt: number,
): number | undefined {
  if (isValidDuration(durationMs)) return durationMs;

  const recordedTiming = invocation.recordedTiming;
  if (
    recordedTiming?.startedAt != null &&
    recordedTiming.finishedAt != null &&
    recordedTiming.finishedAt >= recordedTiming.startedAt
  ) {
    return recordedTiming.finishedAt - recordedTiming.startedAt;
  }

  if (invocation.startedAt != null && finishedAt >= invocation.startedAt) {
    return finishedAt - invocation.startedAt;
  }

  return undefined;
}

function isValidDuration(value: number | undefined): value is number {
  return value != null && Number.isFinite(value) && value >= 0;
}

function minDefined(current: number | undefined, candidate: number): number {
  return current == null ? candidate : Math.min(current, candidate);
}

function isTerminalRootStatus(status: RunActivityRootStatus): boolean {
  return status === 'completed' || status === 'error' || status === 'aborted' || status === 'unavailable';
}

function isTerminalGraphStatus(status: RunActivityGraphStatus): boolean {
  return status === 'completed' || status === 'error' || status === 'aborted';
}

function isTerminalNodeStatus(status: RunActivityNodeStatus): boolean {
  return status === 'completed' || status === 'error' || status === 'aborted' || status === 'excluded';
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}
