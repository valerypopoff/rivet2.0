import type { GraphId, Project, ProjectId } from '@valerypopoff/rivet2-core';
import type {
  EvaluationBaselineSnapshot,
  EvaluationDataset,
  EvaluationLibrary,
  EvaluationLibrarySyncIssue,
  EvaluationStore,
  EvaluationProjectData,
  EvaluationRun,
  EvaluationRunSummary,
  EvaluationRunEvent,
  EvaluationSuite,
} from '@valerypopoff/rivet2-evaluations';
import {
  createEmptyEvaluationLibrary,
  createEmptyEvaluationProjectData,
  deserializeEvaluationProjectData,
  localizeEvaluationDataset,
  normalizeEvaluationLibrary,
  reconcileEvaluationRunSnapshots,
} from '@valerypopoff/rivet2-evaluations';
import { atom } from 'jotai';
import { handleError } from '../utils/errorHandling.js';
import { createHybridStorage } from './storage.js';
export type { EvaluationLibrary } from '@valerypopoff/rivet2-evaluations';
export { createEmptyEvaluationLibrary, normalizeEvaluationLibrary } from '@valerypopoff/rivet2-evaluations';

export type EvaluationsState = {
  data: EvaluationProjectData;
  datasets: EvaluationDataset[];
  /** Internal local-library migration metadata, never written to a project. */
  migratedLegacyProjectIds: ProjectId[];
  /**
   * Workspace-only navigation state. Keep it outside EvaluationProjectData so
   * changing tabs never dirties the project, while still surviving a trip to
   * the graph editor or another workspace.
   */
  activeView: 'definition' | 'dataset' | 'runs' | 'compare';
  /** Suite editor presentation remembered independently from the dataset screen. */
  suitePresentationByScope: Record<string, EvaluationSuitePresentation>;
  /** The active resource is session-only and must never be written to a project file. */
  selectedSuiteId?: string;
  selectedDatasetId?: string;
  currentRun?: EvaluationRun;
  runs: EvaluationRun[];
  /** Compact hosted history; `runs` contains only lazily hydrated details. */
  runHistoryEntries?: EvaluationRunSummary[];
  runHistoryNextCursor?: string;
  /**
   * The project and suite for which history was successfully loaded. Hosted
   * stores load a compact page, not every historical trial body.
   */
  runHistoryScope?: EvaluationRunHistoryScope;
  /** Session-only presentation preferences, scoped to one project and suite. */
  runScoreSortByScope: Record<string, EvaluationRunScoreSort>;
  /** The explicitly opened trial cards for the selected history run. */
  runTrialExpansion?: EvaluationRunTrialExpansion;
  /** Last Runs-pane scroll offsets, saved only when leaving that pane. */
  runScrollTopByScope: Record<string, number>;
  runningSuiteId?: string;
  selectedRunId?: string;
  /** One-shot navigation request from another workspace, such as Data Studio. */
  requestedView?: 'definition' | 'dataset' | 'runs' | 'compare';
  /**
   * An ephemeral Prompt Designer candidate, scoped to its containing graph.
   * It is deliberately not serializable and must never affect an unrelated
   * suite merely because the user changed the selected suite in Evaluations.
   */
  promptDesignerProjectOverride?: { project: Project; projectId: ProjectId; graphId: GraphId };
};

export type EvaluationRunScoreSort = 'default' | 'score-desc' | 'score-asc';

export type EvaluationSuiteWorkspaceView = Exclude<EvaluationsState['activeView'], 'dataset'>;

export type EvaluationSuiteDefinitionView = 'deterministic-checks' | 'evaluator-graphs' | 'thresholds';

export type EvaluationSuitePresentation = {
  activeView: EvaluationSuiteWorkspaceView;
  definitionView: EvaluationSuiteDefinitionView;
  additionalExecutionSettingsExpanded: boolean;
};

export type EvaluationRunHistoryScope = {
  projectId: ProjectId;
  suiteId: string;
};

export type EvaluationRunTrialExpansion = {
  scope: EvaluationRunHistoryScope;
  runId: string;
  trialIds: string[];
};

/** A collision-free key for session-only Runs presentation state. */
export function getEvaluationRunHistoryScopeKey(scope: EvaluationRunHistoryScope): string {
  return JSON.stringify([scope.projectId, scope.suiteId]);
}

export function isEvaluationRunHistoryCached(
  state: Pick<EvaluationsState, 'runHistoryScope'>,
  scope: EvaluationRunHistoryScope | undefined,
): boolean {
  return (
    scope !== undefined &&
    state.runHistoryScope?.projectId === scope.projectId &&
    state.runHistoryScope.suiteId === scope.suiteId
  );
}

const defaultEvaluationSuitePresentation: EvaluationSuitePresentation = {
  activeView: 'definition',
  definitionView: 'deterministic-checks',
  additionalExecutionSettingsExpanded: false,
};

export function getEvaluationSuitePresentation(
  state: Pick<EvaluationsState, 'suitePresentationByScope'>,
  scope: EvaluationRunHistoryScope | undefined,
): EvaluationSuitePresentation {
  if (!scope) return defaultEvaluationSuitePresentation;
  return state.suitePresentationByScope[getEvaluationRunHistoryScopeKey(scope)] ?? defaultEvaluationSuitePresentation;
}

export function updateEvaluationSuitePresentation(
  state: EvaluationsState,
  scope: EvaluationRunHistoryScope,
  update: Partial<EvaluationSuitePresentation>,
): EvaluationsState {
  const key = getEvaluationRunHistoryScopeKey(scope);
  const current = getEvaluationSuitePresentation(state, scope);
  const next = { ...current, ...update };
  if (
    current.activeView === next.activeView &&
    current.definitionView === next.definitionView &&
    current.additionalExecutionSettingsExpanded === next.additionalExecutionSettingsExpanded
  ) {
    return state;
  }
  return {
    ...state,
    suitePresentationByScope: { ...state.suitePresentationByScope, [key]: next },
  };
}

function isEvaluationScopeForSuite(key: string, suiteIds: ReadonlySet<string>): boolean {
  try {
    const parsed = JSON.parse(key);
    return Array.isArray(parsed) && typeof parsed[1] === 'string' && suiteIds.has(parsed[1]);
  } catch {
    // Scoped presentation state is session-only. Preserve a malformed legacy
    // key rather than letting cleanup turn it into an unrelated data-loss path.
    return false;
  }
}

function omitEvaluationSuiteScopedEntries<T>(
  entries: Record<string, T>,
  suiteIds: ReadonlySet<string>,
): Record<string, T> {
  let changed = false;
  const retained = Object.fromEntries(
    Object.entries(entries).filter(([key]) => {
      const remove = isEvaluationScopeForSuite(key, suiteIds);
      changed ||= remove;
      return !remove;
    }),
  ) as Record<string, T>;
  return changed ? retained : entries;
}

/**
 * Drops only session state that belongs to deleted suite resources. Durable
 * runs remain in the run store, but no deleted suite can later inherit stale
 * tab, sort, scroll, or disclosure preferences if an ID is ever reused.
 */
export function discardEvaluationSuiteWorkspaceState(
  state: EvaluationsState,
  deletedSuiteIds: ReadonlySet<string>,
): EvaluationsState {
  if (deletedSuiteIds.size === 0) return state;

  const runs = state.runs.some((run) => deletedSuiteIds.has(run.suiteId))
    ? state.runs.filter((run) => !deletedSuiteIds.has(run.suiteId))
    : state.runs;
  const currentRun = state.currentRun && !deletedSuiteIds.has(state.currentRun.suiteId) ? state.currentRun : undefined;
  const runHistoryScope =
    state.runHistoryScope && !deletedSuiteIds.has(state.runHistoryScope.suiteId) ? state.runHistoryScope : undefined;
  const runTrialExpansion =
    state.runTrialExpansion && !deletedSuiteIds.has(state.runTrialExpansion.scope.suiteId)
      ? state.runTrialExpansion
      : undefined;
  const selectedRunId =
    state.selectedRunId && runs.some((run) => run.id === state.selectedRunId) ? state.selectedRunId : undefined;
  const suitePresentationByScope = omitEvaluationSuiteScopedEntries(state.suitePresentationByScope, deletedSuiteIds);
  const runScoreSortByScope = omitEvaluationSuiteScopedEntries(state.runScoreSortByScope, deletedSuiteIds);
  const runScrollTopByScope = omitEvaluationSuiteScopedEntries(state.runScrollTopByScope, deletedSuiteIds);

  if (
    runs === state.runs &&
    currentRun === state.currentRun &&
    runHistoryScope === state.runHistoryScope &&
    runTrialExpansion === state.runTrialExpansion &&
    selectedRunId === state.selectedRunId &&
    suitePresentationByScope === state.suitePresentationByScope &&
    runScoreSortByScope === state.runScoreSortByScope &&
    runScrollTopByScope === state.runScrollTopByScope
  ) {
    return state;
  }

  return {
    ...state,
    runs,
    currentRun,
    runHistoryScope,
    runTrialExpansion,
    selectedRunId,
    suitePresentationByScope,
    runScoreSortByScope,
    runScrollTopByScope,
  };
}

/**
 * Opens a dataset without discarding the last suite's warm history or editor
 * presentation. Those values are invisible on the dataset screen and make a
 * quick return to the suite synchronous.
 */
export function selectEvaluationDatasetResource(state: EvaluationsState, datasetId: string): EvaluationsState {
  if (state.activeView === 'dataset' && state.selectedDatasetId === datasetId && state.selectedSuiteId === undefined) {
    return state;
  }
  return {
    ...state,
    activeView: 'dataset',
    selectedSuiteId: undefined,
    selectedDatasetId: datasetId,
  };
}

/**
 * Opens a suite and reuses the exact warm history scope when possible. A
 * different suite remains a cold scope and is hydrated by the workspace.
 */
export function selectEvaluationSuiteResource(
  state: EvaluationsState,
  scope: EvaluationRunHistoryScope,
  compareAvailable: boolean,
): EvaluationsState {
  if (
    state.activeView !== 'dataset' &&
    state.selectedSuiteId === scope.suiteId &&
    state.selectedDatasetId === undefined
  ) {
    return state;
  }

  const presentation = getEvaluationSuitePresentation(state, scope);
  const activeView = presentation.activeView === 'compare' && !compareAvailable ? 'runs' : presentation.activeView;
  if (isEvaluationRunHistoryCached(state, scope)) {
    return {
      ...state,
      activeView,
      selectedSuiteId: scope.suiteId,
      selectedDatasetId: undefined,
    };
  }

  return {
    ...state,
    activeView,
    selectedSuiteId: scope.suiteId,
    selectedDatasetId: undefined,
    runs: [],
    runHistoryScope: undefined,
    runTrialExpansion: undefined,
    selectedRunId: undefined,
  };
}

type EvaluationWorkspaceState = Omit<EvaluationsState, 'data' | 'datasets' | 'migratedLegacyProjectIds'>;
type EvaluationStateUpdate = EvaluationsState | ((previous: EvaluationsState) => EvaluationsState);

function uniqueById<T extends { id: string }>(values: readonly T[]): T[] {
  const seen = new Set<string>();
  return values.filter((value) => {
    if (seen.has(value.id)) return false;
    seen.add(value.id);
    return true;
  });
}

function legacyResourceId(id: string, sourceProjectId: ProjectId | undefined, knownIds: Set<string>): string {
  if (!knownIds.has(id)) return id;

  // Legacy resource IDs were only project-unique. Deriving the collision
  // suffix from the old project identity preserves each resource.
  const importedId = `${id}--legacy-${sourceProjectId ?? 'unknown-project'}`;
  let candidate = importedId;
  let index = 2;
  while (knownIds.has(candidate)) {
    candidate = `${importedId}-${index}`;
    index += 1;
  }
  return candidate;
}

/**
 * One-way migration for evaluations embedded in projects created before the
 * local library existed. Legacy resource IDs were scoped to a project, so
 * collisions are remapped without changing their suite/dataset relationship.
 * Remembering each completed source migration prevents deleted resources from
 * being resurrected when that old project is opened again.
 */
export function mergeLegacyEvaluationLibrary(
  library: EvaluationLibrary,
  legacyData?: EvaluationProjectData,
  legacyDatasets?: readonly EvaluationDataset[],
  sourceProjectId?: ProjectId,
): EvaluationLibrary {
  if (sourceProjectId !== undefined && library.migratedLegacyProjectIds.includes(sourceProjectId)) return library;
  let data = createEmptyEvaluationProjectData();
  try {
    data = legacyData === undefined ? data : deserializeEvaluationProjectData(legacyData);
  } catch {
    // Invalid legacy attachments are ignored; they must never damage the
    // already durable local library.
  }
  const validatedLegacyDatasets = (Array.isArray(legacyDatasets) ? legacyDatasets : []).flatMap((dataset) => {
    try {
      return [localizeEvaluationDataset(dataset)];
    } catch {
      return [];
    }
  });

  const hasLegacyResources = data.suites.length > 0 || data.baselines.length > 0 || validatedLegacyDatasets.length > 0;
  if (!hasLegacyResources) {
    // A project switch normally has no legacy resources. Returning the exact
    // already-hydrated library prevents a workspace reset from looking like a
    // library edit to hosted persistence.
    return library;
  }

  const local = normalizeEvaluationLibrary(library);

  const datasetIds = new Set(local.datasets.map((dataset) => dataset.id));
  const importedDatasets: EvaluationDataset[] = [];
  const datasetIdMap = new Map<string, string>();
  for (const dataset of uniqueById(validatedLegacyDatasets)) {
    const id = legacyResourceId(dataset.id, sourceProjectId, datasetIds);
    datasetIdMap.set(dataset.id, id);
    if (!datasetIds.has(id)) {
      datasetIds.add(id);
      importedDatasets.push(localizeEvaluationDataset({ ...dataset, id }));
    }
  }

  const suiteIds = new Set(local.data.suites.map((suite) => suite.id));
  const importedSuites: EvaluationSuite[] = [];
  const suiteIdMap = new Map<string, string>();
  for (const suite of uniqueById(data.suites)) {
    const id = legacyResourceId(suite.id, sourceProjectId, suiteIds);
    suiteIdMap.set(suite.id, id);
    if (!suiteIds.has(id)) {
      suiteIds.add(id);
      const datasetId =
        datasetIdMap.get(suite.datasetId) ?? legacyResourceId(suite.datasetId, sourceProjectId, datasetIds);
      importedSuites.push({ ...suite, id, datasetId });
    }
  }

  const baselineIds = new Set(local.data.baselines.map((baseline) => baseline.id));
  const importedBaselines: EvaluationBaselineSnapshot[] = [];
  for (const baseline of uniqueById(data.baselines)) {
    const id = legacyResourceId(baseline.id, sourceProjectId, baselineIds);
    if (!baselineIds.has(id)) {
      baselineIds.add(id);
      importedBaselines.push({ ...baseline, id, suiteId: suiteIdMap.get(baseline.suiteId) ?? baseline.suiteId });
    }
  }

  return {
    version: 1,
    data: {
      version: 1,
      suites: [...local.data.suites, ...importedSuites],
      baselines: [...local.data.baselines, ...importedBaselines],
    },
    datasets: [...local.datasets, ...importedDatasets],
    migratedLegacyProjectIds:
      sourceProjectId === undefined
        ? local.migratedLegacyProjectIds
        : [...local.migratedLegacyProjectIds, sourceProjectId],
  };
}

export function createDefaultEvaluationsState(
  data: EvaluationProjectData = createEmptyEvaluationProjectData(),
  datasets: EvaluationDataset[] = [],
): EvaluationsState {
  return {
    data,
    datasets,
    migratedLegacyProjectIds: [],
    activeView: 'definition',
    suitePresentationByScope: {},
    runs: [],
    runScoreSortByScope: {},
    runScrollTopByScope: {},
    runningSuiteId: undefined,
  };
}

/**
 * Applies one detached runner snapshot to the workspace without allowing an
 * older revision to replace newer evidence. A terminal snapshot also becomes
 * the selected history entry immediately; recording retention and durable
 * persistence happen afterward and must not expose the previously selected
 * run while they are in flight.
 */
export function applyEvaluationRunSnapshot(state: EvaluationsState, run: EvaluationRun): EvaluationsState {
  const storedRun = state.runs.find((candidate) => candidate.id === run.id);
  const existing =
    state.currentRun?.id === run.id ? reconcileEvaluationRunSnapshots(storedRun, state.currentRun) : storedRun;
  const nextRun = reconcileEvaluationRunSnapshots(existing, run);
  if (nextRun === existing) return state;
  const isTerminal = run.executionStatus !== 'queued' && run.executionStatus !== 'running';
  if (!isTerminal) return { ...state, currentRun: nextRun };

  return {
    ...state,
    currentRun: nextRun,
    selectedRunId: nextRun.id,
    runs: [nextRun, ...state.runs.filter((candidate) => candidate.id !== nextRun.id)],
  };
}

/**
 * Applies the runner's incremental protocol without cloning/replacing every
 * previously settled trial. Terminal events still pass through the established
 * snapshot reconciliation boundary so selection and persisted-history behavior
 * remain unchanged.
 */
export function applyEvaluationRunEvent(state: EvaluationsState, event: EvaluationRunEvent): EvaluationsState {
  if (event.type === 'run-started' || event.type === 'run-finalized') {
    return applyEvaluationRunSnapshot(state, event.run);
  }

  const current = state.currentRun?.id === event.runId ? state.currentRun : undefined;
  if (!current || (current.revision ?? 0) >= event.revision) return state;

  const existingIndex = current.trials.findIndex(
    (trial) => trial.caseId === event.trial.caseId && trial.trialIndex === event.trial.trialIndex,
  );
  const trials = [...current.trials];
  if (existingIndex >= 0) trials[existingIndex] = event.trial;
  else trials.push(event.trial);
  trials.sort((left, right) => left.caseIndex - right.caseIndex || left.trialIndex - right.trialIndex);

  return applyEvaluationRunSnapshot(state, {
    ...current,
    revision: event.revision,
    requestedTrialCount: event.requestedTrialCount,
    trials,
  });
}

/** Hydrated and persisted by the active EvaluationStore provider. */
export const evaluationLibraryState = atom<EvaluationLibrary>(createEmptyEvaluationLibrary());

type LegacyProjectEvaluations = {
  evaluationData?: EvaluationProjectData;
  evaluationDatasets?: readonly EvaluationDataset[];
};

// Restoring a tab does not necessarily reread its file. Keep uncommitted
// attachments with the local workspace until IndexedDB acknowledges them.
const { storage: recovery } = createHybridStorage('project');
const pendingKey = 'pendingEvaluationImports';
type LocalSession = {
  pending: Map<ProjectId, LegacyProjectEvaluations>;
  store: EvaluationStore;
  isCurrent: () => boolean;
  writing?: Promise<void>;
};
const localSessionState = atom<LocalSession | undefined>(undefined);

export const evaluationLibraryLoadState = atom<
  | {
      failure?: { message: string; retry: () => void };
    }
  | undefined
>(undefined);

function checkpointImports(pending: Map<ProjectId, LegacyProjectEvaluations>) {
  if (pending.size) recovery.setItem(pendingKey, [...pending]);
  else recovery.removeItem(pendingKey);
}

function restoreImports() {
  const pending = new Map<ProjectId, LegacyProjectEvaluations>();
  const restored: unknown = recovery.getItem(pendingKey, []);
  if (!Array.isArray(restored)) return pending;
  for (const entry of restored) {
    if (Array.isArray(entry) && typeof entry[0] === 'string' && entry[1] && typeof entry[1] === 'object') {
      pending.set(entry[0] as ProjectId, entry[1]);
    }
  }
  return pending;
}

async function saveLocalLibrary(session: LocalSession, library: EvaluationLibrary) {
  if (!session.isCurrent()) return;
  const { pending } = session;
  const write = session.store.putLibrary(structuredClone(library));
  session.writing = write;
  try {
    await write;
    if (!session.isCurrent() || !pending.size) return;
    const before = pending.size;
    for (const id of library.migratedLegacyProjectIds) pending.delete(id);
    if (pending.size !== before) checkpointImports(pending);
  } finally {
    if (session.writing === write) session.writing = undefined;
  }
}

// Commit local edits at the write boundary, including the very first edit
// after hydration. A React observer can miss edits made before it mounts.
const editLibraryState = atom(null, (get, set, library: EvaluationLibrary) => {
  if (get(evaluationLibraryLoadState) || library === get(evaluationLibraryState)) return;
  set(evaluationLibraryState, library);
  const session = get(localSessionState);
  if (session)
    void saveLocalLibrary(session, library).catch((error) =>
      handleError(error, 'Failed to save the evaluation library'),
    );
});

export const importProjectEvaluationsState = atom(
  null,
  (get, set, projectId: ProjectId, { evaluationData, evaluationDatasets }: LegacyProjectEvaluations) => {
    if (!evaluationData?.suites?.length && !evaluationData?.baselines?.length && !evaluationDatasets?.length) return;
    const library = get(evaluationLibraryState);
    const merged = get(evaluationLibraryLoadState)
      ? undefined
      : mergeLegacyEvaluationLibrary(library, evaluationData, evaluationDatasets, projectId);
    if (merged === library) return;
    const pending = get(localSessionState)?.pending;
    if (pending && !pending.has(projectId)) {
      pending.set(projectId, { evaluationData, evaluationDatasets });
      checkpointImports(pending);
    }
    if (merged) set(editLibraryState, merged);
  },
);

export const flushProjectEvaluationsState = atom(null, async (get, _set, projectId: ProjectId) => {
  const session = get(localSessionState);
  if (!session?.pending.has(projectId)) return;
  if (get(evaluationLibraryLoadState)) {
    throw new Error('Open Evaluations and finish importing this project’s evaluations before saving it.');
  }
  await (session.writing ?? saveLocalLibrary(session, get(evaluationLibraryState)));
  if (session.pending.has(projectId)) throw new Error('The project’s evaluations have not been saved yet.');
});

export const initializeEvaluationLibraryState = atom(
  null,
  (get, set, store: EvaluationStore | undefined, isCurrent: () => boolean) => {
    set(localSessionState, undefined);
    set(evaluationLibraryLoadState, undefined);
    set(evaluationWorkspaceState, evaluationWorkspaceState.init);
    if (!store) return;
    const pending = restoreImports();
    set(localSessionState, { store, pending, isCurrent });
    set(evaluationLibraryState, createEmptyEvaluationLibrary());
    const load = async () => {
      if (!isCurrent()) return;
      set(evaluationLibraryLoadState, {});
      try {
        const library = await store.getLibrary();
        if (!isCurrent()) return;
        const before = pending.size;
        let merged = library;
        for (const [id, source] of pending) {
          const next = mergeLegacyEvaluationLibrary(merged, source.evaluationData, source.evaluationDatasets, id);
          if (next === merged) pending.delete(id);
          merged = next;
        }
        if (before !== pending.size) checkpointImports(pending);
        set(evaluationLibraryState, library);
        set(evaluationLibraryLoadState, undefined);
        set(editLibraryState, merged);
      } catch (error) {
        if (!isCurrent()) return;
        const message = error instanceof Error ? error.message : String(error);
        console.warn('Failed to load local evaluations', error);
        const retry = () => {
          if (get(evaluationLibraryLoadState)?.failure?.retry === retry) void load();
        };
        set(evaluationLibraryLoadState, { failure: { message, retry } });
      }
    };
    void load();
  },
);

/** A hosted-library save requiring explicit conflict resolution or a retry. */
export const evaluationLibrarySyncIssueState = atom<EvaluationLibrarySyncIssue | undefined>(undefined);
const evaluationWorkspaceState = atom<EvaluationWorkspaceState>({
  activeView: 'definition',
  suitePresentationByScope: {},
  runs: [],
  runScoreSortByScope: {},
  runScrollTopByScope: {},
  runningSuiteId: undefined,
});

export const evaluationsState = atom(
  (get) => {
    // Hydration and every library write already pass through the shared
    // normalization boundary. Preserve these references while only workspace
    // state changes (for example, on every live-run progress snapshot) instead
    // of revalidating and cloning every suite, baseline, and dataset.
    const library = get(evaluationLibraryState);
    return {
      ...get(evaluationWorkspaceState),
      data: library.data,
      datasets: library.datasets,
      migratedLegacyProjectIds: library.migratedLegacyProjectIds,
    };
  },
  (get, set, update: EvaluationStateUpdate) => {
    const previous = get(evaluationsState);
    const next = typeof update === 'function' ? update(previous) : update;
    if (
      next.data !== previous.data ||
      next.datasets !== previous.datasets ||
      next.migratedLegacyProjectIds !== previous.migratedLegacyProjectIds
    ) {
      const library: EvaluationLibrary = {
        version: 1,
        data: next.data,
        datasets: next.datasets,
        migratedLegacyProjectIds: next.migratedLegacyProjectIds,
      };
      set(editLibraryState, normalizeEvaluationLibrary(library));
    }
    const {
      data: _data,
      datasets: _datasets,
      migratedLegacyProjectIds: _migratedLegacyProjectIds,
      ...workspace
    } = next;
    set(evaluationWorkspaceState, workspace);
  },
);

/** Clears only active-project run/navigation state while retaining the local library. */
export function resetEvaluationsForProjectLoad(state: EvaluationsState): EvaluationsState {
  return {
    ...createDefaultEvaluationsState(state.data, state.datasets),
    migratedLegacyProjectIds: state.migratedLegacyProjectIds,
    selectedSuiteId: state.data.suites.some((suite) => suite.id === state.selectedSuiteId)
      ? state.selectedSuiteId
      : undefined,
    selectedDatasetId: state.datasets.some((dataset) => dataset.id === state.selectedDatasetId)
      ? state.selectedDatasetId
      : undefined,
  };
}

export const evaluationsRunningState = atom((get) => get(evaluationsState).runningSuiteId !== undefined);
