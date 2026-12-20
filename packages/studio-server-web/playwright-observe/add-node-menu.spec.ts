import { expect, test } from '@playwright/test';
import { openNodeTestProject } from './helpers/hostedEditorObserve';

test('Add node lists current choices in groups and search, with text-only help', async ({ page }) => {
  const editor = await openNodeTestProject(page, 'node-menu');
  const canvas = editor.locator('.node-canvas');
  await canvas.click({ button: 'right', position: { x: 640, y: 420 } });
  const labels = editor.locator('.context-menu-label-text');
  await labels.filter({ hasText: /^Add node$/ }).hover();
  const code = labels.filter({ hasText: /^Code$/ });
  await code.hover();
  await expect(labels.filter({ hasText: /^Expression$/ })).toBeVisible();
  await expect(labels.filter({ hasText: /^Convenience$/ })).toHaveCount(0);
  await code.nth(1).hover();
  const info = editor.getByRole('heading', { name: 'Code Node' }).locator('..');
  await expect(info).toBeVisible();
  await expect(info.locator('img')).toHaveCount(0);
  await labels.filter({ hasText: /^Advanced$/ }).hover();
  await expect(labels.filter({ hasText: /^Comment$/ })).toBeVisible();
  await expect(labels.filter({ hasText: /\(legacy\)/i })).toHaveCount(0);
  await page.keyboard.press('Escape');

  await canvas.click({ button: 'right', position: { x: 320, y: 260 } });
  await editor.getByPlaceholder('Type in node name...').fill('Coalesce');
  const matches = labels.filter({ hasText: /Coalesce/i });
  await expect(matches).toHaveText(['Coalesce']);
  await matches.click();
  const ports = editor.locator('.node[data-nodeid] .port-label');
  await expect(ports.filter({ hasText: /^Input 1$/ })).toBeVisible();
  await expect(ports.filter({ hasText: /^Conditional$/ })).toHaveCount(0);
});

test('saved legacy nodes keep their stored title, Conditional port and regex-only editor', async ({ page }) => {
  // Use persisted types and payloads, independent of current node factories.
  const editor = await openNodeTestProject(page, 'legacy-nodes', [
    { id: 'chat', type: 'chatLoop', title: 'Chat Loop', data: {}, visualData: { x: 100, y: 180, width: 260 } },
    {
      id: 'fallback',
      type: 'coalesce',
      title: 'Coalesce (legacy)',
      data: {},
      visualData: { x: 420, y: 180, width: 190 },
    },
    {
      id: 'regex',
      type: 'match',
      title: 'Regex Match (legacy)',
      data: { cases: ['YES', 'NO'], casePortIds: ['yes', 'no'], valueInputMode: 'shared' },
      visualData: { x: 680, y: 180, width: 250 },
    },
  ]);
  await expect(editor.locator('.node[data-nodeid="chat"] .node-title')).toHaveText('Chat Loop');
  await expect(
    editor.locator('.node[data-nodeid="fallback"] .port-label').filter({ hasText: /^Conditional$/ }),
  ).toBeVisible();
  const node = editor.locator('.node[data-nodeid="regex"]');
  await expect(node.locator('.llm-node-body-field')).toHaveText('Trigger: All matching cases');

  await node.hover();
  await node.locator('.edit-button').click();
  await expect(editor.getByText('Cases (regular expressions)', { exact: true })).toBeVisible();
  await expect(editor.getByRole('group', { name: 'Match mode' })).toHaveCount(0);
  await expect(editor.locator('.string-list .interpolation-text-field')).toHaveCount(0);
});
