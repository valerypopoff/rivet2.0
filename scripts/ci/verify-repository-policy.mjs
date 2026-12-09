import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runManagedGateCommand } from '../../deploy/studio-server/scripts/lib/managed-gate-command.mjs';
import { assertRepositoryPolicyRegistration, runRepositoryPolicy } from './repository-policy.mjs';
import { rolloutSourceCommands } from './verify-rollout-source.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assertRepositoryPolicyRegistration(pkg.scripts['test:style'], rolloutSourceCommands());
  const signal = AbortSignal.timeout(120000);
  await runRepositoryPolicy((args) =>
    runManagedGateCommand(process.execPath, args, {
      cwd: root,
      env: process.env,
      signal,
      timeoutMs: 60000,
      settleTree: true,
    }),
  );
}
