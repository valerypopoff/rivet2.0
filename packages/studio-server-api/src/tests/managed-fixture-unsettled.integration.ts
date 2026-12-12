import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { setImmediate as nextTurn } from 'node:timers/promises';
import test from 'node:test';
import { createManagedWorkflowSuiteHarness } from './helpers/managed-workflow-suite-harness.js';
import { managedFixtureRuntime } from './helpers/managed-fixture-runtime.js';
import { createDeferred } from './helpers/managed-backend-harness.js';
// test-style: fixture-read: Only this test's reported temporary root is inspected and removed.

// Unconfirmed cleanup deliberately poisons this owner's process. Keep it in its
// own test file, which the existing Node runner executes in an isolated process.
test('suite cleanup deadline retains a late acquisition and blocks another owner', { timeout: 5000 }, async (t) => {
  const entered = createDeferred<void>();
  const release = createDeferred<void>();
  let removed = 0;
  const suite = await createManagedWorkflowSuiteHarness(undefined, {
    loadRuntime: async () => managedFixtureRuntime(),
    startStorage: async () => {
      entered.resolve();
      await release.promise;
      return {
        databaseUrl: 'postgres://unused',
        objectStorageUrl: 'http://unused',
        containerIds: [],
        close: async () => {
          removed++;
        },
        diagnose: async () => ({}),
      };
    },
  });
  const initializing = assert.rejects(suite.initialize(), (error) => {
    assert.ok(error instanceof AggregateError);
    assert.match(error.errors[0].message, /closing/);
    return true;
  });
  t.after(async () => {
    release.resolve();
    await Promise.allSettled([initializing, suite.cleanupWorkflowSuite()]);
    t.mock.timers.reset();
    // The only unresolved resource is a double. No live writer/container exists.
    await fs.rm(suite.tempRoot, { recursive: true, force: true });
  });
  await entered.promise;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const closing = assert.rejects(suite.cleanupWorkflowSuite(), /settlement is unconfirmed/);
  await nextTurn();
  t.mock.timers.tick(60000);
  await closing;
  assert.ok((await fs.stat(suite.tempRoot)).isDirectory());
  release.resolve();
  await initializing;
  assert.equal(removed, 0);
  await assert.rejects(
    createManagedWorkflowSuiteHarness(undefined, {
      loadRuntime: async () => managedFixtureRuntime(),
    }),
    /active owner/,
  );
});
