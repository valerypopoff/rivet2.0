import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectLocalCopyCapacity } from '../local-metadata/copy-capacity.js';
import {
  assertLocalControlPaths,
  localMetadataControlRoot,
  localMetadataSourceRoots,
} from '../local-metadata/runtime-control.js';
import { localUpgradeFailure } from '../local-metadata/upgrade-diagnostics.js';
import { fingerprintVmMigrationSource } from './vm-migration-source-manifest.js';

async function main(): Promise<void> {
  if (process.argv[2] === '--help') {
    console.log(
      'Usage: local-metadata-control --fingerprint | --capacity | --check-workflows\nRead-only inspection of an offline legacy backup. Requires four explicit absolute source roots. No serving, upgrade, initialization or rollback is supported.',
    );
    return;
  }
  if (process.argv.length !== 3 || !['--fingerprint', '--capacity', '--check-workflows'].includes(process.argv[2]!))
    throw new Error('Unsupported local metadata control command.');
  for (const key of [
    'RIVET_WORKFLOWS_ROOT',
    'RIVET_WORKFLOW_RECORDINGS_ROOT',
    'RIVET_APP_DATA_ROOT',
    'RIVET_RUNTIME_LIBRARIES_ROOT',
  ])
    if (!process.env[key] || !path.isAbsolute(process.env[key]!))
      throw new Error('Four explicit absolute source roots are required.');
  const source = localMetadataSourceRoots();
  if (process.argv[2] === '--check-workflows') {
    try {
      const { checkLocalWorkflowSource } = await import('../local-metadata/filesystem-workflow-source.js');
      console.log(JSON.stringify({ valid: true, ...(await checkLocalWorkflowSource(source.workflows)) }));
    } catch (error) {
      console.log(JSON.stringify({ valid: false, failure: localUpgradeFailure('workflows', error) }));
      process.exitCode = 2;
    }
    return;
  }
  if (process.argv[2] === '--fingerprint') {
    // Read twice: a moving backup is not certification of a frozen snapshot.
    const fingerprint = await fingerprintVmMigrationSource(source);
    if ((await fingerprintVmMigrationSource(source)) !== fingerprint)
      throw new Error('Backup changed while inspected.');
    console.log(JSON.stringify({ sourceFingerprint: fingerprint }));
    return;
  }
  const root = localMetadataControlRoot();
  await assertLocalControlPaths(root, source);
  if (process.argv[2] === '--capacity') {
    const capacity = await inspectLocalCopyCapacity(source, root);
    console.log(JSON.stringify(capacity));
    if (!capacity.fits) process.exitCode = 2;
    return;
  }
}
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]))
  main().catch(() => {
    console.error(
      'Local metadata control command refused. Preserve source and control volumes; do not reset an established installation.',
    );
    process.exitCode = 1;
  });
