import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { Client, type ClientConfig } from 'pg';
import { startManagedHistoryStorage } from './helpers/managed-history-storage.js';
import { runtimeTestRepo } from './helpers/runtime-test-entry.js';
import { createDeferred } from './helpers/managed-backend-harness.js';

const { runLocalCommand } = await import(
  pathToFileURL(path.join(runtimeTestRepo, 'scripts/ci/local-command.mjs')).href
);
const { throwFixtureErrors } = await import(
  pathToFileURL(path.join(runtimeTestRepo, 'scripts/ci/local-fixture-diagnostics.mjs')).href
);
const { withManagedGateSignal } = await import(
  pathToFileURL(path.join(runtimeTestRepo, 'deploy/studio-server/scripts/lib/managed-gate-command.mjs')).href
);
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-cold-storage-'));
const script = path.join(root, 'hold-init.sh');
const cancellation = new AbortController();
const observationEnd = performance.now() + 30000;
const timer = setTimeout(() => cancellation.abort(Error('Cold fixture observation deadline exceeded')), 30000);
let cleanupEnd: number | undefined;
const remaining = (cleanup: boolean) => {
  if (!cleanup) cancellation.signal.throwIfAborted();
  const end = cleanup ? (cleanupEnd ??= performance.now() + 60000) : observationEnd;
  const ms = Math.floor(end - performance.now());
  if (ms <= 0)
    throw Error(cleanup ? 'Cold fixture cleanup deadline exceeded' : 'Cold fixture observation deadline exceeded');
  return ms;
};
const coldCommand = async (operation: 'identity' | 'logs' | 'release' | 'absence', args: string[]) => {
  const cleanup = operation === 'absence';
  const started = performance.now();
  let allocatedMs = 0;
  try {
    allocatedMs = remaining(cleanup);
    const action = () =>
      runLocalCommand('docker', args, {
        timeoutMs: allocatedMs,
        maxOutputBytes: operation === 'release' || cleanup ? 4096 : 128 * 1024,
        allowFailure: cleanup,
        ...(cleanup ? {} : { signal: cancellation.signal }),
      });
    const result = cleanup ? await withManagedGateSignal(undefined, action) : await action();
    remaining(cleanup);
    return result;
  } catch (error) {
    const deadline = cleanup ? cleanupEnd : observationEnd;
    console.error(
      JSON.stringify({
        stage: 'cold-fixture-command',
        operation,
        allocatedMs,
        elapsedMs: performance.now() - started,
        remainingMs: Math.max(0, Math.floor((deadline ?? performance.now()) - performance.now())),
        observationAborted: cancellation.signal.aborted,
        reason:
          !cleanup && cancellation.signal.aborted && error === cancellation.signal.reason
            ? 'observation-cancellation'
            : deadline !== undefined && performance.now() >= deadline
              ? 'phase-deadline'
              : (error as { name?: unknown })?.name === 'TimeoutError' ||
                  (error instanceof Error &&
                    error.message === 'Native command deadline exceeded before success acknowledgement.')
                ? 'command-timeout'
                : 'operation-failed',
      }),
    );
    throw error;
  }
};
const probe = createDeferred<void>();
let postgresId = '',
  ownerId = '',
  ready = false,
  firstProbeWhileHeld = false;
let startup: Promise<Awaited<ReturnType<typeof startManagedHistoryStorage>>> | undefined;
let storage: Awaited<ReturnType<typeof startManagedHistoryStorage>> | undefined;
let primary: unknown;
const secondary: unknown[] = [];
let report: Record<string, unknown> | undefined;
try {
  assert.ok(!script.includes(','), 'Docker bind source cannot contain a comma');
  await fs.writeFile(
    script,
    '#!/bin/sh\nset -eu\necho RIVET_FIXTURE_INIT_HELD\ni=0\nwhile [ ! -f /tmp/rivet-release-init ]; do\n i=$((i+1))\n [ "$i" -le 200 ] || exit 19\n sleep 0.1\ndone\n',
  );
  startup = startManagedHistoryStorage({
    signal: cancellation.signal,
    runCommand: async (program, args, options) => {
      if (args[0] === 'run' && args.includes('POSTGRES_DB=rivet_history')) {
        const actual = [...args];
        const image = actual.findIndex((value) => /^sha256:[a-f0-9]{64}$/.test(value));
        assert.ok(image > 0);
        actual.splice(
          image,
          0,
          '--mount',
          `type=bind,source=${script},target=/docker-entrypoint-initdb.d/00-hold-init.sh,readonly`,
        );
        ownerId = actual[actual.indexOf('--label') + 1].split('=')[1];
        const result = await runLocalCommand(program, actual, options);
        postgresId = result.stdout.trim();
        return result;
      }
      return runLocalCommand(program, args, options);
    },
    createClient: (config: ClientConfig) => {
      const client = new Client(config);
      const connect = client.connect.bind(client);
      client.connect = async () => {
        try {
          return await connect();
        } catch (error) {
          if (!ready) probe.resolve();
          throw error;
        }
      };
      return client;
    },
  });
  startup.then(
    () => {
      ready = true;
    },
    () => {},
  );
  await Promise.race([
    probe.promise,
    startup.then(() => {
      throw Error('Fixture admitted before its cold-start barrier');
    }),
  ]);
  assert.equal(ready, false);
  const observed = await coldCommand('identity', ['inspect', '--type', 'container', postgresId]);
  const [container] = JSON.parse(observed.stdout);
  assert.equal(container.Id, postgresId);
  assert.equal(container.Config.Labels['com.rivet.local-history.run'], ownerId);
  for (;;) {
    const log = await coldCommand('logs', ['logs', '--tail', '60', postgresId]);
    if (/RIVET_FIXTURE_INIT_HELD/.test(log.stdout + log.stderr)) break;
    await delay(100, undefined, { signal: cancellation.signal });
  }
  assert.equal(ready, false);
  firstProbeWhileHeld = true;
  // One controlled release of this exact owned fixture; never a replayed seed.
  await coldCommand('release', ['exec', postgresId, 'sh', '-ec', ': > /tmp/rivet-release-init']);
  storage = await startup;
  remaining(false);
  clearTimeout(timer);
  cleanupEnd ??= performance.now() + 60000;
  await storage.close({ deadline: cleanupEnd });
  for (const id of storage.containerIds) {
    const result = await coldCommand('absence', ['inspect', '--type', 'container', id]);
    assert.notEqual(result.exitCode, 0, 'Cold fixture container survived cleanup');
    assert.match(result.stderr, /No such (object|container)/i);
  }
  report = {
    contract: 'managed-fixture-startup-v1',
    outcome: 'passed',
    platform: process.platform,
    runtime: process.version,
    probeWhileHeld: firstProbeWhileHeld,
    readyAfterRelease: ready,
    cleanupConfirmed: true,
  };
} catch (error) {
  primary = error;
} finally {
  cancellation.abort(Error('Cold fixture observation finished'));
  clearTimeout(timer);
  try {
    storage ??= await startup;
    cleanupEnd ??= performance.now() + 60000;
    await storage?.close({ deadline: cleanupEnd });
  } catch (error) {
    if (error !== primary) secondary.push(error);
  }
  try {
    assert.equal(path.dirname(await fs.realpath(root)), await fs.realpath(os.tmpdir()));
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch (error) {
    secondary.push(error);
  }
}
throwFixtureErrors(primary, secondary, 'Cold fixture startup or cleanup failed');
console.log(JSON.stringify(report));
