import assert from 'node:assert/strict';
import test from 'node:test';
import { Client, type Pool, type PoolConfig } from 'pg';
import type { ManagedRuntimeLibrariesAuditSnapshot } from '../runtime-libraries/managed/cleanup.js';
import type { RuntimeLibraryJobRow, RuntimeLibraryReplicaStatusRow } from '../runtime-libraries/managed/schema.js';
import { getManagedDbPoolConfig } from '../routes/workflows/managed/db.js';
import { getPostgresAppSettingsPoolConfigFromEnv } from '../app-settings/managed-settings-store.js';
import { withScopedEnv } from './helpers/runtime-library-harness.js';
import { verifyRuntimeLibrarySchemaClaimConcurrency } from './helpers/runtime-library-schema-concurrency.js';
import { withDeploymentStorageSettings } from './helpers/seed-deployment-storage.js';

const cleanup = await import('../runtime-libraries/managed/cleanup.js');
const managedSchema = await import('../runtime-libraries/managed/schema.js');
const managedState = await import('../runtime-libraries/managed/state.js');
const runtimeLibrariesConfig = await import('../runtime-libraries/config.js');
const bootstrapConfig = (await import(
  new URL('../../../studio-server-bootstrap/config.mjs', import.meta.url).href
)) as {
  isManagedRuntimeLibrariesEnabled: (settings?: unknown) => boolean;
  getManagedRuntimeLibrariesPoolConfig: (config: Record<string, unknown>) => PoolConfig;
  getManagedRuntimeLibrariesConfig: (settings?: Record<string, unknown>) => Record<string, unknown>;
};
const deploymentStorageSettings = await import('../deployment-storage-settings.js');

const runtimeEnvKeys = [
  'RIVET_RUNTIME_LIBS_SYNC_POLL_INTERVAL_MS',
  'RIVET_RUNTIME_LIBRARIES_SYNC_POLL_INTERVAL_MS',
  'RIVET_RUNTIME_LIBRARIES_REPLICA_STATUS_RETENTION_MS',
  'RIVET_RUNTIME_LIBRARIES_REPLICA_STATUS_CLEANUP_INTERVAL_MS',
  'RIVET_RUNTIME_PROCESS_ROLE',
  'RIVET_RUNTIME_LIBRARIES_REPLICA_TIER',
  'RIVET_RUNTIME_LIBRARIES_JOB_WORKER_ENABLED',
] as const;

const managedSettings = {
  storageMode: 'managed',
  databaseMode: 'managed',
  databaseSslMode: 'verify-full',
  databaseConnectionString: 'postgresql://saved-user:saved-pass@example-db:25060/defaultdb?sslmode=disable',
  storageUrl: 'https://saved-bucket.sfo3.digitaloceanspaces.com',
  storageAccessKeyId: 'saved-key-id',
  storageAccessKey: 'saved-secret',
} as const;

const dockerSettings = {
  storageMode: 'managed',
  databaseMode: 'local-docker',
  storageUrl: 'http://workflow-minio:9000/rivet-artifacts',
  storageAccessKeyId: 'minioadmin',
  storageAccessKey: 'minioadmin',
} as const;

async function withRuntimeConfig(
  env: Partial<Record<(typeof runtimeEnvKeys)[number], string>>,
  check: () => void,
  settings: Parameters<typeof withDeploymentStorageSettings>[0] = managedSettings,
) {
  await withScopedEnv(runtimeEnvKeys, env, () => withDeploymentStorageSettings(settings, check));
}

function assertMatchingConfig() {
  const saved = deploymentStorageSettings.readDeploymentStorageRuntimeSettingsSync();
  const config = runtimeLibrariesConfig.getManagedRuntimeLibrariesConfig();
  assert.deepEqual(bootstrapConfig.getManagedRuntimeLibrariesConfig(saved), config);
  return config;
}

function isoDaysBefore(now: Date, days: number): string {
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1_000).toISOString();
}

function isoHoursBefore(now: Date, hours: number): string {
  return new Date(now.getTime() - hours * 60 * 60 * 1_000).toISOString();
}

test('API and bootstrap use saved PostgreSQL and object storage settings for runtime libraries', async () => {
  await withRuntimeConfig(
    { RIVET_RUNTIME_PROCESS_ROLE: 'api', RIVET_RUNTIME_LIBRARIES_SYNC_POLL_INTERVAL_MS: '7000' },
    () => {
      const settings = deploymentStorageSettings.readDeploymentStorageRuntimeSettingsSync();
      assert.equal(runtimeLibrariesConfig.getRuntimeLibrariesBackendMode(), 'managed');
      assert.equal(bootstrapConfig.isManagedRuntimeLibrariesEnabled(settings), true);
      const config = assertMatchingConfig();
      assert.equal(config.objectStorageBucket, 'saved-bucket');
      assert.equal(config.objectStorageAccessKeyId, 'saved-key-id');
      assert.equal(config.databaseSslMode, 'verify-full');
      assert.equal(config.syncPollIntervalMs, 7_000);
      assert.equal(config.replicaStatusRetentionMs, 15 * 60 * 1_000);
      assert.equal(config.replicaStatusCleanupIntervalMs, 5 * 60 * 1_000);
    },
  );
});

test('local Docker runtime libraries use PostgreSQL and keep replica status for one day', async () => {
  await withRuntimeConfig(
    { RIVET_RUNTIME_PROCESS_ROLE: 'executor' },
    () => {
      const config = assertMatchingConfig();
      assert.equal(config.databaseUrl, 'postgres://rivet:rivet@workflow-postgres:5432/rivet');
      assert.equal(config.replicaStatusRetentionMs, 24 * 60 * 60 * 1_000);
      assert.equal(config.replicaStatusCleanupIntervalMs, 15 * 60 * 1_000);
    },
    dockerSettings,
  );
});

test('runtime-library config rejects invalid explicit process roles', async () => {
  await withRuntimeConfig({ RIVET_RUNTIME_PROCESS_ROLE: 'worker' }, () => {
    const saved = deploymentStorageSettings.readDeploymentStorageRuntimeSettingsSync();
    assert.throws(() => runtimeLibrariesConfig.getManagedRuntimeLibrariesConfig(), /RIVET_RUNTIME_PROCESS_ROLE/);
    assert.throws(() => bootstrapConfig.getManagedRuntimeLibrariesConfig(saved), /RIVET_RUNTIME_PROCESS_ROLE/);
  });
});

test('API and bootstrap respect explicit replica-tier and job-worker flags', async () => {
  await withRuntimeConfig(
    {
      RIVET_RUNTIME_PROCESS_ROLE: 'api',
      RIVET_RUNTIME_LIBRARIES_REPLICA_TIER: 'none',
      RIVET_RUNTIME_LIBRARIES_JOB_WORKER_ENABLED: 'false',
    },
    () => {
      const config = assertMatchingConfig();
      assert.equal(config.runtimeReplicaTier, 'none');
      assert.equal(config.jobWorkerEnabled, false);
    },
  );
});

test('API and bootstrap fall back on non-positive interval overrides', async () => {
  await withRuntimeConfig(
    {
      RIVET_RUNTIME_PROCESS_ROLE: 'api',
      RIVET_RUNTIME_LIBRARIES_SYNC_POLL_INTERVAL_MS: '0',
      RIVET_RUNTIME_LIBRARIES_REPLICA_STATUS_RETENTION_MS: '-1',
      RIVET_RUNTIME_LIBRARIES_REPLICA_STATUS_CLEANUP_INTERVAL_MS: '0',
    },
    () => {
      const config = assertMatchingConfig();
      assert.equal(config.syncPollIntervalMs, 5_000);
      assert.equal(config.replicaStatusRetentionMs, 15 * 60 * 1_000);
      assert.equal(config.replicaStatusCleanupIntervalMs, 5 * 60 * 1_000);
    },
  );
});

test('managed runtime-library bootstrap accepts the authoritative settings snapshot without a projection file', () => {
  const config = bootstrapConfig.getManagedRuntimeLibrariesConfig({
    storageMode: 'managed',
    databaseMode: 'managed',
    databaseConnectionString: 'postgresql://user:pass@db.example.test/rivet',
    databaseSslMode: 'require',
    storageUrl: '',
    objectStorageBucket: 'tenant-bucket',
    objectStorageEndpoint: 'https://objects.example.test',
    objectStorageRegion: 'provider-region-7',
    objectStorageForcePathStyle: true,
    storageAccessKeyId: 'access',
    storageAccessKey: 'secret',
  });
  assert.equal(config.objectStorageBucket, 'tenant-bucket');
  assert.equal(config.objectStorageRegion, 'provider-region-7');
  assert.equal(config.objectStorageForcePathStyle, true);
  assert.equal(config.databaseUrl, 'postgresql://user:pass@db.example.test/rivet');
});

test('executor, settings and workflow pools enforce the same PostgreSQL policy at the driver', () => {
  const base = 'postgresql://user:pass@db.example.test/rivet';
  const url = base + '?SSLMODE=disable&application_name=rivet&statement_timeout=0&query_timeout=0';
  for (const mode of ['disable', 'require', 'verify-full'] as const) {
    const configs = [
      bootstrapConfig.getManagedRuntimeLibrariesPoolConfig({ databaseUrl: url, databaseSslMode: mode }),
      getManagedDbPoolConfig({ databaseUrl: url, databaseSslMode: mode }),
      getPostgresAppSettingsPoolConfigFromEnv({
        RIVET_APP_SETTINGS_DATABASE_URL: url,
        RIVET_DEPLOYMENT_DATABASE_SSL_MODE: mode,
      }),
    ];
    for (const config of configs) {
      const parameters = (new Client(config) as unknown as { connectionParameters: PoolConfig }).connectionParameters;
      assert.equal(config.connectionString, base + '?application_name=rivet');
      assert.deepEqual(parameters.ssl, mode === 'disable' ? false : { rejectUnauthorized: mode === 'verify-full' });
      assert.equal(config.connectionTimeoutMillis, 10_000);
      assert.equal(parameters.statement_timeout, 60_000);
      assert.equal(config.query_timeout, 65_000);
    }
  }
  const executor = (databaseUrl: string, databaseSslMode: string) =>
    bootstrapConfig.getManagedRuntimeLibrariesPoolConfig({ databaseUrl, databaseSslMode });
  assert.throws(() => executor(base + '?ssl=no-verify', 'verify-full'), /TLS overrides/);
  assert.throws(() => executor(base, 'typo'), /SSL mode/);
  assert.throws(
    () =>
      getPostgresAppSettingsPoolConfigFromEnv({
        RIVET_APP_SETTINGS_DATABASE_URL: base,
        RIVET_DEPLOYMENT_DATABASE_SSL_MODE: 'typo',
      }),
    /SSL mode/,
  );
  assert.throws(
    () => executor('invalid-private-url', 'require'),
    (error: Error) => {
      assert.doesNotMatch(JSON.stringify(error) + error.message, /private/);
      return true;
    },
  );
});

test('the concurrency regression releases partially acquired clients when connection setup fails', async () => {
  for (const failAfter of [1, 2]) {
    const failure = new Error('connection unavailable'),
      released: number[] = [];
    let acquired = 0;
    const pool = {
      connect: async () => {
        const index = acquired++;
        if (index === failAfter) throw failure;
        return {
          query: async () => ({ rows: [] }),
          release: () => {
            released.push(index);
          },
        };
      },
    } as unknown as Pool;
    await assert.rejects(verifyRuntimeLibrarySchemaClaimConcurrency(pool), failure);
    assert.deepEqual(
      released,
      Array.from({ length: failAfter }, (_, i) => i),
    );
  }
});

test('managed runtime-library schema init serializes DDL behind an advisory lock', async () => {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  let released = false;
  const fakePool = {
    connect: async () => ({
      query: async (sql: string, params: unknown[] = []) => {
        queries.push({ sql, params });
        return { rows: [], rowCount: 0 };
      },
      release: () => {
        released = true;
      },
    }),
  } as unknown as Pool;

  await managedSchema.ensureManagedRuntimeLibrariesSchema(fakePool);

  assert.equal(queries.length, 3);
  assert.equal(queries[0]?.sql, 'SELECT pg_advisory_lock($1::integer, $2::integer)');
  assert.equal(queries[1]?.sql, managedSchema.MANAGED_RUNTIME_LIBRARIES_SCHEMA_SQL);
  assert.equal(queries[2]?.sql, 'SELECT pg_advisory_unlock($1::integer, $2::integer)');
  assert.deepEqual(queries[0]?.params, queries[2]?.params);
  assert.equal(released, true);
});

test('managed runtime-library schema init preserves the schema error and still releases the advisory lock client', async () => {
  const schemaError = new Error('schema failed');
  const unlockError = new Error('unlock failed');
  const warnings: unknown[][] = [];
  const originalWarn = console.warn;
  let released = false;
  let unlockAttempted = false;
  const fakePool = {
    connect: async () => ({
      query: async (sql: string) => {
        if (sql === managedSchema.MANAGED_RUNTIME_LIBRARIES_SCHEMA_SQL) {
          throw schemaError;
        }
        if (sql === 'SELECT pg_advisory_unlock($1::integer, $2::integer)') {
          unlockAttempted = true;
          throw unlockError;
        }
        return { rows: [], rowCount: 0 };
      },
      release: () => {
        released = true;
      },
    }),
  } as unknown as Pool;

  console.warn = (...args: unknown[]) => {
    warnings.push(args);
  };

  try {
    await assert.rejects(managedSchema.ensureManagedRuntimeLibrariesSchema(fakePool), schemaError);
  } finally {
    console.warn = originalWarn;
  }

  assert.equal(unlockAttempted, true);
  assert.equal(released, true);
  assert.equal(warnings.length, 1);
  assert.match(String(warnings[0]?.[0] ?? ''), /Failed to release managed schema advisory lock/);
  assert.equal(warnings[0]?.[1], unlockError);
});

const auditTime = new Date('2026-04-05T12:00:00.000Z');

function release(id: string, daysAgo: number) {
  return {
    release_id: id,
    packages_json: {},
    artifact_blob_key: `releases/${id}/release.tar`,
    artifact_sha256: `sha-${id}`,
    created_at: isoDaysBefore(auditTime, daysAgo),
  };
}

function artifact(row: ReturnType<typeof release>) {
  return { key: row.artifact_blob_key, size: 10, lastModified: row.created_at };
}

function job(
  id: string,
  status: 'running' | 'succeeded' | 'failed',
  daysAgo: number,
  releaseId: string | null = null,
): RuntimeLibraryJobRow {
  const at = isoDaysBefore(auditTime, daysAgo);
  return {
    job_id: id,
    type: 'install',
    status,
    packages_json: [],
    error: status === 'failed' ? 'boom' : null,
    claimed_by: status === 'running' ? 'worker-1' : null,
    created_at: at,
    started_at: at,
    finished_at: status === 'running' ? null : at,
    progress_at: at,
    cancel_requested_at: null,
    release_id: releaseId,
  };
}

// The five newest inactive releases are always protected, even when old.
function retainedReleases() {
  return [release('release-active', 1), ...[2, 10, 20, 30, 40].map((days) => release(`release-${days}d`, days))];
}

function pruneState() {
  const releases = [...retainedReleases(), release('release-prune', 120)];
  return {
    activeReleaseId: 'release-active',
    releases,
    jobs: [job('job-prune', 'failed', 35)],
    objects: [
      ...releases.map(artifact),
      { key: 'orphaned/old.tar', size: 7, lastModified: isoDaysBefore(auditTime, 3) },
    ],
  };
}

test('managed runtime-library audit reports integrity issues and prune candidates correctly', () => {
  const state = pruneState();
  const inflight = release('release-inflight', 90);
  const snapshot = cleanup.buildManagedRuntimeLibrariesAuditSnapshotFromState(
    {
      ...state,
      releases: [...state.releases, release('release-missing', 50), inflight],
      jobs: [
        job('job-running', 'running', 1, 'release-inflight'),
        job('job-succeeded-recent', 'succeeded', 3, 'release-10d'),
        job('job-succeeded-old', 'succeeded', 40, 'release-40d'),
        job('job-failed-recent', 'failed', 5),
        job('job-failed-old', 'failed', 20),
      ],
      objects: [
        ...state.objects,
        artifact(inflight),
        { key: 'orphaned/new.tar', size: 7, lastModified: isoHoursBefore(auditTime, 1) },
        { key: 'orphaned/undated.tar', size: 7, lastModified: null },
      ],
    },
    auditTime,
  );

  assert.equal(snapshot.activeReleaseId, 'release-active');
  assert.deepEqual(
    snapshot.releaseRowsMissingArtifacts.map((entry) => entry.releaseId),
    ['release-missing'],
  );
  assert.deepEqual(
    snapshot.orphanedArtifacts.map((entry) => entry.key),
    ['orphaned/new.tar', 'orphaned/old.tar', 'orphaned/undated.tar'],
  );
  assert.deepEqual(snapshot.releasesReferencedByInFlightJobs, ['release-inflight']);
  assert.deepEqual(snapshot.prunePlan.pruneCandidateReleaseIds, ['release-prune']);
  assert.deepEqual(snapshot.prunePlan.pruneCandidateJobIds.sort(), ['job-failed-old', 'job-succeeded-old']);
  assert.deepEqual(snapshot.prunePlan.pruneCandidateOrphanedArtifactKeys, ['orphaned/old.tar']);
});

function readOnlyPruneDriver() {
  const snapshot = cleanup.buildManagedRuntimeLibrariesAuditSnapshotFromState(pruneState(), auditTime);
  const unexpected = async () => assert.fail('pruning requires a saved plan and apply mode');
  return { audit: async () => snapshot, deleteJobs: unexpected, deleteReleases: unexpected, deleteObjects: unexpected };
}

test('a failed plan write stops pruning before any mutation', async () => {
  const failed = new Error('snapshot unavailable');
  await assert.rejects(
    cleanup.pruneManagedRuntimeLibrariesState({
      apply: true,
      onPlan: async () => {
        throw failed;
      },
      driver: readOnlyPruneDriver(),
    }),
    failed,
  );
});

test('managed runtime-library prune dry run does not delete anything', async () => {
  const result = await cleanup.pruneManagedRuntimeLibrariesState({ apply: false, driver: readOnlyPruneDriver() });
  assert.deepEqual(result.before.prunePlan.pruneCandidateReleaseIds, ['release-prune']);
  assert.equal(result.deletedJobCount, 0);
  assert.equal(result.deletedReleaseCount, 0);
  assert.equal(result.deletedObjectCount, 0);
  assert.equal(result.after, result.before);
});

function pruneDriver(before: ManagedRuntimeLibrariesAuditSnapshot, after: ManagedRuntimeLibrariesAuditSnapshot) {
  const deleted = { jobs: [] as string[], releases: [] as string[], objects: [] as string[] };
  let audited = false;
  const collect = (target: string[]) => async (ids: string[]) => {
    target.push(...ids);
    return ids.length;
  };
  const driver = {
    audit: async () => {
      if (audited) return after;
      audited = true;
      return before;
    },
    deleteJobs: collect(deleted.jobs),
    deleteReleases: collect(deleted.releases),
    deleteObjects: collect(deleted.objects),
  };
  return { driver, deleted };
}

test('managed runtime-library prune revalidates an audited candidate before deletion', async () => {
  const state = pruneState();
  const before = cleanup.buildManagedRuntimeLibrariesAuditSnapshotFromState(state, auditTime);
  assert.deepEqual(before.prunePlan.pruneCandidateReleaseIds, ['release-prune']);
  // The candidate became active, the job disappeared and the orphan was already removed.
  // A different release is now eligible, but was never included in the saved plan.
  const revalidated = cleanup.buildManagedRuntimeLibrariesAuditSnapshotFromState(
    { ...state, activeReleaseId: 'release-prune', jobs: [], objects: state.releases.map(artifact) },
    auditTime,
  );
  assert.deepEqual(revalidated.prunePlan.pruneCandidateReleaseIds, ['release-40d']);
  const { driver, deleted } = pruneDriver(before, revalidated);
  let planned: typeof before | undefined;

  const result = await cleanup.pruneManagedRuntimeLibrariesState({
    apply: true,
    onPlan: async (snapshot) => {
      planned = snapshot;
    },
    driver: {
      ...driver,
      revalidateBeforeApply: async (snapshot) => {
        assert.equal(snapshot, planned, 'the saved plan must be the one revalidated for deletion');
        return revalidated;
      },
    },
  });

  assert.deepEqual(deleted, { jobs: [], releases: [], objects: [] });
  assert.equal(result.deletedJobCount, 0);
  assert.equal(result.deletedReleaseCount, 0);
  assert.equal(result.deletedObjectCount, 0);
});

test('managed runtime-library prune apply deletes only plan candidates', async () => {
  const before = cleanup.buildManagedRuntimeLibrariesAuditSnapshotFromState(pruneState(), auditTime);
  const releases = retainedReleases();
  const after = cleanup.buildManagedRuntimeLibrariesAuditSnapshotFromState(
    { activeReleaseId: 'release-active', releases, jobs: [], objects: releases.map(artifact) },
    auditTime,
  );
  const { driver, deleted } = pruneDriver(before, after);
  const result = await cleanup.pruneManagedRuntimeLibrariesState({ apply: true, driver });

  assert.deepEqual(deleted.jobs, ['job-prune']);
  assert.deepEqual(deleted.releases, ['release-prune']);
  assert.deepEqual(deleted.objects.sort(), ['orphaned/old.tar', 'releases/release-prune/release.tar']);
  assert.equal(result.deletedJobCount, 1);
  assert.equal(result.deletedReleaseCount, 1);
  assert.equal(result.deletedObjectCount, 2);
  assert.equal(result.after.totalReleaseCount, 6);
});

test('managed runtime-library prune fails if retained releases still miss artifacts after apply', async () => {
  const before = cleanup.buildManagedRuntimeLibrariesAuditSnapshotFromState(
    { activeReleaseId: 'release-active', releases: [release('release-active', 1)], jobs: [], objects: [] },
    auditTime,
  );

  await assert.rejects(
    cleanup.pruneManagedRuntimeLibrariesState({
      apply: true,
      driver: {
        audit: async () => before,
        deleteJobs: async () => 0,
        deleteReleases: async () => 0,
        deleteObjects: async () => 0,
      },
    }),
    /Retained release rows still reference missing artifacts/,
  );
});

function replica(
  id: string,
  tier: RuntimeLibraryReplicaStatusRow['tier'],
  heartbeatAgeSeconds: number,
  overrides: Partial<RuntimeLibraryReplicaStatusRow> = {},
): RuntimeLibraryReplicaStatusRow {
  const heartbeat = new Date(auditTime.getTime() - heartbeatAgeSeconds * 1_000).toISOString();
  return {
    replica_id: id,
    tier,
    process_role: tier === 'editor' ? 'executor' : 'api',
    display_name: id,
    hostname: id,
    pod_name: id,
    target_release_id: 'release-1',
    synced_release_id: 'release-1',
    sync_state: 'ready',
    last_error: null,
    last_sync_started_at: heartbeat,
    last_sync_completed_at: heartbeat,
    last_heartbeat_at: heartbeat,
    created_at: heartbeat,
    updated_at: heartbeat,
    ...overrides,
  };
}

test('managed runtime-library replica readiness excludes stale rows from the live denominator', () => {
  const readiness = managedState.buildManagedRuntimeLibraryReplicaReadinessState(
    [
      replica('api-ready', 'endpoint', 2),
      replica('api-stale', 'endpoint', 110),
      replica('executor-syncing', 'editor', 1, {
        synced_release_id: 'release-0',
        sync_state: 'syncing',
        last_sync_completed_at: null,
      }),
      replica('executor-error', 'editor', 3, {
        synced_release_id: 'release-0',
        sync_state: 'error',
        last_error: 'checksum mismatch',
        last_sync_completed_at: null,
      }),
    ],
    'release-1',
    30_000,
    auditTime,
  );

  assert.equal(readiness.endpoint.liveReplicaCount, 1);
  assert.equal(readiness.endpoint.readyReplicaCount, 1);
  assert.equal(readiness.endpoint.staleReplicaCount, 1);
  assert.equal(readiness.editor.liveReplicaCount, 2);
  assert.equal(readiness.editor.readyReplicaCount, 0);
  assert.equal(readiness.editor.staleReplicaCount, 0);
  assert.deepEqual(
    readiness.editor.replicas.map((replica) => replica.replicaId),
    ['executor-error', 'executor-syncing'],
  );
});

test('managed runtime-library replica readiness collapses duplicate rows for the same logical replica identity', () => {
  const sameContainer = {
    display_name: 'api-dev-container',
    hostname: 'api-dev-container',
    pod_name: 'api-dev-container',
  };
  const readiness = managedState.buildManagedRuntimeLibraryReplicaReadinessState(
    [
      replica('api-older-live', 'endpoint', 3, {
        ...sameContainer,
        synced_release_id: 'release-0',
        sync_state: 'syncing',
        last_sync_completed_at: null,
      }),
      replica('api-newest', 'endpoint', 1, sameContainer),
      replica('api-older-stale', 'endpoint', 110, {
        ...sameContainer,
        target_release_id: 'release-0',
        synced_release_id: 'release-0',
      }),
      replica('executor-1', 'editor', 1),
    ],
    'release-1',
    30_000,
    auditTime,
  );

  assert.equal(readiness.endpoint.liveReplicaCount, 1);
  assert.equal(readiness.endpoint.readyReplicaCount, 1);
  assert.equal(readiness.endpoint.staleReplicaCount, 0);
  assert.deepEqual(
    readiness.endpoint.replicas.map((replica) => replica.replicaId),
    ['api-newest'],
  );
  assert.equal(readiness.editor.liveReplicaCount, 1);
});

test('managed runtime-library replica readiness treats null active release as converged empty state', () => {
  const readiness = managedState.buildManagedRuntimeLibraryReplicaReadinessState(
    [replica('api-empty', 'endpoint', 1, { pod_name: null, target_release_id: null, synced_release_id: null })],
    null,
    30_000,
    auditTime,
  );

  assert.equal(readiness.endpoint.readyReplicaCount, 1);
  assert.equal(readiness.endpoint.replicas[0]?.isReadyForActiveRelease, true);
});
