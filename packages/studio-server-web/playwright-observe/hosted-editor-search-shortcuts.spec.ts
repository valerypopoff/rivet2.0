import { expect, test, type FrameLocator, type Page } from '@playwright/test';
import {
  authenticateIfNeeded,
  mockHostedEditorBootstrap,
  waitForDashboardReady,
  waitForFocusTag,
} from './helpers/hostedEditorObserve';
import { seedHostedEditorProject, type SeedHostedEditorProjectOptions } from './helpers/hostedEditorStorage';

const shortcutModifier = process.platform === 'darwin' ? 'Meta' : 'Control';
const graphSearchInputSelector = '.search input[placeholder="Search..."]';

async function openSeededEditorProject(
  page: Page,
  idPrefix: string,
  title: string,
  extraGraphs: SeedHostedEditorProjectOptions['extraGraphs'] = [],
  configureRoutes?: () => Promise<void>,
): Promise<FrameLocator> {
  await seedHostedEditorProject(page, {
    graphId: `${idPrefix}-graph`,
    loaded: true,
    projectId: `${idPrefix}-project`,
    projectPath: `/workflows/${title}.rivet-project`,
    title,
    extraGraphs,
  });

  // Editor-only assertions must not depend on, or write to, an ambient API.
  // Match root API paths, not Vite's /@fs/.../api/... source imports.
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    (route) => route.fulfill({ status: 404, json: { error: 'Isolated search fixture' } }),
  );
  await mockHostedEditorBootstrap(page);
  await page.route('**/api/workflows/tree', (route) =>
    route.fulfill({
      json: {
        root: '/workflows',
        folders: [],
        projects: [
          {
            id: `${idPrefix}-project`,
            projectMetadataId: `${idPrefix}-project`,
            name: title,
            fileName: `${title}.rivet-project`,
            relativePath: `${title}.rivet-project`,
            absolutePath: `/workflows/${title}.rivet-project`,
            updatedAt: '2026-10-28T00:00:00Z',
            settings: { status: 'unpublished', endpointName: '', lastPublishedAt: null, publishedWebApps: [] },
          },
        ],
        sync: { epoch: idPrefix, revision: 0 },
      },
    }),
  );

  await configureRoutes?.();
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await authenticateIfNeeded(page);
  await waitForDashboardReady(page);

  const frameLocator = page.frameLocator('iframe.dashboard-editor-frame');
  await expect(frameLocator.locator('.node-canvas')).toBeVisible({ timeout: 60_000 });
  return frameLocator;
}

function visibleGraphSearchInput(frameLocator: FrameLocator) {
  return frameLocator.locator(`${graphSearchInputSelector}:visible`);
}

test('dashboard-focused Ctrl+F opens Rivet search instead of browser find', async ({ page }) => {
  const frameLocator = await openSeededEditorProject(page, 'search-shortcut', 'Search Shortcut Project');

  const collapseButton = page.getByRole('button', { name: 'Collapse folders pane' });
  await collapseButton.focus();
  await waitForFocusTag(page, 'BUTTON', 'dashboard shortcut source');

  await page.keyboard.press(`${shortcutModifier}+F`);
  const graphSearchInput = visibleGraphSearchInput(frameLocator);
  await expect(graphSearchInput).toBeVisible();
  await expect(graphSearchInput).toBeFocused();

  await graphSearchInput.press('Escape');
  await expect(graphSearchInput).toBeHidden();
});

test('iframe-focused Ctrl+F opens Rivet search instead of browser find', async ({ page }) => {
  const frameLocator = await openSeededEditorProject(page, 'iframe-search-shortcut', 'Iframe Search Shortcut Project');
  const canvas = frameLocator.locator('.node-canvas');

  await canvas.click();
  await page.keyboard.press(`${shortcutModifier}+F`);

  const graphSearchInput = visibleGraphSearchInput(frameLocator);
  await expect(graphSearchInput).toBeVisible();
  await expect(graphSearchInput).toBeFocused();
});

test('Ctrl+F finds full and partial node IDs in another graph', async ({ page }) => {
  const editor = await openSeededEditorProject(page, 'node-id-search', 'Node ID Search', [
    {
      id: 'node-id-target-graph',
      name: 'Archive',
      nodes: [
        {
          id: 'Q7_z',
          type: 'text',
          title: 'Target text',
          data: { text: 'Example' },
          visualData: { x: 300, y: 200, width: 250 },
        },
      ],
    },
  ]);
  await editor.locator('.node-canvas').click();
  await page.keyboard.press(`${shortcutModifier}+F`);
  const search = visibleGraphSearchInput(editor);
  for (const query of ['Q7', 'q7_z']) {
    await search.fill(query);
    await expect(editor.locator('.search-result-row')).toHaveCount(1);
    await expect(editor.locator('.search-result-row')).toContainText('Target text');
    await expect(editor.locator('.search-result-graph-name')).toHaveText('Archive');
  }
  await editor.locator('.search-result-row').click();
  await expect(editor.locator('.graph-item.selected[data-graphid="node-id-target-graph"]')).toBeVisible();
  await expect(editor.locator('[data-nodeid="Q7_z"]').first()).toBeVisible();
});

test('Ctrl+F finds the end of large Code and Object values in another graph', async ({ page }) => {
  const nodes = [
    {
      id: 'large-code',
      type: 'codeNew',
      title: 'Large code',
      data: { code: `${'// padding\n'.repeat(4_000)}return "DeepCodeTail";` },
    },
    {
      id: 'large-legacy-code',
      type: 'code',
      title: 'Large legacy code',
      data: {
        code: `${'// padding\n'.repeat(4_000)}return { output1: "DeepLegacyTail" };`,
        inputNames: [],
        outputNames: ['output1'],
      },
    },
    {
      id: 'large-object',
      type: 'object',
      title: 'Large object',
      data: { jsonTemplate: JSON.stringify({ padding: 'İ'.repeat(40_000), tail: 'DeepObjectTail' }) },
    },
  ].map((node) => ({ ...node, visualData: { x: 300, y: 200, width: 250 } }));
  const editor = await openSeededEditorProject(page, 'full-content-search', 'Full content search', [
    { id: 'large-values', name: 'Large values', nodes },
  ]);
  await editor.locator('.node-canvas').click();
  await page.keyboard.press(`${shortcutModifier}+F`);
  const search = visibleGraphSearchInput(editor);
  for (const query of ['deepcodetail', 'deeplegacytail', 'deepobjecttail']) {
    await search.fill(query);
    await expect(editor.locator('.search-result-row')).toHaveCount(1);
    await expect(editor.locator('.search-result-graph-name')).toHaveText('Large values');
    await expect(editor.locator('.search-result-content-snippet')).toContainText(new RegExp(query, 'i'));
    await expect(editor.locator('.search-result-content-snippet .highlighted')).toHaveText(new RegExp(query, 'i'));
  }
  await editor.locator('.search-result-row').click();
  await expect(editor.locator('.graph-item.selected[data-graphid="large-values"]')).toBeVisible();
  await expect(editor.locator('[data-nodeid="large-object"]').first()).toBeVisible();
});

test('Ctrl+F finds Subgraph targets in unopened graphs across all project modes and versions', async ({ page }) => {
  const call = (id: string, data: Record<string, unknown>) => ({
    id,
    type: 'subGraph',
    title: 'Subgraph',
    data,
    visualData: { x: 300, y: 200, width: 250 },
  });
  const previews = (id: string, title: string, name: string) => ({
    metadata: { id, title, description: '' },
    graphs: { target: { metadata: { id: 'target', name }, nodes: [], connections: [] } },
    plugins: [],
  });
  const requests: string[] = [];
  let release!: () => void;
  const namesReady = new Promise<void>((resolve) => {
    release = resolve;
  });
  const editor = await openSeededEditorProject(
    page,
    'subgraph-search',
    'Lookup workspace',
    [
      { id: 'local-target', name: 'Normalize addresses' },
      {
        id: 'callers',
        name: 'Callers',
        nodes: [
          call('local-call', { graphId: 'local-target' }),
          call('bundle-call', { graphId: 'target', targetScope: 'same-bundle', targetProjectId: 'shared' }),
          call('bundle-duplicate', { graphId: 'target', targetScope: 'same-bundle', targetProjectId: 'shared' }),
          call('other-latest', { graphId: 'target', targetScope: 'other-projects', targetProjectId: 'renderer' }),
          call('other-published', {
            graphId: 'target',
            targetScope: 'other-projects',
            targetProjectId: 'renderer',
            targetVersion: 'published',
          }),
        ],
      },
    ],
    async () => {
      await page.route('**/api/workflows/subgraph-projects/*/preview?*', async (route) => {
        const url = new URL(route.request().url());
        expect(url.searchParams.get('callerProjectId')).toBe('subgraph-search-project');
        const id = url.pathname.split('/')[4]!;
        const version = url.searchParams.get('version');
        requests.push(`${id}:${version}`);
        await namesReady;
        const project =
          id === 'shared'
            ? previews(id, 'Shared profiles', 'Decode profile')
            : version === 'published'
              ? previews(id, 'Published renderer', 'Create report')
              : previews(id, 'Saved renderer', 'Draft report');
        await route.fulfill({ json: { project } });
      });
    },
  );
  try {
    await editor.locator('.node-canvas').click();
    await page.keyboard.press(`${shortcutModifier}+F`);
    const search = visibleGraphSearchInput(editor);
    await search.fill('Published renderer');
    await expect(editor.getByRole('status').filter({ hasText: 'Loading Subgraph names' })).toBeVisible();
    await expect.poll(() => requests.length).toBe(2);
    release();
    for (const [query, ids] of [
      ['Published renderer', ['other-published']],
      ['create REPORT', ['other-published']],
      ['saved renderer', ['other-latest']],
      ['draft report', ['other-latest']],
      ['shared profiles', ['bundle-call', 'bundle-duplicate']],
      ['decode profile', ['bundle-call', 'bundle-duplicate']],
      ['normalize addresses', ['local-call']],
      ['lookup workspace', ['local-call']],
    ] as const) {
      await search.fill(query);
      await expect(editor.locator('.search-result-row')).toHaveCount(ids.length);
      await expect(editor.locator('.search-result-graph-name').filter({ hasText: 'Callers' })).toBeVisible();
      // Snippets make it clear why the caller was found even though its title is just Subgraph.
      await expect(editor.locator('.search-result-content-snippet').first()).toContainText(new RegExp(query, 'i'));
    }
    expect(requests.sort()).toEqual(['renderer:latest', 'renderer:published', 'shared:latest']);
    await search.fill('Published renderer');
    await editor.locator('.search-result-row').click();
    await expect(editor.locator('.graph-item.selected[data-graphid="callers"]')).toBeVisible();
    await expect(editor.locator('[data-nodeid="other-published"]').first()).toBeVisible();
  } finally {
    release();
  }
});

test('graph folder toggles preserve search while ordinary outside clicks and explicit dismissal still work', async ({
  page,
}) => {
  const editor = await openSeededEditorProject(page, 'folder-search', 'Folder Search Project', [
    { id: 'folder-search-child', name: 'Group/Nested/Child' },
    { id: 'folder-search-other', name: 'Other/Sibling' },
  ]);
  const folder = (path: string) =>
    editor.locator(`.graph-item[data-contextmenutype="graph-folder"][data-folderpath="${path}"] .graph-item-select`);
  const child = editor.locator('.graph-item[data-graphid="folder-search-child"]');
  const search = visibleGraphSearchInput(editor);
  await editor.locator('.node-canvas').click();
  await page.keyboard.press(`${shortcutModifier}+F`);
  await search.fill('Child');
  const result = editor.locator('.search-result-graph-name');
  await expect(result).toHaveText('Group/Nested/Child');
  await folder('Group').locator('svg').first().click();
  await expect(child).toBeHidden();
  await expect(search).toBeVisible();
  await expect(search).toHaveValue('Child');
  await expect(result).toHaveText('Group/Nested/Child');
  await folder('Group').locator('.graph-item-name-text').click();
  await expect(child).toBeVisible();
  await folder('Group/Nested').click();
  await expect(child).toBeHidden();
  await expect(search).toBeVisible();
  await folder('Group/Nested').click();
  await expect(child).toBeVisible();
  await folder('Group').click({ modifiers: [shortcutModifier] });
  await expect(editor.locator('.graph-item[data-graphid="folder-search-other"]')).toBeHidden();
  await expect(search).toHaveValue('Child');
  await folder('Group').click({ modifiers: [shortcutModifier] });
  await expect(child).toBeVisible();
  await expect(search).toBeVisible();
  await expect(editor.locator('.graph-item.selected[data-graphid="folder-search-graph"]')).toBeVisible();
  await page.keyboard.press(`${shortcutModifier}+F`);
  await expect(search).toBeFocused();
  await expect(search).toHaveValue('Child');
  await expect(result).toHaveText('Group/Nested/Child');

  await child.locator('.graph-item-select').click();
  await expect(search).toBeHidden();
  await page.keyboard.press(`${shortcutModifier}+F`);
  await expect(search).toHaveValue('Child');
  await editor.locator('.node-canvas').click({ position: { x: 300, y: 400 } });
  await expect(search).toBeHidden();
  await page.keyboard.press(`${shortcutModifier}+F`);
  await search.press('Escape');
  await expect(search).toBeHidden();
  await page.keyboard.press(`${shortcutModifier}+F`);
  await expect(search).toHaveValue('Child');
  await editor.locator('.search .stopSearching').click();
  await expect(search).toBeHidden();
  await page.keyboard.press(`${shortcutModifier}+F`);
  await expect(search).toHaveValue('');
});

test('iframe-focused physical find shortcut works when event.key is not f', async ({ page }) => {
  const frameLocator = await openSeededEditorProject(
    page,
    'localized-search-shortcut',
    'Localized Search Shortcut Project',
  );

  const prevented = await frameLocator.locator('body').evaluate(() => {
    const decoySearch = document.createElement('div');
    decoySearch.className = 'search';
    decoySearch.hidden = true;

    const decoyInput = document.createElement('input');
    decoyInput.placeholder = 'Search...';
    decoySearch.append(decoyInput);
    document.body.append(decoySearch);
    const isMac = navigator.platform.toLowerCase().includes('mac');

    const event = new KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      code: 'KeyF',
      ctrlKey: !isMac,
      key: 'x',
      metaKey: isMac,
    });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });

  expect(prevented).toBe(true);
  const graphSearchInput = visibleGraphSearchInput(frameLocator);
  await expect(graphSearchInput).toBeVisible();
  await expect(graphSearchInput).toBeFocused();
});

test('iframe-focused Ctrl+F does not steal focus from editor text inputs', async ({ page }) => {
  const frameLocator = await openSeededEditorProject(
    page,
    'editable-search-shortcut',
    'Editable Search Shortcut Project',
  );

  const prevented = await frameLocator.locator('body').evaluate(() => {
    const editorInput = document.createElement('input');
    editorInput.type = 'text';
    editorInput.value = 'editable field';
    document.body.append(editorInput);
    editorInput.focus();
    const isMac = navigator.platform.toLowerCase().includes('mac');

    const event = new KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      code: 'KeyF',
      ctrlKey: !isMac,
      key: 'f',
      metaKey: isMac,
    });
    editorInput.dispatchEvent(event);
    return event.defaultPrevented;
  });

  expect(prevented).toBe(false);
  await expect(frameLocator.locator(graphSearchInputSelector)).toBeHidden();
});
