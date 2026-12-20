import { expect, test } from '@playwright/test';
import { mockHostedEditorBootstrap } from './helpers/hostedEditorObserve';
import { seedHostedEditorProject } from './helpers/hostedEditorStorage';

test('Workflow events offers independent graph and table components with live preview', async ({ page }) => {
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
  let catalogs = 0;
  const reads: unknown[] = [];
  await page.route('**/api/workflow-events/dashboard', (route) => {
    if (route.request().method() === 'GET') {
      catalogs++;
      return route.fulfill({
        json: [
          { ...query, name: 'Visits' },
          { ...report, name: 'Depth' },
        ],
      });
    }
    const body = route.request().postDataJSON();
    reads.push(body);
    return route.fulfill({
      json: {
        range: { from: '2026-12-01T10:00:00Z', to: '2026-12-03T10:00:00Z' },
        ...(body.type === 'eventChart'
          ? {
              name: 'Depth',
              chart: {
                metric: 'Average',
                dimension: 'Story',
                contributorLabel: 'Users',
                points: [
                  { key: '0', label: 'Red', value: 7.5, contributors: 4, detail: 'Users · 4' },
                  { key: '1', label: 'Blue', value: 2, contributors: 7, detail: 'Users · 7' },
                ],
              },
            }
          : { name: 'Visits', table: { headers: ['Visitors'], cells: [['112']] } }),
      },
    });
  });
  await page.goto('/?editor', { waitUntil: 'domcontentloaded' });
  await page.locator('[data-uigraphid="app"]').click();
  const palette = page.locator('.ui-graph-builder-palette');
  const preview = page.locator('.ui-graph-builder-preview');
  for (const [type, source] of [
    ['Graph', 'Entity analytics · Depth'],
    ['Table', 'Events · Visits'],
  ] as const) {
    await palette.getByRole('button', { name: type, exact: true }).click();
    const picker = page.getByRole('combobox', { name: 'Saved query or report' }).last();
    await picker.click();
    await page.getByText(source, { exact: true }).last().click();
  }
  await expect(preview.getByRole('cell')).toHaveText('112');
  const chart = preview.getByRole('region', { name: 'Depth' });
  await expect(chart.locator('.event-chart-row').first()).toContainText('Users · 4');
  const refresh = chart.getByRole('button', { name: 'Refresh' });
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
  await expect(refresh).toHaveClass(/rivet-web-app-button/);
  const pair = chart.locator('.event-chart-reading').first();
  expect((await pair.boundingBox())!.height).toBeLessThan(38);
  await expect(chart.getByRole('group', { name: 'Sort chart' })).toBeVisible();
  await expect(preview.getByRole('columnheader')).toHaveCSS('position', 'sticky');
  await chart.getByRole('group', { name: 'Chart metric' }).getByRole('button', { name: 'Users' }).click();
  await expect(chart.locator('.event-chart-row').first()).toContainText('Blue');
  expect(reads).toEqual([
    { type: 'eventChart', saved: report },
    { type: 'eventTable', saved: query },
  ]);
  expect(catalogs).toBe(1);
});
