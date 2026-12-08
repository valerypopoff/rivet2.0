import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { ciValidationFixture } from './test-fixtures/ci-retained-validation.mjs';
import { integrationFixture, compactBrowserFixture } from './test-fixtures/ci-integration-validation.mjs';
import {
  createStudioServerReleaseManifest,
  promoteStudioServerReleaseManifest,
  getStudioServerReleaseManifestDigest,
  assertReleaseManifestMatchesCurrentSource,
} from './lib/studio-server-release-manifest.mjs';
import {
  HA_REQUIRED_CHECKS,
  HA_RUNTIME_CONTROL_CHECKS,
  HA_COMPACT_EDGE_CHECKS,
  HA_AUTOSCALING_CHECKS,
  HA_ORDINARY_RUNTIME_CHECKS,
  HA_COOPERATIVE_AUTOSCALING_CHECKS,
  HA_PROVIDER_OVERLAP_CHECKS,
  assertHaUpgradeEvidence,
  selectHaBrowserContract,
} from './lib/ha-release-evidence.mjs';
import { overlapProfileDigest } from './lib/qualification-overlap-profile.mjs';
import { autoscalerPolicy, autoscalerPolicyDigest } from './lib/execution-autoscaler.mjs';
import { applicationInputDigest, toolingPublicationIdentity } from './lib/release-tooling.mjs';
import { qualificationReleaseDigest } from './lib/qualification-release-binding.mjs';
import {
  assertRuntimeQualificationBuild,
  prepareRuntimeQualification,
  assertRuntimeQualificationPointer,
  qualificationArtifactDeclarations,
} from './lib/runtime-qualification-publication.mjs';

const rootDir = fileURLToPath(new URL('../../../', import.meta.url));
const repository = 'valerypopoff/rivet2.0',
  sourceSha = 'a'.repeat(40),
  build = { runId: '123', runAttempt: 1 };
const evidence = { workflow: 'Build Images', ...build };
const images = (prefix) =>
  Object.fromEntries(
    ['api', 'web', 'proxy', 'executor'].map((role, i) => [
      role,
      { repository: `example.test/${prefix}/${role}`, digest: 'sha256:' + String(i + 1).repeat(64) },
    ]),
  );
const create = (source, prefix, predecessorRelease = null, candidateEvidence = evidence) =>
  createStudioServerReleaseManifest({
    rootDir,
    source: { repository, ref: 'refs/heads/main', sha: source },
    images: images(prefix),
    candidateEvidence,
    predecessorRelease,
  });
function fixture(sha = sourceSha, runAttempt = build.runAttempt) {
  const selected = { ...build, runAttempt };
  const selectedEvidence = { ...evidence, ...selected };
  const prior = promoteStudioServerReleaseManifest(create('b'.repeat(40), 'prior'), { promotionEvidence: evidence });
  const candidate = create(sha, 'next', prior, selectedEvidence);
  const ha = {
    protocol: 3,
    mode: 'bootstrap',
    candidateSourceSha: sha,
    candidateImages: candidate.images,
    chartDigest: candidate.chart.contentDigest,
    requestSamples: 100,
    failedRequests: 0,
    checks: [...HA_REQUIRED_CHECKS],
    browserContract: { protocol: 2, baseline: { sourceSha: sha, image: candidate.images.web } },
  };
  const promoted = promoteStudioServerReleaseManifest(
    { ...candidate, evidence: { ...candidate.evidence, ha } },
    { promotionEvidence: selectedEvidence },
  );
  const common = {
    protocol: 1,
    provider: 'gke',
    scope: 'isolated-provider',
    outcome: 'passed',
    operationId: 'rivet-runtime-proof-20261021',
    projectId: 'test-project-123',
    projectNumber: '123456789',
    reportSha256: 'c'.repeat(64),
    startedAt: '2026-10-21T00:00:00Z',
    finishedAt: '2026-10-21T01:00:00Z',
    cleanupVerified: true,
  };
  const policy = autoscalerPolicy({ maxReplicas: 7 });
  return {
    repository,
    sourceSha: sha,
    build: selected,
    candidate,
    promoted,
    control: {
      ...common,
      evidence: {
        protocol: 1,
        candidateSourceSha: sha,
        candidateImages: candidate.images,
        chartDigest: candidate.chart.contentDigest,
        requestSamples: 250,
        failedRequests: 0,
        edgeProfiles: ['regional', 'compact'],
        predecessorSourceSha: prior.source.sha,
        predecessorImages: prior.images,
        checks: [...HA_RUNTIME_CONTROL_CHECKS, ...HA_COMPACT_EDGE_CHECKS],
      },
    },
    autoscaling: {
      ...common,
      policy,
      evidence: {
        protocol: 1,
        provider: 'gke',
        candidateSourceSha: sha,
        candidateImages: candidate.images,
        chartDigest: candidate.chart.contentDigest,
        policyDigest: autoscalerPolicyDigest(policy),
        requestSamples: 250,
        failedRequests: 0,
        checks: [...HA_AUTOSCALING_CHECKS],
      },
    },
  };
}

function artifactFixture() {
  const input = fixture();
  const operationId = 'rivet-q-456-1';
  input.control.operationId = operationId;
  input.autoscaling.operationId = operationId;
  const operation = {
    protocol: 1,
    operationId,
    inputHash: 'd'.repeat(64),
    predecessorManifestDigest: input.candidate.lineage.predecessor.manifestDigest,
    candidate: {
      sourceSha,
      images: structuredClone(input.candidate.images),
      chartDigest: input.candidate.chart.contentDigest,
    },
  };
  const result = {
    status: 'qualified',
    operationId,
    inputHash: operation.inputHash,
    control: structuredClone(input.control),
    autoscaling: structuredClone(input.autoscaling),
  };
  const context = { runId: '456', runAttempt: 1, candidate: input.candidate };
  return { input, operation, result, context };
}

test('same-run artifact declarations publish with empty/redacted job outputs', () => {
  const f = artifactFixture();
  const declarations = qualificationArtifactDeclarations(f.result, f.operation, f.context);
  assert.deepEqual(declarations, { control: f.input.control, autoscaling: f.input.autoscaling });
  assert.ok(prepareRuntimeQualification({ ...f.input, ...declarations }));
});

test('artifact handoff rejects another run, attempt, receipt, source, image or tooling', () => {
  const changes = [
    (f) => {
      f.context.runId = '457';
    },
    (f) => {
      f.context.runAttempt = 2;
    },
    (f) => {
      f.operation.inputHash = 'e'.repeat(64);
    },
    (f) => {
      f.operation.candidate.sourceSha = 'e'.repeat(40);
    },
    (f) => {
      f.operation.candidate.images = images('other');
    },
    (f) => {
      f.operation.candidate.chartDigest = 'sha256:' + 'f'.repeat(64);
    },
    (f) => {
      f.operation.predecessorManifestDigest = 'sha256:' + 'f'.repeat(64);
    },
    (f) => {
      f.operation.tooling = { sourceSha: 'f'.repeat(40) };
    },
    (f) => {
      f.result.operationId = 'rivet-q-457-1';
    },
    (f) => {
      f.result.status = 'failed';
    },
    (f) => {
      f.operation.sizingRequests = {};
    },
    (f) => {
      f.result.control.operationId = 'rivet-q-457-1';
    },
    (f) => {
      f.result.autoscaling.cleanupVerified = false;
    },
  ];
  for (const change of changes) {
    const f = artifactFixture();
    change(f);
    assert.throws(() =>
      prepareRuntimeQualification({
        ...f.input,
        ...qualificationArtifactDeclarations(f.result, f.operation, f.context),
      }),
    );
  }
});

test('temporary infrastructure declarations cannot publish before matching outer cleanup is verified', () => {
  const f = fixture();
  const cleanup = {
    protocol: 1,
    operationId: f.control.operationId,
    inputHash: 'a'.repeat(64),
    inventoryHash: 'b'.repeat(64),
    cleanupVerified: true,
    verifiedAt: '2026-10-21T02:00:00Z',
  };
  for (const key of ['control', 'autoscaling']) {
    f[key].protocol = 2;
    f[key].temporaryEnvironment = structuredClone(cleanup);
  }
  assert.ok(prepareRuntimeQualification(f));
  for (const change of [
    (x) => {
      x.control.temporaryEnvironment.cleanupVerified = false;
    },
    (x) => {
      x.autoscaling.temporaryEnvironment.inputHash = 'c'.repeat(64);
    },
    (x) => {
      delete x.control.temporaryEnvironment;
    },
    (x) => {
      x.control.temporaryEnvironment.verifiedAt = '2026-10-21T00:30:00Z';
    },
  ]) {
    const broken = structuredClone(f);
    change(broken);
    assert.throws(() => prepareRuntimeQualification(broken));
  }
});

test('ordinary compact publication does not invent adoption checks and still requires cooperative autoscaling', () => {
  const f = fixture();
  f.control.evidence = {
    ...f.control.evidence,
    protocol: 2,
    purpose: 'ordinary-upgrade',
    controlPlaneMode: 'singleton',
    edgeProfiles: ['compact'],
    predecessorManifestDigest: f.candidate.lineage.predecessor.manifestDigest,
    autoscalerPolicyDigest: autoscalerPolicyDigest(f.autoscaling.policy),
    checks: [...HA_ORDINARY_RUNTIME_CHECKS],
  };
  assert.throws(() => prepareRuntimeQualification(f), /full or certified focused autoscaling/);
  f.autoscaling.evidence.protocol = 2;
  f.autoscaling.evidence.checks = [...HA_COOPERATIVE_AUTOSCALING_CHECKS];
  const result = prepareRuntimeQualification(f);
  assert.equal(result.candidate.evidence.runtimeControl.protocol, 2);
  assert.deepEqual(result.candidate.evidence.runtimeControl.edgeProfiles, ['compact']);
  assert.ok(!result.candidate.evidence.runtimeControl.checks.includes('reverse-control-transfer'));
  f.control.evidence.autoscalerPolicyDigest = 'f'.repeat(64);
  assert.throws(() => prepareRuntimeQualification(f), /policy differs/);
});

test('component CI admits staging, while only its observed compact upgrade can admit production', () => {
  const f = fixture();
  delete f.promoted.evidence.ha;
  f.promoted.evidence.integration = integrationFixture(f.candidate).receipt;
  const profile = {
    protocol: 1,
    poolMaxPerApiPod: 9,
    maxConnections: 200,
    reservedConnections: 30,
    backendResources: {
      requests: { cpu: '750m', memory: '1536Mi', 'ephemeral-storage': '256Mi' },
      limits: { memory: '3Gi', 'ephemeral-storage': '2Gi' },
    },
  };
  const qualification = {
    protocol: 2,
    tier: 'full',
    safetyDigest: 'a'.repeat(64),
    configurationDigest: 'b'.repeat(64),
  };
  f.safetyDigest = qualification.safetyDigest;
  Object.assign(f.control.evidence, {
    protocol: 3,
    purpose: 'ordinary-upgrade',
    controlPlaneMode: 'singleton-overlap',
    edgeProfiles: ['compact'],
    predecessorManifestDigest: f.candidate.lineage.predecessor.manifestDigest,
    autoscalerPolicyDigest: autoscalerPolicyDigest(f.autoscaling.policy),
    checks: [...HA_ORDINARY_RUNTIME_CHECKS],
    developerOverlap: {
      protocol: 2,
      sourceMode: 'singleton-overlap',
      sourcePool: 9,
      profile,
      profileDigest: overlapProfileDigest(profile),
      checks: [...HA_PROVIDER_OVERLAP_CHECKS],
    },
    browserCompatibility: compactBrowserFixture(f.candidate),
    qualification,
  });
  Object.assign(f.autoscaling.evidence, { protocol: 2, checks: [...HA_COOPERATIVE_AUTOSCALING_CHECKS], qualification });
  const result = prepareRuntimeQualification(f);
  assert.equal(result.candidate.evidence.ha, undefined, 'Compact staging must not issue a full-HA certificate');
  assert.doesNotThrow(() => assertHaUpgradeEvidence(result.candidate, null));
  assert.deepEqual(
    selectHaBrowserContract(result.candidate, result.candidate),
    f.control.evidence.browserCompatibility.browserContract,
    'Keep the oldest supported baseline across releases',
  );
  for (const alter of [
    (x) => {
      delete x.control.evidence.browserCompatibility;
    },
    (x) => {
      delete x.control.evidence.browserCompatibility.oldest;
    },
    (x) => {
      x.control.evidence.browserCompatibility.oldest.savedByCandidate = false;
    },
    (x) => {
      x.control.evidence.browserCompatibility.oldest.acceptedRun.sentRuns = 2;
    },
    (x) => {
      x.control.evidence.browserCompatibility.oldest.acceptedRun.sentResumes = 0;
    },
    (x) => {
      x.control.evidence.browserCompatibility.oldest.recordingIds = ['same', 'same'];
    },
    (x) => {
      x.control.evidence.browserCompatibility.oldest.image.digest = 'sha256:' + 'e'.repeat(64);
    },
    (x) => {
      x.control.evidence.browserCompatibility.oldest.iframeReloads = 1;
    },
  ]) {
    const changed = structuredClone(f);
    alter(changed);
    assert.throws(() => prepareRuntimeQualification(changed), String(alter));
  }
});

test('qualification publication requires the exact successful main image-build run, never a fork or PR', () => {
  const run = {
    id: 123,
    repository: { full_name: repository },
    head_repository: { full_name: repository },
    head_sha: sourceSha,
    head_branch: 'main',
    path: '.github/workflows/studio-server-images.yml',
    status: 'completed',
    conclusion: 'success',
    event: 'push',
    run_attempt: 1,
  };
  assert.deepEqual(assertRuntimeQualificationBuild(run, { repository, sourceSha, runId: '123' }), build);
  for (const change of [
    { head_sha: 'd'.repeat(40) },
    { head_branch: 'develop' },
    { conclusion: 'failure' },
    { path: '.github/workflows/other.yml' },
    { head_repository: { full_name: 'fork/repo' } },
    { event: 'pull_request' },
  ])
    assert.throws(() =>
      assertRuntimeQualificationBuild({ ...run, ...change }, { repository, sourceSha, runId: '123' }),
    );
  for (const runId of ['../123', '123;echo bad', '', '0'])
    assert.throws(() => assertRuntimeQualificationBuild(run, { repository, sourceSha, runId }));
});

test('publication keeps application images/source and binds the exact independently tested tooling', () => {
  const f = fixture();
  f.tooling = {
    sourceSha: 'd'.repeat(40),
    runId: '456',
    runAttempt: 1,
    publicationDigest: 'sha256:' + 'e'.repeat(64),
    applicationInputsDigest: 'sha256:' + 'f'.repeat(64),
  };
  const qualification = {
    protocol: 2,
    tier: 'full',
    safetyDigest: 'a'.repeat(64),
    configurationDigest: 'b'.repeat(64),
    tooling: f.tooling,
  };
  f.safetyDigest = qualification.safetyDigest;
  Object.assign(f.control.evidence, {
    protocol: 2,
    purpose: 'ordinary-upgrade',
    controlPlaneMode: 'singleton',
    edgeProfiles: ['compact'],
    predecessorManifestDigest: f.candidate.lineage.predecessor.manifestDigest,
    autoscalerPolicyDigest: autoscalerPolicyDigest(f.autoscaling.policy),
    checks: [...HA_ORDINARY_RUNTIME_CHECKS],
    qualification,
  });
  Object.assign(f.autoscaling.evidence, { protocol: 2, checks: [...HA_COOPERATIVE_AUTOSCALING_CHECKS], qualification });
  const result = prepareRuntimeQualification(f);
  assert.deepEqual(result.candidate.images, f.candidate.images);
  assert.equal(result.candidate.source.sha, sourceSha);
  assert.deepEqual(result.candidate.evidence.runtimeControl.qualification.tooling, f.tooling);
  const qualified = promoteStudioServerReleaseManifest(result.candidate, { promotionEvidence: evidence });
  assert.doesNotThrow(() => assertReleaseManifestMatchesCurrentSource(qualified, f.tooling.sourceSha));
  assert.throws(() => assertReleaseManifestMatchesCurrentSource(qualified, sourceSha), /does not match/);
  for (const change of [
    (x) => {
      delete x.tooling;
    },
    (x) => {
      x.tooling.sourceSha = 'e'.repeat(40);
    },
    (x) => {
      x.tooling.publicationDigest = 'sha256:' + '1'.repeat(64);
    },
    (x) => {
      x.autoscaling.evidence.qualification.tooling.runId = '999';
    },
  ]) {
    const broken = structuredClone(f);
    // Keep the selected input independent from the attested evidence objects.
    broken.tooling = structuredClone(broken.tooling);
    change(broken);
    assert.throws(() => prepareRuntimeQualification(broken));
  }
});

test('qualification promotion uses the frozen publication baseline, not a separately selected installed predecessor', () => {
  const f = fixture();
  const published = promoteStudioServerReleaseManifest(create('c'.repeat(40), 'published'), {
    promotionEvidence: evidence,
  });
  const reference = {
    manifestDigest: getStudioServerReleaseManifestDigest(published),
    sourceSha: published.source.sha,
    managedWorkflowSchemaVersion: published.database.managedWorkflowSchema.version,
    images: published.images,
  };
  f.candidate.lineage.publicationHead = reference;
  f.promoted.lineage.publicationHead = reference;
  const result = prepareRuntimeQualification(f);
  assert.equal(result.publicationBaselineDigest, reference.manifestDigest);
  assert.equal(result.predecessorDigest, f.candidate.lineage.predecessor.manifestDigest);
  assert.notEqual(result.publicationBaselineDigest, result.predecessorDigest);
  assertRuntimeQualificationPointer(f.promoted, result.expectedProductionDigest);
  assert.throws(() => assertRuntimeQualificationPointer(published, result.expectedProductionDigest));
});

test('qualification preserves candidate lineage/images/schema and binds both provider declarations and exact policy', () => {
  const f = fixture(),
    result = prepareRuntimeQualification(f);
  assert.deepEqual(result.candidate.images, f.candidate.images);
  assert.deepEqual(result.candidate.database, f.candidate.database);
  assert.deepEqual(result.candidate.lineage, f.candidate.lineage);
  assert.equal(result.candidate.evidence.runtimeAutoscaling.policyDigest, autoscalerPolicyDigest(f.autoscaling.policy));
  assert.equal(result.candidate.state, 'candidate');
  assertRuntimeQualificationPointer(f.promoted, result.expectedProductionDigest);
  assert.throws(() => assertRuntimeQualificationPointer(f.promoted, 'sha256:' + 'f'.repeat(64)));
  assert.equal(f.candidate.evidence.runtimeControl, undefined, 'input artifacts must not be modified');
});

test('provider publication cannot turn a legacy startup-only schema check into rolling qualification', () => {
  const f = fixture();
  const to = 22;
  const from = 21;
  for (const manifest of [f.candidate, f.promoted])
    manifest.database.managedWorkflowSchema = { version: to, minimumRollbackCompatibleVersion: from };
  f.candidate.lineage.predecessor.managedWorkflowSchemaVersion = from;
  f.promoted.lineage.predecessor.managedWorkflowSchemaVersion = from;
  assert.throws(() => prepareRuntimeQualification(f), /schema compatibility evidence/);
  const runId = 'd'.repeat(32);
  f.promoted.evidence.ha.schemaCompatibility = {
    protocol: 1,
    from,
    to,
    runId,
    predecessorApi: f.candidate.lineage.predecessor.images.api,
    candidateApi: f.candidate.images.api,
    lockContention: true,
    repositories: [
      ['previous', from],
      ['candidate', to],
    ].map(([role, version]) => ({ role, version, runId, rounds: 2, peerRowsRead: 2 })),
  };
  assert.equal(prepareRuntimeQualification(f).candidate.evidence.ha.schemaCompatibility.runId, runId);
  const unreviewed = structuredClone(f);
  for (const manifest of [unreviewed.candidate, unreviewed.promoted]) {
    manifest.database.managedWorkflowSchema.minimumRollbackCompatibleVersion = from - 1;
    manifest.lineage.predecessor.managedWorkflowSchemaVersion = from - 1;
  }
  assert.throws(() => prepareRuntimeQualification(unreviewed), /no reviewed mixed-writer probe/);
});

test('an incompatible predecessor requires the maintenance route', () => {
  const f = fixture();
  for (const manifest of [f.candidate, f.promoted]) manifest.lineage.predecessor.managedWorkflowSchemaVersion = 22;
  assert.throws(() => prepareRuntimeQualification(f), /requires a maintenance cutover/);
});

test('local/failed/uncleaned or incomplete declarations cannot become provider evidence', () => {
  for (const change of [
    { provider: 'local' },
    { scope: 'local-functional-only' },
    { outcome: 'failed' },
    { cleanupVerified: false },
    { reportSha256: '' },
    { projectId: '' },
    { finishedAt: 'invalid' },
    { secret: 'must-not-be-accepted' },
  ]) {
    const f = fixture();
    Object.assign(f.control, change);
    assert.throws(() => prepareRuntimeQualification(f));
  }
  const f = fixture();
  f.control.evidence.checks.pop();
  assert.throws(() => prepareRuntimeQualification(f));
});

test('provider windows require actual UTC timestamp strings, not coerced or normalized dates', () => {
  for (const kind of ['control', 'autoscaling']) {
    for (const key of ['startedAt', 'finishedAt']) {
      for (const value of [
        ['2026-10-21T00:30:00Z'],
        '2026-10-21',
        'October 21, 2026 00:30:00 GMT',
        '2026-02-30T00:30:00Z',
        null,
        2026,
      ]) {
        const f = fixture();
        f[kind][key] = value;
        assert.throws(() => prepareRuntimeQualification(f), `${kind}.${key}: ${JSON.stringify(value)}`);
      }
    }
    const f = fixture();
    f[kind].finishedAt = f[kind].startedAt;
    assert.throws(() => prepareRuntimeQualification(f), 'A completed window must end after it starts');
    f[kind].finishedAt = '2026-10-20T23:00:00Z';
    assert.throws(() => prepareRuntimeQualification(f), 'Reversed windows are invalid');
  }
  const f = fixture();
  f.control.startedAt = '2026-10-21T00:00:00.1234567Z';
  f.autoscaling.finishedAt = '2026-10-21T01:00:00.123Z';
  const result = prepareRuntimeQualification(f);
  assert.equal(result.declarations.control.startedAt, f.control.startedAt);
  assert.equal(result.declarations.autoscaling.finishedAt, f.autoscaling.finishedAt);
});

test('changed build artifacts, source, operation, evidence identities and policy fail closed', () => {
  for (const mutate of [
    (f) => {
      f.promoted.images.api.digest = 'sha256:' + 'e'.repeat(64);
    },
    (f) => {
      f.promoted.evidence.promotion.runAttempt = 2;
    },
    (f) => {
      f.sourceSha = 'd'.repeat(40);
    },
    (f) => {
      f.autoscaling.operationId = 'another-proof';
    },
    (f) => {
      f.autoscaling.policy.maxReplicas = 8;
    },
    (f) => {
      f.autoscaling.policy.unreviewedLimit = 7;
    },
    (f) => {
      f.autoscaling.evidence.candidateSourceSha = 'd'.repeat(40);
    },
    (f) => {
      f.control.evidence.edgeProfiles = ['compact'];
      f.control.evidence.checks = [...HA_RUNTIME_CONTROL_CHECKS, ...HA_COMPACT_EDGE_CHECKS];
    },
  ]) {
    const f = fixture();
    mutate(f);
    assert.throws(() => prepareRuntimeQualification(f));
  }
});

test('both hosted CLIs reject a later successful embedded build attempt before producing outputs', async (t) => {
  const artifacts = path.join(rootDir, 'artifacts');
  await fs.mkdir(artifacts, { recursive: true });
  const checkout = await fs.mkdtemp(path.join(artifacts, 'approval-cli-'));
  t.after(() => fs.rm(checkout, { recursive: true, force: true }));
  const deploy = path.join(checkout, 'deploy/studio-server');
  await fs.cp(path.join(rootDir, 'deploy/studio-server/helm'), path.join(deploy, 'helm'), { recursive: true });
  // Copy the entry points so their fixed artifact paths cannot resolve to a real operator packet.
  const scripts = path.join(deploy, 'scripts'),
    shipped = path.join(rootDir, 'deploy/studio-server/scripts');
  await fs.mkdir(scripts);
  await fs.symlink(path.join(shipped, 'lib'), path.join(scripts, 'lib'), 'junction');
  for (const name of [
    'execute-runtime-qualification.mjs',
    'prepare-runtime-qualification.mjs',
    'release-manifest-oci.mjs',
    'kubernetes-managed-release-gate.mjs',
  ])
    await fs.copyFile(path.join(shipped, name), path.join(scripts, name));
  await fs.writeFile(path.join(checkout, '.gitignore'), '/artifacts/\n/deploy/studio-server/scripts\n');
  const git = (...args) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=test@example.invalid',
        '-c',
        'commit.gpgsign=false',
        '-c',
        'core.autocrlf=false',
        ...args,
      ],
      {
        cwd: checkout,
        encoding: 'utf8',
        stdio: 'pipe',
      },
    ).trim();
  git('init');
  git('add', '--all');
  git('commit', '-m', 'synthetic chart');
  const sha = git('rev-parse', 'HEAD');
  const packet = 'artifacts/automated-runtime-qualification';
  const published = 'artifacts/runtime-qualification-publication';
  const put = async (file, value) => {
    const target = path.join(checkout, file);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, JSON.stringify(value));
  };
  const output = path.join(checkout, 'artifacts/github-output');
  const inputs = applicationInputDigest(checkout, sha);
  const prepare = async (f) => {
    const run = { id: Number(build.runId), head_sha: sha, run_attempt: f.build.runAttempt };
    const publication = {
      protocol: 1,
      sourceSha: sha,
      ...f.build,
      validationContract: 'retained-lifecycle-v2',
      actor: { image: 'ghcr.io/valerypopoff/rivet2.0-studio-server/qualification@sha256:' + 'a'.repeat(64) },
    };
    for (const dir of [packet, published]) {
      await put(dir + '/build-run.json', run);
      await put(dir + '/build-identity.json', f.build);
      await put(dir + '/candidate/candidate-release-manifest.json', f.candidate);
      await put(dir + '/original/promoted-release-manifest.json', f.promoted);
    }
    await put('artifacts/qualification-image-publication/publication.json', publication);
    await put(
      'artifacts/qualification-image-publication/validation.json',
      ciValidationFixture(publication, f.candidate),
    );
    await put(published + '/tooling/publication.json', publication);
    return toolingPublicationIdentity(publication, run, inputs);
  };
  const approved = fixture(sha);
  const original = await prepare(approved);
  const digest = qualificationReleaseDigest({
    sourceSha: sha,
    applicationSourceSha: sha,
    applicationBuildRunId: Number(build.runId),
    applicationBuildRunAttempt: build.runAttempt,
    toolingRunId: Number(build.runId),
    toolingRunAttempt: build.runAttempt,
    predecessorManifestDigest: approved.candidate.lineage.predecessor.manifestDigest,
    publicationManifestDigest: getStudioServerReleaseManifestDigest(approved.promoted, { requirePromoted: true }),
    applicationInputsDigest: inputs,
    toolingPublicationDigest: original.publicationDigest,
  });
  const cli = (script, mode, f) =>
    spawnSync(process.execPath, [path.join(scripts, script), mode], {
      cwd: checkout,
      encoding: 'utf8',
      timeout: 15000,
      env: {
        ...process.env,
        GITHUB_REF: 'refs/heads/main',
        GITHUB_SHA: sha,
        GITHUB_REPOSITORY: repository,
        GITHUB_RUN_ID: '456',
        GITHUB_RUN_ATTEMPT: '1',
        GITHUB_OUTPUT: output,
        BUILD_RUN_ID: build.runId,
        TOOLING_RUN_ID: '',
        RIVET_QUALIFICATION_PACKET: packet,
        RIVET_APPROVED_RELEASE_DIGEST: digest,
        RUNTIME_QUALIFICATION_ARTIFACT: 'false',
        RUNTIME_CONTROL_DECLARATION: JSON.stringify(f.control),
        RUNTIME_AUTOSCALING_DECLARATION: JSON.stringify(f.autoscaling),
      },
    });
  for (const f of [fixture(sha, 2), approved]) {
    await prepare(f);
    for (const [script, mode] of [
      ['execute-runtime-qualification.mjs', 'validate-tooling'],
      ['prepare-runtime-qualification.mjs', 'prepare'],
    ]) {
      const result = cli(script, mode, f);
      assert.equal(result.status, f === approved ? 0 : 1, result.error?.message ?? result.stderr);
      if (f !== approved) assert.match(result.stderr, /differ from the approved staging inputs/);
    }
    if (f !== approved) {
      for (const file of [
        packet + '/tooling-identity.json',
        published + '/qualified-candidate.json',
        published + '/provider-declarations.json',
        published + '/publication-plan.json',
        'artifacts/github-output',
      ])
        await assert.rejects(fs.stat(path.join(checkout, file)), { code: 'ENOENT' });
    }
  }
  // test-style: fixture-read: The publication CLI writes this GitHub output in the temporary synthetic checkout.
  assert.match(await fs.readFile(output, 'utf8'), /^promotion_base_reference=/m);
});

test('invalid publication input does not echo declaration values into CI logs', () => {
  const marker = 'private-fixture-input-must-not-be-logged';
  const result = spawnSync(
    process.execPath,
    [fileURLToPath(new URL('./prepare-runtime-qualification.mjs', import.meta.url)), 'validate-run-id'],
    {
      cwd: rootDir,
      encoding: 'utf8',
      env: { ...process.env, GITHUB_REF: 'refs/heads/main', GITHUB_REPOSITORY: repository, BUILD_RUN_ID: marker },
    },
  );
  assert.equal(result.status, 1);
  assert.doesNotMatch(result.stdout + result.stderr, new RegExp(marker));
  assert.match(result.stderr, /No declaration values were logged/);
});
