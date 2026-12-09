import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Client } from 'pg';
import { runtimeTestRepo } from './runtime-test-entry.js';
import type { ManagedStorageReadinessOptions } from './storage-readiness-contract.js';

export async function waitForManagedStorage(options: ManagedStorageReadinessOptions): Promise<void> {
  const {
    waitForFixtureStorage,
  }: typeof import('../../../../../deploy/studio-server/scripts/fixtures/storage-readiness.mjs') = await import(
    pathToFileURL(path.join(runtimeTestRepo, 'deploy/studio-server/scripts/fixtures/storage-readiness.mjs')).href
  );
  return waitForFixtureStorage({
    ...options,
    createClient: options.createClient ?? ((config) => new Client(config)),
  });
}
