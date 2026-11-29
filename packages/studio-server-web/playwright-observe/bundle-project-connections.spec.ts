import { expect, test, type Locator } from '@playwright/test';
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
            projects: projects.filter((item) => item.bundleId),
          },
        ],
        projects: projects.filter((item) => !item.bundleId),
      },
    }),
  );
  let reads = 0;
  await page.route('**/api/workflows/projects/reference-overview', (route) => {
    reads++;
    return route.fulfill({
      json: {
        complete: true,
        publicationsComplete: true,
        bundles: [],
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
  let failWorker = true;
  await page.route('**/*elk-worker*', (route) => (failWorker ? route.abort() : route.continue()));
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
  failWorker = false;
  await modal.getByRole('button', { name: 'Retry', exact: true }).click();
  const map = modal.getByRole('group', { name: 'Project connections map', exact: true });
  const members = map.getByRole('region', { name: 'Bundle projects', exact: true });
  const external = map.getByRole('region', { name: 'External projects', exact: true });
  await expect(members.getByRole('button')).toHaveCount(7);
  await expect(external.getByRole('button')).toHaveCount(2);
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
  await expect(modal.locator('.connections-scroll svg path[marker-end]')).toHaveCount(21);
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
  await openMap();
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
