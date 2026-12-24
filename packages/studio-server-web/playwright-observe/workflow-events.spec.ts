import { buffer } from 'node:stream/consumers';
import { test, expect, type Page, type Download, type Locator } from '@playwright/test';
import { parse as parseCsv } from 'csv-parse/browser/esm/sync';
import type { CombineQuery } from '../../studio-server-shared/workflow-events-combine';
import type { AnalysisLibrary, AnalysisQuery, NamedEntity } from '../../studio-server-shared/workflow-events-analytics';
import type {
  SavedEventDefinition,
  SavedQueryEntry,
  SavedWorkflowEventQueries,
  WorkflowEventVariables,
  WorkflowEventQuery,
  WorkflowEventRow,
} from '../../studio-server-shared/workflow-events-types';
import { authenticateIfNeeded, mockDashboardShell, waitForDashboardReady } from './helpers/hostedEditorObserve';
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
const result = (rows: WorkflowEventRow[] = [row]) => ({
  queriedAt: '2026-12-01T10:00:01Z',
  rows,
  groups: [],
  nextCursor: null,
  truncated: false,
});
async function csvRows(download: Download) {
  const csv = await buffer(await download.createReadStream());
  return parseCsv(csv.toString('utf8'), { bom: true });
}

// Count painted marks in one vertical slice of the PNG. Use the live mark's
// position and color so this works across themes and export resolutions.
async function chartPngBands(chart: Locator, mark: Locator) {
  const pending = chart.page().waitForEvent('download');
  await chart.getByRole('button', { name: 'Download chart as PNG' }).click();
  const download = await pending;
  expect(download.suggestedFilename()).toBe('workflow-events-chart.png');
  const png = await buffer(await download.createReadStream());
  expect(png.subarray(0, 8)).toEqual(Buffer.from('89504e470d0a1a0a', 'hex'));

  return mark.evaluate(async (el, data) => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + data;
    await image.decode();
    const block = el.closest('.event-chart')!.getBoundingClientRect();
    const rect = el.getBoundingClientRect();
    const x = (rect.left + rect.width / 2 - block.left) / block.width;
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = image.height;
    const ctx = canvas.getContext('2d')!;
    const style = getComputedStyle(el);
    ctx.fillStyle = el instanceof SVGElement ? style.fill : style.backgroundColor;
    ctx.fillRect(0, 0, 1, 1);
    const [color] = new Uint32Array(ctx.getImageData(0, 0, 1, 1).data.buffer);
    ctx.drawImage(image, -Math.floor(image.width * x), 0);
    const pixels = new Uint32Array(ctx.getImageData(0, 0, 1, image.height).data.buffer);
    return pixels.reduce((n, pixel, i) => n + Number(pixel === color && pixels[i - 1] !== color), 0);
  }, png.toString('base64'));
}

async function setup(
  page: Page,
  { combine = false, rows = [row], analytics = false, savedQueries = [] as SavedQueryEntry[] } = {},
) {
  await mockDashboardShell(page);
  const queries: WorkflowEventQuery[] = [];
  await page.route('**/api/workflow-events/query', (route) => {
    const query = route.request().postDataJSON();
    queries.push(query);
    if (query.mode === 'analytics')
      return route.fulfill({
        json: {
          mode: 'analytics',
          matched: '0',
          invalidKeys: '0',
          excluded: '0',
          queriedAt: result().queriedAt,
          rows: [],
        },
      });
    return route.fulfill({ json: result(query.mode === 'summary' ? [] : rows) });
  });
  await page.route('**/api/workflow-events/capabilities', (route) =>
    route.fulfill({
      json: {
        protocol: 1,
        canBrowse: true,
        canRecord: false,
        canCombine: combine,
        canCompareQueries: true,
        canAnalyze: analytics,
        canUseVariables: true,
        canSplitByTime: true,
        retentionDays: 30,
      },
    }),
  );
  if (combine)
    await page.route('**/api/app-settings/workflow-event-combinations', (route) =>
      route.fulfill({ headers: { etag: '"empty"' }, json: { queries: [] } }),
    );
  await page.route('**/api/app-settings/workflow-event-variables', (route) =>
    route.fulfill({ headers: { etag: '"empty"' }, json: { variables: [] } }),
  );
  let saved: SavedWorkflowEventQueries = { queries: savedQueries };
  let revision = 0;
  await page.route('**/api/app-settings/workflow-event-queries', (route) => {
    if (route.request().method() === 'PATCH') {
      saved = route.request().postDataJSON();
      revision++;
    }
    return route.fulfill({ headers: { etag: `"queries-${revision}"` }, json: saved });
  });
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
  return queries;
}

async function setupManaged(page: Page, ...paths: string[]) {
  const api = process.env.WORKFLOW_EVENTS_TEST_API;
  if (!api) throw new Error('The managed integration runner must supply the disposable Workflow events API.');
  const queries = await setup(page);
  for (const path of paths)
    await page.route('**/api/' + path, async (route) => {
      const response = await route.fetch({ url: `${api}/api/${path}` });
      await route.fulfill({ response });
    });
  return queries;
}

// Exercise the operator projection using definitions saved through the real editor.
async function dashboardPreview(
  page: Page,
  name: string,
  kind: 'query' | 'report' | 'combine',
  type: 'eventChart' | 'eventTable',
  timeZone?: string,
) {
  const url = process.env.WORKFLOW_EVENTS_TEST_API + '/api/workflow-events/dashboard';
  const response = await page.request.get(url);
  await expect(response).toBeOK();
  const catalog = (await response.json()) as { id: string; kind: string; name: string }[];
  const selected = catalog.find((item) => item.kind === kind && item.name === name);
  expect(selected).toBeDefined();
  const preview = await page.request.post(url, { data: { type, saved: { kind, id: selected!.id }, timeZone } });
  await expect(preview).toBeOK();
  return preview.json();
}

async function openDashboard(page: Page) {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await authenticateIfNeeded(page);
  await waitForDashboardReady(page);
}

async function open(page: Page) {
  await openDashboard(page);
  await page.getByRole('button', { name: 'Workflow events', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Workflow events', exact: true })).toBeVisible();
}

async function openEventSettings(page: Page) {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'App settings', exact: true });
  await settings.getByRole('tab', { name: 'Workflow events', exact: true }).click();
  return settings;
}

async function mockEventSettings(page: Page, outdated = false) {
  const writes: unknown[] = [];
  let current = { enabled: true, retentionDays: outdated ? undefined : 30 };
  await page.route('**/api/app-settings/workflow-events', (route) => {
    const request = route.request();
    if (request.method() !== 'GET') {
      const draft = request.postDataJSON();
      writes.push(draft);
      if (draft.retentionDays === 0) return route.fulfill({ status: 400, json: { error: 'Invalid retention' } });
      current = draft;
    }
    return route.fulfill({ json: { ...current, updatedAt: null, source: 'app-settings' } });
  });
  return writes;
}

async function reopenEventsAndWaitForQuery(page: Page) {
  const refreshed = page.waitForResponse('**/api/workflow-events/query');
  await page.getByRole('button', { name: 'Workflow events', exact: true }).click();
  return (await refreshed).request().postDataJSON() as WorkflowEventQuery;
}

async function submitQuery(page: Page) {
  const request = page.waitForRequest('**/api/workflow-events/query');
  await page.getByRole('button', { name: 'Run query', exact: true }).click();
  return (await request).postDataJSON() as WorkflowEventQuery | CombineQuery;
}

function descriptionField(page: Page) {
  return page.getByTestId('workflow-events-modal').getByRole('textbox', { name: 'Description', exact: true });
}

async function saveEventQuery(page: Page, name: string, description?: string) {
  await page.getByLabel('Query name', { exact: true }).fill(name);
  if (description !== undefined) await descriptionField(page).fill(description);
  await page.getByRole('button', { name: 'Save query', exact: true }).click();
  await expect(eventSelectControl(page, 'Saved queries')).toContainText(name);
}

async function addUserIdCondition(page: Page) {
  await page.getByRole('button', { name: 'Summary', exact: true }).click();
  await chooseEventOption(page, 'Metric', 'Count distinct values');
  await chooseEventOption(page, 'Distinct field', 'Data: user_id');
  const panel = page.getByRole('region', { name: 'Value conditions', exact: true });
  await panel.getByRole('button', { name: '+ Rule', exact: true }).click();
  return panel;
}

async function whileReadPending(
  page: Page,
  trigger: Locator,
  action: (() => Promise<void>) | undefined,
  json: unknown = result(),
  url = '**/api/workflow-events/query',
) {
  const gate = Promise.withResolvers<void>();
  await page.route(
    url,
    async (route) => {
      await gate.promise;
      await route.fulfill({ json });
    },
    { times: 1 },
  );
  const [request] = await Promise.all([page.waitForRequest(url), trigger.click()]);
  try {
    await action?.();
  } finally {
    gate.resolve();
  }
  return request.response();
}

async function expectCancelledRead(...args: Parameters<typeof whileReadPending>) {
  expect(await whileReadPending(...args)).toBeNull();
}

async function expectFullWidthColumns(page: Page) {
  const results = (await page.locator('.workflow-events-results').boundingBox())!;
  const picker = (await page.locator('.workflow-events-columns .workflow-event-select__control').boundingBox())!;
  expect(picker.x).toBeCloseTo(results.x, 0);
  expect(picker.width).toBeCloseTo(results.width, 0);
}

async function toggleColumns(page: Page, labels: string[]) {
  const toggle = page.getByRole('button', { name: 'Choose columns', exact: true });
  if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
  const select = page.getByRole('combobox', { name: 'Columns', exact: true });
  await select.click();
  const menu = page.locator('.workflow-event-select__menu');
  for (const label of labels) await menu.getByText(label, { exact: true }).click();
  await select.press('Escape');
}

function eventSelectControl(page: Page, label: string, scope: Page | Locator = page) {
  return scope
    .locator('.workflow-event-select')
    .filter({
      has: page.getByRole('combobox', { name: label, exact: true }),
    })
    .locator('.workflow-event-select__control');
}

async function chooseEventOption(page: Page, label: string, option: string, scope?: Locator) {
  await eventSelectControl(page, label, scope).click();
  await page.locator('.workflow-event-select__menu').getByText(option, { exact: true }).click();
}

async function expectSentence(page: Page, text: string) {
  // Move focus out of the pickers so their screen reader announcements aren't part of the sentence.
  await page.getByRole('button', { name: 'Run report' }).focus();
  await expect(page.getByRole('group', { name: 'Report sentence' })).toContainText(text);
}

async function setupAnalytics(page: Page, entities: NamedEntity[] = [], reports: AnalysisLibrary['reports'] = []) {
  const queries = await setup(page, { analytics: true });
  await page.route('**/api/app-settings/workflow-event-analytics', (route) =>
    route.fulfill({ headers: { etag: '"one"' }, json: { entities, reports } }),
  );
  return queries;
}

async function openAnalytics(page: Page) {
  await page.getByRole('button', { name: 'Entity analytics', exact: true }).click();
  await expect(page.getByLabel('Report name', { exact: true })).toBeEnabled();
}

async function chooseLast(page: Page, amount: number, unit: 'hours' | 'days' | 'weeks' | 'months') {
  const bar = page.locator('.workflow-events-results-bar');
  await bar.getByRole('button', { name: 'Last', exact: true }).click();
  await chooseEventOption(page, 'Period unit', unit);
  await bar.getByRole('spinbutton', { name: 'Period length' }).fill(String(amount));
}

async function expectExactDates(page: Page, from: string, to: string) {
  await page.getByRole('button', { name: 'Exact dates' }).click();
  await expect(page.getByLabel('From (local time)', { exact: true })).toHaveValue(from);
  await expect(page.getByLabel('To (exclusive, local time)', { exact: true })).toHaveValue(to);
}

async function submitReport(page: Page) {
  const sent = page.waitForRequest(
    (r) => r.url().endsWith('/workflow-events/query') && r.postDataJSON().mode === 'analytics',
  );
  await page.getByRole('button', { name: 'Run report' }).click();
  return (await sent).postDataJSON() as AnalysisQuery;
}

test('a retained analytics draft cannot overwrite a newer report after switching modes or a conflict', async ({
  page,
}) => {
  await setup(page, { analytics: true });
  const id = 'e58d250b-40c6-4832-9b08-db35ff032717';
  let version = 1;
  const copy = Promise.withResolvers<void>();
  await page.route('**/api/app-settings/workflow-event-analytics', async (route) => {
    if (route.request().method() === 'PATCH') {
      if (version === 2) {
        version++;
        return route.fulfill({ status: 409, json: { error: 'Conflict' } });
      }
      await copy.promise;
      return route.fulfill({ headers: { etag: '"v4"' }, json: route.request().postDataJSON() });
    }
    const source = { from: '2026-12-01T00:00:00Z', to: '2026-12-02T00:00:00Z', eventName: 'turn-' + version };
    return route.fulfill({
      headers: { etag: `"v${version}"` },
      json: {
        entities: [],
        reports: [
          {
            id,
            name: 'Turns',
            fields: [],
            query: { mode: 'analytics', property: 'events', statistic: 'count', source },
          },
        ],
      },
    });
  });
  await open(page);
  await expect(page.locator('datalist option[value="workflow_step"]')).toHaveCount(1);
  await openAnalytics(page);
  await chooseEventOption(page, 'Saved reports', 'Turns');
  const eventName = page.getByLabel('Event name', { exact: true });
  await eventName.fill('local');
  await page.getByRole('button', { name: 'Events mode' }).click();
  version++;
  await openAnalytics(page);
  const update = page.getByRole('button', { name: 'Update report' });
  const remove = page.getByRole('button', { name: 'Delete saved report' });
  await expect(update).toBeDisabled();
  await expect(remove).toBeDisabled();
  await expect(eventName).toHaveValue('local');
  await page.getByRole('button', { name: 'Reload latest' }).click();
  await expect(eventName).toHaveValue('turn-2');
  await update.click();
  await expect(page.getByRole('button', { name: 'Keep as a copy' })).toBeVisible();
  await expect(remove).toBeDisabled();
  await page.getByRole('button', { name: 'Keep as a copy' }).click();
  await page.getByLabel('Report name', { exact: true }).fill('My copy');
  const request = page.waitForRequest((r) => r.url().endsWith('/workflow-event-analytics') && r.method() === 'PATCH');
  await page.getByRole('button', { name: 'Save report' }).click();
  const patch = await request;
  expect(patch.headers()['if-match']).toBe('"v3"');
  expect(patch.postDataJSON().reports).toMatchObject([
    { id, query: { source: { eventName: 'turn-3' } } },
    { name: 'My copy', query: { source: { eventName: 'turn-2' } } },
  ]);
  await eventName.fill('still editing');
  copy.resolve();
  await expect(update).toBeEnabled();
  await expect(eventName).toHaveValue('still editing');
  await expect(page.getByText('Saved', { exact: true })).toHaveCount(0);
});

test('charts count all pages, respect applied filters and reuse the returned summary for time series', async ({
  page,
}) => {
  await setup(page);
  const counts = [0, 4, 2, 15, 29, 16, 2, 14, 14];
  const completions = [0, 1, 2, 3, null, 1, 2, 3, 0];
  const requests: WorkflowEventQuery[] = [];
  await page.route('**/api/workflow-events/query', (route) => {
    const q = route.request().postDataJSON() as WorkflowEventQuery;
    requests.push(q);
    if (q.mode === 'events')
      return route.fulfill({
        json: q.cursor
          ? result([{ ...row, eventId: 'page-2', eventName: 'next-page-event' }])
          : { ...result(), nextCursor: 'next' },
      });
    const group = (event: string, count: number, bucketStart?: string) => ({
      keys: [{ type: 'string', value: event }],
      count: String(count),
      bucketStart,
    });
    const groups = q.timeBucket
      ? counts.flatMap((count, i) => {
          const date = new Date(Date.UTC(2026, 11, i + 1)).toISOString();
          const groups = [group('generationStart', count, date)];
          const completed = completions[i];
          if (completed != null) groups.push(group('storyComplete', completed, date));
          return groups;
        })
      : [group('generationStart', 136), group('storyComplete', 27)];
    return route.fulfill({ json: { ...result([]), groups } });
  });
  await open(page);
  await expect(page.getByRole('button', { name: 'Next page' })).toBeEnabled();
  const toggle = page.getByRole('button', { name: 'Chart', exact: true });
  const chart = page.getByRole('region', { name: 'Result chart' });
  await expect(chart).toHaveCount(0);
  await page.getByLabel('Event name', { exact: true }).fill('unapplied');
  await toggle.click();
  const bars = chart.getByRole('listitem');
  await expect(bars.locator('span')).toHaveText(['generationStart', 'storyComplete']);
  await expect(bars.locator('strong')).toHaveText(['136', '27']);
  await chart.getByRole('button', { name: 'Sort by value ascending' }).click();
  await expect(bars.locator('strong')).toHaveText(['27', '136']);
  expect(requests).toEqual([
    expect.objectContaining({ mode: 'events' }),
    {
      from: requests[0]!.from,
      to: requests[0]!.to,
      mode: 'summary',
      metric: 'count',
      groupBy: [{ kind: 'metadata', name: 'eventName' }],
    },
  ]);
  await page.getByRole('button', { name: 'Next page' }).click();
  await expect(page.getByRole('cell', { name: 'next-page-event', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Previous page' }).click();
  await expect(page.getByRole('cell', { name: 'workflow_step', exact: true })).toBeVisible();
  expect(requests.filter((q) => q.mode === 'events').map((q) => q.cursor)).toEqual([undefined, 'next', undefined]);
  await expect(page.getByRole('button', { name: 'Previous page' })).toBeDisabled();
  await expect(bars).toHaveCount(2);
  expect(requests.filter((q) => q.mode === 'summary')).toHaveLength(1);
  await page.getByLabel('Event name', { exact: true }).fill('');
  await page.getByRole('button', { name: 'Summary', exact: true }).click();
  await chooseEventOption(page, 'Group by 1', 'eventName');
  await chooseEventOption(page, 'Split by time', 'Day');
  await submitQuery(page);
  await expect(chart.locator('.recharts-line-curve')).toHaveCount(2);
  const plot = chart.locator('.recharts-surface').first();
  await plot.focus();
  await page.keyboard.press('ArrowRight');
  await expect(chart.locator('.event-chart-tooltip')).toContainText('generationStart');
  await chart.getByRole('button', { name: 'Remove storyComplete' }).click();
  await expect(chart.locator('.recharts-line-curve')).toHaveCount(1);
  const labels = chart.locator('.chart-value-label');
  await expect(labels).toHaveText(counts.map(String));
  expect(await chartPngBands(chart, chart.locator('.recharts-line-dot').last())).toBeGreaterThan(0);
  await chart.getByRole('button', { name: 'Columns', exact: true }).click();
  expect(await chartPngBands(chart, chart.locator('.recharts-bar-rectangle path').last())).toBeGreaterThan(0);
  await chart.getByRole('button', { name: 'Reset series' }).click();
  await expect(labels).toHaveText([...counts, ...completions.filter((n) => n != null)].map(String));
  await page.setViewportSize({ width: 520, height: 760 });
  await expect(labels).toHaveCount(0);
  await expect.poll(() => chart.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await toggle.click();
  await expect(chart).toHaveCount(0);
  await toggle.click();
  await expect(chart.locator('.recharts-bar-rectangle path').first()).toBeVisible();
  expect(requests.filter((q) => q.mode === 'summary')).toHaveLength(2);
});

test('daily lines and columns label all 25 dates, then a dense hourly refresh keeps only the tooltip', async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date('2026-12-20T12:05:00Z'));
  await setup(page);
  await open(page);
  const counts = Array.from({ length: 25 }, (_, day) => (day === 5 ? '7' : day === 7 ? '2' : '0'));
  await page.route('**/api/workflow-events/query', (route) => {
    const query: WorkflowEventQuery = route.request().postDataJSON();
    if (query.mode !== 'summary') return route.fallback();
    const daily = query.timeBucket?.unit === 'day';
    const step = (daily ? 24 : 1) * 3600000;
    const start = Math.floor(Date.parse(query.from) / step) * step;
    const groups = Array.from({ length: daily ? 25 : 200 }, (_, i) => ({
      keys: [],
      bucketStart: new Date(start + i * step).toISOString(),
      count: daily ? counts[i] : String(100 + i),
    }));
    return route.fulfill({ json: { ...result([]), groups } });
  });
  await addUserIdCondition(page);
  await chooseLast(page, 24, 'days');
  await chooseEventOption(page, 'Split by time', 'Day');
  expect(await submitQuery(page)).toMatchObject({ distinctHistory: { kind: 'first' } });
  await page.getByRole('button', { name: 'Chart', exact: true }).click();
  const chart = page.getByRole('region', { name: 'Result chart' });
  await expect(chart.getByText('Distinct · Data: user_id', { exact: true })).toBeVisible();
  await expect(page.locator('th[scope="col"]').last()).toHaveText('Count');
  const labels = chart.locator('.chart-value-label');
  await expect(labels).toHaveText(counts);
  const gutter = await chart
    .locator('text[orientation="left"]')
    .first()
    .evaluate((tick) => tick.getBoundingClientRect().left - tick.closest('svg')!.getBoundingClientRect().left);
  expect(gutter).toBeGreaterThanOrEqual(0);
  expect(gutter).toBeLessThan(30);
  await chart.getByRole('button', { name: 'Columns', exact: true }).click();
  await expect(chart.locator('.recharts-bar-rectangle path').last()).toBeVisible();
  await expect(labels).toHaveText(counts);

  await chooseLast(page, 199, 'hours');
  await chooseEventOption(page, 'Split by time', 'Hour');
  await submitQuery(page);
  await expect(chart.getByText(/^Hour \(/)).toBeVisible();
  const plot = chart.locator('.recharts-surface').first();
  const reading = chart.locator('.event-chart-tooltip .event-chart-reading strong');
  // Focusing the plot can scroll a bar under the pointer left on Run query.
  await page.mouse.move(0, 0);
  await plot.focus();
  await expect(reading).toHaveText('100');
  await plot.press('ArrowRight');
  await expect(reading).toHaveText('101');
  await expect(labels).toHaveCount(0);
});

async function openStoryReport(page: Page) {
  await setupAnalytics(page, [
    { name: 'User', field: { kind: 'data', path: ['user'] } },
    { name: 'Story', field: { kind: 'data', path: ['story'] } },
  ]);
  await open(page);
  await openAnalytics(page);
  await chooseEventOption(page, 'Group results by', 'Story');
  await chooseEventOption(page, 'One contribution per', 'User');
}

test('report columns sort independently of the ranked bars and keep tied rows together', async ({ page }) => {
  await openStoryReport(page);
  const rows = [
    { group: 'Story 1', value: 2.5, count: '10' },
    { group: 'Story 10', value: -1.2, count: '2' },
    { group: 'Story 2', value: -1.25, count: '2' },
  ];
  await page.route('**/api/workflow-events/query', (route) =>
    route.fulfill({
      json: { mode: 'analytics', matched: '14', invalidKeys: '0', excluded: '0', queriedAt: row.recordedAt, rows },
    }),
  );
  await submitReport(page);
  await page.getByRole('button', { name: 'Chart', exact: true }).click();
  const table = page.getByRole('table', { name: 'Analytics results' });
  const names = table.getByRole('cell', { name: /^Story / });
  await table.getByRole('button', { name: /^Sort by Average/ }).click();
  await expect(names).toHaveText(['Story 2', 'Story 10', 'Story 1']);
  await table.getByRole('button', { name: 'Sort by Users ascending' }).click();
  await expect(names).toHaveText(['Story 10', 'Story 2', 'Story 1']);
  await table.getByRole('button', { name: /^Sort by Data: story/ }).click();
  await expect(names).toHaveText(['Story 1', 'Story 2', 'Story 10']);
  const bars = page.getByRole('region', { name: 'Result chart' }).getByRole('listitem');
  await expect(bars.locator('span')).toHaveText(['Story 1', 'Story 10', 'Story 2']);
});

test('chart PNG includes all filtered groups without moving the scrolled ranking', async ({ page }) => {
  await openStoryReport(page);
  const rows = Array.from({ length: 500 }, (_, i) => ({
    group: i ? 'История ' + i : 'Other',
    value: 7.5 - i / 100,
    count: String(i + 1),
  }));
  await page.route('**/api/workflow-events/query', (route) =>
    route.fulfill({
      json: { mode: 'analytics', matched: '125250', invalidKeys: '0', excluded: '0', queriedAt: row.recordedAt, rows },
    }),
  );
  await submitReport(page);
  await page.getByRole('button', { name: 'Chart', exact: true }).click();
  const chart = page.getByRole('region', { name: 'Result chart' });
  await chart.getByRole('searchbox').fill('История');
  await expect(chart.getByRole('listitem')).toHaveCount(rows.length - 1);
  await expect(chart.getByRole('listitem').first().locator('small')).toHaveText('Users · 2');
  const spacing = await chart
    .locator('.event-chart-reading')
    .first()
    .evaluate((el) => {
      const value = el.querySelector('strong')!.getBoundingClientRect();
      const count = el.querySelector('small')!.getBoundingClientRect();
      return count.top - value.bottom;
    });
  expect(spacing).toBeGreaterThanOrEqual(0);
  expect(spacing).toBeLessThanOrEqual(4);
  const ranking = chart.getByRole('list');
  const scrollTop = await ranking.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
    return el.scrollTop;
  });
  expect(scrollTop).toBeGreaterThan(0);
  // Every bar crosses the center of the shortest (last) bar.
  const shortest = ranking.locator('.event-chart-track i:not(.event-chart-zero)').last();
  expect(await chartPngBands(chart, shortest)).toBe(rows.length - 1);
  expect(await ranking.evaluate((el) => el.scrollTop)).toBe(scrollTop);
});

test('the chart keeps the same six stories when comparing results with contributor counts', async ({ page }) => {
  await openStoryReport(page);
  await chooseEventOption(page, 'Split by time', 'Day');
  const stories = Array.from({ length: 7 }, (_, i) => 'Story ' + (i + 1));
  await page.route('**/api/workflow-events/query', (route) =>
    route.fulfill({
      json: {
        mode: 'analytics',
        matched: '84',
        invalidKeys: '0',
        excluded: '0',
        queriedAt: result().queriedAt,
        rows: stories.map((group, i) => ({ bucketStart: row.recordedAt, group, value: 7 - i, count: String(i + 1) })),
      },
    }),
  );
  await submitReport(page);
  await page.getByRole('button', { name: 'Chart', exact: true }).click();
  const chart = page.getByRole('region', { name: 'Result chart' });
  const selected = chart.locator('.workflow-event-select__multi-value__label');
  await expect(selected).toHaveText(stories.slice(0, 6));
  await chart.getByRole('button', { name: 'Users', exact: true }).click();
  await expect(selected).toHaveText(stories.slice(0, 6));
  await chart.getByRole('button', { name: 'Remove Story 6' }).click();
  await chart.getByRole('combobox', { name: 'Chart series' }).click();
  await page.locator('.workflow-event-select__menu').getByText('Story 7', { exact: true }).click();
  await expect(selected).toHaveText([...stories.slice(0, 5), 'Story 7']);
});

test('closing the chart cancels its read and authorization loss also clears the table', async ({ page }) => {
  await setup(page);
  await open(page);
  const toggle = page.getByRole('button', { name: 'Chart', exact: true });
  const table = page.getByRole('cell', { name: 'workflow_step', exact: true });
  await expect(table).toBeVisible();
  await expectCancelledRead(page, toggle, () => toggle.click());
  await expect(table).toBeVisible();
  await page.route('**/api/workflow-events/query', (route) =>
    route.fulfill({ status: 403, json: { error: 'Access denied.' } }),
  );
  await toggle.click();
  await expect(table).toHaveCount(0);
  await expect(page.getByRole('alert')).toContainText('Access to workflow events was denied.');
  await expect(page.getByRole('region', { name: 'Result chart' })).toHaveCount(0);
});

test('edit a report sentence from an entity measurement to an interval without resetting it', async ({ page }) => {
  await setupAnalytics(page, [
    { name: 'User', field: { kind: 'data', path: ['thread', 'userId'] } },
    { name: 'Thread', field: { kind: 'data', path: ['thread', 'id'] } },
    { name: 'Story', field: { kind: 'data', path: ['story', 'title'] } },
  ]);
  await page.route('**/api/workflow-events/fields', (route) =>
    route.fulfill({
      json: {
        sampled: true,
        truncated: false,
        eventNames: ['turn'],
        fields: [
          { field: { kind: 'data', path: ['thread', 'currentScene'] }, types: ['number'] },
          { field: { kind: 'data', path: ['unrelated'] }, types: ['number'] },
        ],
      },
    }),
  );
  await open(page);
  await expect(page.locator('datalist option[value="turn"]')).toHaveCount(1);
  await openAnalytics(page);
  const entities = page.getByRole('region', { name: 'Entities', exact: true });
  const reports = page.getByRole('combobox', { name: 'Saved reports' });
  await expect(entities).toBeVisible();
  expect((await entities.boundingBox())!.y).toBeLessThan((await reports.boundingBox())!.y);
  const sentence = page.getByRole('group', { name: 'Report sentence' });
  await expect(sentence).toContainText('Overall, count events for each entity');
  await chooseEventOption(page, 'Group results by', 'Story');
  await chooseEventOption(page, 'What to measure', 'Highest value');
  await chooseEventOption(page, 'Field to measure', 'Data: thread › currentScene');
  await chooseEventOption(page, 'One contribution per', 'User');
  await page.getByLabel('Event name', { exact: true }).fill('turn');
  await expect(page.locator('#analytics-names option[value="turn"]')).toHaveCount(1);
  await eventSelectControl(page, 'Field to measure').click();
  const menu = page.locator('.workflow-event-select__menu');
  await expect(menu.getByText('Data: thread › currentScene')).toBeVisible();
  await expect(menu.getByText('Data: unrelated')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expectSentence(
    page,
    'For each Story, find the highest value of thread › currentScene for each user, then calculate the average across users.',
  );
  await expect(sentence.locator('code')).toHaveText('users');
  await page.route('**/api/workflow-events/query', (route) =>
    route.fulfill({
      json: {
        mode: 'analytics',
        matched: '2',
        invalidKeys: '0',
        excluded: '0',
        queriedAt: result().queriedAt,
        rows: [{ group: 'Story A', value: 9, count: '1' }],
      },
    }),
  );
  expect(await submitReport(page)).toMatchObject({
    mode: 'analytics',
    breakdown: { path: ['story', 'title'] },
    entity: { path: ['thread', 'userId'] },
    input: { field: { path: ['thread', 'currentScene'] }, type: 'number' },
    property: 'max',
    statistic: 'average',
  });
  const results = page.getByRole('table', { name: 'Analytics results' });
  await expect(results.getByRole('cell')).toHaveText(['Story A', '9', '1']);
  await expect(page.locator('.workflow-events-result-status')).toHaveText('2 matching events');
  const chart = page.getByRole('region', { name: 'Result chart' });
  const toggleChart = page.getByRole('button', { name: 'Chart', exact: true });
  await toggleChart.click();
  const bar = chart.getByRole('listitem');
  await expect(bar.locator('span')).toHaveText('Story A');
  await expect(bar.locator('strong')).toHaveText('9');
  await expect(bar.locator('small')).toHaveText('Users · 1');
  await chart.getByRole('button', { name: 'Users', exact: true }).click();
  await expect(bar.locator('strong')).toHaveText('1');
  await chooseEventOption(page, 'One contribution per', 'Thread');
  await expect(chart.locator('.event-chart-heading strong')).toHaveText('Users');
  await chooseEventOption(page, 'Across threads, show', 'Distribution');
  await expectSentence(page, 'for each thread, then show the distribution across threads.');
  await expect(sentence.locator('code')).toHaveText('threads');
  await submitReport(page);
  await expect(chart.locator('.event-chart-heading strong')).toHaveText('Threads');
  await expect(bar.locator('span')).toHaveText('Story A / 9');
  await expect(bar.locator('strong')).toHaveText('1');
  await toggleChart.click();
  const toggle = results.getByRole('button', { name: 'Choose columns' });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  await expectFullWidthColumns(page);
  const count = page.getByRole('button', { name: 'Reorder Threads' });
  await count.press('Space');
  await expect(count).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await expect(page.locator('.workflow-events-columns').getByRole('status')).toHaveText('Position 1 of 3.');
  await page.keyboard.press('Enter');
  await expect(results.getByRole('cell')).toHaveText(['1', 'Story A', '9']);
  await expect(results.locator('.analytics-frequency')).toHaveText('1');
  await page.getByRole('button', { name: 'Remove Threads', exact: true }).click();
  await expect(results.locator('.analytics-frequency')).toHaveCount(0);
  await toggle.click();
  await expect(page.getByRole('combobox', { name: 'Columns', exact: true })).toBeHidden();
  await chooseEventOption(page, 'What to measure', 'Time between events · Median');
  await chooseEventOption(page, 'Across threads, show', 'Average');
  await expectSentence(
    page,
    'median time between consecutive events for each thread, then calculate the average across threads.',
  );
  await chooseEventOption(page, 'One contribution per', 'Interval');
  await expectSentence(
    page,
    'For each Story, measure the elapsed time for each interval within each thread, then calculate the average across intervals.',
  );
  await expect(sentence.locator('code')).toHaveCount(0);
  await chooseEventOption(page, 'Pauses', 'Ignore pauses');
  await page.getByLabel(/Ignore pauses/).fill('2.5');
  await chooseEventOption(page, 'One contribution per', 'Thread');
  await expectSentence(page, 'median time between consecutive events for each thread');
  expect(await submitReport(page)).toMatchObject({
    property: 'medianGap',
    gapLimitSeconds: 150,
    entity: { path: ['thread', 'id'] },
  });
  await chooseEventOption(page, 'Group results by', 'No grouping');
  await chooseEventOption(page, 'One contribution per', 'Event');
  await expectSentence(page, 'Overall, count events.');
  await expect(results.getByRole('cell')).toHaveText(['Story A', '9']);
  await expect(toggle).toBeHidden();
  await chooseEventOption(page, 'One contribution per', 'Interval');
  await expectSentence(page, 'for each interval within each thread');
  await chooseEventOption(page, 'One contribution per', 'Thread');
  await chooseEventOption(page, 'Group results by', 'Story');
  await expect(toggle).toBeVisible();
  await expect(results.getByRole('cell')).toHaveText(['Story A', '9']);
});

test('saved analytics reports discover missing fields once and reuse only matching sources', async ({ page }) => {
  const source = { from: '2026-12-01T00:00:00Z', to: '2026-12-02T00:00:34.123456Z', eventName: 'generationStart' };
  const field = (...path: string[]) => ({ kind: 'data' as const, path });
  const entity = field('thread', 'userId');
  const breakdown = field('story', 'title');
  const input = { field: field('thread', 'currentScene'), type: 'number' as const };
  const queries = await setupAnalytics(
    page,
    [
      { name: 'User', field: entity },
      { name: 'Story', field: breakdown },
    ],
    [
      {
        id: '01a25f75-d18c-4196-8824-2c97abd991ad',
        name: 'Depth',
        fields: [{ field: breakdown, type: 'string' }, input],
        query: { mode: 'analytics', source, entity, breakdown, input, property: 'max', statistic: 'average' },
      },
      {
        id: '01a25f75-d18c-4196-8824-2c97abd991ae',
        name: 'Count',
        fields: [],
        query: {
          mode: 'analytics',
          source: { ...source, from: '2026-12-01T04:00:00+04:00' },
          property: 'events',
          statistic: 'count',
        },
      },
    ],
  );
  await open(page);
  await expect(page.locator('datalist option[value="workflow_step"]')).toHaveCount(1);
  await openAnalytics(page);
  const requests: unknown[] = [];
  const pending = Promise.withResolvers<void>();
  await page.route('**/api/workflow-events/fields', async (route) => {
    requests.push(route.request().postDataJSON());
    await pending.promise;
    return route.fulfill({
      json: {
        sampled: true,
        truncated: false,
        eventNames: ['generationStart'],
        fields: [
          { field: field('story', 'id'), types: ['string'] },
          { field: input.field, types: ['string'] },
        ],
      },
    });
  });
  const before = queries.length;
  try {
    const started = page.waitForRequest('**/api/workflow-events/fields');
    await chooseEventOption(page, 'Saved reports', 'Count');
    await started;
    await chooseEventOption(page, 'Saved reports', 'Depth');
  } finally {
    pending.resolve();
  }
  await expect(page.locator('#analytics-names option[value="generationStart"]')).toHaveCount(1);
  await eventSelectControl(page, 'Identified by').click();
  const menu = page.locator('.workflow-event-select__menu');
  await expect(menu.getByText('Data: story › id')).toBeVisible();
  await expect(menu.getByText('Data: user_id')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.getByLabel('From (local time)', { exact: true }).fill('2026-11-28T00:00');
  await eventSelectControl(page, 'Identified by').click();
  await expect(menu.getByText('Data: thread › currentScene')).toBeVisible();
  await expect(menu.getByText('Data: story › id')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await chooseEventOption(page, 'Saved reports', 'Depth');
  await chooseEventOption(page, 'Group results by', 'Data: story › id');
  await expectSentence(page, 'For each value of story › id, find the highest value of thread › currentScene');
  expect(requests).toEqual([source]);
  expect(queries).toHaveLength(before);
  const to = page.getByLabel('To (exclusive, local time)', { exact: true });
  await expect(to).toHaveAttribute('step', '60');
  await expect(to).toHaveValue(/T\d\d:\d\d$/);
  expect(await submitReport(page)).toMatchObject({ source, breakdown: field('story', 'id'), input });
});

test('editing a report source cancels discovery and reopening retries a failed lookup', async ({ page }) => {
  const source = { from: '2026-12-01T00:00:00Z', to: '2026-12-02T00:00:00Z', eventName: 'turn' };
  await setupAnalytics(
    page,
    [],
    [
      {
        id: 'e58d250b-40c6-4832-9b08-db35ff032717',
        name: 'Turns',
        fields: [],
        query: { mode: 'analytics', source, property: 'events', statistic: 'count' },
      },
    ],
  );
  await open(page);
  await openAnalytics(page);
  const url = '**/api/workflow-events/fields';
  const sample = { sampled: true, truncated: false, eventNames: ['turn'], fields: [] };
  await eventSelectControl(page, 'Saved reports').click();
  await expectCancelledRead(
    page,
    page.locator('.workflow-event-select__menu').getByText('Turns', { exact: true }),
    async () => {
      await expect(page.getByText('Finding fields…')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Run report' })).toBeDisabled();
      await page.getByLabel('Event name', { exact: true }).fill('other');
      await expect(page.getByRole('button', { name: 'Run report' })).toBeEnabled();
    },
    sample,
    url,
  );
  await page.route(url, (route) => route.fulfill({ status: 503, json: { error: 'Discovery unavailable' } }), {
    times: 1,
  });
  await chooseEventOption(page, 'Saved reports', 'Turns');
  await expect(page.getByRole('alert')).toContainText('Discovery unavailable');
  await expect(page.getByRole('button', { name: 'Run report' })).toBeEnabled();
  // The local input and the saved UTC bound still identify the same instant.
  const from = page.getByLabel('From (local time)', { exact: true });
  const original = await from.inputValue();
  await from.fill('2026-11-28T00:00');
  await from.fill(original);
  await page.getByRole('button', { name: 'Close workflow events' }).click();
  await page.route(url, (route) => route.fulfill({ json: sample }), { times: 1 });
  await page.getByRole('button', { name: 'Workflow events', exact: true }).click();
  await expect(page.locator('#analytics-names option[value="turn"]')).toHaveCount(1);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('opening analytics before either the initial query or capabilities arrive still discovers fields', async ({
  page,
}) => {
  await setupAnalytics(page);
  const pending = Promise.withResolvers<void>();
  for (const url of ['**/api/workflow-events/capabilities', '**/api/workflow-events/query']) {
    await page.route(url, async (route) => {
      await pending.promise;
      await route.fallback();
    });
  }
  try {
    const started = page.waitForRequest('**/api/workflow-events/query');
    await open(page);
    await started;
    await page.getByRole('button', { name: 'Entity analytics', exact: true }).click();
    await expect(page.getByText('Checking analytics availability…')).toBeVisible();
  } finally {
    pending.resolve();
  }
  await expect(page.locator('#analytics-names option[value="workflow_step"]')).toHaveCount(1);
});

test('switching modes or closing after rows arrive retries interrupted field discovery', async ({ page }) => {
  await setupAnalytics(page);
  await open(page);
  await expect(page.locator('#workflow-event-names option[value="workflow_step"]')).toHaveCount(1);
  const url = '**/api/workflow-events/fields';
  const run = page.getByRole('button', { name: 'Run query', exact: true });
  const sample = { sampled: true, truncated: false, eventNames: ['turn'], fields: [] };
  await page.getByLabel('Event name', { exact: true }).fill('turn');
  await page.route(url, (route) => route.fulfill({ json: sample }));
  await expectCancelledRead(page, run, () => openAnalytics(page), sample, url);
  await expect(page.locator('#analytics-names option[value="turn"]')).toHaveCount(1);
  await expect(page.locator('#analytics-names option[value="workflow_step"]')).toHaveCount(1);

  await page.getByRole('button', { name: 'Events mode' }).click();
  await page.getByLabel('Event name', { exact: true }).fill('next');
  const next = { ...sample, eventNames: ['next'] };
  await page.route(url, (route) => route.fulfill({ json: next }));
  await expectCancelledRead(
    page,
    run,
    () => page.getByRole('button', { name: 'Close workflow events' }).click(),
    next,
    url,
  );
  await reopenEventsAndWaitForQuery(page);
  await expect(page.locator('#workflow-event-names option[value="next"]')).toHaveCount(1);
});

async function denySaveAfter(
  page: Page,
  resource: 'analytics' | 'combinations' | 'queries',
  whileSaving: () => Promise<void>,
) {
  const analytics = resource === 'analytics';
  await page.getByLabel(analytics ? 'Report name' : 'Query name', { exact: true }).fill('pending save');
  const path = '/api/app-settings/workflow-event-' + resource;
  const pending = Promise.withResolvers<void>();
  await page.route('**' + path, async (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback();
    await pending.promise;
    await route.fulfill({ status: 403, json: { error: 'Access revoked' } });
  });
  try {
    const sent = page.waitForRequest((r) => r.method() === 'PATCH' && r.url().endsWith(path));
    await page.getByRole('button', { name: analytics ? 'Save report' : 'Save query', exact: true }).click();
    await sent;
    await whileSaving();
  } finally {
    pending.resolve();
  }
}

for (const view of ['Combine events', 'Entity analytics'])
  test(`a denied save in ${view} clears shared suggestions after returning to Events`, async ({ page }) => {
    const analytics = view === 'Entity analytics';
    if (analytics) await setupAnalytics(page);
    else await setup(page, { combine: true });
    await open(page);
    const names = page.locator('#workflow-event-names option');
    await expect(names).toHaveCount(1);
    if (analytics) {
      await openAnalytics(page);
      await chooseEventOption(page, 'One contribution per', 'Event');
    } else await startCombine(page);
    await denySaveAfter(page, analytics ? 'analytics' : 'combinations', async () => {
      await page.getByRole('button', { name: analytics ? 'Events mode' : 'Events', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Run query', exact: true })).toBeEnabled();
      await expect(names).toHaveCount(1);
    });
    await expect(names).toHaveCount(0);
    await expect(page.getByRole('cell', { name: 'workflow_step', exact: true })).toHaveCount(0);
  });

test('field discovery refreshes both existing drafts without sharing custom fields', async ({ page }) => {
  await setupAnalytics(page);
  await open(page);
  await expect(page.locator('datalist option[value="workflow_step"]')).toHaveCount(1);
  const add = page.getByRole('button', { name: 'Add field', exact: true });
  await add.click();
  await expect(page.getByRole('region', { name: 'Custom fields' }).getByRole('alert')).toBeVisible();
  await expect(page.locator('.workflow-events-warning')).toHaveCount(0);
  await openAnalytics(page);
  const custom = page.getByRole('region', { name: 'Report custom fields' });
  await page.getByRole('button', { name: 'Event source' }).click();
  await expect(custom).toBeVisible();
  await page.getByRole('button', { name: 'Event source' }).click();
  await add.click();
  await expect(custom.getByRole('alert')).toBeVisible();
  await page.getByLabel('Data field path').fill('private');
  await expect(custom.getByRole('alert')).toHaveCount(0);
  await add.click();
  await custom.getByRole('button', { name: 'Custom fields' }).click();
  const fieldsUrl = '**/api/workflow-events/fields';
  const sample = (key: string) => ({
    sampled: true,
    truncated: false,
    eventNames: ['turn'],
    fields: [{ field: { kind: 'data', path: ['story', key] }, types: ['string'] }],
  });
  await page.route(fieldsUrl, (route) => route.fulfill({ json: sample('id') }), { times: 1 });
  await page.getByRole('button', { name: 'Find fields' }).click();
  await expect(page.locator('#analytics-names option[value="turn"]')).toHaveCount(1);
  await page.getByRole('button', { name: 'Events mode' }).click();
  await expect(page.getByLabel('Data field path')).toHaveValue('');
  await page.getByRole('button', { name: 'Summary', exact: true }).click();
  await eventSelectControl(page, 'Group by 1').click();
  const menu = page.locator('.workflow-event-select__menu');
  await expect(menu.getByText('Data: story › id')).toBeVisible();
  await expect(menu.getByText('Data: private')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.route(fieldsUrl, (route) => route.fulfill({ json: sample('title') }), { times: 1 });
  const refreshed = page.waitForResponse(fieldsUrl);
  await submitQuery(page);
  await refreshed;
  await expect(page.getByRole('button', { name: 'Run query', exact: true })).toBeEnabled();
  await openAnalytics(page);
  await expect(custom.getByRole('button', { name: 'Custom fields' })).toHaveAttribute('aria-expanded', 'false');
  await eventSelectControl(page, 'Group results by').click();
  await expect(menu.getByText('Data: story › title')).toBeVisible();
  await expect(menu.getByText('Data: story › id')).toHaveCount(0);
  await expect(menu.getByText('Data: private')).toBeVisible();
});

test('grouping distinguishes entity, metadata and custom fields and never silently ungroups', async ({ page }) => {
  const queries = await setupAnalytics(page, [{ name: 'projectId', field: { kind: 'data', path: ['user_id'] } }]);
  await open(page);
  await openAnalytics(page);
  await chooseEventOption(page, 'One contribution per', 'Event');
  await chooseEventOption(page, 'One contribution per', 'projectId');
  await expectSentence(page, 'count events for each projectId');
  await chooseEventOption(page, 'Group results by', 'projectId (entity)');
  await expectSentence(page, 'For each projectId,');
  await chooseEventOption(page, 'Group results by', 'projectId');
  await expectSentence(page, 'For each value of projectId,');
  const add = async () => {
    await page.getByLabel('Data field path').fill('projectId');
    await page.getByRole('button', { name: 'Add field', exact: true }).click();
  };
  await add();
  await chooseEventOption(page, 'Group results by', 'Data: projectId');
  await page.getByRole('button', { name: 'Remove custom field projectId' }).click();
  await expect(eventSelectControl(page, 'Group results by')).toContainText('choose a group');
  const before = queries.length;
  await page.getByRole('button', { name: 'Run report' }).click();
  await expect(page.getByRole('alert')).toContainText('available');
  expect(queries).toHaveLength(before);
  await add();
  await expectSentence(page, 'For each value of Data: projectId');
});

test('report terms support keyboard editing, compatible fields and narrow screens', async ({ page }) => {
  const name = 'Player ' + 'A'.repeat(80);
  await setupAnalytics(page, [{ name, field: { kind: 'data', path: ['user_id'] } }]);
  await open(page);
  await expect(page.locator('datalist option[value="workflow_step"]')).toHaveCount(1);
  await openAnalytics(page);
  const sentence = page.getByRole('group', { name: 'Report sentence' });
  await chooseEventOption(page, 'One contribution per', name);
  await chooseEventOption(page, 'What to measure', 'First value');
  await chooseEventOption(page, 'Field to measure', 'Data: text');
  await expect(eventSelectControl(page, 'Across these IDs, show')).toContainText('distribution');
  await page.setViewportSize({ width: 500, height: 770 });
  const measure = sentence.getByRole('combobox', { name: 'What to measure' });
  await measure.fill('highest');
  await measure.press('Enter');
  await expect(eventSelectControl(page, 'Field to measure')).toContainText('choose a numeric field');
  await page.keyboard.press('Tab');
  const field = sentence.getByRole('combobox', { name: 'Field to measure' });
  await expect(field).toBeFocused();
  await field.press('ArrowDown');
  const menu = page.locator('.workflow-event-select__menu');
  await expect(menu.getByText('Data: user_id')).toBeVisible();
  await expect(menu.getByText('Data: text')).toHaveCount(0);
  await expect(menu).toBeInViewport({ ratio: 1 });
  await field.press('Escape');
  await expect(menu).toHaveCount(0);
  await field.fill('user_id');
  await field.press('Enter');
  await expect(eventSelectControl(page, 'Field to measure')).toContainText('user_id');
  await expect.poll(() => sentence.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
});

test('Entity analytics keeps report edits separate from changes to shared entities', async ({ page }) => {
  await setup(page, { analytics: true });
  const player = { kind: 'data', path: ['player'] };
  const story = { kind: 'data', path: ['story'] };
  const thread = { kind: 'data', path: ['thread'] };
  const source = { from: '2026-12-01T00:00:00Z', to: '2026-12-02T00:00:00Z' };
  const reports = ['count', 'elapsed'].map((property, i) => ({
    id: `e58d250b-40c6-4832-9b08-db35ff03271${i}`,
    name: i ? 'Delays' : 'Turns',
    query: { mode: 'analytics', source, entity: player, breakdown: story, property, statistic: 'average' },
    fields: [{ field: story, type: 'string' }],
  }));
  let library = {
    entities: [
      { name: 'Player', field: player },
      { name: 'Story', field: story },
      { name: 'Thread', field: thread },
      { name: 'Score', field: { kind: 'data', path: ['score'] }, type: 'number' },
    ],
    reports,
  };
  await page.route('**/api/app-settings/workflow-event-analytics', (route) => {
    if (route.request().method() === 'PATCH') library = route.request().postDataJSON();
    return route.fulfill({ headers: { etag: '"library"' }, json: library });
  });
  await open(page);
  await openAnalytics(page);
  const entities = page.getByRole('region', { name: 'Entities' });
  const remove = entities.getByRole('button', { name: 'Remove entity' });
  await chooseEventOption(page, 'Group results by', 'Story');
  await chooseEventOption(page, 'One contribution per', 'Thread');
  await chooseEventOption(page, 'What to measure', 'Highest value');
  await chooseEventOption(page, 'Field to measure', 'Data: score');
  await page.getByRole('button', { name: 'Events mode' }).click();
  library.entities = library.entities.filter((e) => e.name !== 'Score');
  await openAnalytics(page);
  const sentence = page.getByRole('group', { name: 'Report sentence' });
  await expect(sentence).toContainText('highest value of score for each thread');
  await entities.getByRole('button', { name: /^Story/ }).click();
  await remove.click();
  await expect(entities.getByRole('button', { name: /^Story/ })).toHaveCount(0);
  await expect(page.getByText('Saved', { exact: true })).toHaveCount(0);
  await expect(sentence).toContainText('For each value of story');
  await entities.getByRole('button', { name: /^Thread/ }).click();
  await remove.click();
  await expect(entities.getByRole('button', { name: /^Thread/ })).toHaveCount(0);
  await expect(sentence).toContainText('Choose an entity');
  await chooseEventOption(page, 'One contribution per', 'Player');
  await expectSentence(page, 'highest value of score for each player');
  await entities.getByRole('button', { name: /^Player/ }).click();
  await expect(remove).toBeDisabled();
  await expect(entities).toContainText('Turns');
  await expect(entities).toContainText('Delays');
  await entities.getByLabel('Entity name', { exact: true }).fill('Event');
  await entities.getByRole('button', { name: 'Update entity' }).click();
  await expect(sentence).toContainText(
    'highest value of score for each Event ID, then calculate the average across Event IDs',
  );
  expect(library.reports).toEqual(reports);
  await chooseEventOption(page, 'Saved reports', 'Delays');
  await expect(eventSelectControl(page, 'Within each')).toContainText('Event ID');
  await expect(sentence).toContainText('For each value of story');
  await entities.getByRole('button', { name: /^Event Data/ }).click();
  await page.getByRole('button', { name: 'Delete saved report' }).click();
  await expect(page.getByText('Report deleted', { exact: true })).toBeVisible();
  await expect(entities).not.toContainText('Delays');
  await expect(remove).toBeDisabled();
  await chooseEventOption(page, 'Saved reports', 'Turns');
  await page.getByRole('button', { name: 'Delete saved report' }).click();
  await expect(remove).toBeEnabled();
});

test('Entity analytics keeps event drafts separate and ignores abandoned reads', async ({ page }) => {
  await setupAnalytics(page, [{ name: 'Player', field: { kind: 'data', path: ['user_id'] } }]);
  const gate = Promise.withResolvers<void>();
  const response = {
    mode: 'analytics',
    matched: '2',
    invalidKeys: '0',
    excluded: '0',
    queriedAt: result().queriedAt,
    rows: [{ group: null, value: 888, count: '1' }],
  };
  await page.route('**/api/workflow-events/query', async (route) => {
    if (route.request().postDataJSON().mode !== 'analytics') return route.fallback();
    await gate.promise;
    return route.fulfill({ json: response });
  });
  await open(page);
  await page.getByLabel('Event name', { exact: true }).fill('original');
  await openAnalytics(page);
  await expect(page.getByLabel('Event name', { exact: true })).toHaveValue('original');
  await page.getByLabel('Event name', { exact: true }).fill('turn');
  await chooseEventOption(page, 'One contribution per', 'Interval');
  await expect(eventSelectControl(page, 'Within each')).toContainText('player');
  await chooseEventOption(page, 'Pauses', 'Ignore pauses');
  await expect(page.getByRole('status').filter({ hasText: 'positive pause length' })).toBeVisible();
  await page.getByLabel(/Ignore pauses/).fill('30');
  await chooseEventOption(page, 'One contribution per', 'Player');
  await expectSentence(page, 'average time between consecutive events for each player');
  await chooseEventOption(page, 'What to measure', 'Event count');
  await expect(page.getByLabel(/Ignore pauses/)).toHaveCount(0);
  await chooseEventOption(page, 'One contribution per', 'Interval');
  await expect(page.getByLabel(/Ignore pauses/)).toHaveValue('30');
  expect(await submitReport(page)).toMatchObject({
    mode: 'analytics',
    source: { eventName: 'turn' },
    entity: { path: ['user_id'] },
    property: 'elapsed',
    gapLimitSeconds: 1800,
    statistic: 'average',
  });
  const returned = page.waitForResponse('**/api/workflow-events/query');
  await page.getByRole('button', { name: 'Events mode' }).click();
  gate.resolve();
  await returned;
  await expect(page.getByLabel('Event name', { exact: true })).toHaveValue('original');
  await page.setViewportSize({ width: 540, height: 760 });
  await openAnalytics(page);
  await expect(page.getByLabel(/Ignore pauses/)).toHaveValue('30');
  await expect(page.getByRole('table', { name: 'Analytics results' })).toHaveCount(0);
  const content = page.locator('.workflow-events-content');
  await expect.poll(() => content.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  const run = page.getByRole('button', { name: 'Run report' });
  await run.click();
  await expect(page.getByRole('cell', { name: '888' })).toBeVisible();
  await chooseEventOption(page, 'Pauses', 'Include all pauses');
  await expect(page.getByLabel(/Ignore pauses/)).toHaveCount(0);
  await expect(page.getByText('Settings changed. Run the report to update the results.')).toBeVisible();
  response.rows[0]!.count = '2'; // Two events can only produce one interval.
  await run.click();
  await expect(page.getByRole('alert')).toContainText('invalid analytics report');
  await expect(page.getByRole('table', { name: 'Analytics results' })).toHaveCount(0);
});

test(
  'Entity analytics saves a playthrough report, restores its fields and exports intervals',
  { tag: '@managed-workflow-events' },
  async ({ page }) => {
    await setupManaged(
      page,
      'workflow-events/capabilities',
      'workflow-events/fields',
      'workflow-events/query',
      'app-settings/workflow-event-analytics',
    );
    async function openReportEditor() {
      await open(page);
      // Switching tabs cancels the browser request, but its SQL still holds the single reader.
      await expect(page.locator('.workflow-events-results tbody tr').first()).toBeVisible();
      await openAnalytics(page);
    }
    await openReportEditor();
    await page.getByLabel('Event name', { exact: true }).fill('continuation');
    await chooseLast(page, 2, 'days');
    await page.getByRole('button', { name: 'Find fields' }).click();
    await page.getByLabel('Entity name', { exact: true }).fill('Playthrough');
    await chooseEventOption(page, 'Identified by', 'Data: thread › id');
    await page.getByRole('button', { name: 'Add entity' }).click();
    await expect(eventSelectControl(page, 'One contribution per')).toContainText('playthrough');
    await chooseEventOption(page, 'What to measure', 'Highest value');
    await chooseEventOption(page, 'Field to measure', 'Data: thread › currentScene');
    await chooseEventOption(page, 'Group results by', 'Data: story › id');
    await submitReport(page);
    const table = page.getByRole('table', { name: 'Analytics results' });
    await expect(table.getByRole('cell')).toHaveText(['A', '4', '2']);
    await toggleColumns(page, ['Playthroughs', 'Data: story › id']);
    await toggleColumns(page, ['Data: story › id']);
    await expect(table.getByRole('cell')).toHaveText(['4', 'A']);
    await chooseEventOption(page, 'Split by time', 'Day');
    await page.getByLabel('Report name', { exact: true }).fill('Depth');
    const description = descriptionField(page);
    await description.fill('Average progress per user');
    await page.getByRole('button', { name: 'Save report' }).click();
    await expect(page.getByRole('button', { name: 'Update report' })).toBeEnabled();
    const preview = await dashboardPreview(page, 'Depth', 'report', 'eventTable');
    expect(preview.description).toBe('Average progress per user');
    expect(preview.table.headers).toEqual([
      expect.stringMatching(/^Day /),
      'Average · Highest value · Data: thread › currentScene',
      'Data: story › id',
    ]);
    expect(preview.table.cells[0].slice(1)).toEqual([expect.any(Number), 'A']);
    await openReportEditor();
    await chooseEventOption(page, 'One contribution per', 'Event');
    await chooseEventOption(page, 'What to measure', 'Field value');
    await chooseEventOption(page, 'Field to measure', 'Data: thread › id');
    await expect(eventSelectControl(page, 'Across events, show')).toContainText('average');
    await chooseEventOption(page, 'Saved reports', 'Depth');
    await expect(description).toHaveValue('Average progress per user');
    await expect(eventSelectControl(page, 'Split by time')).toContainText('By day');
    await expect(page.getByLabel('Period length')).toHaveValue('2');
    await expect(eventSelectControl(page, 'Period unit')).toContainText('days');
    const sentence = page.getByRole('group', { name: 'Report sentence' });
    await expect(sentence).toContainText(
      'highest value of thread › currentScene for each playthrough, then calculate the average across playthroughs.',
    );
    await chooseEventOption(page, 'Split by time', 'No split');
    await page.getByRole('button', { name: 'Run report' }).click();
    await expect(table.getByRole('cell')).toHaveText(['4', 'A']);
    const depth = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export CSV' }).click();
    expect(await csvRows(await depth)).toEqual([
      ['Average · Highest value · Data: thread › currentScene', 'Data: story › id'],
      ['4', '"A"'],
    ]);
    await chooseEventOption(page, 'One contribution per', 'Event');
    await page.getByRole('button', { name: /^Playthrough/ }).click();
    await page.getByLabel('Entity name', { exact: true }).fill('Attempt');
    await page.getByRole('button', { name: 'Update entity' }).click();
    await expect(page.getByRole('button', { name: /^Attempt/ })).toBeVisible();
    await expect(sentence).toContainText('count events.');
    await chooseEventOption(page, 'One contribution per', 'Interval');
    await expectSentence(page, 'within each attempt');
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export CSV' }).click();
    const rows = await csvRows(await download);
    expect(rows[1]).toEqual(['"A"', '30', '3']);
  },
);

test('run outcomes arrive later, support typed filters, and export numeric durations', async ({ page }) => {
  await setup(page);
  let finalResult: string | null = null;
  let chartReads = 0;
  const projections: (boolean | undefined)[] = [];
  const metadata = Promise.withResolvers<void>();
  await page.route('**/api/workflow-events/query', async (route) => {
    const query: WorkflowEventQuery = route.request().postDataJSON();
    if (query.mode === 'summary') {
      chartReads++;
      const groups = [{ keys: [{ type: 'string', value: row.eventName }], count: String(chartReads) }];
      return route.fulfill({ json: { ...result([]), groups } });
    }
    projections.push(query.includeRunMetadata);
    if (query.includeRunMetadata) await metadata.promise;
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
  const chartToggle = page.getByRole('button', { name: 'Chart', exact: true });
  const count = page.getByRole('region', { name: 'Result chart' }).getByRole('listitem').locator('strong');
  await chartToggle.click();
  await expect(count).toHaveText('1');
  // Both columns must share the first read, even while it is in flight.
  await toggleColumns(page, ['Run result', 'Run time']);
  metadata.resolve();
  await expect(page.getByRole('button', { name: 'Run query', exact: true })).toBeEnabled();
  await expect(page.getByRole('cell', { name: 'Not available yet', exact: true })).toHaveCount(2);
  expect(projections).toEqual([undefined, true]);
  await expect(count).toHaveText('1');
  finalResult = 'successful';
  await page.getByRole('button', { name: 'Run query', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'Successful', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: '1.25s', exact: true })).toBeVisible();
  await expect(count).toHaveText('2');
  await chartToggle.click();
  await page.getByRole('button', { name: '+ Rule', exact: true }).click();
  await chooseEventOption(page, 'Field', 'Run result');
  await chooseEventOption(page, 'Operator', 'equals');
  await chooseEventOption(page, 'Value', 'Failed');
  finalResult = 'failed';
  const runResult = { kind: 'metadata', name: 'runResult' };
  expect((await submitQuery(page)).filter).toMatchObject({
    rules: [{ field: runResult, operator: 'eq', value: 'failed' }],
  });
  await expect(page.getByRole('cell', { name: 'Failed', exact: true })).toBeVisible();
  await chooseEventOption(page, 'Operator', 'is one of');
  await chooseEventOption(page, 'Value', 'Successful');
  await page.getByRole('combobox', { name: 'Value', exact: true }).press('Escape');
  expect((await submitQuery(page)).filter).toMatchObject({
    rules: [{ field: runResult, operator: 'in', value: ['failed', 'successful'] }],
  });
  await chooseEventOption(page, 'Field', 'Run time (ms)');
  await chooseEventOption(page, 'Operator', 'greater than');
  await page.getByTitle('Value', { exact: true }).fill('1000');
  finalResult = 'no-final-result';
  expect((await submitQuery(page)).filter).toMatchObject({
    rules: [{ field: { kind: 'metadata', name: 'runDurationMs' }, operator: 'gt', value: 1000 }],
  });
  await expect(page.getByRole('cell', { name: 'No final result', exact: true })).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByTestId('workflow-events-export').click();
  const csv = await csvRows(await download);
  expect(csv[0].slice(-2)).toEqual(['Run result', 'Run time (ms)']);
  expect(csv[1].slice(-2)).toEqual(['no-final-result', '1250']);
});

test('sidebar actions start compact and expand or collapse without losing modal access', async ({ page }) => {
  await setup(page);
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

test('growing column selections keep the menu reachable and the modal header stays fixed', async ({ page }) => {
  await setup(page, { rows: Array.from({ length: 15 }, (_, i) => ({ ...row, eventId: String(i) })) });
  const names = Array.from({ length: 8 }, (_, i) => 'very_long_custom_field_name_for_the_columns_picker_' + i);
  await page.route('**/api/workflow-events/fields', (route) =>
    route.fulfill({
      json: {
        sampled: true,
        truncated: false,
        eventNames: ['workflow_step'],
        fields: names.map((name) => ({ field: { kind: 'data', path: [name] }, types: ['string'] })),
      },
    }),
  );
  await page.setViewportSize({ width: 1250, height: 1080 });
  await open(page);
  const modal = page.getByTestId('workflow-events-modal');
  const picker = (await eventSelectControl(page, 'Saved queries').boundingBox())!;
  const name = (await modal.getByLabel('Query name', { exact: true }).boundingBox())!;
  const description = (await descriptionField(page).boundingBox())!;
  expect(name.width).toBeGreaterThan(picker.width);
  expect(description.y).toBeGreaterThan(name.y + name.height);
  expect([description.x, description.width]).toEqual([name.x, name.width]);
  const controlHeights = await modal
    .locator(
      '.workflow-events-controls > input, .workflow-events-controls label > input, .workflow-events-controls > button, .workflow-event-select__control, .workflow-events-controls > .segmented-control, .queryBuilder button',
    )
    .evaluateAll((controls) => controls.map((control) => control.getBoundingClientRect().height));
  expect([...new Set(controlHeights.map(Math.round))]).toEqual([42]);
  const buttonStyle = (name: string) =>
    modal.getByRole('button', { name, exact: true }).evaluate((button) => {
      const style = getComputedStyle(button);
      return [style.backgroundColor, style.borderTopWidth, style.borderRadius, style.fontWeight];
    });
  const standardButton = await buttonStyle('Add field');
  expect(await buttonStyle('+ Rule')).toEqual(standardButton);
  expect(await buttonStyle('+ Group')).toEqual(standardButton);
  const expectDateRow = async () => {
    const range = modal.locator('.workflow-events-date-range');
    await expect(range).toHaveText('—');
    const [from, dash, to] = await range
      .locator(':scope > *')
      .evaluateAll((items) => items.map((item) => item.getBoundingClientRect().toJSON()));
    expect(from.top).toBeCloseTo(to.top, 0);
    expect(from.right).toBeLessThan(dash.left);
    expect(dash.right).toBeLessThan(to.left);
    return [from.width, to.width];
  };
  const dateWidths = await expectDateRow();
  const header = modal.locator('.project-settings-modal-header-row');
  const heading = header.getByRole('heading', { name: 'Workflow events', exact: true });
  await eventSelectControl(page, 'Source').click();
  const menu = page.locator('.workflow-event-select__menu');
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();

  await modal.getByRole('button', { name: 'Last', exact: true }).click();
  const toggle = modal.getByRole('columnheader').getByRole('button', { name: 'Choose columns' });
  const select = page.getByRole('combobox', { name: 'Columns', exact: true });
  await expect(select).toBeHidden();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(select).toBeVisible();
  const actions = modal.locator('.workflow-events-actions');
  const exportButton = actions.getByRole('button', { name: 'Download CSV' });
  await expect(exportButton.locator('svg')).toBeVisible();
  const bar = (await modal.locator('.workflow-events-results-bar').boundingBox())!;
  const download = (await exportButton.boundingBox())!;
  expect(download.x + download.width).toBeCloseTo(bar.x + bar.width, 0);
  await submitQuery(page);
  await expect(modal.getByRole('button', { name: 'Run query', exact: true })).toBeEnabled();
  await select.click();
  await expect(menu).toBeInViewport({ ratio: 0.99 });
  await expect(modal.locator('.workflow-event-select__menu')).toHaveCount(0);
  for (const name of names) {
    await menu.getByText('Data: ' + name, { exact: true }).click();
    await expect(menu).toBeInViewport({ ratio: 0.99 });
  }
  await toggle.click();
  await expect(menu).toBeHidden();
  await expect(select).toBeHidden();
  await expect(heading).toBeVisible();
  await expect(modal.getByRole('columnheader', { name: 'Data: ' + names.at(-1), exact: true })).toBeVisible();

  await page.setViewportSize({ width: 700, height: 650 });
  await modal.getByRole('button', { name: 'Exact dates' }).click();
  expect(await expectDateRow()).toEqual(dateWidths);
  const before = (await header.boundingBox())!;
  const scrolled = await modal.locator('.workflow-events-content').evaluate((element) => {
    element.scrollTop = element.scrollHeight;
    return element.scrollTop;
  });
  expect(scrolled).toBeGreaterThan(0);
  const after = (await header.boundingBox())!,
    bounds = (await modal.boundingBox())!;
  expect(after.y).toBeCloseTo(before.y, 0);
  expect(Math.abs(after.width - bounds.width)).toBeLessThanOrEqual(2);
  await expect(modal.getByRole('button', { name: 'Close workflow events', exact: true })).toBeVisible();
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(700);
});

test('wrapped columns reorder across rows and wide results stay within the viewport', async ({ page }) => {
  // Keep a vertical scrollbar present as the result table widens.
  const rows = Array.from({ length: 14 }, (_, i) => ({ ...row, eventId: `event-${i}` }));
  const queries = await setup(page, { rows });
  await page.setViewportSize({ width: 1800, height: 1200 });
  await open(page);
  const modal = page.getByTestId('workflow-events-modal');
  const results = modal.locator('.workflow-events-results');
  await expect(results).toBeVisible();
  const initialWidth = (await modal.boundingBox())!.width;
  expect(initialWidth).toBe(960);
  const extra = [
    'projectPath',
    'correlationId',
    'operationId',
    'rootProjectPath',
    'rootDefinitionKey',
    'projectRevision',
    'projectName',
    'Data: user_id',
    'Data: text',
  ];
  await toggleColumns(page, extra);
  const headers = results.locator('th[scope="col"]');
  const initial = ['Time (UTC)', 'Event', 'Project', ...extra];
  await expect(headers).toHaveText(initial);
  await expectFullWidthColumns(page);
  expect((await modal.boundingBox())!.width).toBeGreaterThan(initialWidth);
  const scrollsHorizontally = (element: Element) => element.scrollWidth > element.clientWidth;
  expect(await results.evaluate(scrollsHorizontally)).toBe(false);

  await page.setViewportSize({ width: 1100, height: 800 });
  await expectFullWidthColumns(page);
  const picker = modal.locator('.workflow-events-columns');
  const time = picker.getByRole('button', { name: 'Reorder Time (UTC)' });
  const text = picker.getByRole('button', { name: 'Reorder Data: text' });
  const control = (await picker.locator('.workflow-event-select__control').boundingBox())!;
  const last = (await text.boundingBox())!;
  expect(last.y).toBeGreaterThan((await time.boundingBox())!.y);
  expect(last.y + last.height).toBeLessThanOrEqual(control.y + control.height);

  await text.dragTo(time);
  const reordered = ['Data: text', ...initial.slice(0, -1)];
  await expect(headers).toHaveText(reordered);
  await expect(page.locator('.workflow-event-select__menu')).toBeHidden();
  for (const cancel of ['Escape', 'blur']) {
    await time.press('Space');
    await expect(time).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('ArrowRight');
    await expect(picker.getByRole('status')).toHaveText(`Position 3 of ${initial.length}.`);
    if (cancel === 'Escape') await page.keyboard.press('Escape');
    else {
      const name = modal.getByLabel('Query name', { exact: true });
      await name.click();
      await page.keyboard.type('New query');
      await expect(name).toHaveValue('New query');
    }
    await expect(time).not.toHaveAttribute('aria-pressed', 'true');
    await expect(headers).toHaveText(reordered);
  }
  await picker.getByRole('button', { name: 'Remove Data: text' }).click();
  await expect(headers.first()).toHaveText('Time (UTC)');
  const box = (await modal.boundingBox())!;
  expect(box.width).toBeGreaterThan(initialWidth);
  expect(box.x).toBeGreaterThanOrEqual(16);
  expect(box.x + box.width).toBeLessThanOrEqual(1100 - 16);
  expect(await results.evaluate(scrollsHorizontally)).toBe(true);
  expect(await modal.locator('.workflow-events-content').evaluate(scrollsHorizontally)).toBe(false);
  expect(queries).toHaveLength(1);
});

test('hiding all columns retains event details and disables CSV across reopen', async ({ page }) => {
  await setup(page);
  await open(page);
  await toggleColumns(page, ['Time (UTC)', 'Event', 'Project', 'Data: user_id', 'Data: text']);
  await expect(page.locator('th[scope="col"]')).toHaveText(['Data: user_id', 'Data: text']);
  const textCell = page.getByRole('cell', { name: row.data.text, exact: true });
  await expect(textCell).toHaveCSS('vertical-align', 'top');
  await expect(page.getByRole('columnheader', { name: 'Data: text' })).toHaveCSS('position', 'sticky');
  const resultRow = page.locator('.workflow-events-results tbody tr').first();
  await textCell.hover();
  await expect(resultRow).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await page.getByRole('columnheader', { name: 'Data: text' }).hover();
  await expect(resultRow).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(page.getByRole('cell', { name: '123', exact: true })).toBeVisible();
  const expand = page.getByRole('button', { name: `Event details ${row.eventId}` });
  await expect(expand).toHaveAttribute('aria-expanded', 'false');
  await expand.click();
  await expect(expand).toHaveAttribute('aria-expanded', 'true');
  const details = page.locator('.workflow-events pre');
  await expect(details).toContainText(row.data.text);
  await expect(details).toContainText(row.metadata.projectPath);
  await toggleColumns(page, ['Data: user_id', 'Data: text']);
  await expect(page.getByRole('columnheader')).toHaveCount(1);
  await expect(details).toBeVisible();
  await expect(page.getByTestId('workflow-events-export')).toBeDisabled();
  await page.getByRole('combobox', { name: 'Columns', exact: true }).press('Escape');
  await expect(page.getByRole('heading', { name: 'Workflow events', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Workflow events', exact: true }).click();
  await expect(page.getByRole('columnheader')).toHaveCount(1);
  await expect(expand).toBeVisible();
  await expect(page.getByTestId('workflow-events-export')).toBeDisabled();
  await expect(page.getByRole('combobox', { name: 'Columns' })).toBeHidden();
  await toggleColumns(page, ['Event']);
  await expect(page.getByTestId('workflow-events-export')).toBeEnabled();
});

test('CSV downloads all matching pages and chosen columns with a loading button and no additional modal', async ({
  page,
}) => {
  await setup(page);
  const exports: Record<string, unknown>[] = [];
  const secondPage = Promise.withResolvers<void>();
  await page.route('**/api/workflow-events/query', async (route) => {
    const query = route.request().postDataJSON();
    if (query.includeRunMetadata) {
      const metadata = { ...row.metadata, runResult: 'successful', runDurationMs: 1250 };
      return route.fulfill({ json: { ...result([{ ...row, metadata }]), outcomeView: 'fixture-view' } });
    }
    if (query.limit !== 100) return route.fallback();
    exports.push(query);
    if (!query.cursor) return route.fulfill({ json: { ...result(), nextCursor: 'export-page-2' } });
    await secondPage.promise;
    return route.fulfill({
      json: result([
        { ...row, eventId: 'event-2', eventName: 'second', data: { user_id: 456, text: 'Text, "quoted"\nλ' } },
      ]),
    });
  });
  await open(page);
  await expect(page.getByRole('cell', { name: 'workflow_step', exact: true })).toBeVisible();
  await toggleColumns(page, ['Time (UTC)', 'Project', 'Data: text']);
  const reorder = page.getByRole('button', { name: 'Reorder Event', exact: true });
  await reorder.press('Space');
  const live = page.locator('.workflow-events-columns').getByRole('status');
  await expect(live).toHaveText('Position 1 of 2.');
  await page.keyboard.press('ArrowRight');
  await expect(live).toHaveText('Position 2 of 2.');
  await page.keyboard.press('Space');
  await expect(page.locator('th[scope="col"]')).toHaveText(['Data: text', 'Event']);
  await expect(reorder).toBeFocused();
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
    // Return to the displayed query and add a column that normally starts a metadata read.
    await page.getByLabel('Event name', { exact: true }).clear();
    await toggleColumns(page, ['Run result']);
    await expect(button).toHaveAttribute('aria-busy', 'true');
  } finally {
    secondPage.resolve();
  }
  const download = await downloaded;
  expect(download.suggestedFilename()).toMatch(/^workflow-events-.*\.csv$/);
  expect(await download.failure()).toBeNull();
  const rows = await csvRows(download);
  expect(rows).toEqual([
    ['Data: text', 'Event'],
    ['<script>not executable</script>', 'workflow_step'],
    ['Text, "quoted"\nλ', 'second'],
  ]);
  expect(exports[0]).not.toHaveProperty('cursor');
  expect(exports[0]).toMatchObject({ eventName: 'exported-name' });
  expect(exports[1]).toMatchObject({ ...exports[0], cursor: 'export-page-2' });
  await expect(button).toHaveAttribute('aria-busy', 'false');
  await expect(page.getByRole('cell', { name: 'Successful', exact: true })).toBeVisible();
});

test('closing cancels CSV, temporary errors preserve rows and revoked access clears them', async ({ page }) => {
  await setup(page);
  let downloads = 0;
  page.on('download', () => downloads++);
  await open(page);
  const cell = page.getByRole('cell', { name: 'workflow_step', exact: true });
  await expect(cell).toBeVisible();
  const button = page.getByTestId('workflow-events-export');
  await expectCancelledRead(page, button, () => page.getByRole('button', { name: 'Close workflow events' }).click());
  await reopenEventsAndWaitForQuery(page);
  await expect(button).toBeEnabled();
  for (const [status, error] of [
    [503, 'Export is temporarily unavailable.'],
    [403, 'Access revoked.'],
  ] as const) {
    await page.route('**/api/workflow-events/query', (route) => route.fulfill({ status, json: { error } }), {
      times: 1,
    });
    await button.click();
    await expect(page.getByRole('alert')).toContainText(error);
    await expect(button).toHaveAttribute('aria-busy', 'false');
    await expect(cell).toHaveCount(status === 403 ? 0 : 1);
  }
  expect(downloads).toBe(0);
});

test.describe('Workflow event date ranges', () => {
  test.use({ timezoneId: 'America/New_York' });

  test('analytics time zone moves day boundaries and resets paging without changing instants or server settings', async ({
    page,
  }) => {
    await page.clock.setFixedTime(new Date('2026-12-01T12:00:00Z'));
    const event = { ...row, recordedAt: '2026-11-30T22:00:00.123456Z' };
    await setup(page, { rows: [event] });
    const writes = await mockEventSettings(page);
    async function selectZone(zone: string) {
      await page.getByRole('button', { name: 'Close workflow events' }).click();
      const settings = await openEventSettings(page);
      await chooseEventOption(page, 'Analytics time zone', zone);
      await settings.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(settings.getByText('Saved.', { exact: true })).toBeVisible();
      await settings.getByRole('button', { name: 'Close app settings' }).click();
      return reopenEventsAndWaitForQuery(page);
    }

    await open(page);
    const time = page.locator('.workflow-events-results time');
    await expect(time).toHaveText('2026-11-30 22:00 UTC');
    await selectZone('Asia/Tbilisi');
    await expect(time).toHaveText('2026-12-01 02:00 GMT+4');
    await expect(time).toHaveAttribute('datetime', event.recordedAt);

    await page.route('**/api/workflow-events/query', (route) => {
      const { timeBucket, cursor } = route.request().postDataJSON();
      const bucketStart = timeBucket?.timeZone === 'Asia/Tbilisi' ? '2026-11-30T20:00:00Z' : '2026-11-30T00:00:00Z';
      const current = cursor ? { ...event, eventId: 'second', recordedAt: '2026-11-30T21:00:00Z' } : event;
      return route.fulfill({
        json: { ...result([{ ...current, bucketStart }]), nextCursor: cursor ? null : 'page-two' },
      });
    });
    await page.getByLabel('From (Asia/Tbilisi)').fill('2026-12-01T00:00');
    await page.getByLabel('To (exclusive, Asia/Tbilisi)').fill('2026-12-02T00:00');
    await chooseEventOption(page, 'Split by time', 'Day');
    const range = { from: '2026-11-30T20:00:00.000Z', to: '2026-12-01T20:00:00.000Z' };
    expect(await submitQuery(page)).toMatchObject({ ...range, timeBucket: { unit: 'day', timeZone: 'Asia/Tbilisi' } });
    await expect(page.getByRole('columnheader', { name: 'Day (Asia/Tbilisi)' })).toBeVisible();
    await expect(page.getByRole('cell', { name: '2026-12-01', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Next page' }).click();
    const previous = page.getByRole('button', { name: 'Previous page' });
    await expect(previous).toBeEnabled();
    const utc = await selectZone('UTC');
    expect(utc).toMatchObject({ ...range, timeBucket: { unit: 'day', timeZone: 'UTC' } });
    expect(utc).not.toHaveProperty('cursor');
    await expect(previous).toBeDisabled();
    await expect(page.getByRole('cell', { name: '2026-11-30', exact: true })).toBeVisible();
    await expect(page.getByLabel('From (UTC)')).toHaveValue('2026-11-30T20:00');
    await expect(time).toHaveText('2026-11-30 22:00 UTC');
    await open(page);
    await expect(page.getByLabel('From (UTC)')).toBeVisible();
    expect(writes).toEqual([]);
  });

  test(
    'split the same month by week in Events, Summary and Entity analytics',
    { tag: '@managed-workflow-events' },
    async ({ page }) => {
      await page.clock.setFixedTime(new Date());
      await setupManaged(
        page,
        'workflow-events/capabilities',
        'workflow-events/fields',
        'workflow-events/query',
        'app-settings/workflow-event-analytics',
      );
      await open(page);
      await page.getByLabel('Event name', { exact: true }).fill('continuation');
      await chooseLast(page, 1, 'months');
      await chooseEventOption(page, 'Split by time', 'Week');
      const timeBucket = { unit: 'week', timeZone: 'America/New_York' };
      const query = await submitQuery(page);
      expect(query.timeBucket).toEqual(timeBucket);
      const heading = page.getByRole('columnheader', { name: 'Week of (America/New_York)' });
      await expect(heading).toBeVisible();
      await expect(page.locator('.workflow-events-results tbody tr')).toHaveCount(5);
      await page.getByRole('button', { name: 'Summary', exact: true }).click();
      await submitQuery(page);
      const table = page.locator('.workflow-events-results table');
      await expect(table.getByRole('columnheader')).toHaveText(['Week of (America/New_York)', 'Count']);
      const cells = await table
        .locator('tbody tr')
        .evaluateAll((rows) => rows.map((r) => Array.from(r.querySelectorAll('td'), (c) => c.innerText)));
      expect(cells.length).toBeGreaterThanOrEqual(4);
      expect(cells.reduce((total, row) => total + Number(row[1]), 0)).toBe(5);
      for (const [start] of cells) expect(new Date(start! + 'T00:00:00Z').getUTCDay()).toBe(1);
      await openAnalytics(page);
      await expect(eventSelectControl(page, 'Split by time')).toContainText('By week');
      await chooseEventOption(page, 'One contribution per', 'Event');
      expect((await submitReport(page)).timeBucket).toEqual(timeBucket);
      await expect(heading).toBeVisible();
      await expect(table.getByRole('cell')).toHaveText(cells.flat());
      const download = page.waitForEvent('download');
      await page.getByRole('button', { name: 'Export CSV' }).click();
      expect(await csvRows(await download)).toEqual([['Week of (America/New_York)', 'Event count'], ...cells]);
      await chooseEventOption(page, 'Split by time', 'No split');
      await expect(page.locator('.workflow-events-warning')).toBeVisible();
      await submitReport(page);
      await expect(table.getByRole('cell')).toHaveText(['5']);
    },
  );

  test('a saved distinct query keeps its zone and literal ID across an unsplit read and discovery', async ({
    page,
  }) => {
    const query: WorkflowEventQuery = {
      from: '2026-12-01T00:00:00Z',
      to: '2026-12-02T00:00:00Z',
      mode: 'summary',
      eventName: 'play',
      metric: 'distinct',
      distinctField: { kind: 'data', path: ['user_id'] },
      groupBy: [],
    };
    const timeZone = 'Pacific/Auckland';
    await openSavedQuery(page, {
      query: { ...query, timeBucket: { unit: 'day', timeZone }, distinctHistory: { kind: 'first' } },
      source: '',
      projectId: '',
      columns: [],
      fieldTypes: [],
    });
    await chooseEventOption(page, 'Value operator', 'equals');
    await page.getByRole('region', { name: 'Value conditions' }).getByTitle('Value', { exact: true }).fill('001');
    await chooseEventOption(page, 'Split by time', 'No split');
    const refreshed = page.waitForResponse('**/api/workflow-events/fields').then((response) => response.json());
    const expected = { ...query, distinctHistory: { operator: 'eq', value: '001' } };
    expect(await submitQuery(page)).toEqual(expected);
    expect((await refreshed).fields).toContainEqual({ field: query.distinctField, types: ['number'] });
    await chooseEventOption(page, 'Split by time', 'Week');
    expect(await submitQuery(page)).toEqual({ ...expected, timeBucket: { unit: 'week', timeZone } });
  });

  test('sorting a summary across fall-back follows instants even when local minutes run backwards', async ({
    page,
  }) => {
    await page.clock.setFixedTime(new Date('2026-11-01T07:00:00Z'));
    await setup(page);
    await open(page);
    await page.route('**/api/workflow-events/query', (route) =>
      route.fulfill({
        json: {
          ...result([]),
          groups: [
            { bucketStart: '2026-11-01T05:45:00Z', keys: [], count: '11' },
            { bucketStart: '2026-11-01T06:15:00Z', keys: [], count: '4' },
          ],
        },
      }),
    );
    await page.getByRole('button', { name: 'Summary', exact: true }).click();
    await chooseLast(page, 2, 'hours');
    await chooseEventOption(page, 'Split by time', 'Minute');
    await submitQuery(page);
    const table = page.getByRole('table');
    const minute = table.getByRole('columnheader', { name: 'Minute (America/New_York)' });
    const count = table.getByRole('columnheader', { name: 'Count' });
    const counts = table.getByRole('cell', { name: /^(11|4)$/ });
    await expect(minute).toHaveAttribute('aria-sort', 'ascending');
    await count.getByRole('button').click();
    await expect(counts).toHaveText(['4', '11']);
    await count.getByRole('button').press('Space');
    await expect(count).toHaveAttribute('aria-sort', 'descending');
    await expect(minute).not.toHaveAttribute('aria-sort');
    await expect(counts).toHaveText(['11', '4']);
    await minute.getByRole('button').click();
    await expect(minute).toHaveAttribute('aria-sort', 'ascending');
    await minute.getByRole('button').click();
    await expect(counts).toHaveText(['4', '11']);
  });

  test('Summary refreshes Last on each click and Exact dates reuses the latest run', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-03-31T16:00:00Z'));
    await setup(page);
    await open(page);
    await page.getByRole('button', { name: 'Summary', exact: true }).click();
    await chooseLast(page, 1, 'months');
    for (const time of ['16:08:10.111', '16:23:45.678']) {
      await page.clock.setFixedTime(new Date(`2026-03-31T${time}Z`));
      expect(await submitQuery(page)).toMatchObject({ mode: 'summary', to: `2026-03-31T${time}Z` });
    }
    await expect(page.getByRole('button', { name: 'Run query', exact: true })).toBeEnabled();
    await page.clock.setFixedTime(new Date('2026-03-31T17:00:00Z'));
    await expectExactDates(page, '2026-02-28T12:23', '2026-03-31T12:23');
    await page.getByRole('button', { name: 'Last', exact: true }).click();
    await expectExactDates(page, '2026-02-28T12:23', '2026-03-31T12:23');
    await expect(page.locator('datalist option[value="workflow_step"]')).toHaveCount(1);
    await expect(page.locator('.workflow-events-warning')).toHaveCount(0);
    await page.getByRole('button', { name: 'Close workflow events' }).click();
    expect(await reopenEventsAndWaitForQuery(page)).toMatchObject({
      from: '2026-02-28T17:23:45.678Z',
      to: '2026-03-31T16:23:45.678Z',
    });
    await page.getByRole('button', { name: 'Last', exact: true }).click();
    await page.getByRole('button', { name: 'Close workflow events' }).click();
    expect(await reopenEventsAndWaitForQuery(page)).toMatchObject({ to: '2026-03-31T17:00:00.000Z' });
    await expectExactDates(page, '2026-02-28T13:00', '2026-03-31T13:00');
    await page.getByLabel('From (local time)', { exact: true }).fill('2026-02-27T12:23');
    await expect(page.locator('.workflow-events-warning')).toBeVisible();
  });

  test('rolling periods advance on run and export but stay fixed across pages and discovery', async ({ page }) => {
    const now = '2026-11-01T06:30:42.123Z';
    const later = '2026-11-01T08:00:00.456Z';
    await page.clock.setFixedTime(new Date(now));
    await setupAnalytics(page);
    await page.route('**/api/workflow-events/query', (route) => {
      const q = route.request().postDataJSON();
      return q.mode === 'events' && !q.cursor
        ? route.fulfill({ json: { ...result(), nextCursor: 'second' } })
        : route.fallback();
    });
    await open(page);
    const run = page.getByRole('button', { name: 'Run query', exact: true });
    await expect(run).toBeEnabled();
    await page.getByRole('heading', { name: 'Filters', exact: true }).click();
    await chooseLast(page, 1, 'days');
    await expect(page.locator('.workflow-events-warning')).toHaveText('Filters changed or the last query failed');
    const day = { from: '2026-10-31T06:30:42.123Z', to: now };
    const fields = page.waitForRequest('**/api/workflow-events/fields');
    expect(await submitQuery(page)).toMatchObject(day);
    expect((await fields).postDataJSON()).toEqual(day);
    await page.clock.setFixedTime(new Date(later));
    const next = page.waitForRequest('**/api/workflow-events/query');
    await page.getByRole('button', { name: 'Next page' }).click();
    expect((await next).postDataJSON()).toMatchObject({ ...day, cursor: 'second' });
    await expect(run).toBeEnabled();
    await expect(page.locator('.workflow-events-warning')).toHaveCount(0);
    const exported = page.waitForRequest('**/api/workflow-events/query');
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download CSV' }).click();
    const fresh = { from: '2026-10-31T08:00:00.456Z', to: later };
    expect((await exported).postDataJSON()).toMatchObject(fresh);
    await download;
    // The export ran later. The inputs still show the query's local range.
    await expectExactDates(page, '2026-10-31T02:30', '2026-11-01T01:30');
    await expect(page.locator('.workflow-events-warning')).toHaveCount(0);
    await page.getByRole('button', { name: 'Last', exact: true }).click();
    await page.getByRole('button', { name: 'Close workflow events' }).click();
    const reopened = await reopenEventsAndWaitForQuery(page);
    expect(reopened).toMatchObject(fresh);
    expect(reopened).not.toHaveProperty('cursor');
    expect(await submitQuery(page)).toMatchObject(fresh);
    await expect(run).toBeEnabled();
    await openAnalytics(page);
    await expect(eventSelectControl(page, 'Period unit')).toContainText('day');
    await chooseEventOption(page, 'One contribution per', 'Event');
    await page.getByRole('spinbutton', { name: 'Period length' }).fill('0');
    await page.getByRole('button', { name: 'Run report' }).click();
    await expect(page.getByRole('alert')).toContainText('positive whole number');
    await page.getByRole('spinbutton', { name: 'Period length' }).fill('2');
    await chooseEventOption(page, 'Period unit', 'weeks');
    const report = await submitReport(page);
    expect(report.source).toEqual({ from: '2026-10-18T08:00:00.456Z', to: later });
    const status = page.locator('.workflow-events-results-bar + .workflow-events-result-status');
    const table = page.getByRole('table', { name: 'Analytics results' });
    await expect(table).toContainText('No measurements for these settings.');
    await expect(status).toBeEmpty();
    await toggleColumns(page, ['Event count']);
    await expect(table).toContainText('Choose columns to display');
    await expect(page.getByRole('button', { name: 'Export CSV' })).toBeDisabled();
    await toggleColumns(page, ['Event count']);
    await expect(page.getByRole('button', { name: 'Export CSV' })).toBeEnabled();
    await expect(page.getByText(/Settings changed. Run the report/)).toHaveCount(0);
    await page.clock.setFixedTime(new Date('2026-11-01T09:17:21.789Z'));
    await expectExactDates(page, '2026-10-18T04:00', '2026-11-01T03:00');
    await expect(status).toBeEmpty();
    expect((await submitReport(page)).source).toEqual(report.source);
    await page.getByRole('button', { name: 'Last', exact: true }).click();
    await expect(page.getByLabel('Period length')).toHaveValue('2');
    await expect(eventSelectControl(page, 'Period unit')).toContainText('weeks');
    expect((await submitReport(page)).source).toEqual({
      from: '2026-10-18T09:17:21.789Z',
      to: '2026-11-01T09:17:21.789Z',
    });
    await expect(status).toBeEmpty();
  });

  test('workflow events filter exact historical and future dates and show empty matches normally', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-11-01T06:30:42.123Z'));
    const queries = await setup(page, { rows: [] });
    await open(page);
    const results = page.locator('.workflow-events-results');
    await expect(results).toContainText('No matching stored events.');
    expect(queries[0]).toMatchObject({ from: '2026-10-31T06:31:00.000Z', to: '2026-11-01T06:31:00.000Z' });

    // Local midnight through +3 days crosses the New York fall-back transition.
    for (const [from, to, start, end] of [
      ['2026-11-01T00:00', '2026-11-04T00:00', '2026-11-01T04:00:00.000Z', '2026-11-04T05:00:00.000Z'],
      ['1800-01-01T00:00', '1800-01-02T00:00', '1800-01-01T04:56:02.000Z', '1800-01-02T04:56:02.000Z'],
    ] as const) {
      await page.getByLabel('From (local time)', { exact: true }).fill(from);
      await page.getByLabel('To (exclusive, local time)', { exact: true }).fill(to);
      expect(await submitQuery(page)).toMatchObject({ from: start, to: end });
      await expect(page.locator('.workflow-events-result-status')).toBeEmpty();
      await expect(results).toContainText('No matching stored events.');
    }
  });

  test('local date edits reject skipped clock times and prepare Events, Combine and field suggestions consistently', async ({
    page,
  }) => {
    await page.clock.setFixedTime(new Date('2026-03-08T07:30:42Z'));
    await setup(page, { combine: true });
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
    const suggest = page
      .getByRole('region', { name: 'Source 1', exact: true })
      .getByRole('button', { name: 'Suggest fields' });
    const from = page.getByLabel('From (local time)', { exact: true });
    const to = page.getByLabel('To (exclusive, local time)', { exact: true });
    const run = page.getByRole('button', { name: 'Run query', exact: true });
    const invalidTime = page.getByText('Choose a valid local date and time.', { exact: true });
    for (const mode of ['events', 'combine']) {
      if (mode === 'combine') await startCombine(page);
      await from.fill('2026-03-08T02:30');
      await to.fill('2026-03-08T03:30');
      await expect(from).toHaveValue('2026-03-08T02:30');
      const reads = () => queries.filter((q) => q.mode === mode);
      const before = reads().length;
      await run.click();
      await expect(invalidTime).toBeVisible();
      expect(reads()).toHaveLength(before);
      if (mode === 'combine') {
        // The period editor unmounts between modes. A rejected edit is still part of the draft.
        const views = page.getByRole('group', { name: 'Event result view' });
        await views.getByRole('button', { name: 'Events', exact: true }).click();
        await views.getByRole('button', { name: 'Combine events' }).click();
        await expect(from).toHaveValue('2026-03-08T02:30');
        await expect(invalidTime).toBeHidden();
        await suggest.click();
        await expect(invalidTime).toBeVisible();
        expect(fields.filter((q) => q.mode === 'combine')).toHaveLength(0);
      }
      // A pasted timestamp can carry precision that the minute picker doesn't display.
      await from.fill('2026-03-08T01:30:59.123');
      await expect(from).toHaveValue('2026-03-08T01:30');
      const expected = { from: '2026-03-08T06:30:00.000Z', to: '2026-03-08T07:30:00.000Z' };
      if (mode === 'combine') {
        await suggest.click();
        await expect
          .poll(() => fields.filter((q) => q.mode === 'combine'))
          .toMatchObject([{ mode: 'combine', ...expected }]);
        await expect(suggest).toBeEnabled();
      }
      expect(await submitQuery(page)).toMatchObject({ mode, ...expected });
      await expect(run).toBeEnabled();
      expect(reads()).toHaveLength(before + 1);
    }

    // A query queued behind field discovery still uses the instant Run was clicked.
    await chooseLast(page, 2, 'hours');
    const range = { from: '2026-03-08T05:30:42.000Z', to: '2026-03-08T07:30:42.000Z' };
    await whileReadPending(
      page,
      suggest,
      async () => {
        await run.click();
        await page.clock.setFixedTime(new Date('2026-03-08T08:11:00Z'));
        await expectExactDates(page, '2026-03-08T00:30', '2026-03-08T03:30');
      },
      { sampled: true, truncated: false, fields: [], eventNames: [] },
      '**/api/workflow-events/fields',
    );
    await expect(run).toBeEnabled();
    expect(queries.at(-1)).toMatchObject(range);
    await expect(page.locator('.workflow-events-warning')).toHaveCount(0);
    expect(await submitQuery(page)).toMatchObject(range);
  });
});

test('list conditions resize, preserve saved entries while editing and switch back to a scalar', async ({ page }) => {
  await setup(page);
  await open(page);
  const modal = page.getByTestId('workflow-events-modal');
  await modal.getByRole('button', { name: '+ Rule', exact: true }).click();
  await chooseEventOption(page, 'Field', 'Data: text');
  const operator = eventSelectControl(page, 'Operator');
  await chooseEventOption(page, 'Operator', 'equals');
  const shortWidth = (await operator.boundingBox())!.width;
  await chooseEventOption(page, 'Operator', 'is not one of');
  const list = modal.getByRole('textbox', { name: 'Value', exact: true });
  const empty = (await list.boundingBox())!;
  const longWidth = (await operator.boundingBox())!.width;
  expect(longWidth).toBeGreaterThan(shortWidth);
  expect(longWidth).toBeLessThan(empty.width);
  await list.fill('1\n2\n3\n4');
  expect((await list.boundingBox())!.height).toBeGreaterThan(empty.height);
  await list.fill('value\n'.repeat(25));
  expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);

  await list.fill('first,second\n"one,two"\n"line\\nbreak"\n""\n');
  await saveEventQuery(page, 'Excluded text');
  await list.fill('different');
  await chooseEventOption(page, 'Saved queries', 'Excluded text');
  await expect(list).toHaveValue('first\nsecond\n"one,two"\n"line\\nbreak"\n""');
  await list.press('Control+End');
  await list.press('Enter');
  await page.keyboard.type('last');
  expect((await submitQuery(page)).filter).toMatchObject({
    rules: [{ operator: 'notIn', value: ['first', 'second', 'one,two', 'line\nbreak', '', 'last'] }],
  });
  await chooseEventOption(page, 'Operator', 'equals');
  await expect(modal.getByTitle('Value', { exact: true })).toHaveValue('first');
});

test('numeric filters survive changed samples, analytics handoff and access denial', async ({ page }) => {
  await setupAnalytics(page);
  const field = { kind: 'data', path: ['score'] };
  const other = { field: { kind: 'data', path: ['other'] }, types: ['string'] };
  let scores = [{ field, types: ['null', 'number'] }];
  await page.route('**/api/workflow-events/fields', (route) =>
    route.fulfill({ json: { sampled: true, truncated: false, eventNames: ['scores'], fields: [...scores, other] } }),
  );
  await open(page);
  await expect(page.locator('datalist option[value="scores"]')).toHaveCount(1);
  await page.getByRole('button', { name: '+ Rule', exact: true }).click();
  await chooseEventOption(page, 'Field', 'Data: score');
  await eventSelectControl(page, 'Operator').click();
  const operators = page.locator('.workflow-event-select__menu');
  await expect(operators.getByText('greater than', { exact: true })).toBeVisible();
  await expect(operators.getByText('contains', { exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.getByTitle('Value', { exact: true }).fill('17');
  const filter = { rules: [{ field, operator: 'eq', value: 17 }] };
  for (const mode of ['events', 'summary']) {
    if (mode === 'summary') await page.getByRole('button', { name: 'Summary', exact: true }).click();
    scores = mode === 'events' ? [{ field, types: ['string'] }] : [];
    const refreshed = page.waitForResponse('**/api/workflow-events/fields');
    expect(await submitQuery(page)).toMatchObject({ mode, filter });
    await refreshed;
    await expect(page.getByRole('button', { name: 'Run query', exact: true })).toBeEnabled();
    await expect(eventSelectControl(page, 'Field')).toContainText('Data: score');
  }
  await openAnalytics(page);
  await chooseEventOption(page, 'One contribution per', 'Event');
  await chooseEventOption(page, 'What to measure', 'Field value');
  await chooseEventOption(page, 'Field to measure', 'Data: score');
  await expect(page.locator('#analytics-names option')).toHaveCount(1);
  await page.route(
    '**/api/workflow-events/query',
    (route) => route.fulfill({ status: 403, json: { error: 'Access revoked' } }),
    { times: 1 },
  );
  await page.getByRole('button', { name: 'Events mode' }).click();
  await expect(page.getByRole('alert')).toContainText('Access revoked');
  await openAnalytics(page);
  await expect(page.locator('#analytics-names option')).toHaveCount(0);
  await eventSelectControl(page, 'Field to measure').click();
  const menu = page.locator('.workflow-event-select__menu');
  await expect(menu.getByText('Data: score')).toBeVisible();
  await expect(menu.getByText('Data: other')).toHaveCount(0);
  await page.keyboard.press('Escape');
  expect(await submitReport(page)).toMatchObject({
    source: { filter },
    input: { field, type: 'number' },
    statistic: 'average',
  });
});

test('a refreshed saved query cannot overwrite or delete another session’s changes', async ({ page }) => {
  await setup(page);
  let saved: SavedWorkflowEventQueries = { queries: [] };
  let writes = 0;
  await page.route('**/api/app-settings/workflow-event-queries', (route) => {
    if (route.request().method() === 'PATCH') {
      writes++;
      if (writes === 2) {
        const { definition } = saved.queries[0]!;
        if (!('query' in definition)) throw new Error('Expected an event query.');
        definition.query.eventName = 'remote';
        return route.fulfill({ status: 409, json: { error: 'Conflict' } });
      }
      saved = route.request().postDataJSON();
    }
    return route.fulfill({ headers: { etag: '"v' + writes + '"' }, json: saved });
  });
  await open(page);
  await saveEventQuery(page, 'Score');
  const name = page.getByLabel('Event name', { exact: true });
  await name.fill('local');
  const update = page.getByRole('button', { name: 'Update query' });
  await update.click();
  await expect(page.getByRole('alert')).toContainText('another session');
  await expect(update).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Delete saved query' })).toBeDisabled();
  await expect(name).toHaveValue('local');
  await chooseEventOption(page, 'Saved queries', 'Score');
  await expect(name).toHaveValue('remote');
  await expect(update).toBeEnabled();
  expect(writes).toBe(2);
});

test('removing a custom field keeps the applied chart and blocks the incomplete draft', async ({ page }) => {
  await setup(page);
  const queries: WorkflowEventQuery[] = [];
  await page.route('**/api/workflow-events/query', (route) => {
    const query = route.request().postDataJSON();
    queries.push(query);
    return route.fulfill({
      json:
        query.mode === 'summary' ? { ...result([]), groups: [{ keys: [], count: '2' }], excludedCount: '1' } : result(),
    });
  });
  await open(page);
  await expect(page.getByRole('cell', { name: 'workflow_step', exact: true })).toBeVisible();
  const before = queries.length;
  await chooseEventOption(page, 'Source', 'editor-server');
  await chooseEventOption(page, 'Field type', 'number');
  await page.getByLabel('Data field path', { exact: true }).fill('custom_count');
  await page.getByRole('button', { name: 'Add field', exact: true }).click();
  const customFields = page.getByRole('region', { name: 'Custom fields', exact: true });
  await expect(customFields.getByRole('listitem')).toContainText('custom_count');
  await expect(customFields.getByRole('listitem').getByText('number', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '+ Rule', exact: true }).click();
  await chooseEventOption(page, 'Field', 'Data: custom_count');
  await chooseEventOption(page, 'Operator', 'equals');
  await page.getByTitle('Value', { exact: true }).fill('5');
  await chooseEventOption(page, 'Combinator', 'OR');
  await page.getByLabel('Event name', { exact: true }).fill('workflow_step');
  expect(queries).toHaveLength(before);
  await expect(page.locator('.workflow-events-warning')).toBeVisible();
  await page.getByRole('button', { name: 'Summary', exact: true }).click();
  await chooseEventOption(page, 'Metric', 'Count distinct values');
  await chooseEventOption(page, 'Distinct field', 'Data: user_id');
  const summary = await submitQuery(page);
  await expect(page.getByRole('cell', { name: '2', exact: true })).toBeVisible();
  expect(summary).toMatchObject({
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
  // A retained Summary has no event table header yet.
  await toggleColumns(page, ['Data: text']);
  await page.getByRole('button', { name: 'Run query', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'workflow_step', exact: true })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'Data: text' })).toBeVisible();
  await page.getByRole('button', { name: 'Chart', exact: true }).click();
  const grouped = page.waitForResponse(
    (r) => r.url().endsWith('/workflow-events/query') && r.request().postDataJSON().groupBy?.[0]?.kind === 'data',
  );
  await chooseEventOption(page, 'Chart group by', 'Data: custom_count');
  expect((await grouped).request().postDataJSON().groupBy).toEqual([{ kind: 'data', path: ['custom_count'] }]);
  const beforeRemoval = queries.length;
  await customFields.getByRole('button', { name: 'Remove custom field custom_count', exact: true }).click();
  await expect(customFields.getByRole('listitem')).toHaveCount(0);
  await expect(eventSelectControl(page, 'Chart group by')).toContainText('Data: custom_count');
  await expect(page.getByTitle('Value', { exact: true })).toHaveValue('5');
  await page.getByRole('button', { name: 'Run query', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Complete or remove the unfinished filter');
  expect(queries).toHaveLength(beforeRemoval);
});

test('reopening retries the edited query and ignores a superseded read', async ({ page }) => {
  await setup(page);
  const url = '**/api/workflow-events/query';
  const reopen = async () => {
    await page.getByRole('button', { name: 'Close workflow events' }).click();
    return reopenEventsAndWaitForQuery(page);
  };
  await page.route(url, (route) => route.fulfill({ status: 503, json: { error: 'Unavailable' } }), { times: 1 });
  await open(page);
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('Unavailable');
  await page.getByLabel('Event name', { exact: true }).fill('workflow_step');
  const cell = page.getByRole('cell', { name: 'workflow_step', exact: true });
  expect(await reopen()).toMatchObject({ eventName: 'workflow_step' });
  await expect(cell).toBeVisible();

  const run = page.getByRole('button', { name: 'Run query', exact: true });
  await expectCancelledRead(
    page,
    run,
    async () => {
      await expect(run).toBeDisabled();
      await reopen();
      await expect(run).toBeEnabled();
    },
    result([{ ...row, eventName: 'late-result' }]),
  );
  for (const [status, json, message] of [
    [429, { error: 'Workflow events are busy. Try again.' }, 'busy'],
    [200, { rows: null }, 'invalid workflow events response'],
  ] as const) {
    await page.route(url, (route) => route.fulfill({ status, json }), { times: 1 });
    await run.click();
    await expect(alert).toContainText(message);
    await expect(cell).toBeVisible();
  }
});

test('reopening against an older API keeps the split draft without replaying it', async ({ page }) => {
  const queries = await setup(page);
  await open(page);
  await page.getByRole('button', { name: 'Summary', exact: true }).click();
  await chooseLast(page, 24, 'days');
  await chooseEventOption(page, 'Split by time', 'Day');
  expect((await submitQuery(page)).timeBucket?.unit).toBe('day');
  await expect(page.getByRole('columnheader', { name: /^Day \(/ })).toBeVisible();
  const close = page.getByRole('button', { name: 'Close workflow events' });
  await close.click();
  expect((await reopenEventsAndWaitForQuery(page)).timeBucket?.unit).toBe('day');
  await close.click();
  const beforeReopen = queries.length;
  await page.route('**/api/workflow-events/capabilities', (route) =>
    route.fulfill({
      json: { protocol: 1, canBrowse: true, canRecord: true, canAnalyze: true, canCombine: true, retentionDays: 30 },
    }),
  );
  await page.getByRole('button', { name: 'Workflow events', exact: true }).click();
  await expect(page.getByText(/Choose No split to continue/)).toBeVisible();
  await expect(eventSelectControl(page, 'Split by time')).toContainText('By day');
  for (const name of ['Run query', 'Download CSV', 'Save query'])
    await expect(page.getByRole('button', { name, exact: true })).toBeDisabled();
  await chooseEventOption(page, 'Split by time', 'No split');
  await expect(page.getByRole('combobox', { name: 'Split by time' })).toBeDisabled();
  expect(await submitQuery(page)).not.toHaveProperty('timeBucket');
  await expect(page.getByRole('columnheader', { name: 'Group' })).toBeVisible();
  expect(queries.slice(beforeReopen)).toHaveLength(1);
});

const zoneKey = 'rivet.workflow-events.timeZone';

async function openMockEventSettings(page: Page, { outdated = false } = {}) {
  await mockDashboardShell(page);
  const writes = await mockEventSettings(page, outdated);
  await openDashboard(page);
  const settings = await openEventSettings(page);
  const save = settings.getByRole('button', { name: 'Save', exact: true });
  const zone = () => page.evaluate((key) => localStorage.getItem(key), zoneKey);
  return { settings, save, zone, writes };
}

test('analytics time zone stays unsaved on Revert, failed Save and close', async ({ page }) => {
  const { settings, save, zone } = await openMockEventSettings(page);
  await chooseEventOption(page, 'Analytics time zone', 'UTC');
  await expect(save).toBeEnabled();
  expect(await zone()).toBeNull();
  await settings.getByRole('button', { name: 'Revert', exact: true }).click();
  await expect(settings.getByText('Automatic', { exact: true })).toBeVisible();
  await expect(save).toBeDisabled();
  await chooseEventOption(page, 'Analytics time zone', 'UTC');
  await settings.getByLabel('Days retained').fill('0');
  await save.click();
  await expect(settings.getByText(/Invalid retention/)).toBeVisible();
  expect(await zone()).toBeNull();
  await settings.getByRole('button', { name: 'Close app settings' }).click();
  await expect(settings).toBeHidden();
  const reopened = await openEventSettings(page);
  await expect(reopened.getByText('Automatic', { exact: true })).toBeVisible();
  await expect(reopened.getByLabel('Days retained')).toHaveValue('30');
});

test('analytics time zone retries a blocked browser write without resaving retention', async ({ page }) => {
  const { settings, save, zone, writes } = await openMockEventSettings(page);
  await settings.getByLabel('Days retained').fill('45');
  await chooseEventOption(page, 'Analytics time zone', 'UTC');
  await settings.getByRole('tab', { name: 'General' }).click();
  await settings.getByRole('tab', { name: 'Workflow events' }).click();
  await expect(eventSelectControl(page, 'Analytics time zone')).toContainText('UTC');
  await page.evaluate((zoneKey) => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === zoneKey) {
        Storage.prototype.setItem = original;
        throw new DOMException('Storage blocked', 'SecurityError');
      }
      original.call(this, key, value);
    };
  }, zoneKey);
  await save.click();
  await expect(settings.getByText(/Server settings saved.*could not save the analytics time zone/)).toBeVisible();
  expect(await zone()).toBeNull();
  await save.click();
  await expect(settings.getByText('Saved.', { exact: true })).toBeVisible();
  expect(await zone()).toBe('UTC');
  expect(writes).toEqual([{ enabled: true, retentionDays: 45 }]);
});

test('workflow event settings explain an outdated API and still allow local time zone changes', async ({ page }) => {
  const { settings, save, zone, writes } = await openMockEventSettings(page, { outdated: true });
  const warning = settings.getByRole('alert').filter({ hasText: /Event retention requires an updated API server/ });
  await expect(warning).toBeVisible();
  await expect(settings.getByLabel('Days retained')).toBeDisabled();
  await chooseEventOption(page, 'Analytics time zone', 'UTC');
  await save.click();
  await expect(settings.getByText('Saved.', { exact: true })).toBeVisible();
  await expect(warning).toBeVisible();
  const picker = settings.getByRole('combobox', { name: 'Analytics time zone' });
  await picker.press('ArrowDown');
  await picker.press('Home');
  await picker.press('Enter');
  await expect(settings.getByText('Automatic', { exact: true })).toBeVisible();
  await expect(settings.getByText('Saved.', { exact: true })).toBeHidden();
  expect(await zone()).toBe('UTC');
  await save.click();
  await expect(save).toBeDisabled();
  expect(await zone()).toBeNull();
  expect(writes).toEqual([]);
});

test(
  'workflow events settings persist and preserve stored events when recording is disabled',
  { tag: '@managed-workflow-events' },
  async ({ page }) => {
    await setupManaged(page, 'workflow-events/query', 'workflow-events/fields', 'app-settings/workflow-events');
    await open(page);
    await page.getByLabel('Event name', { exact: true }).fill('workflow_event');
    await page.getByRole('button', { name: 'Run query', exact: true }).click();
    await expect(page.getByRole('cell', { name: 'workflow_event', exact: true })).toHaveCount(3);
    for (const [enabled, days] of [
      [false, 7],
      [true, 45],
    ] as const) {
      await page.getByRole('button', { name: 'Close workflow events' }).click();
      const settings = await openEventSettings(page);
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
      const refresh = page.waitForResponse('**/api/workflow-events/query');
      await page.getByRole('button', { name: 'Workflow events', exact: true }).click();
      expect((await refresh).ok()).toBe(true);
      await expect(page.getByRole('button', { name: 'Run query', exact: true })).toBeEnabled();
      await expect(page.getByRole('cell', { name: 'workflow_event', exact: true })).toHaveCount(3);
    }
    await page.reload();
    await authenticateIfNeeded(page);
    await waitForDashboardReady(page);
    const settings = await openEventSettings(page);
    await expect(settings.getByLabel('Days retained', { exact: true })).toHaveValue('45');
    await expect(settings.getByRole('button', { name: 'Enabled', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  },
);

test('event details follow sorted rows and a moved column keeps its sort until a new query runs', async ({ page }) => {
  await setup(page, { rows: [row, { ...row, eventId: 'another', eventName: 'a' }] });
  await open(page);
  await saveEventQuery(page, 'Sorted events');
  await submitQuery(page);
  await expect(page.getByRole('button', { name: 'Run query', exact: true })).toBeEnabled();
  const table = page.getByRole('table');
  const header = table.getByRole('columnheader', { name: 'Event', exact: true });
  await table.getByRole('button', { name: 'Event details ' + row.eventId }).click();
  await header.getByRole('button').click();
  await expect(table.getByRole('cell', { name: /^(a|workflow_step)$/ })).toHaveText(['a', row.eventName]);
  await expect(table.locator('tbody tr').last().locator('pre')).toContainText(row.eventId);
  await toggleColumns(page, ['Event', 'Event']);
  await expect(table.getByRole('columnheader').last()).toHaveAccessibleName('Event');
  await chooseEventOption(page, 'Saved queries', 'Unsaved query');
  await page.getByLabel('Event name', { exact: true }).fill('workflow_step');
  await expect(header).toHaveAttribute('aria-sort', 'ascending');
  await submitQuery(page);
  await expect(page.getByRole('columnheader', { name: 'Time (UTC)' })).toHaveAttribute('aria-sort', 'descending');
});

test('saved queries restore unused fields and column order after draft changes and reload', async ({ page }) => {
  const queries = await setup(page);
  await open(page);
  const custom = page.getByRole('region', { name: 'Custom fields', exact: true });
  const declared = [
    ['planned_count', 'number'],
    ['planned_flag', 'boolean'],
    ['literal.dot', 'string'],
  ] as const;
  for (const [name, type] of declared) {
    await chooseEventOption(page, 'Field type', type);
    await custom.getByLabel('Data field path', { exact: true }).fill(JSON.stringify([name]));
    await custom.getByRole('button', { name: 'Add field', exact: true }).click();
  }
  const chips = custom.getByRole('listitem');
  await expect(chips).toHaveCount(declared.length);
  const positions = await chips.evaluateAll((items) => items.map((item) => item.getBoundingClientRect().top));
  expect(new Set(positions).size).toBe(1);
  const saved = page.getByText('Saved queries updated.', { exact: true });
  const headers = page.locator('th[scope="col"]');
  const order = ['Event', 'Project', 'Time (UTC)'];
  await page.getByLabel('Query name', { exact: true }).fill('Planned fields');
  // Re-add Time at the end. A pointer drop suppresses the immediately following Save click.
  await toggleColumns(page, ['Time (UTC)', 'Time (UTC)']);
  await expect(headers).toHaveText(order);
  await page.getByRole('button', { name: 'Save query', exact: true }).click();
  await expect(saved).toBeVisible();
  const description = descriptionField(page);
  await description.fill('Pending description');
  await expect(saved).toBeHidden();
  const deleteButton = page.getByRole('button', { name: 'Delete saved query', exact: true });
  const danger = await deleteButton.evaluate((button) => {
    const [red, green, blue] = getComputedStyle(button).backgroundColor.match(/\d+/g)!.map(Number);
    return red! > green! && red! > blue!;
  });
  expect(danger).toBe(true);

  // Closing retains the draft. Make it distinguishable from the saved definition.
  const remove = custom.getByRole('button', { name: 'Remove custom field planned_flag', exact: true });
  await remove.click();
  await toggleColumns(page, ['Project']);
  await page.getByRole('button', { name: 'Close workflow events' }).click();
  await page.getByRole('button', { name: 'Workflow events', exact: true }).click();
  await expect(headers).toHaveText(order.filter((label) => label !== 'Project'));
  await expect(remove).toHaveCount(0);
  await expect(description).toHaveValue('Pending description');
  await chooseEventOption(page, 'Saved queries', 'Planned fields');
  await expect(description).toHaveValue('');
  await expect(headers).toHaveText(order);
  for (const [name, type] of declared)
    await expect(custom.getByRole('listitem').filter({ hasText: name }).getByText(type, { exact: true })).toBeVisible();
  expect(queries).toHaveLength(2);

  await remove.click();
  await page.getByRole('button', { name: 'Update query', exact: true }).click();
  await expect(saved).toBeVisible();
  await open(page);
  await chooseEventOption(page, 'Saved queries', 'Planned fields');
  await expect(custom.locator('code')).toHaveText(['planned_count', 'literal.dot']);
  await expect(headers).toHaveText(order);
});

async function openSavedQuery(page: Page, definition: SavedEventDefinition) {
  const saved = { id: '12345678-1234-4234-8234-123456789abc', name: 'Saved example', definition };
  const queries = await setup(page, { savedQueries: [saved] });
  await open(page);
  await expect(page.getByRole('cell', { name: 'workflow_step', exact: true })).toBeVisible();
  await chooseEventOption(page, 'Saved queries', saved.name);
  return queries;
}

test('custom-field limits preserve existing fields and allow replacement and explicit removal', async ({ page }) => {
  const queries = await openSavedQuery(page, {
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
  });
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
  expect(queries).toHaveLength(1);
});

test('distinct conditions follow the selected field and use only the active history controls', async ({ page }) => {
  const queries = await openSavedQuery(page, {
    query: {
      from: '2026-12-01T00:00:00Z',
      to: '2026-12-02T00:00:00Z',
      mode: 'summary',
      metric: 'distinct',
      distinctField: { kind: 'data', path: ['thread', 'userId'] },
      groupBy: [{ kind: 'data', path: ['story'] }],
      distinctHistory: { kind: 'inactive', days: 14 },
    },
    source: '',
    projectId: '',
    columns: ['event'],
    fieldTypes: [],
  });
  await expect(eventSelectControl(page, 'Distinct field')).toContainText('Data: thread › userId');
  await expect(eventSelectControl(page, 'Group by 1')).toContainText('Data: story');
  const panel = page.getByRole('region', { name: 'Value conditions' });
  await expect(panel.locator('code')).toHaveText('Data: thread › userId');
  await expect(panel.getByRole('combobox', { name: 'Field' })).toHaveCount(0);
  await expect(eventSelectControl(page, 'Value operator')).toContainText('Did not appear');
  const days = panel.getByRole('spinbutton', { name: 'Days', exact: true });
  await expect(days).toHaveValue('14');
  await chooseEventOption(page, 'Value operator', 'starts with');
  const operand = panel.getByTitle('Value', { exact: true });
  await expect(operand).toHaveValue('');
  await operand.fill('premium_');
  await chooseEventOption(page, 'Value operator', 'Did not appear');
  await chooseEventOption(page, 'Appearance period', 'In the previous N days');
  await expect(days).toHaveValue('7');
  const before = queries.length;
  const run = page.getByRole('button', { name: 'Run query', exact: true });
  await chooseEventOption(page, 'Distinct field', 'Choose field');
  await expect(panel).toHaveCount(0);
  await run.click();
  await expect(page.getByRole('alert')).toContainText('Select a distinct field.');
  await chooseEventOption(page, 'Distinct field', 'projectId');
  await expect(panel.locator('code')).toHaveText('projectId');
  await days.fill('1.5');
  await run.click();
  await expect(page.getByRole('alert')).toContainText('whole number of days');
  expect(queries).toHaveLength(before);
  await days.fill('3');
  await chooseEventOption(page, 'Value operator', 'Appeared');
  expect(await submitQuery(page)).toHaveProperty('distinctHistory', { kind: 'active', days: 3 });
  await chooseEventOption(page, 'Appearance period', 'For the first time');
  await expect(days).toHaveCount(0);
  await expect(page.getByText('Filters changed or the last query failed')).toBeVisible();
  const exported = page.waitForRequest('**/api/workflow-events/query');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download CSV' }).click();
  const csvQuery = (await exported).postDataJSON();
  expect(csvQuery.distinctField).toEqual({ kind: 'metadata', name: 'projectId' });
  expect(csvQuery.distinctHistory).toEqual({ kind: 'first' });
  expect((await csvRows(await download))[0]).toEqual(['Group', 'Count']);
  await chooseEventOption(page, 'Appearance period', 'In the previous period');
  await chooseEventOption(page, 'Value operator', 'Did not appear');
  expect(await submitQuery(page)).toHaveProperty('distinctHistory', { kind: 'notPrevious' });
  await panel.locator('.rule-remove').click();
  await expect(panel.getByText('With no rules, every distinct value is counted.')).toBeVisible();

  await chooseEventOption(page, 'Combinator', 'OR', panel);
  await panel.getByRole('button', { name: '+ Rule' }).click();
  await panel.getByRole('button', { name: '+ Group' }).click();
  const group = panel.locator('.ruleGroup .ruleGroup');
  const add = group.getByRole('button', { name: '+ Rule' });
  await add.click();
  await chooseEventOption(page, 'Appearance period', 'Sometime before', group);
  await add.click();
  await chooseEventOption(page, 'Value operator', 'starts with', group.locator('.rule').last());
  await operand.fill('premium_');
  expect(await submitQuery(page)).toHaveProperty('distinctHistory', {
    combinator: 'or',
    rules: [
      { kind: 'first' },
      { combinator: 'and', rules: [{ kind: 'returning' }, { operator: 'startsWith', value: 'premium_' }] },
    ],
  });
});

test('late variable discovery preserves focus while editing a literal', async ({ page }) => {
  await setup(page);
  const release = Promise.withResolvers<void>();
  await page.route('**/api/app-settings/workflow-event-variables', async (route) => {
    await release.promise;
    await route.fulfill({
      headers: { etag: '"variables"' },
      json: { variables: [{ id: '31227504-0216-4aa8-903b-0dcbeddbe78e', name: 'Literal', value: '001' }] },
    });
  });
  await open(page);
  const text = page.getByRole('textbox', { name: 'Value', exact: true });
  try {
    await page.getByRole('button', { name: '+ Rule', exact: true }).click();
    await chooseEventOption(page, 'Field', 'Data: text');
    await text.fill('001');
  } finally {
    release.resolve();
  }
  await expect(eventSelectControl(page, 'Condition value source')).toContainText('Literal');
  await expect(text).toBeFocused();
  await expect(text).toHaveValue('001');
  await eventSelectControl(page, 'Condition value source').click();
  await page.locator('.workflow-event-select__option').filter({ hasText: 'Literal (variable)' }).click();
  await expect(text).toHaveCount(0);
});

test('a concurrent deletion of the last variable leaves the draft recoverable under a new ID', async ({ page }) => {
  await setup(page);
  const id = crypto.randomUUID();
  let library: WorkflowEventVariables = { variables: [{ id, name: 'Players', value: ['001'] }] };
  await page.route('**/api/app-settings/workflow-event-variables', (route) => {
    if (route.request().method() === 'PATCH') {
      if (library.variables.length) {
        library = { variables: [] };
        return route.fulfill({ status: 409, json: { error: 'Conflict' } });
      }
      library = route.request().postDataJSON();
    }
    return route.fulfill({ headers: { etag: library.variables.length ? '"original"' : '"empty"' }, json: library });
  });
  await open(page);
  await page.getByRole('button', { name: 'Variables', exact: true }).click();
  await page.getByLabel('Values', { exact: true }).fill('002, 003');
  await page.getByRole('button', { name: 'Update variable' }).click();
  await expect(page.getByRole('alert')).toContainText('deleted in another session');
  await expect(page.getByRole('button', { name: 'Delete variable' })).toBeDisabled();
  await page.getByRole('button', { name: 'Keep draft as new' }).click();
  await page.getByRole('button', { name: 'Save variable' }).click();
  await expect(page.getByText('Variables saved.')).toBeVisible();
  expect(library.variables).toEqual([{ id: expect.any(String), name: 'Players', value: ['002', '003'] }]);
  expect(library.variables[0]!.id).not.toBe(id);
});

test('large variable libraries remain searchable and editable on narrow screens', async ({ page }) => {
  await setup(page);
  const variables = Array.from({ length: 100 }, (_, i) => ({
    id: crypto.randomUUID(),
    name: i === 99 ? 'Test players ' + 'A'.repeat(80) : 'Team ' + i,
    value: ['001', '002'],
  }));
  await page.route('**/api/app-settings/workflow-event-variables', (route) =>
    route.fulfill({ headers: { etag: '"variables"' }, json: { variables } }),
  );
  await open(page);
  await page.getByRole('button', { name: 'Variables', exact: true }).click();
  const modal = page.getByTestId('workflow-events-modal');
  const search = modal.getByRole('searchbox', { name: 'Find a variable' });
  await expect(modal.getByRole('button', { name: /Team 0/ })).toHaveAttribute('aria-pressed', 'true');
  await search.fill('TEST');
  await expect(modal.getByRole('button', { name: /Team 0/ })).toHaveCount(0);
  const selected = modal.getByRole('button', { name: /^Test players/ });
  await expect(selected).toHaveAttribute('title', variables[99]!.name);
  await selected.click();
  await expect(modal.getByLabel('Variable name')).toHaveValue(variables[99]!.name);
  await page.setViewportSize({ width: 390, height: 820 });
  await search.clear();
  await expect(selected).toBeInViewport({ ratio: 0.95 });
  expect(
    await modal.locator('.workflow-events-content').evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1);
  const values = modal.getByRole('textbox', { name: 'Values', exact: true });
  await values.fill('003');
  await page.getByRole('button', { name: 'Events mode' }).click();
  await page.getByRole('button', { name: 'Variables', exact: true }).click();
  await expect(values).toHaveValue('003');
});

test('typed variables follow the field and operator across event and value conditions', async ({ page }) => {
  await setupAnalytics(page);
  let library: WorkflowEventVariables = { variables: [] };
  const release = Promise.withResolvers<void>();
  await page.route('**/api/app-settings/workflow-event-variables', async (route) => {
    if (route.request().method() === 'PATCH') {
      await release.promise;
      library = route.request().postDataJSON();
    }
    return route.fulfill({ headers: { etag: '"variables"' }, json: library });
  });
  await open(page);
  const variables = page.getByRole('button', { name: 'Variables', exact: true });
  await variables.click();
  await page.getByLabel('Variable name').fill('Test players');
  const value = page.getByRole('textbox', { name: 'Value', exact: true });
  const values = page.getByRole('textbox', { name: 'Values', exact: true });
  await value.fill('001,002');
  await chooseEventOption(page, 'Variable type', 'String list');
  await expect(values).toHaveValue('"001,002"');
  await chooseEventOption(page, 'Variable type', 'String');
  await expect(value).toHaveValue('001,002');
  await chooseEventOption(page, 'Variable type', 'Number list');
  await values.fill('1, 2\n3');
  try {
    await page.getByRole('button', { name: 'Save variable' }).click();
    await expect(page.getByRole('button', { name: 'Events mode' })).toBeDisabled();
  } finally {
    release.resolve();
  }
  await expect(page.getByText('Variables saved.')).toBeVisible();
  expect(library.variables[0]!.value).toEqual([1, 2, 3]);
  const ref = { variableId: library.variables[0]!.id, type: 'number' };
  await page.getByRole('button', { name: 'New variable' }).click();
  await expect(page.getByLabel('Variable name')).toBeFocused();
  await page.getByLabel('Variable name').fill('Threshold');
  await chooseEventOption(page, 'Variable type', 'Number');
  await page.getByLabel('Value', { exact: true }).fill('0');
  await page.getByRole('button', { name: 'Save variable' }).click();
  await expect(page.getByText('Variables saved.')).toBeVisible();
  await page.getByRole('button', { name: 'Events mode' }).click();
  const source = 'Condition value source';
  const conditions = page.getByRole('region', { name: 'Event conditions', exact: true });
  await conditions.getByRole('button', { name: '+ Rule' }).click();
  await chooseEventOption(page, 'Field', 'Data: user_id');
  await chooseEventOption(page, 'Operator', 'is not one of');
  await chooseEventOption(page, source, 'Test players');
  expect((await submitQuery(page)).filter).toMatchObject({ rules: [{ operator: 'notIn', value: ref }] });
  await openAnalytics(page);
  await expect(eventSelectControl(page, source)).toContainText('Test players');
  await page.getByRole('button', { name: 'Events mode' }).click();
  await chooseEventOption(page, 'Operator', 'greater than');
  await chooseEventOption(page, source, 'Threshold');
  expect((await submitQuery(page)).filter).toMatchObject({
    rules: [{ operator: 'gt', value: { variableId: library.variables[1]!.id, type: 'number' } }],
  });
  const panel = await addUserIdCondition(page);
  await chooseEventOption(page, 'Value operator', 'is one of');
  await chooseEventOption(page, source, 'Test players', panel);
  expect(await submitQuery(page)).toHaveProperty('distinctHistory', { operator: 'in', value: ref });
  await chooseEventOption(page, source, 'Literal', panel);
  await expect(panel.locator('textarea')).toHaveValue('');
});

test(
  'saved queries and dashboard reads follow renamed variables without exposing their values',
  { tag: '@managed-workflow-events' },
  async ({ page }) => {
    await setupManaged(
      page,
      'workflow-events/capabilities',
      'workflow-events/query',
      'app-settings/workflow-event-variables',
      'app-settings/workflow-event-queries',
    );
    // The initial browse holds the single database reader even if changing tabs aborts the browser request.
    await Promise.all([page.waitForResponse('**/api/workflow-events/query'), open(page)]);
    const variables = page.getByRole('button', { name: 'Variables', exact: true });
    await variables.click();
    const name = page.getByLabel('Variable name');
    const values = page.getByRole('textbox', { name: 'Values', exact: true });
    await name.fill('Projects');
    await chooseEventOption(page, 'Variable type', 'String list');
    await values.fill('game\nprivate-id');
    await page.getByRole('button', { name: 'Save variable' }).click();
    await expect(page.getByText('Variables saved.')).toBeVisible();
    await page.getByRole('button', { name: 'Events mode' }).click();
    await page.getByLabel('Event name', { exact: true }).fill('continuation');
    await page.getByRole('button', { name: '+ Rule', exact: true }).click();
    await chooseEventOption(page, 'Field', 'projectId');
    await chooseEventOption(page, 'Operator', 'is one of');
    await chooseEventOption(page, 'Condition value source', 'Projects');
    await page.getByRole('button', { name: 'Summary', exact: true }).click();
    await submitQuery(page);
    await expect(page.getByRole('cell', { name: '5', exact: true })).toBeVisible();
    const queryName = 'Filtered projects';
    await saveEventQuery(page, queryName);
    const preview = () => dashboardPreview(page, queryName, 'query', 'eventTable');
    const before = await preview();
    expect(before.table.cells[0][1]).toBe('5');
    expect(JSON.stringify(before)).not.toContain('private-id');

    await variables.click();
    await page.getByRole('button', { name: 'Delete variable' }).click();
    await expect(page.getByRole('alert')).toContainText(queryName);
    await name.fill('Test projects');
    await values.fill('private-id');
    await page.getByRole('button', { name: 'Update variable' }).click();
    await expect(page.getByText('Variables saved.')).toBeVisible();
    expect((await preview()).table.cells[0][1]).toBe('0');
    await open(page);
    await chooseEventOption(page, 'Saved queries', queryName);
    await expect(eventSelectControl(page, 'Condition value source')).toContainText('Test projects');
    await submitQuery(page);
    await expect(page.getByRole('cell', { name: '0', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Delete saved query' }).click();
    await expect(page.getByText('Saved queries updated.')).toBeVisible();
    await variables.click();
    await page.getByRole('button', { name: /Test projects/ }).click();
    await page.getByRole('button', { name: 'Delete variable' }).click();
    await expect(page.getByText('Variables saved.')).toBeVisible();
  },
);

test('value operators follow the distinct field type and preserve literal commas', async ({ page }) => {
  await setup(page);
  await open(page);
  const panel = await addUserIdCondition(page);
  const operator = eventSelectControl(page, 'Value operator');
  await operator.click();
  const menu = page.locator('.workflow-event-select__menu');
  await expect(menu.getByText('contains', { exact: true })).toHaveCount(0);
  await expect(menu.getByText('is missing', { exact: true })).toHaveCount(0);
  await menu.getByText('at least', { exact: true }).click();
  await panel.getByTitle('Value', { exact: true }).fill('0');
  expect(await submitQuery(page)).toHaveProperty('distinctHistory', { operator: 'gte', value: 0 });
  await chooseEventOption(page, 'Distinct field', 'projectId');
  await page.getByRole('button', { name: 'Run query', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('compatible with the field type');
  await chooseEventOption(page, 'Value operator', 'equals');
  await panel.getByTitle('Value', { exact: true }).fill('one,two');
  await chooseEventOption(page, 'Value operator', 'is one of');
  await expect(panel.locator('textarea')).toHaveValue('"one,two"');
  expect(await submitQuery(page)).toHaveProperty('distinctHistory', { operator: 'in', value: ['one,two'] });
  await chooseEventOption(page, 'Distinct field', 'Run result');
  await chooseEventOption(page, 'Value operator', 'equals');
  await chooseEventOption(page, 'Value', 'Successful');
  await page.route(
    '**/api/workflow-events/query',
    (route) =>
      route.fulfill({
        json: { ...result([]), outcomeView: 'fixture-view', groups: [{ keys: [], count: '1' }] },
      }),
    { times: 1 },
  );
  expect(await submitQuery(page)).toHaveProperty('distinctHistory', { operator: 'eq', value: 'successful' });
  await expect(page.getByRole('cell', { name: '1', exact: true })).toBeVisible();
});

test('a comparison draft keeps its operands when repairing a deleted source or removing an unused one', async ({
  page,
}) => {
  const savedQueries = ['All', 'Purchases', 'Visits', 'Returns'].map(
    (name, i): SavedQueryEntry => ({
      id: `12345678-1234-4234-8234-123456789ab${i}`,
      name,
      definition: {
        query: { mode: 'summary', from: '2026-12-01T00:00:00Z', to: '2026-12-02T00:00:00Z', eventName: name },
        source: '',
        projectId: '',
        columns: [],
        fieldTypes: [],
      },
    }),
  );
  await setup(page, { savedQueries });
  await open(page);
  await chooseEventOption(page, 'Saved queries', 'Purchases');
  const compare = page.getByRole('button', { name: 'Combine queries', exact: true });
  await compare.click();
  await chooseEventOption(page, 'Source query 2', 'All');
  const alias = page.getByLabel('Display name 2');
  const run = page.getByRole('button', { name: 'Run query' });
  await alias.fill(' purchases ');
  await expect(run).toBeDisabled();
  await expect(page.getByText(/unique series names/)).toBeVisible();
  await alias.fill('Total');
  await expect(run).toBeEnabled();

  await chooseEventOption(page, 'Saved queries', 'All');
  await page.getByRole('button', { name: 'Delete saved query' }).click();
  await expect(eventSelectControl(page, 'Saved queries')).toContainText('Unsaved query');
  await compare.click();
  await expect(eventSelectControl(page, 'Source query 1')).toContainText('Purchases');
  await expect(alias).toHaveValue('Total');
  await page.getByLabel('Query name', { exact: true }).fill('Comparison');
  const actions = [
    run,
    page.getByRole('button', { name: 'Save query', exact: true }),
    page.getByRole('button', { name: 'Download CSV' }),
  ];
  for (const action of actions) await expect(action).toBeDisabled();
  await chooseEventOption(page, 'Source query 2', 'Visits');
  for (const action of actions) await expect(action).toBeEnabled();

  await page.getByRole('button', { name: '+ Add query', exact: true }).click();
  await chooseEventOption(page, 'Source query 3', 'Returns');
  await page.getByRole('button', { name: '+ Add calculation' }).click();
  await page.getByLabel('Calculation name 1').fill('Return rate');
  await chooseEventOption(page, 'Left input 1', 'Returns');
  await expect(page.getByRole('button', { name: 'Remove query 3' })).toBeDisabled();
  await page.getByRole('button', { name: 'Remove query 1' }).click();
  await expect(eventSelectControl(page, 'Left input 1')).toContainText('Returns');
  await expect(eventSelectControl(page, 'Right input 1')).toContainText('Total');
  await expect(run).toBeEnabled();
});

test(
  'Combine queries aligns saved summaries and restores grouped bars, line selection and unsplit totals',
  { tag: '@managed-workflow-events' },
  async ({ page }) => {
    await setupManaged(
      page,
      'workflow-events/capabilities',
      'workflow-events/query',
      'app-settings/workflow-event-queries',
    );
    await page.addInitScript(() => localStorage.setItem('rivet.workflow-events.timeZone', 'UTC'));
    await open(page);
    await page.getByLabel('Event name', { exact: true }).fill('daily_players');
    await page.getByLabel('Data field path', { exact: true }).fill('user_id');
    await page.getByRole('button', { name: 'Add field', exact: true }).click();
    await page.getByRole('button', { name: 'Summary', exact: true }).click();
    await saveEventQuery(page, 'Play events');
    await chooseEventOption(page, 'Saved queries', 'Unsaved query');
    await chooseEventOption(page, 'Metric', 'Count distinct values');
    await chooseEventOption(page, 'Distinct field', 'Data: user_id');
    await saveEventQuery(page, 'Unique players', 'Source description');
    await chooseEventOption(page, 'Saved queries', 'Unsaved query');
    await page
      .getByRole('region', { name: 'Value conditions' })
      .getByRole('button', { name: '+ Rule', exact: true })
      .click();
    await chooseLast(page, 1, 'weeks');
    await saveEventQuery(page, 'First visits');
    await page.getByRole('button', { name: 'Combine queries', exact: true }).click();
    await expect(eventSelectControl(page, 'Source query 1')).toContainText('First visits');
    await expect(page.getByLabel('Period length')).toHaveValue('1');
    await expect(eventSelectControl(page, 'Period unit')).toHaveText('week');
    const run = page.getByRole('button', { name: 'Run query', exact: true });
    await expect(run).toBeDisabled();
    await chooseEventOption(page, 'Source query 2', 'Unique players');
    await page.getByLabel('Display name 1').fill('New');
    await page.getByRole('button', { name: 'Exact dates' }).click();
    await page.getByLabel('From (UTC)').fill('2026-12-02T00:00');
    await page.getByLabel('To (exclusive, UTC)').fill('2026-12-05T00:00');
    await saveEventQuery(page, 'Daily audience', 'New and total players');
    await open(page);
    await chooseEventOption(page, 'Saved queries', 'Daily audience');
    await expect(page.getByLabel('Display name 1')).toHaveValue('New');
    await run.click();
    // Player 1 appeared before the range. Player 2 appeared twice on their first day.
    const cells = [
      ['2026-12-02', '1', '2'],
      ['2026-12-03', '2', '3'],
      ['2026-12-04', '0', '0'],
    ];
    const headers = ['Day (UTC)', 'New', 'Unique players'];
    await expect(page.getByRole('columnheader')).toHaveText(headers);
    await expect(page.getByRole('cell')).toHaveText(cells.flat());
    await page.getByRole('button', { name: 'Chart', exact: true }).click();
    const chart = page.getByRole('region', { name: 'Result chart' });
    await expect(chart.locator('.chart-value-label')).toHaveText([1, 2].flatMap((i) => cells.map((row) => row[i]!)));
    // Each populated day must have two visible bars side by side in query order.
    const bars = await chart.locator('.recharts-bar-rectangles').evaluateAll((groups) =>
      groups.map((group) =>
        Array.from(group.querySelectorAll('path'), (path) => {
          const { left, right } = path.getBoundingClientRect();
          return { left, right };
        }),
      ),
    );
    expect(bars).toHaveLength(2);
    let previousRight = 0;
    for (const day of [0, 1]) {
      for (const series of bars) {
        const { left, right } = series[day]!;
        expect(left).toBeGreaterThanOrEqual(previousRight);
        expect(right).toBeGreaterThan(left);
        previousRight = right;
      }
    }
    const table = await dashboardPreview(page, 'Daily audience', 'query', 'eventTable', 'UTC');
    expect(table).toMatchObject({ description: 'New and total players', table: { headers, cells } });

    // Reverting a split clears the stale warning. A renamed series should become visible.
    const warning = page.getByText('Showing the previous result.', { exact: false });
    await chooseEventOption(page, 'Split by time', 'No split');
    await expect(warning).toBeVisible();
    await chooseEventOption(page, 'Split by time', 'Day');
    await expect(warning).toHaveCount(0);
    await chart.getByRole('button', { name: 'Remove Unique players' }).click();
    await page.getByLabel('Display name 2').fill('Total');
    await expect(warning).toBeVisible();
    await run.click();
    await expect(chart.getByRole('button', { name: 'Remove Total' })).toBeVisible();
    await chart.getByRole('button', { name: 'Lines', exact: true }).click();
    await expect(chart.locator('.recharts-line-curve')).toHaveCount(2);

    // Unsplit totals must recompute distinct values across the entire range.
    await page.getByRole('button', { name: '+ Add query', exact: true }).click();
    await chooseEventOption(page, 'Source query 3', 'Play events');
    await chooseEventOption(page, 'Split by time', 'No split');
    await run.click();
    await expect(page.getByRole('cell')).toHaveText(['3', '4', '6']);
  },
);

test(
  'named event queries persist across reload, restore without running, update and delete',
  { tag: '@managed-workflow-events' },
  async ({ page }) => {
    const queries = await setupManaged(page, 'app-settings/workflow-event-queries');
    await open(page);
    await toggleColumns(page, ['Time (UTC)', 'Data: user_id', 'Data: text']);
    await page.getByLabel('Event name', { exact: true }).fill('workflow_step');
    const panel = await addUserIdCondition(page);
    const add = panel.getByRole('button', { name: '+ Rule', exact: true });
    const lastRule = panel.locator('.rule').last();
    await chooseEventOption(page, 'Appearance period', 'Sometime before');
    await add.click();
    await chooseEventOption(page, 'Value operator', 'Did not appear', lastRule);
    await chooseEventOption(page, 'Appearance period', 'In the previous N days', lastRule);
    await expect(panel.getByRole('spinbutton')).toHaveValue('7');
    await panel.getByRole('spinbutton').fill('5');
    await add.click();
    await chooseEventOption(page, 'Value operator', 'is not one of', lastRule);
    await panel.locator('textarea').fill('123, 456');
    await chooseLast(page, 3, 'weeks');
    await chooseEventOption(page, 'Split by time', 'Day');
    const description = descriptionField(page);
    const text = 'Unique users\nExcludes test accounts';
    await saveEventQuery(page, 'Users by workflow', `  ${text}  `);
    const preview = await dashboardPreview(page, 'Users by workflow', 'query', 'eventChart');
    expect(preview.description).toBe(text);
    expect(preview.chart.metric).toBe('Distinct · Data: user_id');
    expect(preview.chart.bucket.unit).toBe('day');
    await open(page);
    await expect(page.getByRole('cell', { name: 'workflow_step', exact: true })).toBeVisible();
    const before = queries.length;
    await chooseEventOption(page, 'Saved queries', 'Users by workflow');
    await expect(description).toHaveValue(text);
    await expect(eventSelectControl(page, 'Split by time')).toContainText('By day');
    await expect(page.getByLabel('Period length')).toHaveValue('3');
    await expect(eventSelectControl(page, 'Period unit')).toContainText('weeks');
    await expect(page.getByLabel('Event name', { exact: true })).toHaveValue('workflow_step');
    await expect(eventSelectControl(page, 'Metric')).toContainText('Count distinct values');
    await expect(eventSelectControl(page, 'Distinct field')).toContainText('Data: user_id');
    await expect(panel.locator('code')).toHaveText(['Data: user_id', 'Data: user_id', 'Data: user_id']);
    await expect(eventSelectControl(page, 'Appearance period').first()).toContainText('sometime before');
    await expect(panel.getByRole('spinbutton')).toHaveValue('5');
    await expect(panel.locator('textarea')).toHaveValue('123\n456');
    expect(queries).toHaveLength(before);
    await page.getByRole('button', { name: 'Events', exact: true }).click();
    await expect(page.locator('th[scope="col"]')).toHaveText(['Event', 'Project', 'Data: user_id', 'Data: text']);
    await page.getByLabel('Query name', { exact: true }).fill('Updated query');
    await description.fill('   ');
    await page.getByRole('button', { name: 'Update query', exact: true }).click();
    await expect(eventSelectControl(page, 'Saved queries')).toContainText('Updated query');
    await expect(description).toHaveValue('');
    expect(await dashboardPreview(page, 'Updated query', 'query', 'eventTable')).not.toHaveProperty('description');
    await page.getByRole('button', { name: 'Delete saved query', exact: true }).click();
    await expect(eventSelectControl(page, 'Saved queries')).toContainText('Unsaved query');
    await page.getByRole('combobox', { name: 'Saved queries', exact: true }).click();
    const menu = page.locator('.workflow-event-select__menu');
    await expect(menu.getByText('Unsaved query', { exact: true })).toBeVisible();
    await expect(menu.getByText(/^(Users by workflow|Updated query)$/)).toHaveCount(0);
    await page.getByRole('combobox', { name: 'Saved queries', exact: true }).press('Escape');
    await expect(page.getByLabel('Event name', { exact: true })).toHaveValue('workflow_step');
  },
);

test(
  'Combine queries calculates the daily share of unmatched threads from a single saved join',
  { tag: '@managed-workflow-events' },
  async ({ page }) => {
    await setupManaged(
      page,
      'workflow-events/capabilities',
      'workflow-events/query',
      'app-settings/workflow-event-queries',
      'app-settings/workflow-event-combinations',
    );
    await page.addInitScript(() => localStorage.setItem('rivet.workflow-events.timeZone', 'UTC'));
    await open(page);
    await page.getByRole('button', { name: 'Combine queries', exact: true }).click();
    await chooseEventOption(page, 'Source query 1', 'Thread activity · Pregen only');
    await chooseEventOption(page, 'Source query 2', 'Thread activity · All rows');
    await page.getByRole('button', { name: '+ Add calculation' }).click();
    await page.getByLabel('Calculation name 1').fill('Unmatched');
    await page.getByRole('button', { name: 'Exact dates' }).click();
    await page.getByLabel('From (UTC)').fill('2026-12-01T00:00');
    await page.getByLabel('To (exclusive, UTC)').fill('2026-12-05T00:00');
    await saveEventQuery(page, 'Daily unmatched');
    await open(page);
    await chooseEventOption(page, 'Saved queries', 'Daily unmatched');
    await expect(page.getByLabel('Calculation name 1')).toHaveValue('Unmatched');
    await submitQuery(page);
    const cells = [
      ['2026-12-01', '50'],
      ['2026-12-02', '100'],
      ['2026-12-03', ''],
      ['2026-12-04', '0'],
    ];
    await expect(page.getByRole('cell')).toHaveText(cells.flat());
    await page.getByRole('button', { name: 'Chart', exact: true }).click();
    const chartRegion = page.getByRole('region', { name: 'Result chart' });
    await expect(chartRegion.locator('.chart-value-label')).toHaveText(['50', '100', '0']);
    await expect(chartRegion.getByText('2026-12-03', { exact: true })).toBeVisible();
    const headers = ['Day (UTC)', 'Unmatched (%)'];
    // Export a changed formula without replacing the displayed percentage.
    await chooseEventOption(page, 'Operation 1', '÷ Divide by');
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download CSV' }).click();
    expect(await csvRows(await download)).toEqual([
      ['Day (UTC)', 'Unmatched'],
      ...cells.map(([date, count]) => [date, count === '' ? '' : String(Number(count) / 100)]),
    ]);
    await expect(page.getByRole('columnheader')).toHaveText(headers);
    expect((await dashboardPreview(page, 'Daily unmatched', 'query', 'eventTable', 'UTC')).table).toMatchObject({
      headers,
      cells,
    });
    const { chart } = await dashboardPreview(page, 'Daily unmatched', 'query', 'eventChart', 'UTC');
    expect(chart.points.map((p: { value: number }) => p.value)).toEqual([50, 100, 0]);
    expect(chart.emptyPeriods).toEqual([expect.stringMatching(/^2026-12-03/)]);
    await chooseEventOption(page, 'Operation 1', '% of');
    await chooseEventOption(page, 'Split by time', 'No split');
    await submitQuery(page);
    await expect(page.getByRole('cell')).toHaveText(['25']);
  },
);

test(
  'Combine saves a business-key join, shows typed values, and exports the current draft in one fresh read',
  { tag: '@managed-workflow-events' },
  async ({ page }) => {
    // Non-HTTPS LAN dashboards still have getRandomValues, but no native randomUUID.
    await page.addInitScript(() => Object.defineProperty(Crypto.prototype, 'randomUUID', { value: undefined }));
    await setupManaged(
      page,
      'workflow-events/capabilities',
      'workflow-events/query',
      'app-settings/workflow-event-combinations',
    );
    let joins = 0;
    await page.route('**/api/workflow-events/query', (route) => {
      if (route.request().postDataJSON().mode !== 'combine') return route.fulfill({ json: result() });
      joins++;
      return route.fallback();
    });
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
      await chooseEventOption(page, 'Key 1 for Source ' + i, 'Data: ' + key);
    }
    await chooseEventOption(page, 'Field for column 1', 'Source 1 · Data: flag');
    await chooseEventOption(page, 'Field for column 2', 'Source 2 · Data: orderId');
    await modal.getByLabel('Column heading', { exact: true }).nth(1).fill('Order ID');
    await chooseLast(page, 2, 'hours');
    await saveEventQuery(page, 'Matched orders', 'By order ID');
    const orders = await dashboardPreview(page, 'Matched orders', 'combine', 'eventChart');
    expect(orders.chart.points).toMatchObject([
      { label: 'Source 1 + Source 2', value: 30 },
      { label: 'Source 1 only', value: 1 },
    ]);
    await chooseLast(page, 48, 'hours');
    await chooseEventOption(page, 'Split by time', 'Hour');
    await modal.getByLabel('Query name', { exact: true }).fill('Combined browser fixture');
    await modal.getByRole('button', { name: 'Update query', exact: true }).click();
    await expect(eventSelectControl(page, 'Saved queries')).toContainText('Combined browser fixture');
    const preview = await dashboardPreview(page, 'Combined browser fixture', 'combine', 'eventChart');
    expect(preview.description).toBe('By order ID');
    expect(preview.chart.points).toMatchObject([{ value: 31 }, { value: 30 }]);
    const { table } = await dashboardPreview(page, 'Combined browser fixture', 'combine', 'eventTable');
    await modal.getByRole('button', { name: 'Exact dates' }).click();
    await chooseEventOption(page, 'Split by time', 'No split');
    await modal.getByRole('button', { name: 'Close workflow events' }).click();
    await page.getByRole('button', { name: 'Workflow events', exact: true }).click();
    await chooseEventOption(page, 'Saved queries', 'Combined browser fixture');
    await expect(eventSelectControl(page, 'Split by time')).toContainText('By hour');
    await expect(page.getByLabel('Period length')).toHaveValue('48');
    await expect(eventSelectControl(page, 'Period unit')).toContainText('hours');
    await expect(modal.getByLabel('Event name', { exact: true }).first()).toHaveValue('combine_left');
    expect(joins).toBe(0);
    await modal.getByRole('button', { name: 'Run query', exact: true }).click();
    await expect(modal.getByText(/61 combined rows/)).toBeVisible();
    const rows = modal.locator('tbody tr');
    await expect(modal.getByRole('columnheader', { name: /^Hour \(/ })).toBeVisible();
    await expect(rows.nth(0).getByRole('cell').nth(2)).toHaveText('false');
    await expect(rows.nth(1).getByRole('cell').nth(2)).toHaveText('false');
    await expect(rows.nth(0).getByRole('cell').nth(3)).toHaveText('61');
    await expect(rows.nth(0).locator('code').first()).toHaveAttribute('title', 'string');
    await expect(rows.nth(1).locator('code').first()).toHaveAttribute('title', 'boolean');
    await modal.getByRole('button', { name: 'Next page' }).click();
    await expect(modal.locator('tbody tr')).toHaveCount(11);
    expect(joins).toBe(1);
    await modal.getByLabel('Column heading', { exact: true }).nth(1).fill('Export order ID');
    const downloading = page.waitForEvent('download');
    await modal.getByRole('button', { name: 'Download CSV' }).click();
    const csv = await csvRows(await downloading);
    expect(csv[0]).toEqual([expect.stringMatching(/^Hour \(/), 'Source 1 · Data: flag', 'Export order ID']);
    expect(csv.slice(1)).toEqual(table.cells);
    expect(csv.slice(1)).toEqual(
      Array.from({ length: 61 }, (_, i) => [
        expect.stringMatching(/\d\d:00/),
        'false',
        i === 30 ? 'No match' : String(61 - i),
      ]),
    );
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

test('panel toggles preserve drafts, follow moved sources and remember their state after reload', async ({ page }) => {
  const queries = await setup(page, { combine: true });
  await open(page);
  const modal = page.getByTestId('workflow-events-modal');
  const panel = (name: string) => modal.getByRole('region', { name, exact: true });
  const toggle = (name: string) => panel(name).getByRole('heading', { level: 3 }).getByRole('button');
  const fold = async (name: string, content: Locator) => {
    const button = toggle(name);
    await expect(button).toHaveAttribute('aria-expanded', 'true');
    await expect(content).toBeVisible();
    await button.click();
    await expect(button).toHaveAttribute('aria-expanded', 'false');
    await expect(content).toBeHidden();
  };

  const eventName = modal.getByLabel('Event name', { exact: true });
  const customPath = modal.getByLabel('Data field path', { exact: true });
  const addRule = panel('Event conditions').getByRole('button', { name: '+ Rule', exact: true });
  await eventName.fill('retained_event');
  await customPath.fill('customer.id');
  await addRule.click();
  await fold('Filters', eventName);
  await fold('Custom fields', customPath);
  await fold('Event conditions', addRule);
  await toggle('Filters').press('Tab');
  await expect(toggle('Custom fields')).toBeFocused();
  await toggle('Filters').press('Enter');
  await expect(toggle('Filters')).toBeFocused();
  await expect(eventName).toHaveValue('retained_event');
  await toggle('Custom fields').press('Space');
  await expect(customPath).toHaveValue('customer.id');
  await toggle('Event conditions').click();
  await expect(panel('Event conditions').getByRole('combobox', { name: 'Field', exact: true })).toBeVisible();
  await toggle('Filters').click();

  const combine = modal.getByRole('button', { name: 'Combine events', exact: true });
  await combine.click();
  const base = panel('Source 1');
  const additional = panel('Source 2');
  await expect(toggle('Source 1')).toHaveText('Base source: Source 1');
  const draftPath = base.getByLabel('Data path', { exact: true });
  await draftPath.fill('unfinished.path');
  const sourceName = additional.getByLabel('Source name');
  await sourceName.fill(' ');
  await expect(toggle('Source 2')).toHaveText('Additional source: Source 2');
  await sourceName.fill('Payments');
  await expect(toggle('Source 2')).toHaveText('Additional source: Payments');

  const match = eventSelectControl(page, 'Match on');
  await match.click();
  const menu = page.locator('.workflow-event-select__menu');
  await expect(menu).toBeVisible();
  await fold('Match on', match);
  await expect(menu).toBeHidden();
  for (const [name, content] of [
    ['Source 1', draftPath],
    ['Source 2', sourceName],
    ['Columns', panel('Columns').getByRole('button', { name: 'Add column', exact: true })],
    ['Result conditions', panel('Result conditions').getByRole('button', { name: '+ Rule', exact: true })],
  ] as const) {
    await fold(name, content);
    await toggle(name).press('Enter');
    await expect(content).toBeVisible();
  }
  await expect(draftPath).toHaveValue('unfinished.path');

  await modal.getByRole('button', { name: 'Add source', exact: true }).click();
  const third = panel('Source 3');
  const longName = 'Shipments ' + 'W'.repeat(90);
  await third.getByLabel('Source name').fill(longName);
  await third.getByLabel('Data path', { exact: true }).fill('delivery.id');
  await toggle('Source 3').click();
  await additional.getByRole('button', { name: 'Remove source', exact: true }).click();
  const moved = toggle('Source 2');
  await expect(moved).toHaveText('Additional source: ' + longName);
  await expect(moved).toHaveAttribute('aria-expanded', 'false');
  expect(await moved.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await moved.press('Enter');
  await expect(additional.getByLabel('Data path', { exact: true })).toHaveValue('delivery.id');
  await moved.click();
  expect(queries).toHaveLength(1);

  await modal.getByRole('button', { name: 'Events', exact: true }).click();
  await expect(toggle('Filters')).toHaveAttribute('aria-expanded', 'false');
  await page.evaluate(() => localStorage.setItem('rivet.workflow-events.folded.Conditions', '1'));
  await open(page);
  await expect(toggle('Event conditions')).toHaveText('Event conditions');
  await expect(toggle('Event conditions')).toHaveAttribute('aria-expanded', 'false');
  await expect(toggle('Filters')).toHaveAttribute('aria-expanded', 'false');
  await expect(toggle('Custom fields')).toHaveAttribute('aria-expanded', 'true');
  await combine.click();
  await expect(toggle('Match on')).toHaveAttribute('aria-expanded', 'false');
  await expect(moved).toHaveAttribute('aria-expanded', 'false');
  await expect(draftPath).toBeVisible();
});

test('removing a field used by folded result conditions blocks Combine until the field is restored', async ({
  page,
}) => {
  await setup(page, { combine: true });
  const queries: CombineQuery[] = [];
  await page.route('**/api/workflow-events/query', (route) => {
    const query = route.request().postDataJSON();
    if (query.mode !== 'combine') return route.fulfill({ json: result() });
    queries.push(query);
    return route.fulfill({ json: { mode: 'combine', queriedAt: result().queriedAt, invalidKeys: [0, 0], rows: [] } });
  });
  await open(page);
  const modal = page.getByTestId('workflow-events-modal');
  await startCombine(page);
  const base = modal.getByRole('region', { name: 'Source 1', exact: true });
  await base.getByLabel('Data path', { exact: true }).fill('amount');
  await chooseEventOption(page, 'Data type for Source 1', 'number');
  await base.getByRole('button', { name: 'Add field', exact: true }).click();
  const conditions = modal.getByRole('region', { name: 'Result conditions', exact: true });
  await conditions.getByRole('button', { name: '+ Rule', exact: true }).click();
  await chooseEventOption(page, 'Field', 'Source 1 · Data: amount');
  await chooseEventOption(page, 'Operator', 'is one of');
  await conditions.getByRole('textbox', { name: 'Value', exact: true }).fill('100,200\n300');
  const run = modal.getByRole('button', { name: 'Run query', exact: true });
  const { filter } = await submitQuery(page);
  expect(filter).toMatchObject({ rules: [{ operator: 'in', value: [100, 200, 300] }] });
  await expect(modal.getByRole('cell', { name: 'No matching combinations.' })).toBeVisible();
  const status = modal.locator('.workflow-events-result-status');
  await expect(status).toBeEmpty();

  await conditions.getByRole('heading', { level: 3 }).getByRole('button').click();
  await base.getByRole('button', { name: 'Remove amount', exact: true }).click();
  await expect(status).toHaveText('Query changed. Run again to update.');
  await run.click();
  await expect(modal.getByRole('alert')).toContainText('Choose a current source and field');
  expect(queries).toHaveLength(1);
  await base.getByLabel('Data path', { exact: true }).fill('amount');
  await base.getByRole('button', { name: 'Add field', exact: true }).click();
  expect((await submitQuery(page)).filter).toEqual(filter);
});

test('switching event views with an open selector leaves Escape usable after reopening', async ({ page }) => {
  await setup(page, { combine: true });
  await open(page);
  const modal = page.getByTestId('workflow-events-modal');
  const menu = page.locator('.workflow-event-select__menu');
  await modal.getByRole('button', { name: 'Choose columns' }).click();
  // Keep the menu open without covering the view switcher above it.
  await modal.getByRole('combobox', { name: 'Columns', exact: true }).fill('operationId');
  await expect(menu).toHaveText('operationId');
  await modal.getByRole('button', { name: 'Combine events', exact: true }).click();
  await expect(menu).toBeHidden();
  await expect(modal.locator('.workflow-events-saved + .workflow-events-view')).toBeInViewport();
  await expect(modal.getByRole('button', { name: 'Combine events', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(modal).toBeHidden();
  await page.getByRole('button', { name: 'Workflow events', exact: true }).click();
  await expect(modal.getByRole('region', { name: 'Source 1', exact: true })).toBeVisible();
  await eventSelectControl(page, 'Match on').click();
  await expect(menu).toBeVisible();
  await modal.getByRole('button', { name: 'Events', exact: true }).click();
  await expect(menu).toBeHidden();
  await expect(modal.getByRole('button', { name: 'Events', exact: true })).toBeFocused();
  await modal.getByRole('button', { name: 'Choose columns' }).click();
  const chip = modal.getByRole('button', { name: 'Reorder Event', exact: true });
  await chip.press('Space');
  await expect(chip).toHaveAttribute('aria-pressed', 'true');
  await modal.getByRole('button', { name: 'Summary', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(modal).toBeHidden();
});

function combined(value: string) {
  return {
    mode: 'combine',
    queriedAt: result().queriedAt,
    invalidKeys: [0, 0],
    rows: [{ counts: [1, 1], cells: [[value], [1]] }],
  };
}

async function startCombine(page: Page) {
  const modal = page.getByTestId('workflow-events-modal');
  await modal.getByRole('button', { name: 'Combine events', exact: true }).click();
  for (const name of ['Source 1', 'Source 2'])
    await modal
      .getByRole('region', { name, exact: true })
      .getByRole('combobox', { name: 'Event name', exact: true })
      .fill('parts');
}

test('a closed Combine export cannot download or repopulate rows after reopening', async ({ page }) => {
  await setup(page, { combine: true });
  let downloads = 0;
  page.on('download', () => downloads++);
  await open(page);
  await startCombine(page);
  const modal = page.getByTestId('workflow-events-modal');
  const run = modal.getByRole('button', { name: 'Run query', exact: true });
  await expectCancelledRead(
    page,
    modal.getByRole('button', { name: 'Download CSV' }),
    async () => {
      await modal.getByRole('button', { name: 'Close workflow events' }).click();
      await page.getByRole('button', { name: 'Workflow events', exact: true }).click();
      await expect(run).toBeVisible();
    },
    combined('Stale'),
  );
  await expect(modal.locator('table')).toHaveCount(0);
  await page.route('**/api/workflow-events/query', (route) => route.fulfill({ json: combined('Fresh') }));
  await run.click();
  await expect(modal.getByRole('cell', { name: 'Fresh', exact: true })).toBeVisible();
  expect(downloads).toBe(0);
});

test('Combine sorts before paging and charts keep their metric across time splits and missing matches', async ({
  page,
}) => {
  await setup(page, { combine: true });
  await open(page);
  await startCombine(page);
  const source = page.getByRole('region', { name: 'Source 2', exact: true });
  await source.getByLabel('Data path', { exact: true }).fill('price');
  await source.getByRole('button', { name: 'Add field' }).click();
  await chooseEventOption(page, 'Field for column 2', 'Source 2 · Data: price');
  await page.getByLabel('Column heading', { exact: true }).nth(1).fill('Price');
  let matched = true;
  let requests = 0;
  await page.route('**/api/workflow-events/query', (route) => {
    requests++;
    const { timeBucket } = route.request().postDataJSON() as CombineQuery;
    const paged = matched && !timeBucket;
    const rows = Array.from({ length: paged ? 51 : 1 }, (_, i) => ({
      counts: [1, matched ? 1 : 0],
      cells: [
        [paged ? new Date(Date.UTC(2026, 11, 1, 10, 50 - i)).toISOString() : row.recordedAt],
        matched ? [17] : [],
      ],
      bucketStart: timeBucket ? row.recordedAt : undefined,
    }));
    return route.fulfill({ json: { mode: 'combine', queriedAt: result().queriedAt, invalidKeys: [0, 0], rows } });
  });
  await submitQuery(page);
  const table = page.getByRole('table');
  await page.getByRole('button', { name: 'Next page' }).click();
  await expect(table.locator('tbody tr')).toHaveCount(1);
  await expect(table.getByRole('columnheader', { name: 'Source 1 time' })).toHaveAttribute('aria-sort', 'descending');
  await table.getByRole('button', { name: 'Sort by Source 1 time ascending' }).click();
  await expect(table.locator('tbody tr')).toHaveCount(50);
  await expect(table.getByRole('row').nth(1)).toContainText('2026-12-01 10:00 UTC');
  await page.getByRole('button', { name: 'Chart', exact: true }).click();
  const chart = page.getByRole('region', { name: 'Result chart' });
  await expect(chart.getByRole('listitem').locator('span')).toHaveText('Source 1 + Source 2');
  await expect(chart.getByRole('listitem').locator('strong')).toHaveText('51');
  await chooseEventOption(page, 'Chart show', 'Average · Price');
  await expect(chart.getByRole('listitem').locator('strong')).toHaveText('17');
  await chooseEventOption(page, 'Split by time', 'Day');
  await submitQuery(page);
  await expect(chart.getByRole('application')).toBeVisible();
  await expect(eventSelectControl(page, 'Chart group by')).toHaveText('No grouping');
  await chooseEventOption(page, 'Chart group by', 'Matched sources');
  await expect(chart).toContainText('Source 1 + Source 2');
  await chooseEventOption(page, 'Chart group by', 'No grouping');
  await chooseEventOption(page, 'Split by time', 'No split');
  matched = false;
  await submitQuery(page);
  await expect(chart).toContainText('1 row omitted (no numeric value)');
  await expect(eventSelectControl(page, 'Chart show')).toHaveText('Average · Price');
  await chooseEventOption(page, 'Chart show', 'Combined rows');
  await expect(chart.locator('.event-chart-single strong')).toHaveText('1');
  expect(requests).toBe(3);
});

test('Combine field discovery ignores stale responses and clears suggestions on denial', async ({ page }) => {
  await setup(page, { combine: true });
  await open(page);
  await expect(page.getByRole('cell', { name: 'workflow_step', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Combine events', exact: true }).click();
  const source = page.getByRole('region', { name: 'Source 1', exact: true });
  await source.getByLabel('Event name', { exact: true }).fill('parts');
  const suggest = source.getByRole('button', { name: 'Suggest fields' });
  const url = '**/api/workflow-events/fields';
  const field = source.getByText('score', { exact: true });
  const discover = async (edit?: () => Promise<void>) => {
    await whileReadPending(
      page,
      suggest,
      edit,
      {
        sampled: true,
        truncated: false,
        eventNames: ['parts'],
        fields: [{ field: { kind: 'data', path: ['score'] }, types: ['number', 'null'] }],
      },
      url,
    );
    await expect(suggest).toBeEnabled();
  };
  const from = page.getByLabel('From (local time)', { exact: true });
  await discover(() => from.fill('2000-01-01T00:00'));
  await expect(field).toHaveCount(0);
  await discover();
  await expect(source.getByRole('listitem').filter({ hasText: 'score' })).toContainText('number');
  await discover(() => source.getByRole('button', { name: 'Remove score', exact: true }).click());
  await expect(field).toHaveCount(0);

  const choices = source.locator('datalist option');
  await expect(choices).toHaveText(['workflow_step']);
  await page.route(url, (route) => route.fulfill({ status: 403, json: { error: 'Access revoked' } }), { times: 1 });
  await suggest.click();
  await expect(page.getByRole('alert')).toContainText('Access revoked');
  await expect(choices).toHaveCount(0);
});

test('denied saved-query reads clear previous rows but keep typed filters', async ({ page }) => {
  await setup(page);
  const gate = Promise.withResolvers<void>();
  await page.route('**/api/app-settings/workflow-event-queries', async (route) => {
    await gate.promise;
    await route.fulfill({ status: 401, json: { error: 'Saved query access denied' } });
  });
  const cell = page.getByRole('cell', { name: 'workflow_step', exact: true });
  try {
    await open(page);
    await expect(cell).toBeVisible();
    await page.getByRole('button', { name: '+ Rule', exact: true }).click();
    await chooseEventOption(page, 'Field', 'Data: user_id');
    await page.getByTitle('Value', { exact: true }).fill('17');
  } finally {
    gate.resolve();
  }
  await expect(page.getByRole('alert')).toContainText('Saved query access denied');
  await expect(cell).toHaveCount(0);
  await expect(page.locator('datalist option[value="workflow_step"]')).toHaveCount(0);
  expect((await submitQuery(page)).filter).toMatchObject({ rules: [{ field: { path: ['user_id'] }, value: 17 }] });
  await expect(cell).toBeVisible();
});

test('denied saves cancel a pending export and keep the unsaved query name', async ({ page }) => {
  await setup(page);
  let downloads = 0;
  page.on('download', () => downloads++);
  await open(page);
  const cell = page.getByRole('cell', { name: 'workflow_step', exact: true });
  await expect(cell).toBeVisible();
  const name = page.getByLabel('Query name', { exact: true });
  await name.fill('keep this draft');
  await page.route('**/api/app-settings/workflow-event-queries', (route) =>
    route.fulfill({ status: 403, json: { error: 'Save denied' } }),
  );
  const button = page.getByTestId('workflow-events-export');
  await expectCancelledRead(page, button, async () => {
    await page.getByRole('button', { name: 'Save query', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('Save denied');
    await expect(button).toHaveAttribute('aria-busy', 'false');
  });
  await expect(cell).toHaveCount(0);
  await expect(name).toHaveValue('keep this draft');
  expect(downloads).toBe(0);
});

test('Combine source and result conditions only offer operators supported by the field type', async ({ page }) => {
  await setup(page, { combine: true });
  await open(page);
  await page.getByRole('button', { name: 'Combine events', exact: true }).click();
  // Headings travel with reports, while result conditions below compare raw UTC timestamps.
  await chooseEventOption(page, 'Field for column 1', 'Source 2 · Time');
  await expect(page.getByLabel('Column heading', { exact: true }).first()).toHaveValue('Source 2 · Time');
  const source = page.getByRole('region', { name: 'Source 1', exact: true });
  const resultConditions = page.getByRole('region', { name: 'Result conditions', exact: true });
  await source.getByLabel('Data path', { exact: true }).fill('projectId');
  await chooseEventOption(page, 'Data type for Source 1', 'boolean');
  await source.getByRole('button', { name: 'Add field', exact: true }).click();
  for (const block of [source, resultConditions])
    await block.getByRole('button', { name: '+ Rule', exact: true }).click();
  const common = ['equals', 'does not equal', 'is one of', 'is not one of'];
  const presence = ['is missing', 'exists', 'is null', 'is not null'];
  const numeric = ['greater than', 'at least', 'less than', 'at most'];
  const text = ['contains', 'starts with', 'ends with'];
  for (const [block, field, extra] of [
    [source, 'Data: projectId', []],
    [source, 'projectId', text],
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

for (const view of ['Combine events', 'Entity analytics'])
  test(`a saved-query denial after switching to ${view} clears suggestions and results`, async ({ page }) => {
    if (view === 'Combine events') await setup(page, { combine: true });
    else await setupAnalytics(page);
    await open(page);
    await expect(page.getByRole('cell', { name: 'workflow_step', exact: true })).toBeVisible();
    const suggestions =
      view === 'Combine events'
        ? page.getByRole('region', { name: 'Source 1', exact: true }).locator('datalist option')
        : page.locator('datalist option[value="workflow_step"]');
    const results = page.locator('.workflow-events-results');
    await denySaveAfter(page, 'queries', async () => {
      if (view === 'Combine events') {
        // Only Combine queries would clear the selection owned by the pending save.
        await expect(page.getByRole('button', { name: 'Combine queries', exact: true })).toBeDisabled();
        await startCombine(page);
        await page.route('**/api/workflow-events/query', (route) => route.fulfill({ json: combined('Fresh') }));
        await submitQuery(page);
      } else {
        await openAnalytics(page);
        await chooseEventOption(page, 'One contribution per', 'Event');
        await submitReport(page);
      }
      await expect(results).toBeVisible();
      await expect(suggestions).toHaveCount(1);
    });
    await expect(suggestions).toHaveCount(0);
    await expect(results).toHaveCount(0);
  });

for (const reopen of [false, true])
  test(`a late save denial ${reopen ? 'preserves fresh rows after reopening' : 'clears rows after a tab round trip'}`, async ({
    page,
  }) => {
    await setupAnalytics(page);
    await open(page);
    const names = page.locator('#workflow-event-names option');
    const cell = page.getByRole('cell', { name: 'workflow_step', exact: true });
    await expect(names).toHaveCount(1);
    await denySaveAfter(page, 'queries', async () => {
      if (reopen) {
        await page.getByRole('button', { name: 'Close workflow events' }).click();
        await reopenEventsAndWaitForQuery(page);
      } else {
        await openAnalytics(page);
        await page.getByRole('button', { name: 'Events mode' }).click();
      }
      await expect(page.getByRole('button', { name: 'Run query', exact: true })).toBeEnabled();
      await expect(cell).toBeVisible();
    });
    await expect(page.getByRole('alert')).toContainText('Access revoked');
    await expect(names).toHaveCount(reopen ? 1 : 0);
    await expect(cell).toHaveCount(reopen ? 1 : 0);
  });
