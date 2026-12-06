import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { execFileSync } from 'node:child_process';

const e = process.env;
assert.equal(e.GITHUB_ACTIONS, 'true');
assert.equal(e.GITHUB_EVENT_NAME, 'workflow_dispatch');
assert.match(e.GITHUB_SHA, /^[a-f0-9]{40}$/);
assert.match(e.GITHUB_RUN_ID, /^[1-9][0-9]*$/);
assert.match(e.GITHUB_RUN_ATTEMPT, /^[1-9][0-9]*$/);
const image = execFileSync('docker', ['image', 'inspect', '--format', '{{.Id}}', `rivet-ci-actor:${e.GITHUB_SHA}`], {
  encoding: 'utf8',
  timeout: 10000,
  stdio: ['ignore', 'pipe', 'pipe'],
}).trim();
assert.match(image, /^sha256:[a-f0-9]{64}$/);
await fs.mkdir('artifacts/pilot-actor', { recursive: true });
await fs.writeFile(
  'artifacts/pilot-actor/descriptor.json',
  JSON.stringify({
    protocol: 'ci-local-actor-pilot-v1',
    sourceSha: e.GITHUB_SHA,
    runId: e.GITHUB_RUN_ID,
    runAttempt: Number(e.GITHUB_RUN_ATTEMPT),
    actor: { image },
  }),
  { flag: 'wx' },
);
