import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { integrationFixture } from './test-fixtures/ci-integration-validation.mjs';
import { assertCiRetainedValidation } from './lib/ci-retained-validation.mjs';
import { assertIntegrationReleaseEvidence } from './lib/ci-integration-validation.mjs';
import {
  assertStudioServerReleaseManifest,
  promoteStudioServerReleaseManifest,
} from './lib/studio-server-release-manifest.mjs';
import { assertRuntimeQualificationArtifacts } from './lib/runtime-qualification-publication.mjs';
import { assertHaUpgradeEvidence } from './lib/ha-release-evidence.mjs';
import { qualificationHash } from './lib/qualification-hash.mjs';
import { qualificationHash as runtimeQualificationHash } from './lib/runtime-qualification-execution.mjs';

test('extracted qualification hashing preserves existing receipt bytes and its public export', () => {
  assert.equal(runtimeQualificationHash, qualificationHash);
  assert.equal(
    qualificationHash({ protocol: 1, outcome: 'passed', nested: { z: null, a: [false, 3] } }),
    '3f7e6aa059c9bb7dee1412816a684551d0e2e26b3e7d8bedd158e7faa7b0dae0',
  );
});

const packageGuard = `import { registerHooks, isBuiltin } from 'node:module';
  registerHooks({ resolve(specifier, context, nextResolve) {
    if (!isBuiltin(specifier) && !/^(?:[./]|file:|data:)/.test(specifier))
      throw Error('Image-stage command imported a workspace package: ' + specifier);
    return nextResolve(specifier, context);
  } });`;
const plainNode = (args) =>
  spawnSync(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(packageGuard), ...args], {
    env: { ...process.env, NODE_OPTIONS: '', NODE_PATH: '' },
    encoding: 'utf8',
    timeout: 10000,
    maxBuffer: 128 * 1024,
    windowsHide: true,
  });

test('image-stage commands load and validate integration evidence in plain Node without workspace packages', () => {
  const f = integrationFixture();
  const program = `
    for (const url of ${JSON.stringify([
      new URL('./prepare-component-image.mjs', import.meta.url).href,
      new URL('./release-manifest-oci.mjs', import.meta.url).href,
      new URL('../../../scripts/ci/scan-container-images.mjs', import.meta.url).href,
      new URL('../../../scripts/ci/verify-container-scan.mjs', import.meta.url).href,
    ])}) await import(url);
    const { assertIntegrationReleaseEvidence } = await import(${JSON.stringify(new URL('./lib/ci-integration-validation.mjs', import.meta.url).href)});
    assertIntegrationReleaseEvidence(${JSON.stringify(f.receipt)}, ${JSON.stringify(f.candidate)});
  `;
  const result = plainNode(['--input-type=module', '--eval', program]);
  assert.equal(result.status, 0, result.stderr || result.error?.message);
});

test('image-stage manifest digest CLI runs in plain Node without workspace packages', async (t) => {
  const artifacts = fileURLToPath(new URL('../../../artifacts/', import.meta.url));
  await fs.mkdir(artifacts, { recursive: true });
  const directory = await fs.mkdtemp(path.join(artifacts, 'image-manifest-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const input = path.join(directory, 'promoted.json');
  const f = integrationFixture();
  const promoted = promoteStudioServerReleaseManifest(
    { ...f.candidate, evidence: { ...f.candidate.evidence, integration: f.receipt } },
    { promotionEvidence: f.candidate.evidence.candidate },
  );
  await fs.writeFile(input, JSON.stringify(promoted));
  const result = plainNode([
    fileURLToPath(new URL('./create-release-manifest.mjs', import.meta.url)),
    'digest',
    '--input',
    input,
  ]);
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  assert.match(result.stdout.trim(), /^sha256:[a-f0-9]{64}$/);
});

test('component proof remains explicit and cannot authorize a deployment', () => {
  const f = integrationFixture();
  assertCiRetainedValidation(f.receipt, f.publication, f.candidate);
  const promoted = promoteStudioServerReleaseManifest(
    {
      ...f.candidate,
      evidence: { ...f.candidate.evidence, integration: f.receipt },
    },
    { promotionEvidence: f.candidate.evidence.candidate },
  );
  assert.equal(promoted.evidence.ha, undefined);
  assert.equal(promoted.evidence.runtimeControl, undefined);
  assertRuntimeQualificationArtifacts({
    candidate: f.candidate,
    promoted,
    repository: f.candidate.source.repository,
    sourceSha: f.candidate.source.sha,
    build: { runId: '123', runAttempt: 1 },
  });
  assert.throws(() => assertHaUpgradeEvidence(promoted, null), /overlap|runtime/i);
});

test('missing, skipped, mixed-source and incomplete component evidence is rejected', () => {
  const f = integrationFixture();
  for (const alter of [
    (r) => {
      r.outcome = 'failed';
    },
    (r) => {
      r.scope = 'deployment';
    },
    (r) => {
      r.binding.actorImage += '0';
    },
    (r) => {
      r.binding.images.api.digest = 'sha256:' + 'e'.repeat(64);
    },
    (r) => {
      r.binding.predecessor.sourceSha = 'e'.repeat(40);
    },
    (r) => {
      r.integration.sourceSha = 'e'.repeat(40);
    },
    (r) => {
      r.integration.runAttempt++;
    },
    (r) => {
      r.integration.jobs.browser = 'skipped';
    },
    (r) => {
      delete r.integration.jobs.deployment;
    },
    (r) => {
      r.integration.writerSettlement.processExitConfirmed = false;
    },
    (r) => {
      r.integration.writerSettlement.eventCompletionVerified = false;
    },
    (r) => {
      r.integration.writerSettlement.cancellationCoordinatorJoined = false;
    },
    (r) => {
      r.integration.writerSettlement.observationMs = 0;
    },
    (r) => {
      r.publication.packagedLifecycle.skipped = 1;
    },
    (r) => {
      r.publication.validationContract = 'retained-lifecycle-and-actor-recovery-v3';
    },
  ]) {
    const r = structuredClone(f.receipt);
    alter(r);
    assert.throws(() => assertIntegrationReleaseEvidence(r, f.candidate), String(alter));
    assert.throws(
      () =>
        assertStudioServerReleaseManifest({ ...f.candidate, evidence: { ...f.candidate.evidence, integration: r } }),
      String(alter),
    );
  }
});

test('component admission allows an isolated schema probe but never grants production compatibility', () => {
  const f = integrationFixture();
  const candidate = structuredClone(f.candidate);
  candidate.lineage.predecessor.managedWorkflowSchemaVersion--;
  const changed = integrationFixture(candidate);
  const promoted = promoteStudioServerReleaseManifest(
    { ...candidate, evidence: { ...candidate.evidence, integration: changed.receipt } },
    { promotionEvidence: candidate.evidence.candidate },
  );
  assert.doesNotThrow(() =>
    assertRuntimeQualificationArtifacts({
      candidate,
      promoted,
      repository: candidate.source.repository,
      sourceSha: candidate.source.sha,
      build: { runId: '123', runAttempt: 1 },
    }),
  );
  assert.throws(() => assertHaUpgradeEvidence(promoted, null));
});
