import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const rootDependencyFiles = new Set(['.pnp.cjs', '.pnp.loader.mjs', '.yarnrc.yml', 'package.json', 'yarn.lock']);

const studioFiles = new Set([
  '.dockerignore',
  'tsconfig.base.json',
  'scripts/build-wrapper-target.mjs',
  'scripts/ci-timing.mjs',
  'scripts/checks/check-package-manager.mjs',
  'scripts/checks/check-pnp-install-state.mjs',
  'scripts/checks/check-ci-workflows.mjs',
  'scripts/checks/check-rollout-entrypoints.mjs',
  'scripts/build-and-publish-qualification-images.mjs',
  'scripts/qualification-image-publication.mjs',
]);

const studioRuntimePrefixes = [
  '.github/',
  '.yarn/',
  'deploy/studio-server/',
  'packages/app/',
  'packages/app-executor/',
  'packages/core/',
  'packages/evaluations/',
  'packages/node/',
  'packages/studio-server-',
  'scripts/ci/',
];

const desktopPrefixes = [
  '.github/desktop-prebuilt.conf.json',
  '.github/workflows/desktop-release.yml',
  '.yarn/',
  '.github/actions/',
  '.github/scripts/',
  '.github/workflows/developer-windows-release.yml',
  '.github/workflows/official-windows-release.yml',
  'packages/app/',
  'packages/app-executor/',
  'packages/core/',
  'packages/docs/',
  'packages/evaluations/',
  'packages/node/',
  'scripts/build-wrapper-target.mjs',
  'scripts/ci/desktop-web-artifact.mjs',
  'scripts/ci/desktop-build-evidence.mjs',
  'scripts/ci/desktop-release-plan.mjs',
  'scripts/ci/ci-change-policy.mjs',
  'scripts/checks/check-graph-builder',
  'scripts/sync-desktop-version.mjs',
];

const npmPrefixes = [
  '.yarn/',
  '.github/actions/setup-yarn/',
  '.github/workflows/publish-npm-packages.yml',
  'packages/cli/',
  'packages/core/',
  'packages/evaluations/',
  'packages/node/',
  'scripts/build-wrapper-target.mjs',
  'scripts/create-built-package-artifacts.mjs',
  'scripts/publish-npm-packages.mjs',
];

const fullKubernetesPrefixes = [
  '.github/workflows/studio-server-ha-scenario.yml',
  'scripts/ci/ha-',
  '.github/workflows/studio-server-images.yml',
  'deploy/studio-server/compose/',
  'deploy/studio-server/helm/',
  'deploy/studio-server/kubernetes-test/',
  'deploy/studio-server/images/',
  'deploy/studio-server/scripts/candidate-image-smoke',
  'deploy/studio-server/scripts/dev-kubernetes',
  'deploy/studio-server/scripts/ensure-k8s-tools',
  'deploy/studio-server/scripts/kind-',
  'deploy/studio-server/scripts/kubernetes-',
  'deploy/studio-server/scripts/lib/kubernetes-',
  'deploy/studio-server/scripts/prod-docker',
  'deploy/studio-server/scripts/verify-kubernetes',
  'packages/studio-server-api/src/routes/workflows/managed/schema-migrations.ts',
  'packages/studio-server-api/src/tests/kubernetes-',
];

// Real scheduler placement cannot be established by a process test.
// App/browser/storage changes do not select it. NetworkPolicy acceptance
// belongs to the target dataplane, not a different CNI installed only in CI.
const adapterCommon = [
  '.github/workflows/studio-server-kubernetes-adapters.yml',
  'scripts/ci/ci-change-policy.',
  'deploy/studio-server/scripts/lib/ci-kubernetes-toolchain.',
  'deploy/studio-server/scripts/verify-proxy-bridge-network.',
];
const schedulingPaths = [
  ...adapterCommon,
  'deploy/studio-server/helm/',
  'deploy/studio-server/scripts/verify-ha-scheduling.',
  'deploy/studio-server/scripts/lib/ha-scheduling-fixture.',
];

function matches(pathName, prefixes) {
  return rootDependencyFiles.has(pathName) || prefixes.some((prefix) => pathName.startsWith(prefix));
}

const isDeveloperDoc = (file) => /^(?:developer-docs\/.+|AGENTS|README)\.md$/.test(file);

const isDeployOnly = (file) =>
  /^deploy\/studio-server\/(?:deploy|smoke|images)(?:\.test)?\.mjs$/.test(file) ||
  file.startsWith('deploy/studio-server/installations/') ||
  file.startsWith('deploy/studio-server/fixtures/') ||
  file === '.github/workflows/deploy-studio-server.yml' ||
  file === '.github/workflows/studio-server-images.yml';

// Skip entire suites only for known independent inputs. Unknown and empty
// diffs keep verification. Public docs can also produce a desktop release.
export function buildSelection(files, full = false) {
  const all = { product: true, workspace: true, studio: true, audits: true };
  if (full || !files.length) return all;
  const paths = files
    .map((file) => file.replaceAll('\\', '/').replace(/^\.\//, ''))
    .filter((file) => !isDeveloperDoc(file));
  if (!paths.length) return { product: false, workspace: false, studio: false, audits: false };
  if (paths.every(isDeployOnly)) return { product: true, workspace: false, studio: false, audits: false };
  if (paths.some(isDeployOnly)) return all;
  return {
    ...all,
    workspace: paths.some((file) => !/^packages\/studio-server-|^deploy\/studio-server\//.test(file)),
    studio: paths.some((file) => !/^packages\/(?:docs|cli)\/(?!package\.json$)/.test(file)),
  };
}

export function classifyChangedPaths(changedPaths) {
  const normalized = [...new Set(changedPaths.map((value) => value.replaceAll('\\', '/').replace(/^\.\//, '')))].sort();
  const studio = normalized.some(
    (file) =>
      studioFiles.has(file) || /^packages\/[^/]+\/package\.json$/.test(file) || matches(file, studioRuntimePrefixes),
  );
  return {
    deployTooling: normalized.some(
      (file) =>
        file.startsWith('deploy/') ||
        file.startsWith('.github/') ||
        file.startsWith('scripts/ci/') ||
        file.startsWith('scripts/checks/check-ci-workflows.') ||
        file.startsWith('scripts/checks/check-rollout-entrypoints.') ||
        file.endsWith('/schema-migrations.ts'),
    ),
    studioServer: studio,
    studioImages: studio,
    desktop: normalized.some((pathName) => matches(pathName, desktopPrefixes)),
    npm: normalized.some((pathName) => matches(pathName, npmPrefixes)),
    fullKubernetes: normalized.some((pathName) => matches(pathName, fullKubernetesPrefixes)),
    kubernetesScheduling: normalized.some((pathName) => schedulingPaths.some((prefix) => pathName.startsWith(prefix))),
  };
}

function readEvent() {
  const eventPath = process.env.GITHUB_EVENT_PATH;
  return eventPath && fs.existsSync(eventPath) ? JSON.parse(fs.readFileSync(eventPath, 'utf8')) : {};
}

export function resolveDiffRange(eventName, event, env = process.env) {
  if (eventName === 'pull_request' || eventName === 'pull_request_target') {
    const base = event.pull_request?.base?.sha;
    const head =
      eventName === 'pull_request' && /^refs\/pull\/\d+\/merge$/.test(env.GITHUB_REF)
        ? env.GITHUB_SHA
        : event.pull_request?.head?.sha;
    return base && head ? [base, head] : null;
  }
  if (eventName === 'push') {
    const before = event.before;
    const after = event.after ?? process.env.GITHUB_SHA;
    if (!before || /^0+$/.test(before) || !after) {
      return null;
    }
    return [before, after];
  }
  return null;
}

export function listChangedPaths(base, head, cwd = rootDir) {
  // Treat renames as deletion + addition so moving a file outside a package
  // still verifies the package that lost it. NUL delimiters preserve filenames.
  return execFileSync('git', ['diff', '--name-only', '--no-renames', '-z', base, head, '--'], {
    cwd,
    encoding: 'utf8',
  })
    .split('\0')
    .filter(Boolean);
}

export function ensureDiffCommits(base, head, cwd = rootDir) {
  // Checkout is shallow. Fetch only missing event endpoints, not years of
  // deleted zero-install archives. Never infer a multi-commit push from HEAD~1.
  const commits = [...new Set([base, head])];
  for (const commit of commits) {
    if (!/^[a-f\d]{40}$/i.test(commit)) throw new Error('CI diff endpoints must be full commit SHAs.');
  }
  for (const commit of commits) {
    try {
      // Sparse checkout is a partial clone. An existence probe must not lazily
      // fetch the endpoint (and its unbounded parents) before our depth=1 fetch.
      execFileSync('git', ['cat-file', '-e', `${commit}^{commit}`], {
        cwd,
        stdio: 'ignore',
        env: { ...process.env, GIT_NO_LAZY_FETCH: '1' },
      });
    } catch {
      execFileSync('git', ['fetch', '--no-tags', '--depth=1', '--filter=blob:none', 'origin', commit], {
        cwd,
        stdio: 'inherit',
      });
    }
  }
}

// A protected main merge can reuse PR verification only for the exact reviewed
// tree. The checkout includes both parents. Squashes and changed merges run full.
function matchesMergedHead([before, head], cwd) {
  if (![before, head].every((sha) => /^[a-f\d]{40}$/i.test(sha))) return false;
  const git = (...args) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  try {
    const [tree, first, second, extra] = git('show', '-s', '--format=%T %P', head).split(' ');
    return first === before && !!second && !extra && tree === git('rev-parse', `${second}^{tree}`);
  } catch {
    return false;
  }
}

export function selectBuildJobs(files, { eventName, ref, range, full = false, cwd = rootDir }) {
  const push = eventName === 'push';
  const main = push && ref === 'refs/heads/main';
  const verifiedMerge = main && !full && range && matchesMergedHead(range, cwd);
  const all = full || !files.length || (main && !verifiedMerge);
  const selected = buildSelection(files, all);
  const light = !all && (verifiedMerge || (push && ref === 'refs/heads/develop'));
  return {
    ...selected,
    tests: !light && selected.workspace,
    studio: !light && selected.studio,
    audits: !light && selected.audits,
    deploy_tooling: !light && (all || classifyChangedPaths(files).deployTooling),
  };
}

function appendOutput(name, value) {
  if (process.env.GITHUB_OUTPUT) {
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
  } else {
    console.log(`${name}=${value}`);
  }
}

function main() {
  const args = process.argv.slice(2);
  const force = args.includes('--force') || process.env.RIVET_CI_FORCE === 'true';
  const eventName = process.env.GITHUB_EVENT_NAME ?? '';
  const event = readEvent();
  const range = resolveDiffRange(eventName, event);
  const runEverything = force || eventName === 'workflow_dispatch' || eventName === 'schedule' || !range;
  if (!runEverything) ensureDiffCommits(range[0], range[1]);
  const changedPaths = runEverything ? [] : listChangedPaths(range[0], range[1]);
  const classification =
    runEverything || !changedPaths.length
      ? {
          deployTooling: true,
          studioServer: true,
          studioImages: true,
          desktop: true,
          npm: true,
          fullKubernetes: true,
          kubernetesScheduling: true,
        }
      : classifyChangedPaths(changedPaths);

  for (const [name, value] of Object.entries(classification)) {
    if (name === 'deployTooling') continue;
    appendOutput(
      name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`),
      String(value),
    );
  }
  const selection = selectBuildJobs(changedPaths, {
    eventName,
    ref: process.env.GITHUB_REF,
    range,
    full: runEverything,
  });
  for (const [key, enabled] of Object.entries(selection)) appendOutput(key, String(enabled));
  appendOutput('changed_count', String(changedPaths.length));
  console.log(
    `[ci-change-policy] ${runEverything ? 'Full verification requested.' : `Classified ${changedPaths.length} changed paths.`}`,
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
