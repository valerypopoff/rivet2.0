import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { assertToolingIdentity } from './release-tooling.mjs';

const canonical = (value) =>
  Array.isArray(value)
    ? value.map(canonical)
    : value && typeof value === 'object'
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, canonical(value[key])]),
        )
      : value;
const hash = (value) =>
  createHash('sha256')
    .update(JSON.stringify(canonical(value)))
    .digest('hex');

// This fingerprint binds evidence to the critical source. It does not select
// the duration of the cloud test or imply that earlier stress tests ran again.
export function routineSourcePath(file) {
  return ['packages/app/', 'packages/studio-server-web/', 'packages/docs/', 'developer-docs/', 'docs/'].some((prefix) =>
    file.startsWith(prefix),
  );
}

/** Hash committed critical paths, modes and blob IDs after verifying the actual
 * checkout. Git objects make the fingerprint independent of CRLF and sparse UI
 * projections; replacement refs and hidden working changes remain forbidden. */
export async function qualificationSafetyDigest(root, sha) {
  const { verifyActorSource } = await import('./verify-release-source.mjs');
  await verifyActorSource(root, sha);
  const tree = execFileSync(
    'git',
    ['--no-replace-objects', '-c', 'core.fsmonitor=false', 'ls-tree', '-rz', '--full-tree', 'HEAD'],
    { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
  );
  const critical = tree
    .split('\0')
    .filter(Boolean)
    .filter((entry) => {
      assert.match(entry, /^\d{6} (?:blob|commit) [a-f0-9]{40}\t/);
      return !routineSourcePath(entry.slice(entry.indexOf('\t') + 1));
    });
  assert.ok(critical.length, 'Critical source inventory is empty');
  return hash(critical);
}

// Parse existing manifests without generating new qualification plans.
export function assertQualificationPlan(plan) {
  assert.ok([1, 2].includes(plan.protocol));
  assert.deepEqual(
    Object.keys(plan).sort(),
    [
      'protocol',
      'tier',
      'safetyDigest',
      'configurationDigest',
      ...(plan.tooling ? ['tooling'] : []),
      ...(plan.protocol === 1 ? ['fullBaselineManifestDigest'] : []),
    ].sort(),
  );
  assert.ok(['full', 'focused'].includes(plan.tier));
  for (const key of ['safetyDigest', 'configurationDigest']) assert.match(plan[key], /^[a-f0-9]{64}$/);
  if (plan.protocol === 1) {
    if (plan.tier === 'full') assert.equal(plan.fullBaselineManifestDigest, null);
    else assert.match(plan.fullBaselineManifestDigest, /^sha256:[a-f0-9]{64}$/);
  }
  return {
    protocol: plan.protocol,
    tier: plan.tier,
    safetyDigest: plan.safetyDigest,
    configurationDigest: plan.configurationDigest,
    ...(plan.tooling ? { tooling: assertToolingIdentity(plan.tooling) } : {}),
    ...(plan.protocol === 1 ? { fullBaselineManifestDigest: plan.fullBaselineManifestDigest } : {}),
  };
}
