import {
  getProjectRemoteObservations,
  isProjectObservingRemote,
  remoteObservationsState,
  remoteObservationNoticesState,
} from '../state/remoteObservation.js';
import {
  logRuntimeDebug,
  logRuntimeInfo,
  ExecutionRecorder,
  type CodeConsoleMessage,
  type GraphOutputs,
  type NodeId,
  type ProjectId,
  type Outputs,
  type ProcessEventMessageMap,
  type RemoteRunRequestId,
  type RivetWebAppStorage,
  type StringArrayDataValue,
  type GraphId,
  type Project,
  type CombinedDataset,
  type LatestDebuggerPrompt,
  serializeDatasets,
  serializeProject,
} from '@valerypopoff/rivet2-core';
import { useCurrentExecution } from './useCurrentExecution';
import {
  loseProjectExecutionObservation,
  markProjectExecutionDetailsIncomplete,
} from './projectExecutionSnapshotEvents.js';
import { graphState } from '../state/graph';
import { recordExecutionsState, settingsState, showNodeRunDurationsState } from '../state/settings';
import { useExecutorSessionRegistry, useExecutorSessionRuntime } from '../providers/ExecutorSessionContext.js';
import { projectBindingRegistryState } from '../state/projectBindings.js';
import { currentProjectLoadedRecordingState } from '../state/execution.js';
import { useRemoteDebugger } from './useRemoteDebugger';
import { fillMissingSettingsFromEnvironmentVariables } from '../utils/tauri';
import {
  loadedProjectState,
  projectContextState,
  projectDataState,
  projectState,
  projectsState,
  projectUnsavedChangesState,
} from '../state/savedGraphs';
import { useStableCallback } from './useStableCallback';
import { readProjectBundleForExecution } from '../io/DesktopProjectBundle.js';
import { toast, type Id as ToastId } from 'react-toastify';
import { applyEvaluationRunEvent, applyEvaluationRunSnapshot, evaluationsState } from '../state/evaluations';
import {
  assertPortableJson,
  createEvaluationEventCollector,
  type EvaluationEventCollector,
  type EvaluationRun,
  type EvaluationRunPurpose,
  type PortableJson,
} from '@valerypopoff/rivet2-evaluations';
import { produce } from 'immer';
import { userInputModalQuestionsState } from '../state/userInput';
import { frozenNodeOutputsState, graphRunningState, lastRunDataByNodeState } from '../state/dataFlow';
import { useAtomValue, useSetAtom, useAtom, useStore } from 'jotai';
import { type RefObject, useEffect, useRef } from 'react';
import { useProjectNodeRegistry } from './useProjectNodeRegistry';
import {
  createProcessEventDispatcher,
  getFrozenNodeOptionsForExecutorTarget,
  getFrozenNodeOutputsForExecutorRunPayload,
  shouldFlushFrozenNodeOutputsForRemoteDebuggerEvent,
} from './remoteExecutorHelpers.js';
import { handleError } from '../utils/errorHandling.js';
import { getLLMChatV2ApiKeyEnvVarNames } from '../utils/chatV2ProviderEnv.js';
import {
  useDatasetProvider,
  useIOProvider,
  useEnvironmentProvider,
  useEvaluationRunStore,
  useHostedEvaluationCoordinator,
  useLocalExecutionRecordingPersistence,
} from '../providers/ProvidersContext.js';
import { pluginsState } from '../state/plugins.js';
import { getProjectContextValues } from '../utils/projectContextValues.js';
import {
  getRemoteExecutorUploadCacheForSocket,
  prepareRemoteExecutorProjectUpload,
  uploadRemoteExecutorProjectIfNeeded,
} from './remoteExecutorUploadCache.js';
import type { ExecutorSessionRuntime } from './executorSession.js';
import { isInternalExecutorTarget } from './executorSessionTarget.js';
import {
  accountRemoteRunSessionEvent,
  clearActiveRemoteRunRequest,
  clearActiveRemoteRunRequestIfMatches,
  sendPendingRemoteGraphRunRequest,
  startActiveRemoteGraphRunRequest,
} from './remoteExecutorRunRequest.js';
import {
  createRemoteDebuggerDiagnostics,
  isAbortLikeRemoteDebuggerNodeError,
  shouldLogRemoteDebuggerNodeExcluded,
  summarizeRemoteDebuggerEvent,
} from './remoteDebuggerDiagnostics.js';
import type { EditorGraphRunOptions } from './editorGraphRunOptions.js';
import { bindExecutorSessionRun, waitForExecutorSessionRunCapability } from './executorSessionRunReadiness.js';
import { formatEvaluationCompletionToast } from '../utils/evaluationRunSummary.js';
import { executeEvaluationRunLifecycle } from '../utils/evaluationExecutionLifecycle.js';
import { createEvaluationRecordingPersistence } from '../utils/evaluationRecordingPersistence.js';
import { executeEvaluationGraph } from '../utils/evaluationGraphExecution.js';
import {
  prepareEditorRecordingPersistence,
  persistEditorRunRecording,
  type EditorRecordingPersistenceTarget,
} from '../utils/editorRunRecording.js';
import {
  captureRemoteResponseTraceRootExecution,
  collectRemoteAgentTraceEvent,
  emitRemoteResponseTrace,
  type RemoteResponseTraceState,
} from './remoteResponseTrace.js';
import { withRemoteEvaluationAccounting } from './remoteEvaluationEventCollection.js';
import { recordingStatusAfterAbort } from '../utils/recordingCapturePolicy.js';
import {
  captureEditorRun,
  evaluationInputsToGraphOutputs,
  prepareEditorRunSelection,
  prepareEvaluationRun,
} from './preparedEditorRun.js';
import { EditorRunSession } from './editorRunSession.js';
import { useExecutionSnapshotWriter } from './useExecutionSnapshotWriter.js';
import { checkRemoteExecutionCompatibility } from './remoteExecutionProjection.js';
import { getManagedLatestControlState } from './managedLatestControlState.js';

type RemoteExecutorMessageHandler = Parameters<ExecutorSessionRuntime['subscribeMessages']>[0];

type RemoteLocalExecutionRecordingCapture = EditorRecordingPersistenceTarget & {
  abortRequested: boolean;
  errorMessage?: string;
  graphId: GraphId;
  isTerminal: boolean;
  project: Project;
  projectId: ProjectId;
  recorder: ExecutionRecorder;
  recorderAbortController: AbortController;
  startedAt: number;
  createdAt: string;
  status: 'succeeded' | 'failed' | 'suspicious';
};

function getRemoteExecutionErrorMessage(data: unknown): string | undefined {
  const error = (data as { error?: unknown } | undefined)?.error;
  if (error instanceof Error) return error.message;
  return typeof error === 'string' && error.length > 0 ? error : undefined;
}

function captureRemoteLocalExecutionTerminal(
  capture: RemoteLocalExecutionRecordingCapture | undefined,
  message: string,
  data: unknown,
): void {
  if (!capture) return;

  // Child graphError events are diagnostics, not the root outcome. A Subgraph
  // may catch them through its Error output and let the parent finish normally.
  if (message === 'error') {
    capture.status = 'failed';
    capture.errorMessage ??= getRemoteExecutionErrorMessage(data);
  }

  if (message === 'abort') {
    // Abort is only the start of remote cleanup. Keep the socket recorder and
    // request routing attached until a root done/error message carries the
    // late node checkpoints and errors from that cleanup.
    capture.abortRequested = true;
    capture.status = recordingStatusAfterAbort(
      capture.status,
      (data as { successful?: unknown } | undefined)?.successful === true,
    );
    capture.errorMessage ??= getRemoteExecutionErrorMessage(data);
    return;
  }

  if (message === 'done' || message === 'error') {
    capture.isTerminal = true;
  }
}

export function useRemoteExecutor() {
  const ioProvider = useIOProvider();
  const executorSession = useExecutorSessionRuntime();
  const executorRegistry = useExecutorSessionRegistry();
  const datasetProvider = useDatasetProvider();
  const environmentProvider = useEnvironmentProvider();
  const evaluationRunStore = useEvaluationRunStore();
  const hostedEvaluationCoordinator = useHostedEvaluationCoordinator();
  const store = useStore();
  const activeGraphRequestIdRef = useRef<RemoteRunRequestId | null>(null);
  const editorRunSessions = useRef(new Map<RemoteRunRequestId, EditorRunSession>());
  // An evaluation owns several remote graph requests at once, so it cannot
  // share the normal one-request editor abort state.
  const evaluationAbortControllerRef = useRef<AbortController | null>(null);
  const hostedEvaluationRunRef = useRef<{ projectId: ProjectId; runId: string; observerId: number } | null>(null);
  const evaluationProjectIdRef = useRef<ProjectId | null>(null);
  const hostedEvaluationObservationIdRef = useRef(0);
  const earlyResultRequestIdsRef = useRef(new Set<RemoteRunRequestId>());
  const webAppStoragePatchCallbacksByRequestIdRef = useRef(
    new Map<RemoteRunRequestId, (storagePatch: RivetWebAppStorage) => void>(),
  );
  const responseTraceByRequestIdRef = useRef(new Map<RemoteRunRequestId, RemoteResponseTraceState>());
  const evaluationEventCollectorsByRequestIdRef = useRef(new Map<RemoteRunRequestId, EvaluationEventCollector>());
  const localRecordingCapturesByRequestIdRef = useRef(
    new Map<RemoteRunRequestId, RemoteLocalExecutionRecordingCapture>(),
  );
  const externalDebuggerRunFlushedFrozenOutputsRef = useRef(false);
  const remoteDebuggerDiagnosticsRef = useRef(createRemoteDebuggerDiagnostics());
  const projectNodeRegistry = useProjectNodeRegistry();
  const project = useAtomValue(projectState);
  const projectData = useAtomValue(projectDataState);

  const projectContext = useAtomValue(projectContextState(project.metadata.id));

  const currentExecution = useCurrentExecution({
    onMissingDebuggerTerminalEvent: (event) => {
      if (executorSession.getRuntimeState().target?.type !== 'external-debugger') {
        return;
      }

      remoteDebuggerDiagnosticsRef.current.logMissingTerminalEvent(event);
    },
  });
  const graph = useAtomValue(graphState);
  const savedSettings = useAtomValue(settingsState);
  const recordExecutions = useAtomValue(recordExecutionsState);
  const showNodeRunDurations = useAtomValue(showNodeRunDurationsState);
  const [evaluations, setEvaluationsState] = useAtom(evaluationsState);
  const setUserInputQuestions = useSetAtom(userInputModalQuestionsState);
  const lastRunData = useAtomValue(lastRunDataByNodeState);
  const frozenNodeOutputs = useAtomValue(frozenNodeOutputsState);
  const snapshotWriter = useExecutionSnapshotWriter();
  const loadedProject = useAtomValue(loadedProjectState);
  const pluginStates = useAtomValue(pluginsState);
  const localExecutionRecordingPersistence = useLocalExecutionRecordingPersistence();

  const getDesktopBundleRunLocation = async (
    path: string | null | undefined,
    entryDatasets: Promise<CombinedDataset[]>,
    bundleManifestPath?: string,
  ) => {
    const bundle = await readProjectBundleForExecution(ioProvider, path, bundleManifestPath);
    if (!bundle) return undefined;
    if (executorSession.getRuntimeState().target?.type !== 'internal-desktop')
      throw new Error('Local bundles require Browser mode or the desktop Node executor, not an external debugger.');
    return { manifestPath: bundle.manifestPath, artifactId: bundle.artifactId, entryDatasets: await entryDatasets };
  };

  const finalizeRemoteLocalExecutionRecording = useStableCallback(async (requestId: RemoteRunRequestId) => {
    const capture = localRecordingCapturesByRequestIdRef.current.get(requestId);
    if (!capture) return;
    localRecordingCapturesByRequestIdRef.current.delete(requestId);

    if (
      !capture.isTerminal ||
      capture.recorder.events.length === 0 ||
      executorSession.hasIncompleteDiagnostics?.(requestId)
    ) {
      await capture.provider.markUnavailable(capture.correlationId).catch((error) => {
        logRuntimeDebug('Remote editor run could not capture a terminal recording.', {
          error,
          graphId: capture.graphId,
          projectId: capture.projectId,
        });
      });
      return;
    }

    await persistEditorRunRecording({
      source: 'node',
      recorder: capture.recorder,
      project: capture.project,
      graphId: capture.graphId,
      startedAt: capture.startedAt,
      createdAt: capture.createdAt,
      status: capture.status,
      errorMessage: capture.errorMessage,
      persistence: capture,
      exportDatasets: () => datasetProvider.exportDatasetsForProject(capture.projectId),
    });
  });

  const remoteDebugger = useRemoteDebugger({
    onDisconnect: () => {
      for (const session of editorRunSessions.current.values()) session.disposeInBackground();
      editorRunSessions.current.clear();
      evaluationAbortControllerRef.current?.abort(
        new DOMException('Remote executor disconnected while an evaluation was running.', 'AbortError'),
      );
      evaluationAbortControllerRef.current = null;
      evaluationProjectIdRef.current = null;
      clearActiveRemoteRunRequest(activeGraphRequestIdRef);
      earlyResultRequestIdsRef.current.clear();
      webAppStoragePatchCallbacksByRequestIdRef.current.clear();
      responseTraceByRequestIdRef.current.clear();
      evaluationEventCollectorsByRequestIdRef.current.clear();
      for (const capture of localRecordingCapturesByRequestIdRef.current.values()) {
        capture.recorderAbortController.abort();
      }
      executorSession.setActiveGraphRunRequestId(null);
      if (store.get(projectState).metadata.id !== project.metadata.id) {
        return;
      }

      snapshotWriter.mutate(loseProjectExecutionObservation);
    },
  });

  const eventDispatcher = createProcessEventDispatcher(currentExecution);
  useEffect(
    () =>
      executorSession.subscribeDiagnostics?.((requests) => {
        if (
          store.get(projectState).metadata.id === project.metadata.id &&
          requests.includes(executorSession.getActiveGraphRunRequestId() ?? '')
        )
          snapshotWriter.mutate(markProjectExecutionDetailsIncomplete);
      }),
    [executorSession, project.metadata.id, store, snapshotWriter],
  );

  // Evaluations expose one active suite in the editor. Stop a remote
  // evaluation when the user changes project instead of allowing its later
  // events to appear under a different project's Evaluations workspace.
  useEffect(() => {
    if (evaluationProjectIdRef.current == null || evaluationProjectIdRef.current === project.metadata.id) return;
    evaluationAbortControllerRef.current?.abort(new DOMException('Active project changed.', 'AbortError'));
  }, [project.metadata.id]);

  useEffect(() => {
    externalDebuggerRunFlushedFrozenOutputsRef.current = false;
    remoteDebuggerDiagnosticsRef.current.reset();
    activeGraphRequestIdRef.current = executorSession.getActiveGraphRunRequestId();
  }, [executorSession, project.metadata.id]);

  useEffect(() => {
    const resetSessionCaches = () => {
      externalDebuggerRunFlushedFrozenOutputsRef.current = false;
      remoteDebuggerDiagnosticsRef.current.reset();
    };
    const unsubscribeConnect = executorSession.subscribeLifecycle('connect', resetSessionCaches);
    const unsubscribeDisconnect = executorSession.subscribeLifecycle('disconnect', resetSessionCaches);

    return () => {
      unsubscribeConnect();
      unsubscribeDisconnect();
    };
  }, [executorSession]);

  const handleExecutorMessage: RemoteExecutorMessageHandler = useStableCallback((message, data, requestId, routing) => {
    if (routing?.managedLatest) return; // The managed transport uses the canonical projection adapter, including active tabs.
    if (store.get(projectState).metadata.id !== project.metadata.id) {
      return;
    }

    const sessionState = executorSession.getRuntimeState();
    const externalDebuggerTarget = sessionState.target?.type === 'external-debugger' ? sessionState.target : undefined;
    const routingBefore = routing?.before;
    const eventSummary = externalDebuggerTarget ? summarizeRemoteDebuggerEvent(message, data) : undefined;
    if (!routing) return;
    const sourceDisplayAllowed = routing.sourceDisplayAllowed !== false;
    // Identified internal requests still own results, traces and callbacks after
    // their canvas was replaced. Legacy/external frames cannot infer such an owner.
    if (!sourceDisplayAllowed && (!requestId || !isInternalExecutorTarget(sessionState.target))) return;
    if (executorRegistry.isBundleDebuggerRuntime(executorSession) && store.get(currentProjectLoadedRecordingState))
      return;
    if (externalDebuggerTarget && routing.projectId != null && routing.projectId !== project.metadata.id) return;
    const dispatchDecision = routing.decision;
    const shouldDispatchExecutionEvent = sourceDisplayAllowed && dispatchDecision.shouldDispatch;
    if (routing.diagnosticsIncomplete && shouldDispatchExecutionEvent) {
      snapshotWriter.mutate(markProjectExecutionDetailsIncomplete);
      if (requestId) responseTraceByRequestIdRef.current.delete(requestId);
    }
    if (
      externalDebuggerTarget &&
      shouldDispatchExecutionEvent &&
      !checkRemoteExecutionCompatibility({
        projectId: project.metadata.id,
        project: store.get(projectState),
        message,
        data,
        dirty: !!store.get(projectUnsavedChangesState)[project.metadata.id],
        notice: (text) =>
          store.set(remoteObservationNoticesState, (previous) =>
            previous[project.metadata.id] === text ? previous : { ...previous, [project.metadata.id]: text },
          ),
      })
    )
      return;
    // Legacy debuggers may omit request IDs. Release only the active request
    // whose terminal event the existing routing policy actually accepted.
    if (!requestId && shouldDispatchExecutionEvent && (message === 'done' || message === 'error')) {
      const activeRequestId = getActiveGraphRunRequestId(activeGraphRequestIdRef, executorSession);
      if (activeRequestId) {
        const session = editorRunSessions.current.get(activeRequestId);
        editorRunSessions.current.delete(activeRequestId);
        if (session) session.disposeInBackground();
      }
    }
    const routingAfter = routing.after;

    if (
      shouldFlushFrozenNodeOutputsForRemoteDebuggerEvent({
        alreadyFlushed: externalDebuggerRunFlushedFrozenOutputsRef.current,
        message,
        shouldDispatchExecutionEvent,
        target: externalDebuggerTarget,
      })
    ) {
      externalDebuggerRunFlushedFrozenOutputsRef.current = true;
      snapshotWriter.mutate((snapshot) => ({ ...snapshot, frozenNodeOutputs: {} }));
    }

    if (externalDebuggerTarget && routingBefore && routingAfter && eventSummary) {
      remoteDebuggerDiagnosticsRef.current.recordEvent({
        activeRequestId: activeGraphRequestIdRef.current,
        currentProjectId: project.metadata.id,
        decision: dispatchDecision,
        event: eventSummary,
        message,
        requestId,
        routingAfter,
        routingBefore,
        session: {
          status: sessionState.status,
          targetType: externalDebuggerTarget.type,
          url: externalDebuggerTarget.url,
        },
      });
    }

    switch (message) {
      case 'codeConsole':
        if (shouldDispatchExecutionEvent) {
          logCodeConsoleMessage(data as CodeConsoleMessage);
        }
        break;
      case 'nodeStart':
        if (shouldDispatchExecutionEvent) {
          eventDispatcher.nodeStart(data);
        }
        break;
      case 'nodeFinish':
        if (shouldDispatchExecutionEvent) {
          eventDispatcher.nodeFinish(data);
        }
        break;
      case 'nodeError':
        if (shouldDispatchExecutionEvent) {
          eventDispatcher.nodeError(data);
          if (eventSummary && isAbortLikeRemoteDebuggerNodeError(data)) {
            remoteDebuggerDiagnosticsRef.current.logUnexpectedAbortNodeError(eventSummary);
          }
        }
        break;
      case 'userInput':
        if (shouldDispatchExecutionEvent) {
          eventDispatcher.userInput(data);
        }
        break;
      case 'start':
        captureRemoteResponseTraceRootExecution(responseTraceByRequestIdRef.current, requestId, data);
        if (shouldDispatchExecutionEvent) {
          eventDispatcher.start(data);
          if (routing.diagnosticsIncomplete) snapshotWriter.mutate(markProjectExecutionDetailsIncomplete);
        }
        break;
      case 'done':
        executorSession.resolvePendingGraphExecution(requestId, (data as { results: unknown }).results as any);
        if (requestId) {
          webAppStoragePatchCallbacksByRequestIdRef.current.delete(requestId);
          responseTraceByRequestIdRef.current.delete(requestId);
        }
        clearActiveRemoteRunRequestIfMatches(activeGraphRequestIdRef, requestId);
        if (requestId === executorSession.getActiveGraphRunRequestId()) {
          executorSession.setActiveGraphRunRequestId(null);
        }
        if (shouldDispatchExecutionEvent) {
          eventDispatcher.done(data);
        }
        break;
      case 'rootRunCompleted':
        if (sourceDisplayAllowed) eventDispatcher.rootRunCompleted(data);
        break;
      case 'graphOutputsReady':
        emitRemoteResponseTrace(responseTraceByRequestIdRef.current, requestId, data, true);
        if (shouldDispatchExecutionEvent) {
          eventDispatcher.graphOutputsReady(data);
        }
        if (requestId) {
          webAppStoragePatchCallbacksByRequestIdRef.current.delete(requestId);
        }
        executorSession.resolvePendingGraphExecution(requestId, (data as { outputs: GraphOutputs }).outputs);
        break;
      case 'webAppStoragePatch': {
        const callback = requestId ? webAppStoragePatchCallbacksByRequestIdRef.current.get(requestId) : undefined;
        if (callback) {
          try {
            callback((data as ProcessEventMessageMap['webAppStoragePatch']).storagePatch);
          } catch (error) {
            handleError(error, 'Failed to apply web app storage returned by the executor.');
          }
        }
        break;
      }
      case 'abort':
        if (requestId) {
          webAppStoragePatchCallbacksByRequestIdRef.current.delete(requestId);
          emitRemoteResponseTrace(responseTraceByRequestIdRef.current, requestId, data, false, 'aborted');
          responseTraceByRequestIdRef.current.delete(requestId);
        }
        if (shouldDispatchExecutionEvent) {
          eventDispatcher.abort(data);
        }
        break;
      case 'graphAbort':
        emitRemoteResponseTrace(responseTraceByRequestIdRef.current, requestId, data, false, 'aborted');
        if (shouldDispatchExecutionEvent) {
          eventDispatcher.graphAbort(data);
        }
        break;
      case 'graphError':
        emitRemoteResponseTrace(responseTraceByRequestIdRef.current, requestId, data, false, 'error');
        if (shouldDispatchExecutionEvent) {
          eventDispatcher.graphError(data);
        }
        break;
      case 'partialOutput':
        if (shouldDispatchExecutionEvent) {
          eventDispatcher.partialOutput(data);
        }
        break;
      case 'llmCallFinished':
        collectRemoteAgentTraceEvent(responseTraceByRequestIdRef.current, requestId, 'llm-call-finished', data);
        if (shouldDispatchExecutionEvent) {
          eventDispatcher.llmCallFinished(data);
        }
        break;
      case 'llmChatOutputSnapshot':
        if (shouldDispatchExecutionEvent) {
          eventDispatcher.llmChatOutputSnapshot(data);
        }
        break;
      case 'llmProfileAttempt':
        collectRemoteAgentTraceEvent(responseTraceByRequestIdRef.current, requestId, 'llm-profile-attempt', data);
        if (shouldDispatchExecutionEvent) {
          eventDispatcher.llmProfileAttempt(data);
        }
        break;
      case 'toolCallFinished':
        collectRemoteAgentTraceEvent(responseTraceByRequestIdRef.current, requestId, 'tool-call-finished', data);
        if (shouldDispatchExecutionEvent) {
          eventDispatcher.toolCallFinished(data);
        }
        break;
      case 'progress':
        executorSession.reportPendingGraphProgress(requestId, (data as ProcessEventMessageMap['progress']).progress);
        if (shouldDispatchExecutionEvent) {
          eventDispatcher.progress(data);
        }
        break;
      case 'graphStart':
        captureRemoteResponseTraceRootExecution(responseTraceByRequestIdRef.current, requestId, data);
        if (shouldDispatchExecutionEvent) {
          eventDispatcher.graphStart(data);
        }
        break;
      case 'graphFinish':
        emitRemoteResponseTrace(responseTraceByRequestIdRef.current, requestId, data, false);
        if (shouldDispatchExecutionEvent) {
          eventDispatcher.graphFinish(data);
        }
        break;
      case 'nodeOutputsCleared':
        if (shouldDispatchExecutionEvent) {
          eventDispatcher.nodeOutputsCleared(data);
        }
        break;
      case 'streamingOutputWatchSummary':
        if (shouldDispatchExecutionEvent) {
          eventDispatcher.streamingOutputWatchSummary(data);
        }
        break;
      case 'trace':
        if (shouldDispatchExecutionEvent) {
          logRuntimeDebug('Remote graph trace', { trace: data });
        }
        break;
      case 'pause':
        if (shouldDispatchExecutionEvent) {
          eventDispatcher.pause(data);
        }
        break;
      case 'resume':
        if (shouldDispatchExecutionEvent) {
          eventDispatcher.resume(data);
        }
        break;
      case 'error':
        executorSession.rejectPendingGraphExecution(requestId, (data as { error: Error }).error);
        if (requestId) {
          webAppStoragePatchCallbacksByRequestIdRef.current.delete(requestId);
          emitRemoteResponseTrace(responseTraceByRequestIdRef.current, requestId, data, false, 'error');
          responseTraceByRequestIdRef.current.delete(requestId);
        }
        clearActiveRemoteRunRequestIfMatches(activeGraphRequestIdRef, requestId);
        if (requestId === executorSession.getActiveGraphRunRequestId()) {
          executorSession.setActiveGraphRunRequestId(null);
        }
        if (shouldDispatchExecutionEvent) {
          if ((data as { code?: string }).code === 'executor-result-unavailable')
            snapshotWriter.mutate((snapshot) =>
              loseProjectExecutionObservation(snapshot, data as { executionStatus?: string; error?: string }),
            );
          else eventDispatcher.error(data);
        }
        break;
      case 'nodeExcluded':
        if (shouldDispatchExecutionEvent) {
          eventDispatcher.nodeExcluded(data);
          if (eventSummary && shouldLogRemoteDebuggerNodeExcluded(eventSummary)) {
            remoteDebuggerDiagnosticsRef.current.logNodeExcluded(eventSummary);
          }
        }
        break;
    }
  });

  useEffect(() => {
    const subscribedProjectId = project.metadata.id;
    return executorSession.subscribeMessages(
      withRemoteEvaluationAccounting(
        evaluationEventCollectorsByRequestIdRef.current,
        (message, data, requestId, admission) => {
          // Request resources belong to the captured subscription, not the next
          // render's active canvas. Keep terminal accounting before the fence.
          accountRemoteRunSessionEvent(editorRunSessions.current, earlyResultRequestIdsRef.current, message, requestId);
          captureRemoteLocalExecutionTerminal(
            requestId == null ? undefined : localRecordingCapturesByRequestIdRef.current.get(requestId),
            message,
            data,
          );
          // A stable callback can already contain the next tab's render before
          // React disposes the old subscription. Fence on its captured owner.
          if (store.get(projectState).metadata.id === subscribedProjectId)
            return handleExecutorMessage(message, data, requestId, admission);
        },
      ),
    );
  }, [executorSession, handleExecutorMessage, project.metadata.id, store]);

  const tryRunGraph = async (options: EditorGraphRunOptions = {}): Promise<GraphOutputs | undefined> => {
    options.abortSignal?.throwIfAborted();
    const runSession = new EditorRunSession(options.abortSignal);
    let requestOwnsSession = false;
    try {
      const captured = captureEditorRun({
        project,
        currentGraph: graph,
        projectData,
        plugins: { appPluginStates: pluginStates, currentGraph: graph, registry: projectNodeRegistry },
        options,
        settings: savedSettings,
        context: projectContext,
      });
      store.get(projectsState);
      const bindingToken = store.get(projectBindingRegistryState).get(captured.projectId)?.token;
      const workspaceToken = store.get(projectBindingRegistryState).getWorkspaceToken();
      options = { ...captured.options, abortSignal: runSession.signal };
      const { contextValues, settings: runSettings } = captured;
      let sessionState = executorSession.getRuntimeState();
      const selectedTargetKey = getRemoteExecutorUploadSessionKey(sessionState);
      if (!sessionState.capabilities.canSendRun && options.waitForResults) {
        sessionState = await waitForExecutorSessionRunCapability(executorSession, undefined, runSession.signal);
        options.abortSignal?.throwIfAborted();
      }

      if (!sessionState.capabilities.canSendRun) {
        logRuntimeDebug('Remote graph run skipped because executor session cannot send runs.', {
          status: sessionState.status,
          target: sessionState.target?.type ?? 'none',
        });
        if (options.throwOnError) {
          throw new Error(`Executor cannot run graphs right now (status: ${sessionState.status}).`);
        }
        return undefined;
      }

      const graphToRun = captured.graphId;
      const connection = bindExecutorSessionRun(
        executorSession,
        sessionState,
        () =>
          executorRegistry.getRemoteDebuggerRuntime(captured.projectId) ??
          executorRegistry.getRuntime(captured.projectId),
      );
      const assertPreparationCurrent = () => {
        runSession.signal.throwIfAborted();
        if (
          store.get(projectBindingRegistryState).getWorkspaceToken() !== workspaceToken ||
          (bindingToken !== undefined &&
            !store.get(projectBindingRegistryState).isCurrent(captured.projectId, bindingToken))
        )
          throw new Error('The project binding changed while preparing the run. Run it again from the current tab.');
        if (
          isProjectObservingRemote(
            getProjectRemoteObservations(store.get(remoteObservationsState), captured.projectId),
            captured.projectId,
          )
        )
          throw new Error('This project is observing a remote run. Stop Remote Debugger before starting a local run.');
        const current = executorSession.getRuntimeState();
        if (getRemoteExecutorUploadSessionKey(current) !== selectedTargetKey)
          throw new Error('Executor changed while preparing the run. Run it again on the selected executor.');
        connection.assertCurrent();
        if (!store.get(projectsState).openedProjects[captured.projectId])
          throw new Error('The project was closed while preparing the run.');
      };
      const sendOwnedAbort = (requestId: RemoteRunRequestId) => {
        if (!connection.isCurrent()) return false;
        return remoteDebugger.send('abort', { requestId });
      };
      const bundleManifestPath = store.get(projectsState).openedProjects[project.metadata.id]?.bundleManifestPath;

      const entryDatasets =
        ioProvider.readProjectBundle && loadedProject.path
          ? datasetProvider.exportDatasetsForProject(project.metadata.id)
          : Promise.resolve([]);
      void entryDatasets.catch(() => {});
      const projectWithCurrentGraph = captured.project;

      let uploadPreparedProject: (() => void) | undefined;
      if (executorSession.getRuntimeState().capabilities.canUploadProject) {
        const projectToUpload = projectWithCurrentGraph;
        const settings = await fillMissingSettingsFromEnvironmentVariables(
          runSettings,
          projectNodeRegistry.getPlugins(),
          {
            environmentProvider,
            extraEnvVarNames: getLLMChatV2ApiKeyEnvVarNames(projectToUpload),
          },
        );

        uploadPreparedProject = () =>
          uploadRemoteExecutorProjectIfNeeded({
            cache: getRemoteExecutorUploadCacheForSocket(sessionState.socket),
            project: projectToUpload,
            projectData: projectWithCurrentGraph.data,
            sessionKey: getRemoteExecutorUploadSessionKey(executorSession.getRuntimeState()),
            settings,
            transport: {
              sendDynamicData: (payload) => remoteDebugger.send('set-dynamic-data', payload),
              sendStaticData: (id, dataValue) => remoteDebugger.sendRaw(`set-static-data:${id}:${dataValue}`),
            },
          });
      }

      const remoteLocalRecordingPersistence = await prepareEditorRecordingPersistence({
        project: projectWithCurrentGraph,
        graphId: graphToRun,
        source: 'node',
        eligible: recordExecutions && sessionState.target?.type === 'internal-hosted',
        projectPath: loadedProject.path,
        provider: localExecutionRecordingPersistence,
      });
      let remoteLocalRecordingRequestId: RemoteRunRequestId | undefined;
      const startRemoteLocalExecutionRecording = (requestId: RemoteRunRequestId) => {
        if (!remoteLocalRecordingPersistence) return;

        const capture: RemoteLocalExecutionRecordingCapture = {
          abortRequested: false,
          ...remoteLocalRecordingPersistence,
          graphId: graphToRun,
          isTerminal: false,
          project: projectWithCurrentGraph,
          projectId: project.metadata.id,
          recorder: new ExecutionRecorder(),
          recorderAbortController: new AbortController(),
          startedAt: performance.now(),
          createdAt: new Date().toISOString(),
          status: 'succeeded',
        };
        const recorderPromise = executorSession.recordSocketEvents((socket) =>
          capture.recorder.recordSocket(socket, {
            requestId,
            signal: capture.recorderAbortController.signal,
          }),
        );
        if (!recorderPromise) {
          void capture.provider.markUnavailable(capture.correlationId).catch((error) => {
            logRuntimeDebug('Remote editor recording could not attach to the executor socket.', {
              error,
              graphId: graphToRun,
              projectId: project.metadata.id,
            });
          });
          return;
        }

        remoteLocalRecordingRequestId = requestId;
        localRecordingCapturesByRequestIdRef.current.set(requestId, capture);
        const finalizedRecording = recorderPromise.then(
          () => finalizeRemoteLocalExecutionRecording(requestId),
          async (error) => {
            localRecordingCapturesByRequestIdRef.current.delete(requestId);
            await capture.provider.markUnavailable(capture.correlationId).catch((outcomeError) => {
              logRuntimeDebug('Remote editor run could not report its unavailable recording.', {
                error: outcomeError,
                graphId: graphToRun,
                projectId: project.metadata.id,
              });
            });
            logRuntimeDebug('Remote editor recording socket capture failed.', {
              error,
              graphId: graphToRun,
              projectId: project.metadata.id,
            });
          },
        );
        runSession.onDispose(() => finalizedRecording);
      };

      const selection = prepareEditorRunSelection({
        project: projectWithCurrentGraph,
        graphId: graphToRun,
        options,
        registry: projectNodeRegistry,
        previousRunData: lastRunData,
        frozen: getFrozenNodeOptionsForExecutorTarget(frozenNodeOutputs, graphToRun, sessionState.target),
      });
      const { runToNodeIds, preloadData } = selection;
      if (selection.preserveNodeIds) currentExecution.preserveNodeRunDataForNextStart(selection.preserveNodeIds);
      if (selection.suppressPreloadedNodeIds)
        currentExecution.suppressPreloadedNodeEventsForCurrentRun(selection.suppressPreloadedNodeIds);

      const ownRequest = (requestId: RemoteRunRequestId, awaitingResult = false) => {
        requestOwnsSession = true;
        editorRunSessions.current.set(requestId, runSession);
        if (!awaitingResult)
          runSession.bindCancellation(() => {
            sendOwnedAbort(requestId);
          });
        startRemoteLocalExecutionRecording(requestId);
      };

      const payload = {
        graphId: graphToRun,
        runToNodeIds,
        preloadData,
        frozenNodeOutputs: getFrozenNodeOutputsForExecutorRunPayload(frozenNodeOutputs, sessionState.target),
        contextValues,
        inputs: options.inputs,
        projectPath: loadedProject.path,
        projectBundle: await getDesktopBundleRunLocation(loadedProject.path, entryDatasets, bundleManifestPath),
        useEditorCache: true,
        captureNodeTimings: showNodeRunDurations,
        recordSubgraphProjectRuns: Boolean(remoteLocalRecordingPersistence),
        returnWhenGraphOutputsReady: options.returnWhenGraphOutputsReady,
        ...(remoteLocalRecordingPersistence == null
          ? {}
          : { llmProfileHealthExecutionCorrelationId: remoteLocalRecordingPersistence.correlationId }),
        ...(options.webAppStorage === undefined ? {} : { webAppStorage: options.webAppStorage }),
      };
      options.abortSignal?.throwIfAborted();
      assertPreparationCurrent();
      // Upload and dispatch are one synchronous sequence. Another preparation
      // cannot replace dynamic/static data between this upload and its run.
      uploadPreparedProject?.();

      if (options.waitForResults) {
        try {
          return await sendPendingRemoteGraphRunRequest({
            abortSignal: options.abortSignal,
            disconnectErrorMessage: 'Remote executor disconnected before the graph run could be sent.',
            executorSession,
            onRequestCreated: (requestId) => {
              activeGraphRequestIdRef.current = requestId;
              executorSession.setActiveGraphRunRequestId(requestId);
              ownRequest(requestId, true);
              if (options.onWebAppStoragePatch) {
                webAppStoragePatchCallbacksByRequestIdRef.current.set(requestId, options.onWebAppStoragePatch);
              }
              if (options.onResponseTrace) {
                responseTraceByRequestIdRef.current.set(requestId, {
                  callback: options.onResponseTrace,
                  events: [],
                  startedAt: Date.now(),
                  delivered: false,
                });
              }
            },
            onRequestSettled: (requestId) => {
              if (
                earlyResultRequestIdsRef.current.has(requestId) &&
                editorRunSessions.current.get(requestId) === runSession
              ) {
                runSession.bindCancellation(() => {
                  sendOwnedAbort(requestId);
                });
                return;
              }
              editorRunSessions.current.delete(requestId);
              runSession.disposeInBackground();
              webAppStoragePatchCallbacksByRequestIdRef.current.delete(requestId);
              if (!earlyResultRequestIdsRef.current.has(requestId)) {
                responseTraceByRequestIdRef.current.delete(requestId);
              }
              clearActiveRemoteRunRequestIfMatches(activeGraphRequestIdRef, requestId);
              if (requestId === executorSession.getActiveGraphRunRequestId()) {
                executorSession.setActiveGraphRunRequestId(null);
              }
            },
            onProgress: options.onProgress,
            payload,
            sendAbort: sendOwnedAbort,
            sendRun: (payload) => remoteDebugger.send('run', payload),
          });
        } catch (error) {
          const capture =
            remoteLocalRecordingRequestId == null
              ? undefined
              : localRecordingCapturesByRequestIdRef.current.get(remoteLocalRecordingRequestId);
          // A remote abort is expected to reject only after its root error or
          // done event. If a legacy executor cannot settle, leave the capture
          // attached for its socket-close owner rather than cutting off late
          // node diagnostics at the abort notification.
          if (capture && !capture.isTerminal && !capture.abortRequested) {
            capture.recorderAbortController.abort();
          }
          throw error;
        }
      }

      const runRequest = startActiveRemoteGraphRunRequest({
        activeRequestIdRef: activeGraphRequestIdRef,
        createRequestId: () => executorSession.createRemoteExecutionRequest(),
        payload,
        onRequestCreated: (requestId) => ownRequest(requestId),
        onRequestFailed: (requestId) => {
          if (editorRunSessions.current.get(requestId) === runSession) editorRunSessions.current.delete(requestId);
          requestOwnsSession = false;
          localRecordingCapturesByRequestIdRef.current.get(requestId)?.recorderAbortController.abort();
        },
        sendRun: (payload) => remoteDebugger.send('run', payload),
      });
      if (runRequest.type === 'sent') {
        executorSession.setActiveGraphRunRequestId(runRequest.requestId);
      }
      if (runRequest.type === 'send-failed') {
        currentExecution.clearNodeRunDataPreservationForNextStart();
        logRuntimeDebug('Remote graph run skipped because executor session disconnected before send.', {
          target: executorSession.getRuntimeState().target?.type ?? 'none',
        });
      }
      return undefined;
    } catch (e) {
      currentExecution.clearNodeRunDataPreservationForNextStart();
      if (options.throwOnError) {
        logRuntimeDebug('Remote graph run failed.', { error: e });
        throw e;
      }
      handleError(e, 'Failed to start remote graph run');
    } finally {
      if (!requestOwnsSession) await runSession.dispose();
    }
    return undefined;
  };

  const observeHostedEvaluationRun = useStableCallback((input: { projectId: ProjectId; run: EvaluationRun }) => {
    const existing = hostedEvaluationRunRef.current;
    if (existing && (existing.projectId !== input.projectId || existing.runId !== input.run.id)) {
      throw new Error('A Studio Server evaluation is already queued or running for this editor session.');
    }

    const observerId = hostedEvaluationObservationIdRef.current + 1;
    hostedEvaluationObservationIdRef.current = observerId;
    hostedEvaluationRunRef.current = { projectId: input.projectId, runId: input.run.id, observerId };
    const isActiveEvaluationProject = () => store.get(projectState).metadata.id === input.projectId;
    const updateActiveProjectEvaluationState = (update: Parameters<typeof setEvaluationsState>[0]): void => {
      if (isActiveEvaluationProject()) setEvaluationsState(update);
    };
    updateActiveProjectEvaluationState((state) => ({
      ...applyEvaluationRunSnapshot(state, input.run),
      runningSuiteId: input.run.suiteId,
    }));

    void (async () => {
      while (hostedEvaluationRunRef.current?.observerId === observerId) {
        await new Promise<void>((resolve) => setTimeout(resolve, 1_000));
        try {
          const refreshed = await evaluationRunStore.get({ projectId: input.projectId, runId: input.run.id });
          if (!refreshed) continue;
          const terminal =
            refreshed.executionStatus === 'completed' ||
            refreshed.executionStatus === 'canceled' ||
            refreshed.executionStatus === 'error';
          if (isActiveEvaluationProject()) {
            updateActiveProjectEvaluationState((state) => ({
              ...applyEvaluationRunSnapshot(state, refreshed),
              ...(terminal ? { runningSuiteId: undefined } : {}),
            }));
          }
          if (!terminal) continue;
          if (hostedEvaluationRunRef.current?.observerId === observerId) hostedEvaluationRunRef.current = null;
          if (isActiveEvaluationProject()) toast.info(formatEvaluationCompletionToast(refreshed));
          return;
        } catch (error) {
          logRuntimeDebug('Failed to refresh a Studio Server evaluation run.', {
            error,
            evaluationProjectId: input.projectId,
            runId: input.run.id,
          });
        }
      }
    })();
  });

  const tryRunEvaluation = useStableCallback(
    async ({
      suiteId,
      projectOverride,
      purpose,
    }: {
      suiteId: string;
      projectOverride?: Project;
      purpose: EvaluationRunPurpose;
    }) => {
      const {
        suite,
        dataset,
        project: projectForEvaluation,
      } = prepareEvaluationRun({
        suiteId,
        suites: evaluations.data.suites,
        datasets: evaluations.datasets,
        project: projectOverride ?? project,
        plugins: { appPluginStates: pluginStates, registry: projectNodeRegistry },
      });
      const evaluationProjectId = projectForEvaluation.metadata.id;
      // Capture before capability lookup or any other asynchronous preparation.
      // Only the WebSocket fallback uses this; hosted runs own a durable job.
      const evaluationConnection = bindExecutorSessionRun(
        executorSession,
        undefined,
        () =>
          executorRegistry.getRemoteDebuggerRuntime(evaluationProjectId) ??
          executorRegistry.getRuntime(evaluationProjectId),
      );
      const bundleManifestPath = store.get(projectsState).openedProjects[evaluationProjectId]?.bundleManifestPath;
      if (!evaluationProjectId)
        throw new Error('The loaded project is missing its project ID, so the evaluation cannot be stored.');
      const isActiveEvaluationProject = () => store.get(projectState).metadata.id === evaluationProjectId;
      const updateActiveProjectEvaluationState = (update: Parameters<typeof setEvaluationsState>[0]): void => {
        if (isActiveEvaluationProject()) setEvaluationsState(update);
      };

      // The editor currently tracks one durable hosted run so the global stop
      // action always addresses the right server-side job. Keep that fence even
      // if an operator disables the feature flag while the run is in flight;
      // otherwise a fallback evaluation could start and become impossible to
      // cancel from this editor session.
      if (hostedEvaluationRunRef.current) {
        throw new Error('A Studio Server evaluation is already queued or running for this editor session.');
      }
      const hostedCapability = hostedEvaluationCoordinator
        ? await hostedEvaluationCoordinator.getCapability()
        : undefined;
      if (hostedCapability?.enabled && hostedEvaluationCoordinator) {
        if (!loadedProject.path) {
          throw new Error(
            'Save this project before running it on Studio Server so the server can resolve project references safely.',
          );
        }

        const runKind = purpose === 'evaluation' ? 'evaluation' : 'execution benchmark';
        const projectSnapshot: Project = {
          ...projectForEvaluation,
          ...(projectData === undefined ? {} : { data: structuredClone(projectData) }),
        };
        const datasetsContents = serializeDatasets(await datasetProvider.exportDatasetsForProject(evaluationProjectId));
        const contextValues = getProjectContextValues(projectContext);
        for (const [name, value] of Object.entries(contextValues)) {
          assertPortableJson(value, `project context ${name}`);
        }
        const serializedProject = serializeProject(projectSnapshot);
        if (typeof serializedProject !== 'string') {
          throw new Error('Could not serialize the current project for Studio Server evaluation.');
        }
        const run = await hostedEvaluationCoordinator.submit({
          projectContents: serializedProject,
          projectPath: loadedProject.path,
          datasetsContents,
          evaluationData: evaluations.data,
          dataset,
          suiteId,
          purpose,
          contextValues: contextValues as Record<string, PortableJson>,
        });
        observeHostedEvaluationRun({ projectId: evaluationProjectId, run });
        toast.info(`Queued ${runKind} on Studio Server: ${suite.name}`);
        return run;
      }

      if (evaluationAbortControllerRef.current) {
        throw new Error('An evaluation is already running for this project.');
      }

      // Register before the asynchronous storage and executor preparation.
      // Otherwise switching projects during that work can start an evaluation
      // after its originating workspace has already gone away.
      const evaluationAbortController = new AbortController();
      evaluationAbortControllerRef.current = evaluationAbortController;
      evaluationProjectIdRef.current = evaluationProjectId;
      const ensureActiveEvaluationProject = () => {
        if (evaluationAbortController.signal.aborted) throw evaluationAbortController.signal.reason;
        if (
          isProjectObservingRemote(
            getProjectRemoteObservations(store.get(remoteObservationsState), evaluationProjectId),
            evaluationProjectId,
          )
        )
          throw new Error(
            'This project is observing a remote run. Stop Remote Debugger before starting an evaluation.',
          );
        if (isActiveEvaluationProject()) {
          evaluationConnection.assertCurrent();
          return;
        }

        const reason = new DOMException('Active project changed.', 'AbortError');
        evaluationAbortController.abort(reason);
        throw reason;
      };
      let runningToastId: ToastId | undefined;
      try {
        ensureActiveEvaluationProject();
        const entryDatasets =
          ioProvider.readProjectBundle && loadedProject.path
            ? datasetProvider.exportDatasetsForProject(evaluationProjectId)
            : Promise.resolve([]);
        void entryDatasets.catch(() => {});
        const runKind = purpose === 'evaluation' ? 'evaluation' : 'execution benchmark';
        runningToastId = toast.info(`Running ${runKind}: ${suite.name}`);
        currentExecution.onEvaluationStart();
        updateActiveProjectEvaluationState((state) => ({ ...state, runningSuiteId: suiteId, currentRun: undefined }));
        let recordingPersistenceFailureCount = 0;
        let uploadPreparedEvaluation: (() => void) | undefined;
        const finalizedRun = await executeEvaluationRunLifecycle({
          project: projectForEvaluation,
          projectId: evaluationProjectId,
          evaluationData: evaluations.data,
          dataset,
          suite,
          purpose,
          executionMode: 'remote',
          signal: evaluationAbortController.signal,
          runStore: evaluationRunStore,
          assertActive: ensureActiveEvaluationProject,
          prepare: async () => {
            const sessionState = executorSession.getRuntimeState();
            if (!sessionState.capabilities.canSendRun) {
              throw new Error(
                `Remote executor cannot accept an evaluation run right now (status: ${sessionState.status}, target: ${sessionState.target?.type ?? 'none'}).`,
              );
            }
            if (!sessionState.capabilities.canUploadProject) return;

            const settings = await fillMissingSettingsFromEnvironmentVariables(
              savedSettings,
              projectNodeRegistry.getPlugins(),
              {
                environmentProvider,
                extraEnvVarNames: getLLMChatV2ApiKeyEnvVarNames(projectForEvaluation),
              },
            );
            ensureActiveEvaluationProject();
            uploadPreparedEvaluation = prepareRemoteExecutorProjectUpload({
              cache: getRemoteExecutorUploadCacheForSocket(sessionState.socket),
              project: projectForEvaluation,
              projectData,
              sessionKey: getRemoteExecutorUploadSessionKey(sessionState),
              settings,
              transport: {
                sendDynamicData: (payload) => remoteDebugger.send('set-dynamic-data', payload),
                sendStaticData: (id, dataValue) => remoteDebugger.sendRaw(`set-static-data:${id}:${dataValue}`),
              },
            });
          },
          getExistingRun: (runId) => {
            const state = store.get(evaluationsState);
            return state.currentRun?.id === runId
              ? state.currentRun
              : state.runs.find((candidate) => candidate.id === runId);
          },
          getRecordingPersistenceFailureCount: () => recordingPersistenceFailureCount,
          onStorageFault: (kind, error) => {
            logRuntimeDebug(`Remote evaluation ${kind} persistence failed.`, {
              error,
              suiteId,
              projectId: evaluationProjectId,
            });
          },
          onEvent: (event) => {
            // Keep the selected run continuous across the terminal snapshot
            // and the asynchronous recording/history persistence that follows.
            updateActiveProjectEvaluationState((state) => applyEvaluationRunEvent(state, event));
          },
          runGraph: async ({ graphId, inputs, project: evaluationProject, signal, metadata }) => {
            const startedAt = Date.now();
            if (signal?.aborted) throw signal.reason;
            let requestId: RemoteRunRequestId | undefined;
            const captured = createEvaluationEventCollector('full');
            const recorder = new ExecutionRecorder();
            const recordingAbortController = new AbortController();
            let recorderPromise: Promise<void> | undefined;
            const disposeIncompleteRecordingCapture = () => {
              // A request-level error is delivered on the same socket as its
              // recording. Do not dispose the listener merely because the
              // pending-request promise rejected: the matching terminal frame
              // may be the evidence we are about to persist. A run which
              // never emitted a root terminal cannot produce a completed
              // recording, so it is safe to release its capture instead.
              const hasRootTerminal = recorder.events.some((event) => event.type === 'done' || event.type === 'error');
              if (!hasRootTerminal) {
                recordingAbortController.abort();
              }
            };
            const persistRecording = createEvaluationRecordingPersistence({
              recorder,
              store: evaluationRunStore,
              projectId: evaluationProjectId,
              metadata,
              onFailure: (error) => {
                recordingPersistenceFailureCount += 1;
                logRuntimeDebug('Remote evaluation recording was not retained.', {
                  error,
                  graphId,
                  evaluationRunId: metadata.evaluationRunId,
                });
              },
            });
            try {
              return await executeEvaluationGraph({
                captured,
                startedAt,
                signal,
                persistRecording,
                settleCapture: async (failed) => {
                  if (failed) disposeIncompleteRecordingCapture();
                  await recorderPromise;
                },
                execute: async () =>
                  sendPendingRemoteGraphRunRequest({
                    abortSignal: signal,
                    disconnectErrorMessage:
                      'Remote executor disconnected before the evaluation graph run could be sent.',
                    executorSession,
                    onRequestCreated: (createdRequestId) => {
                      ensureActiveEvaluationProject();
                      requestId = createdRequestId;
                      evaluationEventCollectorsByRequestIdRef.current.set(createdRequestId, captured);
                      recorderPromise = executorSession.recordSocketEvents((socket) =>
                        recorder.recordSocket(socket, {
                          requestId: createdRequestId,
                          signal: recordingAbortController.signal,
                        }),
                      );
                    },
                    payload: {
                      graphId,
                      inputs: evaluationInputsToGraphOutputs(evaluationProject, graphId, inputs),
                      contextValues: getProjectContextValues(projectContext),
                      projectPath: loadedProject.path,
                      projectBundle: await getDesktopBundleRunLocation(
                        loadedProject.path,
                        entryDatasets,
                        bundleManifestPath,
                      ),
                      captureNodeTimings: showNodeRunDurations,
                      evaluation: metadata,
                    },
                    sendAbort: (createdRequestId) =>
                      evaluationConnection.isCurrent() && remoteDebugger.send('abort', { requestId: createdRequestId }),
                    sendRun: (payload) => {
                      ensureActiveEvaluationProject();
                      // No await between restoring this prepared definition and
                      // dispatch. Other requests may have replaced the upload slot.
                      uploadPreparedEvaluation?.();
                      return remoteDebugger.send('run', payload);
                    },
                  }),
              });
            } finally {
              disposeIncompleteRecordingCapture();
              if (requestId !== undefined) evaluationEventCollectorsByRequestIdRef.current.delete(requestId);
            }
          },
        });
        updateActiveProjectEvaluationState((state) => ({
          ...applyEvaluationRunSnapshot(state, finalizedRun),
          runningSuiteId: undefined,
        }));
        if (store.get(projectState).metadata.id === evaluationProjectId) {
          toast.info(formatEvaluationCompletionToast(finalizedRun));
        }
        return finalizedRun;
      } catch (error) {
        updateActiveProjectEvaluationState((state) => ({ ...state, runningSuiteId: undefined }));
        if (!evaluationAbortController.signal.aborted && isActiveEvaluationProject()) {
          handleError(error, 'Failed to run evaluation');
        }
        return undefined;
      } finally {
        if (runningToastId !== undefined) toast.dismiss(runningToastId);
        if (evaluationAbortControllerRef.current === evaluationAbortController) {
          evaluationAbortControllerRef.current = null;
          evaluationProjectIdRef.current = null;
        }
      }
    },
  );

  const tryRetryInterruptedEvaluation = useStableCallback(
    async ({ runId, jobIds }: { runId: string; jobIds: readonly string[] }) => {
      if (!hostedEvaluationCoordinator) {
        throw new Error('Retrying interrupted trials is available only for hosted Studio Server evaluations.');
      }
      const uniqueJobIds = [...new Set(jobIds)];
      if (uniqueJobIds.length === 0) throw new Error('Select one or more interrupted trials to retry.');
      const activeRun = hostedEvaluationRunRef.current;
      if (activeRun && activeRun.runId !== runId) {
        throw new Error('A different Studio Server evaluation is already queued or running for this editor session.');
      }

      const run = await hostedEvaluationCoordinator.retryInterrupted({
        projectId: project.metadata.id,
        runId,
        jobIds: uniqueJobIds,
      });
      if (!run) {
        throw new Error('This hosted Evaluation is no longer available. Refresh the Runs tab and try again.');
      }
      observeHostedEvaluationRun({ projectId: project.metadata.id, run });
      toast.info(`Requeued ${uniqueJobIds.length} interrupted hosted trial${uniqueJobIds.length === 1 ? '' : 's'}.`);
      return run;
    },
  );

  function tryAbortGraph() {
    const hostedRun = hostedEvaluationRunRef.current;
    if (hostedRun?.projectId === project.metadata.id && hostedEvaluationCoordinator) {
      void hostedEvaluationCoordinator
        .requestCancel(hostedRun)
        .then((run) => {
          if (!run || store.get(projectState).metadata.id !== hostedRun.projectId) return;
          const terminal =
            run.executionStatus === 'completed' ||
            run.executionStatus === 'canceled' ||
            run.executionStatus === 'error';
          if (terminal && hostedEvaluationRunRef.current?.observerId === hostedRun.observerId) {
            hostedEvaluationRunRef.current = null;
          }
          setEvaluationsState((state) => ({
            ...applyEvaluationRunSnapshot(state, run),
            ...(terminal ? { runningSuiteId: undefined } : {}),
          }));
        })
        .catch((error) => handleError(error, 'Failed to cancel the Studio Server evaluation'));
      return;
    }
    if (evaluationAbortControllerRef.current) {
      evaluationAbortControllerRef.current.abort(new DOMException('Evaluation canceled.', 'AbortError'));
      return;
    }
    const sessionState = executorSession.getRuntimeState();
    if (!sessionState.capabilities.canSendAbort) {
      logRuntimeDebug('Remote graph abort skipped because executor session cannot send abort.', {
        status: sessionState.status,
        target: sessionState.target?.type ?? 'none',
      });
      return;
    }

    logRuntimeInfo('Aborting via remote debugger');
    const requestId = getActiveGraphRunRequestId(activeGraphRequestIdRef, executorSession);
    const abortSent = remoteDebugger.send('abort', requestId ? { requestId } : undefined);
    if (!abortSent) {
      logRuntimeDebug('Remote graph abort skipped because executor session disconnected before send.', {
        target: executorSession.getRuntimeState().target?.type ?? 'none',
      });
    }
  }

  function tryPauseGraph() {
    const sessionState = executorSession.getRuntimeState();
    if (!sessionState.capabilities.canSendPause) {
      logRuntimeDebug('Remote graph pause skipped because executor session cannot send pause.', {
        status: sessionState.status,
        target: sessionState.target?.type ?? 'none',
      });
      return;
    }

    logRuntimeInfo('Pausing via remote debugger');
    const requestId = getActiveGraphRunRequestId(activeGraphRequestIdRef, executorSession);
    const pauseSent = remoteDebugger.send('pause', requestId ? { requestId } : undefined);
    if (!pauseSent) {
      logRuntimeDebug('Remote graph pause skipped because executor session disconnected before send.', {
        target: executorSession.getRuntimeState().target?.type ?? 'none',
      });
    }
  }

  function tryResumeGraph() {
    const sessionState = executorSession.getRuntimeState();
    if (!sessionState.capabilities.canSendResume) {
      logRuntimeDebug('Remote graph resume skipped because executor session cannot send resume.', {
        status: sessionState.status,
        target: sessionState.target?.type ?? 'none',
      });
      return;
    }

    logRuntimeInfo('Resuming via remote debugger');
    const requestId = getActiveGraphRunRequestId(activeGraphRequestIdRef, executorSession);
    const resumeSent = remoteDebugger.send('resume', requestId ? { requestId } : undefined);
    if (!resumeSent) {
      logRuntimeDebug('Remote graph resume skipped because executor session disconnected before send.', {
        target: executorSession.getRuntimeState().target?.type ?? 'none',
      });
    }
  }

  const submitUserInput = useStableCallback(
    (nodeId: NodeId, answers: StringArrayDataValue, prompt?: LatestDebuggerPrompt) => {
      // A captured managed prompt must never fall back to legacy node-ID input
      // after selection, tab, or transport ownership has changed.
      if (prompt) {
        const controls = getManagedLatestControlState(
          store,
          executorRegistry,
          executorSession,
          store.get(projectState).metadata.id,
          JSON.stringify([prompt.target.owner, prompt.target.incarnation, prompt.target.rootRunId]),
        );
        if (!controls || controls.readOnly || !controls.graphRunning) return;
        executorSession.sendLatestPrompt(prompt.target, prompt.promptId, answers);
        return;
      }
      if (executorSession.getLatestDebuggerState()) return;
      const requestId = getActiveGraphRunRequestId(activeGraphRequestIdRef, executorSession);
      const inputSent = remoteDebugger.send(
        'user-input',
        requestId ? { nodeId, answers, requestId } : { nodeId, answers },
      );
      if (!inputSent) {
        logRuntimeDebug('Remote user input skipped because executor session disconnected before send.', {
          target: executorSession.getRuntimeState().target?.type ?? 'none',
        });
      }
      setUserInputQuestions((q) =>
        produce(q, (draft) => {
          delete draft[nodeId];
        }),
      );
    },
  );

  return {
    remoteDebugger,
    tryRunGraph,
    tryAbortGraph,
    tryPauseGraph,
    tryResumeGraph,
    active: remoteDebugger.sessionState.capabilities.canSendRun,
    tryRunEvaluation,
    submitUserInput,
    tryRetryInterruptedEvaluation,
  };
}

function getActiveGraphRunRequestId(
  activeGraphRequestIdRef: RefObject<RemoteRunRequestId | null>,
  executorSession: ExecutorSessionRuntime,
): RemoteRunRequestId | null {
  return activeGraphRequestIdRef.current ?? executorSession.getActiveGraphRunRequestId();
}

function getRemoteExecutorUploadSessionKey(
  sessionState: ReturnType<ExecutorSessionRuntime['getRuntimeState']>,
): string {
  return `${sessionState.target?.type ?? 'none'}:${sessionState.url}`;
}

function logCodeConsoleMessage(message: CodeConsoleMessage) {
  switch (message.level) {
    case 'debug':
      console.debug(...message.args);
      break;
    case 'error':
      console.error(...message.args);
      break;
    case 'info':
      console.info(...message.args);
      break;
    case 'warn':
      console.warn(...message.args);
      break;
    case 'log':
    default:
      console.log(...message.args);
      break;
  }
}
