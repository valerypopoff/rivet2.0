import { expect } from '@playwright/test';
import { deserializeProject, ExecutorReliableInbox, serializeProject } from '@valerypopoff/rivet2-core';
import { hostedSubgraphTest } from './hostedSubgraphTest';
import {
  mockHostedEditorBootstrap,
  openProjectContextMenu,
  waitForDashboardReady,
} from './helpers/hostedEditorObserve';
import { readCommittedWorkspaceCheckpoint } from './helpers/workspaceRecovery';

const test = hostedSubgraphTest('replicated');

test('editor reconnects to a restarted control backend and retains its unsaved graph', async ({
  page,
  context,
  runtime,
}, testInfo) => {
  test.setTimeout(240_000);
  try {
    await context.grantPermissions(['local-network-access'], { origin: runtime.baseUrl });
    // Give this test-owned graph non-overlapping nodes before the user edit.
    const fixturePath = runtime.fixture.target.absolutePath;
    const headers = { ...runtime.operatorHeaders, 'content-type': 'application/json' };
    const loaded = await fetch(runtime.baseUrl + '/api/projects/load', {
      method: 'POST',
      headers,
      body: JSON.stringify({ path: fixturePath }),
    }).then((response) => response.json());
    const [project] = deserializeProject(loaded.contents);
    let x = 350;
    for (const graph of Object.values(project.graphs))
      for (const item of graph.nodes) {
        item.visualData = { ...item.visualData, x: item.id === runtime.fixture.childOutputId ? 0 : x, y: 0 };
        x += 350;
      }
    const prepared = await fetch(runtime.baseUrl + '/api/projects/save', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        path: fixturePath,
        projectId: project.metadata.id,
        contents: serializeProject(project),
        datasetsContents: null,
        expectedRevisionId: loaded.revisionId,
        saveIntent: 'in-place',
      }),
    });
    expect(prepared.ok).toBe(true);
    await prepared.body?.cancel();
    await context.addCookies([runtime.cookie]);
    await page.addInitScript(() =>
      localStorage.setItem('recoil-persist', JSON.stringify({ defaultExecutor: 'nodejs', recordExecutions: false })),
    );
    // Serve the built UI through the fixture origin, like the real ingress.
    // Automatic owner discovery intentionally normalizes WebSockets to this origin.
    await page.route(`${runtime.baseUrl}/**`, async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.startsWith('/api/')) return route.fallback();
      return route.fulfill({
        response: await route.fetch({
          url: new URL(url.pathname + url.search, testInfo.project.use.baseURL!).toString(),
        }),
      });
    });
    await mockHostedEditorBootstrap(page);
    await page.route(`${runtime.baseUrl}/api/**`, async (route) => {
      const request = route.request(),
        url = new URL(request.url());
      if (url.pathname.startsWith('/api/config/env/') || url.pathname === '/api/workflows/evaluation-runs/library')
        return route.fallback();
      if (request.headers().accept === 'text/event-stream') return route.fulfill({ status: 204 });
      const headers = { ...request.headers(), 'x-rivet-proxy-auth': runtime.operatorHeaders['x-rivet-proxy-auth'] };
      if (url.pathname !== '/api/config') return route.continue({ headers });
      try {
        // The fixture supplies only the per-process owner route. Discovery
        // must use a live API response, including real downtime and cookies.
        const response = await route.fetch({ headers });
        if (!response.ok()) return route.fulfill({ response });
        return route.fulfill({ response, json: { ...(await response.json()), executorWsUrl: runtime.executorWsUrl } });
      } catch {
        return route.abort('connectionrefused');
      }
    });
    const readyOwners = new Set<string>();
    const completedOwners: string[] = [];
    page.on('websocket', (socket) => {
      const owner = runtime.executorWsUrl;
      if (socket.url().split('?')[0] === owner) {
        const inbox = new ExecutorReliableInbox();
        socket.on('close', () => inbox.clear());
        socket.on('framereceived', ({ payload }) => {
          try {
            const frame = JSON.parse(String(payload));
            const item = frame.message === 'executor-reliable' ? inbox.receive(frame.data) : undefined;
            const message = item?.text !== undefined ? JSON.parse(item.text) : frame;
            if (message.message === 'executor-session-ready') readyOwners.add(owner);
            if (message.message === 'done') completedOwners.push(owner);
          } catch {
            /* Other transport frames. */
          }
        });
      }
    });
    await page.goto(runtime.baseUrl);
    await waitForDashboardReady(page);
    await page.getByRole('button', { name: 'Expand Hosted Subgraph fixture bundle', exact: true }).click();
    await page.locator('.project-row').filter({ hasText: 'Hosted target' }).dblclick();
    const editor = page.frameLocator('iframe.dashboard-editor-frame');
    const node = editor.locator(`.node[data-nodeid="${runtime.fixture.childOutputId}"] .node-title`);
    await expect(node).toBeVisible();
    const run = editor.locator('.run-button button').first();
    await expect(run).toBeEnabled({ timeout: 15_000 });
    const originalOwner = runtime.executorWsUrl;
    await expect.poll(() => readyOwners.has(originalOwner)).toBe(true);
    const box = (await node.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 80, box.y + box.height / 2 + 40, { steps: 5 });
    await page.mouse.up();
    const dirty = editor.locator('.project.active.has-unsaved-changes');
    await expect(dirty).toBeVisible();
    const editedPositions = async () => {
      const text = await readCommittedWorkspaceCheckpoint(page);
      const positions: Array<{ x: number; y: number }> = [];
      const visit = (value: any) => {
        if (!value || typeof value !== 'object') return;
        if (value.id === runtime.fixture.childOutputId && value.visualData) positions.push(value.visualData);
        for (const child of Object.values(value)) visit(child);
      };
      if (text) visit(JSON.parse(text));
      return [
        ...new Set(
          positions
            .filter((position) => position.x !== 0 || position.y !== 0)
            .map(({ x, y }) => JSON.stringify({ x, y })),
        ),
      ].sort();
    };
    await expect.poll(editedPositions).not.toEqual([]);
    const unsavedPositions = await editedPositions();
    const timing = await runtime.restartBackend();
    await testInfo.attach('backend-restart-time.json', {
      body: JSON.stringify(timing),
      contentType: 'application/json',
    });
    console.log(
      `Control API + editor executor restart: ${timing.milliseconds}ms (local process fixture; Kubernetes preStop and scheduling excluded)`,
    );
    await expect(dirty).toBeVisible();
    expect(await editedPositions()).toEqual(unsavedPositions);
    const replacement = runtime.executorWsUrl;
    expect(replacement).not.toEqual(originalOwner);
    await expect.poll(() => readyOwners.has(replacement)).toBe(true);
    await expect(run).toBeEnabled();
    await run.click();
    await expect.poll(() => completedOwners).toEqual([replacement]);
    await expect(run).toBeEnabled();
    // Saving is a real authenticated request to the replacement process.
    const saved = page.waitForResponse(
      (response) => new URL(response.url()).pathname === '/api/projects/save' && response.ok(),
    );
    await openProjectContextMenu(page, 'Hosted target');
    await page.locator('.active-project-save-button').click();
    await saved;
    await expect(dirty).toHaveCount(0);
    await expect(node).toBeVisible();
    const persisted = await fetch(runtime.baseUrl + '/api/projects/load', {
      method: 'POST',
      headers,
      body: JSON.stringify({ path: fixturePath }),
    }).then((response) => response.json());
    const [savedProject] = deserializeProject(persisted.contents);
    const output = Object.values(savedProject.graphs)
      .flatMap((graph) => graph.nodes)
      .find((item) => item.id === runtime.fixture.childOutputId)!;
    const { x: savedX, y: savedY } = output.visualData;
    expect(unsavedPositions).toContain(JSON.stringify({ x: savedX, y: savedY }));
  } catch (error) {
    await testInfo.attach('backend-runtime.log', { body: runtime.logs, contentType: 'text/plain' });
    throw error;
  } finally {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  }
});
