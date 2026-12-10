import { chromium, expect, test, type Browser } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { productionServer } from '../production/server.mjs';
import { listenTestServer } from '../../studio-server-api/src/tests/helpers/http-server-harness';
import { startOAuthHttpFixture } from '../../studio-server-api/src/tests/helpers/oauth-http-fixture';
import { ReusableProviderGate } from '../../../deploy/studio-server/scripts/qualification/provider-gate.mjs';
import { settleHaProbeResources } from '../../../deploy/studio-server/scripts/lib/ha-browser-actions.mjs';
import { serializeProject, TextNodeImpl, type GraphId, type Project, type ProjectId } from '@valerypopoff/rivet2-core';
import {
  launchHaBrowser,
  openHaBrowserSession,
  startHaBrowserProbe,
  saveHaBrowserProject,
  selectHaBrowserRecordingWorkflow,
} from '../../../deploy/studio-server/scripts/lib/ha-browser-probe.mjs';
import { mockHostedEditorBootstrap, waitForDashboardReady } from './helpers/hostedEditorObserve';

test('HA retained browser can still save through the legacy sidebar', async ({ page }) => {
  await page.setContent('<button class="active-project-save-button" onclick="this.remove()">Save</button>');
  await saveHaBrowserProject(page, 'Legacy project', expect);
  await expect(page.locator('.active-project-save-button')).toHaveCount(0);
});

test('HA browser saves a real retained edit through the current project menu and closes the overlay', async ({
  page,
}) => {
  const name = 'HA retained project';
  const path = `/workflows/${name}.rivet-project`;
  const graphId = 'ha-save-graph' as GraphId;
  const node = TextNodeImpl.create();
  node.title = 'Retained text';
  node.data.text = 'retained content';
  node.visualData = { x: 100, y: 100, width: 250 };
  const project: Project = {
    metadata: { id: 'ha-save-project' as ProjectId, title: name, description: '', mainGraphId: graphId },
    graphs: {
      [graphId]: { metadata: { id: graphId, name: 'Main Graph', description: '' }, nodes: [node], connections: [] },
    },
  };
  await mockHostedEditorBootstrap(page);
  await page.route('**/api/projects/load', (route) =>
    route.fulfill({
      json: { contents: serializeProject(project), datasetsContents: null, revisionId: 'ha-open-revision' },
    }),
  );
  await page.route('**/api/workflows/tree', (route) =>
    route.fulfill({
      json: {
        root: '/workflows',
        folders: [],
        sync: { epoch: 'ha-save', revision: 0 },
        projects: [
          {
            id: 'ha-save-project',
            name,
            fileName: `${name}.rivet-project`,
            relativePath: `${name}.rivet-project`,
            absolutePath: path,
            updatedAt: '',
            settings: { status: 'unpublished', endpointName: '', lastPublishedAt: null, publishedWebApps: [] },
          },
        ],
      },
    }),
  );
  const saved: string[] = [];
  await page.route('**/api/projects/save', (route) => {
    const body = route.request().postDataJSON() as { path: string; contents: string };
    expect(body.path).toBe(path);
    saved.push(body.contents);
    return route.fulfill({ json: { path, revisionId: 'ha-save-revision' } });
  });
  await page.goto('/');
  await waitForDashboardReady(page);
  await page.locator('.project-row').filter({ hasText: name }).dblclick();
  const editor = page.frameLocator('iframe.dashboard-editor-frame');
  const title = editor.locator(`.node[data-nodeid="${node.id}"] .node-title`);
  await expect(title).toBeVisible();
  const box = (await title.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 70, box.y + box.height / 2 + 40, { steps: 5 });
  await page.mouse.up();
  const dirty = editor.locator('.projects-container .project.active.has-unsaved-changes');
  await expect(dirty).toBeVisible();
  await expect(page.locator('.active-project-save-button')).toHaveCount(0);
  await saveHaBrowserProject(page, name, expect);
  await expect(dirty).toHaveCount(0);
  expect(saved).toHaveLength(1);
  expect(saved[0]).toContain('retained content');
  await expect(page.locator('.workflow-project-context-menu-with-summary')).toBeHidden();
  await title.click(); // A forgotten overlay must not intercept subsequent editor actions.
});

for (const status of ['succeeded', 'failed'] as const) {
  test(`HA browser proof finds its ${status} recording beyond the global first page`, async ({ page }) => {
    await mockHostedEditorBootstrap(page);
    await page.route('**/api/workflows/tree', (route) =>
      route.fulfill({
        json: {
          root: '/workflows',
          folders: [],
          projects: [],
          sync: { epoch: 'ha-recording-selection', revision: 0 },
        },
      }),
    );
    const project = (id: string, name: string) => ({
      id,
      name,
      fileName: `${name}.rivet-project`,
      relativePath: `${name}.rivet-project`,
      absolutePath: `/workflows/${name}.rivet-project`,
      updatedAt: '2026-01-01T00:00:00.000Z',
      settings: { status: 'unpublished', endpointName: '', lastPublishedAt: null, publishedWebApps: [] },
    });
    const run = (id: string, workflowId: string, createdAt: string) => ({
      id,
      workflowId,
      createdAt,
      runKind: 'editor',
      status,
      durationMs: 1,
      endpointNameAtExecution: '',
      hasReplayDataset: false,
      recordingCompressedBytes: 1,
      recordingUncompressedBytes: 1,
      projectCompressedBytes: 1,
      projectUncompressedBytes: 1,
      datasetCompressedBytes: 0,
      datasetUncompressedBytes: 0,
    });
    const owned = [run('owned-recording', 'owned', '2026-01-01T00:00:00.000Z')];
    const traffic = Array.from({ length: 120 }, (_, i) => run(`traffic-${i}`, 'traffic', '2026-02-01T00:00:00.000Z'));
    const name = 'Owned browser fixture';
    await page.route(/\/api\/workflows\/recordings\/workflows(?:\?.*)?$/, (route) =>
      route.fulfill({
        json: {
          workflows: [
            {
              workflowId: 'owned',
              project: project('owned', name),
              totalRuns: 1,
              failedRuns: status === 'failed' ? 1 : 0,
              suspiciousRuns: 0,
            },
            {
              workflowId: 'traffic',
              project: project('traffic', `${name} traffic`),
              totalRuns: traffic.length,
              failedRuns: status === 'failed' ? traffic.length : 0,
              suspiciousRuns: 0,
            },
          ],
          totals: { totalRuns: 121, failedRuns: status === 'failed' ? 121 : 0, suspiciousRuns: 0 },
        },
      }),
    );
    const requests: string[] = [];
    await page.route(/\/api\/workflows\/recordings\/(?:workflows\/owned\/)?runs\?/, (route) => {
      const url = new URL(route.request().url());
      requests.push(url.pathname);
      const scoped = url.pathname.includes('/workflows/owned/');
      const rows = scoped ? owned : [...traffic, ...owned];
      const pageSize = Number(url.searchParams.get('pageSize') ?? '20');
      return route.fulfill({
        json: {
          workflowId: scoped ? 'owned' : '',
          page: 1,
          pageSize,
          totalRuns: rows.length,
          totalRunsExact: true,
          hasMore: rows.length > pageSize,
          statusFilter: 'all',
          runs: rows.slice(0, pageSize),
        },
      });
    });
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await waitForDashboardReady(page);
    await page.getByRole('button', { name: 'Run recordings', exact: true }).click();
    const modal = page.getByTestId('run-recordings-modal');
    await expect(modal.locator('[data-recording-id="traffic-0"]')).toBeVisible();
    await expect(modal.locator('[data-recording-id="owned-recording"]')).toHaveCount(0);
    await selectHaBrowserRecordingWorkflow(page, name, expect);
    await expect(modal.locator('[data-recording-id="owned-recording"]')).toBeVisible();
    await expect(modal.locator('[data-recording-id="traffic-0"]')).toHaveCount(0);
    expect(requests).toContain('/api/workflows/recordings/workflows/owned/runs');
  });
}

test('reusable browser startup uses the real key login and a cookie-protected dashboard', async () => {
  test.setTimeout(90_000);
  const fixture = await startOAuthHttpFixture(undefined, { uiAuthMode: 'key' });
  const owned = new Set<Browser>();
  let assets: Awaited<ReturnType<typeof listenTestServer>> | undefined;
  let navigations = 0;
  const prepare = async (browser: Browser) => {
    owned.add(browser);
    const newContext = browser.newContext.bind(browser);
    browser.newContext = async (options) => {
      const context = await newContext(options);
      await mockHostedEditorBootstrap(context);
      await context.route('**/api/workflows/tree', (route) =>
        route.fulfill({
          json: { root: '/workflows', folders: [], projects: [], sync: { epoch: 'browser-auth', revision: 0 } },
        }),
      );
      // Only data responses and asset delivery are substituted. Login, cookie
      // issuance and the authorization decision use the real API handler.
      await context.route(
        (url) => url.origin === fixture.baseUrl && !url.pathname.startsWith('/api/'),
        async (route) => {
          const url = new URL(route.request().url());
          if (url.pathname.startsWith('/__rivet_auth') || url.pathname.startsWith('/ui-auth')) return route.continue();
          if (route.request().isNavigationRequest()) {
            navigations++;
            const check = await context.request.get(`${fixture.baseUrl}/ui-auth/check`);
            if (check.status() !== 204) {
              const prompt = await context.request.get(`${fixture.baseUrl}/ui-auth/prompt`);
              return route.fulfill({ response: prompt });
            }
          }
          const response = await context.request.get(new URL(url.pathname + url.search, assets!.baseUrl).href);
          await route.fulfill({ response });
        },
      );
      return context;
    };
    return browser;
  };
  const launcher = {
    launch: async (options: Parameters<typeof chromium.launch>[0]) => prepare(await chromium.launch(options)),
    connect: async (endpoint: string, options: Parameters<typeof chromium.connect>[1]) =>
      prepare(await chromium.connect(endpoint, options)),
  };
  const gate = Object.create(ReusableProviderGate.prototype);
  gate.config = { baseUrl: fixture.baseUrl };
  gate.secrets = { rivetKey: 'oauth-fixture-key' };
  const startupReports: string[] = [];
  gate.artifact = async (_name: string, contents: string) => {
    startupReports.push(contents);
  };
  let writes = 0;
  gate.requestWorkflow = async () => {
    writes++;
    throw Error('Startup must finish before fixture writes');
  };
  try {
    const frontend = await productionServer({ root: fileURLToPath(new URL('../dist/', import.meta.url)) });
    assets = await listenTestServer(frontend.server);
    const anonymousBrowser = await launchHaBrowser(launcher);
    const anonymous = await anonymousBrowser.newPage();
    await anonymous.goto(fixture.baseUrl);
    await expect(anonymous.locator('#gate-key')).toBeVisible();
    await anonymousBrowser.close();

    const startupResponses: string[] = [];
    const session = await openHaBrowserSession(launcher, {
      gate,
      timeoutMs: 30_000,
      pageListeners: {
        response: (response: import('@playwright/test').Response) => startupResponses.push(response.url()),
      },
    });
    expect(startupResponses).toContain(fixture.baseUrl + '/');
    expect(startupResponses.some((url) => new URL(url).pathname.startsWith('/__rivet_web/'))).toBe(true);
    await expect(session.page.getByRole('button', { name: 'Run recordings', exact: true })).toBeVisible();
    await expect(session.page.getByRole('button', { name: 'Run statistics', exact: true })).toBeVisible();
    expect((await session.context.cookies(fixture.baseUrl)).some((cookie) => cookie.name === 'rivet_ui_token')).toBe(
      true,
    );
    await session.close();
    await session.settleDeadline();
    expect(navigations).toBeGreaterThanOrEqual(2);
    expect(writes).toBe(0);

    gate.secrets.rivetKey = 'wrong-key';
    await expect(
      startHaBrowserProbe(gate, fixture.baseUrl, fileURLToPath(new URL('../../../', import.meta.url))),
    ).rejects.toThrow('HTTP 401');
    expect(JSON.parse(startupReports.at(-1)!).authentication.status).toBe(401);
    expect(startupReports.join('')).not.toContain('wrong-key');
    expect(writes).toBe(0);
  } finally {
    await settleHaProbeResources(
      [...owned].map((browser) => () => browser.close()),
      [() => assets?.close(), () => fixture.close()],
    );
  }
});
