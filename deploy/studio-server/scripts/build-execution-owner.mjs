import { spawnSync } from 'node:child_process';
import { mkdirSync, lstatSync, chmodSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform === 'linux') {
  const source = fileURLToPath(
    new URL('../../../packages/studio-server-api/src/hosted-execution/native/execution-owner.c', import.meta.url),
  );
  const output = fileURLToPath(
    new URL(
      '../../../packages/studio-server-api/dist/studio-server-api/src/hosted-execution/native/execution-owner',
      import.meta.url,
    ),
  );
  if (process.argv.includes('--restore')) {
    const file = lstatSync(output);
    if (!file.isFile() || file.isSymbolicLink() || file.size === 0)
      throw new Error('The compiled execution owner is missing or invalid.');
    chmodSync(output, 0o755);
    process.exit(0);
  }
  mkdirSync(dirname(output), { recursive: true });
  const result = spawnSync('cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', source, '-o', output], {
    stdio: 'inherit',
  });
  if (result.error) throw new Error('The Linux execution owner requires a C compiler (cc).', { cause: result.error });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
