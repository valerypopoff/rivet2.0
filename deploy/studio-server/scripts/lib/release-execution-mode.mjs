import assert from 'node:assert/strict';

/** Qualification-only retains evidence, but cannot publish or deploy a release. */
export function qualificationOnlyInput(env) {
  const value = env.RIVET_QUALIFICATION_ONLY ?? 'false';
  assert.ok(['true', 'false'].includes(value), 'Qualification-only must be an explicit boolean');
  if (value === 'false') return false;
  assert.equal(env.RIVET_QUALIFICATION_DEPLOY_PRODUCTION, 'false', 'Qualification-only requires deployment disabled');
  for (const key of [
    'QUALIFIED_PUBLICATION_RUN_ID',
    'RECOVERED_OPERATION_URI',
    'RECOVERED_OPERATION_SHA256',
    'RIVET_QUALIFICATION_SIZING_REQUESTS',
  ])
    assert.ok(!env[key], `Qualification-only cannot use ${key}`);
  assert.ok(
    !env.QUALIFIED_PREFLIGHT_ONLY || env.QUALIFIED_PREFLIGHT_ONLY === 'false',
    'Qualification-only cannot run production preflight',
  );
  assert.ok(
    !env.RIVET_QUALIFICATION_ENVIRONMENT_MODE || env.RIVET_QUALIFICATION_ENVIRONMENT_MODE === 'reusable-cluster',
    'Qualification-only requires reusable staging',
  );
  return true;
}
