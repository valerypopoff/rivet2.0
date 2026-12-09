import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { runLocalCommand } from './local-command.mjs';

const scriptFile = fileURLToPath(import.meta.url);
const repositoryRoot = path.resolve(path.dirname(scriptFile), '../..');
export const limits = Object.freeze({
  prepare: 300_000,
  job: 480_000,
  checkout: 300_000,
  native: 120_000,
  cleanup: 60_000,
});
export const ownershipLabel = 'com.rivet.local-source.run';
const imageLabel = 'com.rivet.local-source.recipe';
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const validCommit = (value) => /^[a-f0-9]{40}$/.test(value ?? '');
const validContainer = (value) => /^[a-f0-9]{64}$/.test(value ?? '');
const yarn = '.yarn/releases/yarn-4.17.1.cjs';
const verifier = 'scripts/ci/verify-rollout-source.mjs';
// A deliberately narrow adapter, not a YAML executor. Any changed recipe must
// be reviewed before this local result can claim coverage of the CI job.
export const supportedContracts = Object.freeze({
  '.github/workflows/studio-server-source-contracts.yml':
    '391c86a043dfad8777c011e2a6e72be71b3ca758ea5f528ba01b3993ce8f3b16',
  '.github/actions/setup-yarn/action.yml': '30cb7764dd1895fdc10812167583831025f65728545a0b827a16df5414f9a448',
  'scripts/ci/install-native-provider-tools.sh': '345266a59047d38135214fc8edbef17ab9126d1fed4f257f2da380c2fd70cc8e',
});

export function assertSupportedContract(contents) {
  for (const [file, expected] of Object.entries(supportedContracts)) {
    assert.equal(
      sha256(String(contents[file] ?? '').replaceAll('\r\n', '\n')),
      expected,
      `Unsupported source job contract: ${file}`,
    );
  }
}

export function makeDeadline(milliseconds, { signal, now = () => performance.now() } = {}) {
  assert.ok(Number.isSafeInteger(milliseconds) && milliseconds > 0, 'Invalid deadline');
  const end = now() + milliseconds;
  const remaining = (cap = milliseconds) => {
    signal?.throwIfAborted();
    const value = Math.floor(Math.min(cap, end - now()));
    if (value <= 0) throw new Error('Local source check deadline expired');
    return value;
  };
  return {
    remaining,
    signal: (cap) => {
      const timeout = AbortSignal.timeout(remaining(cap));
      return signal ? AbortSignal.any([signal, timeout]) : timeout;
    },
  };
}

export function localCheckConcurrency(engine) {
  return Number.isSafeInteger(engine.cpus) &&
    Number.isSafeInteger(engine.memory) &&
    engine.cpus >= 8 &&
    engine.memory >= 18 * 1024 ** 3
    ? 2
    : 1;
}

// Independent work owns independent cleanup time. Always join running checks
// before their shared immutable snapshot or output directories can be removed.
export async function runLocalChecks(checks, { concurrency = 1, signal, now = () => performance.now() } = {}) {
  assert.ok(concurrency === 1 || concurrency === 2);
  assert.ok(checks.length <= 2);
  signal?.throwIfAborted();
  const run = async (check) => {
    signal?.throwIfAborted();
    let cleanup;
    const getCleanupDeadline = () => (cleanup ??= makeDeadline(limits.cleanup, { now }));
    signal?.addEventListener('abort', getCleanupDeadline, { once: true });
    try {
      await check(getCleanupDeadline);
      signal?.throwIfAborted();
    } finally {
      signal?.removeEventListener('abort', getCleanupDeadline);
    }
  };
  if (concurrency === 1) {
    for (const check of checks) await run(check);
    return;
  }
  const results = await Promise.allSettled(checks.map(run));
  const failures = results.filter((r) => r.status === 'rejected').map((r) => r.reason);
  if (failures.length === 1) throw failures[0];
  if (failures.length) throw new AggregateError(failures, 'Independent local checks failed');
}

// Git receives no host GIT_*, NODE_OPTIONS, cloud, or shell-startup overrides.
// The Docker client still needs the local user's context directory. None of
// this client environment is forwarded into the test container.
export function clientEnvironment(source = process.env) {
  const allowed = new Set([
    'PATH',
    'PATHEXT',
    'SYSTEMROOT',
    'WINDIR',
    'COMSPEC',
    'TEMP',
    'TMP',
    'HOME',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
  ]);
  const result = Object.fromEntries(Object.entries(source).filter(([key]) => allowed.has(key.toUpperCase())));
  return {
    ...result,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
    GIT_NO_REPLACE_OBJECTS: '1',
  };
}

export function assertLocalEngine(endpoint, info, { minimumMemoryGiB = 16 } = {}) {
  assert.ok(
    /^unix:\/\/\//.test(endpoint) || /^npipe:\/\/\/\/\.\/pipe\/docker(?:DesktopLinuxEngine|_engine)$/.test(endpoint),
    'Only a local Unix socket or Docker Desktop named pipe is supported',
  );
  assert.equal(info.OSType, 'linux', 'A Linux Docker engine is required');
  assert.ok(Number.isSafeInteger(minimumMemoryGiB) && minimumMemoryGiB > 0, 'Invalid minimum Docker memory');
  assert.ok(
    info.NCPU >= 4 && info.MemTotal >= minimumMemoryGiB * 1024 ** 3,
    `Docker needs at least four CPUs and ${minimumMemoryGiB} GiB`,
  );
}

export function resourceFacts(read = (file) => fs.readFileSync(file, 'utf8')) {
  let version = 2,
    memory,
    quota,
    period,
    affinity;
  try {
    memory = read('/sys/fs/cgroup/memory.max').trim();
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    version = 1;
    memory = read('/sys/fs/cgroup/memory/memory.limit_in_bytes').trim();
  }
  if (version === 2) {
    [quota, period] = read('/sys/fs/cgroup/cpu.max').trim().split(/\s+/);
    affinity = read('/sys/fs/cgroup/cpuset.cpus.effective').trim();
  } else {
    quota = read('/sys/fs/cgroup/cpu/cpu.cfs_quota_us').trim();
    period = read('/sys/fs/cgroup/cpu/cpu.cfs_period_us').trim();
    affinity = read('/sys/fs/cgroup/cpuset/cpuset.cpus').trim();
  }
  return {
    version,
    memory: Number(memory),
    quota: Number(quota),
    period: Number(period),
    affinity,
    parallelism: os.availableParallelism(),
  };
}

export function assertResources(facts) {
  assert.equal(facts.memory, 16 * 1024 ** 3, 'Wrong effective memory limit');
  assert.ok(facts.quota > 0 && facts.period > 0 && facts.quota / facts.period === 4, 'Wrong effective CPU quota');
  assert.equal(facts.affinity, '0-3', 'Wrong effective CPU affinity');
  assert.equal(facts.parallelism, 4, 'Node must see four available processors');
}

function saveJson(file, value) {
  fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(`${file}.tmp`, file);
}

export function readJsonArtifact(file, maximumBytes = 128 * 1024) {
  assert.ok(Number.isSafeInteger(maximumBytes) && maximumBytes > 0);
  const stat = fs.lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size < maximumBytes, 'Invalid local JSON artifact');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

// Describe only error messages and their causes, never arbitrary error properties.
export function failureMessage(error, seen = new Set()) {
  if (seen.has(error)) return '';
  seen.add(error);
  const nested = error instanceof AggregateError ? error.errors : error?.cause === undefined ? [] : [error.cause];
  return [String(error?.message ?? error), ...nested.map((cause) => failureMessage(cause, seen))]
    .filter(Boolean)
    .join('\n');
}

// Use only after work has stopped. Progress writes must still throw to stop work.
export function saveFinalResult(state, save) {
  try {
    save();
  } catch (error) {
    state.outcome = 'failed';
    state.persistenceError = failureMessage(error);
    state.failure ??= `Cannot preserve local result: ${state.persistenceError}`;
    console.error(`Cannot preserve local result: ${state.persistenceError}`);
  }
}

export async function executePhases(phases, { state, deadline, save = () => {} }) {
  for (const { name, cap, run } of phases) {
    const phase = { name, status: 'running', startedAt: new Date().toISOString() };
    const started = performance.now();
    state.phases.push(phase);
    try {
      save();
      const phaseCap = typeof cap === 'function' ? cap() : cap;
      const phaseDeadline = makeDeadline(deadline.remaining(phaseCap), { signal: deadline.signal(phaseCap) });
      await run(phaseDeadline);
      phase.status = 'passed';
    } catch (error) {
      phase.status = 'failed';
      phase.error = failureMessage(error);
      throw error;
    } finally {
      phase.durationMs = Math.round(performance.now() - started);
    }
    save();
  }
}

const gitOptions = (hooks) => [
  '--no-replace-objects',
  '-c',
  'core.longpaths=true',
  '-c',
  'core.autocrlf=false',
  '-c',
  'core.fsmonitor=false',
  '-c',
  `core.hooksPath=${hooks}`,
  '-c',
  'core.attributesFile=',
];
export async function checkoutSource({ command, sha, tree, snapshot }) {
  assert.ok(validCommit(sha) && validCommit(tree), 'Invalid source identity');
  const git = (args) => command('git', [...gitOptions(path.join(snapshot, 'no-hooks')), ...args]);
  await git(['init', '--template=', '-q']);
  await git([
    '-c',
    `safe.directory=${snapshot}`,
    '-c',
    'protocol.file.allow=always',
    'fetch',
    '--depth=1',
    '--no-tags',
    pathToFileURL(snapshot).href,
    sha,
  ]);
  await git(['-c', 'advice.detachedHead=false', 'checkout', '--detach', 'FETCH_HEAD']);
  assert.equal((await git(['rev-parse', 'HEAD'])).trim(), sha, 'Wrong checked-out commit');
  assert.equal((await git(['rev-parse', 'HEAD^{tree}'])).trim(), tree, 'Wrong checked-out tree');
  assert.equal((await git(['status', '--porcelain', '--untracked-files=all'])).trim(), '', 'Checkout is not clean');
}

function assertNoBuildState(work, { fresh = false } = {}) {
  for (const entry of fs.readdirSync(path.join(work, 'packages'), { withFileTypes: true })) {
    if (entry.isDirectory())
      assert.ok(
        !fs.existsSync(path.join(work, 'packages', entry.name, 'dist')),
        `Unexpected workspace dist: ${entry.name}`,
      );
  }
  if (fresh)
    for (const entry of ['.yarn/unplugged', '.yarn/install-state.gz'])
      assert.ok(!fs.existsSync(path.join(work, entry)), `Inherited installation state: ${entry}`);
}

async function runInside() {
  const sha = process.env.SOURCE_SHA,
    tree = process.env.SOURCE_TREE;
  const state = { source: { sha, tree }, phases: [], outcome: 'failed' };
  const save = () => saveJson('/result/result.json', state);
  const work = '/work';
  const ownGitOptions = gitOptions('/snapshot.git/no-hooks');
  const environment = {
    PATH: '/opt/node/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
    HOME: '/home/runner',
    CI: 'true',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
    GIT_NO_REPLACE_OBJECTS: '1',
    RUNNER_TEMP: '/tmp/rehearsal',
    KUBECTL_VERSION: 'v1.36.6',
    HELM_VERSION: 'v3.22.1',
  };
  // Bound transport/startup time too; once initialized, use monotonic clocks.
  const deadline = makeDeadline(
    Math.floor(Math.min(Number(process.env.JOB_REMAINING_MS), Number(process.env.JOB_EXPIRES_AT) - Date.now())),
  );
  const checkoutDeadline = makeDeadline(
    Math.floor(
      Math.min(Number(process.env.CHECKOUT_REMAINING_MS), Number(process.env.CHECKOUT_EXPIRES_AT) - Date.now()),
    ),
  );
  const command = async (program, args, phaseDeadline, capture = false) => {
    const result = await runLocalCommand(program, args, {
      cwd: work,
      env: environment,
      phaseDeadline,
      capture,
      settleTree: true,
      allowFailure: true,
      ...(capture ? { maxOutputBytes: 128 * 1024 } : {}),
    });
    if (result.exitCode !== 0) throw new Error(`${program} ${args.join(' ')} exited ${result.exitCode}`);
    return result.stdout;
  };
  const node = (args, time) => command(process.execPath, args, time);
  try {
    await executePhases(
      [
        {
          name: 'environment',
          run: async (time) => {
            assert.equal(process.version, 'v24.22.1', 'Wrong Node version');
            assert.equal(process.platform, 'linux');
            assert.equal(process.arch, 'x64');
            assert.equal(process.getuid(), 1001);
            const release = fs.readFileSync('/etc/os-release', 'utf8');
            assert.match(release, /^ID=ubuntu$/m);
            assert.match(release, /^VERSION_ID="26\.04"$/m);
            state.environment = { node: process.version, resources: resourceFacts() };
            assertResources(state.environment.resources);
            await command(
              'bash',
              [
                '-c',
                'set -e; for tool in bash curl git gzip tar xz ps setsid openssl find sed unzip; do command -v "$tool"; done; ps -eo pid=,ppid=,args= >/dev/null; unzip -v >/dev/null',
              ],
              time,
            );
            state.environment.git = (await command('git', ['--version'], time, true)).trim();
          },
        },
        {
          name: 'checkout',
          cap: () => checkoutDeadline.remaining(),
          run: async (time) => {
            await checkoutSource({
              sha,
              tree,
              snapshot: '/snapshot.git',
              command: (program, args) => command(program, args, time, true),
            });
            assertSupportedContract(
              Object.fromEntries(
                Object.keys(supportedContracts).map((file) => [file, fs.readFileSync(path.join(work, file), 'utf8')]),
              ),
            );
            assertNoBuildState(work, { fresh: true });
          },
        },
        { name: 'tracked-loaders', run: (time) => node(['scripts/checks/check-pnp-install-state.mjs'], time) },
        {
          name: 'install',
          run: (time) => node([yarn, 'install', '--immutable', '--immutable-cache', '--mode=skip-build'], time),
        },
        { name: 'fresh-loaders', run: (time) => node(['scripts/checks/check-pnp-install-state.mjs', '--fresh'], time) },
        { name: 'formatting', run: (time) => node([yarn, 'prettier:check'], time) },
        { name: 'source', run: (time) => node([yarn, 'node', verifier], time) },
        {
          name: 'native-setup',
          cap: limits.native,
          run: async (time) => {
            fs.mkdirSync(environment.RUNNER_TEMP, { recursive: true });
            await command('bash', ['scripts/ci/install-native-provider-tools.sh'], time);
            const tools = `${environment.RUNNER_TEMP}/rivet-provider-tools`;
            environment.PATH = `${tools}:${environment.PATH}`;
            environment.RIVET_K8S_HELM_BIN = `${tools}/helm`;
            state.environment.kubectl = JSON.parse(
              await command('kubectl', ['version', '--client=true', '-o', 'json'], time, true),
            ).clientVersion.gitVersion;
            state.environment.helm = (
              await command('helm', ['version', '--template', '{{.Version}}'], time, true)
            ).trim();
            assert.equal(state.environment.kubectl, 'v1.36.6');
            assert.equal(state.environment.helm, 'v3.22.1');
          },
        },
        {
          name: 'native',
          cap: limits.native,
          run: (time) => node([yarn, 'node', verifier, '--native-provider'], time),
        },
        {
          name: 'integrity',
          run: async (time) => {
            assert.equal((await command('git', [...ownGitOptions, 'rev-parse', 'HEAD'], time, true)).trim(), sha);
            assert.equal(
              (
                await command('git', [...ownGitOptions, 'status', '--porcelain', '--untracked-files=all'], time, true)
              ).trim(),
              '',
              'Source changed during verification',
            );
            assertNoBuildState(work);
          },
        },
      ],
      { state, deadline, save },
    );
    state.outcome = 'passed';
  } catch (error) {
    state.failure = failureMessage(error);
    console.error(state.failure);
  } finally {
    saveFinalResult(state, save);
  }
  if (state.outcome !== 'passed') process.exitCode = 1;
}

export function containerArguments({ runId, image, snapshot, result, sha, tree, remaining, checkoutRemaining }) {
  assert.match(runId, /^[a-f0-9-]{36}$/);
  assert.match(image, /^sha256:[a-f0-9]{64}$/);
  assert.ok(validCommit(sha) && validCommit(tree));
  for (const directory of [snapshot, result])
    assert.ok(!directory.includes(','), 'Docker bind paths cannot contain commas');
  return [
    'create',
    '--name',
    `rivet-local-source-${runId}`,
    '--label',
    `${ownershipLabel}=${runId}`,
    '--cpuset-cpus=0-3',
    '--cpus=4',
    '--memory=16g',
    '--memory-swap=16g',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    '--log-driver',
    'json-file',
    '--log-opt',
    'max-size=8m',
    '--log-opt',
    'max-file=1',
    '--env',
    `SOURCE_SHA=${sha}`,
    '--env',
    `SOURCE_TREE=${tree}`,
    '--env',
    `JOB_REMAINING_MS=${remaining}`,
    '--env',
    `CHECKOUT_REMAINING_MS=${checkoutRemaining}`,
    '--env',
    `JOB_EXPIRES_AT=${Date.now() + remaining}`,
    '--env',
    `CHECKOUT_EXPIRES_AT=${Date.now() + checkoutRemaining}`,
    '--mount',
    `type=bind,source=${snapshot},target=/snapshot.git,readonly`,
    '--mount',
    `type=bind,source=${result},target=/result`,
    image,
  ];
}

export async function cleanupContainers({ docker, runId, image, deadline, created, uncertainCreate }) {
  const result = { confirmed: false, removed: [] };
  try {
    const list = async () => {
      const response = await docker(
        ['ps', '-aq', '--no-trunc', '--filter', `label=${ownershipLabel}=${runId}`],
        deadline,
      );
      assert.equal(response.exitCode, 0, 'Cannot observe owned containers');
      const ids = response.stdout.trim().split(/\s+/).filter(Boolean);
      for (const id of ids) assert.ok(validContainer(id), 'Invalid observed container ID');
      return ids;
    };
    const ids = await list();
    if (created) assert.ok(ids.includes(created), 'Acknowledged container disappeared before cleanup observation');
    if (uncertainCreate && !ids.length)
      throw new Error('Create reply was lost and no container was observed; cleanup is unconfirmed');
    for (const id of ids) {
      const inspected = await docker(['inspect', id], deadline);
      assert.equal(inspected.exitCode, 0, 'Cannot inspect owned container');
      const [container] = JSON.parse(inspected.stdout);
      assert.equal(container.Id, id);
      assert.equal(container.Config.Labels[ownershipLabel], runId, 'Foreign container label');
      assert.equal(container.Image, image, 'Unexpected owned container image');
      result.state = container.State;
      // Container removal kills only the processes in this disposable namespace.
      const removed = await docker(['rm', '--force', id], deadline);
      assert.equal(removed.exitCode, 0, 'Owned container removal failed');
      result.removed.push(id);
    }
    assert.deepEqual(await list(), [], 'Owned containers remain after cleanup');
    result.confirmed = true;
  } catch (error) {
    result.error = failureMessage(error);
  }
  return result;
}

export async function runContainer({
  docker,
  args,
  runId,
  image,
  deadline,
  onLog = () => {},
  cleanupMs = limits.cleanup,
  getCleanupDeadline,
}) {
  const result = { outcome: 'failed' };
  let attempted = false,
    uncertainCreate = false;
  try {
    attempted = true;
    uncertainCreate = true;
    const created = await docker(args, deadline);
    assert.equal(created.exitCode, 0, `Container creation failed: ${created.stderr}`);
    result.containerId = created.stdout.trim();
    assert.ok(validContainer(result.containerId), 'Invalid container creation response');
    uncertainCreate = false;
    const run = await docker(['start', '--attach', result.containerId], deadline);
    result.exitCode = run.exitCode;
    try {
      onLog(run.stdout + run.stderr);
    } catch (error) {
      result.logError = failureMessage(error);
    }
    if (run.exitCode !== 0) throw new Error(`Source job container exited ${run.exitCode}`);
    if (result.logError) throw new Error(`Cannot preserve source job log: ${result.logError}`);
    result.outcome = 'passed';
  } catch (error) {
    result.failure = failureMessage(error);
  } finally {
    const cleanupDeadline = getCleanupDeadline?.() ?? makeDeadline(cleanupMs);
    // A lost attach reply must not lose the original phase's diagnostics.
    if (result.containerId && result.exitCode === undefined) {
      try {
        const logs = await docker(['logs', '--tail', '20000', result.containerId], cleanupDeadline);
        onLog(logs.stdout + logs.stderr);
      } catch (error) {
        result.logError = failureMessage(error);
      }
    }
    result.cleanup = attempted
      ? await cleanupContainers({
          docker,
          runId,
          image,
          deadline: cleanupDeadline,
          created: result.containerId,
          uncertainCreate,
        })
      : { confirmed: true, removed: [] };
    if (!result.cleanup.confirmed) {
      result.outcome = 'failed';
      result.failure ??= result.cleanup.error ?? 'Container cleanup is unconfirmed';
    }
  }
  return result;
}

const toolFiles = [
  'scripts/ci/rehearse-source-contracts.mjs',
  'scripts/ci/rehearse-browser-contracts.mjs',
  'scripts/ci/rehearse-release-contracts.mjs',
  'scripts/ci/local-test-checks.mjs',
  'scripts/ci/local-command.mjs',
  'scripts/ci/local-fixture-diagnostics.mjs',
  'scripts/ci/local-source/Dockerfile',
  'deploy/studio-server/scripts/lib/managed-gate-command.mjs',
  'deploy/studio-server/scripts/lib/owned-command-tree.mjs',
  'deploy/studio-server/scripts/lib/k8s-tools.mjs',
];

export async function prepareToolImage({ buildContext, docker, deadline, onLog = () => {} }) {
  fs.mkdirSync(buildContext);
  const hash = crypto.createHash('sha256');
  for (const file of toolFiles) {
    const bytes = fs.readFileSync(path.join(repositoryRoot, file));
    hash.update(file).update('\0').update(bytes);
    const destination = path.join(buildContext, file === 'scripts/ci/local-source/Dockerfile' ? 'Dockerfile' : file);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.writeFileSync(destination, bytes);
  }
  const recipe = hash.digest('hex'),
    tag = `rivet-local-source:${recipe.slice(0, 24)}`;
  let inspected = await docker(['image', 'inspect', tag], deadline);
  if (inspected.exitCode !== 0) {
    assert.match(inspected.stderr, /No such image/i, 'Image lookup failed for an unknown reason');
    const built = await docker(
      ['build', '--platform', 'linux/amd64', '--label', `${imageLabel}=${recipe}`, '-t', tag, buildContext],
      deadline,
    );
    onLog(built.stdout + built.stderr);
    assert.equal(built.exitCode, 0, 'Tool image build failed; see preparation.log');
    inspected = await docker(['image', 'inspect', tag], deadline);
  }
  assert.equal(inspected.exitCode, 0, 'Tool image inspection failed');
  const [image] = JSON.parse(inspected.stdout);
  assert.equal(image.Os, 'linux');
  assert.equal(image.Architecture, 'amd64');
  assert.equal(image.Config.Labels[imageLabel], recipe, 'Tool image recipe mismatch');
  return { recipe, tag, image: image.Id };
}

export function assertSuccessfulResult(container, job, source) {
  if (job?.source?.sha === source.sha && job.source.tree === source.tree && job.outcome === 'failed')
    assert.fail(
      [job.failure ?? 'Source job failed', container.failure, container.cleanup?.error].filter(Boolean).join('\n'),
    );
  assert.equal(container.outcome, 'passed', container.failure ?? container.cleanup.error);
  assert.equal(container.cleanup.confirmed, true, 'Container cleanup is not confirmed');
  assert.equal(container.cleanup.state?.Status, 'exited', 'Container has not exited');
  assert.equal(container.cleanup.state?.Running, false, 'Container is still running');
  assert.equal(container.cleanup.state?.ExitCode, 0, 'Docker did not observe a successful container exit');
  assert.ok(job, 'Missing job result');
  assert.deepEqual(job.source, source);
  assert.equal(job.outcome, 'passed');
  assert.deepEqual(
    job.phases.map(({ name, status }) => [name, status]),
    [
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
    ].map((name) => [name, 'passed']),
  );
}

export async function runLocal({
  sha,
  output,
  context = process.platform === 'win32' ? 'desktop-linux' : 'default',
  signal,
  browserShard,
  prePush = false,
  base,
}) {
  signal?.throwIfAborted();
  assert.ok(prePush || base === undefined, '--base requires --pre-push');
  if (prePush) {
    assert.match(base ?? '', /^[a-f0-9]{40}$/, 'Pre-push requires an explicit full base commit');
    assert.equal(process.versions.node.split('.')[0], '24', 'Pre-push checks require Node 24');
  }
  if (browserShard !== undefined) {
    const { assertBrowserSelection } = await import('./rehearse-browser-contracts.mjs');
    assertBrowserSelection(browserShard);
  }
  assert.ok(validCommit(sha), 'Use an explicit, full lowercase commit SHA');
  assert.match(context, /^[a-zA-Z0-9_.-]+$/, 'Invalid Docker context');
  const started = performance.now(),
    runId = crypto.randomUUID();
  const artifactsRoot = path.join(repositoryRoot, 'artifacts/local-ci');
  fs.mkdirSync(artifactsRoot, { recursive: true });
  assert.equal(fs.realpathSync(artifactsRoot), artifactsRoot, 'Artifacts root must not be a symlink');
  output = path.resolve(output ?? path.join(artifactsRoot, runId));
  assert.equal(path.dirname(output), artifactsRoot, 'Output must be a new direct child of artifacts/local-ci');
  fs.mkdirSync(output); // Never reuse an earlier run's source or evidence.
  const resultDir = path.join(output, 'runtime');
  fs.mkdirSync(resultDir, { mode: 0o777 });
  fs.chmodSync(resultDir, 0o777);
  const hooks = path.join(output, 'no-hooks');
  fs.mkdirSync(hooks);
  const state = { runId, source: { sha }, outcome: 'failed', phases: [], localDiagnosticOnly: true, output };
  const save = () => saveJson(path.join(output, 'summary.json'), state);
  save();
  console.log(`Local source check: ${output}`);
  const environment = clientEnvironment();
  const command = (program, args, deadline, cwd = repositoryRoot, maximum = 8 * 1024 * 1024, killAfterMs = 5000) =>
    runLocalCommand(program, args, {
      cwd,
      env: environment,
      phaseDeadline: deadline,
      maxOutputBytes: maximum,
      killAfterMs,
      allowFailure: true,
    });
  const git = async (args, deadline, cwd, raw = false) => {
    const result = await command('git', [...gitOptions(hooks), ...args], deadline, cwd);
    if (result.exitCode) throw new Error(`Git failed: ${result.stderr}`);
    return raw ? result.stdout : result.stdout.trim();
  };
  const docker = (args, deadline, { maxOutputBytes, killAfterMs } = {}) =>
    command('docker', ['--context', context, ...args], deadline, repositoryRoot, maxOutputBytes, killAfterMs);
  const snapshot = path.join(output, 'snapshot.git'),
    buildContext = path.join(output, 'tool-context');
  let cleanupDeadline;
  const getCleanupDeadline = () => (cleanupDeadline ??= makeDeadline(limits.cleanup));
  const watchers = [];
  const watchDeadline = (deadline) => {
    const expiration = deadline.signal();
    expiration.addEventListener('abort', getCleanupDeadline, { once: true });
    const stop = () => expiration.removeEventListener('abort', getCleanupDeadline);
    watchers.push(stop);
    return stop;
  };
  signal?.addEventListener('abort', getCleanupDeadline, { once: true });
  const preparationDeadline = makeDeadline(limits.prepare, { signal });
  const stopPreparationClock = watchDeadline(preparationDeadline);
  try {
    await executePhases(
      [
        {
          name: 'prepare',
          run: async (time) => {
            assert.equal(
              await git(['rev-parse', '--verify', `${sha}^{commit}`], time),
              sha,
              'Commit did not resolve exactly',
            );
            state.source.tree = await git(['rev-parse', `${sha}^{tree}`], time);
            if (prePush) {
              const { readPrePushSelection } = await import('./rehearse-release-contracts.mjs');
              state.prePush = await readPrePushSelection({
                git: (args) => git(args, time, undefined, true),
                base,
                sha,
                browserShard,
              });
            }
            const contents = {};
            for (const file of Object.keys(supportedContracts))
              contents[file] = await git(['show', `${sha}:${file}`], time, undefined, true);
            assertSupportedContract(contents);
            const endpoint = await docker(
              ['context', 'inspect', context, '--format', '{{json .Endpoints.docker.Host}}'],
              time,
            );
            assert.equal(endpoint.exitCode, 0, 'Cannot inspect Docker context');
            const info = await docker(['info', '--format', '{{json .}}'], time);
            assert.equal(info.exitCode, 0, 'Cannot inspect Docker engine');
            const engine = JSON.parse(info.stdout);
            assertLocalEngine(JSON.parse(endpoint.stdout), engine);
            state.engine = {
              context,
              endpoint: JSON.parse(endpoint.stdout),
              os: engine.OSType,
              cpus: engine.NCPU,
              memory: engine.MemTotal,
            };
            state.wrapper = await prepareToolImage({
              buildContext,
              docker,
              deadline: time,
              onLog: (log) => fs.writeFileSync(path.join(output, 'preparation.log'), log),
            });
          },
        },
      ],
      { state, deadline: preparationDeadline, save },
    );
    stopPreparationClock();
    const job = makeDeadline(limits.job, { signal });
    const stopJobClock = watchDeadline(job);
    const checkout = makeDeadline(Math.min(limits.checkout, job.remaining()), { signal });
    await executePhases(
      [
        {
          name: 'snapshot',
          run: async (time) => {
            await git(['init', '--bare', '--template=', snapshot], time);
            fs.mkdirSync(path.join(snapshot, 'no-hooks'));
            await git(
              [
                '-c',
                'protocol.file.allow=always',
                'fetch',
                '--depth=1',
                '--no-tags',
                '--no-recurse-submodules',
                repositoryRoot,
                `${sha}:refs/heads/source`,
              ],
              time,
              snapshot,
            );
            assert.ok(
              !fs.existsSync(path.join(snapshot, 'objects/info/alternates')),
              'Snapshot must be self-contained',
            );
            assert.equal(await git(['rev-parse', 'refs/heads/source'], time, snapshot), sha);
          },
        },
      ],
      { state, deadline: checkout, save },
    );
    state.container = await runContainer({
      docker,
      runId,
      image: state.wrapper.image,
      deadline: job,
      getCleanupDeadline,
      args: containerArguments({
        runId,
        image: state.wrapper.image,
        snapshot,
        result: resultDir,
        sha,
        tree: state.source.tree,
        remaining: job.remaining(),
        checkoutRemaining: checkout.remaining(),
      }),
      onLog: (log) => fs.writeFileSync(path.join(output, 'job.log'), log),
    });
    const resultFile = path.join(resultDir, 'result.json');
    if (fs.existsSync(resultFile)) {
      try {
        state.job = readJsonArtifact(resultFile);
      } catch (error) {
        state.resultError = failureMessage(error);
      }
    }
    assertSuccessfulResult(state.container, state.job, state.source);
    stopJobClock();
    const checks = [];
    if (prePush)
      checks.push(async (getCleanupDeadline) => {
        const { runProcessPhase } = await import('./rehearse-release-contracts.mjs');
        state.process = await runProcessPhase({
          docker,
          snapshot,
          source: state.source,
          output,
          image: state.wrapper.image,
          signal,
          getCleanupDeadline,
          coreFiles: state.prePush.coreFiles,
        });
        assert.equal(state.process.outcome, 'passed', state.process.failure ?? state.process.cleanup?.error);
      });
    if (browserShard !== undefined || prePush)
      checks.push(async (getCleanupDeadline) => {
        const { runBrowserPhase } = await import('./rehearse-browser-contracts.mjs');
        const host = await runBrowserPhase({
          snapshot,
          source: state.source,
          output,
          context,
          shard: browserShard,
          signal,
          getCleanupDeadline,
          managedData: prePush,
        });
        if (browserShard !== undefined) state.browser = host;
        else state.managedDataHost = host;
        if (prePush) state.managedData = host.managedData;
        assert.equal(host.outcome, 'passed', host.failure ?? host.cleanup.error);
      });
    cleanupDeadline = undefined;
    state.checkConcurrency = checks.length > 1 ? localCheckConcurrency(state.engine) : 1;
    save();
    await runLocalChecks(checks, { concurrency: state.checkConcurrency, signal });
    if (prePush) (await import('./rehearse-release-contracts.mjs')).assertPrePushResult(state);
    state.outcome = 'passed';
  } catch (error) {
    state.failure = failureMessage(error);
    if (error instanceof AggregateError) state.failures = error.errors.map((cause) => failureMessage(cause));
  } finally {
    for (const stop of watchers) stop();
    signal?.removeEventListener('abort', getCleanupDeadline);
    const cleanup = getCleanupDeadline();
    state.filesCleanup = { confirmed: false };
    try {
      assert.ok(
        !state.container || state.container.cleanup.confirmed,
        'Retaining local evidence because container cleanup is unconfirmed',
      );
      assert.ok(
        !state.browser || state.browser.cleanup.confirmed,
        'Retaining browser checkout because cleanup is unconfirmed',
      );
      assert.ok(
        !state.process || state.process.cleanup.confirmed,
        'Retaining process inputs because fixture cleanup is unconfirmed',
      );
      assert.ok(
        !state.managedDataHost || state.managedDataHost.managedCleanup.confirmed,
        'Retaining managed checkout because fixture cleanup is unconfirmed',
      );
      assert.ok(
        !state.browser?.managedCleanup || state.browser.managedCleanup.confirmed,
        'Retaining browser checkout because managed fixture cleanup is unconfirmed',
      );
      for (const directory of [
        snapshot,
        buildContext,
        hooks,
        path.join(output, 'browser-checkout'),
        path.join(output, 'managed-checkout'),
        path.join(output, 'process-input'),
      ]) {
        if (!fs.existsSync(directory)) continue;
        // Resolve and check the exact Windows deletion target before spawning it.
        assert.equal(fs.realpathSync(path.dirname(directory)), output);
        assert.ok(!fs.lstatSync(directory).isSymbolicLink());
        assert.equal(fs.realpathSync(directory), directory);
        const removed = await command(
          process.execPath,
          ['-e', 'require("node:fs").rmSync(process.argv[1], {recursive:true, force:true})', directory],
          cleanup,
        );
        assert.equal(removed.exitCode, 0, 'Local temporary-directory cleanup failed');
      }
      state.filesCleanup.confirmed = true;
    } catch (error) {
      state.filesCleanup.error = failureMessage(error);
      state.failure ??= state.filesCleanup.error;
      state.outcome = 'failed';
    }
    state.durationMs = Math.round(performance.now() - started);
    saveFinalResult(state, save);
  }
  console.log(`${state.outcome}: ${path.join(output, 'summary.json')}`);
  return state;
}

async function main() {
  const { values } = parseArgs({
    options: {
      help: { type: 'boolean' },
      container: { type: 'boolean' },
      sha: { type: 'string' },
      output: { type: 'string' },
      context: { type: 'string' },
      'browser-shard': { type: 'string' },
      'pre-push': { type: 'boolean' },
      base: { type: 'string' },
      'process-contract': { type: 'boolean' },
    },
  });
  if (values.help) {
    console.log(
      'Usage: node scripts/ci/rehearse-source-contracts.mjs --sha <full-commit-sha> [--pre-push --base <full-base-sha>] [--browser-shard 1/7] [--output artifacts/local-ci/<new-name>] [--context <local-docker-context>]\nPre-push requires source/native, real managed-data and compiled Linux process checks; UI changes require an explicit browser shard. Local diagnostic only; no publication or deployment.',
    );
    return;
  }
  if (values.container) {
    assert.equal(
      scriptFile,
      '/tool/scripts/ci/rehearse-source-contracts.mjs',
      'Container mode requires the isolated tool image',
    );
    if (values['process-contract']) await (await import('./rehearse-release-contracts.mjs')).runProcessInside();
    else await runInside();
    return;
  }
  const abort = new AbortController();
  assert.ok(!values['process-contract'], '--process-contract requires the isolated tool container');
  const interrupt = () => abort.abort(new Error('Local source check interrupted'));
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  try {
    process.exitCode =
      (
        await runLocal({
          ...values,
          prePush: values['pre-push'],
          browserShard: values['browser-shard'],
          signal: abort.signal,
        })
      ).outcome === 'passed'
        ? 0
        : 1;
  } finally {
    process.removeListener('SIGINT', interrupt);
    process.removeListener('SIGTERM', interrupt);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === scriptFile) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
