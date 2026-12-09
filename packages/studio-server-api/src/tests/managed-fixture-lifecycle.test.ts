import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { EventEmitter, getEventListeners } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { setImmediate as nextTurn } from 'node:timers/promises';
import test from 'node:test';
import { startManagedHistoryStorage } from './helpers/managed-history-storage.js';
import {
  createManagedWorkflowSuiteHarness,
  type ManagedFixtureRuntime,
  type ManagedSuiteOptions,
} from './helpers/managed-workflow-suite-harness.js';
import { startAsyncWorkflowProcess } from './helpers/workflow-async-process.js';
import { createDeferred } from './helpers/managed-backend-harness.js';
import { managedFixtureRuntime } from './helpers/managed-fixture-runtime.js';
// test-style: fixture-read: Stat only the temporary roots reported by these owned fixtures.

const imageId = 'sha256:' + 'a'.repeat(64);
const containerId = 'b'.repeat(64);

function lostLaunch({ hiddenReads = 0, foreign = false, absent = false } = {}) {
  const original = Error('Docker launch acknowledgement was lost');
  let object: any;
  let launches = 0,
    removals = 0,
    reads = 0;
  const run = async (_program: string, args: string[]) => {
    const result = (exitCode: number, stdout = '', stderr = '') => ({ exitCode, stdout, stderr });
    if (args[0] === 'image') return result(0, JSON.stringify([{ Id: imageId }]));
    if (args[0] === 'run') {
      launches++;
      const label = args[args.indexOf('--label') + 1].split('=');
      object = {
        Id: containerId,
        Name: '/' + args[args.indexOf('--name') + 1],
        Image: imageId,
        Config: { Labels: { [label[0]]: foreign ? 'another-owner' : label[1] } },
        State: { Running: true, ExitCode: 0, OOMKilled: false },
      };
      throw original;
    }
    if (args[0] === 'inspect') {
      reads++;
      if (!object || absent || reads <= hiddenReads) return result(1, '', 'Error: No such object');
      if (args.includes('--format')) {
        const label = Object.keys(object.Config.Labels)[0];
        return result(
          0,
          [object.Id, object.Image, object.Config.Labels[label], object.State]
            .map((value) => JSON.stringify(value))
            .join('\n'),
        );
      }
      return result(0, JSON.stringify([object]));
    }
    if (args[0] === 'rm') {
      assert.equal(args.at(-1), containerId);
      removals++;
      object = undefined;
      return result(0, containerId);
    }
    if (args[0] === 'logs') return result(0);
    if (args[0] === 'exec') return result(0, '{"writerDatabaseExists":false,"waits":[]}');
    assert.fail(`Unexpected fixture command ${args[0]}`);
  };
  return {
    run,
    original,
    get launches() {
      return launches;
    },
    get removals() {
      return removals;
    },
  };
}

for (const hiddenReads of [0, 1])
  test(`lost history launch is reconciled without replay (${hiddenReads} initially absent reads)`, async () => {
    const f = lostLaunch({ hiddenReads });
    await assert.rejects(startManagedHistoryStorage({ runCommand: f.run }), (error) => error === f.original);
    assert.equal(f.launches, 1);
    assert.equal(f.removals, 1);
  });

for (const failure of ['foreign', 'absent'] as const)
  test(`unconfirmed ${failure} history launch cannot claim successful cleanup`, { timeout: 5000 }, async () => {
    const f = lostLaunch({ [failure]: true });
    await assert.rejects(startManagedHistoryStorage({ runCommand: f.run }), (error) => {
      assert.ok(error instanceof AggregateError);
      assert.equal(error.errors[0], f.original);
      return true;
    });
    assert.equal(f.launches, 1);
    assert.equal(f.removals, 0);
  });

const noStorage = async () => {
  throw Error('Storage must not be acquired in this test');
};
const makeSuite = (hooks: ManagedSuiteOptions<ManagedFixtureRuntime> = {}) =>
  createManagedWorkflowSuiteHarness(undefined, {
    ...hooks,
    loadRuntime: hooks.loadRuntime ?? (async () => managedFixtureRuntime()),
    startStorage: hooks.startStorage ?? noStorage,
  });

test('suite import failure restores the environment and removes its first owned root', async (t) => {
  const original = Error('fixture runtime import failed');
  const previous = process.env.RIVET_WORKFLOWS_ROOT;
  let root = '';
  await assert.rejects(
    makeSuite({
      signal: t.signal,
      onRoots: (roots) => {
        root = roots.tempRoot;
      },
      loadRuntime: async () => {
        throw original;
      },
    }),
    (error) => error === original,
  );
  assert.equal(process.env.RIVET_WORKFLOWS_ROOT, previous);
  await assert.rejects(fs.stat(root), { code: 'ENOENT' });
});

test(
  'suite close joins pending storage acquisition without awaiting its own rollback',
  { timeout: 5000 },
  async (t) => {
    const acquired = createDeferred<void>();
    const release = createDeferred<void>();
    let removed = 0;
    const suite = await makeSuite({
      signal: t.signal,
      startStorage: async () => {
        acquired.resolve();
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
    const initializing = assert.rejects(suite.initialize(), /closing/);
    t.after(async () => {
      release.resolve();
      await Promise.all([suite.cleanupWorkflowSuite(), initializing]);
    });
    await acquired.promise;
    try {
      const first = suite.cleanupWorkflowSuite();
      assert.equal(suite.cleanupWorkflowSuite(), first);
    } finally {
      release.resolve();
      await Promise.all([suite.cleanupWorkflowSuite(), initializing]);
    }
    assert.equal(removed, 1);
    await assert.rejects(suite.initialize(), /closing/);
  },
);

test(
  'an acquisition error concurrent with close preserves its cause and cannot deadlock',
  { timeout: 5000 },
  async (t) => {
    const entered = createDeferred<void>();
    const release = createDeferred<void>();
    const original = Error('storage acquisition failed');
    const suite = await makeSuite({
      signal: t.signal,
      startStorage: async () => {
        entered.resolve();
        await release.promise;
        throw original;
      },
    });
    const initializing = assert.rejects(suite.initialize(), (error) => error === original);
    t.after(async () => {
      release.resolve();
      await Promise.all([suite.cleanupWorkflowSuite(), initializing]);
    });
    try {
      await entered.promise;
      suite.cleanupWorkflowSuite();
    } finally {
      release.resolve();
      await Promise.all([suite.cleanupWorkflowSuite(), initializing]);
    }
  },
);

test('closing an unused suite fences later initialization without acquiring storage', async (t) => {
  const suite = await makeSuite({ signal: t.signal });
  t.after(() => suite.cleanupWorkflowSuite());
  await suite.cleanupWorkflowSuite();
  await assert.rejects(suite.initialize(), /closing/);
});

test('pre-aborted suite acquires no owner or root', async (t) => {
  const cancellation = new AbortController();
  const reason = Error('cancel before construction');
  cancellation.abort(reason);
  let roots = 0;
  await assert.rejects(
    makeSuite({
      signal: cancellation.signal,
      onRoots: () => {
        roots++;
      },
    }),
    (error) => error === reason,
  );
  assert.equal(roots, 0);
  const next = await makeSuite({ signal: t.signal });
  t.after(() => next.cleanupWorkflowSuite());
});

test(
  'cancelled import retains its owner until setup settles and blocks overlapping mutation',
  { timeout: 5000 },
  async (t) => {
    const entered = createDeferred<void>();
    const release = createDeferred<void>();
    const cancellation = new AbortController();
    const reason = Error('cancel held import');
    const previous = process.env.RIVET_WORKFLOWS_ROOT;
    let root = '',
      acquired = 0,
      overlappingRoots = 0;
    const constructing = makeSuite({
      signal: cancellation.signal,
      onRoots: (roots) => {
        root = roots.tempRoot;
      },
      loadRuntime: async () => {
        entered.resolve();
        await release.promise;
        return managedFixtureRuntime();
      },
      startStorage: async () => {
        acquired++;
        return noStorage();
      },
    });
    const rejected = assert.rejects(constructing, (error) => error === reason);
    t.after(async () => {
      cancellation.abort(reason);
      release.resolve();
      await rejected;
    });
    try {
      await entered.promise;
      cancellation.abort(reason);
      await assert.rejects(
        makeSuite({
          onRoots: () => {
            overlappingRoots++;
          },
        }),
        /active owner/,
      );
      assert.equal(overlappingRoots, 0);
      assert.notEqual(process.env.RIVET_WORKFLOWS_ROOT, previous);
    } finally {
      release.resolve();
      await rejected;
    }
    assert.equal(acquired, 0);
    assert.equal(process.env.RIVET_WORKFLOWS_ROOT, previous);
    await assert.rejects(fs.stat(root), { code: 'ENOENT' });
    const next = await makeSuite({ signal: t.signal });
    t.after(() => next.cleanupWorkflowSuite());
  },
);

test('stale close cannot restore a successor and valid single-owner overrides are preserved', async (t) => {
  const previousRoot = process.env.RIVET_WORKFLOWS_ROOT;
  const cancellation = new AbortController();
  const first = await makeSuite({ signal: cancellation.signal });
  t.after(() => first.cleanupWorkflowSuite());
  const firstClose = first.cleanupWorkflowSuite();
  await firstClose;
  const next = await makeSuite({ signal: t.signal });
  t.after(() => next.cleanupWorkflowSuite());
  const expectedRoot = process.env.RIVET_WORKFLOWS_ROOT;
  cancellation.abort(Error('late cancellation of retired owner'));
  assert.equal(first.cleanupWorkflowSuite(), firstClose);
  await firstClose;
  assert.equal(process.env.RIVET_WORKFLOWS_ROOT, expectedRoot);
  process.env.RIVET_WORKFLOWS_ROOT = next.recordingsRoot;
  await next.cleanupWorkflowSuite();
  assert.equal(process.env.RIVET_WORKFLOWS_ROOT, previousRoot);
});

test(
  'assertion failure before release still settles the held acquisition and permits the next owner',
  { timeout: 5000 },
  async (t) => {
    const entered = createDeferred<void>();
    const release = createDeferred<void>();
    let removed = 0;
    const suite = await makeSuite({
      signal: t.signal,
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
    const initializing = assert.rejects(suite.initialize(), /closing/);
    t.after(async () => {
      release.resolve();
      await Promise.all([suite.cleanupWorkflowSuite(), initializing]);
    });
    await assert.rejects(
      (async () => {
        try {
          await entered.promise;
          assert.fail('deliberate assertion before releasing acquisition');
        } finally {
          const closing = suite.cleanupWorkflowSuite();
          release.resolve();
          await Promise.all([closing, initializing]);
        }
      })(),
      /deliberate assertion/,
    );
    assert.equal(removed, 1);
    await assert.rejects(fs.stat(suite.tempRoot), { code: 'ENOENT' });
    const next = await makeSuite({ signal: t.signal });
    t.after(() => next.cleanupWorkflowSuite());
  },
);

test('cancelling acquisition closes a late owned result once without initialization', { timeout: 5000 }, async (t) => {
  const entered = createDeferred<void>();
  const release = createDeferred<void>();
  const cancellation = new AbortController();
  const reason = Error('cancel acquisition');
  let removed = 0;
  const suite = await makeSuite({
    signal: cancellation.signal,
    startStorage: async ({ signal } = {}) => {
      assert.equal(signal?.aborted, false);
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
  const initializing = assert.rejects(suite.initialize(), (error) => error === reason);
  t.after(async () => {
    release.resolve();
    await Promise.all([suite.cleanupWorkflowSuite(), initializing]);
  });
  try {
    await entered.promise;
    cancellation.abort(reason);
  } finally {
    release.resolve();
    await Promise.all([suite.cleanupWorkflowSuite(), initializing]);
  }
  assert.equal(removed, 1);
});

test('async process storage failure removes the root created before acquisition', async () => {
  const original = Error('async fixture storage failed');
  let root = '';
  await assert.rejects(
    startAsyncWorkflowProcess(
      {},
      {
        onRoot: (value) => {
          root = value;
        },
        startStorage: async () => {
          throw original;
        },
      },
    ),
    (error) => error === original,
  );
  await assert.rejects(fs.stat(root), { code: 'ENOENT' });
});

test('pre-aborted async fixture never creates a root or launches storage', async () => {
  const cancellation = new AbortController();
  const reason = Error('cancel before async setup');
  cancellation.abort(reason);
  let roots = 0,
    acquisitions = 0;
  await assert.rejects(
    startAsyncWorkflowProcess(
      { signal: cancellation.signal },
      {
        onRoot: () => {
          roots++;
        },
        startStorage: async () => {
          acquisitions++;
          throw Error('must not acquire');
        },
      },
    ),
    (error) => error === reason,
  );
  assert.equal(roots, 0);
  assert.equal(acquisitions, 0);
});

test(
  'async cancellation during storage acquisition closes the late result and never forks',
  { timeout: 5000 },
  async (t) => {
    const entered = createDeferred<void>();
    const release = createDeferred<void>();
    const cancellation = new AbortController();
    const reason = Error('cancel async acquisition');
    let root = '',
      removed = 0,
      forks = 0;
    const constructing = startAsyncWorkflowProcess(
      { signal: cancellation.signal },
      {
        onRoot: (value) => {
          root = value;
        },
        startStorage: async ({ signal } = {}) => {
          assert.equal(signal, cancellation.signal);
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
        spawn: () => {
          forks++;
          throw Error('must not fork');
        },
      },
    );
    const rejected = assert.rejects(constructing, (error) => error === reason);
    t.after(async () => {
      cancellation.abort(reason);
      release.resolve();
      await rejected;
    });
    try {
      await entered.promise;
      cancellation.abort(reason);
    } finally {
      release.resolve();
      await rejected;
    }
    assert.equal(removed, 1);
    assert.equal(forks, 0);
    await assert.rejects(fs.stat(root), { code: 'ENOENT' });
  },
);

function controlledProcess(
  exitOnShutdown: boolean,
  startupFailure?: Error,
  options: { holdReady?: boolean; exitOnKill?: boolean } = {},
) {
  const child = new EventEmitter();
  const shutdown = createDeferred<void>();
  const killed = createDeferred<void>();
  const spawned = createDeferred<void>();
  let shutdowns = 0,
    kills = 0;
  Object.assign(child, {
    pid: 12345,
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    send: (message: { id: number; command: string }, callback: (error: Error | null) => void) => {
      assert.equal(message.command, 'shutdown');
      shutdowns++;
      callback(null);
      queueMicrotask(() => {
        child.emit('message', { id: message.id, result: null });
        if (exitOnShutdown) child.emit('exit', 0, null);
        shutdown.resolve();
      });
      return true;
    },
    kill: () => {
      kills++;
      killed.resolve();
      if (options.exitOnKill) queueMicrotask(() => child.emit('exit', null, 'SIGKILL'));
      return true;
    },
  });
  return {
    spawn: () => {
      spawned.resolve();
      queueMicrotask(() => {
        if (startupFailure) child.emit('error', startupFailure);
        else if (!options.holdReady)
          child.emit('message', {
            ready: { pid: 12345, baseUrl: 'http://unused', projectId: 'fixture', projectPath: 'fixture' },
          });
      });
      return child as ChildProcess;
    },
    shutdown: shutdown.promise,
    killed: killed.promise,
    spawned: spawned.promise,
    get shutdowns() {
      return shutdowns;
    },
    get kills() {
      return kills;
    },
  };
}

test('async fixture cleanup requires exit, runs once, and fences restart', async (t) => {
  const child = controlledProcess(true);
  const fixture = await startAsyncWorkflowProcess({ storage: {} }, { spawn: child.spawn });
  t.after(() => fixture.close());
  const closing = fixture.close();
  assert.equal(fixture.close(), closing);
  await assert.rejects(fixture.command('snapshot'), /closing/);
  await assert.rejects(fixture.command('shutdown'), /closing/);
  await closing;
  assert.equal(child.shutdowns, 1);
  assert.equal(child.kills, 0);
  await assert.rejects(fs.stat(fixture.root), { code: 'ENOENT' });
  await assert.rejects(fixture.restart(), /closing/);
});

test('an unconfirmed async process exit is bounded and retains its root', { timeout: 5000 }, async (t) => {
  const child = controlledProcess(false);
  const fixture = await startAsyncWorkflowProcess({ storage: {} }, { spawn: child.spawn });
  t.after(async () => {
    t.mock.timers.reset();
    await fs.rm(fixture.root, { recursive: true, force: true });
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const closing = assert.rejects(fixture.close(), /process exit after SIGKILL/);
  await child.shutdown;
  await nextTurn();
  t.mock.timers.tick(10000);
  await child.killed;
  await nextTurn();
  t.mock.timers.tick(1000);
  await closing;
  assert.equal(child.shutdowns, 1);
  assert.equal(child.kills, 1);
  assert.ok((await fs.stat(fixture.root)).isDirectory());
  await assert.rejects(fixture.close(), /process exit after SIGKILL/);
  assert.equal(child.kills, 1, 'A failed cleanup must not replay the kill');
});

test('failed process startup preserves its cause and root when kill is unconfirmed', { timeout: 5000 }, async (t) => {
  const failure = Error('fixture child failed during startup');
  const child = controlledProcess(false, failure);
  let root = '';
  t.after(async () => {
    t.mock.timers.reset();
    if (root) await fs.rm(root, { recursive: true, force: true });
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const rejected = assert.rejects(
    startAsyncWorkflowProcess(
      { storage: {} },
      {
        spawn: child.spawn,
        onRoot: (value) => {
          root = value;
        },
      },
    ),
    (error) => {
      assert.ok(error instanceof AggregateError);
      assert.equal(error.errors[0], failure);
      assert.match(error.errors[1].message, /process exit after SIGKILL/);
      return true;
    },
  );
  await child.killed;
  await nextTurn();
  t.mock.timers.tick(1000);
  await rejected;
  assert.equal(child.kills, 1);
  assert.ok((await fs.stat(root)).isDirectory());
});

test('cancellation before child readiness waits for exit and preserves its reason', { timeout: 5000 }, async (t) => {
  const cancellation = new AbortController();
  const reason = Error('cancel waiting for child readiness');
  const child = controlledProcess(false, undefined, { holdReady: true, exitOnKill: true });
  let root = '';
  const rejected = assert.rejects(
    startAsyncWorkflowProcess(
      { storage: {}, signal: cancellation.signal },
      {
        spawn: child.spawn,
        onRoot: (value) => {
          root = value;
        },
      },
    ),
    (error) => error === reason,
  );
  t.after(async () => {
    cancellation.abort(reason);
    await rejected;
  });
  await child.spawned;
  cancellation.abort(reason);
  await rejected;
  assert.equal(child.kills, 1);
  assert.equal(child.shutdowns, 0);
  await assert.rejects(fs.stat(root), { code: 'ENOENT' });
});

test('cancellation of a ready child shares its normal cleanup and detaches the listener', async (t) => {
  const cancellation = new AbortController();
  const reason = Error('cancel ready child');
  const child = controlledProcess(true);
  const fixture = await startAsyncWorkflowProcess({ storage: {}, signal: cancellation.signal }, { spawn: child.spawn });
  t.after(() => fixture.close());
  cancellation.abort(reason);
  await fixture.close();
  assert.equal(child.shutdowns, 1);
  assert.equal(child.kills, 0);
  await assert.rejects(fixture.command('snapshot'), (error) => error === reason);
  await assert.rejects(fs.stat(fixture.root), { code: 'ENOENT' });
});

test('cancellation after root acquisition fences storage and child creation', async () => {
  const cancellation = new AbortController();
  const reason = Error('cancel from root acquisition');
  let root = '',
    starts = 0,
    forks = 0;
  await assert.rejects(
    startAsyncWorkflowProcess(
      { signal: cancellation.signal },
      {
        onRoot: (value) => {
          root = value;
          cancellation.abort(reason);
        },
        startStorage: async () => {
          starts++;
          throw Error('must not start storage');
        },
        spawn: () => {
          forks++;
          throw Error('must not fork');
        },
      },
    ),
    (error) => error === reason,
  );
  assert.equal(starts, 0);
  assert.equal(forks, 0);
  await assert.rejects(fs.stat(root), { code: 'ENOENT' });
});

test('restart transfers cancellation to only the replacement process', async (t) => {
  const cancellation = new AbortController();
  const first = controlledProcess(true);
  const next = controlledProcess(true);
  let forks = 0;
  const fixture = await startAsyncWorkflowProcess(
    { storage: {}, signal: cancellation.signal },
    {
      spawn: () => (++forks === 1 ? first.spawn() : next.spawn()),
    },
  );
  let replacement: Awaited<ReturnType<typeof startAsyncWorkflowProcess>> | undefined;
  t.after(async () => {
    await (replacement ?? fixture).close();
  });
  replacement = await fixture.restart();
  assert.equal(forks, 2);
  assert.equal(first.shutdowns, 1);
  assert.equal(getEventListeners(cancellation.signal, 'abort').length, 1);
  await assert.rejects(fixture.command('snapshot'), /closing/);
  cancellation.abort(Error('cancel replacement'));
  await replacement.close();
  assert.equal(next.shutdowns, 1);
  assert.equal(getEventListeners(cancellation.signal, 'abort').length, 0);
  await assert.rejects(fs.stat(replacement.root), { code: 'ENOENT' });
});
