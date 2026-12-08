import { createRequire } from 'node:module';
import { pollManagedStagingReadiness } from '../lib/staging-readiness-poll.mjs';
import { protectStagingStores } from '../lib/staging-store-budgets.mjs';

const require = createRequire(new URL('../../../../packages/studio-server-api/package.json', import.meta.url));

export async function prepareActorRecoveryStores({ state, ...options }) {
  await waitForActorRecoveryStores(options);
  await protectStagingStores(state, (label, check, timeoutMs) =>
    pollManagedStagingReadiness(check, { timeoutMs, intervalMs: 1000, signal: options.signal, timeoutMessage: label }),
  );
}

// Observe the same TCP/authentication path the original seed will use. Only
// SELECT/health GETs may repeat here; the seed is dispatched once afterward.
export async function waitForActorRecoveryStores({
  postgresUrl,
  minioUrl,
  timeoutMs = 15000,
  signal,
  createClient = (options) => new (require('pg').Client)(options),
  fetchImpl = fetch,
}) {
  return pollManagedStagingReadiness(
    async (remaining) => {
      const client = createClient({
        connectionString: postgresUrl,
        connectionTimeoutMillis: Math.min(1000, remaining()),
        query_timeout: Math.min(1000, remaining()),
      });
      try {
        await client.connect();
        await client.query('SELECT 1');
        const timeout = AbortSignal.timeout(Math.min(1000, remaining()));
        const response = await fetchImpl(`${minioUrl}/minio/health/ready`, {
          redirect: 'error',
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        });
        await response.body?.cancel();
        return response.status === 200;
      } catch (error) {
        const code = error.code ?? error.cause?.code;
        if (
          ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', '57P03'].includes(code) ||
          // pg uses plain Error objects without a code for its own connection
          // and SELECT deadlines. These are observations, never seed retries.
          (!code &&
            error.name === 'Error' &&
            ['timeout expired', 'Query read timeout'].includes(error.message) &&
            !signal?.aborted) ||
          (error.name === 'TimeoutError' && !signal?.aborted)
        )
          return false;
        throw error;
      } finally {
        await client.end();
      }
    },
    { timeoutMs, intervalMs: 100, signal, timeoutMessage: 'Original store TCP/authentication path is not ready' },
  );
}
