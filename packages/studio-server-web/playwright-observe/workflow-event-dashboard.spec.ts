import { expect, test } from '@playwright/test';
import { authenticateIfNeeded, mockHostedEditorBootstrap } from './helpers/hostedEditorObserve';
import { seedHostedEditorProject } from './helpers/hostedEditorStorage';

test('Workflow events offers independent graph and table components with live preview', async ({ page }) => {
  const timeZone = 'America/New_York';
  await page.addInitScript((zone) => localStorage.setItem('rivet.workflow-events.timeZone', zone), timeZone);
  await seedHostedEditorProject(page, {
    graphId: 'graph',
    projectId: 'dashboard',
    projectPath: '/dashboard.rivet-project',
    title: 'Dashboard',
    loaded: true,
    graph: { nodes: [] },
    uiGraphs: { app: { id: 'app', name: 'Dashboard', components: [] } },
  });
  await mockHostedEditorBootstrap(page, { workflowEvents: true });
  const query = { kind: 'query', id: '00000000-0000-4000-8000-000000000001' };
  const report = { kind: 'report', id: '00000000-0000-4000-8000-000000000002' };
  const otherReport = { kind: 'report', id: '00000000-0000-4000-8000-000000000003' };
  let catalogs = 0;
  const reads: unknown[] = [];
  await page.route('**/api/workflow-events/dashboard', (route) => {
    if (route.request().method() === 'GET') {
      catalogs++;
      return route.fulfill({
        json: [
          { ...query, name: 'Visits' },
          { ...report, name: 'Depth' },
          { ...otherReport, name: 'Reach' },
        ],
      });
    }
    const body = route.request().postDataJSON();
    reads.push(body);
    const dates = body.saved.id === otherReport.id;
    return route.fulfill({
      json: {
        range: { from: '2026-12-01T10:00:00Z', to: '2026-12-03T10:00:00Z' },
        ...(body.type === 'eventChart'
          ? {
              name: dates ? 'Reach' : 'Depth',
              description: dates ? '   ' : 'Scenes per user',
              chart: {
                metric: dates ? 'First visit' : 'Average',
                dates,
                dimension: 'Story',
                contributorLabel: 'Users',
                points: dates
                  ? [
                      { key: '0', label: 'Red', value: Date.parse('2026-12-02T01:30:00Z'), contributors: 4 },
                      { key: '1', label: 'Blue', value: Date.parse('2026-12-02T16:00:00Z'), contributors: 5 },
                    ]
                  : [
                      { key: '0', label: 'Red', value: 7.5, contributors: 4, detail: 'Users · 4' },
                      { key: '1', label: 'Yellow', value: 2, contributors: 7, detail: 'Users · 7' },
                      { key: '2', label: 'Blue', value: 1, contributors: 5, detail: 'Users · 5' },
                    ],
              },
            }
          : { name: 'Visits', table: { headers: ['Visitors'], cells: [['112']] } }),
      },
    });
  });
  await page.goto('/?editor', { waitUntil: 'domcontentloaded' });
  await authenticateIfNeeded(page);
  await page.locator('[data-uigraphid="app"]').click();
  const palette = page.locator('.ui-graph-builder-palette');
  const preview = page.locator('.ui-graph-builder-preview');
  const pickers = page.getByRole('combobox', { name: 'Saved query or report' });
  async function selectSource(index: number, source: string) {
    await pickers.nth(index).click();
    await page.getByText(source, { exact: true }).click();
  }
  await palette.getByRole('button', { name: 'Graph', exact: true }).click();
  await selectSource(0, 'Entity analytics · Depth');
  await palette.getByRole('button', { name: 'Table', exact: true }).click();
  await selectSource(1, 'Events · Visits');
  await expect(preview.getByRole('cell')).toHaveText('112');
  const chart = preview.getByRole('region', { name: 'Depth' });
  await expect(chart.getByText('Scenes per user', { exact: true })).toBeVisible();
  const first = chart.getByRole('listitem').first();
  await expect(first.locator('small')).toHaveText('Users · 4');
  await expect(chart.getByText(/Average|by Story/)).toHaveCount(0);
  await expect(chart.getByText(timeZone, { exact: true })).toBeVisible();
  await expect(chart.getByLabel(`From (${timeZone})`)).toHaveValue('2026-12-01T05:00');
  await first.click({ button: 'right' });
  const download = chart.getByRole('menuitem', { name: 'Download PNG' });
  await expect(download).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(download).toBeHidden();

  const centers = await chart
    .locator('form input[type=datetime-local], form button[type=submit]')
    .evaluateAll((controls) =>
      controls.map((control) => {
        const { y, height } = control.getBoundingClientRect();
        return y + height / 2;
      }),
    );
  expect(centers).toHaveLength(3);
  expect(Math.max(...centers) - Math.min(...centers)).toBeLessThanOrEqual(1);
  await expect(preview.getByRole('columnheader')).toHaveCSS('position', 'sticky');
  const labels = chart.getByRole('listitem').locator('span');
  await chart.getByRole('button', { name: 'Users', exact: true }).click();
  await expect(labels).toHaveText(['Yellow', 'Blue', 'Red']);
  await chart.getByRole('button', { name: 'Sort by label ascending' }).click();
  await expect(labels).toHaveText(['Blue', 'Red', 'Yellow']);
  await chart.getByRole('button', { name: 'Sort by label descending' }).press('Enter');
  await expect(labels).toHaveText(['Yellow', 'Red', 'Blue']);

  // Recreate the preview with a different source and return to the saved report.
  await selectSource(0, 'Entity analytics · Reach');
  const other = preview.getByRole('region', { name: 'Reach' });
  await expect(other.getByRole('listitem').locator('strong')).toHaveText([
    '2026-12-02 11:00 GMT-5',
    '2026-12-01 20:30 GMT-5',
  ]);
  await expect(other.locator('.workflow-event-dashboard-description')).toHaveCount(0);
  await expect(other.getByRole('button', { name: 'Result', pressed: true })).toBeVisible();
  await expect(other.getByRole('button', { name: 'Sort by value ascending', pressed: true })).toBeVisible();
  await selectSource(0, 'Entity analytics · Depth');
  await expect(chart.getByRole('button', { name: 'Users', pressed: true })).toBeVisible();
  await expect(chart.getByRole('button', { name: 'Sort by label ascending', pressed: true })).toBeVisible();
  await expect(labels).toHaveText(['Yellow', 'Red', 'Blue']);
  await expect(first.locator('strong')).toHaveText('7');
  await expect(first.locator('small')).toHaveCount(0);
  expect(reads).toEqual([
    { type: 'eventChart', saved: report, timeZone },
    { type: 'eventTable', saved: query, timeZone },
    { type: 'eventChart', saved: otherReport, timeZone },
    { type: 'eventChart', saved: report, timeZone },
  ]);
  expect(catalogs).toBe(1);
});
