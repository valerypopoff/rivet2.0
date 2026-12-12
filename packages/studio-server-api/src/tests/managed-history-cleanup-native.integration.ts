import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { createHistoryStorageFixture } from './helpers/history-storage-test-fixture.js';
import { runtimeTestRepo } from './helpers/runtime-test-entry.js';

const { createManagedGateCommand, withManagedGateSignal, waitForManagedGateCommands } = (await import(
  pathToFileURL(path.join(runtimeTestRepo, 'deploy/studio-server/scripts/lib/managed-gate-command.mjs')).href
)) as typeof import('../../../../deploy/studio-server/scripts/lib/managed-gate-command.mjs');
const { settleOwnedCommandTree, inspectLinuxProcessGroup } = (await import(
  pathToFileURL(path.join(runtimeTestRepo, 'deploy/studio-server/scripts/lib/owned-command-tree.mjs')).href
)) as typeof import('../../../../deploy/studio-server/scripts/lib/owned-command-tree.mjs');

// Keep a real group member after the reply process exits. An already-absent
// group needs no procfs scan and would not exercise the delayed inspector.
const nativeReplyProgram = [
  "const {spawn}=require('node:child_process');",
  "const helper=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});",
  "helper.once('error',()=>process.exit(2));",
  "helper.once('spawn',()=>process.stdout.write(process.argv[1],()=>process.exit(0)));",
].join('');

for (const cancelled of [false, true])
  test(
    `native Linux cleanup ${cancelled ? 'after cancellation' : 'after slow inspection'} preserves its original allowance`,
    { skip: process.platform !== 'linux', timeout: 15000 },
    async (t) => {
      const deadline = performance.now() + 12000;
      const deadlineSignal = AbortSignal.timeout(12000);
      const f = await createHistoryStorageFixture();
      t.after(async () => {
        await waitForManagedGateCommands();
        await f.close();
      });
      const controller = new AbortController();
      const observationSignal = AbortSignal.any([t.signal, deadlineSignal, controller.signal]);
      const storage = await f.start(observationSignal);
      let nativeCalls = 0,
        inspections = 0;
      const run = createManagedGateCommand({
        settleCommandTree: (child, ms, options) =>
          settleOwnedCommandTree(child, ms, {
            ...options,
            inspectLinuxGroup: async (group, observation) => {
              if (inspections++ === 0) await delay(150);
              return inspectLinuxProcessGroup(group, observation);
            },
          }),
      });
      f.intercept = async (_args, options, next) => {
        assert.equal(options.killAfterMs, 100);
        assert.equal(options.signal, undefined);
        const reply = await next();
        nativeCalls++;
        // A real Linux child and real procfs observation pass through the same
        // runner as Docker cleanup. Only the Docker reply is fixture-owned.
        const result = await run(process.execPath, ['-e', nativeReplyProgram, JSON.stringify(reply)], options);
        return JSON.parse(result.stdout);
      };
      if (cancelled) controller.abort(Error('Observation ended'));
      const closing = withManagedGateSignal(observationSignal, () => storage.close({ deadline }));
      assert.equal(storage.close(), closing);
      await closing;
      assert.equal(nativeCalls, 6);
      assert.ok(inspections >= 6);
      assert.equal(f.removals, 2);
      assert.equal(f.objects.size, 0);
    },
  );

test(
  'native Linux cleanup preserves unconfirmed process evidence without replaying removal',
  { skip: process.platform !== 'linux', timeout: 15000 },
  async (t) => {
    const deadline = performance.now() + 12000;
    const deadlineSignal = AbortSignal.timeout(12000);
    const f = await createHistoryStorageFixture();
    t.after(async () => {
      await waitForManagedGateCommands();
      await f.close();
    });
    const storage = await f.start(AbortSignal.any([t.signal, deadlineSignal]));
    let injectFailure = true,
      nativeCalls = 0,
      nativeFailure: unknown;
    const run = createManagedGateCommand({
      settleCommandTree: (child, ms, options) => {
        if (!injectFailure) return settleOwnedCommandTree(child, ms, options);
        injectFailure = false;
        return settleOwnedCommandTree(child, ms, {
          ...options,
          inspectLinuxGroup: (group, observation) =>
            inspectLinuxProcessGroup(group, {
              ...observation,
              list: async () => ['12'],
              read: async () => {
                throw Object.assign(Error('private-process-read'), { code: 'EACCES' });
              },
            }),
        });
      },
    });
    f.intercept = async (_args, options, next) => {
      const reply = await next();
      nativeCalls++;
      try {
        const result = await run(process.execPath, ['-e', nativeReplyProgram, JSON.stringify(reply)], options);
        return JSON.parse(result.stdout);
      } catch (error) {
        nativeFailure = error;
        throw error;
      }
    };
    const closing = storage.close({ deadline });
    await assert.rejects(closing, (error: unknown) => {
      assert.ok(error instanceof AggregateError);
      assert.equal(error.errors[0], nativeFailure);
      assert.equal(error.cause, nativeFailure);
      const context = (error as AggregateError & { cleanup: Array<Record<string, unknown>> }).cleanup;
      assert.equal(context[0].operation, 'identity');
      assert.equal(context[0].reason, 'process-tree-unconfirmed');
      assert.equal((context[0].commandTree as { reason: string }).reason, 'process-stat-unreadable');
      assert.doesNotMatch(JSON.stringify(context), /private-process-read|rivet-history-/);
      return true;
    });
    assert.equal(storage.close(), closing);
    await assert.rejects(storage.close(), AggregateError);
    assert.equal(nativeCalls, 4);
    assert.equal(f.launches, 2);
    assert.equal(f.removals, 1);
    assert.equal(f.objects.size, 1);
  },
);
