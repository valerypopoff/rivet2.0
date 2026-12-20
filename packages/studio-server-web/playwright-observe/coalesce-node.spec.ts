import { expect, test } from '@playwright/test';
import { CoalesceNodeImpl } from '@valerypopoff/rivet2-core';
import { authenticateIfNeeded, mockHostedEditorBootstrap, waitForDashboardReady } from './helpers/hostedEditorObserve';
import { seedHostedEditorProject } from './helpers/hostedEditorStorage';

test('Add node offers only current Coalesce while saved legacy nodes keep their Conditional port', async ({ page }) => {
  const suffix = Date.now();
  const legacy = CoalesceNodeImpl.create();
  legacy.visualData.x = 640;
  legacy.visualData.y = 180;
  await mockHostedEditorBootstrap(page);
  await seedHostedEditorProject(page, {
    graph: { nodes: [legacy] },
    graphId: `coalesce-node-${suffix}-graph`,
    loaded: true,
    projectId: `coalesce-node-${suffix}-project`,
    projectPath: `/workflows/Coalesce nodes ${suffix}.rivet-project`,
    title: `Coalesce nodes ${suffix}`,
  });

  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await authenticateIfNeeded(page);
  await waitForDashboardReady(page);

  const editor = page.frameLocator('iframe.dashboard-editor-frame');
  await expect(editor.locator('.node-canvas')).toBeVisible({ timeout: 60_000 });
  const legacyNode = editor.locator(`.node[data-nodeid="${legacy.id}"]`);
  await expect(legacyNode.locator('.node-title')).toHaveText('Coalesce (legacy)');
  await expect(legacyNode.locator('.port-label', { hasText: /^Conditional$/ })).toHaveCount(1);

  await editor.locator('.node-canvas').click({ button: 'right', position: { x: 320, y: 260 } });
  await editor.getByPlaceholder('Type in node name...').fill('Coalesce');
  const menuLabels = editor.locator('.context-menu-items .context-menu-label-text');
  const currentMenuItem = menuLabels.filter({ hasText: /^Coalesce$/ });
  const legacyMenuItem = menuLabels.filter({ hasText: /^Coalesce \(legacy\)$/ });

  await expect(currentMenuItem).toHaveCount(1);
  await expect(legacyMenuItem).toHaveCount(0);
  await currentMenuItem.click();

  const currentNode = editor.locator('.node[data-nodeid]', {
    has: editor.locator('.node-title', { hasText: /^Coalesce$/ }),
  });
  await expect(currentNode).toHaveCount(1);
  await expect(currentNode.locator('.port-label', { hasText: /^Input 1$/ })).toHaveCount(1);
  await expect(currentNode.locator('.port-label', { hasText: /^Conditional$/ })).toHaveCount(0);
});
