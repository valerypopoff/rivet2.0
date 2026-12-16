import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import { promisify } from 'node:util';
import { Pool } from 'pg';
import { ensureManagedRuntimeLibrariesSchema } from '../runtime-libraries/managed/schema.js';
import { runtimeTestEntry } from './helpers/runtime-test-entry.js';
import { readInstalledWorkflowStorageConfig } from '../operator-storage.js';
import { readDeploymentStorageRuntimeSettingsSync } from '../deployment-storage-settings.js';
import { isolationFixture } from '../scripts/hosted-isolation/fixtures.js';
import { createManagedWorkflowSuiteHarness } from './helpers/managed-workflow-suite-harness.js';
import { createWorkflowExecutionServerHarness } from './helpers/workflow-api-harness.js';

process.env.RIVET_KEY = 'storage-retirement-fixture';
process.env.RIVET_RECORDINGS_ENABLED = 'true';
const suite = await createManagedWorkflowSuiteHarness();
try {
  await suite.initialize();
  const created = await suite.storage.createWorkflowProjectItem('', 'Managed storage smoke');
  const loaded = await suite.storage.loadHostedProject(created.absolutePath);
  const original = suite.rivetNode.loadProjectFromString(loaded.contents);
  const project = isolationFixture('return { result: { type: "string", value: "managed-ok" } };');
  project.metadata.id = original.metadata.id;
  project.metadata.title = 'Managed storage smoke';
  await suite.storage.saveHostedProject({
    projectPath: created.absolutePath,
    contents: suite.rivetNode.serializeProject(project) as string,
    datasetsContents: loaded.datasetsContents,
    expectedRevisionId: loaded.revisionId,
  });
  await suite.storage.publishWorkflowProjectItem(created.relativePath, {
    endpointName: 'storage-retirement',
  });
  const routes = await import('../routes/workflows/index.js');
  const serve = createWorkflowExecutionServerHarness({
    initializeWorkflowStorage: suite.storage.initializeWorkflowStorage,
    workflowsRouter: routes.workflowsRouter,
    ...suite.workflowExecution.createWorkflowExecutionRouters(),
  });
  await serve(async ({ publishedBaseUrl }) => {
    const response = await fetch(publishedBaseUrl + '/storage-retirement', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer storage-retirement-fixture' },
      body: '{}',
    });
    const body = await response.text();
    assert.equal(response.status, 200, body);
    assert.deepEqual(JSON.parse(body).output, { type: 'string', value: 'managed-ok' });
  });
  await suite.storage.flushWorkflowExecutionRecordingPersistence();
  const catalog = await suite.storage.listWorkflowRecordingWorkflows();
  assert.equal(catalog.workflows.length, 1);
  const runs = await suite.storage.listWorkflowRecordingRunsPage({
    workflowId: catalog.workflows[0]!.workflowId,
    page: 1,
    pageSize: 10,
    statusFilter: 'all',
  });
  assert.equal(runs.totalRuns, 1);
  const recorded = await suite.storage.readWorkflowRecordingArtifact(runs.runs[0]!.id, 'recording');
  assert.ok(suite.rivetNode.ExecutionRecorder.deserializeFromString(recorded).events.length);
  // Standalone jobs cannot rely on settings cached by the API process. They must also
  // read older keys without rewriting the settings row during an audit.
  const installed = readDeploymentStorageRuntimeSettingsSync();
  const databaseUrl = installed.databaseConnectionString;
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('RIVET_'))),
    PGOPTIONS: '-c default_transaction_read_only=on',
    RIVET_APP_SETTINGS_BACKEND: 'postgres',
    RIVET_APP_SETTINGS_DATABASE_URL: databaseUrl,
    RIVET_DEPLOYMENT_DATABASE_SSL_MODE: 'disable',
    RIVET_APP_SETTINGS_ENCRYPTION_KEY: 'next-fixture-key',
    RIVET_APP_SETTINGS_ENCRYPTION_KEY_PREVIOUS: 'isolated-workflow-fixture',
  };
  const execute = promisify(execFile);
  const runJob = async (script: string, args: string[] = [], overrides: NodeJS.ProcessEnv = {}) => {
    const { stdout } = await execute(process.execPath, [...runtimeTestEntry(`scripts/${script}.js`), ...args], {
      cwd: suite.tempRoot,
      env: { ...env, ...overrides },
      timeout: 30_000,
    });
    return stdout;
  };
  const status = JSON.parse(await runJob('managed-reconciliation-status'));
  assert.ok(Array.isArray(status.states));
  const audit = JSON.parse(await runJob('audit-dataset-ownership', ['--read-only']));
  assert.ok(audit.checkedRevisions > 0);
  assert.deepEqual(audit.findings, []);
  // Replicated installations can change storage after seeding. Do not require stale seed credentials.
  const backfill = await runJob('backfill-project-references', ['--max-revisions', '1'], {
    RIVET_DEPLOYMENT_TOPOLOGY: 'replicated',
    PGOPTIONS: undefined,
  });
  const { coverage } = JSON.parse(backfill);
  assert.ok(coverage.total > 0);
  assert.equal(coverage.complete, coverage.total);
  // Only service initialization owns these tables. Status and dry-run tools must work on read-only PostgreSQL.
  const cleanup = 'runtime-library-managed-cleanup';
  const pool = new Pool({ connectionString: databaseUrl });
  try {
    // The running service may already have initialized public. Model a catalog where
    // only the installed settings are visible, without altering the serving tables.
    await pool.query('CREATE SCHEMA settings_only');
    await pool.query('CREATE VIEW settings_only.app_settings AS SELECT * FROM public.app_settings');
    await assert.rejects(
      runJob(cleanup, ['prune'], { PGOPTIONS: '-c search_path=settings_only -c default_transaction_read_only=on' }),
      /runtime-library catalog is not initialized/i,
    );
    const absent = await pool.query("SELECT to_regclass('settings_only.runtime_library_activation') AS table_name");
    assert.equal(absent.rows[0].table_name, null);
    await ensureManagedRuntimeLibrariesSchema(pool);
    await pool.query(`
      INSERT INTO runtime_library_jobs(job_id, type, status, packages_json, created_at, finished_at)
      VALUES ('old-fixture', 'install', 'failed', '{}', now() - interval '60 days', now() - interval '59 days'),
             ('fresh-fixture', 'install', 'failed', '{}', now(), now())
    `);
    const jobs = async () => (await pool.query("SELECT job_id FROM runtime_library_jobs WHERE job_id LIKE '%-fixture' ORDER BY job_id"))
      .rows.map((row) => row.job_id);
    assert.match(await runJob(cleanup, ['audit']), /Wrote audit snapshot/);
    const plan = await runJob(cleanup, ['prune']);
    assert.match(plan, /Dry run only/);
    assert.match(plan, /job old-fixture/);
    assert.doesNotMatch(plan, /job fresh-fixture/);
    assert.deepEqual(await jobs(), ['fresh-fixture', 'old-fixture']);
    const applied = await runJob(cleanup, ['prune', '--apply'], { PGOPTIONS: undefined });
    assert.match(applied, /Wrote post-prune snapshot/);
    assert.deepEqual(await jobs(), ['fresh-fixture']);
  } finally {
    await pool.end();
  }
  const originalKeyOnly = await readInstalledWorkflowStorageConfig({
    ...env,
    RIVET_APP_SETTINGS_ENCRYPTION_KEY: env.RIVET_APP_SETTINGS_ENCRYPTION_KEY_PREVIOUS,
    RIVET_APP_SETTINGS_ENCRYPTION_KEY_PREVIOUS: undefined,
  });
  assert.equal(originalKeyOnly.objectStorageBucket, installed.objectStorageBucket);
  const { getLLMProfileHealthStore } = await import('../routes/workflows/storage-backend.js');
  const health = await getLLMProfileHealthStore();
  const projectId = original.metadata.id!;
  await health.begin({
    identity: {
      projectId,
      key: 'managed-deletion',
      profileName: 'Test',
      provider: 'openai',
      model: 'test',
      configurationFingerprint: 'fixture',
    },
    policy: { failureThreshold: 2, failureWindowMs: 1000, openDurationMs: 1000, halfOpenLeaseMs: 1000 },
  });
  assert.equal((await health.list({ projectId })).length, 1);
  await suite.storage.unpublishWorkflowProjectItem(created.relativePath);
  await suite.storage.deleteWorkflowProjectItem(created.relativePath);
  assert.equal((await health.list({ projectId })).length, 0);
  await assert.rejects(suite.storage.loadHostedProject(created.absolutePath), { status: 404 });
  // Operator reports and unpacked runtime libraries have separate, legitimate output directories.
  for (const root of [suite.workflowsRoot, suite.recordingsRoot, suite.appDataRoot]) {
    const entries = await fs.readdir(root, { recursive: true, withFileTypes: true });
    assert.deepEqual(
      entries.filter((entry) => !entry.isDirectory()).map((entry) => entry.name),
      [],
      `Unexpected local application data under ${root}`,
    );
  }
  console.log('PASS: PostgreSQL/MinIO project, publication, endpoint and recording with no local application data.');
} finally {
  await suite.cleanupWorkflowSuite();
}
