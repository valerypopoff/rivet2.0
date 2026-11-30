import { expect, test } from '@playwright/test';
import { serializeProject, type Project } from '@valerypopoff/rivet2-core';
import {
  authenticateIfNeeded,
  mockHostedEditorBootstrap,
  panGraphCanvas,
  waitForDashboardReady,
} from './helpers/hostedEditorObserve';
import { readCommittedWorkspaceCheckpoint } from './helpers/workspaceRecovery';

test('library references and source actions preserve navigation, focus ownership and history', async ({
  page,
}, testInfo) => {
  await mockHostedEditorBootstrap(page);
  const source = {
    id: 'source',
    type: 'text',
    title: 'Reusable text',
    data: { text: 'Hello' },
    visualData: { x: 0, y: 0, width: 300 },
  };
  const project = {
    metadata: { id: 'library-reference-project', title: 'Library references', description: '', mainGraphId: 'graph-a' },
    graphs: {
      'graph-a': {
        metadata: { id: 'graph-a', name: 'Graph A', description: '' },
        nodes: ['first', 'second'].map((id, index) => ({
          id,
          type: 'nodePrefabInstance',
          title: 'Linked text',
          data: { prefabId: 'prefab' },
          visualData: { x: index * 400, y: 0, width: 300 },
        })),
        connections: [],
      },
      'graph-b': {
        metadata: { id: 'graph-b', name: 'Graph B', description: '' },
        nodes: [
          {
            id: 'third',
            type: 'nodePrefabInstance',
            title: 'Linked text',
            data: { prefabId: 'prefab' },
            variants: [{ id: 'alternate', data: { prefabId: 'alternate-prefab' } }],
            visualData: { x: 0, y: 0, width: 300 },
          },
          {
            ...source,
            id: 'clipboard-source',
            title: 'Clipboard source',
            data: { text: 'Clipboard value' },
            visualData: { x: 100, y: 150, width: 300 },
          },
        ],
        connections: [],
      },
    },
    nodePrefabs: {
      prefab: { id: 'prefab', sourceNode: source },
      'alternate-prefab': {
        id: 'alternate-prefab',
        sourceNode: {
          ...source,
          id: 'alternate-source',
          title: 'Variant source',
          visualData: { ...source.visualData, x: 500 },
        },
      },
    },
    plugins: [],
    references: [],
  } as unknown as Project;
  await page.route('**/api/workflows/tree', (route) =>
    route.fulfill({
      json: {
        root: '/workflows',
        folders: [],
        projects: [
          {
            id: 'Library references.rivet-project',
            projectMetadataId: project.metadata.id,
            name: 'Library references',
            fileName: 'Library references.rivet-project',
            relativePath: 'Library references.rivet-project',
            absolutePath: '/workflows/Library references.rivet-project',
            updatedAt: '2026-09-11T00:00:00Z',
            settings: { status: 'unpublished', endpointName: '', lastPublishedAt: null, publishedWebApps: [] },
          },
        ],
      },
    }),
  );
  await page.route('**/api/projects/load', (route) =>
    route.fulfill({
      json: {
        contents: serializeProject(project),
        datasetsContents: null,
        revisionId: null,
      },
    }),
  );
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await authenticateIfNeeded(page);
  await waitForDashboardReady(page);
  await page.locator('.project-row', { hasText: 'Library references' }).dblclick();
  const editor = page.frameLocator('iframe.dashboard-editor-frame');
  const canvasContents = editor.locator('.canvas-node-contents');
  const savedGraphTransform = await panGraphCanvas(page);

  await editor.getByText('Node library', { exact: true }).click();
  await panGraphCanvas(page);
  await editor.getByText('Graph A', { exact: true }).click();
  await expect(editor.locator('.node[data-nodeid="first"]')).toBeVisible();
  await expect
    .poll(() => canvasContents.evaluate((element) => (element as HTMLElement).style.transform))
    .toBe(savedGraphTransform);

  await editor.getByText('Node library', { exact: true }).click();
  const sourceNode = editor.locator('.node[data-nodeid="source"]');
  const alternateNode = editor.locator('.node[data-nodeid="alternate-source"]');
  await expect(alternateNode.locator('summary')).toHaveText('1 reference');
  await alternateNode.click({ button: 'right' });
  await editor.getByText('Delete', { exact: true }).click();
  await expect(editor.getByText(/Cannot delete a used library node/)).toBeVisible();
  const blockedDeleteToast = editor
    .locator('.Toastify__toast')
    .filter({ hasText: /Cannot delete a used library node/ });
  await blockedDeleteToast.getByRole('button', { name: 'close', exact: true }).click();
  await expect(blockedDeleteToast).toHaveCount(0);
  await expect(alternateNode).toBeVisible();
  const references = sourceNode.locator('.node-library-references');
  await expect(references).toHaveCount(1);
  const collapsedNodeBounds = await sourceNode.boundingBox();
  await references.locator('summary').click();
  await expect(references.locator('summary')).toHaveText('3 references');
  await expect(references.getByRole('button')).toHaveCount(3);
  const annotationColor = await references.evaluate((element) => getComputedStyle(element).color);
  const linkColor = await references
    .getByRole('button')
    .first()
    .evaluate((element) => getComputedStyle(element).color);
  expect(linkColor).toBe(annotationColor);
  const expandedNodeBounds = await sourceNode.boundingBox();
  const referenceBounds = await references.boundingBox();
  expect(collapsedNodeBounds).not.toBeNull();
  expect(expandedNodeBounds).not.toBeNull();
  expect(referenceBounds).not.toBeNull();
  expect(expandedNodeBounds!.height).toBe(collapsedNodeBounds!.height);
  expect(expandedNodeBounds!.width).toBe(collapsedNodeBounds!.width);
  expect(referenceBounds!.y).toBeGreaterThan(expandedNodeBounds!.y + expandedNodeBounds!.height);
  await references.hover();
  await expect(sourceNode).not.toHaveClass(/hovered/);
  await page.screenshot({ path: testInfo.outputPath('node-library-references.png') });
  await references.getByRole('button', { name: 'Graph B · third' }).click();
  await expect(editor.locator('.node.selected[data-nodeid="third"]')).toBeVisible();
  await expect(editor.locator('.node-library-references')).toHaveCount(0);

  const clipboardSource = editor.locator('.node[data-nodeid="clipboard-source"]');
  await clipboardSource.click();
  await page.keyboard.press('Control+a');
  await expect(editor.locator('.node.selected')).toHaveCount(2);
  await page.keyboard.press('Control+c');

  await editor.getByText('Node library', { exact: true }).click();
  await expect(editor.locator('.node[data-nodeid="source"]')).toBeVisible();

  // A foreground dialog owns its clipboard shortcut, even when its focused
  // control is a button rather than a text input.
  const pressInDialog = (key: string, code: string, ctrlKey = false) =>
    editor.locator('body').evaluate(
      (body, shortcut) => {
        const dialog = document.createElement('dialog');
        const button = document.createElement('button');
        button.textContent = 'Confirm';
        dialog.append(button);
        body.append(dialog);
        dialog.showModal();
        button.focus();
        const event = new KeyboardEvent('keydown', {
          ...shortcut,
          bubbles: true,
          cancelable: true,
        });
        try {
          button.dispatchEvent(event);
          return event.defaultPrevented;
        } finally {
          dialog.close();
          dialog.remove();
        }
      },
      { key, code, ctrlKey },
    );
  expect(await pressInDialog('v', 'KeyV', true)).toBe(false);
  await expect(editor.locator('.node')).toHaveCount(2);

  const removeSelectedSource = async () => {
    await expect(editor.locator('.node')).toHaveCount(3);
    const copy = editor.locator('.node.selected');
    await expect(copy).toHaveCount(1);
    expect(['source', 'alternate-source']).not.toContain(await copy.getAttribute('data-nodeid'));
    await copy.click({ button: 'right' });
    await editor.getByText('Delete', { exact: true }).click();
    await expect(editor.locator('.node')).toHaveCount(2);
  };

  const canvas = editor.locator('.node-canvas');
  await canvas.click({ button: 'right', position: { x: 340, y: 600 } });
  await editor.getByText('Paste', { exact: true }).click();
  await expect(editor.locator('.node.selected .node-body')).toContainText('Clipboard value');
  await expect(
    editor.getByText('1 copied node skipped because the node type cannot become a library node.', { exact: true }),
  ).toBeVisible();
  const skippedPasteToast = editor.locator('.Toastify__toast').filter({ hasText: /1 copied node skipped/ });
  await skippedPasteToast.getByRole('button', { name: 'close', exact: true }).click();
  await expect(skippedPasteToast).toHaveCount(0);
  await removeSelectedSource();

  await sourceNode.click({ button: 'right' });
  await editor.getByText('Duplicate', { exact: true }).click();
  await removeSelectedSource();

  // The earlier viewport check intentionally leaves the first source partly
  // behind the sidebar. Use the fully visible source for pointer coordinates.
  const titleBounds = await alternateNode.locator('.node-title').boundingBox();
  expect(titleBounds).not.toBeNull();
  const dragStart = { x: titleBounds!.x + titleBounds!.width / 2, y: titleBounds!.y + titleBounds!.height / 2 };
  await page.keyboard.down('Alt');
  try {
    await page.mouse.move(dragStart.x, dragStart.y);
    await page.mouse.down();
    await page.mouse.move(dragStart.x + 150, dragStart.y + 100, { steps: 12 });
    await page.mouse.up();
  } finally {
    await page.keyboard.up('Alt');
  }
  await removeSelectedSource();

  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+d');
  await page.keyboard.press('Control+z');
  await expect(editor.locator('.node[data-nodeid="source"]')).toHaveCount(1);

  // Navigation stays available on a non-graph canvas, while graph commands above
  // must not mutate the graph that was active before opening Node Library.
  await page.keyboard.press('Home');
  await expect(editor.locator('.node[data-nodeid="first"]')).toBeVisible();
  await editor.getByText('Graph B', { exact: true }).click();
  await expect(editor.locator('.node[data-nodeid="third"]')).toHaveCount(1);

  const graphBTransform = await panGraphCanvas(page);

  // Opening Node Library replaces the shared canvas transform. Reload while it
  // is active to prove the app-level checkpoint keeps the last graph viewport.
  await editor.getByText('Node library', { exact: true }).click();
  await expect(editor.locator('.node[data-nodeid="source"]')).toBeVisible();
  await expect
    .poll(async () => {
      const checkpoint = JSON.parse((await readCommittedWorkspaceCheckpoint(page)) ?? '{}');
      const position =
        checkpoint.groups?.project?.projectEditorStateByProjectId?.[project.metadata.id]?.canvasPositionsByGraph?.[
          'graph-b'
        ];
      return position && checkpoint.groups?.graph?.graphState?.metadata?.id === 'graph-b'
        ? `scale(${position.zoom}, ${position.zoom}) translate(${position.x}px, ${position.y}px)`
        : undefined;
    })
    .toBe(graphBTransform);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await authenticateIfNeeded(page);
  await waitForDashboardReady(page);
  const restoredEditor = page.frameLocator('iframe.dashboard-editor-frame');
  await expect(restoredEditor.locator('.node[data-nodeid="third"]')).toBeVisible();
  await expect
    .poll(() =>
      restoredEditor.locator('.canvas-node-contents').evaluate((element) => (element as HTMLElement).style.transform),
    )
    .toBe(graphBTransform);

  // After verifying checkpoint restoration, exercise the deletion/history
  // boundary with its inactive variant as well as its current selection.
  await restoredEditor.locator('.node[data-nodeid="third"]').click({ button: 'right' });
  await restoredEditor.getByText('Delete', { exact: true }).click();
  await expect(restoredEditor.locator('.node[data-nodeid="third"]')).toHaveCount(0);
  await restoredEditor.getByText('Node library', { exact: true }).click();
  const restoredAlternate = restoredEditor.locator('.node[data-nodeid="alternate-source"]');
  await expect(restoredAlternate.locator('.node-library-references')).toHaveText('0 references');
  await restoredAlternate.click({ button: 'right' });
  await restoredEditor.getByText('Delete', { exact: true }).click();
  await expect(restoredAlternate).toHaveCount(0);
  await restoredEditor.getByText('Graph B', { exact: true }).click();
  await page.keyboard.press('Control+z');
  await expect(restoredEditor.locator('.node[data-nodeid="third"]')).toBeVisible();
  await restoredEditor.getByText('Node library', { exact: true }).click();
  await expect(restoredAlternate.locator('summary')).toHaveText('1 reference');

  // Creating a source can center its editor, so keep this after the viewport and
  // pointer-coordinate checks above.
  await canvas.click({ button: 'right', position: { x: 340, y: 600 } });
  await editor.locator('.context-menu-label-text', { hasText: /^Add node$/ }).click();
  await editor.getByPlaceholder('Type in node name...').fill('Bool');
  await editor.locator('.context-menu-label-text', { hasText: /^Bool$/ }).click();
  await expect(editor.locator('.node.selected .node-title')).toHaveText(/Bool/);
  expect(await pressInDialog('Delete', 'Delete')).toBe(false);
  await expect(editor.locator('.node')).toHaveCount(3);
  await removeSelectedSource();
});
