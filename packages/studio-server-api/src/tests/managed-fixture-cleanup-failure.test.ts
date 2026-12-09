import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';
import { createManagedWorkflowSuiteHarness } from './helpers/managed-workflow-suite-harness.js';
import { managedFixtureRuntime } from './helpers/managed-fixture-runtime.js';
import { createDeferred } from './helpers/managed-backend-harness.js';
// test-style: fixture-read: Stat only the root reported by this owned fixture.

// A failed owner is intentionally not reusable in this isolated test process.
test(
  'rollback failure preserves the initialization error and still removes the suite root',
  { timeout: 5000 },
  async (t) => {
    const entered = createDeferred<void>();
    const release = createDeferred<void>();
    const failure = Error('owned storage removal failed');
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
            throw failure;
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
    const close = () =>
      assert.rejects(suite.cleanupWorkflowSuite(), (error) => {
        assert.ok(error instanceof AggregateError);
        assert.ok(error.errors.includes(failure));
        return true;
      });
    t.after(async () => {
      release.resolve();
      await Promise.allSettled([initializing, close()]);
    });
    try {
      await entered.promise;
      const closing = close();
      release.resolve();
      await Promise.all([initializing, closing]);
    } finally {
      release.resolve();
      await close();
    }
    await assert.rejects(fs.stat(suite.tempRoot), { code: 'ENOENT' });
    await assert.rejects(
      createManagedWorkflowSuiteHarness(undefined, {
        loadRuntime: async () => managedFixtureRuntime(),
      }),
      /active owner/,
    );
  },
);
