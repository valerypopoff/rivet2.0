import {
  assertEvaluationDatasetSnapshot,
  assertEvaluationRecordingArtifact,
  createEmptyEvaluationLibrary,
  fingerprintEvaluationDataset,
  normalizeEvaluationRun,
  normalizeEvaluationLibrary,
  reconcileEvaluationRunSnapshots,
  type EvaluationDatasetSnapshot,
  type EvaluationLibrary,
  type EvaluationRecordingArtifact,
  type EvaluationRun,
  type EvaluationRunEvent,
  type EvaluationStore,
} from '@valerypopoff/rivet2-evaluations';
import type { ProjectId } from '@valerypopoff/rivet2-core';
import { IndexedDBStorage } from '../state/storage/indexedDB.js';
import { createRecoverableIndexedDbConnection } from '../utils/indexedDb.js';
import {
  LIBRARY_KEY,
  openEvaluationDatabase,
  writeEvaluationValues,
  type EvaluationDatabase,
  type ReadLegacyEvaluations,
} from './EvaluationDatabase.js';

const PREFIX = 'rivet-evaluation-runs:';
const RUN_INDEX_PREFIX = 'rivet-evaluation-run-index:v2:';
const RUN_ARTIFACT_PREFIX = 'rivet-evaluation-run:v2:';
const RECORDING_PREFIX = 'rivet-evaluation-recordings:';
const RECORDING_ARTIFACT_PREFIX = 'rivet-evaluation-recording:';
const DATASET_SNAPSHOT_PREFIX = 'rivet-evaluation-dataset-snapshots:';
const DATASET_SNAPSHOT_ARTIFACT_PREFIX = 'rivet-evaluation-dataset-snapshot:v2:';
const LEGACY_LIBRARY_KEY = 'evaluation-library';
const MAX_RUNS_PER_PROJECT = 100;

type EvaluationRecordingManifest = {
  version: 1;
  recordingIds: string[];
};

type RecordingUpdate = { type: 'expire' } | { type: 'promote'; runId: string };
type RecordingAction = RecordingUpdate | { type: 'delete'; runId: string } | { type: 'prune'; runIds: string[] };

type EvaluationRunIndex = {
  version: 2;
  runIds: string[];
};

type RevisionedEvaluationLibrary = {
  version: 2;
  revision: number;
  library: EvaluationLibrary;
};

type EvaluationStoreBatchCheck = { key: string; expected: string | null };
type EvaluationStoreBatchMutation = { type: 'set'; key: string; value: string } | { type: 'delete'; key: string };

type LegacyEvaluationLibraryStorage = Pick<IndexedDBStorage, 'getItem'>;

function isEvaluationLibraryEnvelope(value: unknown): value is EvaluationLibrary {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const candidate = value as Partial<EvaluationLibrary>;
  return (
    candidate.version === 1 &&
    typeof candidate.data === 'object' &&
    candidate.data !== null &&
    !Array.isArray(candidate.data) &&
    Array.isArray(candidate.datasets) &&
    Array.isArray(candidate.migratedLegacyProjectIds)
  );
}

/** Desktop and standalone browser history. Hosted editors supply their own store. */
export class LocalEvaluationRunStore implements EvaluationStore {
  /** Stable across module reloads and adapters that delegate library storage. */
  readonly localLibrary = true;

  readonly #pendingProjectOperations = new Map<ProjectId, Promise<void>>();
  readonly #getDatabase = createRecoverableIndexedDbConnection((onUnavailable) =>
    openEvaluationDatabase(onUnavailable, this.#readLegacyDesktopPage, (serialized) =>
      this.parseStoredLibrary(serialized),
    ),
  );
  readonly #migratedLegacyKeys = new Set<string>();
  readonly #readLegacyDesktopPage?: ReadLegacyEvaluations;
  readonly #legacyLibraryStorage: LegacyEvaluationLibraryStorage;
  readonly #storageLabel = 'application storage';
  #storageBackend: 'unknown' | 'indexeddb' | 'legacy' = 'unknown';
  #initializePromise?: Promise<void>;
  #libraryWrite = Promise.resolve();
  #observedLibrarySerialized: string | null | undefined;

  constructor(
    options: {
      readLegacyDesktopPage?: ReadLegacyEvaluations;
      legacyLibraryStorage?: LegacyEvaluationLibraryStorage;
    } = {},
  ) {
    this.#readLegacyDesktopPage = options.readLegacyDesktopPage;
    this.#legacyLibraryStorage = options.legacyLibraryStorage ?? new IndexedDBStorage();
  }

  async initialize(): Promise<void> {
    this.#initializePromise ??= this.migrateLegacyLibrary().catch((error: unknown) => {
      this.#initializePromise = undefined;
      throw error;
    });
    await this.#initializePromise;
  }

  async getLibrary(): Promise<EvaluationLibrary> {
    await this.initialize();
    let serialized: string | null;
    try {
      serialized = await this.readSerialized(LIBRARY_KEY);
    } catch (error) {
      throw this.storageError(`The ${this.#storageLabel} could not read the evaluation library`, error);
    }
    if (serialized === null) {
      this.#observedLibrarySerialized = null;
      return createEmptyEvaluationLibrary();
    }
    const { library } = this.parseStoredLibrary(serialized);
    this.#observedLibrarySerialized = serialized;
    return normalizeEvaluationLibrary(library);
  }

  async putLibrary(library: EvaluationLibrary): Promise<void> {
    await this.initialize();
    const write = this.#libraryWrite
      .catch(() => undefined)
      .then(async () => {
        try {
          const currentSerialized = await this.readSerialized(LIBRARY_KEY);
          if (this.#observedLibrarySerialized !== undefined && currentSerialized !== this.#observedLibrarySerialized) {
            throw new Error('The evaluation library changed in another window. Reload before saving your changes.');
          }
          const currentRevision = currentSerialized === null ? 0 : this.parseStoredLibrary(currentSerialized).revision;
          const serialized = JSON.stringify({
            version: 2,
            revision: currentRevision + 1,
            library: normalizeEvaluationLibrary(library),
          } satisfies RevisionedEvaluationLibrary);
          const committed = await this.applyBatch(
            [{ key: LIBRARY_KEY, expected: currentSerialized }],
            [{ type: 'set', key: LIBRARY_KEY, value: serialized }],
          );
          if (!committed) {
            throw new Error('The evaluation library changed in another window. Reload before saving your changes.');
          }
          this.#observedLibrarySerialized = serialized;
        } catch (error) {
          throw this.storageError(`The ${this.#storageLabel} could not retain the evaluation library`, error);
        }
      });
    this.#libraryWrite = write;
    await write;
  }

  private isRevisionedLibrary(value: unknown): value is RevisionedEvaluationLibrary {
    return (
      typeof value === 'object' &&
      value !== null &&
      !Array.isArray(value) &&
      (value as Partial<RevisionedEvaluationLibrary>).version === 2 &&
      Number.isInteger((value as Partial<RevisionedEvaluationLibrary>).revision) &&
      (value as Partial<RevisionedEvaluationLibrary>).library !== undefined
    );
  }

  private parseStoredLibrary(serialized: string): { library: EvaluationLibrary; revision: number } {
    try {
      const parsed: unknown = JSON.parse(serialized);
      const revisioned = this.isRevisionedLibrary(parsed);
      const library = revisioned ? parsed.library : parsed;
      if (!isEvaluationLibraryEnvelope(library)) throw new Error('The stored library envelope is invalid.');
      return { library, revision: revisioned ? parsed.revision : 0 };
    } catch (error) {
      throw this.storageError(`The ${this.#storageLabel} contains an unreadable evaluation library`, error);
    }
  }

  async put(run: EvaluationRun): Promise<void> {
    const normalized = normalizeEvaluationRun(run);
    try {
      await this.queueProjectOperation(normalized.projectId, () => this.putRunRecord(normalized));
    } catch (error) {
      throw this.storageError(`The ${this.#storageLabel} could not retain this evaluation run`, error);
    }
  }

  async updateRunName(input: {
    projectId: ProjectId;
    runId: string;
    name?: string;
  }): Promise<EvaluationRun | undefined> {
    let renamed: EvaluationRun | undefined;
    await this.queueProjectOperation(input.projectId, async () => {
      renamed = await this.updateRunRecord(input.projectId, input.runId, (run) =>
        normalizeEvaluationRun({ ...run, name: input.name }),
      );
    });
    return renamed ? structuredClone(renamed) : undefined;
  }

  async get(input: { projectId: ProjectId; runId: string }): Promise<EvaluationRun | undefined> {
    return (await this.list({ projectId: input.projectId })).find((candidate) => candidate.id === input.runId);
  }

  async list(input: { projectId: ProjectId; suiteId?: string }): Promise<readonly EvaluationRun[]> {
    await this.queueProjectOperation(input.projectId, () => this.updateRecordings(input.projectId, { type: 'expire' }));
    return (await this.readRuns(input.projectId))
      .filter((candidate) => input.suiteId == null || candidate.suiteId === input.suiteId)
      .map((candidate) => structuredClone(candidate));
  }

  async delete(input: { projectId: ProjectId; runId: string }): Promise<void> {
    await this.queueProjectOperation(input.projectId, () => this.deleteRunRecord(input.projectId, input.runId));
  }

  async putDatasetSnapshot(snapshot: EvaluationDatasetSnapshot): Promise<void> {
    assertEvaluationDatasetSnapshot(snapshot);
    await this.queueProjectOperation(snapshot.projectId, async () => {
      const key = this.datasetSnapshotArtifactKey(snapshot.projectId, snapshot.fingerprint);
      const existingSerialized = await this.readSerialized(key);
      if (existingSerialized !== null) {
        this.parseDatasetSnapshot(existingSerialized, snapshot.projectId, snapshot.fingerprint);
        return;
      }

      const legacy = await this.readLegacyDatasetSnapshot(snapshot.projectId, snapshot.fingerprint);
      const value = legacy ?? structuredClone(snapshot);
      const committed = await this.applyBatch(
        [{ key, expected: null }],
        [{ type: 'set', key, value: JSON.stringify(value) }],
      );
      if (!committed) {
        const concurrent = await this.readSerialized(key);
        if (concurrent === null) throw new Error('The evaluation dataset snapshot changed concurrently.');
        this.parseDatasetSnapshot(concurrent, snapshot.projectId, snapshot.fingerprint);
      }
    });
  }

  async getDatasetSnapshot(input: {
    projectId: ProjectId;
    fingerprint: string;
  }): Promise<EvaluationDatasetSnapshot | undefined> {
    await this.queueProjectOperation(input.projectId, () => undefined);
    const key = this.datasetSnapshotArtifactKey(input.projectId, input.fingerprint);
    const serialized = await this.readSerialized(key);
    if (serialized !== null) {
      return structuredClone(this.parseDatasetSnapshot(serialized, input.projectId, input.fingerprint));
    }

    const legacy = await this.readLegacyDatasetSnapshot(input.projectId, input.fingerprint);
    if (!legacy) return undefined;
    const committed = await this.applyBatch(
      [{ key, expected: null }],
      [{ type: 'set', key, value: JSON.stringify(legacy) }],
    );
    if (committed) return structuredClone(legacy);
    const concurrent = await this.readSerialized(key);
    if (concurrent === null) throw new Error('The evaluation dataset snapshot changed concurrently.');
    return structuredClone(this.parseDatasetSnapshot(concurrent, input.projectId, input.fingerprint));
  }

  async putRecording(artifact: EvaluationRecordingArtifact): Promise<void> {
    assertEvaluationRecordingArtifact(artifact);
    await this.queueProjectOperation(artifact.projectId, async () => {
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const manifestKey = this.recordingKey(artifact.projectId);
        const { serialized: manifestSerialized, recordingIds } = await this.readRecordingManifestState(
          artifact.projectId,
        );
        const artifactKey = this.recordingArtifactKey(artifact.projectId, artifact.reference.id);
        const existingSerialized = await this.readSerialized(artifactKey);
        const existing =
          existingSerialized === null
            ? undefined
            : this.parseRecordingArtifact(existingSerialized, artifact.projectId, artifact.reference.id);
        if (existing && (existing.runId !== artifact.runId || existing.trialId !== artifact.trialId)) {
          throw new Error('An evaluation recording ID cannot be reassigned to another run or trial.');
        }
        const next = structuredClone(artifact);
        if (existing) next.reference = structuredClone(existing.reference);
        const manifest: EvaluationRecordingManifest = {
          version: 1,
          recordingIds: [...new Set([...recordingIds, artifact.reference.id])],
        };
        const committed = await this.applyBatch(
          [
            { key: manifestKey, expected: manifestSerialized },
            { key: artifactKey, expected: existingSerialized },
          ],
          [
            { type: 'set', key: artifactKey, value: JSON.stringify(next) },
            { type: 'set', key: manifestKey, value: JSON.stringify(manifest) },
          ],
        );
        if (committed) return;
      }
      throw new Error('Evaluation recordings changed concurrently; retry the operation.');
    });
  }

  async getRecording(input: {
    projectId: ProjectId;
    recordingId: string;
  }): Promise<EvaluationRecordingArtifact | undefined> {
    let found: EvaluationRecordingArtifact | undefined;
    await this.queueProjectOperation(input.projectId, async () => {
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const { serialized: manifestSerialized, recordingIds } = await this.readRecordingManifestState(input.projectId);
        if (!recordingIds.includes(input.recordingId)) return;
        const artifactKey = this.recordingArtifactKey(input.projectId, input.recordingId);
        const artifactSerialized = await this.readSerialized(artifactKey);
        const artifact =
          artifactSerialized === null
            ? undefined
            : this.parseRecordingArtifact(artifactSerialized, input.projectId, input.recordingId);
        if (artifact && !this.isExpired(artifact, Date.now())) {
          found = artifact;
          return;
        }
        const manifest: EvaluationRecordingManifest = {
          version: 1,
          recordingIds: recordingIds.filter((recordingId) => recordingId !== input.recordingId),
        };
        if (
          await this.applyBatch(
            [
              { key: this.recordingKey(input.projectId), expected: manifestSerialized },
              { key: artifactKey, expected: artifactSerialized },
            ],
            [
              { type: 'set', key: this.recordingKey(input.projectId), value: JSON.stringify(manifest) },
              { type: 'delete', key: artifactKey },
            ],
          )
        ) {
          return;
        }
      }
      throw new Error('Evaluation recordings changed concurrently; retry the operation.');
    });
    return found ? structuredClone(found) : undefined;
  }

  async updateRecordingRetention(input: {
    projectId: ProjectId;
    recordingId: string;
    retention: EvaluationRecordingArtifact['reference']['retention'];
    expiresAt?: string;
  }): Promise<boolean> {
    let updated = false;
    await this.queueProjectOperation(input.projectId, async () => {
      const key = this.recordingArtifactKey(input.projectId, input.recordingId);
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const { recordingIds } = await this.readRecordingManifestState(input.projectId);
        if (!recordingIds.includes(input.recordingId)) return;
        const serialized = await this.readSerialized(key);
        if (serialized === null) return;
        const artifact = this.parseRecordingArtifact(serialized, input.projectId, input.recordingId);
        const next: EvaluationRecordingArtifact = {
          ...artifact,
          reference: {
            id: artifact.reference.id,
            retention: input.retention,
            ...(input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt }),
          },
        };
        if (
          await this.applyBatch([{ key, expected: serialized }], [{ type: 'set', key, value: JSON.stringify(next) }])
        ) {
          updated = true;
          return;
        }
      }
      throw new Error('Evaluation recording retention changed concurrently; retry the operation.');
    });
    return updated;
  }

  async promoteBaseline(input: { projectId: ProjectId; runId: string }): Promise<void> {
    await this.queueProjectOperation(input.projectId, () =>
      this.updateRecordings(input.projectId, { type: 'promote', runId: input.runId }),
    );
  }

  async applyRunEvent(event: EvaluationRunEvent): Promise<void> {
    if (event.type === 'run-started' || event.type === 'run-finalized') {
      await this.put(event.run);
      return;
    }

    await this.queueProjectOperation(event.projectId, async () => {
      await this.updateRunRecord(event.projectId, event.runId, (existing) => {
        if ((existing.revision ?? 0) >= event.revision) return existing;
        const trialIndex = existing.trials.findIndex(
          (trial) => trial.caseId === event.trial.caseId && trial.trialIndex === event.trial.trialIndex,
        );
        const trials = [...existing.trials];
        if (trialIndex >= 0) trials[trialIndex] = event.trial;
        else trials.push(event.trial);
        trials.sort((left, right) => left.caseIndex - right.caseIndex || left.trialIndex - right.trialIndex);
        return normalizeEvaluationRun({
          ...existing,
          revision: event.revision,
          requestedTrialCount: event.requestedTrialCount,
          trials,
        });
      });
    });
  }

  private key(projectId: ProjectId): string {
    return `${PREFIX}${projectId}`;
  }
  private runIndexKey(projectId: ProjectId): string {
    return `${RUN_INDEX_PREFIX}${encodeURIComponent(projectId)}`;
  }
  private runArtifactKey(projectId: ProjectId, runId: string): string {
    return `${RUN_ARTIFACT_PREFIX}${encodeURIComponent(projectId)}:${encodeURIComponent(runId)}`;
  }
  private recordingKey(projectId: ProjectId): string {
    return `${RECORDING_PREFIX}${projectId}`;
  }
  private recordingArtifactKey(projectId: ProjectId, recordingId: string): string {
    return `${RECORDING_ARTIFACT_PREFIX}${encodeURIComponent(projectId)}:${encodeURIComponent(recordingId)}`;
  }
  private datasetSnapshotKey(projectId: ProjectId): string {
    return `${DATASET_SNAPSHOT_PREFIX}${projectId}`;
  }
  private datasetSnapshotArtifactKey(projectId: ProjectId, fingerprint: string): string {
    return `${DATASET_SNAPSHOT_ARTIFACT_PREFIX}${encodeURIComponent(projectId)}:${encodeURIComponent(fingerprint)}`;
  }

  private async putRunRecord(run: EvaluationRun): Promise<void> {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const { serialized: indexSerialized, index } = await this.readRunIndex(run.projectId);
      const runKey = this.runArtifactKey(run.projectId, run.id);
      const existingSerialized = await this.readSerialized(runKey);
      const existing =
        existingSerialized === null ? undefined : this.parseRun(existingSerialized, run.projectId, run.id);
      const nextRun = reconcileEvaluationRunSnapshots(existing, run);
      if (nextRun === existing && index.runIds.includes(run.id)) return;
      const orderedIds = [run.id, ...index.runIds.filter((id) => id !== run.id)];
      const { checks, mutations, pruned } = await this.recordingChanges(run.projectId, {
        type: 'prune',
        runIds: orderedIds,
      });
      const indexKey = this.runIndexKey(run.projectId);
      const nextIndex: EvaluationRunIndex = { version: 2, runIds: orderedIds.filter((id) => !pruned.has(id)) };
      checks.push({ key: indexKey, expected: indexSerialized }, { key: runKey, expected: existingSerialized });
      // Keep the artifact ahead of its index for the legacy browser fallback.
      mutations.unshift(
        { type: 'set', key: runKey, value: JSON.stringify(nextRun) },
        { type: 'set', key: indexKey, value: JSON.stringify(nextIndex) },
      );
      for (const id of pruned) mutations.push({ type: 'delete', key: this.runArtifactKey(run.projectId, id) });
      if (await this.applyBatch(checks, mutations)) return;
    }
    throw new Error('Evaluation run history changed concurrently; retry the operation.');
  }

  private async updateRunRecord(
    projectId: ProjectId,
    runId: string,
    update: (run: EvaluationRun) => EvaluationRun,
  ): Promise<EvaluationRun | undefined> {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const { index } = await this.readRunIndex(projectId);
      if (!index.runIds.includes(runId)) return undefined;
      const runKey = this.runArtifactKey(projectId, runId);
      const existingSerialized = await this.readSerialized(runKey);
      if (existingSerialized === null) return undefined;
      const existing = this.parseRun(existingSerialized, projectId, runId);
      const updated = update(existing);
      if (updated === existing) return existing;
      const committed = await this.applyBatch(
        [{ key: runKey, expected: existingSerialized }],
        [{ type: 'set', key: runKey, value: JSON.stringify(updated) }],
      );
      if (committed) return updated;
    }
    throw new Error('Evaluation run changed concurrently; retry the operation.');
  }

  private async deleteRunRecord(projectId: ProjectId, runId: string): Promise<void> {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const { serialized, index } = await this.readRunIndex(projectId);
      const { checks, mutations } = await this.recordingChanges(projectId, { type: 'delete', runId });
      if (index.runIds.includes(runId)) {
        const key = this.runIndexKey(projectId);
        const nextIndex: EvaluationRunIndex = { version: 2, runIds: index.runIds.filter((id) => id !== runId) };
        checks.push({ key, expected: serialized });
        mutations.push(
          { type: 'set', key, value: JSON.stringify(nextIndex) },
          { type: 'delete', key: this.runArtifactKey(projectId, runId) },
        );
      }
      if (!mutations.length || (await this.applyBatch(checks, mutations))) return;
    }
    throw new Error('Evaluation run history changed concurrently; retry the deletion.');
  }

  private async readRunIndex(projectId: ProjectId): Promise<{ serialized: string | null; index: EvaluationRunIndex }> {
    const key = this.runIndexKey(projectId);
    let serialized = await this.readSerialized(key);
    if (serialized === null) {
      serialized = await this.migrateLegacyRuns(projectId);
      if (serialized === null) return { serialized: null, index: { version: 2, runIds: [] } };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(serialized);
    } catch (error) {
      throw this.storageError(`The ${this.#storageLabel} contains an unreadable evaluation run index`, error);
    }
    if (!this.isRunIndex(parsed)) {
      throw new Error(`The ${this.#storageLabel} contains an invalid evaluation run index.`);
    }
    return { serialized, index: { version: 2, runIds: [...new Set(parsed.runIds)] } };
  }

  private async migrateLegacyRuns(projectId: ProjectId): Promise<string | null> {
    const legacyKey = this.key(projectId);
    const legacy = await this.readSerialized(legacyKey);
    if (legacy === null) return null;
    const runs = this.parseLegacyRuns(legacy, projectId);
    const indexKey = this.runIndexKey(projectId);
    const checks: EvaluationStoreBatchCheck[] = [
      { key: indexKey, expected: null },
      { key: legacyKey, expected: legacy },
    ];
    const mutations: EvaluationStoreBatchMutation[] = [];
    for (const run of runs) {
      const key = this.runArtifactKey(projectId, run.id);
      const previous = await this.readSerialized(key);
      const existing = previous === null ? undefined : this.parseRun(previous, projectId, run.id);
      checks.push({ key, expected: previous });
      mutations.push({ type: 'set', key, value: JSON.stringify(reconcileEvaluationRunSnapshots(existing, run)) });
    }
    const index: EvaluationRunIndex = { version: 2, runIds: runs.map((run) => run.id) };
    const serialized = JSON.stringify(index);
    mutations.push({ type: 'set', key: indexKey, value: serialized });
    if (await this.applyBatch(checks, mutations)) return serialized;
    const winner = await this.readSerialized(indexKey);
    if (winner === null) throw new Error('Evaluation history changed during migration. Retry the operation.');
    return winner;
  }

  private isRunIndex(value: unknown): value is EvaluationRunIndex {
    return (
      typeof value === 'object' &&
      value !== null &&
      !Array.isArray(value) &&
      (value as Partial<EvaluationRunIndex>).version === 2 &&
      Array.isArray((value as Partial<EvaluationRunIndex>).runIds) &&
      (value as EvaluationRunIndex).runIds.every((runId) => typeof runId === 'string')
    );
  }

  private legacyStorage(): Storage | undefined {
    try {
      return typeof localStorage === 'undefined' ? undefined : localStorage;
    } catch (error) {
      if (this.#readLegacyDesktopPage) throw this.storageError('Could not access older evaluation storage', error);
      return undefined;
    }
  }

  private async migrateLegacyLibrary(): Promise<void> {
    if ((await this.database())?.prefix || (await this.readSerialized(LIBRARY_KEY)) !== null) return;

    let legacy: string | null = null;
    if (typeof indexedDB !== 'undefined') {
      try {
        legacy = await this.#legacyLibraryStorage.getItem(LEGACY_LIBRARY_KEY);
      } catch (error) {
        if (this.#readLegacyDesktopPage)
          throw this.storageError('Could not verify the legacy evaluation library', error);
      }
    }
    if (legacy === null) {
      try {
        legacy = this.legacyStorage()?.getItem(LEGACY_LIBRARY_KEY) ?? null;
      } catch (error) {
        if (this.#readLegacyDesktopPage)
          throw this.storageError('Could not verify the legacy evaluation library', error);
      }
    }
    if (legacy === null) return;

    try {
      const parsed: unknown = JSON.parse(legacy);
      const candidate =
        typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) && 'library' in parsed
          ? (parsed as { library?: unknown }).library
          : parsed;
      if (!isEvaluationLibraryEnvelope(candidate)) throw new Error('Invalid evaluation library.');
      await this.applyBatch(
        [{ key: LIBRARY_KEY, expected: null }],
        [{ type: 'set', key: LIBRARY_KEY, value: JSON.stringify(normalizeEvaluationLibrary(candidate)) }],
      );
    } catch (error) {
      if (this.#readLegacyDesktopPage) throw this.storageError('Could not import the legacy evaluation library', error);
      // Preserve the browser's existing recovery behavior and leave the old copy untouched.
    }
  }

  /**
   * A few browser shells expose `indexedDB` but reject opening it. Use the
   * legacy store only when that happens before this instance has successfully
   * used IndexedDB; switching backends after a successful write could make an
   * older IndexedDB record hide newer fallback data.
   */
  private async database(): Promise<EvaluationDatabase | undefined> {
    // Desktop must never fall back to stale webview data after an import or open failure.
    if (this.#readLegacyDesktopPage) return this.#getDatabase();
    if (this.#storageBackend === 'legacy') return undefined;
    if (typeof indexedDB === 'undefined') {
      if (this.#storageBackend === 'indexeddb') throw new Error('IndexedDB is no longer available.');
      this.#storageBackend = 'legacy';
      return undefined;
    }

    try {
      const database = await this.#getDatabase();
      this.#storageBackend = 'indexeddb';
      return database;
    } catch (error) {
      if (this.#storageBackend === 'unknown' && this.legacyStorage()) {
        this.#storageBackend = 'legacy';
        return undefined;
      }
      throw error;
    }
  }

  /**
   * Evaluation results can contain full target and evaluator outputs, which
   * are much larger than browser localStorage's practical quota. IndexedDB is
   * the durable application-local store; localStorage is read once only to
   * migrate history created by older Rivet versions or to support runtimes
   * that genuinely lack IndexedDB.
   */
  private async readSerialized(key: string): Promise<string | null> {
    const database = await this.database();
    if (!database) return this.legacyStorage()?.getItem(key) ?? null;

    const { db, prefix } = database;
    const stored = (await db.get('values', prefix + key)) ?? null;
    if (prefix || stored !== null || this.#migratedLegacyKeys.has(key)) return stored;

    const legacy = this.legacyStorage()?.getItem(key) ?? null;
    if (legacy === null) {
      this.#migratedLegacyKeys.add(key);
      return null;
    }

    try {
      const current = await writeEvaluationValues(db, async (store) => {
        const existing = await store.get(key);
        if (existing === undefined) await store.add(legacy, key);
        return existing;
      });
      if (current !== undefined) return current;
    } catch {
      // Reading old history must not depend on having enough IndexedDB space to
      // copy it. Leave the source intact and retry migration later.
      return legacy;
    }
    this.#migratedLegacyKeys.add(key);
    // Do not keep a second full copy in quota-limited localStorage. A completed
    // IndexedDB transaction means the migrated record survives this removal.
    try {
      this.legacyStorage()?.removeItem(key);
    } catch {
      // Leaving the old copy behind is harmless; IndexedDB stays authoritative.
    }
    return legacy;
  }

  private async applyBatch(
    checks: readonly EvaluationStoreBatchCheck[],
    mutations: readonly EvaluationStoreBatchMutation[],
  ): Promise<boolean> {
    const database = await this.database();
    if (!database) {
      const storage = this.legacyStorage();
      if (!storage) throw new Error(`${this.#storageLabel} is unavailable`);
      for (const check of checks) {
        if (storage.getItem(check.key) !== check.expected) return false;
      }
      for (const mutation of mutations) {
        if (mutation.type === 'set') storage.setItem(mutation.key, mutation.value);
        else storage.removeItem(mutation.key);
      }
      return true;
    }

    const { db, prefix } = database;
    const committed = await writeEvaluationValues(db, async (store) => {
      for (const check of checks) {
        const actual = (await store.get(prefix + check.key)) ?? null;
        if (actual !== check.expected) return false;
      }
      for (const mutation of mutations) {
        const key = prefix + mutation.key;
        if (mutation.type === 'set') await store.put(mutation.value, key);
        else await store.delete(key);
      }
      return true;
    });
    if (committed && !prefix) {
      for (const mutation of mutations) this.#migratedLegacyKeys.add(mutation.key);
    }
    return committed;
  }

  private storageError(message: string, error: unknown): Error {
    const detail = error instanceof Error ? error.message : String(error);
    return new Error(detail ? `${message}: ${detail}` : message);
  }

  private async readRuns(projectId: ProjectId): Promise<EvaluationRun[]> {
    try {
      const { index } = await this.readRunIndex(projectId);
      const runs = await Promise.all(
        index.runIds.map(async (runId) => {
          const serialized = await this.readSerialized(this.runArtifactKey(projectId, runId));
          if (serialized === null) {
            throw new Error(`The evaluation run index references missing run "${runId}".`);
          }
          return this.parseRun(serialized, projectId, runId);
        }),
      );
      return runs;
    } catch (error) {
      // V1 remains authoritative until a complete V2 index commit succeeds.
      // This makes a quota/disk failure during the one-way migration safely
      // retryable on the next read without hiding existing history.
      if ((await this.readSerialized(this.runIndexKey(projectId))) !== null) {
        throw this.storageError(`The ${this.#storageLabel} could not read evaluation run history`, error);
      }
      const legacySerialized = await this.readSerialized(this.key(projectId));
      if (legacySerialized !== null) return this.parseLegacyRuns(legacySerialized, projectId);
      throw this.storageError(`The ${this.#storageLabel} could not read evaluation run history`, error);
    }
  }

  private parseLegacyRuns(serialized: string, projectId: ProjectId): EvaluationRun[] {
    let parsed: unknown;
    try {
      parsed = JSON.parse(serialized);
    } catch (error) {
      throw this.storageError(`The ${this.#storageLabel} contains unreadable evaluation run history`, error);
    }
    if (!Array.isArray(parsed)) {
      throw new Error(`The ${this.#storageLabel} contains an invalid evaluation run-history envelope.`);
    }
    try {
      const seen = new Set<string>();
      return parsed.map((candidate: unknown) => {
        if (!this.isRunForProject(candidate, projectId) || seen.has(candidate.id)) {
          throw new Error('Invalid or duplicate run in the project history.');
        }
        seen.add(candidate.id);
        return normalizeEvaluationRun(candidate);
      });
    } catch (error) {
      throw this.storageError(`The ${this.#storageLabel} contains invalid evaluation run history`, error);
    }
  }

  private parseRun(serialized: string, projectId: ProjectId, runId: string): EvaluationRun {
    let parsed: unknown;
    try {
      parsed = JSON.parse(serialized);
    } catch (error) {
      throw this.storageError(`The ${this.#storageLabel} contains an unreadable evaluation run`, error);
    }
    if (!this.isRunForProject(parsed, projectId) || parsed.id !== runId) {
      throw new Error(`The ${this.#storageLabel} contains an invalid evaluation run record.`);
    }
    return normalizeEvaluationRun(parsed);
  }
  private isRunForProject(value: unknown, projectId: ProjectId): value is Record<string, unknown> & { id: string } {
    return (
      typeof value === 'object' &&
      value !== null &&
      (value as { projectId?: unknown; id?: unknown }).projectId === projectId &&
      typeof (value as { id?: unknown }).id === 'string'
    );
  }

  private async readRecordingManifestState(
    projectId: ProjectId,
  ): Promise<{ serialized: string | null; recordingIds: string[] }> {
    const key = this.recordingKey(projectId);
    for (let attempt = 0; attempt < 5; attempt++) {
      const serialized = await this.readSerialized(key);
      if (serialized === null) return { serialized, recordingIds: [] };
      let parsed: unknown;
      try {
        parsed = JSON.parse(serialized);
      } catch (error) {
        throw this.storageError(`The ${this.#storageLabel} contains unreadable evaluation recordings`, error);
      }
      if (this.isRecordingManifest(parsed)) {
        return { serialized, recordingIds: [...new Set(parsed.recordingIds)] };
      }
      if (!Array.isArray(parsed)) {
        throw new Error(`The ${this.#storageLabel} contains an invalid evaluation recording manifest.`);
      }

      // Older stores kept the full artifacts in the manifest. Convert the exact
      // value we read, without overwriting newer artifacts or dropping duplicates.
      const ids = new Set<string>();
      const checks: EvaluationStoreBatchCheck[] = [{ key, expected: serialized }];
      const mutations: EvaluationStoreBatchMutation[] = [];
      for (const artifact of parsed) {
        if (!this.isRecordingForProject(artifact, projectId) || ids.has(artifact.reference.id)) {
          throw new Error(`The ${this.#storageLabel} contains invalid legacy evaluation recordings.`);
        }
        ids.add(artifact.reference.id);
        const artifactKey = this.recordingArtifactKey(projectId, artifact.reference.id);
        const previous = await this.readSerialized(artifactKey);
        const value = JSON.stringify(artifact);
        // An older localStorage writer could have stopped before saving its manifest.
        if (previous === value) {
          checks.push({ key: artifactKey, expected: previous });
        } else {
          checks.push({ key: artifactKey, expected: null });
          mutations.push({ type: 'set', key: artifactKey, value });
        }
      }
      const recordingIds = [...ids];
      const manifest = JSON.stringify({ version: 1, recordingIds } satisfies EvaluationRecordingManifest);
      mutations.push({ type: 'set', key, value: manifest });
      if (await this.applyBatch(checks, mutations)) return { serialized: manifest, recordingIds };
    }
    throw new Error('Could not migrate evaluation recordings because the stored values conflict.');
  }

  private parseRecordingArtifact(
    serialized: string,
    projectId: ProjectId,
    recordingId: string,
  ): EvaluationRecordingArtifact {
    let parsed: unknown;
    try {
      parsed = JSON.parse(serialized);
    } catch (error) {
      throw this.storageError(`The ${this.#storageLabel} contains an unreadable evaluation recording`, error);
    }
    if (!this.isRecordingForProject(parsed, projectId) || parsed.reference.id !== recordingId) {
      throw new Error(`The ${this.#storageLabel} contains an invalid evaluation recording artifact.`);
    }
    return parsed;
  }

  /** Build the recording part of a single compare-and-swap. Hold large bodies
   * only for records that can change. */
  private async recordingChanges(projectId: ProjectId, action: RecordingAction) {
    const manifestKey = this.recordingKey(projectId);
    const { serialized, recordingIds } = await this.readRecordingManifestState(projectId);
    const checks: EvaluationStoreBatchCheck[] = [{ key: manifestKey, expected: serialized }];
    const mutations: EvaluationStoreBatchMutation[] = [];
    const retained = new Set(recordingIds);
    const protectedRuns = new Set<string>();
    const ordered = action.type === 'prune' ? action.runIds : [];
    // Only runs beyond the cap can be pruned, even if none are protected.
    const candidates = new Set(ordered.slice(MAX_RUNS_PER_PROJECT));
    const pending: { id: string; runId: string; raw: string }[] = [];
    const now = Date.now();

    const remove = (id: string, raw: string | null) => {
      const key = this.recordingArtifactKey(projectId, id);
      retained.delete(id);
      checks.push({ key, expected: raw });
      if (raw !== null) mutations.push({ type: 'delete', key });
    };

    for (const id of recordingIds) {
      const key = this.recordingArtifactKey(projectId, id);
      const raw = await this.readSerialized(key);
      if (raw === null) {
        remove(id, null);
        continue;
      }
      const artifact = this.parseRecordingArtifact(raw, projectId, id);
      if (action.type === 'delete') {
        if (artifact.runId === action.runId) remove(id, raw);
      } else if (action.type === 'promote') {
        if (artifact.runId === action.runId && artifact.reference.retention !== 'baseline') {
          checks.push({ key, expected: raw });
          artifact.reference = { id, retention: 'baseline' };
          mutations.push({ type: 'set', key, value: JSON.stringify(artifact) });
        }
      } else if (this.isExpired(artifact, now)) {
        remove(id, raw);
      } else if (artifact.reference.retention !== 'temporary') {
        protectedRuns.add(artifact.runId);
      } else if (candidates.has(artifact.runId)) {
        pending.push({ id, runId: artifact.runId, raw });
      }
    }

    const pruned = new Set(ordered.filter((id) => !protectedRuns.has(id)).slice(MAX_RUNS_PER_PROJECT));
    for (const { id, runId, raw } of pending) {
      if (pruned.has(runId)) remove(id, raw);
    }
    if (retained.size !== recordingIds.length) {
      const manifest: EvaluationRecordingManifest = { version: 1, recordingIds: [...retained] };
      mutations.push({ type: 'set', key: manifestKey, value: JSON.stringify(manifest) });
    }
    return { checks, mutations, pruned };
  }

  private async updateRecordings(projectId: ProjectId, action: RecordingUpdate): Promise<void> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const { checks, mutations } = await this.recordingChanges(projectId, action);
      if (!mutations.length || (await this.applyBatch(checks, mutations))) return;
    }
    throw new Error('Evaluation recordings changed concurrently. Retry the operation.');
  }

  private isRecordingManifest(value: unknown): value is EvaluationRecordingManifest {
    return (
      typeof value === 'object' &&
      value !== null &&
      !Array.isArray(value) &&
      (value as Partial<EvaluationRecordingManifest>).version === 1 &&
      Array.isArray((value as Partial<EvaluationRecordingManifest>).recordingIds) &&
      (value as EvaluationRecordingManifest).recordingIds.every((id) => typeof id === 'string')
    );
  }

  private isRecordingForProject(value: unknown, projectId: ProjectId): value is EvaluationRecordingArtifact {
    try {
      assertEvaluationRecordingArtifact(value);
      return value.projectId === projectId;
    } catch {
      return false;
    }
  }

  private async readLegacyDatasetSnapshot(
    projectId: ProjectId,
    fingerprint: string,
  ): Promise<EvaluationDatasetSnapshot | undefined> {
    let serialized: string | null;
    try {
      serialized = await this.readSerialized(this.datasetSnapshotKey(projectId));
    } catch (error) {
      throw this.storageError(`The ${this.#storageLabel} could not read evaluation dataset snapshots`, error);
    }
    if (serialized === null) return undefined;
    let parsed: unknown;
    try {
      parsed = JSON.parse(serialized);
    } catch (error) {
      throw this.storageError(`The ${this.#storageLabel} contains unreadable evaluation dataset snapshots`, error);
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new Error(`The ${this.#storageLabel} contains an invalid evaluation dataset-snapshot envelope.`);
    }
    const entries = Object.entries(parsed);
    if (entries.some(([fingerprint, value]) => !this.isDatasetSnapshotForProject(value, projectId, fingerprint))) {
      throw new Error(`The ${this.#storageLabel} contains invalid evaluation dataset snapshots.`);
    }
    const snapshot = Object.fromEntries(entries)[fingerprint];
    return snapshot as EvaluationDatasetSnapshot | undefined;
  }

  private parseDatasetSnapshot(
    serialized: string,
    projectId: ProjectId,
    fingerprint: string,
  ): EvaluationDatasetSnapshot {
    let parsed: unknown;
    try {
      parsed = JSON.parse(serialized);
    } catch (error) {
      throw this.storageError(`The ${this.#storageLabel} contains an unreadable evaluation dataset snapshot`, error);
    }
    if (!this.isDatasetSnapshotForProject(parsed, projectId, fingerprint)) {
      throw new Error(`The ${this.#storageLabel} contains an invalid evaluation dataset snapshot.`);
    }
    return parsed;
  }

  private isDatasetSnapshotForProject(
    value: unknown,
    projectId: ProjectId,
    fingerprint: string,
  ): value is EvaluationDatasetSnapshot {
    if (typeof value !== 'object' || value === null) return false;
    const snapshot = value as Partial<EvaluationDatasetSnapshot>;
    if (
      !(
        snapshot.projectId === projectId &&
        snapshot.fingerprint === fingerprint &&
        typeof snapshot.createdAt === 'string' &&
        typeof snapshot.dataset === 'object' &&
        snapshot.dataset !== null &&
        snapshot.dataset.projectId === projectId
      )
    )
      return false;
    try {
      return fingerprintEvaluationDataset(snapshot.dataset) === fingerprint;
    } catch {
      return false;
    }
  }

  private isExpired(artifact: EvaluationRecordingArtifact, now: number): boolean {
    return (
      artifact.reference.retention === 'temporary' &&
      artifact.reference.expiresAt != null &&
      Date.parse(artifact.reference.expiresAt) <= now
    );
  }

  private async queueProjectOperation(projectId: ProjectId, operation: () => void | Promise<void>): Promise<void> {
    const previous = this.#pendingProjectOperations.get(projectId) ?? Promise.resolve();
    const write = previous.catch(() => undefined).then(operation);
    this.#pendingProjectOperations.set(projectId, write);
    try {
      await write;
    } finally {
      if (this.#pendingProjectOperations.get(projectId) === write) this.#pendingProjectOperations.delete(projectId);
    }
  }
}
