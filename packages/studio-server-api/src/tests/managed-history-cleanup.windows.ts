import assert from 'node:assert/strict';
import { createHistoryStorageFixture } from './helpers/history-storage-test-fixture.js';
import { runtimeTestRepo } from './helpers/runtime-test-entry.js';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const { runLocalCommand } = await import(
  pathToFileURL(path.join(runtimeTestRepo, 'scripts/ci/local-command.mjs')).href
);
const { managedGateSignal, withManagedGateSignal, waitForManagedGateCommands } = await import(
  pathToFileURL(path.join(runtimeTestRepo, 'deploy/studio-server/scripts/lib/managed-gate-command.mjs')).href
);
assert.equal(process.platform, 'win32');
const scenario = process.argv.at(-1);
assert.ok(['acknowledged', 'lost-ack', 'cancelled', 'expired', 'in-flight-timeout'].includes(scenario!));
const fixture = await createHistoryStorageFixture({
  lostLaunch: scenario === 'lost-ack',
  hiddenReads: scenario === 'lost-ack' ? 1 : 0,
});
let nativeCalls = 0;
let nativeExecutions = 0;
const controller = new AbortController();
try {
  const nativeCleanup: NonNullable<typeof fixture.intercept> = async (args, options, next) => {
    assert.equal(options.signal, undefined);
    assert.equal(managedGateSignal(), undefined);
    assert.ok(options.timeoutMs > 1000);
    const reply = await next();
    nativeCalls++;
    // Check every cleanup operation's options and synthetic ownership effects.
    // One real launcher proves the Windows boundary without paying identical
    // PowerShell/job startup costs for every inspect/remove observation.
    if (nativeCalls > 1) return reply;
    // Exercise the real kernel-job launcher with a harmless child. No Docker
    // command is sent and no real database/container is allocated.
    const result = await runLocalCommand(
      process.execPath,
      ['-e', 'process.stdout.write(process.argv[1])', JSON.stringify(reply)],
      options,
    );
    nativeExecutions++;
    return JSON.parse(result.stdout);
  };
  if (scenario === 'lost-ack') {
    fixture.intercept = async (args, options, next) =>
      args[0] === 'rm' || (args[0] === 'inspect' && !args.includes('--format'))
        ? nativeCleanup(args, options, next)
        : next();
    await assert.rejects(fixture.start(), (error) => error === fixture.original);
    assert.equal(fixture.launches, 1);
    assert.equal(fixture.removals, 1);
    assert.equal(nativeCalls, 4);
  } else if (scenario === 'in-flight-timeout') {
    const storage = await fixture.start();
    let nativeFailure: unknown;
    let started = false;
    let output = '';
    fixture.intercept = async (args, options, next) => {
      if (args[0] !== 'rm' || nativeCalls !== 0) return next();
      assert.equal(options.signal, undefined);
      assert.equal(managedGateSignal(), undefined);
      assert.ok(options.timeoutMs >= 5000);
      await next(); // Model completed removal with a lost native acknowledgement.
      nativeCalls++;
      try {
        await runLocalCommand(
          process.execPath,
          ['-e', "process.stdout.write('RIVET_CLEANUP_NATIVE_READY\\n');setInterval(()=>{},1000)"],
          {
            ...options,
            timeoutMs: 5000,
            onOutput: (chunk: Buffer, stream: string) => {
              if (stream !== 'stdout') return;
              output += chunk;
              started ||= output.includes('RIVET_CLEANUP_NATIVE_READY\n');
            },
          },
        );
      } catch (error) {
        nativeFailure = error;
        throw error;
      }
      assert.fail('The held native cleanup command must time out');
    };
    const closing = storage.close({ deadline: performance.now() + 10000 });
    await assert.rejects(closing, (error: unknown) => {
      assert.ok(started, 'The actual Windows child must start before the timeout');
      assert.equal((nativeFailure as Error)?.name, 'TimeoutError');
      assert.ok(error instanceof AggregateError);
      assert.equal(error.errors[0], nativeFailure);
      assert.equal(error.cause, nativeFailure);
      const context = (error as AggregateError & { cleanup: Array<Record<string, unknown>> }).cleanup;
      assert.equal(context[0].operation, 'remove');
      assert.equal(context[0].reason, 'command-timeout');
      return true;
    });
    assert.equal(storage.close(), closing);
    await assert.rejects(
      storage.close(),
      (error: unknown) => error instanceof AggregateError && error.errors[0] === nativeFailure,
    );
    assert.equal(fixture.launches, 2);
    assert.equal(fixture.removals, 2);
    assert.equal(fixture.objects.size, 0);
    assert.equal(nativeCalls, 1);
  } else {
    const storage = await fixture.start(controller.signal);
    fixture.intercept = nativeCleanup;
    if (scenario === 'cancelled') controller.abort(Error('Observation ended'));
    const closing = withManagedGateSignal(controller.signal, () =>
      storage.close({ deadline: performance.now() + (scenario === 'expired' ? -1 : 10000) }),
    );
    assert.equal(storage.close(), closing);
    if (scenario === 'expired') {
      await assert.rejects(closing, AggregateError);
      assert.equal(fixture.removals, 0);
      assert.equal(nativeCalls, 0);
    } else {
      await closing;
      assert.equal(fixture.removals, 2);
      assert.equal(fixture.objects.size, 0);
      assert.equal(nativeCalls, 6);
    }
  }
  if (scenario !== 'in-flight-timeout') assert.equal(nativeExecutions, scenario === 'expired' ? 0 : 1);
  console.log(JSON.stringify({ scenario, platform: process.platform, nativeCalls, passed: true }));
} finally {
  await waitForManagedGateCommands();
  await fixture.close();
}
