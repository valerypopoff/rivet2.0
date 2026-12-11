import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { assertRepositoryPolicyRegistration, runRepositoryPolicy } from './repository-policy.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assertRepositoryPolicyRegistration(pkg.scripts['test:style']);
  await runRepositoryPolicy((args) =>
    spawnSync(process.execPath, args, {
      cwd: root,
      stdio: 'inherit',
      timeout: 60_000,
    }),
  );
}
