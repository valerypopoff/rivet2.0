import { expect, test } from '@playwright/test';
import { fileURLToPath } from 'node:url';

test('the editor stays usable while a desktop evaluation import stalls, fails and retries', async ({ page }) => {
  const app = fileURLToPath(new URL('../../app/src/', import.meta.url)).replaceAll('\\', '/');
  const errors: Error[] = [];
  page.on('pageerror', (error) => errors.push(error));
  await page.route('**/desktop-evaluations', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<link rel="stylesheet" href="/@fs/${app}host.css"><div id="root"></div>
        <script type="module">
          import RefreshRuntime from '/@react-refresh';
          RefreshRuntime.injectIntoGlobalHook(window);
          window.$RefreshReg$ = () => {};
          window.$RefreshSig$ = () => (type) => type;
          window.__vite_plugin_react_preamble_installed__ = true;
          await import('/shims/install-process-shim.ts');
          const { default: React } = await import('/@id/react');
          const { default: ReactDOM } = await import('/@id/react-dom/client');
          const { RivetAppHost } = await import('/@fs/${app}host.tsx');
          // A host can import the store through a separate module instance after a Vite reload.
          const { LocalEvaluationRunStore } = await import('/@fs/${app}providers/EvaluationRunStore.ts?separate');
          localStorage.setItem('ui', 'unreadable preferences');
          localStorage.setItem('plugins', JSON.stringify({ appPluginSpecsState: [null] }));
          window.imports = window.writes = window.mounts = 0;
          const evaluationStore = new LocalEvaluationRunStore({
            readLegacyDesktopPage: async () => {
              if (++window.imports === 1) await new Promise((_, reject) => {
                window.failImport = () => reject(new Error('Failed while reading legacy evaluations (14).'));
              });
              const library = {
                version: 1, data: { version: 1, suites: [], baselines: [] }, migratedLegacyProjectIds: [],
                datasets: [{ id: 'restored', name: 'Recovered cases', fields: [], cases: [] }],
              };
              return { version: 'v1', total: 1, entries: [['rivet-evaluation-library:v1', JSON.stringify(library)]], next: null };
            },
          });
          const save = evaluationStore.putLibrary.bind(evaluationStore);
          evaluationStore.putLibrary = async (library) => { await save(library); window.writes++; };
          ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(RivetAppHost, {
            providers: { evaluationStore, environment: { getEnvVar: async (name) => {
              if (name === 'OPENAI_API_KEY') throw new Error('Environment lookup failed');
            } } },
            onWorkspaceHostReady: () => { window.mounts++; },
            ui: { checkForUpdates: false, preloadCodeEditor: false },
          }));
        </script>`,
    }),
  );
  const tab = page
    .getByRole('navigation', { name: 'Workspace navigation' })
    .getByRole('button', { name: 'Evaluations' });
  const startupError = page.getByText('Rivet could not initialize persistent workspace data.');
  await Promise.race([
    page
      .goto('/desktop-evaluations', { waitUntil: 'domcontentloaded' })
      .then(() => expect(tab.or(startupError)).toBeVisible({ timeout: 90_000 })),
    new Promise<never>((_, reject) => page.once('pageerror', reject)),
  ]);
  await expect(startupError).toHaveCount(0);
  await tab.click();
  const warning = page.getByText(/could not load some settings/);
  await expect(warning).toContainText('ui');
  await expect(warning).toContainText('plugins');
  await expect(page.getByText('Loading evaluations…')).toBeVisible();
  await page.waitForFunction(() => Boolean((window as any).failImport));
  await page.evaluate(() => (window as any).failImport());
  await expect(page.getByRole('alert').filter({ hasText: 'legacy evaluations (14)' })).toBeVisible();
  await page.getByRole('button', { name: 'Back to editor' }).click();
  await expect(page.getByText('Could not load evaluations')).toHaveCount(0);
  await tab.click();
  await page.getByRole('button', { name: 'Retry loading evaluations' }).click();
  await expect(page.getByText('Recovered cases', { exact: true })).toBeVisible();
  expect(
    await page.evaluate(() => {
      const { imports, writes, mounts } = window as any;
      return { imports, writes, mounts };
    }),
  ).toEqual({ imports: 2, writes: 0, mounts: 1 });

  const sidebar = page.getByRole('complementary', { name: 'Evaluations resources' });
  await sidebar.getByRole('button', { name: 'Create evaluation dataset' }).click();
  await page.waitForFunction(() => (window as any).writes > 0);

  // A denied workspace store must reach recovery even when access throws
  // during module initialization. Retrying should find the original library.
  await page.addInitScript(() => {
    const original = window.indexedDB;
    Object.defineProperty(window, 'indexedDB', {
      configurable: true,
      get() {
        throw new DOMException('Workspace storage blocked', 'SecurityError');
      },
    });
    (window as any).restoreStorage = () => Object.defineProperty(window, 'indexedDB', { value: original });
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.getByText(/Workspace storage blocked/)).toBeVisible();
  expect(await page.evaluate(() => [(window as any).imports, (window as any).writes, (window as any).mounts])).toEqual([
    0, 0, 0,
  ]);
  await page.evaluate(() => {
    (window as any).restoreStorage();
  });
  await page.getByRole('button', { name: 'Retry loading', exact: true }).click();
  await tab.click();
  await expect(sidebar.getByText('Recovered cases', { exact: true })).toBeVisible();
  await expect(sidebar.getByText('New evaluation dataset', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => [(window as any).imports, (window as any).writes])).toEqual([0, 0]);
  expect(errors).toEqual([]);
});
