import { expect, test } from '@playwright/test';
import { authenticateIfNeeded, mockHostedEditorBootstrap, waitForDashboardReady } from './helpers/hostedEditorObserve';

test('Settings exposes PostgreSQL and object storage without legacy upgrade requests', async ({ page }) => {
  const retiredRequests: string[] = [];
  page.on('request', (request) => {
    if (/\/app-settings\/(local-upgrade|vm-migration)(\/|$)/.test(new URL(request.url()).pathname))
      retiredRequests.push(request.url());
  });
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    async (route) => {
      const name = new URL(route.request().url()).pathname;
      if (name === '/api/workflows/tree')
        return route.fulfill({
          json: { root: '/workflows', folders: [], projects: [], sync: { epoch: 'storage-retirement', revision: 0 } },
        });
      if (name === '/api/app-settings/server-ui-session') return route.fulfill({ json: { mode: 'none', email: null } });
      if (name === '/api/workflows/scheduled-runs/summary') return route.fulfill({ json: { enabledCount: 0 } });
      if (name === '/api/app-settings/deployment-storage')
        return route.fulfill({
          json: {
            storageMode: 'managed',
            databaseMode: 'managed',
            databaseSslMode: 'disable',
            databaseConnectionStringConfigured: true,
            deploymentManaged: true,
            objectStorageBucket: 'rivet-local',
            objectStorageEndpoint: 'http://minio:9000',
            objectStorageRegion: 'us-east-1',
            objectStoragePrefix: 'workflows/',
            objectStorageForcePathStyle: true,
            storageAccessKeyId: 'fixture',
            storageAccessKeyConfigured: true,
            storageUrl: 'http://minio:9000/rivet-local',
            source: 'app-settings',
            updatedAt: null,
          },
        });
      if (name === '/api/legacy-restore') return route.fulfill({ json: { available: false } });
      return route.fulfill({ status: 503, json: { error: 'Unavailable in this isolated Settings fixture.' } });
    },
  );
  await mockHostedEditorBootstrap(page);
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await authenticateIfNeeded(page);
  await waitForDashboardReady(page);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const modal = page.getByTestId('app-settings-modal');
  await expect(modal.getByRole('tab', { name: 'Local storage upgrade', exact: true })).toHaveCount(0);
  await expect(modal.getByRole('tab', { name: 'Migration', exact: true })).toHaveCount(0);
  await modal.getByRole('tab', { name: 'Storage', exact: true }).click();
  await expect(modal.getByLabel('Object storage bucket', { exact: true })).toHaveValue('rivet-local');
  await expect(modal.getByLabel('PostgreSQL connection string', { exact: true })).toHaveAttribute(
    'placeholder',
    'Configured (hidden)',
  );
  await expect(modal).toContainText('local-storage');
  await expect(modal).toContainText('starts private PostgreSQL and MinIO automatically');
  await page.clock.install();
  await page.clock.runFor(15000);
  expect(retiredRequests).toEqual([]);
});
