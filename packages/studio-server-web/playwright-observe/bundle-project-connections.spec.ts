import { expect, test, type Locator, type Page } from '@playwright/test';
import type { WorkflowProjectItem, WorkflowProjectStatus } from '../../studio-server-shared/workflow-types';
import { authenticateIfNeeded, openBundleActions, waitForDashboardReady } from './helpers/hostedEditorObserve';
import { createProjectSettingsRouteTrackers, installProjectSettingsRoutes } from './helpers/projectSettingsObserve';

function project(id: string, name: string, status: WorkflowProjectStatus, member = false): WorkflowProjectItem {
  const fileName = `${id === 'llm' ? 'Общие библиотеки — 共有ライブラリ。Shared workflow library with a long descriptive name and configuration details' : id}.rivet-project`;
  const relativePath = `${member ? 'Pipeline/' : ''}${fileName}`;
  return {
    id,
    projectMetadataId: id,
    name,
    fileName,
    relativePath,
    absolutePath: `/managed/workflows/${relativePath}`,
    // Match the shared load fixture's first response so opening does not simulate a stale revision.
    revisionId: 'revision-1',
    updatedAt: '',
    bundleId: member ? 'pipeline' : null,
    settings: {
      status,
      endpointName: id,
      lastPublishedAt: status === 'unpublished' ? null : '2026-11-01T00:00:00Z',
      publishedWebApps: [],
    },
  };
}

function arrowGeometry(arrow: Locator) {
  return arrow.evaluate((element) => {
    const path = element as SVGPathElement;
    const markerId = path.getAttribute('marker-end')!.match(/#([^)]*)/)![1]!;
    const marker = path.ownerSVGElement!.querySelector<SVGMarkerElement>(`#${markerId}`)!;
    const stroke = parseFloat(getComputedStyle(path).strokeWidth);
    const scale = marker.getAttribute('markerUnits') === 'userSpaceOnUse' ? 1 : stroke;
    return {
      width: marker.markerWidth.baseVal.value * scale,
      height: marker.markerHeight.baseVal.value * scale,
      stroke,
    };
  });
}

function connectionMapGeometry(modal: Locator) {
  return modal.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    const scroll = element.querySelector('.connections-scroll');
    // A fresh overview can start another ELK layout after the map was visible.
    // Keep that incomplete sample distinct from a measured zero overflow.
    if (!scroll) return null;
    return {
      width: bounds.width,
      left: bounds.left,
      right: bounds.right,
      viewport: window.innerWidth,
      overflow: scroll.scrollWidth - scroll.clientWidth,
      pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
}

test('connection map geometry treats pending layout as unavailable', async ({ page }) => {
  await page.setContent(
    '<div data-testid="bundle-project-connections-modal" style="width:300px"><p>Arranging project connections…</p></div>',
  );
  const modal = page.getByTestId('bundle-project-connections-modal');
  expect(await connectionMapGeometry(modal)).toBeNull();
  await modal.evaluate((element) => {
    element.innerHTML =
      '<div class="connections-scroll" style="width:300px;overflow:auto"><div style="width:600px;height:20px"></div></div>';
  });
  expect((await connectionMapGeometry(modal))?.overflow).toBe(300);
  await modal.evaluate((element) => {
    element.innerHTML = '<p>Arranging project connections…</p>';
  });
  expect(await connectionMapGeometry(modal)).toBeNull();
});

async function installConnectionTree(page: Page, projects: WorkflowProjectItem[]) {
  await page.route('**/api/workflows/tree', (route) =>
    route.fulfill({
      json: {
        root: '/managed/workflows',
        sync: { epoch: 'connections', revision: 0 },
        capabilities: { explicitBundles: true },
        folders: [
          {
            id: 'Pipeline',
            name: 'Pipeline',
            bundleId: 'pipeline',
            relativePath: 'Pipeline',
            absolutePath: '/managed/workflows/Pipeline',
            updatedAt: '',
            folders: [],
            projects: projects.filter((p) => p.bundleId),
          },
        ],
        projects: projects.filter((p) => !p.bundleId),
      },
    }),
  );
}

test('bundle project connections shows only dependencies and opens a selected project', async ({ page }, testInfo) => {
  const projects = [
    project('root', '01 Orchestrator', 'published', true),
    project('story', '02 Story Beat Generation', 'unpublished', true),
    project('logic', '03 Logic Evaluation', 'unpublished', true),
    project('context', '04 Context and Memory', 'unpublished', true),
    project('response', '05 Response and Localization', 'unpublished', true),
    project('config', '06 Configuration and Contracts', 'unpublished', true),
    project('integrations', '07 Integrations and Pregeneration', 'unpublished', true),
    project('ai', '_DecisionAiProfilesChain', 'unpublished_changes'),
    project('llm', '_LLMProfilesChain with a long project name', 'unpublished'),
    project('consumer', 'Unrelated consumer', 'unpublished'),
    project('consumer-dependency', 'Consumers own dependency', 'unpublished'),
    project('incoming', 'Incoming bundle consumer', 'unpublished'),
    project('unrelated', 'Unrelated project', 'unpublished'),
  ];
  const llm = projects.find((item) => item.id === 'llm')!;
  const targets: Record<string, string[]> = {
    root: ['story', 'response', 'config', 'llm'],
    story: ['logic', 'context', 'config', 'llm'],
    logic: ['context', 'config', 'llm'],
    context: ['config', 'integrations', 'ai', 'llm'],
    response: ['logic', 'context', 'config', 'llm'],
    config: ['integrations'],
    integrations: ['config'],
  };
  const unrelatedTargets: Record<string, string[]> = {
    consumer: ['llm', 'consumer-dependency'],
    incoming: ['root'],
  };
  const trackers = createProjectSettingsRouteTrackers();
  await installProjectSettingsRoutes(page, projects, trackers);
  await installConnectionTree(page, projects);
  let reads = 0;
  let recoveryReads = 0;
  await page.route('**/api/workflows/projects/reference-recovery', (route) => {
    recoveryReads++;
    return route.fulfill({ status: 503, json: { error: 'Unexpected inspection of unrelated projects' } });
  });
  await page.route('**/api/workflows/projects/reference-overview', (route) => {
    reads++;
    return route.fulfill({
      json: {
        complete: true,
        publicationsComplete: true,
        referenceRecovery: { protocol: 1, available: true },
        bundles: [{ bundleId: 'pipeline', count: 2, complete: true }],
        endpoints: projects
          .filter((item) => item.settings.status !== 'unpublished')
          .map((item) => ({ projectId: item.id, coverage: 'complete', dependencies: [] })),
        savedProjects: projects.map((item) => ({
          projectId: item.id,
          revisionId: item.revisionId,
          complete: item.id !== 'consumer',
          projects: (targets[item.id] ?? unrelatedTargets[item.id] ?? []).map((id) => ({
            projectId: id,
            name: projects.find((candidate) => candidate.id === id)?.name ?? 'Missing dependency',
            relativePath: projects.find((candidate) => candidate.id === id)?.relativePath ?? null,
          })),
        })),
      },
    });
  });
  // Background overview refreshes must not recover the worker before Retry is clicked.
  await page.addInitScript(() => {
    document.addEventListener(
      'click',
      (event) => {
        const button = event.target instanceof Element ? event.target.closest('button') : null;
        if (
          button?.textContent?.trim() === 'Retry' &&
          button.closest('[data-testid="bundle-project-connections-modal"]')
        ) {
          document.documentElement.dataset.connectionWorkerReady = 'true';
        }
      },
      true,
    );
  });
  await page.route('**/*elk-worker*', async (route) => {
    // Vite's URL import boots the app; fail only the worker itself.
    if (new URL(route.request().url()).searchParams.has('url')) return route.continue();
    const ready = await page.evaluate(() => document.documentElement.dataset.connectionWorkerReady === 'true');
    return ready ? route.continue() : route.abort();
  });
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await authenticateIfNeeded(page);
  await waitForDashboardReady(page);
  const bundle = page.getByRole('button', { name: 'Expand Pipeline bundle', exact: true });
  const openMap = async () => {
    await bundle.click({ button: 'right' });
    await openBundleActions(page);
    await page.getByRole('menuitem', { name: 'Project connections', exact: true }).click();
  };
  await openMap();
  const modal = page.getByTestId('bundle-project-connections-modal');
  await expect(modal).toBeVisible();
  await expect(modal.getByRole('heading', { name: 'Pipeline: project connections', exact: true })).toBeVisible();
  await expect(modal).toHaveCSS('background-color', 'rgb(31, 31, 34)');
  const backdrop = page.getByTestId('bundle-project-connections-modal--blanket');
  await expect(backdrop).toHaveCSS('background-color', 'rgba(0, 0, 0, 0.56)');
  await expect(backdrop).toHaveCSS('backdrop-filter', 'blur(2px)');
  await expect(modal.getByRole('alert')).toContainText('Could not arrange project connections.');
  await modal.getByRole('button', { name: 'Retry', exact: true }).click();
  const map = modal.getByRole('group', { name: 'Project connections map', exact: true });
  const members = map.getByRole('region', { name: 'Bundle projects', exact: true });
  const external = map.getByRole('region', { name: 'External projects', exact: true });
  await expect(members.getByRole('button')).toHaveCount(7);
  await expect(external.getByRole('button')).toHaveCount(2);
  await expect(modal).toHaveCSS('width', '960px');
  const cardWidths = await map
    .locator('.connection-card')
    .evaluateAll((cards) =>
      Object.fromEntries(
        cards.map((card) => [card.getAttribute('data-project-node'), card.getBoundingClientRect().width]),
      ),
    );
  expect(cardWidths.root).toBeLessThan(180);
  expect(cardWidths.root).toBeLessThan(cardWidths.config!);
  expect(cardWidths.ai).toBeLessThan(cardWidths.llm!);
  expect(
    await map
      .locator('.connection-publication')
      .evaluateAll((labels) =>
        labels.every(
          (label) =>
            label.scrollWidth <= label.clientWidth + 1 &&
            label.getBoundingClientRect().right <=
              label.closest('.connection-card')!.getBoundingClientRect().right - 12,
        ),
      ),
  ).toBe(true);
  await expect(map.locator('.connection-card[title], .connection-card [title]')).toHaveCount(0);
  await expect(members.locator('.connection-card-path')).toHaveCount(0);
  const externalPath = external.locator('[data-project-node="llm"] .connection-card-path');
  await expect(externalPath).toHaveText(llm.relativePath.replace(/\.rivet-project$/, ''));
  await expect.poll(() => page.workers().filter((worker) => worker.url().includes('elk-worker')).length).toBe(1);
  const initialReads = reads;
  await expect(map.getByRole('button', { name: 'Open project Unrelated project', exact: true })).toHaveCount(0);
  for (const id of ['consumer', 'consumer-dependency', 'incoming'])
    await expect(map.locator(`[data-project-node="${id}"]`)).toHaveCount(0);
  await expect(modal.locator('.connections-notice')).toHaveCount(0);
  expect(recoveryReads).toBe(0, 'Incomplete incoming consumers do not trigger dependency inspection.');
  await expect(members.locator('[data-project-node="root"]')).toContainText('Published');
  await expect(members.locator('[data-project-node="story"]')).toContainText('Unpublished');
  await expect(external.locator('[data-project-node="ai"]')).toContainText('Unpublished changes');
  const arrows = modal.locator('.connections-scroll svg path[marker-end]');
  await expect(arrows).toHaveCount(21);
  expect(
    await arrows.evaluateAll((paths) =>
      paths
        .map((path) =>
          JSON.stringify([path.getAttribute('data-connection-from'), path.getAttribute('data-connection-to')]),
        )
        .sort(),
    ),
  ).toEqual(
    Object.entries(targets)
      .flatMap(([from, projects]) => projects.map((to) => JSON.stringify([from, to])))
      .sort(),
  );
  await modal.getByRole('heading', { name: 'Pipeline: project connections', exact: true }).hover();
  const arrow = modal.locator('[data-connection-from="root"][data-connection-to="story"]');
  const normalArrow = await arrowGeometry(arrow);
  await members.locator('[data-project-node="story"]').hover();
  await members.getByRole('button', { name: 'Open project 01 Orchestrator', exact: true }).focus();
  await expect(members.locator('[data-project-node="root"]')).toHaveClass(/active/);
  await expect(external.locator('[data-project-node="llm"]')).not.toHaveClass(/muted/);
  await expect(external.locator('[data-project-node="ai"]')).toHaveClass(/muted/);
  const highlightedArrow = await arrowGeometry(arrow);
  expect(highlightedArrow.stroke).toBeGreaterThan(normalArrow.stroke);
  expect(highlightedArrow.width).toBe(normalArrow.width);
  expect(highlightedArrow.height).toBe(normalArrow.height);
  await modal.getByRole('button', { name: 'Close project connections', exact: true }).focus();
  await modal.getByRole('button', { name: 'Close project connections', exact: true }).hover();
  await expect(modal.getByRole('textbox')).toHaveCount(0);
  const clusterBounds = await modal.locator('.connection-group').evaluateAll((groups) =>
    groups.map((group) => {
      const { x, y, width, height } = group.getBoundingClientRect();
      return { x, y, width, height };
    }),
  );
  const [a, b] = clusterBounds;
  expect(
    a!.x + a!.width <= b!.x || b!.x + b!.width <= a!.x || a!.y + a!.height <= b!.y || b!.y + b!.height <= a!.y,
  ).toBe(true);
  await modal.screenshot({ path: testInfo.outputPath('clustered-connections.png') });
  await page.keyboard.press('Escape');
  await expect(modal).toBeHidden();
  await expect(bundle).toBeFocused();
  await expect.poll(() => page.workers().filter((worker) => worker.url().includes('elk-worker')).length).toBe(0);
  const externalLink = page.getByRole('button', { name: '2 external references', exact: true });
  await externalLink.click();
  await expect(map.locator('[data-project-node]')).toHaveCount(9);
  await expect(page.getByTestId('workflow-reference-details-modal')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(externalLink).toBeFocused();
  await externalLink.click();
  await expect(map.locator('[data-project-node]')).toHaveCount(9);
  await page.setViewportSize({ width: 620, height: 720 });
  const body = modal.locator('[data-testid="bundle-project-connections-modal--body"]');
  expect(await body.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  expect(reads).toBe(initialReads, 'Opening the map reuses the accepted overview.');
  const scroll = modal.locator('.connections-scroll');
  expect(await scroll.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);
  const verticalPan = await scroll.evaluate((element) => {
    element.scrollTop = 0;
    const bounds = element.getBoundingClientRect();
    const point = { x: bounds.left + 20, y: bounds.top + 90 };
    const target = document.elementFromPoint(point.x, point.y);
    if (!target || !element.contains(target) || target.closest('button')) throw new Error('Expected empty map space');
    return point;
  });
  await page.mouse.move(verticalPan.x, verticalPan.y);
  await page.mouse.down();
  await expect(scroll).toHaveClass(/is-panning/);
  await page.mouse.move(verticalPan.x, verticalPan.y - 60, { steps: 5 });
  await page.mouse.up();
  await expect(scroll).not.toHaveClass(/is-panning/);
  await expect.poll(() => scroll.evaluate((element) => element.scrollTop)).toBeCloseTo(60, 0);
  await expect(modal).toBeVisible();
  const openLlm = external.getByRole('button', {
    name: `Open project ${llm.name}`,
    exact: true,
  });
  await openLlm.scrollIntoViewIfNeeded();
  // ELK's fractional positions can leave a subpixel outside the rounded scroll offset.
  await expect(openLlm).toBeInViewport({ ratio: 0.99 });
  const pathBounds = await externalPath.evaluate((element) => {
    const path = element.getBoundingClientRect(),
      card = element.closest('.connection-card')!.getBoundingClientRect();
    return {
      wraps: path.height > 14,
      fits: path.bottom <= card.bottom + 1 && element.scrollWidth <= element.clientWidth + 1,
    };
  });
  expect(pathBounds).toEqual({ wraps: true, fits: true });
  await modal.screenshot({ path: testInfo.outputPath('clustered-connections-narrow.png') });
  await openLlm.click();
  await expect(modal).toBeHidden();
  await expect.poll(() => trackers.projectLoadRequests.map((request) => request.path)).toContain(llm.absolutePath);
  await expect(page.frameLocator('iframe.dashboard-editor-frame').locator('.project-tree-header-title')).toHaveText(
    llm.name,
  );
});

test('wide connection maps grow the modal within the viewport and retain scrolling when capped', async ({
  page,
}, testInfo) => {
  const projects = [
    project('root', 'Root', 'unpublished', true),
    ...Array.from({ length: 8 }, (_, i) => project(`worker-${i}`, `Worker ${i + 1}`, 'unpublished', true)),
  ];
  await installProjectSettingsRoutes(page, projects, createProjectSettingsRouteTrackers());
  await installConnectionTree(page, projects);
  await page.route('**/api/workflows/projects/reference-overview', (route) =>
    route.fulfill({
      json: {
        complete: true,
        publicationsComplete: true,
        endpoints: [],
        bundles: [],
        savedProjects: projects.map((p) => ({
          projectId: p.id,
          revisionId: p.revisionId,
          complete: true,
          projects:
            p.id === 'root'
              ? projects.slice(1).map((target) => ({
                  projectId: target.id,
                  name: target.name,
                  relativePath: target.relativePath,
                }))
              : [],
        })),
      },
    }),
  );
  await page.setViewportSize({ width: 1920, height: 1000 });
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await authenticateIfNeeded(page);
  await waitForDashboardReady(page);
  await page.getByRole('button', { name: 'Expand Pipeline bundle', exact: true }).click({ button: 'right' });
  await openBundleActions(page);
  await page.getByRole('menuitem', { name: 'Project connections', exact: true }).click();
  const modal = page.getByTestId('bundle-project-connections-modal');
  const map = modal.getByRole('group', { name: 'Project connections map', exact: true });
  await expect(map.locator('[data-project-node]')).toHaveCount(9);
  const geometry = () => connectionMapGeometry(modal);
  await expect.poll(async () => (await geometry())?.width ?? 0).toBeGreaterThan(960);
  await expect.poll(async () => (await geometry())?.overflow ?? Infinity).toBeLessThanOrEqual(1);
  await modal.screenshot({ path: testInfo.outputPath('wide-connections.png') });
  for (const width of [1280, 620]) {
    await page.setViewportSize({ width, height: 900 });
    await expect
      .poll(async () => {
        const measured = await geometry();
        return (
          measured && {
            withinViewport: measured.left >= 15 && measured.right <= measured.viewport - 15,
            pageFits: measured.pageOverflow <= 1,
            mapScrolls: measured.overflow > 0,
          }
        );
      })
      .toEqual({ withinViewport: true, pageFits: true, mapScrolls: true });
    await expect(modal.getByRole('button', { name: 'Close project connections', exact: true })).toBeInViewport();
  }
  const horizontalPan = await map.evaluate((element) => {
    element.scrollLeft = 0;
    const bounds = element.getBoundingClientRect();
    const point = { x: bounds.left + 150, y: bounds.top + 20 };
    const target = document.elementFromPoint(point.x, point.y);
    if (!target || !element.contains(target) || target.closest('button')) throw new Error('Expected empty map space');
    return point;
  });
  await page.mouse.move(horizontalPan.x, horizontalPan.y);
  await page.mouse.down();
  await page.mouse.move(horizontalPan.x - 100, horizontalPan.y, { steps: 5 });
  await page.mouse.up();
  await expect.poll(() => map.evaluate((element) => element.scrollLeft)).toBeCloseTo(100, 0);
  await expect(map).not.toHaveClass(/is-panning/);
  await page.mouse.move(horizontalPan.x, horizontalPan.y);
  await page.mouse.down();
  await page.mouse.move(5, 5, { steps: 5 });
  await page.mouse.up();
  await expect(modal).toBeVisible();
  await expect(map).not.toHaveClass(/is-panning/);
  await page.setViewportSize({ width: 1920, height: 1000 });
  await expect.poll(async () => (await geometry())?.overflow ?? Infinity).toBeLessThanOrEqual(1);
  await page.keyboard.press('Escape');
  await expect(modal).toBeHidden();
});

test('automatic reference recovery keeps the map, caches direct facts and cancels without diagnostic controls', async ({
  page,
}) => {
  const projects = [
    project('root', 'Root', 'published', true),
    project('target', 'Target', 'unpublished', true),
    project('broken', 'Broken library', 'unpublished'),
    project('consumer', 'Unrelated consumer', 'unpublished'),
  ];
  await installProjectSettingsRoutes(page, projects, createProjectSettingsRouteTrackers());
  await installConnectionTree(page, projects);
  let available = true;
  let bundleIncomplete = false;
  let failOverview = false;
  let overviewReads = 0;
  await page.route('**/api/workflows/projects/reference-overview', (route) => {
    overviewReads++;
    if (failOverview) return route.fulfill({ status: 503, json: { error: 'temporary overview failure' } });
    return route.fulfill({
      json: {
        referenceRecovery: { protocol: 1, available, ...(!available ? { reason: 'separate-control-required' } : {}) },
        complete: true,
        publicationsComplete: true,
        endpoints: [{ projectId: 'root', rootRevisionId: 'published-root', coverage: 'complete', dependencies: [] }],
        bundles: [],
        savedProjects: projects.map((p) => ({
          projectId: p.id,
          revisionId: p.revisionId,
          complete: !['broken', 'consumer'].includes(p.id) && !(bundleIncomplete && p.id === 'root'),
          projects:
            p.id === 'root'
              ? [projects[1]!, projects[2]!].map((target) => ({
                  projectId: target.id,
                  name: target.name,
                  relativePath: target.relativePath,
                }))
              : p.id === 'broken'
                ? [
                    {
                      projectId: 'missing',
                      name: 'Known missing library',
                      relativePath: 'libraries/Known missing library.rivet-project',
                    },
                  ]
                : [],
        })),
      },
    });
  });
  let attempts = 0;
  const gates: Array<() => void> = [];
  await page.route('**/api/workflows/projects/reference-recovery', async (route) => {
    attempts++;
    const attempt = attempts;
    await new Promise<void>((resolve) => {
      gates.push(resolve);
    });
    await route
      .fulfill({
        json: {
          scope: route.request().postDataJSON(),
          status: 'partial',
          repaired: 0,
          remaining: 0,
          sources: [
            {
              projectId: 'broken',
              revisionId: 'revision-1',
              role: 'saved',
              analysisVersion: 1,
              targets: attempt === 1 ? ['root', 'missing'] : ['target', 'missing'],
              complete: false,
              truncated: false,
              issues: [
                {
                  code: 'missing-library-definition',
                  component: 'project-targets',
                  graphId: 'main',
                  graphName: 'streaming/Extract',
                  nodeId: 'code',
                  nodeTitle: 'Code - extract',
                },
              ],
            },
            {
              projectId: 'consumer',
              revisionId: 'revision-1',
              role: 'saved',
              analysisVersion: 1,
              targets: ['root'],
              complete: false,
              truncated: false,
              issues: [],
            },
          ],
        },
      })
      .catch(() => {});
  });
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await authenticateIfNeeded(page);
  await waitForDashboardReady(page);
  const bundle = page.getByRole('button', { name: 'Expand Pipeline bundle', exact: true });
  const open = async () => {
    await bundle.click({ button: 'right' });
    await openBundleActions(page);
    await page.getByRole('menuitem', { name: 'Project connections', exact: true }).click();
  };
  const modal = page.getByTestId('bundle-project-connections-modal');
  try {
    await open();
    await expect.poll(() => attempts).toBe(1);
    await expect(modal.getByText('Checking missing references…', { exact: true })).toBeVisible();
    await expect(
      modal.getByText(
        'References in 2 connected external projects could not be fully checked. Connections may be missing.',
        { exact: true },
      ),
    ).toBeVisible();
    await expect(modal.getByText(/incoming connections to this bundle/)).toHaveCount(0);
    await expect(modal.getByText('Reference details', { exact: true })).toHaveCount(0);
    await expect(modal.getByRole('button', { name: 'Check again', exact: true })).toHaveCount(0);
    await expect(modal.locator('[data-project-node]')).toHaveCount(4);
    const missing = modal.locator('[data-project-node="missing"]');
    await expect(missing).toContainText('Known missing library');
    await expect(missing).toBeDisabled();
    const readsBefore = overviewReads;
    failOverview = true;
    const map = modal.locator('.connections-scroll');
    const bounds = await map.boundingBox();
    expect(bounds).not.toBeNull();
    await page.mouse.move(bounds!.x + 20, bounds!.y + 20);
    await page.mouse.down();
    await expect(map).toHaveClass(/is-panning/);
    gates[0]!();
    await expect.poll(() => overviewReads).toBeGreaterThan(readsBefore);
    await expect(modal.locator('[data-project-node]')).toHaveCount(4);
    await expect(modal.locator('[data-connection-from="broken"][data-connection-to="root"]')).toHaveCount(1);
    await expect(map).not.toHaveClass(/is-panning/);
    await page.mouse.up();
    await expect(
      modal.getByText(
        'References in 2 connected external projects could not be fully checked. Connections may be missing.',
        { exact: true },
      ),
    ).toBeVisible();
    await expect(modal.getByText(/other project could not be fully checked/)).toHaveCount(0);
    await expect(modal.locator('[data-project-node="consumer"]')).toHaveCount(0);
    await expect(missing).toContainText('Known missing library');
    await expect(missing.locator('.connection-card-path')).toHaveText('libraries/Known missing library');
    await expect(missing).toBeDisabled();
    await expect(modal.locator('[data-connection-from="root"][data-connection-to="target"]')).toHaveCount(1);
    failOverview = false;
    await modal.getByRole('button', { name: 'Refresh reference metadata', exact: true }).click();
    await expect(modal.getByRole('button', { name: 'Refresh reference metadata', exact: true })).toHaveCount(0);
    expect(attempts).toBe(1, 'A failed metadata refresh must not repeat the artifact request');
    await expect(modal.getByText('Reference details', { exact: true })).toHaveCount(0);
    await expect(modal.getByRole('button', { name: 'Check again', exact: true })).toHaveCount(0);
    await expect(modal.locator('[data-connection-from="broken"][data-connection-to="root"]')).toHaveCount(1);
    await modal.getByRole('button', { name: 'Close project connections', exact: true }).click();
    await expect(modal).toBeHidden();
    await open();
    await expect(modal.locator('[data-project-node]')).toHaveCount(4);
    expect(attempts).toBe(1, 'Reopening reuses revision-bound facts without an automatic retry');
    await modal.getByRole('button', { name: 'Close project connections', exact: true }).click();
    // A fresh page has no cached pass, so its automatic request can be held at close.
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForDashboardReady(page);
    await open();
    await expect.poll(() => attempts).toBe(2);
    const cancelled = page.waitForEvent('requestfailed', (request) =>
      request.url().endsWith('/projects/reference-recovery'),
    );
    await modal.getByRole('button', { name: 'Close project connections', exact: true }).click();
    await cancelled;
    gates[1]!();
    await expect(modal).toBeHidden();
    available = false;
    bundleIncomplete = true;
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForDashboardReady(page);
    await open();
    await expect(
      modal.getByText(
        'References in 1 project in this bundle could not be fully checked. Connections may be missing.',
        {
          exact: true,
        },
      ),
    ).toBeVisible();
    await expect(modal).toContainText('Automatic inspection requires an available separate control service.');
    await expect(modal.getByRole('button', { name: 'Check again', exact: true })).toHaveCount(0);
    await expect(modal.getByText('Reference details', { exact: true })).toHaveCount(0);
    await expect(modal.locator('[data-connection-from="broken"][data-connection-to="target"]')).toHaveCount(0);
    expect(attempts).toBe(2);
  } finally {
    for (const release of gates) release();
  }
});
