import { test as base } from '@playwright/test';
import { startHostedSubgraphRuntime } from '../../studio-server-api/src/tests/helpers/hosted-subgraph-runtime';

type Runtime = Awaited<ReturnType<typeof startHostedSubgraphRuntime>>;

export function hostedSubgraphTest(topology: 'single-host' | 'replicated') {
  return base.extend<{ runtime: Runtime }>({
    // Playwright tears down fixtures even if the test times out, or its
    // browser cleanup or diagnostic attachment throws.
    runtime: async ({}, use) => {
      const runtime = await startHostedSubgraphRuntime(topology);
      try {
        await use(runtime);
      } finally {
        await runtime.close();
      }
    },
  });
}
