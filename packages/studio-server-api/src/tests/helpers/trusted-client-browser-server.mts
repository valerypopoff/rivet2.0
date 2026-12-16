import http from 'node:http';
import { createManagedWorkflowSuiteHarness } from './managed-workflow-suite-harness.js';

if (process.env.RIVET_TRUSTED_CLIENT_BROWSER_FIXTURE !== '1') {
  throw new Error('Set RIVET_TRUSTED_CLIENT_BROWSER_FIXTURE=1 to start this test fixture');
}
process.env.RIVET_KEY = 'fixture-key';
process.env.RIVET_SERVER_UI_AUTH_MODE = 'key';
process.env.RIVET_API_PROFILE = 'combined';
const suite = await createManagedWorkflowSuiteHarness();
try {
  const { createApiApp } = await import('../../app.js');
  const { trustedClientSettingsRepository } = await import('../../trusted-client-settings.js');
  const { initializeScheduledRuns, stopScheduledRuns } = await import('../../scheduled-runs/runtime.js');
  await suite.initialize();
  // Bypass the normal write validation to simulate an invalid stored policy.
  const seeded = await trustedClientSettingsRepository.update((current) => ({
    ...current,
    trustedClients: ['broken-hostname'],
  }));
  if (!seeded.value.policyError) throw new Error('Expected a trusted-client policy requiring repair');

  const server = http.createServer(createApiApp('combined'));
  try {
    // The dashboard reads the schedule summary as soon as the user signs in.
    await initializeScheduledRuns();
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      process.once('SIGINT', resolve);
      process.once('SIGTERM', resolve);
      const host = process.env.RIVET_TRUSTED_CLIENT_BROWSER_HOST ?? '127.0.0.1';
      server.listen(Number(process.env.RIVET_TRUSTED_CLIENT_BROWSER_PORT ?? 0), host, () => {
        console.log('TRUST_BROWSER_API_PORT=' + (server.address() as import('node:net').AddressInfo).port);
      });
    });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await stopScheduledRuns();
  }
} finally {
  await suite.cleanupWorkflowSuite();
}
