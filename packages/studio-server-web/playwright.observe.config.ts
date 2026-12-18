import { defineConfig } from '@playwright/test';
import path from 'node:path';

const slowMo = Number.parseInt(process.env.PLAYWRIGHT_SLOW_MO ?? '300', 10);
const headless = process.env.PLAYWRIGHT_HEADLESS === '1';
const privateQualificationArtifacts = process.env.RIVET_QUALIFICATION_BROWSER_ARTIFACTS;

export default defineConfig({
  // Let Node load JSON imports from API fixtures without Playwright's JavaScript transform.
  build: { external: ['**/*.json'] },
  testDir: './playwright-observe',
  globalSetup: './playwright-observe/hostedStoreCleanup.ts',
  grepInvert: process.env.WORKFLOW_EVENTS_TEST_API ? undefined : /@managed-workflow-events/,
  timeout: 180_000,
  expect: {
    timeout: 20_000,
  },
  fullyParallel: false,
  workers: 1,
  outputDir: privateQualificationArtifacts
    ? path.join(privateQualificationArtifacts, 'test-results')
    : '../../artifacts/playwright/test-results',
  reporter: [
    ['list'],
    [
      'html',
      {
        open: 'never',
        outputFolder: privateQualificationArtifacts
          ? path.join(privateQualificationArtifacts, 'report')
          : '../../artifacts/playwright/report',
      },
    ],
  ],
  use: {
    baseURL: process.env.PLAYWRIGHT_BASE_URL ?? 'http://127.0.0.1:8080',
    headless,
    trace: 'on',
    video: 'on',
    screenshot: 'only-on-failure',
    viewport: {
      width: 1600,
      height: 1000,
    },
    launchOptions: {
      // Resolve only the live callParent demo hosts, inside this browser process.
      args: process.env.PLAYWRIGHT_CALL_PARENT_PORT
        ? ['--host-resolver-rules=MAP reader.test 127.0.0.1, MAP rivet.example 127.0.0.1']
        : [],
      slowMo: Number.isFinite(slowMo) ? slowMo : 300,
      executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH || undefined,
    },
  },
  projects: [
    {
      name: 'chromium-observe',
      use: {
        browserName: 'chromium',
      },
    },
  ],
});
