import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { isolationFixture } from '../scripts/hosted-isolation/fixtures.js';
import { createManagedWorkflowSuiteHarness } from './helpers/managed-workflow-suite-harness.js';
import { createWorkflowExecutionServerHarness } from './helpers/workflow-api-harness.js';

process.env.RIVET_KEY = 'storage-retirement-fixture';
process.env.RIVET_RECORDINGS_ENABLED = 'true';
const suite = await createManagedWorkflowSuiteHarness();
try {
  await suite.initialize();
  const created = await suite.workflowMutations.createWorkflowProjectItem('', 'Managed storage smoke');
  const loaded = await suite.workflowStorageBackend.loadHostedProject(created.absolutePath);
  const original = suite.rivetNode.loadProjectFromString(loaded.contents);
  const project = isolationFixture('return { result: { type: "string", value: "managed-ok" } };');
  project.metadata.id = original.metadata.id;
  project.metadata.title = 'Managed storage smoke';
  await suite.workflowStorageBackend.saveHostedProject({
    projectPath: created.absolutePath,
    contents: suite.rivetNode.serializeProject(project) as string,
    datasetsContents: loaded.datasetsContents,
    expectedRevisionId: loaded.revisionId,
  });
  await suite.workflowMutations.publishWorkflowProjectItem(created.relativePath, {
    endpointName: 'storage-retirement',
  });
  const routes = await import('../routes/workflows/index.js');
  const serve = createWorkflowExecutionServerHarness({
    initializeWorkflowStorage: suite.workflowStorageBackend.initializeWorkflowStorage,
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
  await suite.workflowRecordings.flushWorkflowExecutionRecordingPersistence();
  const catalog = await suite.workflowStorageBackend.listWorkflowRecordingWorkflowsWithBackend();
  assert.equal(catalog.workflows.length, 1);
  const runs = await suite.workflowStorageBackend.listWorkflowRecordingRunsPageWithBackend({
    workflowId: catalog.workflows[0]!.workflowId,
    page: 1,
    pageSize: 10,
    statusFilter: 'all',
  });
  assert.equal(runs.totalRuns, 1);
  const recorded = await suite.workflowStorageBackend.readWorkflowRecordingArtifactWithBackend(
    runs.runs[0]!.id,
    'recording',
  );
  assert.ok(suite.rivetNode.ExecutionRecorder.deserializeFromString(recorded).events.length);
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
  await suite.workflowStorageBackend.unpublishWorkflowProjectItemWithBackend(created.relativePath);
  await suite.workflowStorageBackend.deleteWorkflowProjectItemWithBackend(created.relativePath);
  assert.equal((await health.list({ projectId })).length, 0);
  await assert.rejects(suite.workflowStorageBackend.loadHostedProject(created.absolutePath), { status: 404 });
  async function assertNoSqlite(directory: string): Promise<void> {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      assert.ok(!/\.sqlite(?:-|$)/.test(entry.name), 'Serving must not create a local SQLite database.');
      if (entry.isDirectory()) await assertNoSqlite(directory + '/' + entry.name);
    }
  }
  await assertNoSqlite(suite.tempRoot);
  assert.deepEqual(await fs.readdir(suite.workflowsRoot), [], 'Projects must not be persisted to local files.');
  assert.deepEqual(await fs.readdir(suite.recordingsRoot), [], 'Recordings must not be persisted to local files.');
  const settingsFiles = await fs.readdir(suite.appDataRoot + '/settings').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  assert.deepEqual(settingsFiles, [], 'Settings must not be persisted to local JSON files.');
  console.log('PASS: PostgreSQL/MinIO project, publication, endpoint and recording; no SQLite files.');
} finally {
  await suite.cleanupWorkflowSuite();
}
