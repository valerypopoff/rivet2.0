import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { setImmediate as nextTurn } from 'node:timers/promises';
import test from 'node:test';
import { createManagedGateCommand } from './lib/managed-gate-command.mjs';
import { inspectLinuxProcessGroup, settleOwnedCommandTree, stopOwnedCommandTree } from './lib/owned-command-tree.mjs';

function commandFixture({ now, onSpawn = () => {}, settleCommandTree, exitCode = 0 }) {
  let starts = 0;
  const run = createManagedGateCommand({
    platform: 'linux',
    now,
    settleCommandTree,
    signalProcess: () => true,
    spawnProcess: () => {
      starts++;
      const child = Object.assign(new EventEmitter(), {
        pid: 77,
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        kill: () => true,
      });
      onSpawn(child);
      queueMicrotask(() => {
        child.emit('exit', exitCode);
        child.emit('close', exitCode);
      });
      return child;
    },
  });
  return { run, starts: () => starts };
}

for (const confirmed of [true, false])
  test(`output options cannot change ${confirmed ? 'confirmed' : 'unconfirmed'} process ownership`, async () => {
    for (const output of [
      { capture: false },
      { capture: true },
      { maxOutputBytes: 1024 },
      { capture: true, maxOutputBytes: 1024, onOutput() {} },
    ]) {
      let settled = 0;
      const f = commandFixture({
        now: () => 10000,
        settleCommandTree: async () => {
          settled++;
          return confirmed;
        },
      });
      const running = f.run('owned-fixture', [], output);
      if (confirmed) assert.equal((await running).exitCode, 0);
      else await assert.rejects(running, { code: 'RIVET_COMMAND_TREE_UNCONFIRMED' });
      assert.equal(settled, 1);
      assert.equal(f.starts(), 1);
    }
  });

test('invalid ownership and behavior switches fail before starting a process', async () => {
  const f = commandFixture({ now: () => 10000, settleCommandTree: async () => true });
  for (const options of [
    { settleTree: false },
    { settleTree: 'true' },
    { settleTree: null },
    { retainOnFailure: 'false' },
    { allowFailure: 'false' },
    { capture: 'false' },
  ])
    await assert.rejects(f.run('must-not-start', [], options), TypeError);
  assert.equal(f.starts(), 0);
  assert.equal((await f.run('owned-fixture', [], { settleTree: true })).exitCode, 0);
});

test('a journaled nonzero exit retains its observer without reporting successful cleanup', async () => {
  let settled = 0;
  const f = commandFixture({
    now: () => 10000,
    exitCode: 17,
    settleCommandTree: async () => {
      settled++;
      return true;
    },
  });
  await assert.rejects(f.run('owned-fixture', [], { retainOnFailure: true }), /exit code 17/);
  assert.equal(settled, 0);
  assert.equal(f.starts(), 1);
});

for (const reason of ['cancellation', 'overflow'])
  test(`retained-observer policy cannot suppress ${reason} cleanup`, async () => {
    let settled = 0;
    const controller = new AbortController();
    const original = Object.freeze(Error('original cancellation'));
    const f = commandFixture({
      now: () => 10000,
      exitCode: 17,
      onSpawn: (child) => {
        if (reason === 'cancellation') controller.abort(original);
        else queueMicrotask(() => child.stdout.emit('data', Buffer.alloc(65)));
      },
      settleCommandTree: async () => {
        settled++;
        return true;
      },
    });
    await assert.rejects(
      f.run('owned-fixture', [], { retainOnFailure: true, signal: controller.signal, maxOutputBytes: 64 }),
      reason === 'cancellation' ? (error) => error === original : { code: 'RIVET_COMMAND_OUTPUT_LIMIT' },
    );
    assert.equal(settled, 1);
    assert.equal(f.starts(), 1);
  });

for (const reason of ['output observer', 'child error', 'signal exit', 'late exit'])
  test(`retained-observer policy cannot suppress ${reason} cleanup`, async () => {
    let now = 10000,
      settled = 0;
    const original = Object.freeze(Error(`original ${reason}`));
    const f = commandFixture({
      now: () => now,
      exitCode: reason === 'signal exit' ? null : 17,
      onSpawn: (child) => {
        queueMicrotask(() => {
          if (reason === 'output observer') child.stdout.emit('data', Buffer.from('ready'));
          if (reason === 'child error') child.emit('error', original);
          if (reason === 'late exit') now += 1000;
        });
      },
      settleCommandTree: async () => {
        settled++;
        return true;
      },
    });
    await assert.rejects(
      f.run('owned-fixture', [], {
        retainOnFailure: true,
        maxOutputBytes: 64,
        timeoutMs: 1000,
        onOutput() {
          throw original;
        },
      }),
      reason === 'late exit'
        ? /deadline exceeded/
        : reason === 'signal exit'
          ? /exit code 1/
          : (error) => error === original,
    );
    assert.equal(settled, 1);
    assert.equal(f.starts(), 1);
  });

test('a short kill delay does not shorten settlement, which stays within the original command deadline', async () => {
  for (const [timeoutMs, elapsed, expected] of [
    [10000, 100, 5000],
    [1200, 250, 950],
  ]) {
    let now = 10000;
    const budgets = [];
    const f = commandFixture({
      now: () => now,
      onSpawn: () => {
        now += elapsed;
      },
      settleCommandTree: async (child, ms, options) => {
        const { deadline, onDiagnostic } = options;
        assert.equal(ms, 5000);
        assert.equal(deadline, 10000 + timeoutMs);
        return settleOwnedCommandTree(child, ms, {
          ...options,
          inspectLinuxGroup: async () => true,
          onDiagnostic: (value) => {
            budgets.push(value.allocatedMs);
            onDiagnostic(value);
          },
        });
      },
    });
    await f.run('owned-fixture', [], { timeoutMs, killAfterMs: 100, maxOutputBytes: 1024 });
    assert.deepEqual(budgets, [expected]);
    assert.equal(f.starts(), 1);
  }
});

test('an expired command cannot acquire a fresh settlement allowance or accept late success', async () => {
  let now = 10000;
  const budgets = [];
  const f = commandFixture({
    now: () => now,
    onSpawn: () => {
      now += 1000;
    },
    settleCommandTree: async (child, ms, options) => {
      return settleOwnedCommandTree(child, ms, {
        ...options,
        inspectLinuxGroup: async () => assert.fail('Expired command must not observe'),
        onDiagnostic: (value) => {
          budgets.push(value.allocatedMs);
          options.onDiagnostic(value);
        },
      });
    },
  });
  await assert.rejects(f.run('owned-fixture', [], { timeoutMs: 1000, maxOutputBytes: 1024 }), /deadline exceeded/);
  assert.deepEqual(budgets, [0]);
});

test('unconfirmed settlement rejects a zero-exit command even when nonzero exits are allowed', async () => {
  let observed;
  const diagnostic = Object.freeze({
    confirmed: false,
    platform: 'linux',
    allocatedMs: 5000,
    elapsedMs: 50,
    reason: 'process-stat-unreadable',
    lastObservation: 'process-stat-unreadable',
    errorCode: 'EACCES',
  });
  const f = commandFixture({
    now: () => 10000,
    settleCommandTree: async (_child, _ms, { onDiagnostic }) => {
      onDiagnostic(diagnostic);
      return false;
    },
  });
  await assert.rejects(
    f.run('private-command', ['private-argument'], {
      allowFailure: true,
      maxOutputBytes: 1024,
      onSettlement: (value) => {
        observed = value;
      },
    }),
    (error) => {
      assert.equal(error.code, 'RIVET_COMMAND_TREE_UNCONFIRMED');
      assert.equal(error.commandTree, diagnostic);
      assert.equal(observed, diagnostic);
      assert.doesNotMatch(JSON.stringify(error), /private-command|private-argument/);
      return true;
    },
  );
});

test('settlement context preserves an immutable primary cancellation reason', async () => {
  let observed;
  const controller = new AbortController();
  const primary = Object.freeze(Error('original cancellation'));
  const diagnostic = Object.freeze({
    confirmed: false,
    platform: 'linux',
    allocatedMs: 5000,
    elapsedMs: 5000,
    reason: 'settlement-timeout',
    lastObservation: 'live-group',
  });
  const f = commandFixture({
    now: () => 10000,
    onSpawn: () => controller.abort(primary),
    settleCommandTree: async (_child, _ms, { onDiagnostic }) => {
      onDiagnostic(diagnostic);
      return false;
    },
  });
  await assert.rejects(
    f.run('owned-fixture', [], {
      signal: controller.signal,
      maxOutputBytes: 1024,
      onSettlement: (value) => {
        observed = value;
      },
    }),
    (error) => {
      assert.equal(error, primary);
      assert.equal(observed, diagnostic);
      assert.equal(Object.hasOwn(error, 'commandTree'), false);
      return true;
    },
  );
});

test('invalid kill delays fail before a native process is started', async () => {
  const f = commandFixture({ now: () => 10000, settleCommandTree: async () => true });
  for (const killAfterMs of [-1, 0.5, NaN, Infinity, 2147483648])
    await assert.rejects(f.run('must-not-start', [], { killAfterMs }), /kill delay is invalid/);
  assert.equal(f.starts(), 0);
});

test('a later child error cannot replace the first output or observer failure', async () => {
  for (const mode of ['overflow', 'observer']) {
    const original = Error('first observer failure');
    const f = commandFixture({
      now: () => 10000,
      settleCommandTree: async () => true,
      onSpawn: (child) =>
        queueMicrotask(() => {
          child.stdout.emit('data', Buffer.from('x'.repeat(65)));
          child.emit('error', Error('later child error'));
        }),
    });
    await assert.rejects(
      f.run('owned-fixture', [], {
        maxOutputBytes: mode === 'overflow' ? 64 : 128,
        ...(mode === 'observer'
          ? {
              onOutput: () => {
                throw original;
              },
            }
          : {}),
      }),
      (error) => {
        if (mode === 'overflow') assert.equal(error.code, 'RIVET_COMMAND_OUTPUT_LIMIT');
        else assert.equal(error, original);
        return true;
      },
    );
  }
});

test('direct process-tree consumers cannot accept observations after their deadline', async () => {
  let expired = false;
  const stopped = await stopOwnedCommandTree(
    { pid: 77 },
    {
      platform: 'linux',
      signalProcess: () => true,
      spawnProcess: () => assert.fail('Linux uses procfs'),
      onHelper: () => {},
      isSettled: () => expired,
      inspectLinuxGroup: async () => {
        expired = true;
        return true;
      },
    },
  );
  assert.equal(stopped, false);
});

test('an absent owned group needs no process-table scan, while signal errors remain failures', async () => {
  for (const code of ['ESRCH', 'EPERM']) {
    let diagnostic,
      kills = 0;
    const confirmed = await settleOwnedCommandTree({ pid: 77 }, 1000, {
      platform: 'linux',
      now: () => 10000,
      signalProcess: (group, signal) => {
        assert.equal(group, -77);
        assert.equal(signal, 'SIGKILL');
        kills++;
        throw Object.assign(Error('private-signal-error'), { code });
      },
      inspectLinuxGroup: async () => assert.fail('Neither absence nor a denied signal permits a scan'),
      onDiagnostic: (value) => {
        diagnostic = value;
      },
    });
    assert.equal(confirmed, code === 'ESRCH');
    assert.equal(kills, 1);
    assert.equal(diagnostic.lastObservation, code === 'ESRCH' ? 'group-absent' : 'signal-failed');
    assert.doesNotMatch(JSON.stringify(diagnostic), /private-signal-error/);
  }
});

test('fractional clocks preserve standalone integer budgets and floor only remaining external time', async () => {
  const started = 2500.006;
  for (const deadline of [undefined, started + 2000]) {
    let diagnostic;
    assert.equal(
      await settleOwnedCommandTree({ pid: 77 }, 2000, {
        platform: 'linux',
        now: () => started,
        deadline,
        signalProcess: () => true,
        inspectLinuxGroup: async () => true,
        onDiagnostic: (value) => {
          diagnostic = value;
        },
      }),
      true,
    );
    assert.equal(diagnostic.allocatedMs, deadline === undefined ? 2000 : 1999);
  }
});

test('settlement reporting cannot replace a nonzero command exit and fails a successful command when reporting throws', async () => {
  for (const exitCode of [0, 7]) {
    for (const thrown of [Error('observer failed'), undefined]) {
      const f = commandFixture({
        now: () => 10000,
        exitCode,
        settleCommandTree: async (_child, _ms, { onDiagnostic }) => {
          onDiagnostic({ confirmed: true, reason: 'settled', lastObservation: 'group-absent' });
          return true;
        },
      });
      await assert.rejects(
        f.run('owned-fixture', [], {
          maxOutputBytes: 1024,
          onSettlement: () => {
            throw thrown;
          },
        }),
        (error) => {
          if (exitCode !== 0) assert.match(error.message, /exit code 7/);
          else if (thrown) assert.equal(error, thrown);
          else assert.match(error.message, /settlement observer failed/);
          return true;
        },
      );
    }
  }
});

test('a held Linux inspection can pass beyond 100 ms within its independent settlement budget', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 10000,
    diagnostic,
    completed = false;
  const release = Promise.withResolvers();
  const settling = settleOwnedCommandTree({ pid: 77 }, 5000, {
    platform: 'linux',
    now: () => now,
    signalProcess: () => true,
    inspectLinuxGroup: async () => {
      await release.promise;
      return true;
    },
    onDiagnostic: (value) => {
      diagnostic = value;
    },
  }).then((result) => {
    completed = true;
    return result;
  });
  try {
    now += 150;
    t.mock.timers.tick(150);
    await nextTurn();
    assert.equal(completed, false);
  } finally {
    release.resolve();
    await settling;
  }
  assert.equal(await settling, true);
  assert.equal(diagnostic.reason, 'settled');
  assert.equal(diagnostic.allocatedMs, 5000);
  assert.equal(diagnostic.elapsedMs, 150);
});

test('a hung Linux inspection times out once and a late reply cannot revise its diagnostic', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const release = Promise.withResolvers();
  let now = 10000;
  const diagnostics = [];
  const settling = settleOwnedCommandTree({ pid: 77 }, 1000, {
    platform: 'linux',
    now: () => now,
    signalProcess: () => true,
    inspectLinuxGroup: async (_group, { onObservation }) => {
      onObservation({ reason: 'process-table-scan' });
      await release.promise;
      onObservation({ reason: 'group-stopped' });
      return true;
    },
    onDiagnostic: (value) => diagnostics.push(value),
  });
  try {
    now += 1000;
    t.mock.timers.tick(1000);
    assert.equal(await settling, false);
    assert.equal(diagnostics.length, 1);
    assert.equal(diagnostics[0].reason, 'settlement-timeout');
    assert.equal(diagnostics[0].lastObservation, 'process-table-scan');
  } finally {
    release.resolve();
    await settling;
  }
  await nextTurn();
  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0].confirmed, false);
  assert.equal(diagnostics[0].lastObservation, 'process-table-scan');
});

test('a failed settlement observer cannot convert failure to success or replace cancellation', async () => {
  for (const cancel of [false, true]) {
    const controller = new AbortController();
    const primary = Error('original cancellation');
    const observerFailure = Error('observer failed');
    const f = commandFixture({
      now: () => 10000,
      onSpawn: () => {
        if (cancel) controller.abort(primary);
      },
      settleCommandTree: async (_child, _ms, { onDiagnostic }) => {
        onDiagnostic({ confirmed: false, reason: 'settlement-timeout', lastObservation: 'live-group' });
        return false;
      },
    });
    await assert.rejects(
      f.run('owned-fixture', [], {
        signal: controller.signal,
        maxOutputBytes: 1024,
        onSettlement: () => {
          throw observerFailure;
        },
      }),
      (error) => {
        if (cancel) assert.equal(error, primary);
        else assert.equal(error.code, 'RIVET_COMMAND_TREE_UNCONFIRMED');
        return true;
      },
    );
  }
});

test('Linux settlement refuses late inspection success even before the timeout callback runs', async () => {
  let now = 10000,
    diagnostic,
    kills = 0;
  assert.equal(
    await settleOwnedCommandTree({ pid: 77 }, 1000, {
      platform: 'linux',
      now: () => now,
      signalProcess: () => {
        kills++;
        return true;
      },
      inspectLinuxGroup: async () => {
        now += 1001;
        return true;
      },
      onDiagnostic: (value) => {
        diagnostic = value;
      },
    }),
    false,
  );
  assert.equal(kills, 1);
  assert.equal(diagnostic.reason, 'settlement-timeout');
});

test('zero remaining settlement time still kills the owned group but performs no observation', async () => {
  let kills = 0,
    diagnostic;
  assert.equal(
    await settleOwnedCommandTree({ pid: 77 }, 0, {
      platform: 'linux',
      signalProcess: () => {
        kills++;
        return true;
      },
      inspectLinuxGroup: async () => assert.fail('Expired proof must not start'),
      onDiagnostic: (value) => {
        diagnostic = value;
      },
    }),
    false,
  );
  assert.equal(kills, 1);
  assert.equal(diagnostic.reason, 'settlement-timeout');
});

test('settlement clamps again to the absolute command deadline instead of restarting a stale allowance', async () => {
  let now = 10050,
    diagnostic;
  assert.equal(
    await settleOwnedCommandTree({ pid: 77 }, 1000, {
      platform: 'linux',
      deadline: 10100,
      now: () => now,
      signalProcess: () => true,
      inspectLinuxGroup: async () => {
        now = 10101;
        return true;
      },
      onDiagnostic: (value) => {
        diagnostic = value;
      },
    }),
    false,
  );
  assert.equal(diagnostic.allocatedMs, 50);
  assert.equal(diagnostic.reason, 'settlement-timeout');
});

test('concurrent commands keep separate diagnostics when they share one immutable cancellation reason', async () => {
  const controller = new AbortController();
  const primary = Object.freeze(Error('shared cancellation'));
  const observed = [];
  const expected = ['live-group', 'process-stat-unreadable'];
  await Promise.all(
    expected.map((reason, index) => {
      const f = commandFixture({
        now: () => 10000,
        onSpawn: () => queueMicrotask(() => controller.abort(primary)),
        settleCommandTree: async (_child, _ms, { onDiagnostic }) => {
          onDiagnostic(
            Object.freeze({
              confirmed: false,
              platform: 'linux',
              allocatedMs: 5000,
              elapsedMs: 1,
              reason,
              lastObservation: reason,
            }),
          );
          return false;
        },
      });
      return assert.rejects(
        f.run('owned-fixture', [], {
          signal: controller.signal,
          maxOutputBytes: 1024,
          onSettlement: (value) => {
            observed[index] = value.reason;
          },
        }),
        (error) => error === primary,
      );
    }),
  );
  assert.deepEqual(observed, expected);
  assert.equal(Object.hasOwn(primary, 'commandTree'), false);
});

test('Linux diagnostics distinguish live, unreadable and malformed process evidence without exposing its contents', async () => {
  for (const kind of ['live', 'unreadable', 'malformed', 'list', 'signal']) {
    let now = 10000,
      diagnostic;
    const result = await settleOwnedCommandTree({ pid: 77 }, 1000, {
      platform: 'linux',
      now: () => now,
      signalProcess: () => {
        if (kind === 'signal') throw Object.assign(Error('private-signal'), { code: 'EPERM' });
        return true;
      },
      inspectLinuxGroup: (group, options) =>
        inspectLinuxProcessGroup(group, {
          ...options,
          list: async () => {
            if (kind === 'list') throw Object.assign(Error('private-list'), { code: 'EACCES' });
            return ['12'];
          },
          read: async () => {
            if (kind === 'unreadable') throw Object.assign(Error('private-read'), { code: 'EACCES' });
            if (kind === 'malformed') return 'private-malformed-stat';
            now += 1001;
            return `12 (private-process-name) S 1 77 ${'0 '.repeat(18)}`;
          },
        }),
      onDiagnostic: (value) => {
        diagnostic = value;
      },
    });
    assert.equal(result, false);
    assert.equal(
      diagnostic.reason,
      {
        live: 'settlement-timeout',
        unreadable: 'process-stat-unreadable',
        malformed: 'process-stat-malformed',
        list: 'process-list-unreadable',
        signal: 'signal-failed',
      }[kind],
    );
    if (kind === 'live') assert.equal(diagnostic.lastObservation, 'live-group');
    assert.doesNotMatch(JSON.stringify(diagnostic), /private-/);
  }
});
