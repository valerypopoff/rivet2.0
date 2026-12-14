import { serializeProject } from '@valerypopoff/rivet2-node';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { getActiveHttpExecutionCount } from '../../active-http-executions.js';
import { HostedExecutionRuntime } from '../../hosted-execution/runtime.js';
import { recordingMemory } from '../../routes/workflows/recording-memory.js';
import { createManagedWorkflowSuiteHarness } from '../../tests/helpers/managed-workflow-suite-harness.js';
import { closeWebSocket, connectWebSocket, waitForWebSocketMessages } from '../../tests/helpers/websocket-harness.js';
import { extractWebAppRevisionKey } from '../../tests/helpers/workflow-web-app-fixtures.js';
import { initializeWebAppActionWebSockets, type WebAppActionWebSocketRuntime } from '../../web-app-action-websocket.js';
import { getPublishedWebAppsBasePath } from '../../workflowEndpointPaths.js';
import { IDENTITY_CODE, addIsolationStoredValue, isolationFixture } from './fixtures.js';

process.env.RIVET_API_PROFILE = 'combined';
process.env.RIVET_SERVER_UI_AUTH_MODE = 'key';
process.env.RIVET_PUBLISHED_EXECUTION_ADMISSION_MODE = 'enforce';
process.env.RIVET_PUBLISHED_EXECUTION_MAX_ACTIVE_RUNS = '1';
process.env.RIVET_RECORDINGS_ENABLED = 'true';
process.env.RIVET_KEY = 'local-owned-web-app-contract';
const suite = await createManagedWorkflowSuiteHarness();
const runtime = new HostedExecutionRuntime('combined', 1);
const responses: unknown[] = [];
const completions: unknown[] = [];
try {
  // Load the real API after the fixture owns its roots, before settings are initialized.
  const { operatorSessionHeaders, startServer } = await import('../../tests/helpers/api-routing.js');
  await suite.initialize();
  const created = await suite.storage.createWorkflowProjectItem('', 'isolated-web-app');
  const loaded = await suite.storage.loadHostedProject(created.absolutePath);
  const project = isolationFixture(IDENTITY_CODE);
  project.metadata.id = suite.rivetNode.loadProjectFromString(loaded.contents).metadata.id;
  addIsolationStoredValue(project, project.metadata.mainGraphId!);
  await suite.storage.saveHostedProject({
    projectPath: created.absolutePath,
    contents: serializeProject(project) as string,
    datasetsContents: loaded.datasetsContents,
  });
  const uiGraphId = Object.values(project.uiGraphs!)[0]!.id;
  await suite.storage.publishWorkflowProjectWebApps(created.relativePath, [{ uiGraphId, slug: 'isolated-web-app' }]);
  await runtime.prepare();
  // Both transports see the same browser origin through the trusted proxy.
  const headers = {
    ...operatorSessionHeaders(),
    origin: 'https://rivet.example.test',
    'x-forwarded-host': 'rivet.example.test',
    'x-forwarded-proto': 'https',
  };
  for (const executionRuntime of [undefined, runtime]) {
    const isolated = executionRuntime !== undefined;
    console.log(JSON.stringify({ phase: 'web-app-parity', isolated }));
    const app = await startServer('combined', { executionRuntime });
    let sockets: WebAppActionWebSocketRuntime | undefined;
    try {
      sockets = await initializeWebAppActionWebSockets(app.server, executionRuntime);
      const webAppsBaseUrl = app.baseUrl + getPublishedWebAppsBasePath();
      const html = await fetch(`${webAppsBaseUrl}/isolated-web-app`, {
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
      });
      assert.equal(html.status, 200);
      const revisionKey = extractWebAppRevisionKey(await html.text());
      const body = { componentId: 'run', revisionKey, state: { input: { value: 'from-http' } }, storage: {} };
      const response = await fetch(`${webAppsBaseUrl}/isolated-web-app/actions/run`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        redirect: 'error',
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10000),
      });
      const value = (await response.json()) as { durationMs?: number; storagePatch?: unknown };
      assert.equal(response.status, 200, JSON.stringify(value));
      assert.deepEqual(value.storagePatch, { fixture: { value: 'from-http' } });
      delete value.durationMs;
      responses.push(value);
      const socket = await connectWebSocket(`${webAppsBaseUrl.replace(/^http/, 'ws')}/isolated-web-app/actions/ws`, {
        headers,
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
    } finally {
      try {
        await sockets?.dispose({ interrupt: true });
      } finally {
        await app.close();
      }
    }
  }
  assert.deepEqual(responses[1], responses[0]);
  assert.deepEqual(completions[1], completions[0]);
  const deadline = performance.now() + 10000;
  while (getActiveHttpExecutionCount()) {
    assert.ok(performance.now() < deadline);
    await delay(5);
  }
  await suite.storage.flushWorkflowExecutionRecordingPersistence();
  const catalog = await suite.storage.listWorkflowRecordingWorkflows();
  assert.equal(
    catalog.workflows.reduce((count, workflow) => count + workflow.totalRuns, 0),
    4,
  );
  for (const workflow of catalog.workflows) {
    const page = await suite.storage.listWorkflowRecordingRunsPage({
      workflowId: workflow.workflowId,
      page: 1,
      pageSize: 20,
      statusFilter: 'all',
    });
    for (const run of page.runs) {
      const raw = await suite.storage.readWorkflowRecordingArtifact(run.id, 'recording');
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
  try {
    await runtime.close();
  } finally {
    await suite.cleanupWorkflowSuite();
  }
}
