import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { verifyActorSource } from '../images/qualification/verify-source.mjs';
import { selectReleaseInputs } from './lib/release-inputs.mjs';
import { readWorkflowConfiguration } from '../../../scripts/ci/release-workflow-policy.mjs';
import {
  isToolingOnlyPath,
  applicationInputDigest,
  assertToolingCompatibleSource,
  assertToolingRun,
  toolingPublicationIdentity,
  assertToolingIdentity,
  operationToolingSource,
} from './lib/release-tooling.mjs';

test('actor and execution lock use tooling source while application provenance remains unchanged', () => {
  const operation = {
    operationId: 'rivet-q-42-1',
    candidate: { source: { sha: 'a'.repeat(40) } },
    qualification: { tooling: { sourceSha: 'b'.repeat(40) } },
  };
  const setupOwner = { operationId: operation.operationId, sourceSha: 'b'.repeat(40) };
  const executionOwner = { operationId: operation.operationId, sourceSha: operationToolingSource(operation) };
  assert.deepEqual(executionOwner, setupOwner);
  assert.equal(operation.candidate.source.sha, 'a'.repeat(40));
  delete operation.qualification;
  assert.equal(operationToolingSource(operation), 'a'.repeat(40));
});

test('application reuse rejects runtime/container/chart/dependency changes including the embedded autoscaler closure', () => {
  for (const file of [
    'packages/core/src/index.ts',
    'yarn.lock',
    'package.json',
    '.github/workflows/studio-server-images.yml',
    '.github/actions/setup-yarn/action.yml',
    'deploy/studio-server/helm/values.yaml',
    'deploy/studio-server/images/proxy/nginx.conf',
    'deploy/studio-server/images/api/retire-backend.mjs',
    'deploy/studio-server/images/lib/prepare-autoscaler-runtime.mjs',
    'scripts/ci/ha-job-budget.mjs',
    'deploy/studio-server/scripts/lib/ci-kubernetes-toolchain.mjs',
    'deploy/studio-server/scripts/lib/ha-browser-compatibility.mjs',
    'deploy/studio-server/scripts/kind-metrics-server.yaml',
    'security/dependency-audit-exceptions.json',
    'security/other-policy.json',
    'packages/app/src-tauri/Cargo.lock',
    'packages/app/src-tauri/.cargo/audit.toml',
    ...[
      'execution-autoscaler-entry',
      'execution-autoscaler-kubernetes',
      'release-operation-journal',
      'release-operation-state',
      'read-concurrently',
      'kubernetes-response-error',
    ].map((f) => `deploy/studio-server/scripts/lib/${f}.mjs`),
  ])
    assert.equal(isToolingOnlyPath(file), false, file);
  for (const file of [
    'deploy/studio-server/scripts/lib/ha-background-probe.mjs',
    'deploy/studio-server/scripts/qualification/provider-entry.mjs',
    'deploy/studio-server/images/janitor/Dockerfile',
    'scripts/ci/verify-rollout-source.mjs',
    '.github/workflows/studio-server-verification-jobs.yml',
    'deploy/studio-server/scripts/actions/publish-qualification-images/action.yml',
    'scripts/checks/check-rollout-entrypoints.mjs',
    'security/rust-audit-exceptions.json',
    'developer-docs/studio-server/production-update-continuity.md',
    'packages/studio-server-api/src/tests/ha-background-admission.test.ts',
  ])
    assert.equal(isToolingOnlyPath(file), true, file);
});

test('release selection permits tooling repairs and requires matching application inputs and build checks', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-tooling-source-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args], {
      cwd: dir,
      encoding: 'utf8',
      stdio: 'pipe',
    }).trim();
  git('init');
  await fs.writeFile(path.join(dir, 'package.json'), '{}');
  const scanner = path.join(dir, 'scripts/ci/scan-container-images.mjs');
  await fs.mkdir(path.dirname(scanner), { recursive: true });
  await fs.writeFile(scanner, 'export const check=1');
  const janitorDirectory = path.join(dir, 'deploy/studio-server/images/janitor');
  await fs.mkdir(janitorDirectory, { recursive: true });
  await fs.writeFile(path.join(janitorDirectory, 'Dockerfile'), 'FROM cleanup-base:old');
  git('add', '.');
  git('commit', '-m', 'app');
  const app = git('rev-parse', 'HEAD');
  await fs.mkdir(path.join(dir, 'deploy/studio-server/scripts'), { recursive: true });
  await fs.writeFile(path.join(dir, 'deploy/studio-server/scripts/probe.mjs'), 'export const probe=1');
  await fs.mkdir(path.join(dir, 'scripts/checks'), { recursive: true });
  await fs.writeFile(path.join(dir, 'scripts/checks/check-rollout-entrypoints.mjs'), 'export const validate=1');
  await fs.mkdir(path.join(dir, 'security'));
  await fs.writeFile(path.join(dir, 'security/rust-audit-exceptions.json'), '{"version":1,"exceptions":[]}');
  await fs.writeFile(path.join(janitorDirectory, 'Dockerfile'), 'FROM cleanup-base:patched');
  git('add', '.');
  git('commit', '-m', 'tooling');
  const tools = git('rev-parse', 'HEAD');
  const proof = assertToolingCompatibleSource(dir, app, tools);
  const applicationRun = {
    ...run(),
    id: 7,
    head_sha: app,
    path: '.github/workflows/studio-server-images.yml',
    event: 'push',
  };
  const selection = {
    root: dir,
    repository: 'owner/repo',
    sourceSha: tools,
    applicationRun,
    applicationRunId: '7',
    toolingRun: { ...run(), head_sha: tools },
    toolingRunId: '42',
  };
  const selected = selectReleaseInputs(selection);
  assert.equal(selected.build.sourceSha, app);
  assert.equal(selected.toolingRunId, '42');
  assert.deepEqual(selected.compatibility, proof);
  assert.throws(
    () => selectReleaseInputs({ ...selection, toolingRunId: '' }),
    'Do not infer application reuse without explicit tooling',
  );
  assert.throws(() =>
    selectReleaseInputs({ ...selection, applicationRun: { ...applicationRun, conclusion: 'failure' } }),
  );
  const actor = dir + '-actor';
  t.after(() => fs.rm(actor, { recursive: true, force: true }));
  execFileSync('git', ['clone', '--depth=1', pathToFileURL(dir).href, actor], {
    encoding: 'utf8',
    stdio: 'pipe',
    timeout: 15000,
    windowsHide: true,
  });
  execFileSync('git', ['config', '--remove-section', 'remote.origin'], {
    cwd: actor,
    encoding: 'utf8',
    stdio: 'pipe',
    timeout: 15000,
    windowsHide: true,
  });
  await verifyActorSource(actor, tools);
  assert.throws(() => execFileSync('git', ['cat-file', '-e', app], { cwd: actor, stdio: 'pipe' }));
  assert.equal(
    applicationInputDigest(actor, tools),
    proof.applicationInputsDigest,
    'a one-commit actor verifies the application fingerprint without missing Git history or network access',
  );
  await fs.writeFile(scanner, 'export const check=2');
  git('add', '.');
  git('commit', '-m', 'change application verification');
  const checksSha = git('rev-parse', 'HEAD');
  const updatedTooling = { ...selection, sourceSha: checksSha, toolingRun: { ...run(), head_sha: checksSha } };
  assert.equal(
    applicationInputDigest(dir, checksSha),
    proof.applicationInputsDigest,
    'keep the application fingerprint stable',
  );
  assert.throws(() => selectReleaseInputs(updatedTooling), {
    code: 'RIVET_APPLICATION_REBUILD_REQUIRED',
    message: /Required application verification changed.*scan-container-images\.mjs/,
  });
  assert.doesNotThrow(() =>
    selectReleaseInputs({ ...updatedTooling, applicationRun: { ...applicationRun, head_sha: checksSha } }),
  );

  git('mv', 'package.json', 'deploy/studio-server/scripts/old-package.json');
  git('commit', '-m', 'rename');
  const renamed = git('rev-parse', 'HEAD');
  assert.throws(
    () =>
      selectReleaseInputs({
        ...selection,
        applicationRun: { ...applicationRun, head_sha: checksSha },
        sourceSha: renamed,
        toolingRun: { ...run(), head_sha: renamed },
      }),
    /Application inputs changed.*package\.json/,
  );
});

test('all four application-reuse entry points fetch the selected tree in real shallow checkouts', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-admission-tree-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const origin = path.join(directory, 'origin');
  await fs.mkdir(origin);
  const git = (cwd, ...args) =>
    execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args], {
      cwd,
      encoding: 'utf8',
      stdio: 'pipe',
      timeout: 15000,
      windowsHide: true,
    }).trim();
  git(origin, 'init');
  await fs.writeFile(path.join(origin, 'package.json'), '{}');
  git(origin, 'add', '.');
  git(origin, 'commit', '-m', 'application');
  const application = git(origin, 'rev-parse', 'HEAD');
  await fs.mkdir(path.join(origin, 'developer-docs'));
  await fs.writeFile(path.join(origin, 'developer-docs', 'repair.md'), 'Tooling-only repair');
  git(origin, 'add', '.');
  git(origin, 'commit', '-m', 'tooling');
  const tooling = git(origin, 'rev-parse', 'HEAD');
  const cases = [
    [
      '.github/workflows/studio-server-publish-qualification-images.yml',
      'admission',
      'Fetch selected application source',
    ],
    [
      'deploy/studio-server/scripts/actions/publish-qualification-images/action.yml',
      null,
      'Validate selected application before expensive tooling work',
      'execute-runtime-qualification.mjs validate-application-reuse',
    ],
    [
      '.github/workflows/studio-server-qualify-release.yml',
      'built',
      'Verify exact successful main image build',
      'execute-runtime-qualification.mjs validate-build',
    ],
    [
      '.github/workflows/studio-server-runtime-qualification.yml',
      'publish',
      'Verify successful exact-source main image build',
      'prepare-runtime-qualification.mjs metadata',
    ],
  ];
  for (const [index, [file, job, name, consumer]] of cases.entries()) {
    const checkout = path.join(directory, `checkout-${index}`);
    git(directory, 'clone', '--depth=1', pathToFileURL(origin).href, checkout);
    assert.equal(git(checkout, 'rev-parse', '--is-shallow-repository'), 'true');
    assert.throws(() => assertToolingCompatibleSource(checkout, application, tooling), /not a tree object/);
    const { workflow } = readWorkflowConfiguration(new URL('../../../' + file, import.meta.url));
    const fetch = (job ? workflow.jobs[job].steps : workflow.runs.steps).find((step) => step.name === name);
    assert.ok(fetch, `${file} must prepare the older tree before comparing it`);
    const lines = fetch.run.split('\n').map((line) => line.trim());
    const line = lines.find((value) => value.startsWith('git fetch '));
    assert.equal(line, 'git fetch --depth=1 --filter=blob:none --no-tags origin "$app_source"');
    const selection = lines.findIndex(
      (value) => value.startsWith('app_source=') && value.includes(index === 0 ? '.source.sha' : '.head_sha'),
    );
    const guard = lines.indexOf('[[ "$app_source" =~ ^[a-f0-9]{40}$ ]]');
    assert.ok(selection >= 0 && selection < guard && guard < lines.indexOf(line));
    if (consumer) assert.ok(fetch.run.indexOf(consumer) > fetch.run.indexOf(line));
    const args = line
      .split(' ')
      .slice(1)
      .map((value) => (value === '"$app_source"' ? application : value));
    git(checkout, ...args);
    assert.deepEqual(assertToolingCompatibleSource(checkout, application, tooling), {
      applicationSha: application,
      toolingSha: tooling,
      applicationInputsDigest: applicationInputDigest(origin, application),
    });
    assert.equal(git(checkout, 'rev-parse', 'HEAD'), tooling, 'Fetching must not change the selected tooling');
    assert.equal(git(checkout, 'rev-parse', '--is-shallow-repository'), 'true', 'Do not require full history');
  }
});

const run = () => ({
  id: 42,
  run_attempt: 1,
  repository: { full_name: 'owner/repo' },
  head_repository: { full_name: 'owner/repo' },
  head_sha: 'a'.repeat(40),
  head_branch: 'main',
  path: '.github/workflows/studio-server-publish-qualification-images.yml',
  event: 'workflow_dispatch',
  status: 'completed',
  conclusion: 'success',
});
test('tooling selection accepts only the exact successful trusted main publication', () => {
  const context = { repository: 'owner/repo', sourceSha: 'a'.repeat(40), runId: '42' };
  assert.doesNotThrow(() => assertToolingRun(run(), context));
  for (const change of [
    { head_sha: 'b'.repeat(40) },
    { head_branch: 'develop' },
    { conclusion: 'failure' },
    { event: 'pull_request' },
    { path: '.github/workflows/studio-server-images.yml' },
    { id: 43 },
    { head_repository: { full_name: 'foreign/repo' } },
  ])
    assert.throws(() => assertToolingRun({ ...run(), ...change }, context));
});
test('tooling identity binds the exact publication, source and run attempt', () => {
  const publication = {
    protocol: 1,
    sourceSha: 'a'.repeat(40),
    runId: '42',
    runAttempt: 1,
    actor: { image: 'fixture' },
  };
  const inputs = 'sha256:' + 'c'.repeat(64);
  const identity = toolingPublicationIdentity(publication, run(), inputs);
  assert.notEqual(
    toolingPublicationIdentity({ ...publication, actor: { image: 'changed' } }, run(), inputs).publicationDigest,
    identity.publicationDigest,
  );
  assert.throws(() => toolingPublicationIdentity({ ...publication, runAttempt: 2 }, run(), inputs));
  assert.throws(() => assertToolingIdentity({ ...identity, unbound: true }));
});
