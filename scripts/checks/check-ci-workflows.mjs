import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseDocument } from 'yaml';

const directory = '.github/workflows';
const active = fs.readdirSync(directory).filter((name) => /\.ya?ml$/.test(name));
for (const name of active) {
  const file = path.join(directory, name);
  const document = parseDocument(fs.readFileSync(file, 'utf8'), { uniqueKeys: true });
  assert.equal(document.errors.length, 0, `${file}: ${document.errors.join('\n')}`);
  const workflow = document.toJS();
  // Studio Server's active pipeline owns these policies; unrelated release
  // workflows retain their existing platform/toolchain versions.
  const studio = /^(?:build|deploy-studio-server|studio-server-)/.test(name);
  for (const [jobName, job] of Object.entries(workflow.jobs)) {
    if (studio && job['runs-on'])
      assert.ok(
        Number.isInteger(job['timeout-minutes']) && job['timeout-minutes'] > 0,
        `${file}/${jobName}: set timeout-minutes`,
      );
    for (const step of job.steps ?? [])
      if (studio && step.uses && !step.uses.startsWith('./'))
        assert.match(step.uses, /^[^@]+@[a-f0-9]{40}$/, `${file}/${jobName}: pin ${step.uses}`);
  }
}
const local = '.data/tools/actionlint/1.7.12/actionlint.exe';
const binary = process.env.ACTIONLINT ?? (process.platform === 'win32' && fs.existsSync(local) ? local : 'actionlint');
execFileSync(binary, ['-shellcheck=', '-pyflakes=', ...active.map((name) => path.join(directory, name))], {
  stdio: 'inherit',
});
console.log(`Validated ${active.length} workflows with actionlint, pinned Studio Server actions and job timeouts.`);
