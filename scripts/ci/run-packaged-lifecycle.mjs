import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';

assert.equal(process.platform, 'linux');
const sourceSha = execFileSync('git', ['--no-replace-objects', 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
assert.match(sourceSha, /^[a-f0-9]{40}$/);
const files = [
  'deploy/studio-server/scripts/fast-rollout-failure.test.mjs',
  'deploy/studio-server/scripts/command-tree-settlement.test.mjs',
  'deploy/studio-server/images/api/maintenance-lock.test.mjs',
  'deploy/studio-server/images/api/housekeeping-supervisor.test.mjs',
  'deploy/studio-server/scripts/ci-retained-recovery.test.mjs',
  'deploy/studio-server/scripts/staging-recovery-contract.test.mjs',
  'deploy/studio-server/scripts/retained-staging-reuse.test.mjs',
  'deploy/studio-server/scripts/staging-bootstrap-origin.test.mjs',
];
const result = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...files], {
  encoding: 'utf8',
  timeout: 180000,
  maxBuffer: 16 * 1024 * 1024,
});
process.stdout.write(result.stdout ?? '');
process.stderr.write(result.stderr ?? '');
assert.ifError(result.error);
assert.equal(result.status, 0, 'Packaged lifecycle regressions failed');
assert.match(
  result.stdout,
  /a short kill delay does not shorten settlement, which stays within the original command deadline/,
  'Packaged lifecycle output is missing command-tree settlement coverage',
);
const counts = {};
for (const key of ['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo']) {
  const matches = [...result.stdout.matchAll(new RegExp(`^# ${key} (\\d+)$`, 'gm'))];
  assert.equal(matches.length, 1, `Missing or ambiguous ${key} summary`);
  counts[key] = Number(matches[0][1]);
}
assert.ok(counts.tests > 0 && counts.tests === counts.pass);
for (const key of ['fail', 'cancelled', 'skipped', 'todo']) assert.equal(counts[key], 0);
fs.mkdirSync('/app/artifacts', { recursive: true });
fs.writeFileSync(
  '/app/artifacts/packaged-lifecycle.json',
  JSON.stringify({
    contract: 'packaged-lifecycle-v1',
    sourceSha,
    platform: process.platform,
    runtime: process.version,
    outcome: 'passed',
    tests: counts.tests,
    passed: counts.pass,
    failed: counts.fail,
    cancelled: counts.cancelled,
    skipped: counts.skipped,
    todo: counts.todo,
    outputSha256: createHash('sha256').update(result.stdout).digest('hex'),
  }) + '\n',
  { flag: 'wx' },
);
