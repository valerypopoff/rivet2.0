import { spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { nativeProviderTests, rolloutSourceTests } from './rollout-test-suites.mjs';

const { values } = parseArgs({ options: { 'native-provider': { type: 'boolean' } } });
const commands = values['native-provider']
  ? [['--test', ...nativeProviderTests]]
  : [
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
      ['scripts/checks/check-ci-workflows.mjs'],
      ['scripts/checks/check-rollout-entrypoints.mjs'],
    ];
for (const args of commands) {
  const result = spawnSync(process.execPath, args, { stdio: 'inherit', env: process.env });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
