import assert from 'node:assert/strict';
import test from 'node:test';
import {
  collectLocalFixtureDiagnostics,
  throwFixtureErrors,
  onceFixtureCleanup,
} from './local-fixture-diagnostics.mjs';

const ownerId = '12345678-1234-1234-1234-123456789abc';
const ownerLabel = 'com.rivet.local-transition.run';
const container = { id: 'a'.repeat(64), role: 'postgres', image: 'sha256:' + 'b'.repeat(64) };

test('diagnostics keep operational state without SQL, row contents or credentials', async () => {
  const commands = [];
  const report = await collectLocalFixtureDiagnostics({
    containers: [container],
    ownerLabel,
    ownerId,
    run: async (args, ms) => {
      commands.push(args);
      assert.ok(ms > 0 && ms <= 2000);
      let stdout = '';
      if (args[0] === 'inspect')
        stdout = [container.id, container.image, ownerId, { Running: true, ExitCode: 0, OOMKilled: false }]
          .map((value) => JSON.stringify(value))
          .join('\n');
      if (args[0] === 'logs')
        stdout =
          'LOG: checkpoint complete: wrote 10 buffers\nERROR: secret row contents\nSTATEMENT: INSERT private password\n';
      if (args[0] === 'exec')
        stdout = JSON.stringify({
          writerDatabaseExists: true,
          waits: [{ state: 'active', wait_event_type: 'IO', wait_event: 'DataFileWrite', count: 1 }],
        });
      return { exitCode: 0, stdout, stderr: '' };
    },
  });
  assert.equal(report.errors.length, 0);
  assert.equal(report.containers[0].postgres.writerDatabaseExists, true);
  assert.match(report.containers[0].operationalLog, /checkpoint complete/);
  assert.doesNotMatch(JSON.stringify(report), /secret row|INSERT private|password/);
  assert.deepEqual(
    commands.map((args) => args[0]),
    ['inspect', 'exec', 'logs'],
  );
});

test('foreign fixture identity blocks logs and database access', async () => {
  const commands = [];
  const report = await collectLocalFixtureDiagnostics({
    containers: [container],
    ownerLabel,
    ownerId,
    run: async (args) => {
      commands.push(args);
      return {
        exitCode: 0,
        stdout: [container.id, container.image, 'other-owner', {}].map((value) => JSON.stringify(value)).join('\n'),
        stderr: '',
      };
    },
  });
  assert.equal(report.containers.length, 0);
  assert.equal(report.errors[0].stage, 'identity');
  assert.deepEqual(
    commands.map((args) => args[0]),
    ['inspect'],
  );
});

test('diagnostics stop before spending the cleanup reserve', async () => {
  let now = 0,
    calls = 0;
  const report = await collectLocalFixtureDiagnostics({
    containers: [container],
    ownerLabel,
    ownerId,
    now: () => now,
    remaining: () => 16000 - now,
    run: async (_args, ms) => {
      calls++;
      assert.equal(ms, 1000);
      now = 1000;
      throw Object.assign(Error('read stalled'), { code: 'DIAGNOSTIC_DEADLINE' });
    },
  });
  assert.equal(calls, 1);
  assert.equal(report.truncated, true);
  assert.equal(16000 - now, 15000);
});

test('original error survives diagnostic and cleanup failures', () => {
  const original = Error('original failure'),
    evidence = Error('evidence failed'),
    cleanup = Error('cleanup failed');
  assert.throws(
    () => throwFixtureErrors(original, [evidence, cleanup], 'Fixture failed'),
    (error) => {
      assert.deepEqual(error.errors, [original, evidence, cleanup]);
      assert.equal(error.cause, original);
      return true;
    },
  );
  assert.throws(
    () => throwFixtureErrors(original, [], 'Fixture failed'),
    (error) => error === original,
  );
  assert.doesNotThrow(() => throwFixtureErrors(undefined, [], 'Fixture failed'));
});

for (const failingCommand of ['exec', 'logs'])
  test(`a failed ${failingCommand} diagnostic preserves other available evidence`, async () => {
    const commands = [];
    const report = await collectLocalFixtureDiagnostics({
      containers: [container],
      ownerLabel,
      ownerId,
      run: async (args) => {
        commands.push(args[0]);
        if (args[0] === failingCommand) throw Error('diagnostic failed');
        const stdout =
          args[0] === 'inspect'
            ? [container.id, container.image, ownerId, { Running: true }].map((v) => JSON.stringify(v)).join('\n')
            : args[0] === 'exec'
              ? '{"writerDatabaseExists":true,"waits":[]}'
              : 'LOG: checkpoint complete';
        return { exitCode: 0, stdout, stderr: '' };
      },
    });
    assert.deepEqual(commands, ['inspect', 'exec', 'logs']);
    assert.equal(report.errors.length, 1);
    if (failingCommand === 'exec') assert.match(report.containers[0].operationalLog, /checkpoint complete/);
    else assert.equal(report.containers[0].postgres.writerDatabaseExists, true);
  });

test('concurrent and later cleanup callers share one failed removal attempt', async () => {
  const failure = Error('removal reply unknown');
  let attempts = 0;
  const cleanup = onceFixtureCleanup(async () => {
    attempts++;
    throw failure;
  });
  const first = cleanup();
  assert.equal(cleanup(), first);
  await assert.rejects(first, (error) => error === failure);
  assert.equal(cleanup(), first);
  await assert.rejects(cleanup(), (error) => error === failure);
  assert.equal(attempts, 1);
});

for (const [failure, code] of [
  [Error('Owned release process-tree shutdown is unconfirmed.'), 'DIAGNOSTIC_PROCESS_TREE'],
  [Error('Native command deadline exceeded before success acknowledgement.'), 'DIAGNOSTIC_COMMAND_TIMEOUT'],
  [new DOMException('secret native command stderr', 'TimeoutError'), 'DIAGNOSTIC_COMMAND_TIMEOUT'],
])
  test(`diagnostics preserve the fixed ${code} reason without command contents`, async () => {
    const report = await collectLocalFixtureDiagnostics({
      containers: [container],
      ownerLabel,
      ownerId,
      run: async () => {
        throw failure;
      },
    });
    assert.equal(report.errors[0].code, code);
    assert.equal(report.truncated, false);
    assert.doesNotMatch(JSON.stringify(report), /secret native command/);
  });

test('diagnostic command exit retains the exit code and attempts the independent log read', async () => {
  const commands = [];
  const report = await collectLocalFixtureDiagnostics({
    containers: [container],
    ownerLabel,
    ownerId,
    run: async (args) => {
      commands.push(args[0]);
      if (args[0] === 'inspect')
        return {
          exitCode: 0,
          stderr: '',
          stdout: [container.id, container.image, ownerId, { Running: true }].map((v) => JSON.stringify(v)).join('\n'),
        };
      if (args[0] === 'exec') return { exitCode: 2, stdout: '', stderr: 'secret SQL' };
      return { exitCode: 0, stdout: 'LOG: database system is starting up', stderr: '' };
    },
  });
  assert.deepEqual(commands, ['inspect', 'exec', 'logs']);
  assert.equal(report.errors[0].code, 'DIAGNOSTIC_COMMAND_EXIT');
  assert.equal(report.errors[0].exitCode, 2);
  assert.match(report.containers[0].operationalLog, /database system is starting up/);
  assert.doesNotMatch(JSON.stringify(report), /secret SQL/);
});

test('a per-command timeout leaves the remaining diagnostic allowance available for logs', async () => {
  let now = 0;
  const commands = [];
  const report = await collectLocalFixtureDiagnostics({
    containers: [container],
    ownerLabel,
    ownerId,
    now: () => now,
    run: async (args) => {
      commands.push(args[0]);
      if (args[0] === 'inspect')
        return {
          exitCode: 0,
          stderr: '',
          stdout: [container.id, container.image, ownerId, { Running: true }].map((v) => JSON.stringify(v)).join('\n'),
        };
      if (args[0] === 'exec') {
        now = 2000;
        throw Object.assign(Error('timeout'), { name: 'TimeoutError' });
      }
      return { exitCode: 0, stdout: 'LOG: database system is starting up', stderr: '' };
    },
  });
  assert.deepEqual(commands, ['inspect', 'exec', 'logs']);
  assert.equal(report.errors[0].code, 'DIAGNOSTIC_COMMAND_TIMEOUT');
  assert.equal(report.truncated, false);
  assert.match(report.containers[0].operationalLog, /database system is starting up/);
});

test('a late identity reply cannot authorize diagnostics even when the total window remains open', async () => {
  let now = 0;
  const commands = [];
  const report = await collectLocalFixtureDiagnostics({
    containers: [container],
    ownerLabel,
    ownerId,
    now: () => now,
    run: async (args, ms) => {
      commands.push(args[0]);
      now += ms;
      return {
        exitCode: 0,
        stderr: '',
        stdout: [container.id, container.image, ownerId, { Running: true }]
          .map((value) => JSON.stringify(value))
          .join('\n'),
      };
    },
  });
  assert.deepEqual(commands, ['inspect']);
  assert.equal(report.containers.length, 0);
  assert.equal(report.errors[0].code, 'DIAGNOSTIC_COMMAND_TIMEOUT');
  assert.equal(report.truncated, false);
});

test('diagnostics stop when an in-flight read consumes the reserved cleanup allowance', async () => {
  let available = 20000;
  const report = await collectLocalFixtureDiagnostics({
    containers: [container],
    ownerLabel,
    ownerId,
    now: () => 0,
    remaining: () => available,
    run: async () => {
      available = 15000;
      return {
        exitCode: 0,
        stderr: '',
        stdout: [container.id, container.image, ownerId, {}].map((value) => JSON.stringify(value)).join('\n'),
      };
    },
  });
  assert.equal(report.containers.length, 0);
  assert.equal(report.truncated, true);
  assert.equal(report.errors[0].code, 'DIAGNOSTIC_DEADLINE');
});

test('structured process failures retain safe timing while arbitrary error metadata is not published', async () => {
  for (const structured of [false, true]) {
    const error = Object.assign(Error('private message'), {
      name: 'private error name',
      code: structured ? 'RIVET_COMMAND_TREE_UNCONFIRMED' : 'private-code',
      commandTree: {
        confirmed: false,
        reason: 'process-stat-unreadable',
        allocatedMs: 2000,
        elapsedMs: 5,
        command: 'private command',
        processName: 'private process',
      },
    });
    const report = await collectLocalFixtureDiagnostics({
      containers: [container],
      ownerLabel,
      ownerId,
      run: async () => {
        throw error;
      },
    });
    assert.equal(report.errors[0].code, structured ? 'DIAGNOSTIC_PROCESS_TREE' : 'DIAGNOSTIC_FAILED');
    assert.deepEqual(report.errors[0].commandTree, {
      reason: 'process-stat-unreadable',
      allocatedMs: 2000,
      elapsedMs: 5,
    });
    assert.doesNotMatch(JSON.stringify(report), /private/);
  }
});
