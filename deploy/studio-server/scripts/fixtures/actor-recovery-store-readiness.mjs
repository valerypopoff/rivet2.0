// @ts-check
import { createRequire } from 'node:module';
import { pollManagedStagingReadiness } from '../lib/staging-readiness-poll.mjs';
import { protectStagingStores } from '../lib/staging-store-budgets.mjs';
import { managedGateSignal } from '../lib/managed-gate-command.mjs';
import { waitForFixtureStorage } from './storage-readiness.mjs';

const require = createRequire(new URL('../../../../packages/studio-server-api/package.json', import.meta.url));

/** @type {import('../../../../packages/studio-server-api/src/tests/helpers/storage-readiness-contract.js').CreateReadinessClient} */
const createPgClient = (options) => {
  const pg =
    /** @type {import('../../../../packages/studio-server-api/src/tests/helpers/storage-readiness-contract.js').ReadinessPgModule} */ (
      require('pg')
    );
  return new pg.Client(options);
};

/** @param {import('../../../../packages/studio-server-api/src/tests/helpers/storage-readiness-contract.js').ActorStoreReadinessOptions & {state: unknown}} input */
export async function prepareActorRecoveryStores({ state, ...options }) {
  await waitForActorRecoveryStores(options);
  /** @param {string} label @param {(remaining: () => number) => Promise<unknown>} check @param {number} timeoutMs */
  const wait = (label, check, timeoutMs) =>
    pollManagedStagingReadiness(check, { timeoutMs, intervalMs: 1000, signal: options.signal, timeoutMessage: label });
  await protectStagingStores(state, wait);
}

// Observe the same TCP/authentication path the original seed will use. Only
// SELECT/health GETs may repeat here; the seed is dispatched once afterward.
/**
 * @param {import('../../../../packages/studio-server-api/src/tests/helpers/storage-readiness-contract.js').ActorStoreReadinessOptions} options
 * @returns {Promise<void>}
 */
export async function waitForActorRecoveryStores({
  postgresUrl,
  minioUrl,
  timeoutMs = 15000,
  signal,
  createClient = createPgClient,
  fetchImpl = fetch,
}) {
  const owner = managedGateSignal();
  return waitForFixtureStorage({
    databaseUrl: postgresUrl,
    objectStorageUrl: minioUrl,
    timeoutMs,
    createClient,
    fetchImpl,
    signal: owner && signal ? AbortSignal.any([owner, signal]) : owner ?? signal,
    allowDnsPropagation: true,
  });
}
