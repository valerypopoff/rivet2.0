import { newId, type RuntimeSettings } from '@valerypopoff/rivet2-core';
import { useStore } from 'jotai';
import { cloneDeep } from 'lodash-es';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  createGraphBuilderSessionCapture,
  type GraphBuilderEditorContext,
  prepareGraphBuilderCommit,
  tryCommitGraphBuilderDraftState,
} from '../features/graphBuilder/editorGateway.js';
import { captureEvaluationCases, type GraphBuilderCase } from '../features/graphBuilder/evaluationCases.js';
import type { GraphBuilderEditScope } from '../features/graphBuilder/editScope.js';
import { graphBuilderBaseIdentityMatches, toPortableBaseIdentity } from '../features/graphBuilder/identity.js';
import {
  createGraphBuilderSessionRuntime,
  type GraphBuilderSessionRuntime,
} from '../features/graphBuilder/sessionRuntime.js';
import { createGraphBuilderPolicyRunner } from '../features/graphBuilder/policyRunner.js';
import {
  isGraphBuilderTerminalViewState,
  type GraphBuilderMessage,
  type GraphBuilderSessionController,
  type GraphBuilderSessionViewState,
} from '../features/graphBuilder/sessionController.js';
import { waitForGraphBuilderTask } from '../features/graphBuilder/sessionTask.js';
import { useEnvironmentProvider } from '../providers/ProvidersContext.js';
import { frozenNodeOutputsState } from '../state/dataFlow.js';
import { evaluationLibraryLoadState, evaluationLibraryState } from '../state/evaluations.js';
import { selectedNodesState } from '../state/graphBuilder.js';
import { activeGraphBuilderSessionOwnerState, rememberGraphBuilderModelState } from '../state/graphBuilderAi.js';
import { settingsState } from '../state/settings.js';
import { fillMissingSettingsFromEnvironmentVariables } from '../utils/tauri.js';

type GraphBuilderSession = {
  conversation?: GraphBuilderMessage[];
  trace?: ReturnType<GraphBuilderSessionController['getTrace']> &
    Pick<GraphBuilderEditorContext['assistModel'], 'model' | 'provider' | 'reasoning'>;
  getReviewGraph?: GraphBuilderSessionRuntime['getReviewGraph'];
  capturedModelDisplayName?: string;
  sessionId?: string;
  state?: GraphBuilderSessionViewState;
};

/**
 * React ownership adapter for the host-owned Graph Builder session. It deliberately
 * keeps the controller, credential-bearing runtime settings, and private draft
 * out of Jotai and out of the authoritative editor graph until Apply.
 */
export function useAiGraphBuilder() {
  const store = useStore();
  const environmentProvider = useEnvironmentProvider();
  const [session, setSession] = useState<GraphBuilderSession>({});
  const [selectedCases, setSelectedCases] = useState<GraphBuilderCase[]>([]);
  const controllerRef = useRef<GraphBuilderSessionController>();
  const startupAbortRef = useRef<AbortController>();
  const unsubscribeRef = useRef<() => void>();
  const sessionIdRef = useRef<string>();
  const mountedRef = useRef(true);

  const releaseOwnership = useCallback(
    (sessionId: string) => {
      const owner = store.get(activeGraphBuilderSessionOwnerState);
      if (owner?.sessionId === sessionId) {
        store.set(activeGraphBuilderSessionOwnerState, undefined);
      }
    },
    [store],
  );

  const disposeController = useCallback(() => {
    const controller = controllerRef.current;
    const startupAbort = startupAbortRef.current;
    unsubscribeRef.current?.();
    unsubscribeRef.current = undefined;
    controllerRef.current = undefined;
    startupAbortRef.current = undefined;
    startupAbort?.abort('Graph Builder session disposed');
    void controller?.discard();
    const sessionId = controller?.sessionId ?? sessionIdRef.current;
    if (sessionId) {
      releaseOwnership(sessionId);
    }
  }, [releaseOwnership]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      disposeController();
    };
  }, [disposeController]);

  const start = useCallback(
    async (request: string, editScope: GraphBuilderEditScope): Promise<void> => {
      if (controllerRef.current || startupAbortRef.current || !request.trim()) {
        return;
      }

      const selectedNodeIds = [...store.get(selectedNodesState)];
      const captureContext = createGraphBuilderSessionCapture(store);
      let initialContext: GraphBuilderEditorContext;
      try {
        initialContext = captureContext();
      } catch {
        const failedSessionId = newId();
        setSession({
          sessionId: failedSessionId,
          state: failedSessionState(
            failedSessionId,
            'editor-context-capture-failed',
            'Rivet could not safely capture the current project for Graph Builder.',
          ),
        });
        return;
      }
      if (!initialContext.eligibility.eligible) {
        setSession({
          capturedModelDisplayName: initialContext.assistModel.displayName,
          state: failedSessionState(newId(), 'ineligible', initialContext.eligibility.reason),
        });
        return;
      }
      if (initialContext.assistModel.missingConfiguration) {
        setSession({
          capturedModelDisplayName: initialContext.assistModel.displayName,
          state: failedSessionState(
            newId(),
            'invalid-model-configuration',
            initialContext.assistModel.missingConfiguration,
          ),
        });
        return;
      }

      const examples =
        selectedCases.length && !store.get(evaluationLibraryLoadState)
          ? captureEvaluationCases(
              initialContext.snapshot.authoringProject,
              initialContext.base.activeGraphId,
              store.get(evaluationLibraryState),
              selectedCases,
            )
          : undefined;
      if (selectedCases.length && !examples) {
        setSession({
          state: failedSessionState(
            newId(),
            'invalid-cases',
            'The selected cases changed or are unavailable. Start over and reselect them in Checks.',
          ),
        });
        return;
      }

      store.set(rememberGraphBuilderModelState);
      const sessionId = newId();
      sessionIdRef.current = sessionId;
      const startupAbort = new AbortController();
      startupAbortRef.current = startupAbort;
      store.set(activeGraphBuilderSessionOwnerState, {
        projectId: initialContext.base.projectId,
        sessionId,
      });
      setSession({
        capturedModelDisplayName: initialContext.assistModel.displayName,
        sessionId,
        state: {
          status: 'gathering-context',
          sessionId,
          policyAttempts: 0,
          progress: 'Preparing the private Graph Builder session…',
        },
      });

      try {
        const runtimeSettingsResult = await waitForGraphBuilderTask(
          fillMissingSettingsFromEnvironmentVariables(store.get(settingsState), [], {
            environmentProvider,
          }),
          startupAbort.signal,
        );
        if (startupAbort.signal.aborted || !mountedRef.current) {
          releaseOwnership(sessionId);
          return;
        }

        const runtimeSettings = Object.freeze(cloneDeep(runtimeSettingsResult)) as Readonly<RuntimeSettings>;
        const currentOwner = store.get(activeGraphBuilderSessionOwnerState);
        if (currentOwner?.sessionId !== sessionId || currentOwner.projectId !== initialContext.base.projectId) {
          setSession({
            capturedModelDisplayName: initialContext.assistModel.displayName,
            sessionId,
            state: conflictedSessionState(sessionId, initialContext.base, initialContext.base.projectFingerprint),
          });
          return;
        }

        const context = captureContext(sessionId);
        if (!context.eligibility.eligible || !graphBuilderBaseIdentityMatches(initialContext.base, context.base)) {
          setSession({
            capturedModelDisplayName: initialContext.assistModel.displayName,
            sessionId,
            state: conflictedSessionState(sessionId, initialContext.base, context.base.projectFingerprint),
          });
          releaseOwnership(sessionId);
          return;
        }

        const policyRunner = createGraphBuilderPolicyRunner();
        const { controller, getReviewGraph } = createGraphBuilderSessionRuntime({
          sessionId,
          request: request.trim(),
          base: context.base,
          editScope,
          examples,
          compareOriginal: true,
          isFrozen: (graphId, nodeId) => !!store.get(frozenNodeOutputsState)[graphId]?.[nodeId],
          selectedNodeIds,
          authoringProject: context.snapshot.authoringProject,
          referencedProjects: context.referencedProjects,
          registry: context.registry,
          projectDataManifest: context.snapshot.projectDataManifest,
          authoringPreferences: {
            applyDefaultNodeColors: context.authoringPreferences.applyDefaultNodeColors,
          },
          mutableBoundaryGraphIds: context.snapshot.transientGraph ? [context.base.activeGraphId] : [],
          executePolicy: (turn, abortSignal, reportActivity, onDispatch) =>
            policyRunner.execute(turn, {
              assistModel: context.assistModel,
              runtimeSettings,
              abortSignal,
              onActivity: reportActivity,
              onDispatch,
            }),
          verifyIdentity: () => {
            const live = captureContext(sessionId);
            return {
              matches: live.eligibility.eligible && graphBuilderBaseIdentityMatches(context.base, live.base),
              currentFingerprint: live.base.projectFingerprint,
            };
          },
          commit: ({ draft, draftRevision, summary }) => {
            const prepared = prepareGraphBuilderCommit({
              base: context.base,
              commitId: `${sessionId}:commit`,
              ownerSessionId: sessionId,
              draft,
              draftRevision,
              summary,
            });
            return store.set(tryCommitGraphBuilderDraftState, {
              prepared,
            });
          },
        });

        if (startupAbortRef.current !== startupAbort || startupAbort.signal.aborted) {
          releaseOwnership(sessionId);
          return;
        }
        startupAbortRef.current = undefined;
        controllerRef.current = controller;
        unsubscribeRef.current = controller.subscribe((nextState) => {
          if (!mountedRef.current || controllerRef.current?.sessionId !== nextState.sessionId) {
            return;
          }
          setSession({
            capturedModelDisplayName: context.assistModel.displayName,
            sessionId,
            state: nextState,
            conversation: controller.getConversation(),
            trace: {
              ...controller.getTrace(),
              provider: context.assistModel.provider,
              model: context.assistModel.model,
              reasoning: context.assistModel.reasoning,
            },
            ...('preview' in nextState || ('retainedPreview' in nextState && nextState.retainedPreview)
              ? { getReviewGraph }
              : {}),
          });
          if (isGraphBuilderTerminalViewState(nextState)) {
            releaseOwnership(sessionId);
          }
        });
        await controller.start();
      } catch {
        if (!startupAbort.signal.aborted && mountedRef.current) {
          setSession({
            capturedModelDisplayName: initialContext.assistModel.displayName,
            sessionId,
            state: failedSessionState(
              sessionId,
              'session-start-failed',
              'Rivet could not start a safe Graph Builder session.',
            ),
          });
        }
        releaseOwnership(sessionId);
      } finally {
        if (startupAbortRef.current === startupAbort) {
          startupAbortRef.current = undefined;
        }
      }
    },
    [environmentProvider, releaseOwnership, selectedCases, store],
  );

  const resume = useCallback(async (answer: string) => {
    const controller = controllerRef.current;
    const state = controller?.getState();
    if (controller && state?.status === 'awaiting-user') {
      await controller.resume(state.resumeToken, answer);
    }
  }, []);

  const previewId = session.state?.status === 'ready-for-preview' ? session.state.preview.previewId : undefined;
  const refine = useCallback(
    async (request: string) => {
      if (previewId) await controllerRef.current?.refine(request, previewId);
    },
    [previewId],
  );

  const undoLastEdit = useCallback(async () => {
    if (previewId) await controllerRef.current?.undoLastEdit(previewId);
  }, [previewId]);

  const apply = useCallback(
    async (approval?: { acceptUnverifiedRevision: number }) => {
      if (previewId) await controllerRef.current?.apply({ previewId, ...approval });
    },
    [previewId],
  );

  const discard = useCallback(async () => {
    await controllerRef.current?.discard();
  }, []);

  const cancel = useCallback(async () => {
    // The controller releases ownership on terminal states only. Canceling a
    // refinement can return to an applicable preview in the same session.
    if (controllerRef.current) return controllerRef.current.cancel();
    const startupAbort = startupAbortRef.current;
    const sessionId = sessionIdRef.current;
    if (!startupAbort || !sessionId) return;
    startupAbort.abort('Graph Builder canceled');
    releaseOwnership(sessionId);
    if (mountedRef.current) {
      setSession((current) => ({
        ...current,
        state: { status: 'canceled', sessionId, result: { status: 'canceled' } },
      }));
    }
  }, [releaseOwnership]);

  const reset = useCallback(async () => {
    const state = controllerRef.current?.getState();
    if (state?.status === 'committing') {
      return;
    }
    disposeController();
    sessionIdRef.current = undefined;
    setSelectedCases([]);
    setSession({});
  }, [disposeController]);

  return {
    ...session,
    selectedCases,
    setSelectedCases,
    apply,
    cancel,
    discard,
    reset,
    refine,
    undoLastEdit,
    resume,
    start,
  };
}

function failedSessionState(sessionId: string, code: string, userMessage: string): GraphBuilderSessionViewState {
  return {
    status: 'failed',
    sessionId,
    result: {
      status: 'failed',
      failure: { code, userMessage },
      diagnostics: [],
    },
  };
}

function conflictedSessionState(
  sessionId: string,
  base: Parameters<typeof prepareGraphBuilderCommit>[0]['base'],
  currentFingerprint: string,
): GraphBuilderSessionViewState {
  return {
    status: 'conflicted',
    sessionId,
    result: {
      status: 'conflicted',
      base: toPortableBaseIdentity(base),
      currentFingerprint,
    },
  };
}
