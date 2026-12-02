import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PostgresAppSettingsBackend } from '../../../../packages/studio-server-api/dist/studio-server-api/src/app-settings/managed-settings-store.js';
import { probeSchemaLockContention, probeSchemaRepositories, schemaJobDeadline } from './schema-compatibility-probe.mjs';

/** The caller owns this empty, non-superuser PostgreSQL database. */
export async function verifyWorkflowEventMigration(pool, { migrations, migrate, verify, modules }) {
  const targetVersion = migrations.at(-1).version;
  assert.equal((await pool.query('SELECT rolsuper FROM pg_roles WHERE rolname=current_user')).rows[0].rolsuper, false);
  await pool.query(`CREATE TABLE managed_workflow_schema_migrations (
    version INTEGER PRIMARY KEY CHECK(version>0), name TEXT NOT NULL,
    checksum TEXT NOT NULL CHECK(char_length(checksum)=64), application_version TEXT,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  for (const migration of migrations.filter((entry) => entry.version <= 23)) {
    await pool.query(migration.sql);
    await pool.query('INSERT INTO managed_workflow_schema_migrations(version,name,checksum) VALUES($1,$2,$3)', [
      migration.version,
      migration.name,
      migration.checksum,
    ]);
  }
  await pool.query(`
    INSERT INTO workflows(workflow_id,name,file_name,relative_path,folder_relative_path,current_draft_revision_id)
      VALUES('event-upgrade','Preserved','Preserved.rivet-project','Preserved.rivet-project','','event-upgrade-r1');
    INSERT INTO workflow_revisions(revision_id,workflow_id,project_blob_key)
      VALUES('event-upgrade-r1','event-upgrade','preserved/project');
    INSERT INTO workflow_published_versions(version_id,workflow_id,revision_id,endpoint_name)
      VALUES('event-upgrade-v1','event-upgrade','event-upgrade-r1','preserved');
    INSERT INTO workflow_endpoints(lookup_name,workflow_id,endpoint_name,is_draft,is_published)
      VALUES('preserved','event-upgrade','preserved',TRUE,TRUE);
    INSERT INTO workflow_recordings(recording_id,workflow_id,source_project_name,source_project_relative_path,
      run_kind,status,duration_ms,endpoint_name_at_execution,recording_blob_key,replay_project_blob_key)
      VALUES('event-upgrade-run','event-upgrade','Preserved','Preserved.rivet-project','published','succeeded',1,
        'preserved','preserved/recording','preserved/project');`);
  const settings = new PostgresAppSettingsBackend({
    poolConfig: pool.options,
    encryptionSecret: 'schema-upgrade-fixture',
  });
  try {
    const setting = await settings.write({
      key: 'schema-upgrade-fixture',
      schemaVersion: 1,
      expectedRevision: null,
      value: { version: 1, preserved: true },
    });
    const snapshot = async () => {
      const data = {};
      for (const table of [
        'workflows',
        'workflow_revisions',
        'workflow_published_versions',
        'workflow_endpoints',
        'workflow_recordings',
        'app_settings',
      ])
        data[table] = (await pool.query(`SELECT to_jsonb(t) AS value FROM ${table} t ORDER BY to_jsonb(t)::text`)).rows;
      return data;
    };
    const before = await snapshot();
    await assert.rejects(verify(pool), /version 23/);
    // A failure after CREATE TABLE must roll back the whole migration and its ledger.
    await pool.query('CREATE INDEX workflow_events_name_time_idx ON workflows(workflow_id)');
    await assert.rejects(migrate(pool, { migrationPolicy: 'rolling' }), /already exists/);
    assert.equal((await pool.query("SELECT to_regclass('workflow_events') AS name")).rows[0].name, null);
    assert.equal(
      (await pool.query('SELECT max(version) AS version FROM managed_workflow_schema_migrations')).rows[0].version,
      23,
    );
    assert.deepEqual(await snapshot(), before);
    await pool.query('DROP INDEX workflow_events_name_time_idx');
    const upgraded = await Promise.all([
      migrate(pool, { migrationPolicy: 'rolling' }),
      migrate(pool, { migrationPolicy: 'rolling' }),
    ]);
    assert.deepEqual(
      upgraded.flatMap((result) => result.appliedVersions),
      migrations.filter((entry) => entry.version > 23).map((entry) => entry.version),
    );
    await verify(pool);
    assert.deepEqual((await migrate(pool, { migrationPolicy: 'rolling' })).appliedVersions, []);
    assert.deepEqual(await snapshot(), before);
    assert.deepEqual(await settings.read('schema-upgrade-fixture'), setting);
    if (targetVersion === 25) {
      const schema = `rivet_schema_probe_${randomUUID().replaceAll('-', '')}`;
      await pool.query(`CREATE SCHEMA ${schema}`);
      try {
        await probeSchemaLockContention(pool, schema, migrations.find((entry) => entry.version === 24));
      } finally {
        await pool.query(`DROP SCHEMA ${schema} CASCADE`);
      }
    }
    const runId = randomUUID().replaceAll('-', '');
    const jobDeadline = schemaJobDeadline();
    const results = await Promise.allSettled(
      ['previous', 'candidate'].map((role) =>
        probeSchemaRepositories({
          pool,
          modules,
          role,
          runId,
          jobDeadline,
          version: role === 'previous' ? 23 : targetVersion,
          targetVersion,
        }),
      ),
    );
    const errors = results.filter((result) => result.status === 'rejected').map((result) => result.reason);
    if (errors.length) throw new AggregateError(errors, `Schema 23/${targetVersion} repository probe failed`);
    for (const result of results) {
      assert.equal(result.value.rounds, 2);
      assert.equal(result.value.peerRowsRead, 2);
    }
    assert.deepEqual(await snapshot(), before);
    console.log(
      `Schema 23 -> ${targetVersion}: non-superuser rolling upgrade, rollback/retry, preserved data/settings, mixed recordings/events and bounded DDL passed.`,
    );
  } finally {
    await settings.dispose();
  }
}
