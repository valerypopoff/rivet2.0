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

test('bundle project connections shows the full neighborhood and opens a selected project', async ({
  page,
}, testInfo) => {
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
  const trackers = createProjectSettingsRouteTrackers();
  await installProjectSettingsRoutes(page, projects, trackers);
  await installConnectionTree(page, projects);
  let reads = 0;
  await page.route('**/api/workflows/projects/reference-overview', (route) => {
    reads++;
    return route.fulfill({
      json: {
        complete: true,
        publicationsComplete: true,
        bundles: [{ bundleId: 'pipeline', count: 2, complete: true }],
        endpoints: projects
          .filter((item) => item.settings.status !== 'unpublished')
          .map((item) => ({ projectId: item.id, coverage: 'complete', dependencies: [] })),
        savedProjects: projects.map((item) => ({
          projectId: item.id,
          revisionId: item.revisionId,
          complete: true,
          projects: (targets[item.id] ?? []).map((id) => ({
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

test('reference recovery keeps the known map, locates failures, caches direct facts and cancels on close', async ({
  page,
}) => {
  const projects = [
    project('root', 'Root', 'published', true),
    project('target', 'Target', 'unpublished', true),
    project('broken', 'Broken library', 'unpublished'),
  ];
  await installProjectSettingsRoutes(page, projects, createProjectSettingsRouteTrackers());
  await installConnectionTree(page, projects);
  let available = true;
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
          complete: p.id !== 'broken',
          projects:
            p.id === 'root' ? [{ projectId: 'target', name: 'Target', relativePath: projects[1]!.relativePath }] : [],
        })),
      },
    });
  });
  let attempts = 0;
  const gates: Array<() => void> = [];
  await page.route('**/api/workflows/projects/reference-recovery', async (route) => {
    attempts++;
    const attempt = attempts;
    if (attempt === 2)
      return route.fulfill({
        json: {
          scope: route.request().postDataJSON(),
          status: 'cooldown',
          sources: [],
          repaired: 0,
          retryAfterSeconds: 60,
        },
      });
    if (attempt === 3)
      return route.fulfill({
        json: {
          scope: route.request().postDataJSON(),
          status: 'partial',
          repaired: 0,
          sources: [
            {
              projectId: 'broken',
              revisionId: 'revision-1',
              role: 'saved',
              analysisVersion: 1,
              targets: [],
              complete: false,
              truncated: false,
              issues: [{ code: 'work-limit', component: 'artifact' }],
            },
          ],
        },
      });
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
              targets: attempt === 1 ? ['root'] : ['target'],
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
    await expect(modal.locator('[data-project-node]')).toHaveCount(2);
    const readsBefore = overviewReads;
    failOverview = true;
    gates[0]!();
    await expect.poll(() => overviewReads).toBeGreaterThan(readsBefore);
    await expect(modal.locator('[data-project-node]')).toHaveCount(3);
    await expect(modal.locator('[data-connection-from="root"][data-connection-to="target"]')).toHaveCount(1);
    failOverview = false;
    await modal.getByRole('button', { name: 'Refresh reference metadata', exact: true }).click();
    await expect(modal.getByRole('button', { name: 'Check again', exact: true })).toBeVisible();
    expect(attempts).toBe(1, 'A failed metadata refresh must not repeat the artifact request');
    await modal.getByRole('button', { name: 'Check again', exact: true }).click();
    await expect(modal.getByText('Reference checking is busy. Check again later.', { exact: true })).toBeVisible();
    await expect(modal.locator('[data-project-node]')).toHaveCount(3);
    await expect(modal.locator('[data-connection-from="broken"][data-connection-to="root"]')).toHaveCount(1);
    await modal.locator('summary').filter({ hasText: 'Reference details' }).click();
    await expect(modal.getByRole('region', { name: 'Reference diagnostics' })).toContainText(
      'streaming/Extract / Code - extract',
    );
    await expect(modal.getByRole('region', { name: 'Reference diagnostics' })).toContainText(
      'missing this library definition',
    );
    await expect(modal.locator('[data-connection-from="broken"][data-connection-to="root"]')).toHaveCount(1);
    await modal.getByRole('button', { name: 'Check again', exact: true }).click();
    await expect(modal.getByRole('region', { name: 'Reference diagnostics' })).toContainText(
      'deferred by a work limit',
    );
    await expect(modal.locator('[data-connection-from="broken"][data-connection-to="root"]')).toHaveCount(1);
    await modal.getByRole('button', { name: 'Close project connections', exact: true }).click();
    await expect(modal).toBeHidden();
    await open();
    await expect(modal.locator('[data-project-node]')).toHaveCount(3);
    expect(attempts).toBe(3, 'Reopening reuses revision-bound diagnostics without an automatic retry');
    await modal.getByRole('button', { name: 'Check again', exact: true }).click();
    await expect.poll(() => attempts).toBe(4);
    const cancelled = page.waitForEvent('requestfailed', (request) =>
      request.url().endsWith('/projects/reference-recovery'),
    );
    await modal.getByRole('button', { name: 'Close project connections', exact: true }).click();
    await cancelled;
    gates[1]!();
    await expect(modal).toBeHidden();
    await open();
    await expect(modal.locator('[data-connection-from="broken"][data-connection-to="root"]')).toHaveCount(1);
    await expect(modal.locator('[data-connection-from="broken"][data-connection-to="target"]')).toHaveCount(0);
    await modal.getByRole('button', { name: 'Close project connections', exact: true }).click();
    available = false;
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForDashboardReady(page);
    await open();
    await expect(modal).toContainText('Automatic inspection requires an available separate control service.');
    await expect(modal.getByRole('button', { name: 'Check again', exact: true })).toHaveCount(0);
    expect(attempts).toBe(4);
  } finally {
    for (const release of gates) release();
  }
});
