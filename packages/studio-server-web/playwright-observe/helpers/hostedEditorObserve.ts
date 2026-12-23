import { expect, type Locator, type Page, type Request, type TestInfo } from '@playwright/test';
import type { EvaluationLibrary } from '@valerypopoff/rivet2-evaluations';
import { seedHostedEditorProject, type SeedHostedEditorProjectOptions } from './hostedEditorStorage';

type ActiveElementDescriptor = {
  tag: string | null;
  className: string | null;
};

type Point = {
  x: number;
  y: number;
};

/** Open details/actions for a named project or the currently selected editable row. */
export async function openProjectContextMenu(page: Page, projectName?: string) {
  const menu = page.locator('.workflow-project-context-menu-with-summary');
  if (await menu.isVisible()) {
    if (!projectName || (await menu.getAttribute('aria-label')) === `Actions for ${projectName}`) return menu;
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
  }
  const rows = page.locator('.workflow-library-panel .project-row');
  const row = projectName
    ? rows.filter({ has: page.getByText(projectName, { exact: true }) })
    : page.locator('.workflow-library-panel .project-row.active:not([data-comparison-role="older"])').first();
  await expect(row).toBeVisible();
  const box = (await row.boundingBox())!;
  await row.click({ button: 'right', position: { x: box.width - 2, y: box.height / 2 } });
  await expect(menu).toBeVisible();
  return menu;
}

/** Open the bundle-only submenu when the current folder menu provides it. */
export async function openBundleActions(page: Page): Promise<void> {
  const trigger = page.getByRole('menuitem', { name: 'Bundle actions', exact: true });
  if (await trigger.count()) {
    await trigger.hover();
    await expect(page.getByRole('menu', { name: 'Bundle actions', exact: true })).toBeVisible();
  }
}

export async function authenticateIfNeeded(page: Page) {
  const gateInput = page.locator('#gate-key');
  if ((await gateInput.count()) === 0) {
    return;
  }

  const sharedKey = process.env.RIVET_KEY ?? '';
  expect(sharedKey, 'RIVET_KEY must be available when the UI gate is enabled').not.toBe('');

  await gateInput.fill(sharedKey);
  await Promise.all([page.waitForLoadState('domcontentloaded'), page.locator('button[type="submit"]').click()]);
}

/**
 * Makes editor-only browser observations independent of an ambient Studio
 * Server API. These tests seed their project state in browser storage, but
 * the hosted shell still initializes its configuration and shared evaluation
 * library before it can mount the editor.
 */
export async function mockHostedEditorBootstrap(
  page: Pick<Page, 'route'>,
  options: { workflowEvents?: boolean; evaluationLibrary?: EvaluationLibrary } = {},
): Promise<void> {
  // Isolated editor fixtures have no ambient server credentials. Avoid sending
  // optional provider lookups to a local API (or flooding CI's proxy logs).
  // A scenario can install its own more-specific route after this default.
  await page.route('**/api/config/env/*', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    await route.fulfill({ json: { value: null } });
  });
  await page.route('**/api/config', async (route) => {
    if (route.request().method() !== 'GET') {
      await route.fallback();
      return;
    }
    await route.fulfill({
      json: {
        executorWsUrl: 'ws://127.0.0.1:8081/ws/executor/internal',
        remoteDebuggerDefaultWs: 'ws://127.0.0.1:8081/ws/latest-debugger',
        publishedWorkflowsBasePath: '/workflows',
        latestWorkflowsBasePath: '/workflows-latest',
        publishedAppsBasePath: '/apps',
        latestAppsBasePath: '/apps-latest',
        webAppsAuthMode: 'ui-gate',
        workflowEvents: options.workflowEvents,
      },
    });
  });
  await page.route('**/api/workflows/evaluation-runs/library', async (route) => {
    if (route.request().method() !== 'GET') {
      await route.fallback();
      return;
    }
    await route.fulfill({
      json: {
        revision: 0,
        resourceVersions: {
          suites: Object.fromEntries((options.evaluationLibrary?.data.suites ?? []).map(({ id }) => [id, 'v1'])),
          datasets: Object.fromEntries((options.evaluationLibrary?.datasets ?? []).map(({ id }) => [id, 'v1'])),
        },
        library: options.evaluationLibrary ?? {
          version: 1,
          data: { version: 1, suites: [], baselines: [] },
          datasets: [],
          migratedLegacyProjectIds: [],
        },
      },
    });
  });
}

export const localStorageSettings = {
  storageMode: 'managed',
  artifactsHostPath: '../',
  databaseMode: 'managed',
  databaseSslMode: 'disable',
  databaseConnectionStringConfigured: true,
  storageUrl: '',
  objectStorageBucket: 'rivet',
  objectStorageEndpoint: 'http://minio:9000',
  objectStorageRegion: 'us-east-1',
  objectStoragePrefix: 'workflows/',
  objectStorageForcePathStyle: true,
  deploymentManaged: true,
  storageAccessKeyId: 'fixture-public-id',
  storageAccessKeyConfigured: true,
  updatedAt: null as string | null,
  source: 'default',
};

/** Dashboard-only tests use the real shell with an empty tree and a lightweight editor handshake.
 * Register scenario-specific API routes afterwards so unexpected requests never reach a local server.
 */
export async function mockDashboardShell(page: Page) {
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    (route) => route.fulfill({ status: 503, json: { error: 'Unconfigured dashboard fixture route' } }),
  );
  await mockHostedEditorBootstrap(page);
  await page.route('**/api/workflows/tree', (route) =>
    route.fulfill({
      json: { root: '/workflows', sync: { epoch: 'dashboard-fixture', revision: 0 }, folders: [], projects: [] },
    }),
  );
  await page.route(
    (url) => url.pathname === '/' && url.searchParams.has('editor'),
    (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: `<script>
        window.__rivetEditorBootstrapState = 'ready';
        window.onload = () => parent.postMessage({ type: 'editor-ready', editorInstanceId: 'fixture-editor' }, location.origin);
      </script>`,
      }),
  );
}

/** Most feature fixtures use the full action menu; compact-menu checks opt out. */
export async function waitForDashboardReady(page: Page, options: { expandActions?: boolean } = {}) {
  await page.locator('.dashboard-app-loading').waitFor({ state: 'hidden', timeout: 180_000 });
  const bootstrapFailure = page.getByRole('heading', { name: 'Rivet could not finish loading', exact: true });
  await page.locator('.workflow-library-panel').or(bootstrapFailure).first().waitFor({
    state: 'visible',
    timeout: 180_000,
  });
  if (await bootstrapFailure.isVisible()) {
    throw new Error('Rivet frontend bootstrap failed before the dashboard was ready');
  }
  if (options.expandActions !== false) {
    const more = page.getByRole('button', { name: 'Show all actions', exact: true });
    if (await more.isVisible()) await more.click();
  }
}

/** One transport-only recovery before an isolated fixture starts its scenario. */
export async function openHostedDashboardFixture(page: Page): Promise<void> {
  let interruptedScript = false;
  const onRequestFailed = (request: Request) => {
    if (
      request.frame() === page.mainFrame() &&
      request.resourceType() === 'script' &&
      new URL(request.url()).origin === new URL(page.url()).origin &&
      ['net::ERR_NETWORK_CHANGED', 'net::ERR_CONNECTION_RESET'].includes(request.failure()?.errorText ?? '')
    ) {
      interruptedScript = true;
    }
  };
  page.on('requestfailed', onRequestFailed);
  try {
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    try {
      await waitForDashboardReady(page);
    } catch (error) {
      const bootstrapFailure = page.getByRole('heading', { name: 'Rivet could not finish loading', exact: true });
      if (!interruptedScript || !(await bootstrapFailure.isVisible())) throw error;
      console.warn('Fixture startup: reloading once after an interrupted main-frame script request');
      await page.reload({ waitUntil: 'domcontentloaded' });
      await waitForDashboardReady(page);
    }
  } finally {
    page.off('requestfailed', onRequestFailed);
  }
}

export async function openNodeTestProject(
  page: Page,
  name: string,
  nodes: unknown[] = [],
  options: {
    workflowEvents?: boolean;
    evaluationLibrary?: EvaluationLibrary;
    connections?: unknown[];
    extraGraphs?: SeedHostedEditorProjectOptions['extraGraphs'];
  } = {},
) {
  const projectId = name + '-project';
  const fileName = name + '.rivet-project';
  const projectPath = '/workflows/' + fileName;
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    (route) => route.fulfill({ status: 404, json: { error: 'Isolated editor fixture' } }),
  );
  await mockHostedEditorBootstrap(page, options);
  // Run project resolves the seeded tab against the dashboard tree.
  await page.route('**/api/workflows/tree', (route) =>
    route.fulfill({
      json: {
        root: '/workflows',
        sync: { epoch: name, revision: 0 },
        folders: [],
        projects: [
          {
            id: projectId,
            name,
            fileName,
            relativePath: fileName,
            absolutePath: projectPath,
            updatedAt: '2026-09-15T00:00:00.000Z',
            settings: { status: 'unpublished', endpointName: '', lastPublishedAt: null, publishedWebApps: [] },
          },
        ],
      },
    }),
  );
  await seedHostedEditorProject(page, {
    graph: { nodes, connections: options.connections },
    extraGraphs: options.extraGraphs,
    graphId: name + '-graph',
    loaded: true,
    projectId,
    projectPath,
    title: name,
  });
  await openHostedDashboardFixture(page);
  const editor = page.frameLocator('iframe.dashboard-editor-frame');
  await expect(editor.locator('.node-canvas')).toBeVisible();
  return editor;
}

export async function describeActiveElement(page: Page): Promise<ActiveElementDescriptor> {
  return page.evaluate(() => {
    const activeElement = document.activeElement;
    if (!(activeElement instanceof HTMLElement)) {
      return {
        tag: activeElement?.tagName ?? null,
        className: null,
      };
    }

    return {
      tag: activeElement.tagName,
      className: activeElement.className || '',
    };
  });
}

export async function waitForFocusTag(page: Page, expectedTag: string, label: string) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const descriptor = await describeActiveElement(page);
    if (descriptor.tag === expectedTag) {
      return descriptor;
    }

    await page.waitForTimeout(100);
  }

  throw new Error(`${label}: focus did not settle on ${expectedTag}`);
}

async function waitForNodeCountChange(
  nodes: Locator,
  previousCount: number,
  label: string,
  direction: 'increase' | 'decrease',
) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const currentCount = await nodes.count();
    const changed = direction === 'increase' ? currentCount > previousCount : currentCount < previousCount;

    if (changed) {
      return currentCount;
    }

    await nodes.page().waitForTimeout(250);
  }

  throw new Error(`${label}: node count did not ${direction} from ${previousCount}`);
}

export async function waitForNodeCountIncrease(nodes: Locator, previousCount: number, label: string) {
  return waitForNodeCountChange(nodes, previousCount, label, 'increase');
}

export async function waitForNodeCountDecrease(nodes: Locator, previousCount: number, label: string) {
  return waitForNodeCountChange(nodes, previousCount, label, 'decrease');
}

export async function getVisibleNodeCenters(
  nodes: Locator,
  minVisibleX: number,
  maxVisibleX: number,
  maxVisibleY: number,
) {
  const centers: Point[] = [];
  const count = await nodes.count();

  for (let index = 0; index < count; index += 1) {
    const box = await nodes.nth(index).boundingBox();
    if (!box) {
      continue;
    }

    const centerX = box.x + box.width / 2;
    const centerY = box.y + box.height / 2;
    if (centerX <= minVisibleX || centerX >= maxVisibleX - 20 || centerY >= maxVisibleY - 20) {
      continue;
    }

    centers.push({ x: centerX, y: centerY });
  }

  return centers;
}

export async function findBlankCanvasPoint(
  canvas: Locator,
  nodes: Locator,
  minVisibleX: number,
  maxVisibleX: number,
  maxVisibleY: number,
) {
  const canvasBox = await canvas.boundingBox();
  if (!canvasBox) {
    return null;
  }

  const nodeBoxes = [];
  const count = await nodes.count();
  for (let index = 0; index < count; index += 1) {
    const box = await nodes.nth(index).boundingBox();
    if (box) {
      nodeBoxes.push(box);
    }
  }

  for (let y = canvasBox.y + 30; y < Math.min(canvasBox.y + canvasBox.height - 30, maxVisibleY - 20); y += 40) {
    for (
      let x = Math.max(canvasBox.x + 30, minVisibleX + 20);
      x < Math.min(canvasBox.x + canvasBox.width - 30, maxVisibleX - 20);
      x += 40
    ) {
      const overlapsNode = nodeBoxes.some(
        (box) => x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height,
      );

      if (!overlapsNode) {
        return { x, y };
      }
    }
  }

  return null;
}

export async function panGraphCanvas(page: Page): Promise<string> {
  const editor = page.frameLocator('iframe.dashboard-editor-frame');
  const canvas = editor.locator('.node-canvas');
  const contents = editor.locator('.canvas-node-contents');
  await expect(canvas).toBeVisible();
  const initialTransform = await contents.evaluate((element) => (element as HTMLElement).style.transform);
  const box = await canvas.boundingBox();
  expect(box).not.toBeNull();

  // Floating controls can cover an otherwise blank-looking canvas corner.
  // Pick an actual pan surface instead of sending a drag through their overlay.
  const offset = await canvas.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    for (const [dx, dy] of [
      [160, rect.height - 160],
      [rect.width - 160, rect.height - 160],
      [160, 160],
    ]) {
      const target = element.ownerDocument.elementFromPoint(rect.left + dx!, rect.top + dy!);
      if (
        target &&
        !target.closest('.node') &&
        ['node-canvas', 'canvas-contents', 'nodes', 'wire-hit-area'].some((name) => target.classList.contains(name))
      )
        return { x: dx!, y: dy! };
    }
    return null;
  });
  expect(offset, 'An unobstructed canvas pan surface').not.toBeNull();
  const start = { x: box!.x + offset!.x, y: box!.y + offset!.y };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  try {
    await expect(canvas).toHaveClass(/dragging-canvas/);
    await page.mouse.move(start.x - 180, start.y - 120, { steps: 4 });
  } finally {
    await page.mouse.up();
  }

  await expect
    .poll(() => contents.evaluate((element) => (element as HTMLElement).style.transform))
    .not.toBe(initialTransform);
  return contents.evaluate((element) => (element as HTMLElement).style.transform);
}

export async function saveStepScreenshot(page: Page, testInfo: TestInfo, name: string) {
  await page.screenshot({
    path: testInfo.outputPath(name),
    fullPage: true,
  });
}
