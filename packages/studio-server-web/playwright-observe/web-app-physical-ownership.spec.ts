import { createRequire } from 'node:module';
import { expect, test } from '@playwright/test';

const requireFromStudioServerWeb = createRequire(import.meta.url);

test('web app cancellation acknowledges promptly while the real gateway retains unsettled work', async ({ page }) => {
  const [
    { createRivetWebAppWebSocketGateway, renderRivetWebAppHtml },
    { makeExternalStatusProject },
    { createServer },
    { listenTestServer },
  ] = await Promise.all([
    import('@valerypopoff/rivet2-node'),
    import('../../node/test/webAppFixtures'),
    import('node:http'),
    import('../../studio-server-api/src/tests/helpers/http-server-harness'),
  ]);
  const { WebSocketServer } = createRequire(requireFromStudioServerWeb.resolve('@valerypopoff/rivet2-node'))('ws');
  const project = makeExternalStatusProject();
  const uiGraph = Object.values(project.uiGraphs!)[0]!;
  uiGraph.components.push({ id: 'result-output' as never, label: 'Result', stateKey: 'result', type: 'output' });
  const external = Object.values(project.graphs)[0]!.nodes.find((node) => node.type === 'externalCall')!;
  (external.data as { functionName: string }).functionName = 'heldAction';
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let starts = 0;
  const gateway = createRivetWebAppWebSocketGateway({ maxActiveRunsPerScope: 1 });
  const html = renderRivetWebAppHtml(uiGraph, {
    actionTransport: { type: 'websocket', socketPath: '/actions/ws' },
    revisionKey: 'fixture',
  });
  const server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(html));
  const sockets = new WebSocketServer({ server });
  sockets.on('connection', (socket) =>
    gateway.handleConnection(socket, {
      project,
      uiGraph,
      ownerScope: 'browser-ownership-fixture',
      revisionKey: 'fixture',
      createProcessorOptions: {
        externalFunctions: {
          async heldAction() {
            starts++;
            await held;
            return { type: 'string', value: 'done' };
          },
        },
      },
    }),
  );
  const listener = await listenTestServer(server);
  try {
    await page.goto(listener.baseUrl);
    const run = page.getByRole('button', { name: 'Run', exact: true });
    await run.click();
    await expect.poll(() => starts).toBe(1);
    await page.getByRole('button', { name: 'Abort', exact: true }).click();
    await expect(run).toBeEnabled();
    expect(gateway.getActiveRunCount()).toBe(1);
    await run.click();
    await expect(page.locator('.rivet-web-app-error')).toContainText('Too many active web app actions');
    expect(starts).toBe(1);
    release();
    await expect.poll(() => gateway.getActiveRunCount()).toBe(0);
    await run.click();
    await expect.poll(() => starts).toBe(2);
    await expect(run).toBeEnabled();
    await expect(page.locator('[data-rivet-web-app-component-id="result-output"]')).toContainText('done');
    await expect(page.locator('.rivet-web-app-error')).toBeHidden();
  } finally {
    release();
    try {
      await gateway.dispose({ interrupt: true });
    } finally {
      for (const socket of sockets.clients) socket.terminate();
      await new Promise<void>((resolve) => sockets.close(() => resolve()));
      await listener.close();
    }
  }
});
