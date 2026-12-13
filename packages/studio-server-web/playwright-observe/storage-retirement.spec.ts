import { expect, test, type Page } from '@playwright/test';
import {
  authenticateIfNeeded,
  localStorageSettings,
  mockDashboardShell,
  waitForDashboardReady,
} from './helpers/hostedEditorObserve';

const storagePath = '/api/app-settings/deployment-storage';

test.beforeEach(async ({ page }) => {
  await mockDashboardShell(page);
  await page.route('**/api/app-settings/server-ui-session', (route) =>
    route.fulfill({ json: { mode: 'none', email: null } }),
  );
  await page.route('**/api/workflows/scheduled-runs/summary', (route) => route.fulfill({ json: { enabledCount: 0 } }));
});

async function openStorage(page: Page, url = '/') {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await authenticateIfNeeded(page);
  await waitForDashboardReady(page);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const modal = page.getByTestId('app-settings-modal');
  await modal.getByRole('tab', { name: 'Storage', exact: true }).click();
  return modal;
}

for (const local of [true, false]) {
  const scenario = local
    ? 'a retired restore link opens the dashboard with read-only local storage'
    : 'external storage shows read-only connections and credentials';
  test(scenario, async ({ page }) => {
    const requests: string[] = [];
    page.on('request', (request) => {
      const path = new URL(request.url()).pathname;
      if (
        path === storagePath ||
        /^\/api\/(app-settings\/(local-upgrade|vm-migration)|legacy-restore)(\/|$)/.test(path)
      )
        requests.push(`${request.method()} ${path}`);
    });
    await page.route('**' + storagePath, (route) =>
      route.fulfill({
        json: {
          ...localStorageSettings,
          ...(!local && {
            databaseSslMode: 'verify-full',
            objectStorageEndpoint: '',
            objectStorageForcePathStyle: false,
          }),
          // The UI must hide credentials even if a server mistakenly returns them.
          databaseConnectionString: 'private-database-secret',
          storageAccessKey: 'private-s3-secret',
        },
      }),
    );
    if (local) await page.clock.install();
    const modal = await openStorage(page, local ? '/?restore-legacy-backup' : '/');
    const bucket = modal.getByLabel('Object storage bucket');
    await expect(bucket).toHaveValue('rivet');
    await expect(modal.getByLabel('Object storage access key ID')).toHaveValue('fixture-public-id');
    await expect(modal.getByLabel('Object storage endpoint')).toHaveValue(
      local ? 'http://minio:9000' : 'AWS S3 regional endpoint',
    );
    await expect(modal.getByLabel('S3 address style')).toHaveValue(local ? 'Path style' : 'Virtual host');
    await expect(modal.getByLabel('PostgreSQL SSL')).toHaveValue(local ? 'Disabled' : 'Verify full');
    await expect(modal.getByRole('tabpanel').locator('input:not([readonly]),input[type=file]')).toHaveCount(0);
    for (const label of ['PostgreSQL connection string', 'Object storage secret access key']) {
      await expect(modal.getByLabel(label)).toHaveValue('');
      await expect(modal.getByLabel(label)).toHaveAttribute('placeholder', 'Configured (hidden)');
    }
    await expect(modal).not.toContainText(/private-(database|s3)-secret|legacy backup/i);
    await expect(modal.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
    if (local) {
      await expect(modal.getByRole('tab', { name: /Migration|Local storage upgrade/ })).toHaveCount(0);
      await expect(modal.getByRole('button', { name: /Local folders|Local Docker Postgres/ })).toHaveCount(0);
      await expect(modal.getByLabel('Host artifacts folder')).toHaveCount(0);
      await expect(modal.getByRole('heading', { name: 'How to use external storage' })).toBeVisible();
      await expect(modal).toContainText('yarn studio-server:dev:external-storage');
      await expect(modal).toContainText('does not move existing data');
      await bucket.pressSequentially('x');
      await expect(bucket).toHaveValue('rivet');
      await page.clock.fastForward(15000);
    }
    expect(requests).toEqual(['GET ' + storagePath]);
  });
}

test('Storage loading and read failures leave no editable controls or lingering spinner', async ({ page }) => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**' + storagePath, async (route) => {
    await pending;
    await route.fulfill({ status: 503, json: { error: 'Storage configuration unavailable.' } });
  });
  const modal = await openStorage(page);
  try {
    await expect(modal.getByRole('status')).toHaveText('Loading storage configuration…');
    await expect(modal.getByLabel('Object storage secret access key')).toHaveCount(0);
  } finally {
    release();
  }
  await expect(modal.getByRole('alert')).toContainText('Storage configuration unavailable.');
  await expect(modal.getByRole('status')).toHaveCount(0);
  await expect(modal.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
});
