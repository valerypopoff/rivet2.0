import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { linuxHousekeepingTests as files } from '../../../scripts/ci/rollout-test-suites.mjs';
const folder = 'deploy/studio-server/images/api';
const result =
  process.platform === 'linux'
    ? spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' })
    : spawnSync(
        'docker',
        [
          'run',
          '--rm',
          '--network',
          'none',
          '--entrypoint',
          'node',
          '--mount',
          `type=bind,source=${path.resolve(folder)},target=/workspace/${folder},readonly`,
          '--mount',
          `type=bind,source=${path.resolve('deploy/studio-server/scripts')},target=/workspace/deploy/studio-server/scripts,readonly`,
          process.env.RIVET_HOUSEKEEPING_TEST_IMAGE || 'node:24-alpine',
          '--test',
          ...files.map((f) => `/workspace/${f}`),
        ],
        { stdio: 'inherit', windowsHide: true },
      );
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
