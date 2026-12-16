import type { Pool, PoolClient } from 'pg';
import { checkDeploymentIdentity } from '../../deployment-identity.js';
import { createPostgresPool } from '../../managed-postgres-pool.js';
import { withReadOnlyWorkflowCatalog } from '../../operator-storage.js';

import type { JobStatus } from '../../../../studio-server-shared/runtime-library-types.js';
import { getManagedRuntimeLibrariesConfig, type ManagedRuntimeLibrariesConfig } from '../config.js';
import {
  deleteRuntimeLibrariesBlobObjects,
  listRuntimeLibrariesBlobObjects,
  type RuntimeLibrariesBlobObject,
} from './blob-store.js';
import {
  acquireManagedRuntimeLibrariesReleaseMutationLock,
  configureManagedRuntimeLibrariesTransactionTimeout,
  ACTIVE_JOB_STATUS_CLAUSE,
  getPoolConfig,
  queryOne,
  queryRows,
  toIsoString,
  type RuntimeLibraryJobRow,
  type RuntimeLibraryReleaseRow,
} from './schema.js';

const DAY_MS = 24 * 60 * 60 * 1_000;
const RELEASE_MIN_RETENTION_MS = 7 * DAY_MS;
const ORPHANED_ARTIFACT_MIN_RETENTION_MS = 24 * 60 * 60 * 1_000;
const SUCCEEDED_JOB_RETENTION_MS = 30 * DAY_MS;
const FAILED_JOB_RETENTION_MS = 14 * DAY_MS;
const RETAIN_NEWEST_INACTIVE_RELEASE_COUNT = 5;

const JOB_STATUSES: readonly JobStatus[] = [
  'queued',
  'running',
  'validating',
  'activating',
  'succeeded',
  'failed',
];

type ReleaseRetentionReason =
  | 'active'
  | 'in-flight-job'
  | 'recent'
  | 'newest-inactive'
  | 'integrity-missing-artifact';

type JobRetentionReason = 'in-flight' | 'within-retention';

export type ManagedRuntimeLibrariesAuditReleaseEntry = {
  releaseId: string;
  artifactBlobKey: string;
  artifactSha256: string;
  createdAt: string;
  artifactPresent: boolean;
  referencedByInFlightJob: boolean;
  retainReasons: ReleaseRetentionReason[];
  pruneCandidate: boolean;
};

export type ManagedRuntimeLibrariesAuditJobEntry = {
  jobId: string;
  type: 'install' | 'remove';
  status: JobStatus;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  lastProgressAt: string | null;
  releaseId: string | null;
  cancelRequestedAt: string | null;
  retainReasons: JobRetentionReason[];
  pruneCandidate: boolean;
};

export type ManagedRuntimeLibrariesAuditObjectEntry = {
  key: string;
  size: number;
  lastModified: string | null;
  orphaned: boolean;
  pruneCandidate: boolean;
};

export type ManagedRuntimeLibrariesPrunePlan = {
  retainedReleaseIds: string[];
  pruneCandidateReleaseIds: string[];
  retainedJobIds: string[];
  pruneCandidateJobIds: string[];
  pruneCandidateOrphanedArtifactKeys: string[];
};

export type ManagedRuntimeLibrariesAuditSnapshot = {
  generatedAt: string;
  activeReleaseId: string | null;
  totalReleaseCount: number;
  totalJobCount: number;
  totalJobCountByStatus: Record<JobStatus, number>;
  totalObjectCount: number;
  totalObjectBytes: number;
  releaseRowsMissingArtifacts: Array<{
    releaseId: string;
    artifactBlobKey: string;
    createdAt: string;
  }>;
  orphanedArtifacts: ManagedRuntimeLibrariesAuditObjectEntry[];
  releasesReferencedByInFlightJobs: string[];
  releases: ManagedRuntimeLibrariesAuditReleaseEntry[];
  jobs: ManagedRuntimeLibrariesAuditJobEntry[];
  objects: ManagedRuntimeLibrariesAuditObjectEntry[];
  prunePlan: ManagedRuntimeLibrariesPrunePlan;
};

export type ManagedRuntimeLibrariesPruneDriver = {
  audit: () => Promise<ManagedRuntimeLibrariesAuditSnapshot>;
  /** Test-only seam for proving that an audit plan is rechecked before deletion. */
  revalidateBeforeApply?: (before: ManagedRuntimeLibrariesAuditSnapshot) => Promise<ManagedRuntimeLibrariesAuditSnapshot>;
  deleteJobs: (jobIds: string[]) => Promise<number>;
  deleteReleases: (releaseIds: string[]) => Promise<number>;
  deleteObjects: (keys: string[]) => Promise<number>;
};

type CleanupQueryState = {
  activeReleaseId: string | null;
  releases: RuntimeLibraryReleaseRow[];
  jobs: RuntimeLibraryJobRow[];
  objects: RuntimeLibrariesBlobObject[];
};

function toTimestampMs(value: string | Date | null | undefined): number | null {
  const iso = toIsoString(value);
  if (!iso) {
    return null;
  }

  const timestamp = Date.parse(iso);
  return Number.isFinite(timestamp) ? timestamp : null;
}

function sortByNewestCreated<T extends { created_at: string | Date }>(entries: T[]): T[] {
  return [...entries].sort((left, right) => {
    const leftMs = toTimestampMs(left.created_at) ?? 0;
    const rightMs = toTimestampMs(right.created_at) ?? 0;
    return rightMs - leftMs;
  });
}

function createEmptyJobStatusCounts(): Record<JobStatus, number> {
  return {
    queued: 0,
    running: 0,
    validating: 0,
    activating: 0,
    succeeded: 0,
    failed: 0,
  };
}

function buildManagedRuntimeLibrariesAuditSnapshotFromState(
  state: CleanupQueryState,
  now = new Date(),
): ManagedRuntimeLibrariesAuditSnapshot {
  const nowMs = now.getTime();
  const activeReleaseId = state.activeReleaseId;
  const inFlightStatuses = new Set<JobStatus>(['queued', 'running', 'validating', 'activating']);
  const inFlightReleaseIds = new Set(
    state.jobs
      .filter((job) => inFlightStatuses.has(job.status) && job.release_id)
      .map((job) => job.release_id!)
      .filter(Boolean),
  );
  const objectByKey = new Map(state.objects.map((entry) => [entry.key, entry]));
  const releaseArtifactKeys = new Set(state.releases.map((release) => release.artifact_blob_key));
  const releaseRetentionReasons = new Map<string, Set<ReleaseRetentionReason>>();
  const missingArtifactReleaseIds = new Set<string>();

  for (const release of state.releases) {
    const reasons = new Set<ReleaseRetentionReason>();
    const createdMs = toTimestampMs(release.created_at) ?? 0;

    if (release.release_id === activeReleaseId) {
      reasons.add('active');
    }

    if (inFlightReleaseIds.has(release.release_id)) {
      reasons.add('in-flight-job');
    }

    if (createdMs >= nowMs - RELEASE_MIN_RETENTION_MS) {
      reasons.add('recent');
    }

    if (!objectByKey.has(release.artifact_blob_key)) {
      reasons.add('integrity-missing-artifact');
      missingArtifactReleaseIds.add(release.release_id);
    }

    releaseRetentionReasons.set(release.release_id, reasons);
  }

  const newestInactive = sortByNewestCreated(
    state.releases.filter((release) => release.release_id !== activeReleaseId),
  ).slice(0, RETAIN_NEWEST_INACTIVE_RELEASE_COUNT);

  for (const release of newestInactive) {
    releaseRetentionReasons.get(release.release_id)?.add('newest-inactive');
  }

  const releases = sortByNewestCreated(state.releases).map<ManagedRuntimeLibrariesAuditReleaseEntry>((release) => {
    const retainReasons = Array.from(releaseRetentionReasons.get(release.release_id) ?? []).sort();
    return {
      releaseId: release.release_id,
      artifactBlobKey: release.artifact_blob_key,
      artifactSha256: release.artifact_sha256,
      createdAt: toIsoString(release.created_at) ?? new Date(0).toISOString(),
      artifactPresent: objectByKey.has(release.artifact_blob_key),
      referencedByInFlightJob: inFlightReleaseIds.has(release.release_id),
      retainReasons,
      pruneCandidate: retainReasons.length === 0,
    };
  });

  const jobStatusCounts = createEmptyJobStatusCounts();
  for (const job of state.jobs) {
    jobStatusCounts[job.status] += 1;
  }

  const jobs = sortByNewestCreated(state.jobs).map<ManagedRuntimeLibrariesAuditJobEntry>((job) => {
    const retainReasons: JobRetentionReason[] = [];
    if (inFlightStatuses.has(job.status)) {
      retainReasons.push('in-flight');
    } else {
      const cutoff = job.status === 'succeeded'
        ? nowMs - SUCCEEDED_JOB_RETENTION_MS
        : nowMs - FAILED_JOB_RETENTION_MS;
      const referenceMs = toTimestampMs(job.finished_at) ??
        toTimestampMs(job.progress_at) ??
        toTimestampMs(job.created_at) ??
        0;
      if (referenceMs >= cutoff) {
        retainReasons.push('within-retention');
      }
    }

    return {
      jobId: job.job_id,
      type: job.type,
      status: job.status,
      createdAt: toIsoString(job.created_at) ?? new Date(0).toISOString(),
      startedAt: toIsoString(job.started_at),
      finishedAt: toIsoString(job.finished_at),
      lastProgressAt: toIsoString(job.progress_at),
      releaseId: job.release_id,
      cancelRequestedAt: toIsoString(job.cancel_requested_at),
      retainReasons,
      pruneCandidate: retainReasons.length === 0,
    };
  });

  const objects = [...state.objects]
    .sort((left, right) => {
      const leftMs = toTimestampMs(left.lastModified) ?? 0;
      const rightMs = toTimestampMs(right.lastModified) ?? 0;
      return rightMs - leftMs;
    })
    .map<ManagedRuntimeLibrariesAuditObjectEntry>((entry) => {
      const orphaned = !releaseArtifactKeys.has(entry.key);
      const lastModifiedMs = toTimestampMs(entry.lastModified);
      return {
        key: entry.key,
        size: entry.size,
        lastModified: entry.lastModified,
        orphaned,
        pruneCandidate: orphaned && lastModifiedMs !== null && lastModifiedMs < nowMs - ORPHANED_ARTIFACT_MIN_RETENTION_MS,
      };
    });

  const prunePlan: ManagedRuntimeLibrariesPrunePlan = {
    retainedReleaseIds: releases.filter((release) => !release.pruneCandidate).map((release) => release.releaseId),
    pruneCandidateReleaseIds: releases.filter((release) => release.pruneCandidate).map((release) => release.releaseId),
    retainedJobIds: jobs.filter((job) => !job.pruneCandidate).map((job) => job.jobId),
    pruneCandidateJobIds: jobs.filter((job) => job.pruneCandidate).map((job) => job.jobId),
    pruneCandidateOrphanedArtifactKeys: objects
      .filter((entry) => entry.pruneCandidate)
      .map((entry) => entry.key),
  };

  return {
    generatedAt: now.toISOString(),
    activeReleaseId,
    totalReleaseCount: releases.length,
    totalJobCount: jobs.length,
    totalJobCountByStatus: jobStatusCounts,
    totalObjectCount: objects.length,
    totalObjectBytes: objects.reduce((sum, entry) => sum + entry.size, 0),
    releaseRowsMissingArtifacts: releases
      .filter((release) => !release.artifactPresent)
      .map((release) => ({
        releaseId: release.releaseId,
        artifactBlobKey: release.artifactBlobKey,
        createdAt: release.createdAt,
      })),
    orphanedArtifacts: objects.filter((entry) => entry.orphaned),
    releasesReferencedByInFlightJobs: Array.from(inFlightReleaseIds).sort(),
    releases,
    jobs,
    objects,
    prunePlan,
  };
}

const missingCatalog = 'Runtime-library catalog is not initialized. Start the runtime-library service first.';

async function queryCleanupState(client: PoolClient): Promise<CleanupQueryState> {
  const activation = await queryOne<{ active_release_id: string | null }>(
    client,
    "SELECT active_release_id FROM runtime_library_activation WHERE slot = 'default'",
  );
  if (!activation) throw new Error(missingCatalog);
  const releases = await queryRows<RuntimeLibraryReleaseRow>(
    client,
    'SELECT release_id, packages_json, artifact_blob_key, artifact_sha256, created_at FROM runtime_library_releases',
  );
  const jobs = await queryRows<RuntimeLibraryJobRow>(
    client,
    `SELECT job_id, type, status, packages_json, error, claimed_by, created_at, started_at, finished_at,
            progress_at, cancel_requested_at, release_id FROM runtime_library_jobs`,
  );
  return { activeReleaseId: activation.active_release_id, releases, jobs, objects: [] };
}

async function readCleanupSnapshot(pool: Pool) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const state = await queryCleanupState(client);
    await client.query('COMMIT');
    return state;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === '42P01') {
      throw new Error(missingCatalog, { cause: error });
    }
    throw error;
  } finally {
    // A one-shot audit never reuses the connection, including an aborted transaction.
    client.release(true);
  }
}

export async function auditManagedRuntimeLibrariesState(
  options: { now?: Date; config?: ManagedRuntimeLibrariesConfig } = {},
): Promise<ManagedRuntimeLibrariesAuditSnapshot> {
  const config = options.config ?? getManagedRuntimeLibrariesConfig();
  const state = await withReadOnlyWorkflowCatalog(config, readCleanupSnapshot);
  state.objects = await listRuntimeLibrariesBlobObjects(config);
  return buildManagedRuntimeLibrariesAuditSnapshotFromState(state, options.now);
}

type ManagedRuntimeLibraryPruneApplication = {
  deletedJobCount: number;
  deletedReleaseCount: number;
  deletedObjectCount: number;
};

function intersectCandidateIds(candidates: string[], currentCandidates: string[]): string[] {
  const currentCandidateSet = new Set(currentCandidates);
  return candidates.filter((candidate) => currentCandidateSet.has(candidate));
}

async function applyManagedRuntimeLibrariesPrune(
  config: ManagedRuntimeLibrariesConfig,
  before: ManagedRuntimeLibrariesAuditSnapshot,
  now?: Date,
): Promise<ManagedRuntimeLibraryPruneApplication> {
  const pool = createPostgresPool(getPoolConfig(config));
  let client: PoolClient | null = null;
  let releaseError: Error | undefined;
  let committed = false;
  let deletedJobCount = 0;
  let deletedReleaseCount = 0;
  let objectKeysToDelete: string[] = [];

  try {
    try {
      // Listing object storage can be slow. It is read-only and immutable
      // release keys are unique, so capture this part of the revalidation
      // before taking the PostgreSQL mutation lock.
      const currentObjects = await listRuntimeLibrariesBlobObjects(config);
      client = await pool.connect();
      await client.query('BEGIN');
      await configureManagedRuntimeLibrariesTransactionTimeout(client);
      await acquireManagedRuntimeLibrariesReleaseMutationLock(client);
      await checkDeploymentIdentity(client, process.env.RIVET_INSTALLATION_ID);

      // A prune plan is advisory. Re-read database state while activation is
      // excluded so a release or uploaded key that became referenced since the
      // audit cannot be deleted from a stale candidate list.
      const currentState = await queryCleanupState(client);
      currentState.objects = currentObjects;
      const current = buildManagedRuntimeLibrariesAuditSnapshotFromState(currentState, now);
      const jobIds = intersectCandidateIds(
        before.prunePlan.pruneCandidateJobIds,
        current.prunePlan.pruneCandidateJobIds,
      );
      const releaseIds = intersectCandidateIds(
        before.prunePlan.pruneCandidateReleaseIds,
        current.prunePlan.pruneCandidateReleaseIds,
      );
      const orphanedArtifactKeys = intersectCandidateIds(
        before.prunePlan.pruneCandidateOrphanedArtifactKeys,
        current.prunePlan.pruneCandidateOrphanedArtifactKeys,
      );

      if (jobIds.length > 0) {
        const deletedJobs = await client.query<{ job_id: string }>(
          `
            DELETE FROM runtime_library_jobs
            WHERE job_id = ANY($1::text[])
              AND status NOT IN ${ACTIVE_JOB_STATUS_CLAUSE}
            RETURNING job_id
          `,
          [jobIds],
        );
        deletedJobCount = deletedJobs.rowCount ?? deletedJobs.rows.length;
      }

      let deletedReleaseArtifactKeys: string[] = [];
      if (releaseIds.length > 0) {
        const deletedReleases = await client.query<{ artifact_blob_key: string }>(
          `
            DELETE FROM runtime_library_releases AS release
            WHERE release.release_id = ANY($1::text[])
              AND NOT EXISTS (
                SELECT 1
                FROM runtime_library_activation AS activation
                WHERE activation.active_release_id = release.release_id
              )
              AND NOT EXISTS (
                SELECT 1
                FROM runtime_library_jobs AS job
                WHERE job.release_id = release.release_id
                  AND job.status IN ${ACTIVE_JOB_STATUS_CLAUSE}
              )
            RETURNING artifact_blob_key
          `,
          [releaseIds],
        );
        deletedReleaseCount = deletedReleases.rowCount ?? deletedReleases.rows.length;
        deletedReleaseArtifactKeys = deletedReleases.rows.map((row) => row.artifact_blob_key);
      }

      objectKeysToDelete = Array.from(new Set([
        ...deletedReleaseArtifactKeys,
        ...orphanedArtifactKeys,
      ]));
      await client.query('COMMIT');
      committed = true;
    } catch (error) {
      releaseError = error instanceof Error ? error : new Error(String(error));
      if (client && !committed) {
        await client.query('ROLLBACK').catch(() => {});
      }
      throw releaseError;
    } finally {
      client?.release(releaseError);
    }

    if (objectKeysToDelete.length === 0) {
      return { deletedJobCount, deletedReleaseCount, deletedObjectCount: 0 };
    }

    // Object storage has no shared transaction with PostgreSQL. Recheck at the
    // final boundary and retain anything that acquired a release reference.
    const stillUnreferenced = await queryRows<{ key: string }>(
      pool,
      `
        SELECT candidate.key
        FROM unnest($1::text[]) AS candidate(key)
        WHERE NOT EXISTS (
          SELECT 1
          FROM runtime_library_releases AS release
          WHERE release.artifact_blob_key = candidate.key
        )
      `,
      [objectKeysToDelete],
    );
    const deletedObjectCount = await deleteRuntimeLibrariesBlobObjects(
      config,
      stillUnreferenced.map((entry) => entry.key),
    );
    return { deletedJobCount, deletedReleaseCount, deletedObjectCount };
  } finally {
    await pool.end();
  }
}

export async function pruneManagedRuntimeLibrariesState(options: {
  apply?: boolean;
  now?: Date;
  config?: ManagedRuntimeLibrariesConfig;
  driver?: ManagedRuntimeLibrariesPruneDriver;
  /** Persist exactly the candidate set that bounds deletion, before taking any mutation lock. */
  onPlan?: (snapshot: ManagedRuntimeLibrariesAuditSnapshot) => Promise<void>;
} = {}): Promise<{
  before: ManagedRuntimeLibrariesAuditSnapshot;
  deletedReleaseCount: number;
  deletedJobCount: number;
  deletedObjectCount: number;
  after: ManagedRuntimeLibrariesAuditSnapshot;
}> {
  const driver = options.driver;
  const config = driver ? undefined : (options.config ?? getManagedRuntimeLibrariesConfig());
  const before = driver
    ? await driver.audit()
    : await auditManagedRuntimeLibrariesState({ now: options.now, config: config! });

  await options.onPlan?.(before);
  if (!options.apply) {
    return {
      before,
      deletedReleaseCount: 0,
      deletedJobCount: 0,
      deletedObjectCount: 0,
      after: before,
    };
  }

  const applied = driver
    ? await (async () => {
        const current = await driver.revalidateBeforeApply?.(before) ?? before;
        const jobIds = intersectCandidateIds(
          before.prunePlan.pruneCandidateJobIds,
          current.prunePlan.pruneCandidateJobIds,
        );
        const releaseIds = intersectCandidateIds(
          before.prunePlan.pruneCandidateReleaseIds,
          current.prunePlan.pruneCandidateReleaseIds,
        );
        const orphanedArtifactKeys = intersectCandidateIds(
          before.prunePlan.pruneCandidateOrphanedArtifactKeys,
          current.prunePlan.pruneCandidateOrphanedArtifactKeys,
        );
        const releaseArtifacts = current.releases
          .filter((release) => releaseIds.includes(release.releaseId))
          .map((release) => release.artifactBlobKey);
        return {
          deletedJobCount: await driver.deleteJobs(jobIds),
          deletedReleaseCount: await driver.deleteReleases(releaseIds),
          deletedObjectCount: await driver.deleteObjects(Array.from(new Set([
            ...releaseArtifacts,
            ...orphanedArtifactKeys,
          ]))),
        };
      })()
    : await applyManagedRuntimeLibrariesPrune(config!, before, options.now);
  const after = driver
    ? await driver.audit()
    : await auditManagedRuntimeLibrariesState({ now: options.now, config: config! });
  const retainedReleaseIdSet = new Set(before.prunePlan.retainedReleaseIds);
  const retainedMissingArtifacts = after.releaseRowsMissingArtifacts.filter((release) =>
    retainedReleaseIdSet.has(release.releaseId),
  );

  if (retainedMissingArtifacts.length > 0) {
    const releaseIds = retainedMissingArtifacts.map((entry) => entry.releaseId).join(', ');
    throw new Error(`Retained release rows still reference missing artifacts after prune: ${releaseIds}`);
  }

  return {
    before,
    deletedReleaseCount: applied.deletedReleaseCount,
    deletedJobCount: applied.deletedJobCount,
    deletedObjectCount: applied.deletedObjectCount,
    after,
  };
}

export const managedRuntimeLibrariesCleanupPolicy = {
  releaseMinRetentionMs: RELEASE_MIN_RETENTION_MS,
  orphanedArtifactMinRetentionMs: ORPHANED_ARTIFACT_MIN_RETENTION_MS,
  succeededJobRetentionMs: SUCCEEDED_JOB_RETENTION_MS,
  failedJobRetentionMs: FAILED_JOB_RETENTION_MS,
  retainNewestInactiveReleaseCount: RETAIN_NEWEST_INACTIVE_RELEASE_COUNT,
};

export { buildManagedRuntimeLibrariesAuditSnapshotFromState };
