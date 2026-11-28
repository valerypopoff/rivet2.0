import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { serializeProject } from '@valerypopoff/rivet2-node';
import { createFilesystemWorkflowSuiteHarness } from '../../tests/helpers/workflow-filesystem-suite-harness.js';
import { createWorkflowExecutionServerHarness } from '../../tests/helpers/workflow-api-harness.js';
import { connectWebSocket, closeWebSocket, waitForWebSocketMessages } from '../../tests/helpers/websocket-harness.js';
import { extractWebAppRevisionKey } from '../../tests/helpers/workflow-web-app-fixtures.js';
import { HostedExecutionRuntime } from '../../hosted-execution/runtime.js';
import { createWebAppRouters } from '../../routes/workflows/web-app-http.js';
import { initializeWebAppActionWebSockets } from '../../web-app-action-websocket.js';
import { getActiveHttpExecutionCount } from '../../active-http-executions.js';
import { recordingMemory } from '../../routes/workflows/recording-memory.js';
import { isolationFixture, IDENTITY_CODE, addIsolationStoredValue } from './fixtures.js';

process.env.RIVET_PUBLISHED_EXECUTION_ADMISSION_MODE = 'enforce';
process.env.RIVET_PUBLISHED_EXECUTION_MAX_ACTIVE_RUNS = '1';
process.env.RIVET_RECORDINGS_ENABLED = 'true';
process.env.RIVET_KEY = 'local-owned-web-app-contract';
const suite = await createFilesystemWorkflowSuiteHarness();
process.env.RIVET_RUNTIME_LIBRARIES_ROOT = suite.runtimeLibrariesRoot;
const runtime = new HostedExecutionRuntime('combined', 1);
const responses: unknown[] = [];
const completions: unknown[] = [];
try {
  await suite.resetAndEnsureWorkflowsRoot();
  const created = await suite.workflowMutations.createWorkflowProjectItem('', 'isolated-web-app');
  const loaded = await suite.workflowStorageBackend.loadHostedProject(created.absolutePath);
  const project = isolationFixture(IDENTITY_CODE);
  project.metadata.id = suite.rivetNode.loadProjectFromString(loaded.contents).metadata.id;
  addIsolationStoredValue(project, project.metadata.mainGraphId!);
  await suite.workflowStorageBackend.saveHostedProject({
    projectPath: created.absolutePath,
    contents: serializeProject(project) as string,
    datasetsContents: loaded.datasetsContents,
  });
  const uiGraphId = Object.values(project.uiGraphs!)[0]!.id;
  await suite.workflowStorageBackend.publishWorkflowProjectWebAppsWithBackend(created.relativePath, [
    { uiGraphId, slug: 'isolated-web-app' },
  ]);
  await runtime.prepare();
  const { workflowsRouter, publishedWebAppsRouter, latestWebAppsRouter } = await import(
    '../../routes/workflows/index.js'
  );
  for (const isolated of [false, true]) {
    console.log(JSON.stringify({ phase: 'web-app-parity', isolated }));
    const server = createWorkflowExecutionServerHarness({
      initializeWorkflowStorage: suite.workflowStorageBackend.initializeWorkflowStorage,
      initializeWebAppActionWebSockets: (server) =>
        initializeWebAppActionWebSockets(server, isolated ? runtime : undefined),
      workflowsRouter,
      ...(isolated ? createWebAppRouters(runtime) : { publishedWebAppsRouter, latestWebAppsRouter }),
      ...suite.workflowExecution.createWorkflowExecutionRouters(isolated ? runtime.sessionFactory : undefined),
    });
    await server(async ({ webAppsBaseUrl }) => {
      const html = await (await fetch(`${webAppsBaseUrl}/isolated-web-app`)).text();
      const revisionKey = extractWebAppRevisionKey(html);
      const body = { componentId: 'run', revisionKey, state: { input: { value: 'from-http' } }, storage: {} };
      const response = await fetch(`${webAppsBaseUrl}/isolated-web-app/actions/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10000),
      });
      const value = (await response.json()) as { durationMs?: number; storagePatch?: unknown };
      assert.equal(response.status, 200, JSON.stringify(value));
      assert.deepEqual(value.storagePatch, { fixture: { value: 'from-http' } });
      delete value.durationMs;
      responses.push(value);
      const socket = await connectWebSocket(`${webAppsBaseUrl.replace(/^http/, 'ws')}/isolated-web-app/actions/ws`, {
        headers: { origin: webAppsBaseUrl },
      });
      const parser = (raw: import('ws').RawData) => {
        const data = JSON.parse(raw.toString()) as Record<string, unknown>;
        if (data.type === 'action.failed' || data.type === 'action.interrupted') throw new Error(JSON.stringify(data));
        return { message: String(data.type), data };
      };
      try {
        const ready = waitForWebSocketMessages(socket, ['server.ready'], { parser });
        socket.send(JSON.stringify({ type: 'client.hello', protocolVersion: 1 }));
        await ready;
        const terminal = waitForWebSocketMessages(socket, ['action.accepted', 'action.completed'], {
          parser,
          timeoutMs: 10000,
        });
        socket.send(JSON.stringify({ type: 'action.start', requestId: isolated ? 'isolated' : 'direct', ...body }));
        const events = await terminal;
        const completed = events.find((event) => event.message === 'action.completed')!.data as Record<string, unknown>;
        completions.push({ statePatch: completed.statePatch, storagePatch: completed.storagePatch });
      } finally {
        closeWebSocket(socket);
      }
    });
  }
  assert.deepEqual(responses[1], responses[0]);
  assert.deepEqual(completions[1], completions[0]);
  const deadline = performance.now() + 10000;
  while (getActiveHttpExecutionCount()) {
    assert.ok(performance.now() < deadline);
    await delay(5);
  }
  await suite.workflowRecordings.flushWorkflowExecutionRecordingPersistence();
  const catalog = await suite.workflowRecordings.listWorkflowRecordingWorkflows(suite.workflowsRoot);
  assert.equal(
    catalog.workflows.reduce((count, workflow) => count + workflow.totalRuns, 0),
    4,
  );
  for (const workflow of catalog.workflows) {
    const page = await suite.workflowRecordings.listWorkflowRecordingRunsPage(
      suite.workflowsRoot,
      workflow.workflowId,
      1,
      20,
      'all',
    );
    for (const run of page.runs) {
      const raw = await suite.workflowRecordings.readWorkflowRecordingArtifact(
        suite.workflowsRoot,
        run.id,
        'recording',
      );
      assert.ok(suite.rivetNode.ExecutionRecorder.deserializeFromString(raw).events.length);
    }
  }
  assert.equal(recordingMemory.snapshot().captures, 0);
  console.log(
    JSON.stringify({
      httpParity: true,
      socketParity: true,
      browserStorage: true,
      recordings: 4,
      productionQualified: false,
    }),
  );
} finally {
  await runtime.close();
  await suite.cleanupWorkflowSuite();
}
