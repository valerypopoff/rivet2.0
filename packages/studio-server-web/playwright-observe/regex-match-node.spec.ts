import { expect, test, type FrameLocator, type Page } from '@playwright/test';
import { MatchNodeImpl, type ChartNode } from '@valerypopoff/rivet2-core';
import { authenticateIfNeeded, mockHostedEditorBootstrap, waitForDashboardReady } from './helpers/hostedEditorObserve';
import { seedHostedEditorProject } from './helpers/hostedEditorStorage';

async function openProject(page: Page, suffix: string, nodes: ChartNode[] = []): Promise<FrameLocator> {
  await mockHostedEditorBootstrap(page);
  await seedHostedEditorProject(page, {
    graph: { nodes },
    graphId: `match-case-node-${suffix}-graph`,
    loaded: true,
    projectId: `regex-match-node-${suffix}-project`,
    projectPath: `/workflows/Match case ${suffix}.rivet-project`,
    title: `Match case ${suffix}`,
  });

  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await authenticateIfNeeded(page);
  await waitForDashboardReady(page);

  const editor = page.frameLocator('iframe.dashboard-editor-frame');
  await expect(editor.locator('.node-canvas')).toBeVisible({ timeout: 60_000 });
  return editor;
}

test('Match case groups match, trigger, and output settings and exposes custom-value inputs only when selected', async ({
  page,
}) => {
  const editor = await openProject(page, String(Date.now()));
  const canvas = editor.locator('.node-canvas');
  await canvas.click({ button: 'right', position: { x: 320, y: 260 } });

  const search = editor.getByPlaceholder('Type in node name...');
  await expect(search).toBeVisible();
  await search.fill('Match');
  const labelsInMenu = editor.locator('.context-menu-items .context-menu-label-text');
  const matchCase = labelsInMenu.filter({ hasText: /^Match case$/ });
  await expect(matchCase).toBeVisible();
  await expect(labelsInMenu.filter({ hasText: /Regex Match/i })).toHaveCount(0);
  await matchCase.click();

  const node = editor.locator('.node[data-nodeid]', {
    has: editor.locator('.node-title', { hasText: /^Match case$/ }),
  });
  const fields = node.locator('.llm-node-body-field');
  const labels = node.locator('.llm-node-body-label');
  await expect(node.locator('.llm-node-body-section')).toHaveCount(3);
  await expect(fields).toHaveText([
    'Match mode: Plain text',
    'Case sensitive: Yes',
    'Trigger: First matching case',
    'Output value: true',
  ]);
  await expect(labels).toHaveText(['Match mode:', 'Case sensitive:', 'Trigger:', 'Output value:']);
  for (const label of await labels.all()) {
    await expect(label).toHaveCSS('opacity', '0.6');
  }
  await expect(node.locator('.input-ports .port-label')).toHaveText(['Input']);
  await expect(node.locator('.llm-node-body-code-value')).toHaveText('true');

  await node.locator('.node-title').click();
  await expect(
    editor.getByText(
      'Use {{variable}} to add an input. JSONPath and @graphInputs, @context, and @globals are supported.',
    ),
  ).toHaveCount(0);
  const matchingSettings = editor.locator('.inline-editor-row', {
    has: editor.getByRole('group', { name: 'Match mode' }),
  });
  await expect(matchingSettings).toHaveCount(1);
  await expect(matchingSettings.locator('.row.segmented')).toHaveCount(1);
  await expect(matchingSettings.locator('.row.toggle')).toHaveCount(1);
  const [matchModeRowBox, caseSensitiveRowBox] = await Promise.all([
    matchingSettings.getByRole('group', { name: 'Match mode' }).boundingBox(),
    matchingSettings.locator('.toggle-editor-control-row').boundingBox(),
  ]);
  expect(matchModeRowBox).not.toBeNull();
  expect(caseSensitiveRowBox).not.toBeNull();
  expect(caseSensitiveRowBox!.x).toBeGreaterThan(matchModeRowBox!.x);
  expect(
    Math.abs(
      caseSensitiveRowBox!.y + caseSensitiveRowBox!.height / 2 - (matchModeRowBox!.y + matchModeRowBox!.height / 2),
    ),
  ).toBeLessThan(1);
  await expect(matchingSettings.getByRole('group', { name: 'Match mode' })).toHaveAttribute('data-wrap', 'false');
  const casesPanel = editor.getByRole('group', { name: 'Cases' });
  await expect(casesPanel).toHaveCount(1);
  await expect(casesPanel.locator('.collapsible-panel-static-label')).toHaveText('Cases');
  await expect(casesPanel.getByRole('button', { name: 'Cases' })).toHaveCount(0);
  await expect(casesPanel.locator('.collapsible-panel-static-content')).toHaveCSS('border-left-width', '1px');
  const firstCase = editor.locator('.string-list input').first();
  await firstCase.fill('Before {{expected}} after');
  await firstCase.press('End');
  await firstCase.press('!');
  await expect(firstCase).toHaveValue('Before {{expected}} after!');
  const highlightedCase = editor.locator('.string-list .interpolation-text-field').first();
  await expect(highlightedCase.locator('.interpolation-text-field-token')).toHaveText('{{expected}}');
  await expect(firstCase).toHaveCSS('font-family', /Roboto Mono/);
  await expect(firstCase).toHaveCSS('color', 'rgba(0, 0, 0, 0)');
  await firstCase.press('ControlOrMeta+a');
  expect(
    await firstCase.evaluate((input) => ({
      start: input.selectionStart,
      end: input.selectionEnd,
      foreground: getComputedStyle(input, '::selection').color,
    })),
  ).toEqual({ start: 0, end: 'Before {{expected}} after!'.length, foreground: 'rgba(0, 0, 0, 0)' });
  await expect(highlightedCase.locator('.interpolation-text-field-display')).toHaveCSS('font-family', /Roboto Mono/);
  await firstCase.fill(`${'prefix '.repeat(48)}{{expected}}`);
  await firstCase.press('End');
  await expect.poll(() => firstCase.evaluate((input) => input.scrollLeft)).toBeGreaterThan(0);
  const [highlightDisplayBox, highlightedTokenBox] = await Promise.all([
    highlightedCase.locator('.interpolation-text-field-display').boundingBox(),
    highlightedCase.locator('.interpolation-text-field-token').boundingBox(),
  ]);
  expect(highlightDisplayBox).not.toBeNull();
  expect(highlightedTokenBox).not.toBeNull();
  expect(highlightedTokenBox!.x + highlightedTokenBox!.width).toBeLessThanOrEqual(
    highlightDisplayBox!.x + highlightDisplayBox!.width + 1,
  );
  await expect(node.locator('.input-ports .port-label')).toHaveText(['Input', 'expected']);
  await expect(node.locator('.output-ports .port-label').first()).toHaveText(`${'prefix '.repeat(48)}{{expected}}`);
  const caseSensitive = editor.getByLabel('Case sensitive');
  await expect(caseSensitive).toBeChecked();
  await editor
    .locator('.toggle-editor-field', { has: editor.getByText('Case sensitive', { exact: true }) })
    .locator('.scalable-toggle')
    .click();
  await expect(caseSensitive).not.toBeChecked();
  await expect(fields.nth(1)).toHaveText('Case sensitive: No');
  await editor.getByRole('group', { name: 'Match mode' }).getByRole('button', { name: 'Regular expression' }).click();
  await expect(fields.nth(0)).toHaveText('Match mode: Regular expression');
  await expect(editor.getByLabel('Case sensitive')).toHaveCount(0);
  await expect(fields).toHaveText([
    'Match mode: Regular expression',
    'Trigger: First matching case',
    'Output value: true',
  ]);
  const triggerChoices = editor.getByRole('group', { name: 'Trigger' }).getByRole('button');
  await expect(triggerChoices).toHaveText(['First matching case', 'All matching cases']);
  await triggerChoices.filter({ hasText: 'All matching cases' }).click();
  await expect(fields.nth(1)).toHaveText('Trigger: All matching cases');

  const returnValueChoices = editor.getByRole('group', { name: 'Output value' }).getByRole('button');
  await expect(returnValueChoices).toHaveText(['True', 'Input value', 'Custom']);
  await expect(editor.getByRole('group', { name: 'Custom case values' })).toHaveCount(0);
  await returnValueChoices.filter({ hasText: /^Custom$/ }).click();
  await expect(fields).toHaveText([
    'Match mode: Regular expression',
    'Trigger: All matching cases',
    'Output value: Custom',
  ]);
  await expect(editor.getByRole('group', { name: 'Custom case values' })).toBeVisible();
  await expect(editor.getByText('Custom case values', { exact: true })).toHaveCount(0);
  await expect(node.locator('.input-ports .port-label')).toHaveText(['Input', 'expected', 'Output value']);

  await editor
    .getByRole('group', { name: 'Custom case values' })
    .getByRole('button', { name: 'Custom values per case' })
    .click();
  await expect(node.locator('.match-case-values-label')).toHaveText('Output values');

  await returnValueChoices.filter({ hasText: /^Input value$/ }).click();
  await expect(editor.getByRole('group', { name: 'Custom case values' })).toHaveCount(0);
  await expect(node.locator('.match-case-values-label')).toHaveCount(0);
  await expect(node.locator('.input-ports .port-label')).toHaveText(['Input', 'expected']);
});

test('Saved Regex Match (legacy) nodes keep their regex-only editor', async ({ page }) => {
  const legacy = MatchNodeImpl.create();
  legacy.visualData.x = 320;
  legacy.visualData.y = 260;
  const editor = await openProject(page, String(Date.now()), [legacy]);

  const node = editor.locator('.node[data-nodeid]', {
    has: editor.locator('.node-title', { hasText: /^Regex Match \(legacy\)$/ }),
  });
  await expect(node.locator('.llm-node-body-field')).toHaveText('Trigger: All matching cases');

  await node.hover();
  await node.locator('.edit-button').click();
  await expect(editor.getByText('Cases (regular expressions)', { exact: true })).toBeVisible();
  await expect(editor.getByRole('group', { name: 'Match mode' })).toHaveCount(0);
  await expect(editor.locator('.string-list .interpolation-text-field')).toHaveCount(0);
});
