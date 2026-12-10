import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { parseArgs } from 'node:util';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { nativeProviderTests, rolloutSourceTests } from './rollout-test-suites.mjs';
import { repositoryPolicyEntry } from './repository-policy.mjs';

export function rolloutSourceCommands(nativeProvider = false) {
  return nativeProvider
    ? [['--test', ...nativeProviderTests]]
    : [
        [repositoryPolicyEntry],
        [
          '.yarn/releases/yarn-4.17.1.cjs',
          'workspace',
          '@valerypopoff/rivet-studio-server-api',
          'exec',
          'node',
          'scripts/check-readiness-types.mjs',
        ],
        ['deploy/studio-server/scripts/verify-test-style.mjs'],
        ['deploy/studio-server/scripts/verify-repo-structure.mjs'],
        [
          '.yarn/releases/yarn-4.17.1.cjs',
          'workspace',
          '@valerypopoff/rivet-studio-server-api',
          'run',
          'test:files',
          'src/tests/proxy-image-contract.test.ts',
        ],
        ['--test', ...rolloutSourceTests],
        [
          '--test',
          '--test-name-pattern',
          '^latest retirement admission',
          'deploy/studio-server/scripts/ha-release-gate.test.mjs',
        ],
        [
          '--test',
          '--test-name-pattern',
          'ordinary observation keeps a single truthful window:.*(?:502|synthetic-stop|truncated-web|cohort-failure|close-failure|proxy-(?:settings|recovery|zero))$',
          'deploy/studio-server/scripts/runtime-upgrade-qualification.test.mjs',
        ],
        [
          '--test',
          '--test-name-pattern',
          'shutdown proof|timed-out adapter',
          'deploy/studio-server/scripts/maintenance-deployment-plan.test.mjs',
        ],
      ];
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const { values } = parseArgs({ options: { 'native-provider': { type: 'boolean' } } });
  if (values['native-provider'])
    assert.equal(process.platform, 'linux', 'Packaged provider qualification requires the clean local Linux profile');
  for (const args of rolloutSourceCommands(values['native-provider'])) {
    const result = spawnSync(process.execPath, args, { stdio: 'inherit', env: process.env });
    if (result.error) throw result.error;
    if (result.status !== 0) process.exit(result.status ?? 1);
  }
}
