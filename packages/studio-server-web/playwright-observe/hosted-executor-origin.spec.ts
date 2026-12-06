import { expect, test } from '@playwright/test';
import { mockHostedEditorBootstrap } from './helpers/hostedEditorObserve';
import { seedHostedEditorProject } from './helpers/hostedEditorStorage';
import { ExecutionRecorder, ExecutorReliableInbox, ExecutorReliableOutbox } from '@valerypopoff/rivet2-core';
import { encodeDebuggerDiagnostic } from '../../node/src/debuggerSessionProjection';
import { createHaBrowserRunObserver } from '../../../deploy/studio-server/scripts/lib/ha-browser-transport.mjs';

test('resumable node diagnostics show fitting values and explain omitted values without inventing expression inputs', async ({
  page,
}) => {
  const graphId = 'size-graph',
    projectId = 'size-project';
  const suffix = 'diagnostic-tail-7e45';
  const fitting = 'full text ' + 'x'.repeat(12_000) + suffix;
  const large = { text: 'x'.repeat(80_000) };
  const nodes = [
    { id: 'text', type: 'text', title: 'Fitting text', data: { text: fitting }, visualData: { x: 0, y: 0 } },
    {
      id: 'object',
      type: 'object',
      title: 'Large object',
      data: { jsonTemplate: JSON.stringify(large) },
      visualData: { x: 330, y: 0 },
    },
    {
      id: 'expression',
      type: 'expression',
      title: 'Expression',
      data: { expression: 'typeof({{a}})' },
      visualData: { x: 660, y: 0 },
    },
    {
      id: 'replayed',
      type: 'expression',
      title: 'Replayed expression',
      data: { expression: 'typeof({{a}})' },
      visualData: { x: 0, y: 350 },
    },
  ];
  const graph = {
    metadata: { id: graphId, name: 'Main Graph' },
    nodes,
    connections: [{ outputNodeId: 'object', outputId: 'output', inputNodeId: 'expression', inputId: 'a' }],
  };
  await seedHostedEditorProject(page, {
    graphId,
    projectId,
    projectPath: '/sizes.rivet-project',
    title: 'Sizes',
    loaded: true,
    graph,
  });
  await page.addInitScript(() =>
    localStorage.setItem('recoil-persist', JSON.stringify({ defaultExecutor: 'nodejs', recordExecutions: false })),
  );
  await mockHostedEditorBootstrap(page);
  await page.route('**/api/config', (route) =>
    route.fulfill({
      json: { executorWsUrl: 'ws://127.0.0.1:8081/ws/executor/owner/sizes', remoteDebuggerDefaultWs: '' },
    }),
  );
  await page.routeWebSocket('**/ws/executor/owner/**', (socket) => {
    const outbox = new ExecutorReliableOutbox();
    const reliable = (message: string, data: unknown, requestId?: string) => {
      outbox.add(JSON.stringify({ message, data, requestId }));
      for (let chunk = outbox.next(); chunk; chunk = outbox.next())
        socket.send(JSON.stringify({ message: 'executor-reliable', data: chunk }));
    };
    let project: unknown;
    let sequence = 0;
    socket.onMessage((raw) => {
      if (typeof raw !== 'string') return;
      const { type, data } = JSON.parse(raw);
      if (type === 'executor-receipt') return outbox.acknowledge(data.id);
      if (type === 'set-dynamic-data') project = data.project;
      if (type !== 'run') return;
      const { requestId } = data;
      const execution = { projectId, graphId, graphRunId: 'size-graph-run', rootRunId: 'size-root' };
      reliable('start', { execution, project, startGraph: graph, inputs: {}, contextValues: {} }, requestId);
      for (const node of nodes) {
        const identity = { execution, node, processId: node.id + '-process' };
        const object = { type: 'object', value: large };
        const value =
          node.type === 'text'
            ? { type: 'string', value: fitting }
            : node.type === 'expression'
              ? { type: 'string', value: 'object' }
              : object;
        for (const [message, ports] of [
          ['nodeStart', { inputs: node.type === 'expression' ? { a: object } : {} }],
          ['nodeFinish', { outputs: { output: value }, durationMs: 1 }],
        ] as const) {
          if (node.id === 'replayed' && message === 'nodeStart') {
            socket.send(
              JSON.stringify({
                message: 'executor-diagnostics-gap',
                data: { after: sequence, through: ++sequence, requestIds: [requestId] },
              }),
            );
            continue;
          }
          socket.send(
            encodeDebuggerDiagnostic({ message, requestId, data: { ...identity, ...ports }, rivetSequence: ++sequence })
              .payload,
          );
        }
      }
      reliable('done', { execution, results: {} }, requestId);
    });
    socket.send(JSON.stringify({ message: 'executor-session', data: { protocol: 2, capability: 's'.repeat(43) } }));
    socket.send(JSON.stringify({ message: 'executor-session-state', data: { requests: [], incompleteRequests: [] } }));
    reliable('graph-upload-allowed', {});
    socket.send(JSON.stringify({ message: 'executor-session-ready', data: { protocol: 2 } }));
  });
  await page.goto('/?editor');
  await page.getByRole('button', { name: 'Run project', exact: true }).click();
  const panel = (id: string) => page.locator(`.node[data-nodeid="${id}"] .node-output`);
  const notice = 'The debugger omitted some values from this node’s execution.';
  await expect(panel('text')).toContainText('full text');
  await expect(panel('text')).not.toContainText(notice);
  const modal = page.getByTestId('fullscreen-output-modal');
  await panel('text').hover();
  await panel('text').locator('.expand-button').click();
  await modal.locator('.search-input').fill(suffix);
  await expect(modal.locator('.search-count')).toHaveText('1 / 1');
  // Escape in the search box clears the search and returns focus to the viewer.
  await modal.locator('.search-input').press('Escape');
  await page.keyboard.press('Escape');
  await expect(modal).toHaveCount(0);
  await expect(panel('object')).toContainText(notice);
  await panel('expression').hover();
  await panel('expression').locator('.expand-button').click();
  await expect(modal).toContainText(notice);
  await expect(modal.getByText('object', { exact: true })).toBeVisible();
  await expect(modal.getByText('Parsed expression', { exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(modal).toHaveCount(0);
  await panel('replayed').hover();
  await panel('replayed').locator('.expand-button').click();
  await expect(modal.getByText('object', { exact: true })).toBeVisible();
  await expect(modal).toContainText('Recorded inputs are unavailable.');
  await expect(modal.getByText('Parsed expression', { exact: true })).toHaveCount(0);
  expect(await page.pageErrors()).toEqual([]);
});

for (const { loseReceipt, gap, failed } of [
  { loseReceipt: false, gap: true, failed: false },
  { loseReceipt: true, gap: true, failed: false },
  { loseReceipt: false, gap: false, failed: false },
  { loseReceipt: false, gap: false, failed: true },
])
  test(`preview chat ${gap ? 'recovers with missing history' : failed ? 'records a failed action' : 'records a complete action'}${loseReceipt ? ' and a receipt send fails' : ''}`, async ({
    page,
  }) => {
    const graphId = 'preview-graph',
      projectId = 'preview-project';
    const nodes = [
      ...['user', 'history'].map((id, index) => ({
        id: `input-${id}`,
        type: 'graphInput',
        title: id,
        data: { id, dataType: id === 'history' ? 'chat-message[]' : 'string' },
        visualData: { x: 0, y: index * 100 },
      })),
      {
        id: 'output',
        type: 'graphOutput',
        title: 'answer',
        data: { id: 'answer', dataType: 'string' },
        visualData: { x: 200, y: 0 },
      },
      { id: 'code', type: 'code', title: 'Code', data: { code: 'return {};' }, visualData: { x: 100, y: 0 } },
    ];
    await seedHostedEditorProject(page, {
      graphId,
      projectId,
      projectPath: '/preview.rivet-project',
      title: 'Preview',
      loaded: true,
      graph: { nodes },
      uiGraphs: {
        app: {
          id: 'app',
          name: 'Recovery chat',
          components: [
            {
              id: 'chat',
              type: 'chat',
              title: 'Chat',
              action: {
                type: 'runGraph',
                graphId,
                userInputId: 'user',
                historyInputId: 'history',
                responseOutputId: 'answer',
              },
            },
          ],
        },
      },
    });
    await page.addInitScript(() =>
      localStorage.setItem('recoil-persist', JSON.stringify({ defaultExecutor: 'nodejs', recordExecutions: true })),
    );
    await mockHostedEditorBootstrap(page);
    const recordings: Array<{ status: string; recordingSerialized: string }> = [];
    const unavailable: string[] = [];
    await page.route('**/api/workflows/local-editor-recordings**', async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith('/capability')) return route.fulfill({ json: { supported: true } });
      if (url.pathname.endsWith('/outcome')) {
        unavailable.push(route.request().postDataJSON().correlationId);
        return route.fulfill({ status: 204 });
      }
      recordings.push(route.request().postDataJSON());
      return route.fulfill({ status: 201, json: { availability: 'available', recordingId: 'preview-recording' } });
    });
    await page.route('**/api/config', (route) =>
      route.fulfill({
        json: { executorWsUrl: 'ws://127.0.0.1:8081/ws/executor/owner/recovery', remoteDebuggerDefaultWs: '' },
      }),
    );
    const outbox = new ExecutorReliableOutbox();
    let connections = 0,
      runs = 0,
      requestId = '',
      project: any;
    const graph = { metadata: { id: graphId, name: 'Main Graph' }, nodes, connections: [] };
    const execution = { projectId, graphId, graphRunId: 'graph-run', rootRunId: 'root-run' };
    await page.routeWebSocket('**/ws/executor/owner/**', (socket) => {
      connections++;
      const send = (message: string, data: unknown, identified = true) => {
        outbox.add(JSON.stringify({ message, data, ...(identified ? { requestId } : {}) }));
        for (let chunk = outbox.next(); chunk; chunk = outbox.next())
          socket.send(JSON.stringify({ message: 'executor-reliable', data: chunk }));
      };
      socket.onMessage((raw) => {
        if (typeof raw !== 'string' || !raw.startsWith('{')) return;
        const message = JSON.parse(raw);
        if (message.type === 'executor-receipt') {
          outbox.acknowledge(message.data.id);
          return;
        }
        if (message.type === 'set-dynamic-data') project = message.data.project;
        if (message.type !== 'run') return;
        runs++;
        requestId = message.data.requestId;
        send('start', { execution, project, startGraph: graph, inputs: message.data.inputs, contextValues: {} });
        socket.send(
          JSON.stringify({
            message: 'nodeStart',
            requestId,
            rivetSequence: 1,
            data: { execution, node: nodes[3], processId: 'code-process', inputs: {} },
          }),
        );
        socket.close({ code: 1012, reason: 'fixture connection loss' });
      });
      socket.send(JSON.stringify({ message: 'executor-session', data: { protocol: 2, capability: 'v'.repeat(43) } }));
      socket.send(
        JSON.stringify({
          message: 'executor-session-state',
          data: {
            requests: requestId ? [{ requestId, phase: 'running' }] : [],
            incompleteRequests: gap && requestId ? [requestId] : [],
          },
        }),
      );
      if (connections > 1) {
        if (gap)
          socket.send(
            JSON.stringify({
              message: 'executor-diagnostics-gap',
              data: { after: 1, through: 100, requestIds: [requestId] },
            }),
          );
        outbox.replay();
        for (let chunk = outbox.next(); chunk; chunk = outbox.next())
          socket.send(JSON.stringify({ message: 'executor-reliable', data: chunk }));
        if (connections === 2) {
          socket.send(
            JSON.stringify({
              message: failed ? 'nodeError' : 'nodeFinish',
              requestId,
              rivetSequence: gap ? 101 : 2,
              data: {
                execution,
                node: nodes[3],
                processId: 'code-process',
                outputs: {},
                ...(failed ? { error: 'LLM Profile fallback chain exhausted.' } : {}),
              },
            }),
          );
          send('webAppStoragePatch', { storagePatch: { recovered: true } });
          const outputs = { answer: { type: 'string', value: 'Recovered response.' } };
          if (failed) send('error', { error: 'LLM Profile fallback chain exhausted.' });
          else {
            send('graphOutputsReady', { execution, graph, outputs });
            send('done', { execution, results: outputs });
          }
        }
      } else send('graph-upload-allowed', {}, false);
      socket.send(JSON.stringify({ message: 'executor-session-ready', data: { protocol: 2 } }));
    });
    await page.goto('/?editor', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('.node-canvas').first()).toBeVisible();
    if (loseReceipt)
      await page.evaluate(() => {
        // Patch the active routed WebSocket, after Playwright installs its test transport.
        const send = WebSocket.prototype.send;
        let failed = false;
        WebSocket.prototype.send = function (data) {
          if (!failed && typeof data === 'string' && data.startsWith('{')) {
            const frame = JSON.parse(data);
            if (frame.type === 'executor-receipt' && frame.data?.id === 4) {
              failed = true;
              throw new Error('Injected receipt transport failure');
            }
          }
          return send.call(this, data);
        };
      });
    await page.locator('[data-uigraphid="app"]').click();
    const chat = page.locator('.ui-graph-builder-preview');
    await chat.getByRole('textbox', { name: 'Message', exact: true }).fill('Hello');
    await chat.getByRole('button', { name: 'Send message', exact: true }).click();
    await expect(chat).toContainText(failed ? 'fallback chain exhausted' : 'Recovered response.');
    await expect(chat.getByRole('button', { name: 'Send message', exact: true })).toBeVisible();
    expect(runs).toBe(1);
    await expect.poll(() => connections).toBe(loseReceipt ? 3 : 2);
    if (!failed) await expect(chat.getByText('Recovered response.', { exact: true })).toHaveCount(1);
    await expect(chat).not.toContainText('could not be resumed');
    if (gap) {
      await expect.poll(() => unavailable.length).toBe(1);
      expect(recordings).toHaveLength(0);
    } else {
      await expect.poll(() => recordings.length).toBe(1);
      expect(recordings[0]!.status).toBe(failed ? 'failed' : 'succeeded');
      if (failed)
        expect(
          JSON.stringify(ExecutionRecorder.deserializeFromString(recordings[0]!.recordingSerialized).events),
        ).toContain('fallback chain exhausted');
    }
    expect(await page.pageErrors()).toEqual([]);
  });

for (const projectId of ['restored-project', 'constructor', '__proto__']) {
  test(`executor observers wait for saved workspace hydration before reading project tabs (${projectId})`, async ({
    page,
  }) => {
    const startupWarnings: string[] = [];
    page.on('console', (message) => {
      const text = message.text();
      if (
        (text.includes('Cannot update a component') && text.includes('ExecutorSessionProvider')) ||
        text.includes('The pseudo class ":first-child" is potentially unsafe')
      ) {
        startupWarnings.push(text);
      }
    });
    await seedHostedEditorProject(page, {
      graphId: 'restored-graph',
      projectId,
      projectPath: '/workflows/Restored.rivet-project',
      title: 'Restored workspace',
      loaded: true,
    });
    await page.addInitScript(() =>
      localStorage.setItem('recoil-persist', JSON.stringify({ defaultExecutor: 'browser' })),
    );
    await page.route(
      (url) => url.pathname.startsWith('/api/'),
      (route) => route.fulfill({ status: 503, json: { error: 'No ambient API allowed' } }),
    );
    await mockHostedEditorBootstrap(page);
    await page.goto('/?editor', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('.node-canvas').first()).toBeVisible();
    await expect(page.locator('.projects-container .project .project-name')).toHaveText(['Restored']);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.locator('.node-canvas').first()).toBeVisible();
    await expect(page.locator('.projects-container .project .project-name')).toHaveText(['Restored']);
    expect(startupWarnings).toEqual([]);
    expect(await page.pageErrors()).toEqual([]);
  });
}

test('damaged saved tab identities fail closed before executor observers without discarding the record', async ({
  page,
}) => {
  await seedHostedEditorProject(page, {
    graphId: 'retained-graph',
    projectId: 'retained-project',
    projectPath: '/workflows/Retained.rivet-project',
    title: 'Retained project',
    loaded: true,
    damagedOpenedProjects: { 'damaged-null': null, 'damaged-primitive': false, 'damaged-array': [] },
  });
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    (route) => route.fulfill({ status: 503, json: { error: 'No ambient API allowed' } }),
  );
  await mockHostedEditorBootstrap(page);
  await page.goto('/?editor', { waitUntil: 'domcontentloaded' });
  const original = await page.evaluate(() => localStorage.getItem('project'));
  expect(JSON.parse(original!).projectsState.openedProjects['damaged-null']).toBeNull();
  for (const reload of [false, true]) {
    if (reload) await page.reload({ waitUntil: 'domcontentloaded' });
    const recovery = page.getByRole('region', { name: 'Workspace recovery' });
    await expect(recovery).toContainText('Invalid workspace recovery tab identity');
    await expect(recovery.getByRole('button', { name: 'Retry loading', exact: true })).toBeEnabled();
    await expect(recovery.getByRole('button', { name: 'Recover workspace', exact: true })).toBeEnabled();
    await expect(page.locator('.node-canvas')).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem('project'))).toBe(original);
    expect(await page.pageErrors()).toEqual([]);
  }
});

for (const preference of ['missing', 'custom', 'invalid'] as const) {
  test(`hosted debugger preferences preserve ${preference} storage across panel opens and reload`, async ({ page }) => {
    await seedHostedEditorProject(page, {
      graphId: 'debugger-preferences-graph',
      projectId: 'debugger-preferences-project',
      projectPath: '/workflows/Debugger Preferences.rivet-project',
      title: 'Debugger Preferences',
      loaded: true,
    });
    await page.addInitScript((preference) => {
      localStorage.setItem(
        'recoil-persist',
        JSON.stringify({
          defaultExecutor: 'browser',
          ...(preference === 'custom'
            ? { debuggerDefaultUrl: 'ws://custom.example/custom-debugger/with-a-very-long-saved-project-specific-path' }
            : preference === 'invalid'
              ? { debuggerDefaultUrl: { stale: true } }
              : {}),
        }),
      );
    }, preference);
    await page.route(
      (url) => url.pathname.startsWith('/api/'),
      (route) => route.fulfill({ status: 503, json: { error: 'No ambient API allowed' } }),
    );
    await mockHostedEditorBootstrap(page);
    const unexpectedConnections: string[] = [];
    const draftConnectionUrl = 'ws://draft.example/not-saved?rootRunCompletion=1';
    await page.routeWebSocket(draftConnectionUrl, (socket) => unexpectedConnections.push(socket.url()));
    await page.route('**/api/config', (route) =>
      route.fulfill({
        json: {
          executorWsUrl: 'ws://internal:8181/ws/executor/internal',
          executorWsUrlIsOverride: false,
          remoteDebuggerDefaultWs: 'ws://internal:8181/ws/latest-debugger',
          remoteDebuggerDefaultWsIsOverride: false,
        },
      }),
    );
    await page.goto('/?editor', { waitUntil: 'domcontentloaded' });
    const runtimeDefault = new URL('/ws/latest-debugger', page.url());
    runtimeDefault.protocol = runtimeDefault.protocol === 'https:' ? 'wss:' : 'ws:';
    for (const reload of [false, true]) {
      if (reload) await page.reload({ waitUntil: 'domcontentloaded' });
      await expect(page.locator('.node-canvas').first()).toBeVisible();
      await page.locator('button.more-menu').click();
      await page.getByRole('button', { name: 'Remote Debugger', exact: true }).click();
      const expected =
        preference === 'custom'
          ? 'ws://custom.example/custom-debugger/with-a-very-long-saved-project-specific-path'
          : runtimeDefault.toString();
      const urlInput = page.getByPlaceholder('(Default)');
      await expect(urlInput).toHaveValue(expected);
      await expect
        .poll(() => urlInput.evaluate((element: HTMLInputElement) => [element.selectionStart, element.selectionEnd]))
        .toEqual([0, expected.length]);
      await urlInput.fill('ws://draft.example/not-saved');
      await urlInput.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', isComposing: true });
      await page.evaluate(
        () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
      );
      await expect(urlInput).toHaveValue('ws://draft.example/not-saved');
      expect(unexpectedConnections).toEqual([]);
      await page.getByRole('button', { name: 'Cancel', exact: true }).click();
      if (preference === 'missing') {
        expect(
          await page.evaluate(() =>
            Object.hasOwn(JSON.parse(localStorage.getItem('recoil-persist')!), 'debuggerDefaultUrl'),
          ),
        ).toBe(false);
      }
      await expect(page.locator('.Toastify__toast--error')).toHaveCount(0);
    }
    // Cancel/IME did not persist the draft; ordinary Enter still connects once.
    await page.locator('button.more-menu').click();
    await page.getByRole('button', { name: 'Remote Debugger', exact: true }).click();
    const urlInput = page.getByPlaceholder('(Default)');
    await urlInput.fill('ws://draft.example/not-saved');
    await urlInput.press('Enter');
    await expect(urlInput).toHaveCount(0);
    await expect.poll(() => unexpectedConnections).toEqual([draftConnectionUrl]);
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            new Promise<unknown>((resolve, reject) => {
              // New writes use IndexedDB; localStorage above is only legacy seed data.
              const open = indexedDB.open('jotai-store', 1);
              open.onerror = () => reject(open.error);
              open.onsuccess = () => {
                const database = open.result;
                const read = database.transaction('state', 'readonly').objectStore('state').get('recoil-persist');
                read.onerror = () => {
                  database.close();
                  reject(read.error);
                };
                read.onsuccess = () => {
                  database.close();
                  resolve(JSON.parse(read.result ?? '{}').debuggerDefaultUrl);
                };
              };
            }),
        ),
      )
      .toBe('ws://draft.example/not-saved');
  });
}

test('new HA executor keeps Run disabled until the complete session handshake', async ({ page }) => {
  await seedHostedEditorProject(page, {
    graphId: 'ha-handshake-graph',
    projectId: 'ha-handshake-project',
    projectPath: '/workflows/HA handshake.rivet-project',
    title: 'HA handshake',
    loaded: true,
  });
  await page.addInitScript(() =>
    localStorage.setItem('recoil-persist', JSON.stringify({ defaultExecutor: 'nodejs', recordExecutions: false })),
  );
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    (route) => route.fulfill({ status: 503, json: { error: 'No ambient API allowed' } }),
  );
  await mockHostedEditorBootstrap(page);
  await page.route('**/api/config', (route) =>
    route.fulfill({
      json: {
        executorWsUrl: 'ws://rivet-internal/ws/executor/owner/handshake-owner',
        executorWsUrlIsOverride: false,
        remoteDebuggerDefaultWs: '',
      },
    }),
  );
  let acknowledgeIdentity: (() => void) | undefined;
  let acknowledgeReady!: () => void;
  await page.routeWebSocket('**/ws/executor/owner/**', (socket) => {
    acknowledgeIdentity = () =>
      socket.send(JSON.stringify({ message: 'executor-session', data: { protocol: 1, capability: 'n'.repeat(43) } }));
    acknowledgeReady = () => socket.send(JSON.stringify({ message: 'executor-session-ready', data: { protocol: 1 } }));
  });
  try {
    await page.goto('/?editor', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('.node-canvas').first()).toBeVisible();
    await expect.poll(() => typeof acknowledgeIdentity).toBe('function');
    const run = page.locator('.run-button button').first();
    await expect(run).toBeDisabled();
    acknowledgeIdentity!();
    await page.evaluate(
      () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
    );
    await expect(run).toBeDisabled();
    acknowledgeReady();
    await expect(run).toBeEnabled();
  } finally {
    await page.goto('about:blank');
  }
});

test('delayed HA owner discovery cannot reconnect Node after switching to Browser', async ({ page }) => {
  await seedHostedEditorProject(page, {
    graphId: 'ha-handoff-graph',
    projectId: 'ha-handoff-project',
    projectPath: '/workflows/HA handoff.rivet-project',
    title: 'HA handoff',
    loaded: true,
  });
  await page.addInitScript(() =>
    localStorage.setItem('recoil-persist', JSON.stringify({ defaultExecutor: 'nodejs', recordExecutions: false })),
  );
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    (route) => route.fulfill({ status: 503, json: { error: 'No ambient API allowed' } }),
  );
  await mockHostedEditorBootstrap(page);
  let holdDiscovery = false;
  let releaseDiscovery!: () => void;
  const discovery = new Promise<void>((resolve) => {
    releaseDiscovery = resolve;
  });
  let lookupPending = false;
  await page.route('**/api/config', async (route) => {
    const delayed = holdDiscovery;
    if (delayed) {
      lookupPending = true;
      await discovery;
    }
    await route.fulfill({
      json: {
        executorWsUrl: `ws://rivet-internal/ws/executor/owner/${delayed ? 'new' : 'old'}-owner`,
        executorWsUrlIsOverride: false,
        remoteDebuggerDefaultWs: '',
      },
    });
  });
  const sockets: string[] = [];
  let retire!: () => void;
  await page.routeWebSocket('**/ws/executor/owner/**', (socket) => {
    sockets.push(socket.url());
    socket.send(JSON.stringify({ message: 'executor-session', data: { protocol: 1, capability: 'h'.repeat(43) } }));
    socket.send(JSON.stringify({ message: 'executor-session-ready', data: { protocol: 1 } }));
    retire = () =>
      socket.send(JSON.stringify({ message: 'executor-owner-retiring', data: { protocol: 1 }, rivetSequence: 1 }));
  });
  try {
    await page.goto('/?editor', { waitUntil: 'domcontentloaded' });
    const modes = page.getByRole('group', { name: 'Executor mode' });
    await expect(page.locator('.run-button button').first()).toBeEnabled();
    await expect.poll(() => sockets.length).toBe(1);
    holdDiscovery = true;
    retire();
    await expect.poll(() => lookupPending).toBe(true);
    await page.locator('.more-menu').click();
    await modes.getByRole('button', { name: 'Browser', exact: true }).click();
    await expect(modes.getByRole('button', { name: 'Browser', exact: true })).toHaveAttribute('aria-pressed', 'true');
    const response = page.waitForResponse('**/api/config');
    releaseDiscovery();
    await (await response).finished();
    await page.evaluate(
      () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
    );
    expect(sockets).toHaveLength(1);
    await expect(modes.getByRole('button', { name: 'Browser', exact: true })).toHaveAttribute('aria-pressed', 'true');
  } finally {
    releaseDiscovery();
    await page.goto('about:blank');
    await page.unrouteAll({ behavior: 'wait' });
  }
});

test('HA reconnect settles an IndexedDB dataset write and records once without resubmitting the run', async ({
  page,
}) => {
  const projectId = 'ha-recording-project';
  const graph = { metadata: { id: 'ha-recording-graph', name: 'Main Graph' }, nodes: [], connections: [] };
  const project = {
    metadata: { id: projectId, title: 'HA recording' },
    graphs: { [graph.metadata.id]: graph },
    plugins: [],
    references: [],
  };
  await seedHostedEditorProject(page, {
    projectId,
    graphId: graph.metadata.id,
    title: 'HA recording',
    loaded: true,
    projectPath: '/workflows/ha-recording.rivet-project',
  });
  await page.addInitScript(() =>
    localStorage.setItem('recoil-persist', JSON.stringify({ defaultExecutor: 'nodejs', recordExecutions: true })),
  );
  // This fixture owns its API responses; optional background requests must not
  // reach an unrelated server behind the preview's development proxy.
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    (route) => route.fulfill({ status: 503, json: { error: 'No ambient API allowed' } }),
  );
  await mockHostedEditorBootstrap(page);
  await page.route('**/api/config', (route) =>
    route.fulfill({
      json: {
        executorWsUrl: 'ws://rivet-internal/ws/executor/owner/recording-owner',
        executorWsUrlIsOverride: false,
        remoteDebuggerDefaultWs: '',
      },
    }),
  );
  const uploads: Array<{ recordingSerialized: string; status: string }> = [];
  await page.addInitScript(() => {
    const group = JSON.parse(localStorage.getItem('project') ?? '{}');
    group['projectContext__"ha-recording-project"'] = Object.fromEntries([
      ['__proto__', { value: { type: 'string', value: 'portable-context' } }],
    ]);
    localStorage.setItem('project', JSON.stringify(group));
  });
  let sentContext: Record<string, unknown> | undefined;
  const unavailable: unknown[] = [];
  await page.route('**/api/workflows/local-editor-recordings**', async (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { supported: true } });
    if (new URL(route.request().url()).pathname.endsWith('/outcome')) {
      unavailable.push(route.request().postDataJSON());
      return route.fulfill({ status: 204 });
    }
    uploads.push(route.request().postDataJSON());
    return route.fulfill({ status: 201, json: { availability: 'available', recordingId: 'reconnected-recording' } });
  });
  let connections = 0,
    runCommands = 0,
    datasetResponses = 0,
    requestId: string | undefined;
  const start = () => ({
    message: 'start',
    requestId,
    rivetSequence: 1,
    data: { project, startGraph: graph, contextValues: {}, inputs: {} },
  });
  const datasetRequest = {
    message: 'datasets:put-metadata',
    rivetSequence: 2,
    data: {
      requestId: 'dataset-write',
      payload: {
        metadata: {
          id: 'ha-resumed-dataset',
          projectId,
          name: 'Resumed dataset',
          description: '',
        },
      },
    },
  };
  await page.routeWebSocket('**/ws/executor/owner/**', (socket) => {
    connections++;
    socket.send(
      JSON.stringify({
        message: 'executor-session',
        data: { protocol: 1, capability: 'r'.repeat(43), resumed: connections > 1 },
      }),
    );
    if (connections > 1) {
      socket.send(JSON.stringify(start()));
      socket.send(JSON.stringify(datasetRequest));
    }
    socket.send(JSON.stringify({ message: 'executor-session-ready', data: { protocol: 1, resumed: connections > 1 } }));
    if (connections > 1) {
      socket.onMessage((message) => {
        if (typeof message !== 'string' || !message.startsWith('{')) return;
        const payload = JSON.parse(message);
        if (payload.type !== 'datasets:response' || payload.data.requestId !== 'dataset-write') return;
        datasetResponses++;
        socket.send(JSON.stringify({ message: 'done', requestId, rivetSequence: 3, data: { results: {} } }));
      });
      return;
    }
    socket.onMessage((message) => {
      if (typeof message !== 'string' || !message.startsWith('{')) return;
      const payload = JSON.parse(message);
      if (payload.type !== 'run') return;
      runCommands++;
      sentContext = payload.data.contextValues;
      requestId = payload.data.requestId;
      socket.send(JSON.stringify(start()));
      socket.send(JSON.stringify(datasetRequest));
      socket.close({ code: 1012, reason: 'simulated proxy replacement' });
    });
  });
  await page.goto('/?editor', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.node-canvas').first()).toBeVisible();
  await expect(page.locator('.run-button button').first()).toBeEnabled();
  await page.locator('.run-button button').first().click();
  await expect.poll(() => uploads.length).toBe(1);
  expect(connections).toBe(2);
  expect(runCommands).toBe(1);
  expect(Object.hasOwn(sentContext!, '__proto__')).toBe(true);
  expect(sentContext!['__proto__']).toEqual({ type: 'string', value: 'portable-context' });
  expect(datasetResponses).toBe(1);
  expect(unavailable).toEqual([]);
  expect(uploads[0]!.status).toBe('succeeded');
  const recorder = ExecutionRecorder.deserializeFromString(uploads[0]!.recordingSerialized);
  expect(recorder.events.map((event) => event.type)).toEqual(['start', 'done']);
  await page.goto('about:blank');
});

test('retained HA run waits for its own replay and sends Resume once while an incidental observer is unavailable', async ({
  page,
}) => {
  const projectId = 'ha-control-project';
  const graph = { metadata: { id: 'ha-control-graph', name: 'Main Graph' }, nodes: [], connections: [] };
  const project = {
    metadata: { id: projectId, title: 'HA control' },
    graphs: { [graph.metadata.id]: graph },
    plugins: [],
    references: [],
  };
  await seedHostedEditorProject(page, {
    projectId,
    graphId: graph.metadata.id,
    title: 'HA control',
    loaded: true,
    projectPath: '/workflows/ha-control.rivet-project',
  });
  await page.addInitScript(() =>
    localStorage.setItem('recoil-persist', JSON.stringify({ defaultExecutor: 'nodejs', recordExecutions: true })),
  );
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    (route) => route.fulfill({ status: 503, json: { error: 'No ambient API allowed' } }),
  );
  await mockHostedEditorBootstrap(page);
  await page.route('**/api/config', (route) =>
    route.fulfill({
      json: {
        executorWsUrl: 'ws://rivet-internal/ws/executor/owner/control-owner',
        executorWsUrlIsOverride: false,
        remoteDebuggerDefaultWs: '',
      },
    }),
  );
  const uploads: unknown[] = [];
  await page.route('**/api/workflows/local-editor-recordings**', (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { supported: true } });
    uploads.push(route.request().postDataJSON());
    return route.fulfill({
      status: 201,
      json: { availability: 'available', recordingId: 'retained-control-recording' },
    });
  });
  const observer = createHaBrowserRunObserver({
    createReliableInbox: (expired: () => void) => new ExecutorReliableInbox(expired),
  });
  const outbox = new ExecutorReliableOutbox();
  const live = new Set<ReturnType<typeof observer.open>>();
  let connections = 0,
    requestId: string | undefined;
  let disconnect!: () => void, finishReplay!: () => void;
  await page.routeWebSocket('**/ws/executor/owner/**', (socket) => {
    const state = observer.open();
    live.add(state);
    if (socket.url().endsWith('/incidental')) return;
    connections++;
    const send = (message: Record<string, unknown>) => {
      observer.receive(state, message);
      socket.send(JSON.stringify(message));
    };
    const reliable = (message: Record<string, unknown>) => {
      outbox.add(JSON.stringify(message));
      for (let chunk = outbox.next(); chunk; chunk = outbox.next()) send({ message: 'executor-reliable', data: chunk });
    };
    send({ message: 'executor-session', data: { protocol: 2, capability: 'r'.repeat(43), resumed: connections > 1 } });
    send({ message: 'executor-session-state', data: { requests: [], incompleteRequests: [] } });
    if (connections === 1) reliable({ message: 'graph-upload-allowed', data: {} });
    const ready = () => send({ message: 'executor-session-ready', data: { protocol: 2 } });
    if (connections === 1) ready();
    else finishReplay = ready;
    disconnect = () => {
      observer.close(state);
      live.delete(state);
      socket.close({ code: 1012, reason: 'proxy replacement' });
    };
    socket.onMessage((raw) => {
      if (typeof raw !== 'string' || !raw.startsWith('{')) return;
      const message = JSON.parse(raw);
      if (message.type === 'executor-receipt') return outbox.acknowledge(message.data.id);
      observer.sent(state, message);
      if (message.type === 'run') {
        requestId = message.data.requestId;
        reliable({
          message: 'start',
          requestId,
          rivetSequence: 1,
          data: { project, startGraph: graph, contextValues: {}, inputs: {} },
        });
      }
      if (message.type === 'pause') reliable({ message: 'pause', requestId, rivetSequence: 2 });
      if (message.type === 'resume') {
        reliable({ message: 'resume', requestId, rivetSequence: 3 });
        reliable({ message: 'done', requestId, rivetSequence: 4, data: { results: {} } });
      }
    });
  });
  await page.goto('/?editor', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.run-button button').first()).toBeEnabled();
  await page.locator('.run-button button').first().click();
  await expect(page.locator('.pause-button button')).toBeVisible();
  await page.locator('.pause-button button').click();
  await expect(page.locator('.pause-button')).toHaveClass(/paused/);
  await expect.poll(() => observer.accepted()).toBe(true);
  await page.evaluate(() => {
    (window as any).__incidentalHaObserver = new WebSocket('ws://rivet-internal/ws/executor/owner/incidental');
  });
  disconnect();
  await expect.poll(() => connections).toBe(2);
  expect(observer.ready(live, { replacedProxy: true })).toBe(false);
  finishReplay();
  await expect.poll(() => observer.ready(live, { replacedProxy: true })).toBe(true);
  observer.click(live, { replacedProxy: true });
  await page.locator('.pause-button button').click();
  await expect(page.locator('.pause-button.paused')).toHaveCount(0);
  await expect.poll(() => uploads.length).toBe(1);
  observer.assertResumed();
  expect(observer.snapshot()?.sentRuns).toBe(1);
  expect(observer.snapshot()?.sentResumes).toBe(1);
  await page.goto('about:blank');
});

const cases = [
  {
    name: 'HA owner route preserves pod incarnation behind Kubernetes TLS termination',
    browserOrigin: 'https://rivet-kubernetes.example.test',
    executorWsUrl:
      'ws://rivet-api.rivet.svc.cluster.local:3001/ws/executor/owner/rivet-backend-1/11111111-1111-4111-8111-111111111111/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    isOverride: false,
    expectedUrl:
      'wss://rivet-kubernetes.example.test/ws/executor/owner/rivet-backend-1/11111111-1111-4111-8111-111111111111/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  },
  {
    name: 'HTTPS tunnel with rewritten localhost host',
    browserOrigin: 'https://rivet-tunnel.example.test',
    executorWsUrl: 'ws://localhost:8081/ws/executor/internal',
    isOverride: false,
    expectedUrl: 'wss://rivet-tunnel.example.test/ws/executor/internal',
  },
  {
    name: 'direct HTTP with a non-default port',
    browserOrigin: 'http://rivet-direct.example.test:8081',
    executorWsUrl: 'ws://rivet-direct.example.test:8081/ws/executor/internal',
    isOverride: false,
    expectedUrl: 'ws://rivet-direct.example.test:8081/ws/executor/internal',
  },
  {
    name: 'direct Kubernetes HTTPS',
    browserOrigin: 'https://rivet-kubernetes.example.test',
    executorWsUrl: 'wss://rivet-kubernetes.example.test/ws/executor/internal',
    isOverride: false,
    expectedUrl: 'wss://rivet-kubernetes.example.test/ws/executor/internal',
  },
  {
    name: 'Kubernetes TLS termination and internal service host',
    browserOrigin: 'https://rivet-kubernetes.example.test:8443',
    executorWsUrl: 'ws://rivet-backend.rivet.svc.cluster.local:8080/ws/executor/internal',
    isOverride: false,
    expectedUrl: 'wss://rivet-kubernetes.example.test:8443/ws/executor/internal',
  },
  {
    name: 'explicit separate executor override',
    browserOrigin: 'https://rivet-kubernetes.example.test',
    executorWsUrl: 'wss://executor.example.test:9443/custom/internal?route=editor',
    isOverride: true,
    expectedUrl: 'wss://executor.example.test:9443/custom/internal?route=editor',
  },
  {
    name: 'older Kubernetes server without override metadata',
    browserOrigin: 'https://rivet-kubernetes.example.test',
    executorWsUrl: 'ws://rivet-kubernetes.example.test/ws/executor/internal',
    isOverride: undefined,
    expectedUrl: 'wss://rivet-kubernetes.example.test/ws/executor/internal',
  },
] as const;

for (const scenario of cases) {
  test(`hosted Node executor origin: ${scenario.name}`, async ({ page, baseURL }) => {
    const { browserOrigin } = scenario;
    const sockets: string[] = [];
    const expectedConnectionUrl = new URL(scenario.expectedUrl);
    expectedConnectionUrl.searchParams.set('rootRunCompletion', '1');
    let selectedExecutorUrl = scenario.executorWsUrl;
    let originalOwner: { send(payload: string): void } | undefined;
    let runCommands = 0;
    await seedHostedEditorProject(page, {
      graphId: 'tunnel-executor-graph',
      projectId: 'tunnel-executor-project',
      projectPath: '/workflows/Tunnel executor.rivet-project',
      title: 'Tunnel executor',
      loaded: true,
    });
    await page.addInitScript(() => {
      localStorage.setItem('recoil-persist', JSON.stringify({ defaultExecutor: 'nodejs', recordExecutions: false }));
    });
    // Serve the real production frontend at an isolated public origin;
    // only the temporary preview server is contacted, never an ambient API.
    await page.route(`${browserOrigin}/**`, async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.startsWith('/api/'))
        return route.fulfill({ status: 503, json: { error: 'No ambient API allowed' } });
      const response = await route.fetch({ url: new URL(url.pathname + url.search, baseURL).href });
      return route.fulfill({ response });
    });
    await mockHostedEditorBootstrap(page);
    await page.route('**/api/config', (route) =>
      route.fulfill({
        json: {
          executorWsUrl: selectedExecutorUrl,
          executorWsUrlIsOverride: scenario.isOverride,
          remoteDebuggerDefaultWs: '',
          remoteDebuggerDefaultWsIsOverride: false,
        },
      }),
    );
    await page.routeWebSocket(/.*/, (socket) => {
      // Source-based verification also opens Vite's root HMR socket. It is not
      // an executor connection; keep every other unexpected URL in the assertion.
      const url = new URL(socket.url());
      if (url.pathname === '/' && url.searchParams.has('token')) return;
      sockets.push(socket.url());
      if (socket.url().includes('/ws/executor/owner/')) {
        originalOwner ??= socket;
        socket.onMessage((message) => {
          if (typeof message === 'string' && message.startsWith('{') && JSON.parse(message).type === 'run')
            runCommands++;
        });
        socket.send(
          JSON.stringify({
            message: 'executor-session',
            data: { protocol: 1, capability: (sockets.length === 1 ? 'a' : 'b').repeat(43) },
          }),
        );
        socket.send(JSON.stringify({ message: 'executor-session-ready', data: { protocol: 1 } }));
      }
    });
    try {
      await page.goto(`${browserOrigin}/?editor`, { waitUntil: 'domcontentloaded' });
      await expect(page.locator('.node-canvas').first()).toBeVisible();
      await expect.poll(() => sockets.length).toBeGreaterThan(0);
      expect([...new Set(sockets)]).toEqual([expectedConnectionUrl.href]);
      if (originalOwner) {
        selectedExecutorUrl = scenario.executorWsUrl.replace('/rivet-backend-1/', '/rivet-backend-2/');
        originalOwner.send(
          JSON.stringify({ message: 'executor-owner-retiring', data: { protocol: 1 }, rivetSequence: 1 }),
        );
        await expect
          .poll(() => [...new Set(sockets)])
          .toEqual([
            expectedConnectionUrl.href,
            expectedConnectionUrl.href.replace('/rivet-backend-1/', '/rivet-backend-2/'),
          ]);
        expect(runCommands).toBe(0);
      }
    } finally {
      await page.goto('about:blank');
      await page.unrouteAll({ behavior: 'wait' });
    }
  });
}
