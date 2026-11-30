import {
  CodeNodeImpl,
  ExecutionRecorder,
  GraphOutputNodeImpl,
  NodeDatasetProvider,
  serializeProject,
} from '@valerypopoff/rivet2-node';
import express, { type ErrorRequestHandler } from 'express';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Pool } from 'pg';
import { ExecutionSession } from '../routes/workflows/execution-session.js';
import { remapBundleProject } from '../routes/workflows/remap-bundle-project.js';
import { getManagedWorkflowStorageConfig } from '../routes/workflows/storage-config.js';
import { getActiveScheduledRunCount } from '../scheduled-runs/activity.js';
import { ScheduledRunStore } from '../scheduled-runs/store.js';
import { createManagedWorkflowSuiteHarness } from './helpers/managed-workflow-suite-harness.js';
import { projectBundleFixture } from './helpers/project-bundle-fixture.js';
import { withAsyncDeadline } from './helpers/workflow-async-process.js';

test('scheduled root uses real cross-project execution and root/child recording wiring', async (t) => {
  const keys = [
    'RIVET_WORKSPACE_ROOT',
    'RIVET_WORKFLOWS_ROOT',
    'RIVET_APP_DATA_ROOT',
    'RIVET_WORKFLOW_RECORDINGS_ROOT',
    'RIVET_RUNTIME_LIBRARIES_ROOT',
    'RIVET_RECORDINGS_ENABLED',
    'RIVET_RECORDINGS_DATASET_MODE',
    'RIVET_STORAGE_MODE',
    'RIVET_LOCAL_METADATA_CONTROL_ROOT',
    'RIVET_KEY',
  ];
  const previous = keys.map((k) => process.env[k]);
  const suite = await createManagedWorkflowSuiteHarness();
  const root = suite.tempRoot;
  delete process.env.RIVET_LOCAL_METADATA_CONTROL_ROOT;
  process.env.RIVET_KEY = 'scheduled-http-fixture-only';
  process.env.RIVET_WORKSPACE_ROOT = root;
  process.env.RIVET_WORKFLOWS_ROOT = path.join(root, 'workflows');
  process.env.RIVET_APP_DATA_ROOT = path.join(root, 'app-data');
  process.env.RIVET_WORKFLOW_RECORDINGS_ROOT = suite.recordingsRoot;
  process.env.RIVET_RUNTIME_LIBRARIES_ROOT = suite.runtimeLibrariesRoot;
  process.env.RIVET_RECORDINGS_ENABLED = 'true';
  process.env.RIVET_RECORDINGS_DATASET_MODE = 'none';
  await suite.initialize();
  const fixture = projectBundleFixture();
  const storage = await import('../routes/workflows/storage-backend.js');
  const recordings = await import('../routes/workflows/recording-persistence.js');
  const parent = await storage.createWorkflowProjectItemWithBackend('', 'root');
  const child = await storage.createWorkflowProjectItemWithBackend('', 'child');
  const ids = new Map([
    [fixture.root.project.metadata.id, parent.projectMetadataId! as typeof fixture.root.project.metadata.id],
    [fixture.child.project.metadata.id, child.projectMetadataId! as typeof fixture.child.project.metadata.id],
  ]);
  for (const [source, target] of [
    [fixture.root, parent],
    [fixture.child, child],
  ] as const) {
    remapBundleProject(source.project, ids);
    source.projectContents = serializeProject(source.project) as string;
    await storage.saveHostedProject({
      projectPath: target.absolutePath,
      contents: source.projectContents,
      datasetsContents: null,
    });
  }
  const { runScheduledGraph } = await import('../scheduled-runs/runner.js');
  const runtime = await import('../scheduled-runs/runtime.js');
  const store = ScheduledRunStore.postgres(
    new Pool({ connectionString: getManagedWorkflowStorageConfig().databaseUrl }),
  );
  try {
    await storage.initializeWorkflowStorage();
    const schedule = await store.save({
      name: 'Root plus child',
      description: '',
      enabled: false,
      projectId: fixture.root.project.metadata.id,
      version: 'latest',
      timeZone: 'UTC',
      schedule: { kind: 'daily', time: '12:00' },
      record: true,
      timeoutMinutes: 1,
      missed: 'skip',
    });
    await store.runNow(schedule.id, schedule.revision);
    const job = (await store.tick('worker'))!;
    const datasetExport = t.mock.method(NodeDatasetProvider.prototype, 'exportDatasetsForProject', async () => {
      throw new Error('Excluded dataset export is unavailable');
    });
    const result = await runScheduledGraph(job, store, 'worker', new AbortController().signal);
    datasetExport.mock.restore();
    assert.equal(datasetExport.mock.callCount(), 0, 'disabled dataset capture must not read the dataset provider');
    assert.equal(result.status, 'succeeded');
    assert.equal(result.recordingStatus, 'saved');
    assert.ok(result.recordingId);
    await store.finish(job.occurrence.id, 'worker', result);
    await recordings.flushWorkflowExecutionRecordingPersistence();
    const page = await storage.listWorkflowRecordingRunsPageWithBackend({ workflowId: '', page: 1, pageSize: 20 });
    assert.equal(page.runs.length, 2);
    const primary = page.runs.find((r) => r.executionIdentity?.surface === 'scheduled')!;
    assert.equal(primary.executionIdentity?.scheduleName, schedule.name);
    assert.equal(primary.executionIdentity?.occurrenceId, job.occurrence.id);
    assert.ok(
      page.runs.some(
        (r) =>
          r.executionIdentity?.surface === 'subgraph_project' &&
          r.executionIdentity.correlationId === job.occurrence.id,
      ),
    );
    const disabled = await store.save({ ...schedule, record: false }, schedule.id, schedule.revision);
    await store.runNow(disabled.id, disabled.revision);
    const second = (await store.tick('worker'))!;
    const outcome = await runScheduledGraph(second, store, 'worker', new AbortController().signal);
    assert.equal(outcome.status, 'succeeded');
    assert.equal(outcome.recordingStatus, 'off');
    await store.finish(second.occurrence.id, 'worker', outcome);
    await recordings.flushWorkflowExecutionRecordingPersistence();
    assert.equal(
      (await storage.listWorkflowRecordingRunsPageWithBackend({ workflowId: '', page: 1, pageSize: 20 })).runs.length,
      2,
    );
    const recordingFailure = await store.save({ ...disabled, record: true }, disabled.id, disabled.revision);
    await store.runNow(recordingFailure.id, recordingFailure.revision);
    const failedSetup = (await store.tick('worker'))!;
    const recorderFailure = t.mock.method(ExecutionRecorder.prototype, 'record', () => {
      throw new Error('Fixture recorder setup failure with sensitive contents');
    });
    try {
      const failure = await runScheduledGraph(failedSetup, store, 'worker', new AbortController().signal);
      assert.equal(failure.status, 'failed');
      assert.equal(failure.recordingStatus, 'unavailable');
      assert.equal(failure.recordingId, undefined);
      assert.ok(!failure.reason?.includes('sensitive'));
      await store.finish(failedSetup.occurrence.id, 'worker', failure);
      const failedRun = (await store.list()).history.find((run) => run.id === failedSetup.occurrence.id)!;
      assert.equal(failedRun.startedAt, undefined); // No processor invocation was accepted.
      assert.equal(failedRun.status, 'failed');
      assert.equal(
        (await storage.listWorkflowRecordingRunsPageWithBackend({ workflowId: '', page: 1, pageSize: 20 })).runs.length,
        2,
      );
    } finally {
      recorderFailure.mock.restore();
    }
    for (const committed of [false, true]) {
      await store.runNow(recordingFailure.id, recordingFailure.revision);
      const failedAcceptance = (await store.tick('worker'))!;
      const accept = store.accept.bind(store);
      const acceptanceFailure = t.mock.method(store, 'accept', async (...args: Parameters<typeof accept>) => {
        if (committed) assert.equal(await accept(...args), true);
        throw new Error('Fixture acceptance storage failure with sensitive contents');
      });
      try {
        const failure = await runScheduledGraph(failedAcceptance, store, 'worker', new AbortController().signal);
        assert.equal(failure.status, 'failed');
        assert.equal(failure.recordingStatus, 'unavailable');
        assert.equal(failure.recordingId, undefined);
        assert.match(failure.reason!, /graph was not invoked/);
        assert.ok(!failure.reason?.includes('sensitive'));
        await store.finish(failedAcceptance.occurrence.id, 'worker', failure);
        const failedRun = (await store.list()).history.find((run) => run.id === failedAcceptance.occurrence.id)!;
        assert.equal(failedRun.startedAt !== undefined, committed);
        await recordings.flushWorkflowExecutionRecordingPersistence();
        assert.equal(
          (await storage.listWorkflowRecordingRunsPageWithBackend({ workflowId: '', page: 1, pageSize: 20 })).runs
            .length,
          2,
        );
      } finally {
        acceptanceFailure.mock.restore();
      }
    }
    await store.runNow(recordingFailure.id, recordingFailure.revision);
    const incompleteJob = (await store.tick('worker'))!;
    const incompleteRun = t.mock.method(ExecutionSession.prototype, 'run', async function (this: ExecutionSession) {
      this.processor.dispose();
      this.recorder?.discard(); // Match the ownership cleanup of a withheld session capture.
      return {
        invoked: true,
        createdAt: new Date().toISOString(),
        recorder: null,
        status: 'failed' as const,
        durationMs: 1,
        failure: { error: new Error('Execution did not settle') },
      };
    });
    const serializeIncomplete = t.mock.method(ExecutionRecorder.prototype, 'serialize', () => {
      throw new Error('An incomplete capture must not be serialized');
    });
    try {
      const incomplete = await runScheduledGraph(incompleteJob, store, 'worker', new AbortController().signal);
      assert.equal(incomplete.recordingStatus, 'unavailable');
      assert.equal(incomplete.recordingId, undefined);
      assert.equal(serializeIncomplete.mock.callCount(), 0);
      await store.finish(incompleteJob.occurrence.id, 'worker', incomplete);
    } finally {
      incompleteRun.mock.restore();
      serializeIncomplete.mock.restore();
    }
    const warningProject = structuredClone(fixture.root.project);
    const warningGraph = warningProject.graphs[warningProject.metadata.mainGraphId!]!;
    const warningCode = CodeNodeImpl.create(),
      warningOutput = GraphOutputNodeImpl.create();
    warningCode.data.code = "return {result:{type:'control-flow-excluded',value:undefined}};";
    warningCode.data.inputNames = [];
    warningCode.data.outputNames = ['result'];
    warningOutput.data.id = 'output';
    warningGraph.nodes = [warningCode, warningOutput];
    warningGraph.connections = [
      {
        outputNodeId: warningCode.id,
        outputId: 'result' as never,
        inputNodeId: warningOutput.id,
        inputId: 'value' as never,
      },
    ];
    const rootPath = parent.absolutePath;
    await storage.saveHostedProject({
      projectPath: rootPath,
      contents: serializeProject(warningProject) as string,
      datasetsContents: null,
    });
    try {
      await store.runNow(recordingFailure.id, recordingFailure.revision);
      const warningJob = (await store.tick('worker'))!;
      const warning = await runScheduledGraph(warningJob, store, 'worker', new AbortController().signal);
      assert.equal(warning.status, 'succeeded');
      assert.equal(warning.recordingStatus, 'saved');
      const warningPage = await storage.listWorkflowRecordingRunsPageWithBackend({
        workflowId: '',
        page: 1,
        pageSize: 20,
      });
      assert.equal(warningPage.runs.find((run) => run.id === warning.recordingId)?.status, 'suspicious');
      await store.finish(warningJob.occurrence.id, 'worker', warning);
    } finally {
      await storage.saveHostedProject({
        projectPath: rootPath,
        contents: fixture.root.projectContents,
        datasetsContents: null,
      });
    }
    const marker = path.join(root, 'app-data', 'vm-migration-maintenance.json');
    await fs.writeFile(marker, JSON.stringify({ version: 1, enteredAt: new Date().toISOString() }));
    await runtime.initializeScheduledRuns();
    assert.throws(() => runtime.getScheduledRunService(), /unavailable/);
    await assert.rejects(() => fs.stat(path.join(root, 'app-data', 'scheduled-runs.sqlite')), { code: 'ENOENT' });
    await fs.unlink(marker);
    const deadline = Date.now() + 5000;
    for (;;) {
      try {
        runtime.getScheduledRunService();
        break;
      } catch (error) {
        if (Date.now() > deadline) throw error;
        await delay(50);
      }
    }
    const { scheduledRunsRouter } = await import('../scheduled-runs/router.js');
    const { getExpectedProxyAuthToken } = await import('../auth.js');
    const app = express();
    app.use('/schedules', scheduledRunsRouter);
    app.use(((error, _req, res, _next) =>
      res.status(error.status ?? 500).json({ error: error.message })) as ErrorRequestHandler);
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/schedules`;
    try {
      assert.equal((await fetch(base)).status, 403);
      assert.equal((await fetch(base + '/summary')).status, 403);
      const headers = { 'X-Rivet-Proxy-Auth': getExpectedProxyAuthToken(), 'Content-Type': 'application/json' };
      assert.equal((await fetch(base, { headers })).status, 200);
      const createBody = { requestId: randomUUID(), draft: { ...disabled, name: 'API schedule', enabled: true } };
      const response = await fetch(base, {
        method: 'POST',
        headers,
        body: JSON.stringify(createBody),
      });
      assert.equal(response.status, 201);
      const saved = await response.json();
      const summary = await fetch(base + '/summary', { headers });
      assert.equal(summary.headers.get('cache-control'), 'no-store');
      assert.deepEqual(await summary.json(), { enabledCount: 1 });
      const repeated = await fetch(base, { method: 'POST', headers, body: JSON.stringify(createBody) });
      assert.equal(repeated.status, 201);
      assert.equal((await repeated.json()).id, saved.id);
      assert.equal(
        (
          await fetch(base, {
            method: 'POST',
            headers,
            body: JSON.stringify({ ...createBody, draft: { ...createBody.draft, name: 'Conflict' } }),
          })
        ).status,
        409,
      );
      assert.equal(
        (
          await fetch(`${base}/${saved.id}`, {
            method: 'PUT',
            headers,
            body: JSON.stringify({ draft: disabled, revision: 0 }),
          })
        ).status,
        400,
      );
      assert.equal(
        (
          await fetch(`${base}/${saved.id}`, {
            method: 'PUT',
            headers,
            body: JSON.stringify({ draft: disabled, revision: 99 }),
          })
        ).status,
        409,
      );
      assert.equal(
        (await fetch(base + '/preview', { method: 'POST', headers, body: JSON.stringify({ ...disabled, input: [] }) }))
          .status,
        400,
      );
      assert.equal(
        (
          await fetch(base + '/preview', {
            method: 'POST',
            headers,
            body: JSON.stringify({ ...disabled, input: { large: 'x'.repeat(2 * 1024 * 1024) } }),
          })
        ).status,
        413,
      );
      assert.equal(
        (
          await fetch(`${base}/${saved.id}`, {
            method: 'DELETE',
            headers,
            body: JSON.stringify({ revision: saved.revision }),
          })
        ).status,
        204,
      );
      // A disconnected browser must not release the migration drain while its
      // accepted mutation is still committing. No real IO delays are needed.
      const runtimeStore = runtime.getScheduledRunService().store;
      const originalSave = runtimeStore.save.bind(runtimeStore);
      let releaseCommit!: () => void;
      let enteredCommit!: () => void;
      const entered = new Promise<void>((resolve) => (enteredCommit = resolve));
      const held = new Promise<void>((resolve) => (releaseCommit = resolve));
      runtimeStore.save = async (...args) => {
        enteredCommit();
        await held;
        return originalSave(...args);
      };
      const controller = new AbortController();
      const disconnected = fetch(base, {
        method: 'POST',
        headers,
        body: JSON.stringify({ requestId: randomUUID(), draft: { ...disabled, name: 'Disconnected commit' } }),
        signal: controller.signal,
      });
      // Attach rejection handling before aborting, including assertion failures.
      const responseSettled = disconnected.catch(() => undefined);
      try {
        await withAsyncDeadline(entered, 'schedule mutation entering commit');
        controller.abort();
        await responseSettled;
        await fs.writeFile(marker, JSON.stringify({ version: 1, enteredAt: new Date().toISOString() }));
        assert.ok(getActiveScheduledRunCount() >= 1);
        assert.equal(
          (
            await fetch(`${base}/${saved.id}/run`, {
              method: 'POST',
              headers,
              body: JSON.stringify({ revision: saved.revision, requestId: randomUUID() }),
            })
          ).status,
          409,
        );
        assert.ok(getActiveScheduledRunCount() >= 1);
        releaseCommit();
        await withAsyncDeadline(
          (async () => {
            while (getActiveScheduledRunCount()) await delay(1);
          })(),
          'disconnected mutation releasing drain',
        );
        assert.ok((await runtimeStore.list()).schedules.some((s) => s.name === 'Disconnected commit'));
      } finally {
        controller.abort();
        releaseCommit();
        runtimeStore.save = originalSave;
        await fs.unlink(marker);
      }
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    }
  } finally {
    await runtime.stopScheduledRuns(0);
    await store.close();
    await suite.cleanupWorkflowSuite();
    for (let i = 0; i < keys.length; i++) {
      if (previous[i] === undefined) delete process.env[keys[i]!];
      else process.env[keys[i]!] = previous[i];
    }
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
