import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  assertLocalEngine,
  assertResources,
  assertSupportedContract,
  assertSuccessfulResult,
  checkoutSource,
  cleanupContainers,
  clientEnvironment,
  containerArguments,
  executePhases,
  failureMessage,
  limits,
  makeDeadline,
  localCheckConcurrency,
  runLocalChecks,
  runLocal,
  ownershipLabel,
  prepareToolImage,
  resourceFacts,
  readJsonArtifact,
  saveFinalResult,
  runContainer,
  supportedContracts,
} from './rehearse-source-contracts.mjs';
import { runManagedGateCommand } from '../../deploy/studio-server/scripts/lib/managed-gate-command.mjs';
import { rolloutSourceCommands } from './verify-rollout-source.mjs';
import { assertRepositoryPolicyRegistration, repositoryPolicyEntry } from './repository-policy.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const sha = 'a'.repeat(40),
  tree = 'b'.repeat(40),
  id = 'c'.repeat(64),
  image = `sha256:${'d'.repeat(64)}`;
const runId = '12345678-1234-1234-1234-123456789abc';
const success = (stdout = '') => ({ exitCode: 0, stdout, stderr: '' });
const fixture = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rivet-local-source-'));

test('shared source gate checks readiness implementations before runtime work and registers its negative controls', () => {
  const commands = rolloutSourceCommands();
  assert.deepEqual(commands[0], [repositoryPolicyEntry]);
  assert.deepEqual(commands[1], [
    '.yarn/releases/yarn-4.17.1.cjs',
    'workspace',
    '@valerypopoff/rivet-studio-server-api',
    'exec',
    'node',
    'scripts/check-readiness-types.mjs',
  ]);
  assert.equal(commands.filter((args) => args.includes('scripts/check-readiness-types.mjs')).length, 1);
  assert.ok(commands.some((args) => args.includes('packages/studio-server-api/scripts/readiness-types.test.mjs')));
  assert.ok(!rolloutSourceCommands(true).some((args) => args.includes('scripts/check-readiness-types.mjs')));
});

test(
  'the native provider CLI rejects unsupported hosts before running tests',
  { skip: process.platform === 'linux' },
  () => {
    const result = spawnSync(process.execPath, ['scripts/ci/verify-rollout-source.mjs', '--native-provider'], {
      cwd: root,
      encoding: 'utf8',
      timeout: 5000,
    });
    assert.ifError(result.error);
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /Packaged provider qualification requires the clean local Linux profile/);
  },
);

test('root and local source validation share the mandatory repository policy', () => {
  // test-style: fixture-read: package.json is the serialized command contract.
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assertRepositoryPolicyRegistration(pkg.scripts['test:style'], rolloutSourceCommands());
});

test('assembled tool context imports its actual source and process launchers without checkout dependencies', async () => {
  const directory = fixture();
  const buildContext = path.join(directory, 'context');
  let recipe;
  try {
    await prepareToolImage({
      buildContext,
      deadline: makeDeadline(10000),
      docker: async (args) => {
        if (args[0] === 'image') {
          if (!recipe) return { exitCode: 1, stdout: '', stderr: 'No such image' };
          return success(
            JSON.stringify([
              {
                Id: image,
                Os: 'linux',
                Architecture: 'amd64',
                Config: {
                  Labels: {
                    'com.rivet.local-source.recipe': recipe,
                  },
                },
              },
            ]),
          );
        }
        assert.equal(args[0], 'build');
        recipe = args[args.indexOf('--label') + 1].split('=')[1];
        const modules = ['rehearse-source-contracts.mjs', 'rehearse-release-contracts.mjs'].map(
          (file) => pathToFileURL(path.join(buildContext, 'scripts/ci', file)).href,
        );
        const result = spawnSync(
          process.execPath,
          ['--input-type=module', '-e', `for (const url of ${JSON.stringify(modules)}) await import(url);`],
          { encoding: 'utf8', timeout: 5000 },
        );
        assert.ifError(result.error);
        assert.equal(result.status, 0, result.stderr);
        return success();
      },
    });
  } finally {
    assert.equal(path.dirname(fs.realpathSync(directory)), fs.realpathSync(os.tmpdir()));
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('independent local checks overlap only with sufficient engine headroom', () => {
  assert.equal(localCheckConcurrency({ cpus: 14, memory: 20976496640 }), 2);
  assert.equal(localCheckConcurrency({ cpus: 8, memory: 18 * 1024 ** 3 }), 2);
  for (const engine of [
    { cpus: 4, memory: 16 * 1024 ** 3 },
    { cpus: 7, memory: 64 * 1024 ** 3 },
    { cpus: 14, memory: 17 * 1024 ** 3 },
    {},
    { cpus: Infinity, memory: Infinity },
  ])
    assert.equal(localCheckConcurrency(engine), 1);
});

test('parallel checks start together and retain separate cleanup clocks', async () => {
  let firstStarted,
    secondStarted,
    release,
    now = 0;
  const first = new Promise((resolve) => {
    firstStarted = resolve;
  });
  const second = new Promise((resolve) => {
    secondStarted = resolve;
  });
  const finish = new Promise((resolve) => {
    release = resolve;
  });
  const work = runLocalChecks(
    [
      async (cleanup) => {
        const clock = cleanup();
        firstStarted();
        await second;
        now = 61_000;
        assert.throws(() => clock.remaining(), /expired/);
        await finish;
      },
      async (cleanup) => {
        secondStarted();
        await first;
        await finish;
        assert.equal(cleanup().remaining(), 60_000);
      },
    ],
    { concurrency: 2, now: () => now },
  );
  await Promise.all([first, second]);
  release();
  await work;
});

test('a failed parallel check waits for its sibling cleanup before rejecting', async () => {
  const failure = Error('first check failed');
  let release,
    settled = false,
    cleaned = false;
  const hold = new Promise((resolve) => {
    release = resolve;
  });
  const work = runLocalChecks(
    [
      async () => {
        throw failure;
      },
      async (cleanup) => {
        await hold;
        assert.equal(cleanup().remaining() > 0, true);
        cleaned = true;
      },
    ],
    { concurrency: 2 },
  );
  const checked = assert.rejects(work, (error) => error === failure && cleaned);
  work.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(settled, false);
  release();
  await checked;
});

test('parallel failures retain both errors, while serial checks stop before starting more work', async () => {
  const failures = [Error('process'), Error('browser')];
  await assert.rejects(
    runLocalChecks(
      failures.map((error) => async () => {
        throw error;
      }),
      { concurrency: 2 },
    ),
    (error) => {
      assert.ok(error instanceof AggregateError && error.errors.every((e, i) => e === failures[i]));
      assert.match(failureMessage(error), /process/);
      assert.match(failureMessage(error), /browser/);
      return true;
    },
  );
  let started = false;
  await assert.rejects(
    runLocalChecks([
      async () => {
        throw failures[0];
      },
      async () => {
        started = true;
      },
    ]),
    (error) => error === failures[0],
  );
  assert.equal(started, false);
});

test('cancellation starts each cleanup deadline immediately and cannot become success', async () => {
  const controller = new AbortController();
  let now = 0,
    started = 0,
    release;
  const hold = new Promise((resolve) => {
    release = resolve;
  });
  const work = runLocalChecks(
    [0, 1].map(() => async (cleanup) => {
      started++;
      await hold;
      assert.throws(() => cleanup().remaining(), /expired/);
    }),
    { concurrency: 2, signal: controller.signal, now: () => now },
  );
  assert.equal(started, 2);
  controller.abort(Error('stop checks'));
  now = 61_000;
  release();
  await assert.rejects(
    work,
    (error) => error instanceof AggregateError && error.errors.every((e) => /stop checks/.test(e.message)),
  );
  await assert.rejects(
    runLocalChecks(
      [
        async () => {
          started++;
        },
      ],
      { signal: controller.signal },
    ),
    /stop checks/,
  );
  assert.equal(started, 2);
});

test('local result readers reject oversized, malformed and non-regular artifacts', () => {
  const directory = fixture();
  const file = path.join(directory, 'result.json');
  try {
    fs.writeFileSync(file, '{"ok":true}');
    assert.deepEqual(readJsonArtifact(file), { ok: true });
    assert.throws(() => readJsonArtifact(file, 5), /Invalid local JSON artifact/);
    assert.throws(() => readJsonArtifact(directory), /Invalid local JSON artifact/);
    fs.writeFileSync(file, '{');
    assert.throws(() => readJsonArtifact(file), SyntaxError);
    if (process.platform !== 'win32') {
      const link = path.join(directory, 'linked.json');
      fs.symlinkSync(file, link);
      assert.throws(() => readJsonArtifact(link), /Invalid local JSON artifact/);
    }
  } finally {
    assert.equal(path.dirname(fs.realpathSync(directory)), fs.realpathSync(os.tmpdir()));
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('plain Node import and help do not start Docker or depend on PnP/builds', () => {
  const entry = path.join(root, 'scripts/ci/rehearse-source-contracts.mjs');
  for (const args of [
    [
      '--input-type=module',
      '-e',
      `await import(${JSON.stringify(new URL('./rehearse-source-contracts.mjs', import.meta.url).href)})`,
    ],
    [entry, '--help'],
  ]) {
    const result = spawnSync(process.execPath, args, {
      env: { ...clientEnvironment(), PATH: '', NODE_OPTIONS: '' },
      encoding: 'utf8',
      timeout: 10000,
    });
    assert.equal(result.status, 0, result.stderr);
  }
});

test('the explicit adapter rejects any unsupported workflow, setup or installer change', () => {
  // test-style: fixture-read: committed CI recipes are the contract inputs under test.
  const contents = Object.fromEntries(
    Object.keys(supportedContracts).map((file) => [file, fs.readFileSync(path.join(root, file), 'utf8')]),
  );
  assert.doesNotThrow(() => assertSupportedContract(contents));
  for (const file of Object.keys(contents)) {
    assert.throws(
      () => assertSupportedContract({ ...contents, [file]: `${contents[file]}\n# different contract\n` }),
      /Unsupported source job contract/,
    );
    assert.throws(() => assertSupportedContract({ ...contents, [file]: undefined }), /Unsupported source job contract/);
  }
  assert.ok(contents['.github/workflows/studio-server-source-contracts.yml'].includes('timeout-minutes: 8'));
});

test('local-engine admission rejects remote sockets, wrong OS and undersized Docker', () => {
  const info = { OSType: 'linux', NCPU: 4, MemTotal: 16 * 1024 ** 3 };
  for (const endpoint of ['unix:///var/run/docker.sock', 'npipe:////./pipe/dockerDesktopLinuxEngine'])
    assert.doesNotThrow(() => assertLocalEngine(endpoint, info));
  for (const endpoint of ['ssh://host', 'tcp://127.0.0.1:2375', 'tcp://remote:2376'])
    assert.throws(() => assertLocalEngine(endpoint, info), /Only a local/);
  for (const change of [{ OSType: 'windows' }, { NCPU: 2 }, { MemTotal: 8 * 1024 ** 3 }])
    assert.throws(() => assertLocalEngine('unix:///var/run/docker.sock', { ...info, ...change }));
  for (const minimumMemoryGiB of [0, -1, NaN, 15.5, '15'])
    assert.throws(() => assertLocalEngine('unix:///var/run/docker.sock', info, { minimumMemoryGiB }));
});

test('effective v1 and v2 resource limits are checked, including affinity and Node concurrency', () => {
  for (const version of [1, 2]) {
    const files =
      version === 2
        ? {
            '/sys/fs/cgroup/memory.max': '17179869184',
            '/sys/fs/cgroup/cpu.max': '400000 100000',
            '/sys/fs/cgroup/cpuset.cpus.effective': '0-3',
          }
        : {
            '/sys/fs/cgroup/memory/memory.limit_in_bytes': '17179869184',
            '/sys/fs/cgroup/cpu/cpu.cfs_quota_us': '400000',
            '/sys/fs/cgroup/cpu/cpu.cfs_period_us': '100000',
            '/sys/fs/cgroup/cpuset/cpuset.cpus': '0-3',
          };
    const facts = resourceFacts((file) => {
      if (!(file in files)) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      return files[file];
    });
    assert.equal(facts.version, version);
    assertResources({ ...facts, parallelism: 4 });
    for (const change of [
      { memory: Infinity },
      { quota: -1 },
      { period: 0 },
      { affinity: '0-13' },
      { parallelism: 14 },
    ])
      assert.throws(() => assertResources({ ...facts, parallelism: 4, ...change }));
  }
});

test('container inputs contain only the snapshot, owned result path and explicit non-secret settings', () => {
  const env = clientEnvironment({
    PATH: '/bin',
    NODE_OPTIONS: '--require=malicious',
    GIT_DIR: '/wrong',
    GIT_SSH_COMMAND: 'evil',
    GOOGLE_APPLICATION_CREDENTIALS: '/secret',
    DOCKER_HOST: 'tcp://remote',
  });
  assert.equal(env.PATH, '/bin');
  for (const key of ['NODE_OPTIONS', 'GIT_DIR', 'GIT_SSH_COMMAND', 'GOOGLE_APPLICATION_CREDENTIALS', 'DOCKER_HOST'])
    assert.equal(env[key], undefined);
  const args = containerArguments({
    runId,
    image,
    snapshot: '/owned/snapshot.git',
    result: '/owned/result',
    sha,
    tree,
    remaining: 1000,
    checkoutRemaining: 900,
  });
  const mounts = args.flatMap((value, index) => (value === '--mount' ? [args[index + 1]] : []));
  assert.deepEqual(mounts, [
    'type=bind,source=/owned/snapshot.git,target=/snapshot.git,readonly',
    'type=bind,source=/owned/result,target=/result',
  ]);
  assert.ok(!args.some((value) => /docker\.sock|GITHUB_TOKEN|NODE_OPTIONS/.test(value)));
  assert.ok(args.includes('--cpuset-cpus=0-3') && args.includes('--memory=16g'));
  assert.throws(() =>
    containerArguments({
      runId,
      image,
      snapshot: '/has,comma',
      result: '/owned/result',
      sha,
      tree,
      remaining: 1,
      checkoutRemaining: 1,
    }),
  );
});

test('phase deadlines share the original remaining budget and stop after a failed install', async () => {
  let now = 0;
  const deadline = makeDeadline(100, { now: () => now });
  assert.equal(deadline.remaining(200), 100);
  now = 60;
  assert.equal(deadline.remaining(90), 40);
  now = 100;
  assert.throws(() => deadline.remaining(), /expired/);
  const state = { phases: [] },
    called = [];
  await assert.rejects(
    executePhases(
      ['install', 'source', 'native'].map((name) => ({
        name,
        run: async () => {
          called.push(name);
          if (name === 'install') throw new Error('immutable archive mismatch');
        },
      })),
      { state, deadline: makeDeadline(1000) },
    ),
    /archive mismatch/,
  );
  assert.deepEqual(called, ['install']);
  assert.deepEqual(
    state.phases.map(({ status }) => status),
    ['failed'],
  );
  const short = makeDeadline(20).signal();
  await new Promise((resolve) => setTimeout(resolve, 35));
  assert.equal(short.aborted, true);
  assert.deepEqual(limits, { prepare: 300000, job: 480000, checkout: 300000, native: 120000, cleanup: 60000 });
});

test('a phase timeout cancels its command without advancing to the next phase', async () => {
  const state = { phases: [] };
  await assert.rejects(
    executePhases(
      [
        {
          name: 'native-setup',
          cap: 20,
          run: (time) =>
            new Promise((resolve, reject) => {
              const signal = time.signal();
              const timer = setTimeout(resolve, 1000);
              signal.addEventListener(
                'abort',
                () => {
                  clearTimeout(timer);
                  reject(signal.reason);
                },
                { once: true },
              );
            }),
        },
        { name: 'native', run: () => assert.fail('must not run after timeout') },
      ],
      { state, deadline: makeDeadline(2000) },
    ),
    /timeout/i,
  );
  assert.deepEqual(
    state.phases.map(({ name, status }) => [name, status]),
    [['native-setup', 'failed']],
  );
});

test('a failed phase keeps its original error without attempting a masking completion save', async () => {
  const original = Error('Original phase failure');
  const state = { phases: [] };
  let saves = 0;
  await assert.rejects(
    executePhases(
      [
        {
          name: 'first',
          run: async () => {
            throw original;
          },
        },
        { name: 'next', run: () => assert.fail('must not advance after failure') },
      ],
      {
        state,
        deadline: makeDeadline(1000),
        save: () => {
          if (++saves > 1) throw Error('Secondary completion-save failure');
        },
      },
    ),
    (error) => error === original,
  );
  assert.equal(saves, 1);
  assert.equal(state.phases[0].status, 'failed');
  assert.equal(state.phases[0].error, original.message);
  assert.ok(Number.isFinite(state.phases[0].durationMs));
});

for (const failAt of [1, 2])
  test(`phase persistence failure at write ${failAt} stops later work`, async () => {
    const state = { phases: [] };
    const failure = Error('Cannot write phase progress');
    const calls = [];
    let saves = 0;
    await assert.rejects(
      executePhases(
        ['first', 'next'].map((name) => ({ name, run: async () => calls.push(name) })),
        {
          state,
          deadline: makeDeadline(1000),
          save: () => {
            if (++saves === failAt) throw failure;
          },
        },
      ),
      (error) => error === failure,
    );
    assert.equal(saves, failAt);
    assert.deepEqual(calls, failAt === 1 ? [] : ['first']);
    assert.equal(state.phases.length, 1);
  });

test('failure descriptions retain nested originals without looping or inspecting unrelated data', () => {
  const original = Error('Original database failure');
  const wrapped = Error('Command failed', { cause: original });
  wrapped.credentials = 'must not appear';
  const failure = new AggregateError([wrapped, Error('Cleanup failed')], 'Local checks failed');
  failure.errors.push(failure);
  assert.equal(
    failureMessage(failure),
    'Local checks failed\nCommand failed\nOriginal database failure\nCleanup failed',
  );
  assert.equal(failureMessage(null), 'null');
  assert.equal(failureMessage('plain failure'), 'plain failure');
});

test('final persistence preserves the primary failure and reports its own error separately', () => {
  const state = { outcome: 'failed', failure: 'Original phase failure' };
  assert.doesNotThrow(() =>
    saveFinalResult(state, () => {
      throw Error('Result disk unavailable');
    }),
  );
  assert.equal(state.outcome, 'failed');
  assert.equal(state.failure, 'Original phase failure');
  assert.equal(state.persistenceError, 'Result disk unavailable');
});

test('final persistence failure cannot certify otherwise successful work', () => {
  const state = { outcome: 'passed' };
  saveFinalResult(state, () => {
    throw Error('Result disk unavailable');
  });
  assert.equal(state.outcome, 'failed');
  assert.equal(state.failure, 'Cannot preserve local result: Result disk unavailable');
});

test('successful final persistence keeps the original result unchanged', () => {
  for (const outcome of ['passed', 'failed']) {
    const state = { outcome };
    let saved;
    saveFinalResult(state, () => {
      saved = structuredClone(state);
    });
    assert.deepEqual(state, { outcome });
    assert.deepEqual(saved, state);
  }
});

for (const fault of ['summary', 'cleanup', 'cleanup-and-summary'])
  test(`the real local profile preserves its original failure through ${fault} failure`, async (t) => {
    const artifacts = path.join(root, 'artifacts', 'local-ci');
    const output = path.join(artifacts, `test-inner-save-${crypto.randomUUID()}`);
    t.after(() => {
      if (!fs.existsSync(output)) return;
      assert.equal(fs.realpathSync(path.dirname(output)), fs.realpathSync(artifacts));
      assert.equal(fs.lstatSync(output).isSymbolicLink(), false);
      fs.rmSync(output, { recursive: true, force: true });
    });
    const rename = fs.renameSync;
    t.mock.method(fs, 'renameSync', (from, to) => {
      if (
        fault.includes('summary') &&
        to === path.join(output, 'summary.json') &&
        JSON.parse(fs.readFileSync(from, 'utf8')).filesCleanup
      )
        throw Error('Final summary unavailable');
      return rename(from, to);
    });
    const lstat = fs.lstatSync;
    t.mock.method(fs, 'lstatSync', (file, ...args) => {
      if (fault.includes('cleanup') && file === path.join(output, 'no-hooks'))
        throw Error('Cleanup observation failed');
      return lstat(file, ...args);
    });
    // An all-zero object ID cannot resolve: preparation stops before any Docker call.
    const result = await runLocal({ sha: '0'.repeat(40), output });
    assert.equal(result.outcome, 'failed');
    assert.match(result.failure, /^Git failed:/);
    assert.equal(result.persistenceError, fault.includes('summary') ? 'Final summary unavailable' : undefined);
    assert.equal(result.filesCleanup.confirmed, !fault.includes('cleanup'));
    if (fault.includes('cleanup')) assert.equal(result.filesCleanup.error, 'Cleanup observation failed');
    assert.equal(result.phases.length, 1);
    assert.equal(result.phases[0].error, result.failure);
  });

test('source acceptance preserves its matching child failure ahead of exit and cleanup errors', () => {
  const container = {
    outcome: 'failed',
    failure: 'Source job container exited 1',
    cleanup: { confirmed: false, error: 'Secondary cleanup failure' },
  };
  const job = { source: { sha, tree }, outcome: 'failed', failure: 'Original native phase failure' };
  assert.throws(() => assertSuccessfulResult(container, job, { sha, tree }), /Original native phase failure/);
  assert.throws(() => assertSuccessfulResult(container, job, { sha, tree }), /Secondary cleanup failure/);
  assert.throws(() => assertSuccessfulResult(container, job, { sha, tree }), /Source job container exited 1/);
  for (const source of [{ sha: 'e'.repeat(40), tree }, { sha, tree: 'e'.repeat(40) }, undefined]) {
    assert.throws(
      () => assertSuccessfulResult(container, { ...job, source }, { sha, tree }),
      (error) => /Source job container exited 1/.test(error.message) && !/Original native/.test(error.message),
    );
  }
});

test('acceptance requires matching source, every phase, process exit and cleanup', () => {
  const container = {
    outcome: 'passed',
    cleanup: { confirmed: true, state: { Status: 'exited', Running: false, ExitCode: 0 } },
  };
  const job = {
    source: { sha, tree },
    outcome: 'passed',
    phases: [
      'environment',
      'checkout',
      'tracked-loaders',
      'install',
      'fresh-loaders',
      'formatting',
      'source',
      'native-setup',
      'native',
      'integrity',
    ].map((name) => ({ name, status: 'passed' })),
  };
  assertSuccessfulResult(container, job, { sha, tree });
  for (const mutate of [
    (c, j) => {
      c.cleanup.confirmed = false;
    },
    (c, j) => {
      c.cleanup.state.Running = true;
    },
    (c, j) => {
      c.cleanup.state.ExitCode = 7;
    },
    (c, j) => {
      j.source.sha = 'e'.repeat(40);
    },
    (c, j) => {
      j.phases = j.phases.filter(({ name }) => name !== 'native');
    },
    (c, j) => {
      j.phases.find(({ name }) => name === 'source').status = 'skipped';
    },
    (c, j) => {
      j.outcome = 'failed';
    },
  ]) {
    const c = structuredClone(container),
      j = structuredClone(job);
    mutate(c, j);
    assert.throws(() => assertSuccessfulResult(c, j, { sha, tree }));
  }
  assert.throws(() => assertSuccessfulResult(container, undefined, { sha, tree }), /Missing job result/);
});

function fakeDocker({ createError, startError, exitCode = 0, removalError, foreign = false } = {}) {
  let exists = false;
  const calls = [];
  const docker = async (args, deadline) => {
    deadline.remaining();
    calls.push(args);
    if (args[0] === 'create') {
      exists = true;
      if (createError) throw createError;
      return success(id);
    }
    if (args[0] === 'start') {
      if (startError) throw startError;
      return { ...success('original run log'), exitCode };
    }
    if (args[0] === 'logs') return success('preserved original failure');
    if (args[0] === 'ps') return success(exists ? id : '');
    if (args[0] === 'inspect')
      return success(
        JSON.stringify([
          {
            Id: id,
            Image: image,
            Config: { Labels: { [ownershipLabel]: foreign ? 'another-owner' : runId } },
            State: { Status: 'exited', Running: false, ExitCode: exitCode },
          },
        ]),
      );
    if (args[0] === 'rm') {
      if (removalError) return { ...success(), exitCode: 1 };
      exists = false;
      return success(id);
    }
    throw new Error(`unexpected ${args}`);
  };
  return { docker, calls };
}

for (const [name, options] of [
  ['success', {}],
  ['failed command', { exitCode: 7 }],
  ['deadline', { startError: new Error('deadline expired') }],
  ['interrupt', { startError: new Error('interrupted') }],
  ['lost create reply', { createError: new Error('lost create reply') }],
])
  test(`owned cleanup settles ${name} without replaying creation or execution`, async () => {
    const { docker, calls } = fakeDocker(options);
    let log;
    const result = await runContainer({
      docker,
      args: ['create'],
      runId,
      image,
      deadline: makeDeadline(1000),
      onLog: (value) => {
        log = value;
      },
    });
    assert.equal(result.outcome, name === 'success' ? 'passed' : 'failed');
    assert.equal(result.cleanup.confirmed, true);
    assert.deepEqual(result.cleanup.removed, [id]);
    assert.equal(calls.filter(([command]) => command === 'create').length, 1);
    assert.equal(calls.filter(([command]) => command === 'start').length, options.createError ? 0 : 1);
    if (options.startError) assert.equal(log, 'preserved original failure');
  });

test('cleanup failure remains the primary cause when container execution succeeded', async () => {
  const { docker } = fakeDocker({ removalError: true });
  const result = await runContainer({ docker, args: ['create'], runId, image, deadline: makeDeadline(1000) });
  assert.equal(result.outcome, 'failed');
  assert.equal(result.cleanup.confirmed, false);
  assert.equal(result.failure, result.cleanup.error);
  assert.match(result.failure, /Owned container removal failed/);
});

test('cleanup preserves the original error and refuses foreign containers', async () => {
  for (const option of [{ removalError: true }, { foreign: true }]) {
    const { docker, calls } = fakeDocker({ ...option, startError: new Error('original transport error') });
    const result = await runContainer({ docker, args: ['create'], runId, image, deadline: makeDeadline(1000) });
    assert.match(result.failure, /original transport error/);
    assert.equal(result.cleanup.confirmed, false);
    if (option.foreign) assert.ok(!calls.some(([command]) => command === 'rm'));
  }
  const result = await cleanupContainers({
    docker: async () => success(''),
    runId,
    image,
    deadline: makeDeadline(1000),
    uncertainCreate: true,
  });
  assert.equal(result.confirmed, false);
  assert.match(result.error, /no container was observed/);
});

test('a log write failure cannot erase the source exit or turn missing evidence into success', async () => {
  for (const exitCode of [0, 7]) {
    const { docker } = fakeDocker({ exitCode });
    const result = await runContainer({
      docker,
      args: ['create'],
      runId,
      image,
      deadline: makeDeadline(1000),
      onLog: () => {
        throw new Error('disk full');
      },
    });
    assert.equal(result.outcome, 'failed');
    assert.equal(result.exitCode, exitCode);
    assert.match(result.logError, /disk full/);
    assert.match(result.failure, exitCode ? /exited 7/ : /Cannot preserve/);
    assert.equal(result.cleanup.confirmed, true);
  }
});

// This opt-in case runs on the host only. The ordinary source suite never
// starts nested Docker or treats unavailable Docker as passing integration.
test(
  'real Docker: isolated Git state, repeat use, cancellation and lost create acknowledgement',
  {
    skip: process.env.RIVET_LOCAL_SOURCE_DOCKER_TESTS !== '1',
    timeout: 120000,
  },
  async () => {
    const targetImage = process.env.RIVET_LOCAL_SOURCE_TEST_IMAGE;
    assert.match(targetImage ?? '', /^sha256:[a-f0-9]{64}$/, 'Set the exact prepared tool image ID');
    const context = process.env.RIVET_LOCAL_SOURCE_TEST_CONTEXT ?? 'desktop-linux';
    const temporary = fixture(),
      repository = path.join(temporary, 'repo'),
      snapshot = path.join(temporary, 'snapshot.git');
    let complete = false;
    const env = clientEnvironment();
    const git = (args, cwd = repository) =>
      execFileSync('git', ['--no-replace-objects', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=', ...args], {
        cwd,
        env,
        encoding: 'utf8',
      }).trim();
    const docker = (args, time) =>
      runManagedGateCommand('docker', ['--context', context, ...args], {
        env,
        signal: time.signal(),
        maxOutputBytes: 2 * 1024 * 1024,
        allowFailure: true,
      });
    try {
      fs.mkdirSync(repository);
      git(['init', '--template=', '-q']);
      fs.writeFileSync(path.join(repository, 'tracked'), 'committed');
      fs.writeFileSync(path.join(repository, '.gitignore'), 'dist\n.yarn/install-state.gz\n.yarn/unplugged/\n');
      fs.writeFileSync(path.join(repository, '.pnp.cjs'), 'committed loader');
      // test-style: fixture-read: these pinned offline package inputs feed a tiny real Yarn fixture.
      const sourceLock = fs.readFileSync(path.join(root, 'yarn.lock'), 'utf8').replaceAll('\r\n', '\n');
      const dependency = sourceLock.match(/"is-number@npm:\^7\.0\.0":[\s\S]*?(?=\r?\n\r?\n)/)?.[0];
      assert.ok(dependency);
      fs.writeFileSync(
        path.join(repository, 'package.json'),
        JSON.stringify({
          name: 'local-fixture',
          private: true,
          packageManager: 'yarn@4.17.1',
          dependencies: { 'is-number': '^7.0.0' },
        }),
      );
      fs.writeFileSync(
        path.join(repository, '.yarnrc.yml'),
        'compressionLevel: mixed\nenableGlobalCache: false\nenableNetwork: false\nnodeLinker: pnp\nyarnPath: .yarn/releases/yarn-4.17.1.cjs\n',
      );
      fs.writeFileSync(
        path.join(repository, 'yarn.lock'),
        `${sourceLock.slice(0, sourceLock.indexOf('__metadata:'))}__metadata:\n  version: 10\n  cacheKey: 10\n\n${dependency}\n\n"local-fixture@workspace:.":\n  version: 0.0.0-use.local\n  resolution: "local-fixture@workspace:."\n  dependencies:\n    is-number: "npm:^7.0.0"\n  languageName: unknown\n  linkType: soft\n`,
      );
      fs.mkdirSync(path.join(repository, '.yarn/releases'), { recursive: true });
      fs.mkdirSync(path.join(repository, '.yarn/cache'), { recursive: true });
      fs.copyFileSync(
        path.join(root, '.yarn/releases/yarn-4.17.1.cjs'),
        path.join(repository, '.yarn/releases/yarn-4.17.1.cjs'),
      );
      const archive = fs
        .readdirSync(path.join(root, '.yarn/cache'))
        .find((file) => file.startsWith('is-number-npm-7.0.0-'));
      assert.ok(archive);
      fs.copyFileSync(path.join(root, '.yarn/cache', archive), path.join(repository, '.yarn/cache', archive));
      git(['add', '.']);
      git(['-c', 'user.name=Local fixture', '-c', 'user.email=fixture@invalid', 'commit', '-qm', 'fixture']);
      const commit = git(['rev-parse', 'HEAD']),
        fixtureTree = git(['rev-parse', 'HEAD^{tree}']);
      git(['init', '--bare', '--template=', snapshot]);
      fs.mkdirSync(path.join(snapshot, 'no-hooks'));
      git(
        ['-c', 'protocol.file.allow=always', 'fetch', '--depth=1', repository, `${commit}:refs/heads/source`],
        snapshot,
      );
      fs.writeFileSync(path.join(repository, 'tracked'), 'dirty');
      fs.writeFileSync(path.join(repository, 'untracked'), 'hidden');
      fs.mkdirSync(path.join(repository, 'dist'));
      fs.writeFileSync(path.join(repository, 'dist', 'marker'), 'warm');
      fs.writeFileSync(path.join(repository, '.yarn', 'install-state.gz'), 'warm installation');
      const script = `import fs from 'node:fs'; import assert from 'node:assert/strict'; import {checkoutSource} from '/tool/scripts/ci/rehearse-source-contracts.mjs'; import {runManagedGateCommand} from '/tool/deploy/studio-server/scripts/lib/managed-gate-command.mjs'; await checkoutSource({sha:'${commit}',tree:'${fixtureTree}',snapshot:'/snapshot.git',command:async(program,args)=>{const r=await runManagedGateCommand(program,args,{cwd:'/work',capture:true,maxOutputBytes:200000,allowFailure:true});assert.equal(r.exitCode,0,r.stderr);return r.stdout;}});assert.equal(fs.readFileSync('/work/tracked','utf8'),'committed');assert.equal(fs.readFileSync('/work/.pnp.cjs','utf8'),'committed loader');for(const p of ['untracked','dist','marker','.yarn/install-state.gz'])assert.ok(!fs.existsSync('/work/'+p));fs.writeFileSync('/work/marker','run-specific');`;
      for (const mode of [
        'first',
        'repeat',
        'yarn-control',
        'missing-archive',
        'corrupt-archive',
        'wrong-tool',
        'cancel',
        'lost-create',
      ]) {
        const owned = crypto.randomUUID();
        const resultDir = path.join(temporary, mode);
        fs.mkdirSync(resultDir, { mode: 0o777 });
        fs.chmodSync(resultDir, 0o777);
        const productionArgs = containerArguments({
          runId: owned,
          image: targetImage,
          snapshot,
          result: resultDir,
          sha: commit,
          tree: fixtureTree,
          remaining: 30000,
          checkoutRemaining: 30000,
        });
        let action = script;
        if (mode.startsWith('yarn-') || mode.endsWith('-archive')) {
          action += `\nconst archive='/work/.yarn/cache/${archive}';`;
          if (mode === 'missing-archive') action += 'fs.unlinkSync(archive);';
          if (mode === 'corrupt-archive') action += "fs.writeFileSync(archive,'corrupt bytes');";
          action += `const installed=await runManagedGateCommand(process.execPath,['.yarn/releases/yarn-4.17.1.cjs','install','--immutable','--immutable-cache','--mode=skip-build'],{cwd:'/work',capture:true,maxOutputBytes:200000,allowFailure:true});`;
          action +=
            mode === 'yarn-control'
              ? 'assert.equal(installed.exitCode,0,installed.stdout+installed.stderr);'
              : 'assert.notEqual(installed.exitCode,0);assert.match(installed.stdout+installed.stderr,/cache|checksum|archive/i);';
        }
        if (mode === 'cancel') action = 'setInterval(()=>{},1000)';
        if (mode === 'wrong-tool')
          fs.writeFileSync(
            path.join(resultDir, 'wrong-node.cjs'),
            "Object.defineProperty(process,'version',{value:'v0.0.0'});",
          );
        const args = [
          ...productionArgs.slice(0, -1),
          '--entrypoint',
          'node',
          targetImage,
          ...(mode === 'wrong-tool'
            ? ['--require', '/result/wrong-node.cjs', '/tool/scripts/ci/rehearse-source-contracts.mjs', '--container']
            : ['--input-type=module', '-e', action]),
        ];
        const abort = new AbortController();
        let timeout;
        const adapter = async (command, time) => {
          const response = await docker(command, time);
          if (mode === 'lost-create' && command[0] === 'create')
            throw new Error('simulated lost create acknowledgement');
          return response;
        };
        if (mode === 'cancel') timeout = setTimeout(() => abort.abort(new Error('fixture interruption')), 2000);
        try {
          const result = await runContainer({
            docker: adapter,
            args,
            runId: owned,
            image: targetImage,
            deadline: makeDeadline(30000, { signal: abort.signal }),
            onLog: (log) => fs.writeFileSync(path.join(resultDir, 'log.txt'), log),
          });
          fs.writeFileSync(path.join(resultDir, 'container.json'), JSON.stringify(result, null, 2));
          const logFile = path.join(resultDir, 'log.txt');
          assert.equal(
            result.outcome,
            ['wrong-tool', 'cancel', 'lost-create'].includes(mode) ? 'failed' : 'passed',
            `${result.failure}\nEvidence: ${resultDir}\n${fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : 'Container did not start'}`,
          );
          assert.equal(result.cleanup.confirmed, true, result.cleanup.error);
          if (mode === 'wrong-tool') {
            const rejected = JSON.parse(fs.readFileSync(path.join(resultDir, 'result.json'), 'utf8'));
            assert.deepEqual(
              rejected.phases.map(({ name, status }) => [name, status]),
              [['environment', 'failed']],
            );
            assert.match(rejected.failure, /Wrong Node version/);
          }
        } finally {
          clearTimeout(timeout);
        }
      }
      assert.equal(fs.readFileSync(path.join(repository, 'tracked'), 'utf8'), 'dirty');
      assert.equal(fs.readFileSync(path.join(repository, 'dist/marker'), 'utf8'), 'warm');
      complete = true;
    } finally {
      // This exact directory was allocated by mkdtemp for this test alone.
      assert.equal(path.dirname(fs.realpathSync(temporary)), fs.realpathSync(os.tmpdir()));
      if (complete) fs.rmSync(temporary, { recursive: true, force: true });
      else console.error(`Local fixture evidence retained: ${temporary}`);
    }
  },
);
