import { defineConfig } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { selectEditorCiShard } from '../../scripts/ci/editor-test-shards.mjs';

const webRoot = path.dirname(fileURLToPath(import.meta.url));
const workspaceRoot = path.resolve(webRoot, '../..');
const port = Number.parseInt(process.env.PLAYWRIGHT_CI_PORT ?? '5174', 10);
const baseURL = `http://127.0.0.1:${Number.isFinite(port) ? port : 5174}`;
const shard = process.env.RIVET_EDITOR_TEST_SHARD;
const selected = selectEditorCiShard(shard);
const testMatch = [...selected.specs];
const suffix = shard === undefined ? '' : `-${shard[0]}`;

export default defineConfig({
  // Let Node load JSON imports from API fixtures without Playwright's JavaScript transform.
  build: { external: ['**/*.json'] },
  testDir: './playwright-observe',
  globalSetup: './playwright-observe/hostedStoreCleanup.ts',
  testMatch,
  // These three persistence cases belong to the existing managed PostgreSQL runner.
  grepInvert: /@managed-workflow-events/,
  timeout: 180_000,
  expect: {
    timeout: 20_000,
  },
  fullyParallel: false,
  // Preserve serial scenarios by default. Independently isolated suites, such
  // as Run recordings, opt into parallel cases to keep both workers occupied.
  workers: selected.workers,
  outputDir: `../../artifacts/playwright/ci-test-results${suffix}`,
  reporter: [['list'], ['html', { open: 'never', outputFolder: `../../artifacts/playwright/ci-report${suffix}` }]],
  use: {
    baseURL,
    headless: true,
    trace: 'retain-on-failure',
    video: 'retain-on-failure',
    screenshot: 'only-on-failure',
    viewport: {
      width: 1600,
      height: 1000,
    },
  },
  webServer: {
    // CI restores this same-commit build before running the browser lane. Do
    // not rebuild through HMR or flood each isolated context with source modules.
    command: `node .yarn/releases/yarn-4.17.1.cjs workspace @valerypopoff/rivet-studio-server-web run preview --host 127.0.0.1 --port ${port} --strictPort`,
    cwd: workspaceRoot,
    url: baseURL,
    reuseExistingServer: false,
    timeout: 180_000,
  },
  projects: [
    {
      name: 'chromium-ci',
      use: {
        browserName: 'chromium',
      },
    },
  ],
});
