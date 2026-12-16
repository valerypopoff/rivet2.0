import { createHash } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { startAsyncWorkflowProcess } from '../../studio-server-api/src/tests/helpers/workflow-async-process';
import { authenticateIfNeeded, waitForDashboardReady } from './helpers/hostedEditorObserve';

test('PostgreSQL tree and large recording history render without replay artifacts', async ({ page }) => {
  const projectName = 'Indexed project';
  const api = await startAsyncWorkflowProcess({ projectName, apiProfile: 'control' });
  try {
    await api.seedRecordingHistory();
    const token = createHash('sha256').update('async-fixture-key:proxy-auth').digest('hex');
    await page.route(
      (url) => url.pathname.startsWith('/api/'),
      async (route) => {
        const url = new URL(route.request().url());
        const options = {
          url: `${api.baseUrl}${url.pathname}${url.search}`,
          headers: { ...route.request().headers(), 'x-rivet-proxy-auth': token },
        };
        if (route.request().headers().accept === 'text/event-stream') return route.continue(options);
        await route.fulfill({ response: await route.fetch(options) });
      },
    );
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await authenticateIfNeeded(page);
    await waitForDashboardReady(page);
    const project = page.locator('.project-row', { hasText: projectName });
    await expect(project).toBeVisible();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(project).toBeVisible();

    await page.getByRole('button', { name: 'Run recordings', exact: true }).click();
    const modal = page.getByTestId('run-recordings-modal');
    await modal.locator('.run-recordings-project-select .run-recordings-select__control').click();
    const option = page.locator('.run-recordings-select__option', { hasText: projectName });
    await expect(option.locator('.run-recordings-select-option-count')).toHaveText(/10\D?000 runs in this project/);
    await option.click();
    const status = modal.locator('.run-recordings-page-status');
    await expect(status).toHaveText('Page 1 of 500');
    await modal.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(status).toHaveText('Page 2 of 500');
  } finally {
    await page.unrouteAll({ behavior: 'wait' });
    await api.close();
  }
});
