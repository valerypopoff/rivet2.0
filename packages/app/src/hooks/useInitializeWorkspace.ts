import { useState } from 'react';
import { useSetAtom } from 'jotai';
import { toast } from 'react-toastify';
import useAsyncEffect from 'use-async-effect';
import {
  initializeStorageGroups,
  configureHybridStorageBackend,
  flushHybridStorageGroup,
  getWorkspaceRecoveryStorage,
  initializeWorkspaceRecovery,
  type AsyncStorageBackend,
} from '../state/storage.js';
import { clearLegacyInvalidOpenAiApiKeyPlaceholder } from '../state/settings.js';
import {
  evaluationLibraryState,
  evaluationLibrarySyncIssueState,
  initializeEvaluationLibraryState,
} from '../state/evaluations.js';
import { useEvaluationStore } from '../providers/ProvidersContext.js';
import { useRivetAppHostCallbacks } from '../providers/HostCallbacksContext.js';
import { handleError } from '../utils/errorHandling.js';
import { useStableCallback } from './useStableCallback.js';
import { retryWorkspaceInitialization } from '../state/storage/workspaceRecoveryRetry.js';
import { WorkspaceRecoveryAccessError, WorkspaceRecoveryDataError } from '../state/storage/workspaceRecovery.js';

/** Only the current persistence owner may hydrate editor state or publish readiness. */
export function useInitializeWorkspace(storage?: AsyncStorageBackend): {
  loading: boolean;
  error?: string;
  canChooseRecovery: boolean;
  retry: () => void;
} {
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [canChooseRecovery, setCanChooseRecovery] = useState(false);
  const [retryRevision, setRetryRevision] = useState(0);
  const evaluationStore = useEvaluationStore();
  const [initializedSource, setInitializedSource] = useState<{
    evaluationStore: typeof evaluationStore;
    storage: AsyncStorageBackend | undefined;
  }>();
  const { onInitializationError } = useRivetAppHostCallbacks();
  const reportInitializationError = useStableCallback(async (error: unknown) => {
    try {
      await onInitializationError?.(error);
    } catch (callbackError) {
      handleError(callbackError, 'Hosted onInitializationError callback failed', { toastError: false });
    }
  });
  const setEvaluationLibrary = useSetAtom(evaluationLibraryState);
  const initializeEvaluations = useSetAtom(initializeEvaluationLibraryState);
  const setEvaluationLibrarySyncIssue = useSetAtom(evaluationLibrarySyncIssueState);

  useAsyncEffect(
    async (isMounted) => {
      setIsLoading(true);
      setError(undefined);
      setCanChooseRecovery(false);
      // A replacement host must not inherit an unresolved issue from the old store.
      setEvaluationLibrarySyncIssue(undefined);
      let recovery = getWorkspaceRecoveryStorage();
      const isCurrent = () => isMounted() && getWorkspaceRecoveryStorage() === recovery;
      try {
        configureHybridStorageBackend(storage);
        recovery = getWorkspaceRecoveryStorage();
        const local = evaluationStore.localLibrary;
        let unavailablePreferences: string[] = [];

        await retryWorkspaceInitialization(async () => {
          unavailablePreferences = await initializeStorageGroups(isCurrent, local && !storage);
          if (!isCurrent()) return;
          await initializeWorkspaceRecovery(isCurrent);
          if (!isCurrent()) return;

          // A managed host must hydrate its own tenant's library before mounting.
          if (local) return;
          const initialization = await evaluationStore.initialize?.();
          if (!isCurrent()) return;
          if (initialization?.warning) console.warn(initialization.warning);
          const library = await evaluationStore.getLibrary();
          if (!isCurrent()) return;
          setEvaluationLibrary(library);
        }, isCurrent);
        if (!isCurrent()) return;
        if (unavailablePreferences.length) {
          toast.warning(
            `Rivet could not load some settings (${unavailablePreferences.join(', ')}). Changes to those settings will only last for this session. Restart Rivet to try again.`,
            { toastId: 'session-only-preferences', autoClose: false },
          );
        }
        if (clearLegacyInvalidOpenAiApiKeyPlaceholder()) {
          // The obsolete value is already removed in memory. A failed save is
          // reported by hybrid storage and must not restart workspace recovery.
          void flushHybridStorageGroup('recoil-persist').catch(() => undefined);
        }
        initializeEvaluations(local ? evaluationStore : undefined, isCurrent);
        setInitializedSource({ evaluationStore, storage });
        setIsLoading(false);
      } catch (error) {
        if (!isCurrent()) return;
        const message = error instanceof Error ? error.message : String(error);
        handleError(error, 'Failed to initialize persistent workspace data', { toastError: false });
        setInitializedSource({ evaluationStore, storage });
        setError(message || 'Unknown persistence error');
        setCanChooseRecovery(
          error instanceof WorkspaceRecoveryAccessError ||
            (error instanceof WorkspaceRecoveryDataError && error.canChooseRecovery),
        );
        setIsLoading(false);
        void reportInitializationError(error);
      }
    },
    [
      evaluationStore,
      initializeEvaluations,
      reportInitializationError,
      setEvaluationLibrary,
      setEvaluationLibrarySyncIssue,
      storage,
      retryRevision,
    ],
  );

  const sourceIsCurrent =
    initializedSource?.evaluationStore === evaluationStore && initializedSource.storage === storage;
  return {
    loading: isLoading || !sourceIsCurrent,
    error,
    canChooseRecovery,
    retry: () => setRetryRevision((revision) => revision + 1),
  };
}
