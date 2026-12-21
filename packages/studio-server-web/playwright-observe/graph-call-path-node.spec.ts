import { expect, test } from '@playwright/test';
import { openNodeTestProject } from './helpers/hostedEditorObserve';

test('Debug nodes expose their ports, documentation and run activity', async ({ page }) => {
  const editor = await openNodeTestProject(
    page,
    'debug',
    [
      {
        id: 'excluded-preview',
        type: 'text',
        title: 'Excluded output',
        disabled: true,
        visualData: { x: 30, y: 500, width: 200 },
        data: { text: 'Must not appear as an executed value' },
      },
    ],
    { workflowEvents: true },
  );
  const canvas = editor.locator('.node-canvas');
  await canvas.click({ button: 'right', position: { x: 320, y: 260 } });

  const labels = editor.locator('.context-menu-items .context-menu-label-text');
  await labels.filter({ hasText: /^Add node$/ }).click();
  const search = editor.getByPlaceholder('Type in node name...');
  async function addByName(name: string) {
    await search.fill(name);
    await labels.filter({ hasText: name }).click();
    return editor
      .locator('.node[data-nodeid]')
      .filter({ has: editor.locator('.node-title').getByText(name, { exact: true }) });
  }

  const node = await addByName('Graph Call Path');
  await expect(node.locator('.port-label', { hasText: /^Current Graph Name$/ })).toHaveCount(1);
  await expect(node.locator('.port-label', { hasText: /^Graph Path$/ })).toHaveCount(1);
  await node.locator('.node-title').click();
  await expect(editor.locator('.node-doc-link')).toHaveAttribute('href', /\/node-reference\/graph-call-path$/);

  await canvas.click({ button: 'right', position: { x: 620, y: 260 } });
  await labels.filter({ hasText: /^Add node$/ }).click();
  const projectNameNode = await addByName('Project Name');
  await expect(projectNameNode.locator('.port-label', { hasText: /^Project Name$/ })).toHaveCount(1);

  await canvas.click({ position: { x: 350, y: 480 } });
  await canvas.click({ button: 'right', position: { x: 350, y: 480 }, timeout: 10_000 });
  const costNode = await addByName('AI Cost');
  await expect(costNode.locator('.debug-node-title-icon')).toHaveAttribute('aria-hidden', 'true');
  await expect(costNode.locator('.input-ports .port-label')).toHaveCount(0);
  await expect(costNode.locator('.conditional-if-port')).toHaveCount(0);
  await expect(costNode.locator('.output-ports .port-label')).toHaveText(['LLM cost', 'Decision AI cost', 'Sum cost']);
  await expect(costNode.locator('.node-body')).toContainText('Observed AI estimates (USD)');
  await expect(costNode.locator('.node-body')).toContainText('Current project subtree');
  await costNode.locator('.node-title').click();
  await expect(editor.locator('.node-doc-link')).toHaveAttribute('href', /\/node-reference\/ai-cost$/);
  await editor.getByText('Conditional node', { exact: true }).click();
  await expect(costNode.locator('.conditional-if-port')).toBeVisible();
  await expect(costNode.locator('.input-ports .port-label')).toHaveCount(0);
  await editor.getByText('Conditional node', { exact: true }).click();
  await expect(costNode.locator('.conditional-if-port')).toHaveCount(0);
  await canvas.click({ position: { x: 350, y: 750 } });
  await editor.getByRole('button', { name: 'Run project', exact: true }).click();
  await editor.getByRole('button', { name: 'Open Run Activity', exact: true }).click({ timeout: 10_000 });
  const activity = editor.locator('[aria-label="Run Activity"]');
  const preview = (hasText: string) =>
    activity.locator('.run-activity-row').filter({ hasText }).locator('.run-activity-preview');
  await expect(preview('AI Cost')).toHaveText('0');
  await expect(preview('Excluded output')).toHaveText('Not ran');
  await activity.getByRole('button', { name: 'Close Run Activity', exact: true }).click();
  await expect(activity).toBeHidden();
  await canvas.click({ button: 'right', position: { x: 750, y: 600 } });
  const record = await addByName('Record workflow event');
  await record.locator('.node-title').click();
  await expect(editor.locator('.node-doc-link')).toHaveAttribute('href', /\/node-reference\/record-event$/);
});

test('build a workflow event query, reopen its typed filters and parameterize the resulting JSON', async ({ page }) => {
  const editor = await openNodeTestProject(page, 'event-query', [], { workflowEvents: true });
  await editor.locator('.node-canvas').click({ button: 'right', position: { x: 500, y: 250 } });
  const labels = editor.locator('.context-menu-items .context-menu-label-text');
  await labels.filter({ hasText: /^Add node$/ }).click();
  await labels.filter({ hasText: /^Debug$/ }).click();
  await expect(labels.filter({ hasText: /^Record workflow event$/ })).toBeVisible();
  await labels.filter({ hasText: /^Query workflow events$/ }).click();
  const reader = editor.locator('.node[data-nodeid]').filter({ hasText: 'Query workflow events' });
  const outputs = reader.locator('.output-ports .port-label');
  const results = ['Events', 'Has more', 'Next query'];
  await expect(outputs).toHaveText(results);
  const body = reader.locator('.node-body pre');
  await expect
    .poll(() =>
      body.evaluate(
        (pre) => new Set([...pre.querySelectorAll('span')].map((token) => getComputedStyle(token).color)).size,
      ),
    )
    .toBeGreaterThan(1);
  await expect(body).toContainText(/"last":\s*\{\n\s+"amount"/, { useInnerText: true });
  await reader.locator('.node-title').click();
  await expect(editor.locator('.node-doc-link')).toHaveAttribute('href', /\/query-workflow-events$/);
  await page.route('**/api/workflow-events/fields', (route) =>
    route.fulfill({
      json: {
        sampled: true,
        truncated: false,
        eventNames: ['visit'],
        fields: [{ field: { kind: 'data', path: ['score'] }, types: ['number'] }],
      },
    }),
  );
  const build = editor.getByRole('button', { name: 'Build query', exact: true });
  await build.click();
  const dialog = editor.getByRole('dialog', { name: 'Build event query' });
  const eventName = dialog.getByLabel('Event name', { exact: true });
  const apply = dialog.getByRole('button', { name: 'Apply query' });
  await eventName.fill('visit');
  await dialog.getByLabel('Period length').fill('7');
  await dialog.getByLabel('Project ID').fill('  ');
  await expect(apply).toBeDisabled();
  await dialog.getByLabel('Project ID').fill('demo');
  await dialog.getByLabel('Event limit').fill('150');
  await dialog.getByLabel('Include run result and time').check();
  await dialog.getByRole('button', { name: 'Find fields' }).click();
  const conditions = dialog.getByRole('region', { name: 'Event conditions' });
  await conditions.getByRole('button', { name: '+ Rule', exact: true }).click();
  await dialog.getByRole('combobox', { name: 'Field', exact: true }).click();
  await editor.locator('.workflow-event-select__menu').getByText('Data: score', { exact: true }).click();
  await dialog.getByRole('textbox', { name: 'Value', exact: true }).fill('42');
  const preview = dialog.getByLabel('Query JSON');
  const json = await preview.innerText();
  expect(JSON.parse(json)).toMatchObject({
    limit: 150,
    includeRunMetadata: true,
    last: { amount: 7, unit: 'hours' },
    projectId: 'demo',
    eventName: 'visit',
    filter: { rules: [{ field: { kind: 'data', path: ['score'] }, value: 42 }] },
  });
  await apply.click();
  await expect(body).toContainText('"visit"');
  await build.click();
  await expect(preview).toHaveText(json);
  await expect(dialog.getByRole('textbox', { name: 'Value', exact: true })).toHaveValue('42');
  await eventName.fill('discard');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(editor.locator('.monaco-editor .view-lines')).toContainText('visit');
  await editor.locator('.monaco-editor textarea').focus();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText(json.replace(/"value":\s*42\b/, '"value": {{score}}'));
  const inputs = reader.locator('.input-ports .port-label');
  await expect(inputs).toHaveText('score');
  await build.click();
  await dialog.getByRole('button', { name: 'Back to JSON' }).click();
  await editor.locator('.use-input-toggle button').click();
  await expect(inputs).toHaveText('Query');
  await expect(reader.locator('.node-body')).toContainText('Query from input');
  await expect(build).toBeHidden();
  await editor.getByRole('button', { name: 'Error behavior', exact: true }).and(editor.locator('button')).click();
  const catchFailures = editor.getByText('Catch all query failures', { exact: true });
  await catchFailures.click();
  await expect(outputs).toHaveText([...results, 'Query error']);
  await editor.locator('.use-input-toggle button').click();
  await expect(inputs).toHaveText('score');
  await expect(outputs).toHaveText([...results, 'Query error']);
  await catchFailures.click();
  await expect(outputs).toHaveText(results);
});
