import { mkdtempSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { removeHostedStores } from '../../studio-server-api/src/tests/helpers/hosted-subgraph-docker';

// The runner survives a Playwright worker crash. Only this invocation's
// unfinished fixtures have markers, so ordinary UI tests never require Docker.
export default function setup() {
  const directory = mkdtempSync(path.join(tmpdir(), 'rivet-playwright-stores-'));
  process.env.RIVET_PLAYWRIGHT_HOSTED_STORES = directory;
  return () => {
    delete process.env.RIVET_PLAYWRIGHT_HOSTED_STORES;
    const failures: unknown[] = [];
    for (const owner of readdirSync(directory)) {
      try {
        removeHostedStores(owner);
        unlinkSync(path.join(directory, owner));
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length) throw new AggregateError(failures, `Playwright store cleanup failed in ${directory}`);
    rmdirSync(directory);
  };
}
