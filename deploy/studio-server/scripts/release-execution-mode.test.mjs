import assert from 'node:assert/strict';
import test from 'node:test';
import { qualificationOnlyInput } from './lib/release-execution-mode.mjs';

test('ordinary release mode keeps existing deployment and sizing input handling', () => {
  assert.equal(qualificationOnlyInput({}), false);
  assert.equal(
    qualificationOnlyInput({ RIVET_QUALIFICATION_ONLY: 'false', RIVET_QUALIFICATION_DEPLOY_PRODUCTION: 'true' }),
    false,
  );
});

test('qualification-only requires deployment disabled and refuses production reuse, recovery and sizing', () => {
  const env = { RIVET_QUALIFICATION_ONLY: 'true', RIVET_QUALIFICATION_DEPLOY_PRODUCTION: 'false' };
  assert.equal(qualificationOnlyInput(env), true);
  for (const [key, value] of Object.entries({
    RIVET_QUALIFICATION_DEPLOY_PRODUCTION: 'true',
    QUALIFIED_PUBLICATION_RUN_ID: '123',
    RECOVERED_OPERATION_URI: 'gs://private/receipt#1',
    RECOVERED_OPERATION_SHA256: 'a'.repeat(64),
    QUALIFIED_PREFLIGHT_ONLY: 'true',
    RIVET_QUALIFICATION_SIZING_REQUESTS: '{}',
    RIVET_QUALIFICATION_ENVIRONMENT_MODE: 'temporary',
  }))
    assert.throws(() => qualificationOnlyInput({ ...env, [key]: value }), /Qualification-only/);
  assert.throws(() => qualificationOnlyInput({ RIVET_QUALIFICATION_ONLY: 'true' }), /deployment disabled/);
  for (const value of ['', '1', 'FALSE'])
    assert.throws(() => qualificationOnlyInput({ ...env, RIVET_QUALIFICATION_ONLY: value }), /boolean/);
});
