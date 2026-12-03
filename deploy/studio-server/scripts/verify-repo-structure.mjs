import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { assertImageDependencyLayout, assertRuntimeDependencyCopyLayout } from './lib/image-dependency-layout.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(scriptDir, '..', '..', '..');

function resolveRepoPath(relativePath) {
  return path.join(rootDir, ...relativePath.split('/'));
}

function readText(relativePath) {
  return fs.readFileSync(resolveRepoPath(relativePath), 'utf8');
}

function readJson(relativePath) {
  return JSON.parse(readText(relativePath));
}

// Shipping startup must retain managed validation; legacy fixture rewriting is test-only.
const apiEntrypoint = readText('deploy/studio-server/images/api/entrypoint.sh');
assert.match(apiEntrypoint, /server-deployment-contract/);
assert.match(apiEntrypoint, /exec node \/app\/packages\/studio-server-api\/dist\/studio-server-api\/src\/serve\.js/);

const requiredPaths = [
  'AGENTS.md',
  'package.json',
  'yarn.lock',
  '.yarnrc.yml',
  'scripts/checks/check-package-manager.mjs',
  '.github/workflows/studio-server-images.yml',
  '.github/workflows/studio-server-ha-scenario.yml',
  '.github/workflows/studio-server-verify.yml',
  '.github/workflows/studio-server-verification-jobs.yml',
  'deploy/studio-server/scripts/api-test-files.mjs',
  'deploy/studio-server/scripts/run-api-tests.mjs',
  'deploy/studio-server/scripts/candidate-image-smoke.mjs',
  'deploy/studio-server/.env.example',
  'deploy/studio-server/.env.kubernetes-local.example',
  'deploy/studio-server/.env.single-machine.example',
  'deploy/studio-server/.env.production.example',
  'deploy/studio-server/scripts/start-server.mjs',
  'deploy/studio-server/scripts/lib/server-launch-mode.mjs',
  'deploy/studio-server/scripts/server-launch-mode.test.mjs',
  'deploy/studio-server/helm/overlays/single-machine.yaml',
  'developer-docs/studio-server/server-stack.md',
  'deploy/studio-server/README.md',
  'deploy/studio-server/scripts/lib/local-kubernetes-services.mjs',
  'deploy/studio-server/helm/Chart.yaml',
  'deploy/studio-server/compose/docker-compose.yml',
  'deploy/studio-server/compose/docker-compose.dev.yml',
  'deploy/studio-server/compose/docker/Dockerfile.web',
  'deploy/studio-server/images/api/Dockerfile',
  'deploy/studio-server/images/web/Dockerfile',
  'deploy/studio-server/images/executor/Dockerfile',
  'deploy/studio-server/images/proxy/Dockerfile',
  'deploy/studio-server/scripts/clean-docker.mjs',
  'deploy/studio-server/scripts/clean-docker.test.mjs',
  'deploy/studio-server/scripts/watch-api-workspace-dependencies.mjs',
  'deploy/studio-server/scripts/watch-api-workspace-dependencies.test.mjs',
  'deploy/studio-server/scripts/dev-docker.mjs',
  'deploy/studio-server/scripts/dev-kubernetes.mjs',
  'deploy/studio-server/scripts/verify-migration-ledger.mjs',
  'deploy/studio-server/migration/source-file-ledger.json',
  'developer-docs/studio-server/architecture.md',
  'developer-docs/studio-server/development.md',
  'developer-docs/studio-server/repo-structure.md',
  'developer-docs/studio-server/audits/kubernetes-managed-mode.md',
  'packages/studio-server-api/package.json',
  'packages/studio-server-web/package.json',
  'packages/studio-server-executor/package.json',
  'packages/studio-server-shared/package.json',
  'packages/studio-server-bootstrap/package.json',
];

for (const relativePath of requiredPaths) {
  assert.equal(fs.existsSync(resolveRepoPath(relativePath)), true, `Missing required monorepo path: ${relativePath}`);
}

const forbiddenPaths = [
  '_import/studio-server',
  'wrapper',
  'rivet',
  'packages/studio-server-api/package-lock.json',
  'packages/studio-server-web/package-lock.json',
  'packages/studio-server-bootstrap/package-lock.json',
  'deploy/studio-server/scripts/bootstrap-rivet.mjs',
  'deploy/studio-server/scripts/ensure-dev-deps.mjs',
  'deploy/studio-server/scripts/ensure-rivet-runtime-build.mjs',
  'deploy/studio-server/scripts/link-rivet-node-package.mjs',
  'deploy/studio-server/scripts/prepare-rivet-docker-context.mjs',
  'deploy/studio-server/scripts/run-preserve-symlinks.mjs',
  'deploy/studio-server/scripts/run-rivet-yarn.mjs',
  'deploy/studio-server/scripts/lib/rivet-source-context.mjs',
];

for (const relativePath of forbiddenPaths) {
  assert.equal(
    fs.existsSync(resolveRepoPath(relativePath)),
    false,
    `Obsolete split-repository path remains: ${relativePath}`,
  );
}

const repositoryFiles = [
  ...execFileSync('git', ['ls-files'], { cwd: rootDir, encoding: 'utf8' }).split(/\r?\n/),
  ...execFileSync('git', ['ls-files', '--others', '--exclude-standard'], {
    cwd: rootDir,
    encoding: 'utf8',
  }).split(/\r?\n/),
].filter(Boolean);
const trackedFiles = [...new Set(repositoryFiles)];

for (const trackedPath of trackedFiles) {
  assert.doesNotMatch(
    trackedPath,
    /^_import\/studio-server(?:\/|$)/,
    `Imported staging path is still tracked: ${trackedPath}`,
  );
  assert.doesNotMatch(trackedPath, /^wrapper(?:\/|$)/, `Legacy wrapper path is still tracked: ${trackedPath}`);
  assert.doesNotMatch(
    trackedPath,
    /\.rivet-package-links(?:\/|$)/,
    `Legacy package-link artifact is tracked: ${trackedPath}`,
  );
  if (/(?:^|\/)(?:yarn\.lock|package-lock\.json|npm-shrinkwrap\.json)$/.test(trackedPath)) {
    assert.equal(trackedPath, 'yarn.lock', `Secondary package-manager lockfile is present: ${trackedPath}`);
  }
}

const studioServerMarkdownPaths = trackedFiles.filter(
  (trackedPath) =>
    trackedPath.endsWith('.md') &&
    (trackedPath.startsWith('developer-docs/studio-server/') || trackedPath.startsWith('deploy/studio-server/')),
);

for (const markdownPath of studioServerMarkdownPaths) {
  const markdown = readText(markdownPath);
  for (const match of markdown.matchAll(/(?<!!)\[[^\]]+\]\(([^)]+)\)/g)) {
    let target = match[1].trim();
    if (target.startsWith('<') && target.endsWith('>')) {
      target = target.slice(1, -1);
    }
    if (/^(?:https?:|mailto:|#|\/)/.test(target)) {
      continue;
    }

    const relativeTarget = decodeURIComponent(target.split('#', 1)[0]);
    if (!relativeTarget) {
      continue;
    }

    const resolvedTarget = path.resolve(path.dirname(resolveRepoPath(markdownPath)), relativeTarget);
    assert.equal(fs.existsSync(resolvedTarget), true, `Broken relative Markdown link in ${markdownPath}: ${target}`);
  }
}

const rootPackage = readJson('package.json');
assert.equal(rootPackage.packageManager, 'yarn@4.17.1');
assert.deepEqual(rootPackage.workspaces, ['packages/*']);
assert.equal(rootPackage.scripts?.preinstall, 'node scripts/checks/check-package-manager.mjs');
assert.equal(rootPackage.scripts?.['build:all'], 'yarn build');
assert.equal(rootPackage.scripts?.prod, undefined, 'Do not add an ambiguous root prod command.');
assert.equal(rootPackage.scripts?.['dev:server'], undefined, 'Studio Server commands must remain namespaced.');

// Declarative launcher/proxy contracts belong in this static repository gate,
// not unit tests that assert production implementation source text.
assert.equal(
  rootPackage.scripts['studio-server:dev:tunnel'],
  'node deploy/studio-server/scripts/retired-server-launcher.mjs',
);
assert.equal(
  rootPackage.scripts['studio-server:dev'],
  'node deploy/studio-server/scripts/container-server.mjs dev local-storage',
);
const devServices = parse(readText('deploy/studio-server/compose/docker-compose.dev.yml')).services;
assert.notEqual(
  devServices.proxy.depends_on.web.restart,
  true,
  'Frontend switches must not disconnect executor sockets',
);
assert.ok(devServices.web.environment.includes('RIVET_DEV_FRONTEND_MODE=${RIVET_DEV_FRONTEND_MODE:-live}'));
assert.ok(devServices.web.volumes.includes('tunnel_cache:/home/rivet/.cache/tunnel'));
assert.equal(devServices.web.init, true);
assert.equal(devServices.web.healthcheck.start_period, '${RIVET_DEV_WEB_START_PERIOD:-180s}');
assert.match(devServices.web.command, /if \[ \$\$RIVET_DEV_FRONTEND_MODE = tunnel \]/);
assert.match(devServices.web.command, /dev\/tunnel\.mjs/);
assert.match(devServices.web.command, /check:google-hosted-override &&/);
assert.match(devServices.web.command, /run dev --host 0\.0\.0\.0 --strictPort/);
const devProxy = readText('deploy/studio-server/compose/nginx/default.dev.conf.template');
const buildEvents = devProxy.match(/location = \/__rivet_dev\/events \{([^}]+)\}/)?.[1];
assert.ok(buildEvents, 'Development build events must have a dedicated proxy location');
assert.match(buildEvents, /auth_request \/__rivet_ui_auth_check/);
assert.match(buildEvents, /proxy_buffering off/);
assert.match(buildEvents, /proxy_set_header Connection ""/);
assert.doesNotMatch(readText('deploy/studio-server/compose/nginx/default.conf.template'), /__rivet_dev\/events/);

function assertNoNpmWorkspaceDispatch(manifestPath, scripts) {
  for (const [scriptName, script] of Object.entries(scripts ?? {})) {
    assert.doesNotMatch(
      String(script),
      /\bnpm\s+(?:run|--prefix)\b/,
      `${manifestPath} script ${scriptName} dispatches monorepo work through npm. Use Yarn workspaces instead.`,
    );
  }
}

assertNoNpmWorkspaceDispatch('package.json', rootPackage.scripts);

const workspaceManifestPaths = trackedFiles.filter((trackedPath) =>
  /^packages\/[^/]+\/package\.json$/.test(trackedPath),
);
for (const manifestPath of workspaceManifestPaths) {
  assertNoNpmWorkspaceDispatch(manifestPath, readJson(manifestPath).scripts);
}

const expectedPackageNames = new Map([
  ['packages/studio-server-api/package.json', '@valerypopoff/rivet-studio-server-api'],
  ['packages/studio-server-web/package.json', '@valerypopoff/rivet-studio-server-web'],
  ['packages/studio-server-executor/package.json', '@valerypopoff/rivet-studio-server-executor'],
  ['packages/studio-server-shared/package.json', '@valerypopoff/rivet-studio-server-shared'],
  ['packages/studio-server-bootstrap/package.json', '@valerypopoff/rivet-studio-server-bootstrap'],
]);

const studioServerVersions = new Set();
for (const [manifestPath, expectedName] of expectedPackageNames) {
  const manifest = readJson(manifestPath);
  assert.equal(manifest.name, expectedName, `${manifestPath} has the wrong workspace name.`);
  assert.equal(manifest.private, true, `${manifestPath} must remain private.`);
  assert.equal(manifest.packageManager, undefined, `${manifestPath} must use the root package manager.`);
  assert.match(manifest.version, /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/);
  studioServerVersions.add(manifest.version);
  for (const dependencyVersion of Object.values(manifest.dependencies ?? {})) {
    if (String(dependencyVersion).startsWith('file:')) {
      assert.fail(`${manifestPath} still contains a file dependency: ${dependencyVersion}`);
    }
  }
}
assert.equal(
  studioServerVersions.size,
  1,
  `Studio Server packages must use one product version. Found: ${[...studioServerVersions].join(', ')}`,
);

for (const scriptName of [
  'studio-server:build',
  'studio-server:test',
  'studio-server:dev',
  'studio-server:dev:docker',
  'studio-server:dev:down',
  'studio-server:dev:recreate',
  'studio-server:clean',
  'studio-server:prod',
  'studio-server:prod:prebuilt',
  'studio-server:staging',
  'studio-server:verify:clean',
  'studio-server:verify:dev-watcher',
  'studio-server:verify:host-compatibility',
  'studio-server:verify:migration-ledger',
  'studio-server:verify:repo-structure',
  'studio-server:verify:kubernetes',
  'studio-server:ui:observe',
]) {
  assert.equal(typeof rootPackage.scripts?.[scriptName], 'string', `Missing root command: ${scriptName}`);
}
assert.match(
  rootPackage.scripts['studio-server:test'],
  /studio-server:verify:migration-ledger/,
  'The full Studio Server gate must verify the source-file migration ledger.',
);
assert.equal(
  rootPackage.scripts['studio-server:dev:recreate'],
  rootPackage.scripts['studio-server:dev'],
  'Development recreation must use the same managed Docker deployment, not implicit Kubernetes.',
);
assert.equal(
  rootPackage.scripts['studio-server:prod:prebuilt'],
  'node deploy/studio-server/scripts/retired-server-launcher.mjs',
  'Retired production commands must not silently select a different orchestrator.',
);

for (const markdownPath of [
  'deploy/studio-server/README.md',
  'developer-docs/studio-server/architecture.md',
  'developer-docs/studio-server/development.md',
  'developer-docs/studio-server/repo-structure.md',
]) {
  assert.doesNotMatch(
    readText(markdownPath),
    /^\s*(?:[$>]\s*)?npm run prod(?::(?:prebuilt|restart|custom))?\s*$/m,
    `${markdownPath} presents a retired npm production command as executable guidance.`,
  );
}

const verifyWorkflow = readText('.github/workflows/studio-server-verify.yml');
assert.match(verifyWorkflow, /pull_request:\r?\n\s+branches:\r?\n\s+- develop/);
assert.doesNotMatch(verifyWorkflow, /codex\/import-studio-server/);
const verificationJobs = readText('.github/workflows/studio-server-verification-jobs.yml');
assert.match(verificationJobs, /Prepare migration Git evidence[\s\S]*node scripts\/ci\/prepare-migration-history\.mjs/);
assert.match(verifyWorkflow, /workflow_call:/);
assert.match(verificationJobs, /run-api-tests\.mjs --shard-index/);

const compatibilityScanner = readText('deploy/studio-server/scripts/update-check.sh');
assert.match(compatibilityScanner, /SCRIPT_DIR\/\.\.\/\.\.\/\.\./);
assert.doesNotMatch(compatibilityScanner, /replacing rivet\//i);

const imageWorkflow = readText('.github/workflows/studio-server-images.yml');
const haScenarioWorkflow = readText('.github/workflows/studio-server-ha-scenario.yml');
assert.match(imageWorkflow, /uses: \.\/\.github\/workflows\/studio-server-ha-scenario\.yml/);
assert.match(imageWorkflow, /fast-container-smoke:[\s\S]*studio-server:verify:candidate-images/);
const imageWorkflowPermissions = /^permissions:\r?\n((?:^[ \t]+[^\r\n]*\r?\n)+)/m.exec(imageWorkflow)?.[1] ?? '';
assert.match(imageWorkflowPermissions, /^\s+actions:\s+read\s*$/m);
assert.match(imageWorkflowPermissions, /^\s+contents:\s+read\s*$/m);
assert.match(imageWorkflowPermissions, /^\s+packages:\s+write\s*$/m);
assert.match(imageWorkflow, /IMAGE_NAMESPACE: ghcr\.io\/valerypopoff\/rivet2\.0-studio-server/);
assert.match(
  haScenarioWorkflow,
  /name: managed-kubernetes-release-gate-\$\{\{ inputs\.scenario \}\}-\$\{\{ github\.run_id \}\}-\$\{\{ github\.run_attempt \}\}/,
);
assert.match(
  imageWorkflow,
  /name: managed-kubernetes-provider-gate-\$\{\{ github\.run_id \}\}-\$\{\{ github\.run_attempt \}\}/,
);
assert.doesNotMatch(`${imageWorkflow}\n${haScenarioWorkflow}`, /cloud-hosted-rivet2-wrapper/);

const dockerfiles = [
  'deploy/studio-server/images/api/Dockerfile',
  'deploy/studio-server/images/web/Dockerfile',
  'deploy/studio-server/images/executor/Dockerfile',
];
for (const dockerfilePath of dockerfiles) {
  const dockerfile = readText(dockerfilePath);
  assertImageDependencyLayout(dockerfile, workspaceManifestPaths, dockerfilePath);
  if (!dockerfilePath.includes('/web/')) assertRuntimeDependencyCopyLayout(dockerfile, dockerfilePath);
  assert.doesNotMatch(dockerfile, /rivet_source|rivet_dependency_metadata|\.rivet-package-links|wrapper\//);
}

const productionWeb = readText('deploy/studio-server/images/web/Dockerfile');
assert.match(
  productionWeb,
  /studio-server-web\/production\/server\.mjs --bundle/,
  'Production must bundle the source-owned, regression-tested immutable build server.',
);
assert.match(productionWeb, /CMD \["node", "\/app\/web-server\.mjs"\]/);
assert.match(
  readText('deploy/studio-server/compose/docker/Dockerfile.web'),
  /npm install -g serve@14\.2\.6/,
  'The legacy Compose static server remains pinned until its separate runtime is migrated.',
);

const gitignore = readText('.gitignore');
for (const pattern of ['/.data/', '/artifacts/playwright/', '.tools/']) {
  assert.ok(gitignore.includes(pattern), `.gitignore must include ${pattern}`);
}

console.log('Studio Server monorepo structure verification passed.');
