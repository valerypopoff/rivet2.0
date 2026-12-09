import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { runLocalCommand } from './local-command.mjs';
import { runManagedGateCommand } from '../../deploy/studio-server/scripts/lib/managed-gate-command.mjs';
import { retained } from '../../deploy/studio-server/scripts/test-fixtures/retained-staging.mjs';
import { actor } from '../../deploy/studio-server/scripts/test-fixtures/reusable-staging.mjs';
import { fileURLToPath } from 'node:url';

if (process.platform === 'win32') {
  for (const scenario of ['acknowledged', 'lost-ack', 'cancelled', 'expired', 'in-flight-timeout']) {
    test(`Windows owned fixture cleanup: ${scenario}`, { timeout: 15000 }, async (t) => {
      const root = fileURLToPath(new URL('../../', import.meta.url));
      const result = await runLocalCommand(
        process.execPath,
        [
          path.join(root, '.yarn/releases/yarn-4.17.1.cjs'),
          'workspace',
          '@valerypopoff/rivet-studio-server-api',
          'exec',
          'tsx',
          'src/tests/managed-history-cleanup.windows.ts',
          scenario,
        ],
        { timeoutMs: 12000, killAfterMs: 100, signal: t.signal, maxOutputBytes: 128 * 1024 },
      );
      const reports = result.stdout
        .split(/\r?\n/)
        .filter((line) => line.startsWith('{'))
        .map((line) => JSON.parse(line));
      assert.equal(reports.length, 1);
      assert.equal(reports[0].scenario, scenario);
      assert.equal(reports[0].platform, 'win32');
      assert.equal(reports[0].passed, true);
    });
  }
}

function logs(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rivet-command-log-'));
  t.after(() => {
    assert.equal(path.dirname(fs.realpathSync(root)), fs.realpathSync(os.tmpdir()));
    fs.rmSync(root, { recursive: true, force: true });
  });
  return path.join(root, 'command.log');
}

test('a nonzero local command preserves both streams and its exit status', async (t) => {
  const log = logs(t);
  const result = await runLocalCommand(
    process.execPath,
    ['-e', "require('node:fs').writeSync(1,'out\\n');require('node:fs').writeSync(2,'err\\n');process.exit(7)"],
    { log, maxOutputBytes: 1024, signal: AbortSignal.timeout(5000), allowFailure: true },
  );
  assert.equal(result.exitCode, 7);
  assert.equal(result.stdout, 'out\n');
  assert.equal(result.stderr, 'err\n');
  // test-style: fixture-read: generated bounded command output.
  assert.match(fs.readFileSync(log, 'utf8'), /out/);
  assert.match(fs.readFileSync(log, 'utf8'), /err/);
});

test('a native fixture command leaves its local Kubernetes control plane responsive', async (t) => {
  const f = await retained(t);
  await f.state.arm(actor);
  await f.state.namespace({ create: true });
  const release = logs(t) + '.release';
  const ready = Promise.withResolvers();
  let text = '';
  const running = runLocalCommand(
    process.execPath,
    [
      '-e',
      "const fs=require('node:fs');process.stdout.write('ready');const t=setInterval(()=>{if(fs.existsSync(process.argv[1])){clearInterval(t);process.exit(0)}},10)",
      release,
    ],
    {
      timeoutMs: 10000,
      maxOutputBytes: 4096,
      onOutput: (chunk) => {
        text += chunk;
        if (text.includes('ready')) ready.resolve();
      },
    },
  );
  running.catch((error) => ready.reject(error));
  try {
    await ready.promise;
    // The child cannot finish until this real HTTP request has succeeded.
    const object = await f.api.withTimeout(1000).json('GET', '/api/v1/namespaces/kube-system');
    assert.equal(object.metadata.uid, f.state.settings.clusterUid);
  } finally {
    fs.writeFileSync(release, 'continue');
    await running;
  }
});

test('an output overflow still fails and never writes beyond its combined limit', async (t) => {
  const log = logs(t);
  await assert.rejects(
    runLocalCommand(process.execPath, ['-e', "process.stdout.write('x'.repeat(4096));setInterval(()=>{},1000)"], {
      log,
      maxOutputBytes: 1024,
      signal: AbortSignal.timeout(5000),
      allowFailure: true,
    }),
    { code: 'RIVET_COMMAND_OUTPUT_LIMIT' },
  );
  assert.ok(fs.statSync(log).size <= 1024);
});

test('a failed output observer stops its owned command and preserves that error', async () => {
  const failure = new Error('fixture log write failed');
  await assert.rejects(
    runManagedGateCommand(process.execPath, ['-e', "process.stdout.write('ready');setInterval(()=>{},1000)"], {
      maxOutputBytes: 1024,
      signal: AbortSignal.timeout(5000),
      onOutput() {
        throw failure;
      },
    }),
    (error) => error === failure,
  );
  await assert.rejects(runManagedGateCommand(process.execPath, ['-e', ''], { onOutput() {} }), /bounded capture/);
});

test('a cancelled local command preserves its partial output and original rejection', { timeout: 15000 }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rivet-local-command-'));
  const ready = path.join(root, 'ready'),
    log = path.join(root, 'command.log');
  const controller = new AbortController(),
    reason = new Error('owned fixture cancelled');
  let running;
  t.after(async () => {
    controller.abort(reason);
    await running?.catch(() => {});
    assert.equal(path.dirname(fs.realpathSync(root)), fs.realpathSync(os.tmpdir()));
    fs.rmSync(root, { recursive: true, force: true });
  });
  running = runLocalCommand(
    process.execPath,
    [
      '-e',
      "const fs=require('node:fs');fs.writeSync(1,'before cancellation\\n');fs.writeSync(2,'stderr before cancellation\\n');fs.writeFileSync(process.argv[1],'ready');setInterval(()=>{},1000)",
      ready,
    ],
    { log, maxOutputBytes: 4096, signal: controller.signal, allowFailure: true },
  );
  const rejected = assert.rejects(running, (error) => error === reason);
  const end = Date.now() + 8000;
  while (!fs.existsSync(ready)) {
    assert.ok(Date.now() < end, 'Child did not become ready');
    await delay(10);
  }
  controller.abort(reason);
  await rejected;
  // test-style: fixture-read: this log is generated by the owned command above.
  const output = fs.readFileSync(log, 'utf8');
  assert.match(output, /before cancellation/);
  assert.match(output, /stderr before cancellation/);
});
