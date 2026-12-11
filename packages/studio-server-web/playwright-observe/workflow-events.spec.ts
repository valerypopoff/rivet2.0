import { test, expect, type Page, type Download } from '@playwright/test';
import { parse as parseCsv } from 'csv-parse/browser/esm/sync';
import type { CombineQuery } from '../../studio-server-shared/workflow-events-combine';
import type { SavedWorkflowEventQueries } from '../../studio-server-shared/workflow-events-types';
import { authenticateIfNeeded, waitForDashboardReady } from './helpers/hostedEditorObserve';
import { installProjectSettingsRoutes, createProjectSettingsRouteTrackers } from './helpers/projectSettingsObserve';
import { ensureHaBrowserActionsVisible } from '../../../deploy/studio-server/scripts/lib/ha-browser-probe.mjs';

const row = {
  eventId: '12345678-1234-1234-1234-123456789abc',
  recordedAt: '2026-12-01T10:00:00.123456Z',
  eventName: 'workflow_step',
  source: 'editor-server',
  projectId: 'p',
  operationId: 'op',
  metadata: { projectName: 'Project', projectPath: '/projects/Project.rivet-project', correlationId: 'host-run-1' },
  data: { user_id: 123, text: '<script>not executable</script>' },
};
const result = (rows = [row]) => ({
  queriedAt: '2026-12-01T10:00:01Z',
  rows,
  groups: [],
  nextCursor: null,
  truncated: false,
});
async function csvRows(download: Download) {
  const stream = await download.createReadStream();
  if (!stream) throw Error('CSV download has no stream');
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  return parseCsv(Buffer.concat(chunks).toString('utf8'), { bom: true });
}

async function setup(page: Page) {
  await page.route('**/api/app-settings/workflow-event-queries', (route) =>
    route.fulfill({
      headers: { etag: '"queries-empty"' },
      json: { queries: [] },
    }),
  );
  await installProjectSettingsRoutes(
    page,
    {
      id: 'p',
      projectMetadataId: 'p',
      name: 'Project',
      fileName: 'Project.rivet-project',
      relativePath: 'Project.rivet-project',
      absolutePath: '/managed/Project.rivet-project',
      updatedAt: '',
      revisionId: 'r1',
      settings: { status: 'unpublished', endpointName: '', lastPublishedAt: null, publishedWebApps: [] },
    },
    createProjectSettingsRouteTrackers(),
  );
  await page.route('**/api/workflow-events/fields', (route) =>
    route.fulfill({
      json: {
        sampled: true,
        fields: [
          { field: { kind: 'data', path: ['user_id'] }, types: ['number'] },
          { field: { kind: 'data', path: ['text'] }, types: ['string'] },
        ],
        eventNames: ['workflow_step'],
        truncated: false,
      },
    }),
  );
}
async function open(page: Page) {
  await page.goto('/');
  await authenticateIfNeeded(page);
  await waitForDashboardReady(page);
  await page.getByRole('button', { name: 'Workflow events', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Workflow events', exact: true })).toBeVisible();
}

async function toggleColumns(page: Page, labels: string[]) {
  const select = page.getByRole('combobox', { name: 'Columns', exact: true });
  await select.click();
  const menu = page.locator('.workflow-event-select__menu');
  for (const label of labels) await menu.getByText(label, { exact: true }).click();
  await select.press('Escape');
}

function eventSelectControl(page: Page, label: string) {
  return page
    .locator('.workflow-event-select')
    .filter({
      has: page.getByRole('combobox', { name: label, exact: true }),
    })
    .locator('.workflow-event-select__control');
}

async function chooseEventOption(page: Page, label: string, option: string) {
  await eventSelectControl(page, label).click();
  await page.locator('.workflow-event-select__menu').getByText(option, { exact: true }).click();
}

test('run outcomes arrive later, support typed filters, and export numeric durations', async ({ page }) => {
  await setup(page);
  let finalResult: string | null = null;
  const queries: any[] = [];
  await page.route('**/api/workflow-events/query', (route) => {
    const query = route.request().postDataJSON();
    queries.push(query);
    const rootRunId = finalResult === null || finalResult === 'successful' ? 'successful-run' : `${finalResult}-run`;
    return route.fulfill({
      json: {
        ...result([
          {
            ...row,
            eventId: `event-${rootRunId}`,
            operationId: JSON.stringify([rootRunId, 'graph', 'event-node', 0]),
            metadata: {
              ...row.metadata,
              rootRunId,
              ...(query.includeRunMetadata ? { runResult: finalResult, runDurationMs: finalResult ? 1250 : null } : {}),
            },
          },
        ]),
        ...(query.includeRunMetadata ? { outcomeView: 'fixture-view' } : {}),
      },
    });
  });
  await open(page);
  await expect(page.getByRole('cell', { name: 'workflow_step', exact: true })).toBeVisible();
  await toggleColumns(page, ['Run result', 'Run time']);
  await expect(page.getByRole('cell', { name: 'Not available yet', exact: true })).toHaveCount(2);
  finalResult = 'successful';
  await page.getByRole('button', { name: 'Run query', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'Successful', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: '1.25s', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '+ Rule', exact: true }).click();
  await chooseEventOption(page, 'Field', 'Run result');
  await chooseEventOption(page, 'Operator', 'equals');
  await chooseEventOption(page, 'Value', 'Failed');
  finalResult = 'failed';
  await page.getByRole('button', { name: 'Run query', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'Failed', exact: true })).toBeVisible();
  expect(JSON.stringify(queries.at(-1).filter)).toContain('"value":"failed"');
  await chooseEventOption(page, 'Operator', 'is one of');
  await chooseEventOption(page, 'Value', 'Successful');
  await expect(page.locator('.workflow-event-select__menu')).toBeVisible();
  await page.getByRole('combobox', { name: 'Value', exact: true }).press('Escape');
  await expect(page.getByRole('heading', { name: 'Workflow events', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Run query', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'Failed', exact: true })).toBeVisible();
  expect(JSON.stringify(queries.at(-1).filter)).toContain('"value":["failed","successful"]');
  await chooseEventOption(page, 'Field', 'Run time (ms)');
  await chooseEventOption(page, 'Operator', 'greater than');
  await page.getByTitle('Value', { exact: true }).fill('1000');
  await page.getByRole('button', { name: 'Run query', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'Failed', exact: true })).toBeVisible();
  expect(JSON.stringify(queries.at(-1).filter)).toContain('"value":1000');
  finalResult = 'no-final-result';
  await page.getByRole('button', { name: 'Run query', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'No final result', exact: true })).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByTestId('workflow-events-export').click();
  const csv = await csvRows(await download);
  expect(csv[0].slice(-2)).toEqual(['Run result', 'Run time (ms)']);
  expect(csv[1].slice(-2)).toEqual(['no-final-result', '1250']);
  await page.screenshot({ path: test.info().outputPath('workflow-event-run-outcomes.png') });
});

test('sidebar actions start compact and expand or collapse without losing modal access', async ({ page }) => {
  await setup(page);
  await page.route('**/api/workflow-events/query', (route) => route.fulfill({ json: result() }));
  await page.goto('/');
  await authenticateIfNeeded(page);
  await waitForDashboardReady(page, { expandActions: false });
  const actions = page.getByRole('group', { name: 'Server actions', exact: true });
  const more = actions.getByRole('button', { name: 'Show all actions', exact: true });
  const collapse = actions.getByRole('button', { name: 'Collapse actions', exact: true });
  await expect(actions.getByRole('button')).toHaveCount(2);
  await expect(actions.getByRole('button', { name: 'Run recordings', exact: true })).toBeVisible();
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await expect(more.locator('svg')).toBeVisible();
  const compact = (await actions.boundingBox())!;
  await actions.screenshot({ path: test.info().outputPath('sidebar-actions-compact.png') });
  await more.click();
  await expect(collapse).not.toBeFocused();
  await expect(actions.locator('.panel-bottom-button-label:visible')).toHaveText([
    'Run recordings',
    'Run statistics',
    'Published',
    'Workflow events',
    'Scheduled runs',
    'Settings',
  ]);
  const expanded = (await actions.boundingBox())!,
    close = (await collapse.boundingBox())!,
    firstAction = (await actions.getByRole('button', { name: 'Run recordings', exact: true }).boundingBox())!;
  expect(expanded.height).toBeGreaterThan(compact.height + 100);
  expect(close.x + close.width).toBeGreaterThan(expanded.x + expanded.width - 35);
  expect(close.y).toBeLessThan(expanded.y + 20);
  expect(Math.abs(close.y - firstAction.y)).toBeLessThanOrEqual(2);
  expect(firstAction.x + firstAction.width).toBeLessThanOrEqual(close.x);
  await actions.screenshot({ path: test.info().outputPath('sidebar-actions-expanded.png') });
  await actions.getByRole('button', { name: 'Workflow events', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Workflow events', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Close workflow events', exact: true }).click();
  await expect(actions.getByRole('button', { name: 'Workflow events', exact: true })).toBeFocused();
  await collapse.click();
  await expect(more).not.toBeFocused();
  await expect(actions.getByRole('button')).toHaveCount(2);
  await more.focus();
  await page.keyboard.press('Enter');
  await expect(collapse).toBeFocused();
  await collapse.press('Space');
  await expect(more).toBeFocused();
  await ensureHaBrowserActionsVisible(page);
  await expect(actions.getByRole('button', { name: 'Run statistics', exact: true })).toBeVisible();
  await ensureHaBrowserActionsVisible(page);
  await expect(collapse).toBeVisible();
});

test('event columns extend outside the modal and its shared header stays fixed while scrolling', async ({ page }) => {
  await setup(page);
  await page.route('**/api/workflow-events/query', (route) => route.fulfill({ json: result() }));
  await page.setViewportSize({ width: 1440, height: 1400 });
  await open(page);
  const actions = await page.locator('.panel-bottom-actions .panel-bottom-button-label').allTextContents();
  await expect(page.getByText(/^Explore stored events\./)).toHaveCount(0);
  expect(actions.indexOf('Workflow events')).toBe(actions.indexOf('Published') + 1);
  await expect(page.getByRole('cell', { name: 'workflow_step', exact: true })).toBeVisible();
  const modal = page.getByTestId('workflow-events-modal');
  for (const name of ['Filters', 'Custom fields', 'Conditions']) {
    const panel = modal.getByRole('region', { name, exact: true });
    await expect(panel.getByRole('heading', { name, exact: true })).toBeVisible();
    await expect(panel).toHaveCSS('border-top-width', '1px');
  }
  await expect(modal.getByText(/^Field suggestions sample recent events/)).toHaveCount(0);
  await expect(modal.getByRole('region', { name: 'Conditions', exact: true }).locator('.ruleGroup').first()).toHaveCSS(
    'border-top-width',
    '0px',
  );
  const controlHeights = await modal
    .locator(
      '.workflow-events-controls > input, .workflow-events-controls label > input, .workflow-events-controls > button, .workflow-event-select__control, .workflow-events-controls > .segmented-control, .queryBuilder button',
    )
    .evaluateAll((controls) => controls.map((control) => control.getBoundingClientRect().height));
  expect(controlHeights.length).toBeGreaterThan(10);
  for (const height of controlHeights) expect(height).toBeCloseTo(42, 0);
  await expect(modal.locator('.workflow-events-saved')).toHaveCSS('border-bottom-width', '0px');
  const buttonStyle = (name: string) =>
    modal.getByRole('button', { name, exact: true }).evaluate((button) => {
      const style = getComputedStyle(button);
      return [style.backgroundColor, style.borderTopWidth, style.borderRadius, style.fontWeight];
    });
  const standardButton = await buttonStyle('Add field');
  expect(await buttonStyle('+ Rule')).toEqual(standardButton);
  expect(await buttonStyle('+ Group')).toEqual(standardButton);
  const labelPositions = await modal
    .locator('.workflow-events-controls > button, .queryBuilder button')
    .evaluateAll((buttons) =>
      buttons.map((button) => {
        const walker = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
        let text = walker.nextNode();
        while (text && !text.textContent?.trim()) text = walker.nextNode();
        if (!text) throw new Error('Expected a button label');
        const range = document.createRange();
        range.selectNodeContents(text);
        const label = range.getBoundingClientRect();
        const bounds = button.getBoundingClientRect();
        return { label: text.textContent, offset: (label.top + label.bottom - bounds.top - bounds.bottom) / 2 };
      }),
    );
  for (const { label, offset } of labelPositions) expect(Math.abs(offset), label ?? '').toBeLessThanOrEqual(2);
  await expect(modal.locator('.workflow-events-filters > label')).toContainText(['Source', 'Event name', 'Project ID']);
  await expect(modal.getByLabel('Data field path', { exact: true })).toHaveCSS('width', '340px');
  await expect(modal.locator('.workflow-events-results')).toHaveCSS('border-top-width', '0px');
  const datePositions = () =>
    modal.locator('.workflow-events-date-range input').evaluateAll((inputs) =>
      inputs.map((input) => {
        const box = input.getBoundingClientRect();
        return { top: box.top, left: box.left, right: box.right };
      }),
    );
  const dates = await datePositions();
  expect(dates[0]!.top).toBeCloseTo(dates[1]!.top, 0);
  expect(dates[0]!.right).toBeLessThan(dates[1]!.left);
  const header = modal.locator('.project-settings-modal-header-row');
  const heading = header.getByRole('heading', { name: 'Workflow events', exact: true });
  const styling = await heading.evaluate((element) => ({
    size: getComputedStyle(element).fontSize,
    expectedSize: getComputedStyle(document.documentElement)
      .getPropertyValue('--workflow-library-font-size-2xl')
      .trim(),
    margin: getComputedStyle(element).marginTop,
    separator: getComputedStyle(element.parentElement!).borderBottomWidth,
  }));
  expect(styling.size).toBe(styling.expectedSize);
  expect(styling.margin).toBe('0px');
  expect(styling.separator).toBe('1px');

  const source = page.getByRole('combobox', { name: 'Source', exact: true });
  await modal
    .locator('.workflow-event-select')
    .filter({ has: source })
    .locator('.workflow-event-select__control')
    .click();
  await expect(page.locator('.workflow-event-select__menu')).toBeVisible();
  await source.press('Escape');
  await expect(heading).toBeVisible();

  const select = page.getByRole('combobox', { name: 'Columns', exact: true });
  await select.click();
  const menu = page.locator('.workflow-event-select__menu');
  await expect(menu).toBeVisible();
  await expect
    .poll(() =>
      menu.evaluate((element) => {
        const dialog = document.querySelector('[data-testid="workflow-events-modal"]')!;
        const menuBounds = element.getBoundingClientRect(),
          dialogBounds = dialog.getBoundingClientRect();
        const hit = document.elementFromPoint(menuBounds.left + menuBounds.width / 2, menuBounds.bottom - 4);
        return !dialog.contains(element) && menuBounds.bottom > dialogBounds.bottom && element.contains(hit);
      }),
    )
    .toBe(true);
  await page.screenshot({ path: test.info().outputPath('columns-above-modal.png') });
  await menu.getByText('Data: text', { exact: true }).click();
  await select.press('Escape');
  await expect(heading).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'Data: text', exact: true })).toBeVisible();

  await page.setViewportSize({ width: 700, height: 650 });
  const narrowDates = await datePositions();
  expect(narrowDates[0]!.top).toBeCloseTo(narrowDates[1]!.top, 0);
  expect(narrowDates[0]!.right).toBeLessThan(narrowDates[1]!.left);
  const before = (await header.boundingBox())!;
  await modal.locator('.workflow-events-content').evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  const after = (await header.boundingBox())!,
    bounds = (await modal.boundingBox())!;
  expect(after.y).toBeCloseTo(before.y, 0);
  expect(Math.abs(after.width - bounds.width)).toBeLessThanOrEqual(2);
  await expect(modal.getByRole('button', { name: 'Close workflow events', exact: true })).toBeVisible();
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(700);
});

test('event columns allow multiple data fields and hiding every basic column without losing details', async ({
  page,
}) => {
  await setup(page);
  let reads = 0;
  await page.route('**/api/workflow-events/query', (route) => {
    reads++;
    return route.fulfill({ json: result() });
  });
  await open(page);
  await expect(page.getByRole('cell', { name: 'workflow_step', exact: true })).toBeVisible();
  await expect(page.getByText(/Saved on this server, including the date range/)).toHaveCount(0);
  const before = reads;
  await toggleColumns(page, ['Time (UTC)', 'Event', 'Project', 'Data: user_id', 'Data: text']);
  for (const name of ['Time (UTC)', 'Event', 'Project'])
    await expect(page.getByRole('columnheader', { name, exact: true })).toHaveCount(0);
  for (const name of ['Data: user_id', 'Data: text'])
    await expect(page.getByRole('columnheader', { name, exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: '123', exact: true })).toBeVisible();
  expect(reads).toBe(before);
  const expand = page.getByRole('button', { name: `Event details ${row.eventId}` });
  await expect(expand).toHaveCSS('width', '32px');
  await expect(expand).toHaveCSS('height', '32px');
  await expect(expand.locator('svg')).toBeVisible();
  await expect(expand).toHaveAttribute('aria-expanded', 'false');
  await expand.click();
  await expect(expand).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('.workflow-events pre')).toContainText('<script>not executable</script>');
  await toggleColumns(page, ['Data: user_id', 'Data: text']);
  await expect(page.getByRole('columnheader')).toHaveCount(1);
  await expect(page.getByRole('button', { name: `Event details ${row.eventId}` })).toBeVisible();
  await expect(page.getByTestId('workflow-events-export')).toBeDisabled();
  await page.getByRole('combobox', { name: 'Columns', exact: true }).press('Escape');
  await expect(page.getByRole('heading', { name: 'Workflow events', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Workflow events', exact: true }).click();
  await expect(page.getByRole('columnheader')).toHaveCount(1);
});

test('CSV downloads all matching pages and chosen columns with a loading button and no additional modal', async ({
  page,
}) => {
  await setup(page);
  const exports: Record<string, unknown>[] = [];
  let release: (() => void) | undefined;
  await page.route('**/api/workflow-events/query', async (route) => {
    const query = route.request().postDataJSON();
    if (query.limit !== 100) return route.fulfill({ json: result() });
    exports.push(query);
    if (!query.cursor) return route.fulfill({ json: { ...result(), nextCursor: 'export-page-2' } });
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return route.fulfill({
      json: result([
        { ...row, eventId: 'event-2', eventName: 'second', data: { user_id: 456, text: 'Text, "quoted"\nλ' } },
      ]),
    });
  });
  await open(page);
  await expect(page.getByRole('cell', { name: 'workflow_step', exact: true })).toBeVisible();
  await toggleColumns(page, ['Time (UTC)', 'Project', 'Data: text']);
  await page.getByLabel('Event name', { exact: true }).fill('exported-name');
  const downloaded = page.waitForEvent('download');
  const button = page.getByTestId('workflow-events-export');
  await button.click();
  await expect.poll(() => exports.length).toBe(2);
  try {
    await expect(button).toHaveAttribute('aria-busy', 'true');
    await expect(button).toBeDisabled();
    await expect(button.locator('svg')).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(1);
  } finally {
    release!();
  }
  const download = await downloaded;
  expect(download.suggestedFilename()).toMatch(/^workflow-events-.*\.csv$/);
  expect(await download.failure()).toBeNull();
  const rows = await csvRows(download);
  expect(rows).toEqual([
    ['Event', 'Data: text'],
    ['workflow_step', '<script>not executable</script>'],
    ['second', 'Text, "quoted"\nλ'],
  ]);
  expect(exports[0]).not.toHaveProperty('cursor');
  expect(exports[0]).toMatchObject({ eventName: 'exported-name' });
  expect(exports[1]).toMatchObject({ ...exports[0], cursor: 'export-page-2' });
  await expect(button).toHaveAttribute('aria-busy', 'false');
  await expect(page.getByRole('cell', { name: 'workflow_step', exact: true })).toBeVisible();
});

test('closing cancels CSV, temporary errors preserve rows and revoked access clears them', async ({ page }) => {
  await setup(page);
  let release: (() => void) | undefined;
  let exports = 0;
  let downloads = 0;
  page.on('download', () => downloads++);
  await page.route('**/api/workflow-events/query', async (route) => {
    const query = route.request().postDataJSON();
    if (query.limit !== 100) return route.fulfill({ json: result() });
    if (++exports === 1) {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      try {
        await route.fulfill({ json: result() });
      } catch {
        /* The export was cancelled. */
      }
      return;
    }
    return exports === 2
      ? route.fulfill({ status: 503, json: { error: 'Export is temporarily unavailable.' } })
      : route.fulfill({ status: 403, json: { error: 'Access revoked.' } });
  });
  await open(page);
  await expect(page.getByRole('cell', { name: 'workflow_step', exact: true })).toBeVisible();
  const button = page.getByTestId('workflow-events-export');
  await button.click();
  await expect.poll(() => exports).toBe(1);
  await page.getByRole('button', { name: 'Close workflow events' }).click();
  release!();
  await page.getByRole('button', { name: 'Workflow events', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'workflow_step', exact: true })).toBeVisible();
  await button.click();
  await expect(page.getByRole('alert')).toContainText('Export is temporarily unavailable');
  await expect(button).toHaveAttribute('aria-busy', 'false');
  await expect(page.getByRole('cell', { name: 'workflow_step', exact: true })).toBeVisible();
  await button.click();
  await expect(page.getByRole('alert')).toContainText('Access revoked');
  await expect(page.getByRole('cell', { name: 'workflow_step', exact: true })).toHaveCount(0);
  expect(exports).toBe(3);
  expect(downloads).toBe(0);
});

test.describe('Workflow event date ranges', () => {
  test.use({ timezoneId: 'America/New_York' });

  test('workflow events filter exact historical and future dates and show empty matches normally', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-11-01T06:30:42.123Z'));
    await setup(page);
    const queries: { from: string; to: string }[] = [];
    await page.route('**/api/workflow-events/query', (route) => {
      queries.push(route.request().postDataJSON());
      return route.fulfill({ json: result([]) });
    });
    await open(page);
    await expect(page.getByText('No matching stored events.', { exact: true })).toBeVisible();
    expect(queries).toEqual([
      expect.objectContaining({ from: '2026-10-31T06:31:00.000Z', to: '2026-11-01T06:31:00.000Z' }),
    ]);
    const future = await page.evaluate(() => {
      const from = new Date();
      from.setHours(0, 0, 0, 0);
      const to = new Date(from);
      to.setDate(to.getDate() + 3);
      const input = (date: Date) =>
        new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
      return { from: input(from), to: input(to) };
    });
    for (const range of [future, { from: '1800-01-01T00:00', to: '1800-01-02T00:00' }]) {
      await page.getByLabel('From (local time)', { exact: true }).fill(range.from);
      await page.getByLabel('To (exclusive, local time)', { exact: true }).fill(range.to);
      const expected = await page.evaluate(
        ({ from, to }) => ({ from: new Date(from).toISOString(), to: new Date(to).toISOString() }),
        range,
      );
      const before = queries.length;
      await page.getByRole('button', { name: 'Run query', exact: true }).click();
      await expect.poll(() => queries.length).toBe(before + 1);
      expect(queries.at(-1)).toMatchObject(expected);
      await expect(page.getByText('No matching stored events.', { exact: true })).toBeVisible();
      await expect(page.getByText(/Choose a valid range within event retention/)).toHaveCount(0);
    }
  });

  test('local date edits reject skipped clock times and prepare Events, Combine and field suggestions consistently', async ({
    page,
  }) => {
    await page.clock.setFixedTime(new Date('2026-03-08T07:30:42Z'));
    await setupMockCombine(page);
    const queries: { mode: string; from: string; to: string }[] = [];
    const fields: { mode?: string; from: string; to: string }[] = [];
    await page.route('**/api/workflow-events/query', (route) => {
      const q = route.request().postDataJSON();
      queries.push(q);
      return route.fulfill({
        json:
          q.mode === 'combine'
            ? { mode: 'combine', queriedAt: '2026-03-08T07:30:42Z', invalidKeys: [0, 0], rows: [] }
            : result(),
      });
    });
    await page.route('**/api/workflow-events/fields', (route) => {
      fields.push(route.request().postDataJSON());
      return route.fulfill({ json: { sampled: true, truncated: false, fields: [], eventNames: [] } });
    });
    await open(page);
    await expect(page.getByRole('cell', { name: 'workflow_step', exact: true })).toBeVisible();
    for (const mode of ['events', 'combine']) {
      if (mode === 'combine') {
        await page.getByRole('button', { name: 'Combine events', exact: true }).click();
        for (const n of [1, 2])
          await page
            .getByRole('region', { name: `Source ${n}`, exact: true })
            .getByRole('combobox', { name: 'Event name', exact: true })
            .fill(`parts-${n}`);
      }
      const from = page.getByLabel('From (local time)', { exact: true });
      const to = page.getByLabel('To (exclusive, local time)', { exact: true });
      await from.fill('2026-03-08T02:30');
      await to.fill('2026-03-08T03:30');
      await expect(from).toHaveValue('2026-03-08T02:30');
      const before = queries.length;
      await page.getByRole('button', { name: 'Run query', exact: true }).click();
      await expect(page.getByText('Choose a valid local date and time.', { exact: true })).toBeVisible();
      expect(queries).toHaveLength(before);
      const suggest = page
        .getByRole('region', { name: 'Source 1', exact: true })
        .getByRole('button', { name: 'Suggest fields' });
      if (mode === 'combine') {
        const beforeFields = fields.length;
        await suggest.click();
        await expect(page.getByText('Choose a valid local date and time.', { exact: true })).toBeVisible();
        expect(fields).toHaveLength(beforeFields);
      }
      await from.fill('2026-03-08T01:30:00.123');
      await to.fill('2026-03-08T03:30:00.456');
      const expected = { from: '2026-03-08T06:30:00.123Z', to: '2026-03-08T07:30:00.456Z' };
      if (mode === 'combine') {
        await suggest.click();
        await expect.poll(() => fields.filter((q) => q.mode === 'combine').length).toBe(1);
        expect(fields.at(-1)).toMatchObject(expected);
        await expect(suggest).toBeEnabled();
      }
      await page.getByRole('button', { name: 'Run query', exact: true }).click();
      await expect.poll(() => queries.length).toBe(before + 1);
      expect(queries.at(-1)).toMatchObject({ mode, ...expected });
    }
  });
});

test('workflow events filters, summaries, escaped details and retained modal state', async ({ page }) => {
  await setup(page);
  const queries: Record<string, unknown>[] = [];
  await page.route('**/api/workflow-events/query', (route) => {
    const query = route.request().postDataJSON();
    queries.push(query);
    return route.fulfill({
      json:
        query.mode === 'summary'
          ? { ...result([]), groups: [{ keys: [], count: '2' }], excludedCount: '1' }
          : query.cursor
            ? result([{ ...row, eventId: 'page-2', eventName: 'next-page-event' }])
            : { ...result(), nextCursor: 'page-2' },
    });
  });
  await open(page);
  await expect(page.getByRole('cell', { name: 'workflow_step', exact: true })).toBeVisible();
  await page.getByRole('button', { name: `Event details ${row.eventId}` }).click();
  await expect(page.locator('.workflow-events pre')).toContainText('<script>not executable</script>');
  await expect(page.locator('.workflow-events pre')).toContainText('/projects/Project.rivet-project');
  await page.getByRole('button', { name: 'Next page', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'next-page-event', exact: true })).toBeVisible();
  expect(queries.at(-1)?.cursor).toBe('page-2');
  await page.getByRole('button', { name: 'Previous page', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'workflow_step', exact: true })).toBeVisible();
  expect(queries.at(-1)?.cursor).toBeUndefined();
  const before = queries.length;
  await chooseEventOption(page, 'Source', 'editor-server');
  await chooseEventOption(page, 'Field type', 'number');
  await page.getByLabel('Data field path', { exact: true }).fill('custom_count');
  await page.getByRole('button', { name: 'Add field', exact: true }).click();
  const customFields = page.getByRole('region', { name: 'Custom fields', exact: true });
  await expect(customFields.getByRole('listitem')).toContainText('custom_count');
  await expect(customFields.getByRole('listitem').getByText('number', { exact: true })).toBeVisible();
  await page.getByLabel('Data field path', { exact: true }).fill('unused');
  await page.getByRole('button', { name: 'Add field', exact: true }).click();
  await expect(customFields.getByRole('listitem')).toHaveCount(2);
  const chips = await customFields.getByRole('listitem').evaluateAll((items) =>
    items.map((item) => {
      const box = item.getBoundingClientRect();
      return { top: box.top, height: box.height };
    }),
  );
  for (const chip of chips) expect(chip.height).toBeCloseTo(42, 0);
  expect(chips[0]!.top).toBeCloseTo(chips[1]!.top, 0);
  await customFields.getByRole('button', { name: 'Remove custom field unused', exact: true }).click();
  await expect(customFields.getByRole('listitem')).toHaveCount(1);
  await page.getByRole('button', { name: '+ Rule', exact: true }).click();
  await chooseEventOption(page, 'Field', 'Data: custom_count');
  await chooseEventOption(page, 'Operator', 'equals');
  await page.getByTitle('Value', { exact: true }).fill('5');
  await chooseEventOption(page, 'Combinator', 'OR');
  await page.getByLabel('Event name', { exact: true }).fill('workflow_step');
  expect(queries).toHaveLength(before);
  await expect(page.locator('.workflow-events').getByRole('status')).toContainText('out of date');
  await page.getByRole('button', { name: 'Summary', exact: true }).click();
  await chooseEventOption(page, 'Metric', 'Count distinct values');
  await chooseEventOption(page, 'Distinct field', 'Data: user_id');
  await page.getByRole('button', { name: 'Run query', exact: true }).click();
  await expect(page.getByRole('cell', { name: '2', exact: true })).toBeVisible();
  expect(queries.at(-1)).toMatchObject({
    eventName: 'workflow_step',
    mode: 'summary',
    metric: 'distinct',
    distinctField: { kind: 'data', path: ['user_id'] },
    filter: {
      combinator: 'and',
      rules: expect.arrayContaining([
        { field: { kind: 'metadata', name: 'source' }, operator: 'eq', value: 'editor-server' },
        { combinator: 'or', rules: [{ field: { kind: 'data', path: ['custom_count'] }, operator: 'eq', value: 5 }] },
      ]),
    },
  });
  await page.getByRole('button', { name: 'Close workflow events' }).click();
  await expect(page.getByRole('button', { name: 'Workflow events', exact: true })).toBeFocused();
  await page.getByRole('button', { name: 'Workflow events', exact: true }).click();
  await expect(page.getByLabel('Event name', { exact: true })).toHaveValue('workflow_step');
  await expect(customFields.getByRole('listitem')).toContainText('custom_count');
  await page.getByRole('button', { name: 'Events', exact: true }).click();
  await page.getByRole('button', { name: 'Run query', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'workflow_step', exact: true })).toBeVisible();
  const beforeRemoval = queries.length;
  await customFields.getByRole('button', { name: 'Remove custom field custom_count', exact: true }).click();
  await expect(customFields.getByRole('listitem')).toHaveCount(0);
  await expect(page.getByTitle('Value', { exact: true })).toHaveValue('5');
  await page.getByRole('button', { name: 'Run query', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Complete or remove the unfinished filter');
  expect(queries).toHaveLength(beforeRemoval);
  await page.setViewportSize({ width: 700, height: 700 });
  expect(await page.locator('.workflow-events').evaluate((el) => el.getBoundingClientRect().right <= innerWidth)).toBe(
    true,
  );
});

test('workflow events rejects late reads after replacement and reports errors without false empty results', async ({
  page,
}) => {
  await setup(page);
  let release: (() => void) | undefined;
  let calls = 0;
  await page.route('**/api/workflow-events/query', async (route) => {
    const n = ++calls;
    if (n === 2)
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    if (n === 4) return route.fulfill({ status: 429, json: { error: 'Workflow events are busy. Try again.' } });
    if (n === 5) return route.fulfill({ json: { rows: null } });
    try {
      await route.fulfill({ json: result([{ ...row, eventName: n === 2 ? 'late-result' : 'current-result' }]) });
    } catch {
      /* Replaced request was cancelled. */
    }
  });
  await open(page);
  await expect(page.getByText('current-result', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Run query', exact: true }).click();
  await expect.poll(() => calls).toBe(2);
  await expect(page.getByRole('button', { name: 'Run query', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Close workflow events' }).click();
  release!();
  await page.getByRole('button', { name: 'Workflow events', exact: true }).click();
  await expect.poll(() => calls).toBe(3);
  await expect(page.getByText('late-result', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Run query', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('busy');
  await expect(page.getByText('current-result', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Run query', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('invalid workflow events response');
  await expect(page.getByText('current-result', { exact: true })).toBeVisible();
});

test('workflow events reapplies edited filters after a failed initial load', async ({ page }) => {
  await setup(page);
  const queries: Record<string, unknown>[] = [];
  await page.route('**/api/workflow-events/query', (route) => {
    queries.push(route.request().postDataJSON());
    return queries.length === 1
      ? route.fulfill({ status: 503, json: { error: 'Unavailable' } })
      : route.fulfill({ json: result() });
  });
  await open(page);
  await expect(page.getByRole('alert')).toContainText('Unavailable');
  await page.getByLabel('Event name', { exact: true }).fill('workflow_step');
  await page.getByRole('button', { name: 'Close workflow events' }).click();
  await page.getByRole('button', { name: 'Workflow events', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'workflow_step', exact: true })).toBeVisible();
  expect(queries.at(-1)).toMatchObject({ eventName: 'workflow_step' });
});

test('workflow event settings explain an outdated API without guessing retention', async ({ page }) => {
  await setup(page);
  await page.route('**/api/app-settings/workflow-events', (route) =>
    route.fulfill({ json: { enabled: true, updatedAt: null, source: 'app-settings' } }),
  );
  await page.goto('/');
  await authenticateIfNeeded(page);
  await waitForDashboardReady(page);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'App settings', exact: true });
  await settings.getByRole('tab', { name: 'Workflow events', exact: true }).click();
  await expect(
    settings.getByText('Event retention requires an updated API server. Update the server and reload Settings.'),
  ).toBeVisible();
  await expect(settings.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
});

test(
  'workflow events settings persist and preserve stored events when recording is disabled',
  { tag: '@managed-workflow-events' },
  async ({ page }) => {
    expect(
      process.env.WORKFLOW_EVENTS_TEST_API,
      'The managed integration runner owns this PostgreSQL fixture.',
    ).toBeTruthy();
    await setup(page);
    for (const operation of ['query', 'fields'])
      await page.route(`**/api/workflow-events/${operation}`, async (route) => {
        const response = await route.fetch({
          url: `${process.env.WORKFLOW_EVENTS_TEST_API}/api/workflow-events/${operation}`,
        });
        await route.fulfill({ response });
      });
    await page.route('**/api/app-settings/workflow-events', async (route) => {
      const response = await route.fetch({
        url: `${process.env.WORKFLOW_EVENTS_TEST_API}/api/app-settings/workflow-events`,
      });
      await route.fulfill({ response });
    });
    await open(page);
    await page.getByLabel('Event name', { exact: true }).fill('workflow_event');
    await page.getByRole('button', { name: 'Run query', exact: true }).click();
    await expect(page.getByRole('cell', { name: 'workflow_event', exact: true })).toHaveCount(3);
    for (const [enabled, days] of [
      [false, 7],
      [true, 45],
    ] as const) {
      await page.getByRole('button', { name: 'Close workflow events' }).click();
      await page.getByRole('button', { name: 'Settings', exact: true }).click();
      const settings = page.getByRole('dialog', { name: 'App settings', exact: true });
      await settings.getByRole('tab', { name: 'Workflow events', exact: true }).click();
      await expect(
        settings.getByRole('button', { name: enabled ? 'Disabled' : 'Enabled', exact: true }),
      ).toHaveAttribute('aria-pressed', 'true');
      const retention = settings.getByLabel('Days retained', { exact: true });
      await expect(retention).toHaveValue(enabled ? '7' : '30');
      await retention.fill(String(days));
      await settings.getByRole('button', { name: enabled ? 'Enabled' : 'Disabled', exact: true }).click();
      await expect(retention).toHaveValue(String(days));
      if (!enabled) {
        await retention.fill('0');
        await settings.getByRole('button', { name: 'Save', exact: true }).click();
        await expect(settings.getByText('Event retention must be 1–3650 whole days.', { exact: true })).toBeVisible();
        await retention.fill(String(days));
      }
      await settings.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(settings.getByText('Saved.', { exact: true })).toBeVisible();
      await settings.getByRole('button', { name: 'Close app settings' }).click();
      await page.getByRole('button', { name: 'Workflow events', exact: true }).click();
      await expect(page.getByRole('cell', { name: 'workflow_event', exact: true })).toHaveCount(3);
      await expect(page.getByText(/New event recording is disabled/)).toHaveCount(0);
    }
    await page.reload();
    await authenticateIfNeeded(page);
    await waitForDashboardReady(page);
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const settings = page.getByRole('dialog', { name: 'App settings', exact: true });
    await settings.getByRole('tab', { name: 'Workflow events', exact: true }).click();
    await expect(settings.getByLabel('Days retained', { exact: true })).toHaveValue('45');
    await expect(settings.getByRole('button', { name: 'Enabled', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  },
);

test('saved event queries retain unused custom fields through reopen, update and reload', async ({ page }) => {
  await setup(page);
  let stored: SavedWorkflowEventQueries = { queries: [] };
  let revision = 0,
    reads = 0;
  await page.route('**/api/app-settings/workflow-event-queries', (route) => {
    if (route.request().method() === 'PATCH') {
      stored = route.request().postDataJSON();
      revision++;
    }
    return route.fulfill({ headers: { etag: `"queries-${revision}"` }, json: stored });
  });
  await page.route('**/api/workflow-events/query', (route) => {
    reads++;
    return route.fulfill({ json: result() });
  });
  await open(page);
  await expect(page.getByRole('cell', { name: 'workflow_step', exact: true })).toBeVisible();
  const declared = [
    { field: { kind: 'data' as const, path: ['planned_count'] }, type: 'number' },
    { field: { kind: 'data' as const, path: ['planned_flag'] }, type: 'boolean' },
    { field: { kind: 'data' as const, path: ['literal.dot'] }, type: 'string' },
  ];
  for (const { field, type } of declared) {
    await chooseEventOption(page, 'Field type', type);
    await page.getByLabel('Data field path', { exact: true }).fill(JSON.stringify(field.path));
    await page.getByRole('button', { name: 'Add field', exact: true }).click();
  }
  await page.getByLabel('Query name', { exact: true }).fill('Planned fields');
  await page.getByRole('button', { name: 'Save query', exact: true }).click();
  await expect.poll(() => revision).toBe(1);
  expect(stored.queries[0]!.definition.fieldTypes).toEqual(declared);
  await expect(page.getByText('Saved queries updated.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Close workflow events' }).click();
  const beforeReopen = reads;
  await page.getByRole('button', { name: 'Workflow events', exact: true }).click();
  await expect.poll(() => reads).toBe(beforeReopen + 1);
  await expect(page.getByRole('button', { name: 'Run query', exact: true })).toBeEnabled();
  const before = reads;
  await chooseEventOption(page, 'Saved queries', 'Planned fields');
  const custom = page.getByRole('region', { name: 'Custom fields', exact: true });
  await expect(custom.getByRole('listitem')).toHaveCount(3);
  for (const { field, type } of declared) {
    const item = custom.getByRole('listitem').filter({ hasText: field.path[0]! });
    await expect(item.getByText(type, { exact: true })).toBeVisible();
  }
  expect(reads).toBe(before);
  await page.getByRole('button', { name: 'Update query', exact: true }).click();
  await expect.poll(() => revision).toBe(2);
  expect(stored.queries[0]!.definition.fieldTypes).toEqual(declared);
  await custom.getByRole('button', { name: 'Remove custom field planned_flag', exact: true }).click();
  await page.getByRole('button', { name: 'Update query', exact: true }).click();
  await expect.poll(() => revision).toBe(3);
  expect(stored.queries[0]!.definition.fieldTypes).toEqual([declared[0], declared[2]]);
  await page.reload();
  await authenticateIfNeeded(page);
  await waitForDashboardReady(page);
  await page.getByRole('button', { name: 'Workflow events', exact: true }).click();
  await chooseEventOption(page, 'Saved queries', 'Planned fields');
  await expect(custom.getByRole('listitem')).toHaveCount(2);
  await expect(custom.getByRole('button', { name: 'Remove custom field planned_flag', exact: true })).toHaveCount(0);
  for (const n of [0, 2]) {
    const { field, type } = declared[n]!;
    await expect(
      custom.getByRole('listitem').filter({ hasText: field.path[0]! }).getByText(type, { exact: true }),
    ).toBeVisible();
  }
});

test('custom-field limits preserve existing fields and allow replacement and explicit removal', async ({ page }) => {
  await setup(page);
  const stored: SavedWorkflowEventQueries = {
    queries: [
      {
        id: '12345678-1234-4234-8234-123456789abc',
        name: 'Full field catalog',
        definition: {
          query: { from: '2026-12-01T00:00:00Z', to: '2026-12-02T00:00:00Z', mode: 'events' },
          source: '',
          projectId: '',
          columns: ['time', 'event', 'project'],
          fieldTypes: [
            { field: { kind: 'metadata', name: 'runDurationMs' }, type: 'number' },
            ...Array.from({ length: 256 }, (_, n) => ({
              field: { kind: 'data' as const, path: [`field_${n}`] },
              type: 'number' as const,
            })),
          ],
        },
      },
    ],
  };
  await page.route('**/api/app-settings/workflow-event-queries', (route) =>
    route.fulfill({ headers: { etag: '"full"' }, json: stored }),
  );
  let reads = 0;
  await page.route('**/api/workflow-events/query', (route) => {
    reads++;
    return route.fulfill({ json: result() });
  });
  await open(page);
  await expect(page.getByRole('cell', { name: 'workflow_step', exact: true })).toBeVisible();
  const before = reads;
  await chooseEventOption(page, 'Saved queries', 'Full field catalog');
  const custom = page.getByRole('region', { name: 'Custom fields', exact: true });
  await expect(custom.getByRole('listitem')).toHaveCount(256);
  const path = page.getByLabel('Data field path', { exact: true });
  await path.fill('new_field');
  await page.getByRole('button', { name: 'Add field', exact: true }).click();
  await expect(
    page.getByText('Use at most 256 custom fields. Remove one before adding another.', { exact: true }),
  ).toBeVisible();
  await expect(path).toHaveValue('new_field');
  await expect(custom.getByRole('listitem')).toHaveCount(256);
  await expect(custom.getByRole('button', { name: 'Remove custom field field_0', exact: true })).toBeVisible();
  await chooseEventOption(page, 'Field type', 'boolean');
  await path.fill('field_0');
  await page.getByRole('button', { name: 'Add field', exact: true }).click();
  await expect(path).toHaveValue('');
  await expect(custom.getByRole('listitem')).toHaveCount(256);
  const replaced = custom.getByRole('listitem').filter({
    has: page.getByRole('button', { name: 'Remove custom field field_0', exact: true }),
  });
  await expect(replaced.getByText('boolean', { exact: true })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await custom.getByRole('button', { name: 'Remove custom field field_1', exact: true }).click();
  await path.fill('new_field');
  await page.getByRole('button', { name: 'Add field', exact: true }).click();
  await expect(custom.getByRole('listitem')).toHaveCount(256);
  await expect(custom.getByRole('button', { name: 'Remove custom field new_field', exact: true })).toBeVisible();
  await expect(replaced.getByText('boolean', { exact: true })).toBeVisible();
  expect(reads).toBe(before);
});

test(
  'named event queries persist across reload, restore without running, update and delete',
  { tag: '@managed-workflow-events' },
  async ({ page }) => {
    expect(process.env.WORKFLOW_EVENTS_TEST_API, 'The managed runner owns saved-query persistence.').toBeTruthy();
    await setup(page);
    await page.route('**/api/app-settings/workflow-event-queries', async (route) => {
      const response = await route.fetch({
        url: `${process.env.WORKFLOW_EVENTS_TEST_API}/api/app-settings/workflow-event-queries`,
      });
      await route.fulfill({ response });
    });
    let reads = 0;
    await page.route('**/api/workflow-events/query', (route) => {
      reads++;
      return route.fulfill({ json: result() });
    });
    await open(page);
    await toggleColumns(page, ['Time (UTC)', 'Data: user_id', 'Data: text']);
    await page.getByLabel('Event name', { exact: true }).fill('workflow_step');
    await page.getByRole('button', { name: 'Summary', exact: true }).click();
    await chooseEventOption(page, 'Metric', 'Count distinct values');
    await chooseEventOption(page, 'Distinct field', 'Data: user_id');
    await page.getByLabel('Query name', { exact: true }).fill('Users by workflow');
    await page.getByRole('button', { name: 'Save query', exact: true }).click();
    await expect(page.getByText('Saved queries updated.', { exact: true })).toBeVisible();
    await page.reload();
    await authenticateIfNeeded(page);
    await waitForDashboardReady(page);
    await page.getByRole('button', { name: 'Workflow events', exact: true }).click();
    await expect(page.getByRole('cell', { name: 'workflow_step', exact: true })).toBeVisible();
    const before = reads;
    await page.getByRole('combobox', { name: 'Saved queries', exact: true }).click();
    await expect(page.locator('.workflow-event-select__option')).toHaveCount(2);
    await page.locator('.workflow-event-select__menu').getByText('Users by workflow', { exact: true }).click();
    await expect(page.getByLabel('Event name', { exact: true })).toHaveValue('workflow_step');
    await expect(
      page.locator('.workflow-event-select').filter({ has: page.getByLabel('Metric', { exact: true }) }),
    ).toContainText('Count distinct values');
    await expect(
      page.locator('.workflow-event-select').filter({ has: page.getByLabel('Distinct field', { exact: true }) }),
    ).toContainText('Data: user_id');
    expect(reads).toBe(before);
    await page.getByRole('button', { name: 'Events', exact: true }).click();
    await expect(page.getByRole('columnheader', { name: 'Time (UTC)', exact: true })).toHaveCount(0);
    for (const name of ['Event', 'Project', 'Data: user_id', 'Data: text'])
      await expect(page.getByRole('columnheader', { name, exact: true })).toBeVisible();
    await page.getByLabel('Query name', { exact: true }).fill('Updated query');
    await page.getByRole('button', { name: 'Update query', exact: true }).click();
    await expect(
      page
        .locator('.workflow-event-select')
        .filter({ has: page.getByRole('combobox', { name: 'Saved queries', exact: true }) }),
    ).toContainText('Updated query');
    await page.getByRole('button', { name: 'Delete saved query', exact: true }).click();
    await page.getByRole('combobox', { name: 'Saved queries', exact: true }).click();
    await expect(page.locator('.workflow-event-select__option')).toHaveCount(1);
    await page.getByRole('combobox', { name: 'Saved queries', exact: true }).press('Escape');
    await expect(page.getByLabel('Event name', { exact: true })).toHaveValue('workflow_step');
  },
);

test(
  'Combine saves a business-key join, shows typed values, and exports the current draft in one fresh read',
  { tag: '@managed-workflow-events' },
  async ({ page }) => {
    expect(process.env.WORKFLOW_EVENTS_TEST_API, 'Disposable managed PostgreSQL is required.').toBeTruthy();
    // Non-HTTPS LAN dashboards still have getRandomValues, but no native randomUUID.
    await page.addInitScript(() => Object.defineProperty(Crypto.prototype, 'randomUUID', { value: undefined }));
    await setup(page);
    const base = process.env.WORKFLOW_EVENTS_TEST_API!;
    let joins = 0;
    for (const suffix of [
      'workflow-events/capabilities',
      'workflow-events/query',
      'app-settings/workflow-event-combinations',
    ]) {
      await page.route('**/api/' + suffix, async (route) => {
        if (suffix.endsWith('/query')) {
          if (route.request().postDataJSON().mode !== 'combine') return route.fulfill({ json: result() });
          joins++;
        }
        await route.fulfill({ response: await route.fetch({ url: base + '/api/' + suffix }) });
      });
    }
    await open(page);
    const modal = page.getByRole('dialog');
    await modal.getByRole('button', { name: 'Combine events', exact: true }).click();
    await chooseEventOption(page, 'Match on', 'Fields I choose');
    for (const [i, event, key] of [
      [1, 'combine_left', 'order_id'],
      [2, 'combine_right', 'orderId'],
    ] as const) {
      const source = modal.getByRole('region', { name: 'Source ' + i, exact: true });
      await source.getByRole('combobox', { name: 'Event name', exact: true }).fill(event);
      for (const path of i === 1 ? [key, 'flag'] : [key]) {
        await source.getByLabel('Data path', { exact: true }).fill(path);
        await source.getByRole('button', { name: 'Add field' }).click();
      }
      await chooseEventOption(page, 'Key 1 for Source ' + i, key);
    }
    await chooseEventOption(page, 'Field for column 1', 'Source 1 · flag');
    await chooseEventOption(page, 'Field for column 2', 'Source 2 · orderId');
    await modal.getByLabel('Column heading', { exact: true }).nth(1).fill('Order ID');
    await modal.getByLabel('Query name', { exact: true }).fill('Combined browser fixture');
    await modal.getByRole('button', { name: 'Save query', exact: true }).click();
    await expect(modal.getByText('Saved queries updated.')).toBeVisible();
    await modal.getByRole('button', { name: 'Close workflow events' }).click();
    await page.getByRole('button', { name: 'Workflow events', exact: true }).click();
    await chooseEventOption(page, 'Saved queries', 'Combined browser fixture');
    await expect(modal.getByLabel('Event name', { exact: true }).first()).toHaveValue('combine_left');
    expect(joins).toBe(0);
    await modal.getByRole('button', { name: 'Run query', exact: true }).click();
    await expect(modal.getByText(/61 combined rows/)).toBeVisible();
    const rows = modal.locator('tbody tr');
    await expect(rows.nth(0).getByRole('cell').nth(1)).toHaveText('"false"');
    await expect(rows.nth(1).getByRole('cell').nth(1)).toHaveText('false');
    await expect(rows.nth(0).getByRole('cell').nth(2)).toHaveText('"61"');
    await modal.getByRole('button', { name: 'Next page' }).click();
    await expect(modal.locator('tbody tr')).toHaveCount(11);
    expect(joins).toBe(1);
    await modal.getByLabel('Column heading', { exact: true }).nth(1).fill('Export order ID');
    const downloading = page.waitForEvent('download');
    await modal.getByRole('button', { name: 'Download CSV' }).click();
    const csv = await csvRows(await downloading);
    expect(csv).toHaveLength(62);
    expect(csv[0]).toEqual(['Source 1 · flag', 'Export order ID']);
    expect(csv.slice(1)).toEqual(Array.from({ length: 61 }, (_, i) => ['false', String(61 - i)]));
    await expect(modal.getByRole('columnheader', { name: 'Order ID', exact: true })).toBeVisible();
    expect(joins).toBe(2);
    // A fresh access check must clear sensitive rows and never download the old result.
    await page.route('**/api/workflow-events/query', (route) =>
      route.fulfill({ status: 403, json: { error: 'Access revoked' } }),
    );
    await modal.getByRole('button', { name: 'Download CSV' }).click();
    await expect(modal.getByRole('alert')).toContainText('Access revoked');
    await expect(modal.locator('table')).toHaveCount(0);
  },
);

async function setupMockCombine(page: Page) {
  await setup(page);
  await page.route('**/api/workflow-events/capabilities', (r) =>
    r.fulfill({ json: { protocol: 1, canBrowse: true, canRecord: false, canCombine: true, retentionDays: 30 } }),
  );
  await page.route('**/api/app-settings/workflow-event-combinations', (r) =>
    r.fulfill({ headers: { etag: '"empty"' }, json: { queries: [] } }),
  );
}

test('Workflow events sections fold independently without clearing drafts or running queries', async ({ page }) => {
  await setupMockCombine(page);
  let queries = 0;
  await page.route('**/api/workflow-events/query', (route) => {
    queries++;
    return route.fulfill({ json: result() });
  });
  await open(page);
  const modal = page.getByTestId('workflow-events-modal');
  await expect(modal.getByRole('cell', { name: 'workflow_step', exact: true })).toBeVisible();
  const initialQueries = queries;
  const eventName = modal.getByLabel('Event name', { exact: true });
  const customPath = modal.getByLabel('Data field path', { exact: true });
  await eventName.fill('retained_event');
  await customPath.fill('customer.id');
  const conditions = modal.getByRole('region', { name: 'Conditions', exact: true });
  await conditions.getByRole('button', { name: '+ Rule', exact: true }).click();

  for (const [name, content] of [
    ['Filters', eventName],
    ['Custom fields', customPath],
    ['Conditions', conditions.getByRole('button', { name: '+ Rule', exact: true })],
  ] as const) {
    const toggle = modal.getByRole('button', { name, exact: true });
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(content).toBeVisible();
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(content).toBeHidden();
    await expect(modal.getByRole('heading', { name, exact: true })).toBeVisible();
  }
  const filtersToggle = modal.getByRole('button', { name: 'Filters', exact: true });
  const customToggle = modal.getByRole('button', { name: 'Custom fields', exact: true });
  await filtersToggle.focus();
  await page.keyboard.press('Tab');
  await expect(customToggle).toBeFocused();
  await filtersToggle.press('Enter');
  await expect(filtersToggle).toHaveAttribute('aria-expanded', 'true');
  await expect(filtersToggle).toBeFocused();
  await expect(eventName).toHaveValue('retained_event');
  await customToggle.press('Space');
  await expect(customToggle).toHaveAttribute('aria-expanded', 'true');
  await expect(customPath).toHaveValue('customer.id');
  await modal.getByRole('button', { name: 'Conditions', exact: true }).click();
  await expect(conditions.getByRole('combobox', { name: 'Field', exact: true })).toHaveCount(1);

  await modal.getByRole('button', { name: 'Combine events', exact: true }).click();
  const base = modal.getByRole('region', { name: 'Source 1', exact: true });
  await expect(base.getByRole('heading', { level: 3 })).toHaveText('Base source: Source 1');
  await base.getByLabel('Event name', { exact: true }).fill('base_event');
  await base.getByLabel('Data path', { exact: true }).fill('unfinished.path');
  const additional = modal.getByRole('region', { name: 'Source 2', exact: true });
  await additional.getByLabel('Source name').fill(' ');
  await expect(additional.getByRole('heading', { level: 3 })).toHaveText('Additional source: Source 2');
  await additional.getByLabel('Source name').fill('Payments');
  await expect(additional.getByRole('heading', { level: 3 })).toHaveText('Additional source: Payments');

  const matchControl = eventSelectControl(page, 'Match on');
  await matchControl.click();
  const menu = page.locator('.workflow-event-select__menu');
  await expect(menu).toBeVisible();
  for (const [region, content] of [
    ['Match on', matchControl],
    ['Source 1', base.getByLabel('Event name', { exact: true })],
    ['Source 2', additional.getByLabel('Source name')],
    ['Columns', modal.getByRole('button', { name: 'Add column', exact: true })],
    [
      'Result conditions',
      modal.getByRole('region', { name: 'Result conditions' }).getByRole('button', { name: '+ Rule', exact: true }),
    ],
  ] as const) {
    const toggle = modal
      .getByRole('region', { name: region, exact: true })
      .getByRole('heading', { level: 3 })
      .getByRole('button');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(content).toBeHidden();
    await expect(menu).toBeHidden();
    await toggle.press('Enter');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(content).toBeVisible();
  }
  await expect(base.getByLabel('Event name', { exact: true })).toHaveValue('base_event');
  await expect(base.getByLabel('Data path', { exact: true })).toHaveValue('unfinished.path');

  await modal.getByRole('button', { name: 'Add source', exact: true }).click();
  const third = modal.getByRole('region', { name: 'Source 3', exact: true });
  const sourceName = 'Shipments ' + 'W'.repeat(90);
  await third.getByLabel('Source name').fill(sourceName);
  await third.getByLabel('Data path', { exact: true }).fill('delivery.id');
  await third.getByRole('heading', { level: 3 }).getByRole('button').click();
  await additional.getByRole('button', { name: 'Remove source', exact: true }).click();
  const moved = modal.getByRole('region', { name: 'Source 2', exact: true });
  const movedToggle = moved.getByRole('heading', { level: 3 }).getByRole('button');
  await expect(movedToggle).toHaveText('Additional source: ' + sourceName);
  await expect(movedToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(moved.getByLabel('Data path', { exact: true })).toBeHidden();
  expect(await moved.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await movedToggle.press('Enter');
  await expect(moved.getByLabel('Data path', { exact: true })).toHaveValue('delivery.id');
  expect(queries).toBe(initialQueries);
});

test('removing a field used by folded result conditions blocks Combine until the field is restored', async ({
  page,
}) => {
  await setupMockCombine(page);
  const queries: CombineQuery[] = [];
  await page.route('**/api/workflow-events/query', (route) => {
    const query = route.request().postDataJSON();
    if (query.mode !== 'combine') return route.fulfill({ json: result() });
    queries.push(query);
    return route.fulfill({
      json: { mode: 'combine', queriedAt: new Date().toISOString(), invalidKeys: [0, 0], rows: [] },
    });
  });
  await open(page);
  const modal = page.getByTestId('workflow-events-modal');
  await modal.getByRole('button', { name: 'Combine events', exact: true }).click();
  for (const name of ['Source 1', 'Source 2'])
    await modal.getByRole('region', { name, exact: true }).getByLabel('Event name', { exact: true }).fill('parts');
  const base = modal.getByRole('region', { name: 'Source 1', exact: true });
  await base.getByLabel('Data path', { exact: true }).fill('amount');
  await chooseEventOption(page, 'Data type for Source 1', 'number');
  await base.getByRole('button', { name: 'Add field', exact: true }).click();
  const conditions = modal.getByRole('region', { name: 'Result conditions', exact: true });
  await conditions.getByRole('button', { name: '+ Rule', exact: true }).click();
  await chooseEventOption(page, 'Field', 'Source 1 · amount');
  await chooseEventOption(page, 'Operator', 'greater than');
  await conditions.getByTitle('Value', { exact: true }).fill('100');
  const run = modal.getByRole('button', { name: 'Run query', exact: true });
  await run.click();
  await expect.poll(() => queries.length).toBe(1);
  await expect(run).toBeEnabled();

  await conditions.getByRole('heading', { level: 3 }).getByRole('button').click();
  await base.getByRole('button', { name: 'Remove amount', exact: true }).click();
  await run.click();
  await expect(modal.getByRole('alert')).toContainText('Choose a current source and field');
  expect(queries).toHaveLength(1);
  await base.getByLabel('Data path', { exact: true }).fill('amount');
  await base.getByRole('button', { name: 'Add field', exact: true }).click();
  await run.click();
  await expect.poll(() => queries.length).toBe(2);
  expect(queries[1]!.filter).toEqual(queries[0]!.filter);
});

test('switching event views with an open selector leaves Escape usable after reopening', async ({ page }) => {
  await setupMockCombine(page);
  await page.route('**/api/workflow-events/query', (route) => route.fulfill({ json: result() }));
  await open(page);
  const modal = page.getByTestId('workflow-events-modal');
  const menu = page.locator('.workflow-event-select__menu');
  await modal.getByRole('combobox', { name: 'Columns', exact: true }).click();
  await expect(menu).toBeVisible();
  await modal.getByRole('button', { name: 'Combine events', exact: true }).click();
  await expect(menu).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(modal).toBeHidden();
  await page.getByRole('button', { name: 'Workflow events', exact: true }).click();
  await expect(modal.getByRole('region', { name: 'Source 1', exact: true })).toBeVisible();
  await eventSelectControl(page, 'Match on').click();
  await expect(menu).toBeVisible();
  await modal.getByRole('button', { name: 'Events', exact: true }).click();
  await expect(menu).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(modal).toBeHidden();
});

test('a closed Combine export cannot download or repopulate rows after reopening', async ({ page }) => {
  await setupMockCombine(page);
  let started = 0,
    downloads = 0,
    release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  page.on('download', () => downloads++);
  await page.route('**/api/workflow-events/query', async (route) => {
    if (route.request().postDataJSON().mode !== 'combine') return route.fulfill({ json: result() });
    const n = ++started;
    if (n === 1) await held;
    try {
      await route.fulfill({
        json: {
          mode: 'combine',
          queriedAt: new Date().toISOString(),
          invalidKeys: [0, 0],
          rows: [{ counts: [1, 1], cells: [['Fresh'], [n]] }],
        },
      });
    } catch {
      /* Request was cancelled by the close. */
    }
  });
  await open(page);
  const modal = page.getByTestId('workflow-events-modal');
  await modal.getByRole('button', { name: 'Combine events', exact: true }).click();
  for (const name of ['Source 1', 'Source 2'])
    await modal
      .getByRole('region', { name, exact: true })
      .getByRole('combobox', { name: 'Event name', exact: true })
      .fill('parts');
  await modal.getByRole('button', { name: 'Download CSV' }).click();
  await expect.poll(() => started).toBe(1);
  await modal.getByRole('button', { name: 'Close workflow events' }).click();
  await page.getByRole('button', { name: 'Workflow events', exact: true }).click();
  await expect(modal.getByRole('button', { name: 'Run query', exact: true })).toBeVisible();
  release();
  await modal.getByRole('button', { name: 'Run query', exact: true }).click();
  await expect(modal.getByRole('cell', { name: '2', exact: true })).toBeVisible();
  expect(started).toBe(2);
  expect(downloads).toBe(0);
});

test('Combine ignores field suggestions overtaken by date or custom-field edits', async ({ page }) => {
  await setupMockCombine(page);
  let release!: () => void,
    queries = 0;

  await page.route('**/api/workflow-events/fields', async (route) => {
    if (route.request().postDataJSON().mode !== 'combine') return route.fallback();
    const i = ++queries;
    if (i !== 2)
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    await route.fulfill({
      json: {
        sampled: true,
        truncated: false,
        eventNames: ['parts'],
        fields: [{ field: { kind: 'data', path: [i === 1 ? 'oldRange' : 'newRange'] }, types: ['string'] }],
      },
    });
  });
  await open(page);
  const modal = page.getByTestId('workflow-events-modal');
  await modal.getByRole('button', { name: 'Combine events', exact: true }).click();
  const source = modal.getByRole('region', { name: 'Source 1', exact: true });
  await source.getByRole('combobox', { name: 'Event name', exact: true }).fill('parts');
  const suggest = source.getByRole('button', { name: 'Suggest fields' });
  await suggest.click();
  await expect.poll(() => queries).toBe(1);
  const from = modal.getByLabel('From (local time)', { exact: true });
  const later = new Date(Date.parse((await from.inputValue()) + 'Z') + 60000).toISOString().slice(0, 16);
  await from.fill(later);
  release();
  await expect(suggest).toBeEnabled();
  await expect(source.getByText('oldRange', { exact: true })).toHaveCount(0);
  await suggest.click();
  await expect(source.getByText('newRange', { exact: true })).toBeVisible();
  await suggest.click();
  await expect.poll(() => queries).toBe(3);
  await source.getByRole('button', { name: 'Remove newRange', exact: true }).click();
  release();
  await expect(suggest).toBeEnabled();
  await expect(source.getByText('newRange', { exact: true })).toHaveCount(0);
});

for (const operation of ['read', 'write'] as const) {
  test(`a denied ordinary saved-query ${operation} clears rows and preserves the edited query`, async ({ page }) => {
    await setup(page);
    let deny!: () => void;
    const gate = new Promise<void>((resolve) => {
      deny = resolve;
    });
    const submitted: Record<string, unknown>[] = [];
    let downloads = 0,
      releaseCsv!: () => void;
    const csvGate = new Promise<void>((resolve) => {
      releaseCsv = resolve;
    });
    page.on('download', () => downloads++);
    await page.route('**/api/app-settings/workflow-event-queries', async (route) => {
      if (operation === 'write' && route.request().method() === 'GET') return route.fallback();
      await gate;
      await route.fulfill({ status: operation === 'read' ? 401 : 403, json: { error: 'Saved query access denied' } });
    });
    await page.route('**/api/workflow-events/query', async (route) => {
      const query = route.request().postDataJSON();
      if (query.limit === 100) {
        await csvGate;
        return route.fulfill({ json: result() }).catch(() => {}); // Browser may already have aborted.
      }
      submitted.push(query);
      return route.fulfill({ json: result() });
    });
    await open(page);
    const cell = page.getByRole('cell', { name: 'workflow_step', exact: true });
    await expect(cell).toBeVisible();
    await page.getByLabel('Event name', { exact: true }).fill('draft-event');
    if (operation === 'write') await page.getByLabel('Query name', { exact: true }).fill('keep this draft');
    await page.getByRole('button', { name: '+ Rule', exact: true }).click();
    await chooseEventOption(page, 'Field', 'Data: user_id');
    await page.getByTitle('Value', { exact: true }).fill('17');
    const exportButton = page.getByTestId('workflow-events-export');
    if (operation === 'write') {
      await exportButton.click();
      await expect(exportButton).toHaveAttribute('aria-busy', 'true');
      await page.getByRole('button', { name: 'Save query', exact: true }).click();
    }
    deny();
    try {
      await expect(page.getByRole('alert')).toContainText('Saved query access denied');
      await expect(exportButton).toHaveAttribute('aria-busy', 'false');
    } finally {
      releaseCsv();
    }
    await expect(cell).toHaveCount(0);
    if (operation === 'write')
      await expect(page.getByLabel('Query name', { exact: true })).toHaveValue('keep this draft');
    await expect(page.locator('datalist option[value="workflow_step"]')).toHaveCount(0);
    expect(submitted).toHaveLength(1);
    await page.getByRole('button', { name: 'Run query', exact: true }).click();
    await expect(cell).toBeVisible();
    expect(submitted.at(-1)).toMatchObject({
      eventName: 'draft-event',
      filter: { rules: [{ field: { kind: 'data', path: ['user_id'] }, value: 17 }] },
    });
    expect(downloads).toBe(0);
  });
}

test('Combine source and result conditions only offer operators supported by the field type', async ({ page }) => {
  await setupMockCombine(page);
  await page.route('**/api/workflow-events/query', (route) => route.fulfill({ json: result() }));
  await open(page);
  await page.getByRole('button', { name: 'Combine events', exact: true }).click();
  const source = page.getByRole('region', { name: 'Source 1', exact: true });
  const resultConditions = page.getByRole('heading', { name: 'Result conditions', exact: true }).locator('..');
  await source.getByLabel('Data path', { exact: true }).fill('flag');
  await chooseEventOption(page, 'Data type for Source 1', 'boolean');
  await source.getByRole('button', { name: 'Add field', exact: true }).click();
  for (const block of [source, resultConditions])
    await block.getByRole('button', { name: '+ Rule', exact: true }).click();
  const common = ['equals', 'does not equal', 'is one of', 'is not one of'];
  const presence = ['is missing', 'exists', 'is null', 'is not null'];
  const numeric = ['greater than', 'at least', 'less than', 'at most'];
  const text = ['contains', 'starts with', 'ends with'];
  for (const [block, field, extra] of [
    [source, 'flag', []],
    [source, 'Run time (ms)', numeric],
    [resultConditions, 'Source 1 · Time (UTC)', text],
    [resultConditions, 'Source 1 · Match count', numeric],
    [resultConditions, 'Source 1 · Run result', []],
  ] as const) {
    await block.getByRole('combobox', { name: 'Field', exact: true }).click();
    const menu = page.locator('.workflow-event-select__menu');
    await menu.getByText(field, { exact: true }).click();
    const operator = block.getByRole('combobox', { name: 'Operator', exact: true });
    await operator.click();
    await expect(menu.locator('.workflow-event-select__option')).toHaveText([...common, ...extra, ...presence]);
    await operator.press('Escape');
  }
});

test('a saved-query denial after switching to Combine invalidates retained ordinary event suggestions', async ({
  page,
}) => {
  await setupMockCombine(page);
  await page.route('**/api/workflow-events/query', (r) => r.fulfill({ json: result() }));
  let deny!: () => void;
  const pending = new Promise<void>((resolve) => {
    deny = resolve;
  });
  await page.route('**/api/app-settings/workflow-event-queries', async (r) => {
    if (r.request().method() === 'GET') return r.fallback();
    await pending;
    return r.fulfill({ status: 403, json: { error: 'Access revoked' } });
  });
  await open(page);
  await expect(page.getByRole('cell', { name: 'workflow_step', exact: true })).toBeVisible();
  await page.getByLabel('Query name', { exact: true }).fill('pending save');
  await page.getByRole('button', { name: 'Save query', exact: true }).click();
  await page.getByRole('button', { name: 'Combine events', exact: true }).click();
  const suggestions = page.getByRole('region', { name: 'Source 1', exact: true }).locator('datalist option');
  try {
    await expect(suggestions).toHaveText(['workflow_step']);
  } finally {
    deny();
  }
  await expect(suggestions).toHaveCount(0);
});
