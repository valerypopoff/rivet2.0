import { createContext, useContext, useMemo, type FC, type ReactNode } from 'react';
import { type IOProvider, type EvaluationProjectFileData } from '../io/IOProvider.js';
import type { ProjectExecutorMode } from '../utils/projectExecutorMode.js';
import type { OpenedProjectSynchronizationPolicy } from '../utils/openedProjectSynchronization.js';
import type { WorkflowReferenceIncompleteReason } from '../../../studio-server-shared/workflow-reference-diagnostics.js';
import {
  type DatasetProvider,
  type AudioProvider,
  type ProjectId,
  type GraphId,
  type CombinedDataset,
  type RivetLLMProfileHealthSnapshot,
  type RivetLLMProfileHealthStore,
  type SubgraphProjectLoader,
  type SubgraphProjectRun,
  type Project,
  type ProjectGraphCallSite,
  type PackagePluginLoadSpec,
  type RivetPlugin,
} from '@valerypopoff/rivet2-core';
import {
  type EvaluationDataset,
  type EvaluationProjectData,
  type EvaluationRun,
  type EvaluationRunPurpose,
  type EvaluationRunStore,
  type EvaluationStore,
  type PortableJson,
} from '@valerypopoff/rivet2-evaluations';
import { LocalEvaluationRunStore } from './EvaluationRunStore.js';
import { invokeNative, isInTauri } from '../utils/platform/core.js';
import type { LegacyEvaluationPage } from './EvaluationDatabase.js';
import { BrowserIOProvider } from '../io/BrowserIOProvider.js';
import { LegacyBrowserIOProvider } from '../io/LegacyBrowserIOProvider.js';
import { TauriIOProvider } from '../io/TauriIOProvider.js';
import { BrowserDatasetProvider } from '../io/BrowserDatasetProvider.js';
import { TauriBrowserAudioProvider } from '../io/TauriBrowserAudioProvider.js';
import { deleteGlobalDataRef, getGlobalDataRef, setGlobalDataRef } from '../utils/globals/globalDataRefs.js';
import { getDefaultEnvironmentProvider, getDefaultPathPolicyProvider } from '../utils/tauri.js';
import type { AsyncStorageBackend } from '../state/storage/indexedDB.js';
import { BrowserStaticDataStore, type StaticDataStore } from './StaticDataStore.js';

export type DataRefStore = {
  get(key: string): ReturnType<typeof getGlobalDataRef>;
  set(
    key: string,
    value: Parameters<typeof setGlobalDataRef>[1],
    options?: Parameters<typeof setGlobalDataRef>[2],
  ): void;
  delete(key: string): void;
};

export type DataRefReader = Pick<DataRefStore, 'get'>;

export type AppDatasetProvider = DatasetProvider & {
  loadDatasets?(projectId: ProjectId): Promise<void>;
  importDatasetsForProject?(
    projectId: ProjectId,
    datasets: CombinedDataset[],
    options?: {
      isCurrent?: () => boolean;
      signal?: AbortSignal;
      activate?: boolean;
    },
  ): Promise<void>;
};

export type EnvironmentProvider = {
  getEnvVar(name: string): Promise<string | undefined>;
};

export type PathPolicyProvider = {
  allowDataFileNeighbor(projectFilePath: string): Promise<void>;
  readRelativeProjectFile?(currentProjectPath: string, projectFilePath: string): Promise<string>;
};

export type SubgraphProjectTreeItem = {
  id: string;
  name: string;
  projectMetadataId?: string;
  relativePath: string;
  bundleId?: string | null;
};

export type SubgraphProjectTreeFolder = {
  id: string;
  name: string;
  bundleId?: string | null;
  folders: SubgraphProjectTreeFolder[];
  projects: SubgraphProjectTreeItem[];
};

export type SubgraphProjectCatalogProvider = {
  listTree(): Promise<{ folders: SubgraphProjectTreeFolder[]; projects: SubgraphProjectTreeItem[] }>;
  preview(
    target: {
      projectId: ProjectId;
      version: 'latest' | 'published';
      callerProjectId?: ProjectId;
      sourceGraphId?: GraphId;
      sourceNodeId?: string;
      targetGraphId?: GraphId;
    },
    signal?: AbortSignal,
  ): Promise<Project>;
  openGraph(target: {
    projectId: ProjectId;
    graphId: GraphId;
    callerProjectId?: ProjectId;
    version?: 'latest' | 'published';
    sourceGraphId?: GraphId;
    sourceNodeId?: string;
  }): void;
  loadHistoryProjectReference?(sourcePath: string, projectId: ProjectId): Promise<Project>;
  /** Advisory saved/publication scan; absence means only local open projects can be inspected. */
  graphReferences?(
    target: { projectId: ProjectId; graphIds: readonly GraphId[] },
    signal: AbortSignal,
  ): Promise<{
    projectId: string;
    complete: boolean;
    checkedProjects?: number;
    totalProjects?: number;
    incompleteReasons?: WorkflowReferenceIncompleteReason[];
    references: Array<
      ProjectGraphCallSite & {
        projectId: string;
        projectName: string;
        relativePath?: string;
        sourceDescription: string;
      }
    >;
  }>;
};

export type HostedEvaluationJobState = 'queued' | 'claimed' | 'accepted' | 'settled' | 'interrupted' | 'canceled';

/** Stable API state for a managed Evaluation scheduler run. */
export type HostedEvaluationRunState = {
  status: 'queued' | 'running' | 'completed' | 'canceled' | 'interrupted';
  cancelRequested: boolean;
  jobs: readonly {
    jobId: string;
    caseId: string;
    caseName: string;
    caseIndex: number;
    trialIndex: number;
    status: HostedEvaluationJobState;
    /** Number of worker claims; a retry has not yet increased it until claimed. */
    attempt: number;
    acceptedAt?: string;
    settledAt?: string;
  }[];
};

/**
 * Optional managed-server execution path. Its submission is immutable and
 * returns immediately; the editor only observes the durable run afterwards.
 * Browser and ordinary remote executors deliberately omit this provider.
 */
export type HostedEvaluationCoordinatorProvider = {
  getCapability(): Promise<{ enabled: boolean; workerEnabled: boolean; workerConcurrency: number }>;
  submit(input: {
    projectContents: string;
    projectPath: string;
    datasetsContents?: string;
    evaluationData: EvaluationProjectData;
    dataset: EvaluationDataset;
    suiteId: string;
    purpose: EvaluationRunPurpose;
    contextValues: Record<string, PortableJson>;
  }): Promise<EvaluationRun>;
  requestCancel(input: { projectId: ProjectId; runId: string }): Promise<EvaluationRun | undefined>;
  getRunState(input: { projectId: ProjectId; runId: string }): Promise<HostedEvaluationRunState | undefined>;
  retryInterrupted(input: {
    projectId: ProjectId;
    runId: string;
    jobIds: readonly string[];
  }): Promise<EvaluationRun | undefined>;
};

/**
 * Optional operational surface supplied by a host that owns shared LLM
 * profile health. It is intentionally separate from the execution store so a
 * browser host can expose permissioned HTTP list/reset operations without
 * exposing its atomic store implementation to the editor.
 */
export type LLMProfileHealthAdminProvider = {
  /** Omitted means the host-backed administration covers every executor. */
  executionScope?: 'browser-only' | 'shared';
  list(input: { projectId: ProjectId }): Promise<readonly RivetLLMProfileHealthSnapshot[]>;
  reset(input: { key?: string; projectId: ProjectId }): Promise<void>;
};

/**
 * Optional host persistence for recorded local editor runs. Desktop mode
 * intentionally omits it; hosted mode turns the in-memory recorder into a
 * durable replay, also resolving any LLM health evidence for that run.
 */
export type LocalExecutionRecordingPersistenceProvider = {
  getCapability(): Promise<boolean>;
  begin?(input: {
    projectId: ProjectId;
    projectPath: string;
    graphId: string;
    correlationId: string;
    source: 'browser' | 'node';
  }): Promise<{ handle: { id: string; token: string }; correlationId: string } | undefined>;
  complete?(
    correlationId: string,
    status: 'succeeded' | 'failed' | 'suspicious',
    durationMs: number,
    handle?: { id: string; token: string },
  ): Promise<void>;
  /** Marks health evidence unavailable when a terminal replay cannot be captured. */
  markUnavailable(correlationId: string, handle?: { id: string; token: string }): Promise<void>;
  persist(input: {
    evidenceHandle?: { id: string; token: string };
    /** Logical run creation time, captured before asynchronous persistence. */
    createdAt?: string;
    projectId: ProjectId;
    projectPath: string;
    projectContents: string;
    datasetsContents?: string;
    recordingSerialized: string;
    status: 'succeeded' | 'failed' | 'suspicious';
    durationMs: number;
    errorMessage?: string;
    executionIdentity: {
      correlationId: string;
      graphId?: string;
      graphName?: string;
    };
  }): Promise<void>;
};

/** Hosts customize persistence/transport, never activation identity or commit rules. */
type ProjectActivationLocation = { projectId: ProjectId; fsPath?: string | null };
export type ProjectActivationPolicy = {
  getEvaluation?: (info: ProjectActivationLocation) => EvaluationProjectFileData | undefined;
  cacheEvaluation?: (info: ProjectActivationLocation, evaluation: EvaluationProjectFileData) => void;
  normalizeExecutorMode?: (mode: ProjectExecutorMode | undefined) => ProjectExecutorMode | undefined;
};

type AppEvaluationStore = EvaluationStore & { readonly localLibrary?: boolean };

export type Providers = {
  packagePluginLoader?: (spec: PackagePluginLoadSpec, log: (message: string) => void) => Promise<RivetPlugin>;
  openedProjectSync?: OpenedProjectSynchronizationPolicy;
  projectActivation?: ProjectActivationPolicy;
  io: IOProvider;
  datasets: AppDatasetProvider;
  audio: AudioProvider;
  dataRefs: DataRefStore;
  environment: EnvironmentProvider;
  pathPolicy: PathPolicyProvider;
  subgraphProjectCatalog?: SubgraphProjectCatalogProvider;
  subgraphProjectLoader?: SubgraphProjectLoader;
  subgraphProjectRecordingPersistence?: (run: SubgraphProjectRun) => Promise<void>;
  staticData: StaticDataStore;
  llmProfileHealthAdmin?: LLMProfileHealthAdminProvider;
  llmProfileHealthStore?: RivetLLMProfileHealthStore;
  localExecutionRecordingPersistence?: LocalExecutionRecordingPersistenceProvider;
  hostedEvaluationCoordinator?: HostedEvaluationCoordinatorProvider;
  /** Complete persistence boundary for local evaluation resources and evidence. */
  evaluationStore: AppEvaluationStore;
  /** @deprecated Supply and consume evaluationStore instead. */
  evaluationRunStore: EvaluationRunStore;
};

export type ProviderOverrides = Partial<Omit<Providers, 'dataRefs'>> & {
  dataRefs?: Partial<DataRefStore>;
  storage?: AsyncStorageBackend;
};

const ProvidersContext = createContext<Providers | null>(null);

export function useProviders(): Providers {
  const ctx = useContext(ProvidersContext);
  if (!ctx) {
    throw new Error('useProviders must be used within a ProvidersProvider');
  }
  return ctx;
}

export function useIOProvider(): IOProvider {
  return useProviders().io;
}

export function useDatasetProvider(): AppDatasetProvider {
  return useProviders().datasets;
}

export function useAudioProvider(): AudioProvider {
  return useProviders().audio;
}

export function useDataRefs(): DataRefStore {
  return useProviders().dataRefs;
}

export function useEnvironmentProvider(): EnvironmentProvider {
  return useProviders().environment;
}

export function usePathPolicyProvider(): PathPolicyProvider {
  return useProviders().pathPolicy;
}

export function useSubgraphProjectCatalog(): SubgraphProjectCatalogProvider | undefined {
  return useProviders().subgraphProjectCatalog;
}

export function useSubgraphProjectLoader(): SubgraphProjectLoader | undefined {
  return useProviders().subgraphProjectLoader;
}

export function useSubgraphProjectRecordingPersistence(): Providers['subgraphProjectRecordingPersistence'] {
  return useProviders().subgraphProjectRecordingPersistence;
}

export function useStaticDataStore(): StaticDataStore {
  return useProviders().staticData;
}

export function useLLMProfileHealthAdmin(): LLMProfileHealthAdminProvider | undefined {
  return useProviders().llmProfileHealthAdmin;
}

export function useLLMProfileHealthStore(): RivetLLMProfileHealthStore | undefined {
  return useProviders().llmProfileHealthStore;
}

export function useLocalExecutionRecordingPersistence(): LocalExecutionRecordingPersistenceProvider | undefined {
  return useProviders().localExecutionRecordingPersistence;
}
export function useHostedEvaluationCoordinator(): HostedEvaluationCoordinatorProvider | undefined {
  return useProviders().hostedEvaluationCoordinator;
}

export function useEvaluationRunStore(): EvaluationRunStore {
  return useProviders().evaluationStore;
}

export function useEvaluationStore(): AppEvaluationStore {
  return useProviders().evaluationStore;
}

export function createLLMProfileHealthAdminProvider(
  store: RivetLLMProfileHealthStore,
  options: { executionScope?: LLMProfileHealthAdminProvider['executionScope'] } = {},
): LLMProfileHealthAdminProvider {
  return {
    ...(options.executionScope == null ? {} : { executionScope: options.executionScope }),
    list: ({ projectId }) => Promise.resolve(store.list({ projectId })),
    reset: async ({ key, projectId }) => {
      if (key == null) {
        await store.reset({ projectId });
        return;
      }

      const projectEntries = await store.list({ projectId });
      if (!projectEntries.some((entry) => entry.identity.key === key)) {
        throw new Error('The requested LLM profile health record does not belong to the active project.');
      }
      await store.reset({ key });
    },
  };
}

export function resolveLLMProfileHealthProviders(
  overrides: Pick<ProviderOverrides, 'llmProfileHealthAdmin' | 'llmProfileHealthStore'> = {},
): Pick<Providers, 'llmProfileHealthAdmin' | 'llmProfileHealthStore'> {
  const store = overrides.llmProfileHealthStore;
  if (store) {
    return {
      llmProfileHealthStore: store,
      ...(overrides.llmProfileHealthAdmin == null ? {} : { llmProfileHealthAdmin: overrides.llmProfileHealthAdmin }),
    };
  }

  if (overrides.llmProfileHealthAdmin) {
    return {
      llmProfileHealthAdmin: overrides.llmProfileHealthAdmin,
    };
  }

  return {};
}

function createDefaultDataRefs(): DataRefStore {
  return {
    get: getGlobalDataRef,
    set: setGlobalDataRef,
    delete: deleteGlobalDataRef,
  };
}

function combineLegacyEvaluationRunStore(
  runStore: EvaluationRunStore,
  libraryStore: LocalEvaluationRunStore,
): AppEvaluationStore {
  return {
    localLibrary: true,
    initialize: () => libraryStore.initialize(),
    getLibrary: () => libraryStore.getLibrary(),
    putLibrary: (library) => libraryStore.putLibrary(library),
    put: (run) => runStore.put(run),
    updateRunName: (input) => runStore.updateRunName(input),
    get: (input) => runStore.get(input),
    list: (input) => runStore.list(input),
    ...(runStore.listPage ? { listPage: runStore.listPage.bind(runStore) } : {}),
    delete: (input) => runStore.delete(input),
    putDatasetSnapshot: (snapshot) => runStore.putDatasetSnapshot(snapshot),
    getDatasetSnapshot: (input) => runStore.getDatasetSnapshot(input),
    putRecording: (artifact) => runStore.putRecording(artifact),
    getRecording: (input) => runStore.getRecording(input),
    updateRecordingRetention: (input) => runStore.updateRecordingRetention(input),
    promoteBaseline: (input) => runStore.promoteBaseline(input),
  };
}

export function resolveEvaluationStoreProvider(
  overrides: Pick<ProviderOverrides, 'evaluationRunStore' | 'evaluationStore'>,
): AppEvaluationStore {
  if (overrides.evaluationStore) return overrides.evaluationStore;

  const localStore = new LocalEvaluationRunStore({
    readLegacyDesktopPage: isInTauri()
      ? (after) => invokeNative<LegacyEvaluationPage | null>('read_legacy_evaluations', { after })
      : undefined,
  });
  return overrides.evaluationRunStore
    ? combineLegacyEvaluationRunStore(overrides.evaluationRunStore, localStore)
    : localStore;
}

function createDefaultProviders(
  overrides: Pick<
    ProviderOverrides,
    | 'datasets'
    | 'evaluationRunStore'
    | 'evaluationStore'
    | 'llmProfileHealthAdmin'
    | 'llmProfileHealthStore'
    | 'pathPolicy'
    | 'staticData'
  > = {},
): Providers {
  const datasets = overrides.datasets ?? new BrowserDatasetProvider();
  const pathPolicy = overrides.pathPolicy ?? getDefaultPathPolicyProvider();
  const staticData = overrides.staticData ?? new BrowserStaticDataStore();
  const evaluationStore = resolveEvaluationStoreProvider(overrides);

  let io: IOProvider;
  if (TauriIOProvider.isSupported()) {
    io = new TauriIOProvider(datasets, pathPolicy);
  } else if (BrowserIOProvider.isSupported()) {
    io = new BrowserIOProvider();
  } else {
    io = new LegacyBrowserIOProvider();
  }

  return {
    io,
    datasets,
    audio: new TauriBrowserAudioProvider(),
    dataRefs: createDefaultDataRefs(),
    environment: getDefaultEnvironmentProvider(),
    pathPolicy,
    staticData,
    evaluationStore,
    evaluationRunStore: evaluationStore,
    ...resolveLLMProfileHealthProviders(overrides),
  };
}

// Default providers singleton (for non-React code that can't use context)
let defaultProviders: Providers | undefined;

export function getDefaultProviders(): Providers {
  if (!defaultProviders) {
    defaultProviders = createDefaultProviders();
  }
  return defaultProviders;
}

export const ProvidersProvider: FC<{ providers?: ProviderOverrides; children?: ReactNode }> = ({
  providers,
  children,
}) => {
  const hasProviderOverrides = providers !== undefined;
  // Evaluation evidence is durable application state. Its boundary is owned
  // only by the two explicit store overrides, never by unrelated adapters
  // such as path policy, data references, or static data.
  const evaluationStore = useMemo(
    () =>
      hasProviderOverrides
        ? resolveEvaluationStoreProvider({
            evaluationRunStore: providers?.evaluationRunStore,
            evaluationStore: providers?.evaluationStore,
          })
        : getDefaultProviders().evaluationStore,
    [hasProviderOverrides, providers?.evaluationRunStore, providers?.evaluationStore],
  );
  const value = useMemo(() => {
    if (!providers) return getDefaultProviders();

    const {
      storage: _storage,
      evaluationStore: _evaluationStore,
      evaluationRunStore: _evaluationRunStore,
      ...runtimeProviders
    } = providers;
    const defaults = createDefaultProviders({ ...runtimeProviders, evaluationStore });
    return {
      ...defaults,
      ...runtimeProviders,
      // Keep both public names on the same resolved boundary. In particular,
      // a legacy run-only override must not leak back out after it has been
      // combined with the local library store above.
      evaluationStore: defaults.evaluationStore,
      evaluationRunStore: defaults.evaluationStore,
      dataRefs: {
        ...defaults.dataRefs,
        ...runtimeProviders.dataRefs,
      },
    } satisfies Providers;
  }, [evaluationStore, providers]);

  return <ProvidersContext.Provider value={value}>{children}</ProvidersContext.Provider>;
};
