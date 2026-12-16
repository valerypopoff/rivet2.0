import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { containerServerConfig, createManagedCompose } from './lib/container-server-config.mjs';
import { verifyFolderParentMigration } from './lib/verify-folder-parent-migration.mjs';
import { verifyNamespaceMutations } from './lib/verify-namespace-mutations.mjs';
import { probeSchemaLockContention, probeSchemaRepositories, schemaJobDeadline } from './lib/schema-compatibility-probe.mjs';
import { verifySchemaImagePair } from './lib/verify-schema-image-pair.mjs';
import { verifyWorkflowEventMigration } from './lib/verify-workflow-event-migration.mjs';

// Use the API's compiled migration owner and dependency scope, just like the
// migration image. No caller-provided database is accepted by this destructive test.
const require = createRequire(new URL('../../../packages/studio-server-api/package.json', import.meta.url));
const { Pool } = require('pg');
const {
  migrateManagedWorkflowSchema,
  verifyManagedWorkflowSchema,
  getManagedWorkflowSchemaCompatibilityWindow,
  CURRENT_MANAGED_WORKFLOW_SCHEMA_VERSION,
  MANAGED_WORKFLOW_SCHEMA_MIGRATIONS_TABLE,
  MANAGED_WORKFLOW_SCHEMA_MIGRATIONS,
} = await import(
  '../../../packages/studio-server-api/dist/studio-server-api/src/routes/workflows/managed/schema-migrations.js'
);
const { checkDeploymentIdentity } = await import(
  '../../../packages/studio-server-api/dist/studio-server-api/src/deployment-identity.js'
);
// Exercise the deployment's actual environment projection, not an options
// argument the migration writer deliberately does not accept as an override.
// These are fixture values only; never read the operator's .env.
const config = containerServerConfig(
  {
    RIVET_DEV_COMPOSE_PROJECT: 'rivet-schema-fixture',
    RIVET_KEY: 'schema-fixture-key-'.repeat(3),
    RIVET_LOCAL_POSTGRES_PASSWORD: 'schema-fixture-postgres',
    RIVET_LOCAL_S3_SECRET_ACCESS_KEY: 'schema-fixture-minio',
  },
  'dev',
  'local-storage',
);
const model = createManagedCompose(config, { api: 'fixture/api', web: 'fixture/web', proxy: 'fixture/proxy' });
const migrationEnv = model.services.migrate.environment;
const servingEnv = model.services.backend.environment;
assert.deepEqual(
  getManagedWorkflowSchemaCompatibilityWindow(migrationEnv),
  {
    minimumVersion: CURRENT_MANAGED_WORKFLOW_SCHEMA_VERSION,
    maximumVersion: CURRENT_MANAGED_WORKFLOW_SCHEMA_VERSION,
  },
  'The generated migration environment must match the compiled API schema exactly',
);

async function withSchemaEnvironment(env, run) {
  const names = ['RIVET_MANAGED_WORKFLOW_SCHEMA_MIN_VERSION', 'RIVET_MANAGED_WORKFLOW_SCHEMA_MAX_VERSION'];
  const original = names.map((name) => process.env[name]);
  try {
    for (const name of names) process.env[name] = env[name];
    return await run();
  } finally {
    names.forEach((name, index) => {
      if (original[index] === undefined) delete process.env[name];
      else process.env[name] = original[index];
    });
  }
}
const name = `rivet-schema-check-${randomUUID()}`;
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', timeout: 60_000 }).trim();
let containerId;
let pool;
try {
  // Only publish on loopback and let Docker allocate an unused host port.
  containerId = docker(
    'run',
    '-d',
    '--name',
    name,
    '-p',
    '127.0.0.1::5432',
    '-e',
    'POSTGRES_HOST_AUTH_METHOD=trust',
    '-e',
    'POSTGRES_DB=rivet_schema_check',
    'postgres:16.8-alpine',
  );
  const port = Number(
    docker('inspect', '--format', '{{(index (index .NetworkSettings.Ports "5432/tcp") 0).HostPort}}', containerId),
  );
  assert.ok(Number.isInteger(port) && port > 0, 'Docker must publish a PostgreSQL port');
  pool = new Pool({
    host: '127.0.0.1',
    port,
    user: 'postgres',
    database: 'rivet_schema_check',
    connectionTimeoutMillis: 1_000,
    query_timeout: 30_000,
    max: 2,
  });
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      await pool.query('SELECT 1');
      break;
    } catch (error) {
      if (Date.now() >= deadline) throw error;
      await delay(250);
    }
  }
  // A previous release could leave an unverified import behind. Never adopt it as a fresh installation.
  await checkDeploymentIdentity(pool);
  await pool.query('CREATE TABLE public.rivet_vm_migration_gate (singleton boolean PRIMARY KEY, phase text)');
  await assert.rejects(checkDeploymentIdentity(pool), /incomplete legacy import/);
  await pool.query("INSERT INTO public.rivet_vm_migration_gate VALUES (TRUE, 'copying')");
  await assert.rejects(checkDeploymentIdentity(pool), /incomplete legacy import/);
  // Settings projection can run before the API and would otherwise seed an incomplete catalog.
  const jobEnv = {
    ...Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !key.startsWith('RIVET_') && !key.startsWith('KUBERNETES_')),
    ),
    RIVET_APP_DATA_ROOT: join(tmpdir(), name),
    RIVET_KEY: 'schema-fixture-key-'.repeat(3),
    RIVET_APP_SETTINGS_BACKEND: 'postgres',
    RIVET_APP_SETTINGS_ENCRYPTION_KEY: 'schema-check-fixture',
    RIVET_DEPLOYMENT_DATABASE_CONNECTION_STRING: `postgresql://postgres@127.0.0.1:${port}/rivet_schema_check`,
    RIVET_DEPLOYMENT_DATABASE_SSL_MODE: 'disable',
    RIVET_DEPLOYMENT_STORAGE_BUCKET: 'rivet-schema-check',
    RIVET_DEPLOYMENT_STORAGE_REGION: 'us-east-1',
    RIVET_DEPLOYMENT_STORAGE_ACCESS_KEY_ID: 'fixture',
    RIVET_DEPLOYMENT_STORAGE_ACCESS_KEY: 'fixture-key',
  };
  const projectSettings = require.resolve('./dist/studio-server-api/src/scripts/project-managed-app-settings.js');
  const projection = spawnSync(process.execPath, [projectSettings], { encoding: 'utf8', timeout: 30_000, env: jobEnv });
  assert.ifError(projection.error);
  assert.equal(projection.status, 1);
  assert.match(projection.stderr, /incomplete legacy import/);
  await pool.query("UPDATE public.rivet_vm_migration_gate SET phase = 'verified'");
  await checkDeploymentIdentity(pool);
  await pool.query('DROP TABLE public.rivet_vm_migration_gate');

  // Reader compatibility is not permission to mutate application DDL. When
  // this release has a wider reader window, reproduce the startup rejection.
  if (servingEnv.RIVET_MANAGED_WORKFLOW_SCHEMA_MIN_VERSION !== migrationEnv.RIVET_MANAGED_WORKFLOW_SCHEMA_MIN_VERSION) {
    await withSchemaEnvironment(servingEnv, () =>
      assert.rejects(migrateManagedWorkflowSchema(pool), /migrations require the exact schema version/),
    );
    const untouched = await pool.query('SELECT to_regclass($1) AS name', [MANAGED_WORKFLOW_SCHEMA_MIGRATIONS_TABLE]);
    assert.equal(untouched.rows[0].name, null, 'Rejected writer policy must not create even the migration ledger');
  }
  const compatibilityWindow = getManagedWorkflowSchemaCompatibilityWindow(servingEnv);
  const options = { compatibilityWindow };
  const migrated = await withSchemaEnvironment(migrationEnv, () => migrateManagedWorkflowSchema(pool));
  assert.equal(migrated.currentVersion, CURRENT_MANAGED_WORKFLOW_SCHEMA_VERSION);
  assert.equal((await verifyManagedWorkflowSchema(pool, options)).currentVersion, migrated.currentVersion);
  // A standalone schema command must work before the deployment-storage setting is seeded.
  const schemaCli = require.resolve('./dist/studio-server-api/src/scripts/migrate-managed-workflow-schema.js');
  execFileSync(process.execPath, [schemaCli, 'verify'], { timeout: 30_000, env: jobEnv });
  assert.deepEqual(
    (await withSchemaEnvironment(migrationEnv, () => migrateManagedWorkflowSchema(pool))).appliedVersions,
    [],
  );

  // Retain the fresh-install assertion above as well as a real 16 -> 17 upgrade.
  // This second database is inside the same newly owned disposable container.
  await pool.query('CREATE DATABASE rivet_folder_migration_check');
  const repairPool = new Pool({ ...pool.options, database: 'rivet_folder_migration_check' });
  try {
    await withSchemaEnvironment(migrationEnv, () =>
      verifyFolderParentMigration(repairPool, {
        migrations: MANAGED_WORKFLOW_SCHEMA_MIGRATIONS,
        migrate: migrateManagedWorkflowSchema,
        verify: verifyManagedWorkflowSchema,
        options,
      }),
    );
    await verifyNamespaceMutations(repairPool);
  } finally {
    await repairPool.end();
  }

  await pool.query('CREATE DATABASE rivet_rolling_schema_check');
  const rollingPool = new Pool({ ...pool.options, database: 'rivet_rolling_schema_check', max: 5 });
  try {
    await rollingPool.query(`CREATE TABLE managed_workflow_schema_migrations (
      version INTEGER PRIMARY KEY CHECK(version>0), name TEXT NOT NULL,
      checksum TEXT NOT NULL CHECK(char_length(checksum)=64), application_version TEXT,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
    for (const migration of MANAGED_WORKFLOW_SCHEMA_MIGRATIONS.filter((m) => m.version <= 22)) {
      await rollingPool.query(migration.sql);
      await rollingPool.query(
        'INSERT INTO managed_workflow_schema_migrations(version,name,checksum) VALUES($1,$2,$3)',
        [migration.version, migration.name, migration.checksum],
      );
    }
    await rollingPool.query(`INSERT INTO workflow_recordings(recording_id,workflow_id,source_project_name,source_project_relative_path,
      run_kind,status,duration_ms,endpoint_name_at_execution,recording_blob_key,replay_project_blob_key)
      VALUES('before-expand','historical','Keep','Keep.rivet-project','published','failed',123,'keep','preserved/recording','preserved/project')`);
    await rollingPool.query(`INSERT INTO workflows(workflow_id,name,file_name,relative_path,folder_relative_path,current_draft_revision_id)
      VALUES('before-expand','Keep','Keep.rivet-project','Keep.rivet-project','','before-expand')`);
    await rollingPool.query(`INSERT INTO workflow_revisions(revision_id,workflow_id,project_blob_key)
      VALUES('before-expand','before-expand','preserved/project')`);
    const beforeExpand = (
      await rollingPool.query(
        "SELECT to_jsonb(r) AS value FROM workflow_recordings r WHERE recording_id='before-expand'",
      )
    ).rows[0].value;
    await assert.rejects(
      migrateManagedWorkflowSchema(rollingPool, { migrationPolicy: 'rolling', logger: { log() {}, warn() {} } }),
      /requires maintenance/,
    );
    assert.equal(
      (await rollingPool.query('SELECT max(version) AS version FROM managed_workflow_schema_migrations')).rows[0]
        .version,
      22,
    );
    assert.equal(
      (await rollingPool.query("SELECT to_regclass('workflow_recording_project_snapshots') AS name")).rows[0].name,
      null,
    );
    const forward = await migrateManagedWorkflowSchema(rollingPool, { migrationPolicy: 'maintenance' });
    assert.deepEqual(
      forward.appliedVersions,
      MANAGED_WORKFLOW_SCHEMA_MIGRATIONS.filter((migration) => migration.version > 22).map(
        (migration) => migration.version,
      ),
    );
    await verifyManagedWorkflowSchema(rollingPool);
    assert.deepEqual(
      (
        await rollingPool.query(
          "SELECT to_jsonb(r) AS value FROM workflow_recordings r WHERE recording_id='before-expand'",
        )
      ).rows[0].value,
      beforeExpand,
      'The cutover must preserve historical failed recordings and artifact pointers',
    );
    assert.deepEqual(
      (
        await rollingPool.query(
          "SELECT project_blob_key,reference_summary FROM workflow_revisions WHERE revision_id='before-expand'",
        )
      ).rows,
      [{ project_blob_key: 'preserved/project', reference_summary: null }],
    );
    const repositoryModules = Object.fromEntries(
      await Promise.all(
        ['revision-factory', 'recordings', 'db', 'mappers'].map(async (name) => [
          name === 'revision-factory' ? 'factory' : name,
          await import(
            `../../../packages/studio-server-api/dist/studio-server-api/src/routes/workflows/managed/${name}.js`
          ),
        ]),
      ),
    );
    repositoryModules.migrations = { MANAGED_WORKFLOW_SCHEMA_MIGRATIONS };
    // Keep the prior reviewed rolling transition's peer timing coverage.
    // Schema 23 uses a maintenance cutover and has no mixed-writer probe.
    const rollingProbeVersion = 22;
    for (const lateRole of ['previous', 'candidate']) {
      const jobDeadline = schemaJobDeadline();
      const joinDeadline = Date.now() + 5000;
      const runId = randomUUID().replaceAll('-', '');
      const results = await Promise.allSettled(
        ['previous', 'candidate'].map(async (role) => {
          if (role === lateRole) await delay(2500);
          const peerPool = new Pool({ ...rollingPool.options, max: 5 });
          try {
            return await probeSchemaRepositories({
              pool: peerPool,
              modules: repositoryModules,
              role,
              runId,
              version: rollingProbeVersion,
              targetVersion: rollingProbeVersion,
              timeoutMs: 1000,
              jobDeadline,
              joinDeadline,
            });
          } finally {
            await peerPool.end();
          }
        }),
      );
      const failures = results.flatMap((result, index) =>
        result.status === 'rejected'
          ? [new Error(`Schema peer ${index === 0 ? 'previous' : 'candidate'} failed`, { cause: result.reason })]
          : [],
      );
      if (failures.length) throw new AggregateError(failures, `Late ${lateRole} schema peer probe failed`);
      for (const result of results) {
        if (result.status !== 'fulfilled') continue;
        assert.equal(result.value.rounds, 2);
        assert.equal(result.value.peerRowsRead, 2);
      }
    }
    console.log('Schema peer startup: both late-worker orders passed with unchanged round bounds.');
    await assert.rejects(
      probeSchemaRepositories({
        pool: rollingPool,
        modules: repositoryModules,
        role: 'previous',
        runId: randomUUID().replaceAll('-', ''),
        version: rollingProbeVersion,
        targetVersion: rollingProbeVersion,
        timeoutMs: 1000,
        jobDeadline: schemaJobDeadline(),
        joinDeadline: Date.now() + 100,
      }),
      /bounded startup barrier/,
    );
    const schema = `rivet_schema_probe_${randomUUID().replaceAll('-', '')}`;
    await rollingPool.query(`CREATE SCHEMA ${schema}`);
    try {
      await probeSchemaLockContention(
        rollingPool,
        schema,
        MANAGED_WORKFLOW_SCHEMA_MIGRATIONS.find((m) => m.version === 20),
      );
      await probeSchemaLockContention(
        rollingPool,
        schema,
        MANAGED_WORKFLOW_SCHEMA_MIGRATIONS.find((m) => m.version === 21),
      );
    } finally {
      await rollingPool.query(`DROP SCHEMA ${schema} CASCADE`);
    }
    console.log(
      `Schema 22 -> ${CURRENT_MANAGED_WORKFLOW_SCHEMA_VERSION} refused rolling mode and preserved existing records in maintenance mode.`,
    );
  } finally {
    await rollingPool.end();
  }

  await pool.query('CREATE ROLE rivet_event_schema_owner LOGIN');
  await pool.query('CREATE DATABASE rivet_event_upgrade_check OWNER rivet_event_schema_owner');
  const eventPool = new Pool({
    ...pool.options,
    database: 'rivet_event_upgrade_check',
    user: 'rivet_event_schema_owner',
    max: 5,
  });
  try {
    const modules = Object.fromEntries(
      await Promise.all(
        ['revision-factory', 'recordings', 'db', 'mappers'].map(async (name) => [
          name === 'revision-factory' ? 'factory' : name,
          await import(
            `../../../packages/studio-server-api/dist/studio-server-api/src/routes/workflows/managed/${name}.js`
          ),
        ]),
      ),
    );
    modules.migrations = { MANAGED_WORKFLOW_SCHEMA_MIGRATIONS };
    modules.events = await import(
      '../../../packages/studio-server-api/dist/studio-server-api/src/workflow-events/store.js'
    );
    await withSchemaEnvironment(migrationEnv, () =>
      verifyWorkflowEventMigration(eventPool, {
        migrations: MANAGED_WORKFLOW_SCHEMA_MIGRATIONS,
        migrate: migrateManagedWorkflowSchema,
        verify: verifyManagedWorkflowSchema,
        modules,
      }),
    );
    await verifySchemaImagePair(docker, containerId, process.env, {
      to: CURRENT_MANAGED_WORKFLOW_SCHEMA_VERSION,
      database: 'rivet_event_upgrade_check',
      user: 'rivet_event_schema_owner',
    });
  } finally {
    await eventPool.end();
  }

  // Exercise the launcher's three separate processes on a bound installation.
  const bound = {
    ...jobEnv,
    RIVET_API_PROFILE: 'control',
    RIVET_DEPLOYMENT_TOPOLOGY: 'replicated',
    RIVET_INSTALLATION_ID: 'docker/rivet-schema-fixture',
    RIVET_MANAGED_WORKFLOW_SCHEMA_MODE: 'verify',
    RIVET_MANAGED_WORKFLOW_SCHEMA_MIN_VERSION: String(CURRENT_MANAGED_WORKFLOW_SCHEMA_VERSION),
    RIVET_MANAGED_WORKFLOW_SCHEMA_MAX_VERSION: String(CURRENT_MANAGED_WORKFLOW_SCHEMA_VERSION),
  };
  const seedSettings = require.resolve('./dist/studio-server-api/src/scripts/import-managed-app-settings.js');
  execFileSync(process.execPath, [schemaCli, 'migrate'], { timeout: 30_000, env: bound });
  execFileSync(process.execPath, [seedSettings], {
    timeout: 30_000,
    env: { ...bound, RIVET_DEPLOYMENT_STORAGE_SEED_MISSING: '1' },
  });
  execFileSync(process.execPath, [projectSettings], { timeout: 30_000, env: bound });
  assert.equal((await checkDeploymentIdentity(pool))?.deployment, bound.RIVET_INSTALLATION_ID);

  // A separate settings catalog can be healthy while the selected workflow catalog is fenced.
  await pool.query('CREATE DATABASE rivet_settings_check');
  const settingsUrl = new URL('/rivet_settings_check', bound.RIVET_DEPLOYMENT_DATABASE_CONNECTION_STRING).href;
  execFileSync(process.execPath, [schemaCli, 'migrate'], {
    timeout: 30_000,
    env: { ...bound, RIVET_DEPLOYMENT_DATABASE_CONNECTION_STRING: settingsUrl },
  });
  const split = { ...bound, RIVET_APP_SETTINGS_DATABASE_URL: settingsUrl };
  execFileSync(process.execPath, [seedSettings], {
    timeout: 30_000,
    env: { ...split, RIVET_DEPLOYMENT_STORAGE_SEED_MISSING: '1' },
  });
  const status = require.resolve('./dist/studio-server-api/src/scripts/managed-reconciliation-status.js');
  const statusOptions = { timeout: 30_000, env: split, encoding: 'utf8' };
  execFileSync(process.execPath, [status], statusOptions);
  await pool.query('CREATE TABLE public.rivet_vm_migration_gate (singleton boolean PRIMARY KEY, phase text)');
  const fenced = spawnSync(process.execPath, [status], statusOptions);
  assert.ifError(fenced.error);
  assert.equal(fenced.status, 1, 'A healthy settings database must not bypass an incomplete workflow import');
  assert.match(fenced.stderr, /incomplete legacy import/);
  await pool.query('DROP TABLE public.rivet_vm_migration_gate');

  // Preserve strict validation: accepting real catalog formatting must not
  // accept a same-named index that omits suspicious recordings.
  await pool.query('DROP INDEX workflow_recordings_workflow_failed_created_at_recording_id_idx');
  await pool.query(`CREATE INDEX workflow_recordings_workflow_failed_created_at_recording_id_idx
    ON workflow_recordings (workflow_id, created_at DESC, recording_id DESC) WHERE status = 'failed'`);
  await assert.rejects(
    verifyManagedWorkflowSchema(pool, options),
    /workflow_recordings_workflow_failed_created_at_recording_id_idx/,
  );
  console.log(
    'Managed schema: generated launcher policy, fresh migration, serving verification, idempotence and index-drift rejection passed on PostgreSQL 16.8.',
  );
} finally {
  try {
    await pool?.end();
  } finally {
    if (containerId) {
      const cleanup = spawnSync('docker', ['rm', '-f', '-v', containerId], { encoding: 'utf8', timeout: 60_000 });
      if (cleanup.error || cleanup.status !== 0) {
        console.error(
          `Failed to remove owned schema-check container ${name}: ${cleanup.error?.message ?? cleanup.stderr}`,
        );
        process.exitCode = 1;
      }
    }
  }
}
