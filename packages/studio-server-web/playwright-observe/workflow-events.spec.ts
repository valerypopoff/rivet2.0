import { test, expect, type Page, type Download, type Locator } from '@playwright/test';
import { parse as parseCsv } from 'csv-parse/browser/esm/sync';
import type { CombineQuery } from '../../studio-server-shared/workflow-events-combine';
import type {
  SavedWorkflowEventQueries,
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
  const stream = await download.createReadStream();
  if (!stream) throw Error('CSV download has no stream');
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  return parseCsv(Buffer.concat(chunks).toString('utf8'), { bom: true });
}

async function setup(page: Page, { combine = false, rows = [row], analytics = false } = {}) {
  await mockDashboardShell(page);
  const queries: WorkflowEventQuery[] = [];
  await page.route('**/api/workflow-events/query', (route) => {
    queries.push(route.request().postDataJSON());
    return route.fulfill({ json: result(rows) });
  });
  await page.route('**/api/workflow-events/capabilities', (route) =>
    route.fulfill({
      json: {
        protocol: 1,
        canBrowse: true,
        canRecord: false,
        canCombine: combine,
        canAnalyze: analytics,
        retentionDays: 30,
      },
    }),
  );
  if (combine)
    await page.route('**/api/app-settings/workflow-event-combinations', (route) =>
      route.fulfill({ headers: { etag: '"empty"' }, json: { queries: [] } }),
    );
  let saved: SavedWorkflowEventQueries = { queries: [] };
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

async function open(page: Page) {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await authenticateIfNeeded(page);
  await waitForDashboardReady(page);
  await page.getByRole('button', { name: 'Workflow events', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Workflow events', exact: true })).toBeVisible();
}

async function submitQuery(page: Page) {
  const request = page.waitForRequest('**/api/workflow-events/query');
  await page.getByRole('button', { name: 'Run query', exact: true }).click();
  return (await request).postDataJSON() as WorkflowEventQuery | CombineQuery;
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

test('denied event access removes unrelated analytics suggestions and keeps the edited measurement', async ({
  page,
}) => {
  await setup(page, { analytics: true });
  await page.route('**/api/app-settings/workflow-event-analytics', (route) =>
    route.fulfill({ headers: { etag: '"one"' }, json: { entities: [], reports: [] } }),
  );
  await open(page);
  await expect(page.locator('datalist option[value="workflow_step"]')).toHaveCount(1);
  const analytics = page.getByRole('button', { name: 'Entity analytics', exact: true });
  await analytics.click();
  await chooseEventOption(page, 'What to measure', 'Data: user_id');
  await page.route('**/api/workflow-events/query', (route) =>
    route.fulfill({ status: 403, json: { error: 'Access revoked' } }),
  );
  await page.getByRole('button', { name: 'Events mode' }).click();
  await expect(page.getByRole('alert')).toContainText('Access revoked');
  await analytics.click();
  await expect(page.locator('#analytics-names option')).toHaveCount(0);
  await expect(eventSelectControl(page, 'What to measure')).toContainText('Data: user_id');
  await expect(eventSelectControl(page, 'Across events, show')).toContainText('Average');
  await eventSelectControl(page, 'What to measure').click();
  const menu = page.locator('.workflow-event-select__menu');
  await expect(menu).toBeVisible();
  await expect(menu.getByText('Data: text')).toHaveCount(0);
});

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
  const analytics = page.getByRole('button', { name: 'Entity analytics', exact: true });
  await analytics.click();
  await chooseEventOption(page, 'Saved reports', 'Turns');
  const eventName = page.getByLabel('Event name', { exact: true });
  await eventName.fill('local');
  await page.getByRole('button', { name: 'Events mode' }).click();
  version++;
  await analytics.click();
  const update = page.getByRole('button', { name: 'Update report' });
  const remove = page.getByRole('button', { name: 'Delete saved report' });
  await expect(page.getByLabel('Report name', { exact: true })).toBeEnabled();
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

test('report controls read from grouping to summary and follow the selected contributor', async ({ page }) => {
  await setup(page, { analytics: true });
  await page.route('**/api/app-settings/workflow-event-analytics', (route) =>
    route.fulfill({
      json: {
        entities: [
          { name: 'User', field: { kind: 'data', path: ['thread', 'userId'] } },
          { name: 'Thread', field: { kind: 'data', path: ['thread', 'id'] } },
          { name: 'Story', field: { kind: 'data', path: ['story', 'title'] } },
        ],
        reports: [],
      },
    }),
  );
  await page.route('**/api/workflow-events/fields', (route) =>
    route.fulfill({
      json: {
        sampled: true,
        truncated: false,
        eventNames: ['turn'],
        fields: [{ field: { kind: 'data', path: ['thread', 'currentScene'] }, types: ['number'] }],
      },
    }),
  );
  await open(page);
  await expect(page.locator('datalist option[value="turn"]')).toHaveCount(1);
  await page.getByRole('button', { name: 'Entity analytics', exact: true }).click();
  const panel = page.locator('.entity-analytics');
  await expect(panel.locator(':scope > section:first-child')).toContainText('Entities');
  await expect(
    panel.locator(':scope > section:first-child + hr + div').getByRole('combobox', { name: 'Saved reports' }),
  ).toBeVisible();
  const description = page.locator('.analytics-description');
  await expect(description).toHaveText('Count matching events.');
  await expect(page.getByLabel('Report name', { exact: true })).toBeEnabled();
  await chooseEventOption(page, 'Group results by', 'Story');
  await chooseEventOption(page, 'One contribution per', 'User');
  await chooseEventOption(page, 'What to measure', 'Data: thread › currentScene');
  await chooseEventOption(page, 'For each user, take', 'Highest value');
  const controls = page.locator('.analytics-measures').getByRole('combobox');
  expect(await controls.evaluateAll((inputs) => inputs.map((el) => el.getAttribute('aria-label')))).toEqual([
    'Group results by',
    'One contribution per',
    'What to measure',
    'For each user, take',
    'Across users, show',
  ]);
  await expect(description).toHaveText(
    'For each Story, find the highest value of thread › currentScene for each user, then calculate the average across users.',
  );
  await description.scrollIntoViewIfNeeded();
  await expect(description).toBeInViewport();
  await chooseEventOption(page, 'One contribution per', 'Thread');
  await chooseEventOption(page, 'Across threads, show', 'Distribution');
  await expect(description).toContainText('for each thread, then show how many threads contributed each value.');
  await chooseEventOption(page, 'What to measure', 'Time between events · Average');
  await chooseEventOption(page, 'Across threads, show', 'Average');
  await expect(description).toContainText(
    'average time between consecutive matching events for each thread, then calculate the average across threads.',
  );
  await chooseEventOption(page, 'One contribution per', 'Interval');
  await expect(eventSelectControl(page, 'Across intervals, show')).toContainText('Average');
  await expect(description).toContainText(
    'For each Story, measure the elapsed time between consecutive matching events within each thread, then calculate the average across intervals.',
  );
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
  const analytics = page.getByRole('button', { name: 'Entity analytics', exact: true });
  await analytics.click();
  const entities = page.getByRole('region', { name: 'Entities' });
  const remove = entities.getByRole('button', { name: 'Remove entity' });
  await chooseEventOption(page, 'Group results by', 'Story');
  await chooseEventOption(page, 'One contribution per', 'Thread');
  await chooseEventOption(page, 'What to measure', 'Data: score');
  await chooseEventOption(page, 'For each thread, take', 'Highest value');
  await page.getByRole('button', { name: 'Events mode' }).click();
  library.entities = library.entities.filter((e) => e.name !== 'Score');
  await analytics.click();
  await expect(page.locator('.analytics-description')).toContainText('highest value of score for each thread');
  await entities.getByRole('button', { name: /^Story/ }).click();
  await remove.click();
  await expect(entities.getByRole('button', { name: /^Story/ })).toHaveCount(0);
  await expect(page.getByText('Saved', { exact: true })).toHaveCount(0);
  await expect(eventSelectControl(page, 'Group results by')).toContainText('Data: story');
  await entities.getByRole('button', { name: /^Thread/ }).click();
  await remove.click();
  await expect(entities.getByRole('button', { name: /^Thread/ })).toHaveCount(0);
  await expect(page.locator('.analytics-description')).toContainText('Choose an entity');
  await chooseEventOption(page, 'One contribution per', 'Player');
  await expect(eventSelectControl(page, 'For each player, take')).toContainText('Highest value');
  await entities.getByRole('button', { name: /^Player/ }).click();
  await expect(remove).toBeDisabled();
  await expect(entities).toContainText('Turns');
  await expect(entities).toContainText('Delays');
  await entities.getByLabel('Entity name', { exact: true }).fill('Event');
  await entities.getByRole('button', { name: 'Update entity' }).click();
  await expect(eventSelectControl(page, 'One contribution per')).toContainText('Event (entity)');
  await expect(eventSelectControl(page, 'For each Event ID, take')).toContainText('Highest value');
  await expect(page.locator('.analytics-description')).toContainText('average across Event IDs');
  expect(library.reports).toEqual(reports);
  await chooseEventOption(page, 'Saved reports', 'Delays');
  await expect(eventSelectControl(page, 'Within each')).toContainText('Event');
  await expect(eventSelectControl(page, 'Group results by')).toContainText('Data: story');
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
  const queries = await setup(page, { analytics: true });
  await page.route('**/api/app-settings/workflow-event-analytics', (route) =>
    route.fulfill({
      headers: { etag: '"one"' },
      json: {
        entities: [{ name: 'Player', field: { kind: 'data', path: ['user_id'] } }],
        reports: [],
      },
    }),
  );
  const gate = Promise.withResolvers<void>();
  await page.route('**/api/workflow-events/query', async (route) => {
    if (route.request().postDataJSON().mode !== 'analytics') return route.fallback();
    await gate.promise;
    return route.fulfill({
      json: {
        mode: 'analytics',
        matched: '2',
        excluded: '0',
        invalidKeys: '0',
        queriedAt: result().queriedAt,
        rows: [{ group: null, value: 888, count: '1' }],
      },
    });
  });
  await open(page);
  await page.getByLabel('Event name', { exact: true }).fill('original');
  const analytics = page.getByRole('button', { name: 'Entity analytics', exact: true });
  await analytics.click();
  await expect(page.getByLabel('Event name', { exact: true })).toHaveValue('original');
  await page.getByLabel('Event name', { exact: true }).fill('turn');
  await chooseEventOption(page, 'One contribution per', 'Interval');
  await expect(eventSelectControl(page, 'Within each')).toContainText('Player');
  await page.getByLabel(/Ignore pauses/).fill('30');
  await expect(page.locator('.analytics-description')).toContainText(
    'Measure the elapsed time between consecutive matching events within each player, then calculate the average across intervals. Ignore gaps of 30 minutes or longer.',
  );
  const pending = page.waitForRequest('**/api/workflow-events/query');
  await page.getByRole('button', { name: 'Run report' }).click();
  expect((await pending).postDataJSON()).toMatchObject({
    mode: 'analytics',
    source: { eventName: 'turn' },
    entity: { path: ['user_id'] },
    property: 'elapsed',
    gapLimitSeconds: 1800,
    statistic: 'average',
  });
  await page.getByRole('button', { name: 'Events mode' }).click();
  gate.resolve();
  await expect(page.getByLabel('Event name', { exact: true })).toHaveValue('original');
  await expect.poll(() => queries.length).toBe(2);
  await page.setViewportSize({ width: 540, height: 760 });
  await analytics.click();
  await expect(page.getByLabel(/Ignore pauses/)).toHaveValue('30');
  await expect(page.getByRole('table', { name: 'Analytics results' })).toHaveCount(0);
  const content = page.locator('.workflow-events-content');
  await expect.poll(() => content.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  const run = page.getByRole('button', { name: 'Run report' });
  await run.click();
  await expect(page.getByRole('cell', { name: '888' })).toBeVisible();
  await page.route('**/api/workflow-events/query', (route) =>
    route.fulfill({
      json: {
        mode: 'analytics',
        matched: '2',
        invalidKeys: '0',
        excluded: '0',
        queriedAt: result().queriedAt,
        rows: [{ group: null, value: 15, count: '3' }],
      },
    }),
  );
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
    const enter = async () => {
      await open(page);
      await page.getByRole('button', { name: 'Entity analytics', exact: true }).click();
    };
    await enter();
    await page.getByLabel('Event name', { exact: true }).fill('continuation');
    await page.getByRole('button', { name: 'Find fields' }).click();
    await page.getByLabel('Entity name', { exact: true }).fill('Playthrough');
    await chooseEventOption(page, 'Identified by', 'Data: thread › id');
    await page.getByRole('button', { name: 'Add entity' }).click();
    await expect(eventSelectControl(page, 'One contribution per')).toContainText('Playthrough');
    await chooseEventOption(page, 'What to measure', 'Data: thread › currentScene');
    await chooseEventOption(page, 'For each playthrough, take', 'Highest value');
    await chooseEventOption(page, 'Group results by', 'Data: story › id');
    await page.getByLabel('Report name', { exact: true }).fill('Depth');
    await page.getByRole('button', { name: 'Save report' }).click();
    await expect(page.getByRole('button', { name: 'Update report' })).toBeEnabled();
    await page.reload();
    await enter();
    await chooseEventOption(page, 'What to measure', 'Data: thread › id');
    await expect(eventSelectControl(page, 'Across events, show')).toContainText('Average');
    await chooseEventOption(page, 'Saved reports', 'Depth');
    await expect(eventSelectControl(page, 'For each playthrough, take')).toContainText('Highest value');
    await expect(page.locator('.analytics-description')).toContainText(
      'highest value of thread › currentScene for each playthrough, then calculate the average across playthroughs.',
    );
    await page.getByRole('button', { name: 'Run report' }).click();
    const table = page.getByRole('table', { name: 'Analytics results' });
    await expect(table.getByRole('cell')).toHaveText(['"A"', '4', '2']);
    await chooseEventOption(page, 'One contribution per', 'Event');
    await page.getByRole('button', { name: /^Playthrough/ }).click();
    await page.getByLabel('Entity name', { exact: true }).fill('Attempt');
    await page.getByRole('button', { name: 'Update entity' }).click();
    await expect(page.getByRole('button', { name: /^Attempt/ })).toBeVisible();
    await expect(eventSelectControl(page, 'One contribution per')).toContainText('Event');
    await chooseEventOption(page, 'One contribution per', 'Interval');
    await expect(page.locator('.analytics-description')).toContainText('within each attempt');
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export CSV' }).click();
    const rows = await csvRows(await download);
    expect(rows[1]).toEqual(['"A"', '30', '3']);
  },
);

test('run outcomes arrive later, support typed filters, and export numeric durations', async ({ page }) => {
  await setup(page);
  let finalResult: string | null = null;
  const projections: (boolean | undefined)[] = [];
  const metadata = Promise.withResolvers<void>();
  await page.route('**/api/workflow-events/query', async (route) => {
    const query: WorkflowEventQuery = route.request().postDataJSON();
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
  // Both columns must share the first read, even while it is in flight.
  await toggleColumns(page, ['Run result', 'Run time']);
  metadata.resolve();
  await expect(page.getByRole('button', { name: 'Run query', exact: true })).toBeEnabled();
  await expect(page.getByRole('cell', { name: 'Not available yet', exact: true })).toHaveCount(2);
  expect(projections).toEqual([undefined, true]);
  finalResult = 'successful';
  await page.getByRole('button', { name: 'Run query', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'Successful', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: '1.25s', exact: true })).toBeVisible();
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

test('event columns extend outside the modal and its shared header stays fixed while scrolling', async ({ page }) => {
  await setup(page);
  await page.setViewportSize({ width: 1440, height: 1400 });
  await open(page);
  const modal = page.getByTestId('workflow-events-modal');
  const headingButton = modal.getByRole('heading', { name: 'Filters', exact: true });
  await expect(headingButton).toHaveCSS('border-top-width', '1px');
  await expect(headingButton.locator('.indicator svg')).toBeVisible();
  await expect(modal.getByRole('region', { name: 'Conditions', exact: true }).locator('.ruleGroup').first()).toHaveCSS(
    'border-top-width',
    '0px',
  );
  const controlHeights = await modal
    .locator(
      '.workflow-events-controls > input, .workflow-events-controls label > input, .workflow-events-controls > button, .workflow-event-select__control, .workflow-events-controls > .segmented-control, .queryBuilder button',
    )
    .evaluateAll((controls) => controls.map((control) => control.getBoundingClientRect().height));
  expect([...new Set(controlHeights.map(Math.round))]).toEqual([42]);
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
  const expectDateRow = async () => {
    const [from, to] = await modal
      .locator('.workflow-events-date-range input')
      .evaluateAll((inputs) => inputs.map((input) => input.getBoundingClientRect().toJSON()));
    expect(from.top).toBeCloseTo(to.top, 0);
    expect(from.right).toBeLessThan(to.left);
  };
  await expectDateRow();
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

  await eventSelectControl(page, 'Source').click();
  const menu = page.locator('.workflow-event-select__menu');
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();

  const select = page.getByRole('combobox', { name: 'Columns', exact: true });
  await select.click();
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
  await menu.getByText('Data: text', { exact: true }).click();
  await select.press('Escape');
  await expect(heading).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'Data: text', exact: true })).toBeVisible();

  await page.setViewportSize({ width: 700, height: 650 });
  await expectDateRow();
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
  const picker = modal.locator('.workflow-events-columns');
  const time = picker.getByRole('button', { name: 'Reorder Time (UTC)' });
  const text = picker.getByRole('button', { name: 'Reorder Data: text' });
  const control = (await picker.locator('.workflow-event-select__control').boundingBox())!;
  const last = (await text.boundingBox())!;
  expect(last.y).toBeGreaterThan((await time.boundingBox())!.y);
  expect(last.y + last.height).toBeLessThanOrEqual(control.y + control.height);
  expect((await modal.boundingBox())!.width).toBeGreaterThan(initialWidth);
  const scrollsHorizontally = (element: Element) => element.scrollWidth > element.clientWidth;
  expect(await results.evaluate(scrollsHorizontally)).toBe(false);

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
  await page.setViewportSize({ width: 1100, height: 800 });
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
  await expect(page.getByRole('cell', { name: '123', exact: true })).toBeVisible();
  const expand = page.getByRole('button', { name: `Event details ${row.eventId}` });
  await expect(expand).toHaveCSS('width', '32px');
  await expect(expand).toHaveCSS('height', '32px');
  await expect(expand.locator('svg')).toBeVisible();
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
});

test('CSV downloads all matching pages and chosen columns with a loading button and no additional modal', async ({
  page,
}) => {
  await setup(page);
  const exports: Record<string, unknown>[] = [];
  const secondPage = Promise.withResolvers<void>();
  await page.route('**/api/workflow-events/query', async (route) => {
    const query = route.request().postDataJSON();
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
  await expect(page.getByRole('cell', { name: 'workflow_step', exact: true })).toBeVisible();
});

test('closing cancels CSV, temporary errors preserve rows and revoked access clears them', async ({ page }) => {
  await setup(page);
  const firstExport = Promise.withResolvers<void>();
  let exports = 0;
  let downloads = 0;
  page.on('download', () => downloads++);
  await page.route('**/api/workflow-events/query', async (route) => {
    const query = route.request().postDataJSON();
    if (query.limit !== 100) return route.fallback();
    if (++exports === 1) {
      await firstExport.promise;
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
  firstExport.resolve();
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
      await expect(results).toContainText(`Range: ${start} to ${end}`);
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
      expect(await submitQuery(page)).toMatchObject({ mode, ...expected });
      await expect(page.getByRole('button', { name: 'Run query', exact: true })).toBeEnabled();
      expect(queries).toHaveLength(before + 1);
    }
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
  await modal.getByLabel('Query name', { exact: true }).fill('Excluded text');
  await modal.getByRole('button', { name: 'Save query', exact: true }).click();
  await expect(modal.getByText('Saved queries updated.', { exact: true })).toBeVisible();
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

test('workflow event pagination, summaries and edited conditions survive view changes', async ({ page }) => {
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
  await expect(page.locator('.workflow-events').getByRole('status').filter({ hasText: 'out of date' })).toBeVisible();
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
});

test('workflow events rejects late reads after replacement and reports errors without false empty results', async ({
  page,
}) => {
  await setup(page);
  const late = Promise.withResolvers<void>();
  let calls = 0;
  await page.route('**/api/workflow-events/query', async (route) => {
    const n = ++calls;
    if (n === 2) await late.promise;
    if (n === 4) return route.fulfill({ status: 429, json: { error: 'Workflow events are busy. Try again.' } });
    if (n === 5) return route.fulfill({ json: { rows: null } });
    try {
      await route.fulfill({ json: result([{ ...row, eventName: n === 2 ? 'late-result' : 'current-result' }]) });
    } catch (error) {
      if (n !== 2) throw error; // Only the replaced request may have been cancelled.
    }
  });
  await open(page);
  await expect(page.getByText('current-result', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Run query', exact: true }).click();
  await expect.poll(() => calls).toBe(2);
  await expect(page.getByRole('button', { name: 'Run query', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Close workflow events' }).click();
  late.resolve();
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
      const refresh = page.waitForResponse('**/api/workflow-events/query');
      await page.getByRole('button', { name: 'Workflow events', exact: true }).click();
      expect((await refresh).ok()).toBe(true);
      await expect(page.getByRole('button', { name: 'Run query', exact: true })).toBeEnabled();
      await expect(page.getByRole('cell', { name: 'workflow_event', exact: true })).toHaveCount(3);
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
  const saved = page.getByText('Saved queries updated.', { exact: true });
  const headers = page.locator('th[scope="col"]');
  const order = ['Event', 'Project', 'Time (UTC)'];
  await page.getByLabel('Query name', { exact: true }).fill('Planned fields');
  // Re-add Time at the end. A pointer drop suppresses the immediately following Save click.
  await toggleColumns(page, ['Time (UTC)', 'Time (UTC)']);
  await expect(headers).toHaveText(order);
  await page.getByRole('button', { name: 'Save query', exact: true }).click();
  await expect(saved).toBeVisible();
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
  await expect(page.getByRole('button', { name: 'Run query', exact: true })).toBeEnabled();
  await chooseEventOption(page, 'Saved queries', 'Planned fields');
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

test('custom-field limits preserve existing fields and allow replacement and explicit removal', async ({ page }) => {
  const queries = await setup(page);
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
  await open(page);
  await expect(page.getByRole('cell', { name: 'workflow_step', exact: true })).toBeVisible();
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
  expect(queries).toHaveLength(1);
});

test(
  'named event queries persist across reload, restore without running, update and delete',
  { tag: '@managed-workflow-events' },
  async ({ page }) => {
    const queries = await setupManaged(page, 'app-settings/workflow-event-queries');
    await open(page);
    await toggleColumns(page, ['Time (UTC)', 'Data: user_id', 'Data: text']);
    await page.getByLabel('Event name', { exact: true }).fill('workflow_step');
    await page.getByRole('button', { name: 'Summary', exact: true }).click();
    await chooseEventOption(page, 'Metric', 'Count distinct values');
    await chooseEventOption(page, 'Distinct field', 'Data: user_id');
    await page.getByLabel('Query name', { exact: true }).fill('Users by workflow');
    await page.getByRole('button', { name: 'Save query', exact: true }).click();
    await expect(page.getByText('Saved queries updated.', { exact: true })).toBeVisible();
    await open(page);
    await expect(page.getByRole('cell', { name: 'workflow_step', exact: true })).toBeVisible();
    const before = queries.length;
    await chooseEventOption(page, 'Saved queries', 'Users by workflow');
    await expect(page.getByLabel('Event name', { exact: true })).toHaveValue('workflow_step');
    await expect(eventSelectControl(page, 'Metric')).toContainText('Count distinct values');
    await expect(eventSelectControl(page, 'Distinct field')).toContainText('Data: user_id');
    expect(queries).toHaveLength(before);
    await page.getByRole('button', { name: 'Events', exact: true }).click();
    await expect(page.locator('th[scope="col"]')).toHaveText(['Event', 'Project', 'Data: user_id', 'Data: text']);
    await page.getByLabel('Query name', { exact: true }).fill('Updated query');
    await page.getByRole('button', { name: 'Update query', exact: true }).click();
    await expect(eventSelectControl(page, 'Saved queries')).toContainText('Updated query');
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
  const addRule = panel('Conditions').getByRole('button', { name: '+ Rule', exact: true });
  await eventName.fill('retained_event');
  await customPath.fill('customer.id');
  await addRule.click();
  await fold('Filters', eventName);
  await fold('Custom fields', customPath);
  await fold('Conditions', addRule);
  await toggle('Filters').press('Tab');
  await expect(toggle('Custom fields')).toBeFocused();
  await toggle('Filters').press('Enter');
  await expect(toggle('Filters')).toBeFocused();
  await expect(eventName).toHaveValue('retained_event');
  await toggle('Custom fields').press('Space');
  await expect(customPath).toHaveValue('customer.id');
  await toggle('Conditions').click();
  await expect(panel('Conditions').getByRole('combobox', { name: 'Field', exact: true })).toBeVisible();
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
  await open(page);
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
  await chooseEventOption(page, 'Operator', 'is one of');
  await conditions.getByRole('textbox', { name: 'Value', exact: true }).fill('100,200\n300');
  const run = modal.getByRole('button', { name: 'Run query', exact: true });
  await run.click();
  await expect.poll(() => queries.length).toBe(1);
  expect(queries[0]!.filter).toMatchObject({ rules: [{ operator: 'in', value: [100, 200, 300] }] });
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
  await setup(page, { combine: true });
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
  const chip = modal.getByRole('button', { name: 'Reorder Event', exact: true });
  await chip.press('Space');
  await expect(chip).toHaveAttribute('aria-pressed', 'true');
  await modal.getByRole('button', { name: 'Summary', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(modal).toBeHidden();
});

test('a closed Combine export cannot download or repopulate rows after reopening', async ({ page }) => {
  await setup(page, { combine: true });
  let started = 0,
    downloads = 0;
  const held = Promise.withResolvers<void>();
  page.on('download', () => downloads++);
  await page.route('**/api/workflow-events/query', async (route) => {
    if (route.request().postDataJSON().mode !== 'combine') return route.fulfill({ json: result() });
    const n = ++started;
    if (n === 1) await held.promise;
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
  held.resolve();
  await modal.getByRole('button', { name: 'Run query', exact: true }).click();
  await expect(modal.getByRole('cell', { name: '2', exact: true })).toBeVisible();
  expect(started).toBe(2);
  expect(downloads).toBe(0);
});

test('Combine ignores field suggestions overtaken by date or custom-field edits', async ({ page }) => {
  await setup(page, { combine: true });
  const first = Promise.withResolvers<void>();
  const third = Promise.withResolvers<void>();
  let queries = 0;
  await page.route('**/api/workflow-events/fields', async (route) => {
    if (route.request().postDataJSON().mode !== 'combine') return route.fallback();
    const i = ++queries;
    if (i === 1) await first.promise;
    if (i === 3) await third.promise;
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
  first.resolve();
  await expect(suggest).toBeEnabled();
  await expect(source.getByText('oldRange', { exact: true })).toHaveCount(0);
  await suggest.click();
  await expect(source.getByText('newRange', { exact: true })).toBeVisible();
  await suggest.click();
  await expect.poll(() => queries).toBe(3);
  await source.getByRole('button', { name: 'Remove newRange', exact: true }).click();
  third.resolve();
  await expect(suggest).toBeEnabled();
  await expect(source.getByText('newRange', { exact: true })).toHaveCount(0);
});

for (const operation of ['read', 'write'] as const) {
  test(`a denied ordinary saved-query ${operation} clears rows and preserves the edited query`, async ({ page }) => {
    await setup(page);
    const gate = Promise.withResolvers<void>();
    const csvGate = Promise.withResolvers<void>();
    const submitted: Record<string, unknown>[] = [];
    let downloads = 0;
    page.on('download', () => downloads++);
    await page.route('**/api/app-settings/workflow-event-queries', async (route) => {
      if (operation === 'write' && route.request().method() === 'GET') return route.fallback();
      await gate.promise;
      await route.fulfill({ status: operation === 'read' ? 401 : 403, json: { error: 'Saved query access denied' } });
    });
    await page.route('**/api/workflow-events/query', async (route) => {
      const query = route.request().postDataJSON();
      if (query.limit === 100) {
        await csvGate.promise;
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
    gate.resolve();
    try {
      await expect(page.getByRole('alert')).toContainText('Saved query access denied');
      await expect(exportButton).toHaveAttribute('aria-busy', 'false');
    } finally {
      csvGate.resolve();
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
  await setup(page, { combine: true });
  await open(page);
  await page.getByRole('button', { name: 'Combine events', exact: true }).click();
  const source = page.getByRole('region', { name: 'Source 1', exact: true });
  const resultConditions = page.getByRole('region', { name: 'Result conditions', exact: true });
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
  await setup(page, { combine: true });
  const pending = Promise.withResolvers<void>();
  await page.route('**/api/app-settings/workflow-event-queries', async (r) => {
    if (r.request().method() === 'GET') return r.fallback();
    await pending.promise;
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
    pending.resolve();
  }
  await expect(suggestions).toHaveCount(0);
});
