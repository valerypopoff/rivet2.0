import { expect, test } from '@playwright/test';
import { deserializeGraph, deserializeProject, resolveNodePrefabInstance, serializeGraph, serializeProject, type ChartNode, type GraphId, type NodePrefabId, type Project, type ProjectId } from '@valerypopoff/rivet2-core';
import { authenticateIfNeeded, mockHostedEditorBootstrap, waitForDashboardReady } from './helpers/hostedEditorObserve';
import { seedHostedEditorProject } from './helpers/hostedEditorStorage';

test('copies a graph and folder across hosted projects, saves them, and reopens the destination', async ({ page }) => {
  await mockHostedEditorBootstrap(page);
  const sourceId = 'graph-copy-source' as ProjectId;
  const destinationId = 'graph-copy-destination' as ProjectId;
  const sourcePath = '/workflows/Graph Copy Source.rivet-project';
  const destinationPath = '/workflows/Graph Copy Destination.rivet-project';
  const sourceGraphId = 'graph-copy-source-graph' as GraphId;
  const copiedGraphId = 'graph-copy-selected-graph' as GraphId;
  const nestedGraphId = 'graph-copy-nested-graph' as GraphId;
  const destinationGraphId = 'graph-copy-destination-graph' as GraphId;
  const destinationExistingId = 'graph-copy-destination-existing' as GraphId;
  const libraryId = 'copied-library' as NodePrefabId;
  const librarySource = { id: 'library-source', type: 'text', title: 'Copied library',
    data: { text: 'Copy-time library contents' }, visualData: { x: 0, y: 0, width: 240 } } as ChartNode;
  const linked = (id: string) => ({ ...librarySource, id, type: 'nodePrefabInstance', data: { prefabId: libraryId } }) as ChartNode;
  const sourceNode = {
    id: 'graph-copy-input',
    type: 'graphInput',
    title: 'Graph Input',
    visualData: { x: 700, y: 250, width: 300 },
    data: { id: 'input', dataType: 'string', useDefaultValueInput: false },
  } as ChartNode;
  const source: Project = {
    metadata: { id: sourceId, title: 'Graph Copy Source', description: '', mainGraphId: sourceGraphId },
    graphs: {
      [sourceGraphId]: { metadata: { id: sourceGraphId, name: 'Main Graph' }, nodes: [sourceNode], connections: [] },
      [copiedGraphId]: { metadata: { id: copiedGraphId, name: 'Source/Item' }, nodes: [linked('item-linked')], connections: [] },
      [nestedGraphId]: { metadata: { id: nestedGraphId, name: 'Source/Nested/Deep' }, nodes: [linked('deep-linked')], connections: [] },
    },
    nodePrefabs: { [libraryId]: { id: libraryId, sourceNode: librarySource } },
    plugins: [],
  } as Project;
  const destination: Project = {
    metadata: { id: destinationId, title: 'Graph Copy Destination', description: '', mainGraphId: destinationGraphId },
    graphs: {
      [destinationGraphId]: { metadata: { id: destinationGraphId, name: 'Main Graph' }, nodes: [], connections: [] },
      [destinationExistingId]: { metadata: { id: destinationExistingId, name: 'Target/Existing' }, nodes: [], connections: [] },
    },
    plugins: [],
    nodePrefabs: { [libraryId]: { id: libraryId, sourceNode: { ...librarySource, data: { text: 'Destination definition' } } } },
  } as Project;
  const contents = new Map([
    [sourcePath, serializeProject(source) as string],
    [destinationPath, serializeProject(destination) as string],
  ]);
  const revisions = new Map([[sourcePath, 'graph-copy-fixture'], [destinationPath, 'graph-copy-fixture']]);
  let saveSequence = 0;
  let savedDestination: Project | undefined;

  await seedHostedEditorProject(page, {
    extraOpenedProjects: [{ graphId: destinationGraphId, projectId: destinationId, projectPath: destinationPath, title: 'Graph Copy Destination' }],
    extraGraphs: [{ id: copiedGraphId, name: 'Source/Item', nodes: source.graphs[copiedGraphId]!.nodes }, { id: nestedGraphId, name: 'Source/Nested/Deep', nodes: source.graphs[nestedGraphId]!.nodes }],
    nodePrefabs: source.nodePrefabs,
    graph: { nodes: [sourceNode] },
    graphId: sourceGraphId,
    loaded: true,
    projectId: sourceId,
    projectPath: sourcePath,
    title: 'Graph Copy Source',
  });

  await page.route('**/api/workflows/tree', (route) => route.fulfill({
    json: {
      folders: [],
      projects: [
        { id: sourceId, projectMetadataId: sourceId, name: 'Graph Copy Source', fileName: 'Graph Copy Source.rivet-project', relativePath: 'Graph Copy Source.rivet-project', absolutePath: sourcePath, updatedAt: '2026-09-15T00:00:00.000Z', settings: { status: 'unpublished', endpointName: '', lastPublishedAt: null, publishedWebApps: [] } },
        { id: destinationId, projectMetadataId: destinationId, name: 'Graph Copy Destination', fileName: 'Graph Copy Destination.rivet-project', relativePath: 'Graph Copy Destination.rivet-project', absolutePath: destinationPath, updatedAt: '2026-09-15T00:00:00.000Z', settings: { status: 'unpublished', endpointName: '', lastPublishedAt: null, publishedWebApps: [] } },
      ],
      root: '/workflows',
      sync: { epoch: 'graph-copy-fixture', revision: 0 },
    },
  }));
  await page.route('**/api/projects/load', async (route) => {
    const body = route.request().postDataJSON() as { path: string };
    expect(contents.has(body.path)).toBe(true);
    await route.fulfill({
      json: { contents: contents.get(body.path), datasetsContents: null, revisionId: revisions.get(body.path) },
    });
  });
  await page.route('**/api/projects/save', async (route) => {
    const body = route.request().postDataJSON() as { path: string; contents: string; projectId: string };
    expect(body.projectId).toBe(destinationId);
    expect(body.path).toBe(destinationPath);
    contents.set(body.path, body.contents);
    [savedDestination] = deserializeProject(body.contents, destinationPath);
    const revisionId = `graph-copy-saved-${++saveSequence}`;
    revisions.set(body.path, revisionId);
    await route.fulfill({ json: { path: body.path, revisionId } });
  });

  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await authenticateIfNeeded(page);
  await waitForDashboardReady(page);
  const editor = page.frameLocator('iframe.dashboard-editor-frame');
  const canvasNodes = editor.locator('.node');
  await expect(canvasNodes).toHaveCount(1);
  await canvasNodes.first().click();
  await page.keyboard.press('Control+C');
  await page.keyboard.press('Control+V');
  await expect(canvasNodes).toHaveCount(2);
  // Browser-native clipboard events use the same commands, once per event,
  // and retain Undo/Redo. These events must stay inside the editor document.
  await canvasNodes.last().evaluate((node) =>
    node.ownerDocument.dispatchEvent(new ClipboardEvent('cut', { bubbles: true, cancelable: true })),
  );
  await expect(canvasNodes).toHaveCount(1);
  await page.keyboard.press('Control+Z');
  await expect(canvasNodes).toHaveCount(2);
  await canvasNodes.first().click();
  await canvasNodes.first().evaluate((node) => {
    node.ownerDocument.dispatchEvent(new ClipboardEvent('copy', { bubbles: true, cancelable: true }));
    node.ownerDocument.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true }));
  });
  await expect(canvasNodes).toHaveCount(3);
  await page.keyboard.press('Control+Z');
  await expect(canvasNodes).toHaveCount(2);
  await editor.locator('.graph-list-spacer').click({ button: 'right' });
  await expect(editor.locator('.graph-list-context-menu').getByRole('button', { name: 'Paste graphs' })).toHaveCount(0);
  const sourceGraph = editor.locator(`[data-graphid="${copiedGraphId}"]`);
  await expect(sourceGraph).toBeVisible({ timeout: 120_000 });
  await sourceGraph.click({ button: 'right' });
  await editor.locator('.graph-item-context-menu').getByRole('button', { name: 'Copy graph' }).click();

  await editor.locator('.node-canvas').click({ button: 'right', position: { x: 500, y: 200 } });
  await expect(editor.getByRole('button', { name: /^Paste$/ })).toHaveCount(0);
  await editor.locator('.node-canvas').click({ position: { x: 500, y: 200 } });
  await editor.locator('.node-canvas').press('Control+V');
  await expect(canvasNodes).toHaveCount(2);
  await editor.locator('.projects-container .project').filter({ hasText: 'Graph Copy Destination' }).click();
  await expect(editor.locator('.project-tree-header-title')).toHaveText('Graph Copy Destination');
  await editor.locator('.graph-list-spacer').click({ button: 'right' });
  await editor.locator('.graph-list-context-menu').getByRole('button', { name: 'Paste graphs' }).click();
  await expect(editor.locator('.graph-item').filter({ hasText: 'Item' })).toBeVisible();

  await editor.locator('.node-canvas').click({ position: { x: 500, y: 200 } });
  await editor.locator('.node-canvas').press('Control+S');
  await expect.poll(() => savedDestination?.graphs && Object.values(savedDestination.graphs).length).toBe(3);
  expect(savedDestination?.metadata.mainGraphId).toBe(destinationGraphId);
  const pasted = Object.values(savedDestination!.graphs).find((graph) => graph.metadata?.name === 'Item');
  expect(pasted?.metadata?.id).not.toBe(copiedGraphId);
  expect(resolveNodePrefabInstance(savedDestination!, pasted!.nodes[0]!).data).toEqual(librarySource.data);
  expect(savedDestination!.nodePrefabs![libraryId]!.sourceNode.data).toEqual({ text: 'Destination definition' });

  await editor.locator('.projects-container .project').filter({ hasText: 'Graph Copy Source' }).click();
  await expect(editor.locator('.project-tree-header-title')).toHaveText('Graph Copy Source');
  const sourceFolder = editor.locator('[data-folderpath="Source"]').first();
  await sourceFolder.click({ button: 'right' });
  await editor.locator('.graph-item-context-menu').getByRole('button', { name: 'Copy folder' }).click();
  await editor.locator('.projects-container .project').filter({ hasText: 'Graph Copy Destination' }).click();
  const targetFolder = editor.locator('[data-folderpath="Target"]').first();
  await targetFolder.click({ button: 'right' });
  await editor.locator('.graph-item-context-menu').getByRole('button', { name: 'Paste graphs' }).click();
  await expect(editor.locator('[data-folderpath="Target/Source"]')).toBeVisible();
  await editor.locator('.node-canvas').click({ position: { x: 500, y: 200 } });
  await editor.locator('.node-canvas').press('Control+S');
  await expect.poll(() => savedDestination?.graphs && Object.values(savedDestination.graphs).length).toBe(5);
  expect(Object.values(savedDestination!.graphs).map((graph) => graph.metadata?.name)).toEqual(expect.arrayContaining([
    'Target/Source/Item',
    'Target/Source/Nested/Deep',
  ]));
  const destinationTab = editor.locator('.projects-container .project').filter({ hasText: 'Graph Copy Destination' });
  await destinationTab.hover();
  await destinationTab.locator('.close-project').click();
  await expect(editor.locator('.projects-container .project').filter({ hasText: 'Graph Copy Destination' })).toHaveCount(0);
  await page.locator('.project-row', { hasText: 'Graph Copy Destination' }).dblclick();
  await expect(editor.locator('.project-tree-header-title')).toHaveText('Graph Copy Destination');
  await expect(editor.locator('[data-folderpath="Target/Source"]')).toBeVisible();
  await expect(editor.locator('.graph-item[data-folderpath="Item"]')).toBeVisible();
  await editor.locator('.graph-item[data-folderpath="Item"]').click();
  await expect(editor.getByText('Copied library', { exact: true })).toBeVisible();

  // Exercise the real export/import commands while controlling only the native
  // picker boundary. A standalone graph must not depend on the destination library.
  await editor.locator('body').evaluate(() => {
    const state = window as Window & { exportedGraph?: string };
    Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: async () => ({
      createWritable: async () => ({ write: async (contents: string) => { state.exportedGraph = contents; }, close: async () => {} }),
    }) });
  });
  const fileCommand = async (name: string) => {
    await editor.getByRole('button', { name: 'Menu', exact: true }).click();
    await editor.getByRole('menuitem', { name, exact: true }).click();
  };
  await fileCommand('Export graph');
  await expect.poll(() => editor.locator('body').evaluate(() => (window as Window & { exportedGraph?: string }).exportedGraph)).toBeTruthy();
  const exported = await editor.locator('body').evaluate(() => (window as Window & { exportedGraph?: string }).exportedGraph!);
  const portableGraph = deserializeGraph(exported);
  expect(portableGraph.nodes[0]?.type).toBe('text');
  expect(portableGraph.nodes[0]?.data).toEqual(librarySource.data);
  const choose = async (contents: string | null) => editor.locator('body').evaluate((_element, contents) => {
    Object.defineProperty(window, 'showOpenFilePicker', { configurable: true, value: async () => {
      if (contents === null) throw new DOMException('Canceled', 'AbortError');
      return [{ getFile: async () => new File([contents], 'portable.rivet-graph') }];
    } });
  }, contents);
  const beforeImportNodeId = await editor.locator('.node').first().getAttribute('data-nodeid');
  await choose(exported);
  await fileCommand('Import graph');
  await expect.poll(async () => {
    const nodeId = await editor.locator('.node').first().getAttribute('data-nodeid');
    return !!nodeId && nodeId !== beforeImportNodeId;
  }).toBe(true);
  await editor.locator('.node-canvas').click({ position: { x: 500, y: 200 } });
  await editor.locator('.node-canvas').press('Control+S');
  await expect.poll(() => Object.values(savedDestination!.graphs).length).toBe(6);
  expect(Object.values(savedDestination!.graphs).filter(graph => graph.nodes.some(node => node.type === 'text'))).toHaveLength(1);
  const savedGraphsBeforeRejection = structuredClone(savedDestination!.graphs);
  const selectedGraph = editor.locator('.graph-item.selected');
  const selectedGraphBeforeRejection = await selectedGraph.getAttribute('data-graphid');
  expect(selectedGraphBeforeRejection).toBeTruthy();
  await choose(serializeGraph(source.graphs[copiedGraphId]!) as string);
  await fileCommand('Import graph');
  await expect(editor.getByText(/Library node.*unavailable/)).toBeVisible();
  await expect(selectedGraph).toHaveAttribute('data-graphid', selectedGraphBeforeRejection!);
  await choose(null);
  await fileCommand('Import graph');
  await expect(selectedGraph).toHaveAttribute('data-graphid', selectedGraphBeforeRejection!);
  const savesBeforeRejectionCheck = saveSequence;
  await editor.locator('.node-canvas').press('Control+S');
  await expect.poll(() => saveSequence).toBeGreaterThan(savesBeforeRejectionCheck);
  expect(savedDestination!.graphs).toEqual(savedGraphsBeforeRejection);
});
