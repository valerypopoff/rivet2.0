import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import net from 'node:net';
import { setTimeout as nativeDelay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

import { readOperatorChild } from './qualification-capacity-adapter.mjs';
import { createDeadline } from './qualification-capacity-wait.mjs';

const windows = process.platform === 'win32';
// The port is a real OS witness even when a test advances the operator timer.
const delay = nativeDelay;
async function fixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'rivet-staging-read-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const entry = pathToFileURL(join(cwd, 'read.cjs'));
  await writeFile(
    join(cwd, 'descendant.cjs'),
    [
      "const fs = require('node:fs');",
      "const server = require('node:net').createServer();",
      "server.listen(0, '127.0.0.1', () => fs.writeFileSync('ready.json', JSON.stringify(server.address().port)));",
    ].join('\n'),
  );
  await writeFile(
    entry,
    [
      "const assert = require('node:assert/strict');",
      "assert.equal(process.env.RIVET_OPERATOR_READ_CHILD, '1');",
      "if (process.argv[2] === 'success') { process.stdout.write(JSON.stringify({ok:true})); }",
      "else if (['budget','verify-closure','proposed-preflight','full-preflight'].includes(process.argv[2])) { process.stdout.write(JSON.stringify({ok:true,value:JSON.parse(process.env.RIVET_OPERATOR_READ_BUDGET ?? 'null')})); }",
      "else if (process.argv[2] === 'malformed') { process.stdout.write('sensitive-test-marker'); }",
      "else if (process.argv[2] === 'wrong-shape') { process.stdout.write(JSON.stringify({ok:'PRIVATE'})); }",
      "else if (process.argv[2] === 'oversized') { process.stdout.write(JSON.stringify('x'.repeat(2 * 1024 * 1024))); }",
      "else if (process.argv[2] === 'failed') { process.exitCode = 1; }",
      "else { require('node:child_process').spawn(process.execPath,['descendant.cjs'],{stdio:'ignore'}).unref(); setInterval(()=>{},1000); }",
    ].join('\n'),
  );
  return { cwd, entry };
}
async function waitFor(check, label) {
  const end = Date.now() + 12_000;
  do {
    const value = await check();
    if (value) return value;
    await delay(25);
  } while (Date.now() < end);
  throw Error(label);
}
const portOf = (cwd) =>
  waitFor(async () => {
    try {
      // test-style: fixture-read: The test child writes its ephemeral listening port into its temporary directory.
      return JSON.parse(await readFile(join(cwd, 'ready.json'), 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT' || error instanceof SyntaxError) return false;
      throw error;
    }
  }, 'Owned descendant was not started');
const portFree = (port) =>
  new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', (error) => (error.code === 'EADDRINUSE' ? resolve(false) : reject(error)));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
test('synchronous installed helpers need a kernel owner with a parent lifetime signal', { skip: windows }, async () => {
  const context = createDeadline({ cutoff: Date.now() + 1000 });
  try {
    await assert.rejects(
      readOperatorChild({ entry: import.meta.url, action: 'targets', cwd: process.cwd(), context }),
      /Windows job owner/,
    );
  } finally {
    context.dispose();
  }
});
test(
  'Windows owned reads return bounded JSON and do not echo malformed private output',
  { skip: !windows, timeout: 30000 },
  async (t) => {
    const args = await fixture(t);
    const context = createDeadline({ cutoff: Date.now() + 25000 });
    try {
      assert.deepEqual(await readOperatorChild({ ...args, action: 'success', context }), { ok: true });
      await assert.rejects(readOperatorChild({ ...args, action: 'malformed', context }), {
        code: 'OPERATOR_READ_RESPONSE',
      });
      await assert.rejects(readOperatorChild({ ...args, action: 'wrong-shape', context }), {
        code: 'OPERATOR_READ_RESPONSE',
      });
      await assert.rejects(readOperatorChild({ ...args, action: 'oversized', context }), {
        code: 'OPERATOR_READ_OUTPUT_LIMIT',
      });
      await assert.rejects(readOperatorChild({ ...args, action: 'failed', context }), {
        code: 'OPERATOR_READ_UNSETTLED',
      });
    } finally {
      context.dispose();
    }
  },
);
for (const exhausted of [false, true])
  test(
    'Windows cancellation ' +
      (exhausted
        ? 'reports unconfirmed settlement when no time remains'
        : 'confirms the descendant exited before returning'),
    { skip: !windows, timeout: 30000 },
    async (t) => {
      const args = await fixture(t);
      const cancel = new AbortController();
      const parent = createDeadline({ cutoff: Date.now() + 22000, signal: cancel.signal });
      const context = { ...parent, remaining: () => (exhausted && cancel.signal.aborted ? 0 : parent.remaining()) };
      const read = readOperatorChild({ ...args, action: 'hang', context });
      const outcome = read.then(
        () => null,
        (error) => error,
      );
      try {
        const port = await portOf(args.cwd);
        assert.equal(await portFree(port), false);
        cancel.abort();
        const failure = await outcome;
        if (exhausted) {
          assert.equal(failure.code, 'OPERATOR_READ_UNSETTLED');
          await waitFor(() => portFree(port), 'Forced job owner exit did not release descendant');
        } else {
          assert.equal(failure.code, 'OPERATOR_READ_CANCELLED');
          assert.equal(await portFree(port), true);
        }
      } finally {
        cancel.abort();
        await outcome;
        parent.dispose();
      }
    },
  );

test(
  'abrupt operator exit closes the Windows lifetime pipe and terminates its helper descendants',
  { skip: !windows, timeout: 35000 },
  async (t) => {
    const { cwd, entry } = await fixture(t);
    const operatorURL = new URL('./qualification-capacity-adapter.mjs', import.meta.url).href;
    const clockURL = new URL('./qualification-capacity-wait.mjs', import.meta.url).href;
    const wrapper = join(cwd, 'operator.mjs');
    await writeFile(
      wrapper,
      [
        'import {readOperatorChild} from ' + JSON.stringify(operatorURL) + ';',
        'import {createDeadline} from ' + JSON.stringify(clockURL) + ';',
        'const context=createDeadline({cutoff:Date.now()+25000});',
        'try { await readOperatorChild({entry:' +
          JSON.stringify(entry.href) +
          ",action:'hang',cwd:process.cwd(),context}); } finally { context.dispose(); }",
      ].join('\n'),
    );
    const operator = spawn(process.execPath, [wrapper], { cwd, windowsHide: true, stdio: 'ignore' });
    const closed = once(operator, 'close');
    try {
      const port = await portOf(cwd);
      assert.ok(operator.kill('SIGKILL'));
      await closed;
      await waitFor(() => portFree(port), 'Orphaned read helper descendant survived operator exit');
    } finally {
      if (operator.exitCode === null && operator.signalCode === null) operator.kill('SIGKILL');
      await closed;
    }
  },
);

test(
  'a hung Windows read reserves shutdown time inside its own deadline',
  { skip: !windows, timeout: 22000 },
  async (t) => {
    const args = await fixture(t);
    let elapsed = 0;
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const context = createDeadline({
      durationMs: 15_000,
      now: () => elapsed,
      monotonic: () => elapsed,
      signal: t.signal,
    });
    const failure = readOperatorChild({ ...args, action: 'hang', context }).then(
      () => null,
      (error) => error,
    );
    try {
      const port = await portOf(args.cwd);
      assert.equal(await portFree(port), false);
      // Leave the two-second settlement reserve. The child and its exit proof
      // run on the OS clock; only the wait for the operator's stop timer is virtual.
      elapsed = 13_000;
      t.mock.timers.tick(elapsed);
      t.mock.timers.reset();
      const error = await failure;
      assert.equal(error?.code, 'OPERATOR_READ_DEADLINE');
      assert.equal(error?.admissionPhase, 'hang');
      context.check();
      assert.equal(await portFree(port), true);
    } finally {
      t.mock.timers.reset();
      context.dispose();
      await failure;
    }
  },
);

test(
  'an owned reader inherits a bounded allowance rather than a fresh five-minute clock',
  { skip: !windows, timeout: 12000 },
  async (t) => {
    const args = await fixture(t);
    const context = createDeadline({ durationMs: 10000.5 });
    try {
      const reply = await readOperatorChild({ ...args, action: 'budget', context });
      assert.equal(reply.value?.version, 1);
      assert.ok(Number.isSafeInteger(reply.value.cutoff));
      assert.ok(reply.value.cutoff < context.cutoff);
      assert.ok(reply.value.remainingMs > 0 && reply.value.remainingMs < 10000);
    } finally {
      context.dispose();
    }
  },
);

test(
  'approved full preflight is capped at ninety seconds even with a longer activation window',
  { skip: !windows, timeout: 12000 },
  async (t) => {
    const args = await fixture(t);
    const context = createDeadline({ durationMs: 180000 });
    try {
      for (const action of ['verify-closure', 'proposed-preflight', 'full-preflight']) {
        const reply = await readOperatorChild({ ...args, action, context });
        assert.ok(reply.value.remainingMs > 0 && reply.value.remainingMs < 90000);
        assert.ok(reply.value.cutoff <= Date.now() + 90000);
      }
    } finally {
      context.dispose();
    }
  },
);
