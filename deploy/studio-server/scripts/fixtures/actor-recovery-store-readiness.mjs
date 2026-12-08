import { createRequire } from 'node:module';
import { pollManagedStagingReadiness } from '../lib/staging-readiness-poll.mjs';

const require = createRequire(new URL('../../../../packages/studio-server-api/package.json', import.meta.url));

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
        if (
          ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', '57P03'].includes(error.code ?? error.cause?.code) ||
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
