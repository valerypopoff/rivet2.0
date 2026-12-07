import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadHaBrowserRuntime } from '../../deploy/studio-server/scripts/lib/ha-browser-probe.mjs';
import {
  runManagedGateCommand,
  waitForManagedGateCommands,
} from '../../deploy/studio-server/scripts/lib/managed-gate-command.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));

export async function prepareHaBrowserRuntime({
  rootDir = root,
  command = runManagedGateCommand,
  load = loadHaBrowserRuntime,
  signal,
} = {}) {
  // CI and the local phase allow three minutes; leave thirty seconds to settle children.
  const bounded = AbortSignal.timeout(150_000);
  const combined = signal ? AbortSignal.any([signal, bounded]) : bounded;
  combined.throwIfAborted();
  await command(
    process.execPath,
    [
      path.join(rootDir, '.yarn/releases/yarn-4.17.1.cjs'),
      'workspace',
      '@valerypopoff/rivet2-core',
      'run',
      'build:cjs',
    ],
    { cwd: rootDir, signal: combined },
  );
  combined.throwIfAborted();
  const runtime = load(rootDir);
  return { core: true, playwright: runtime.playwrightVersion };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const controller = new AbortController();
  const abort = () => controller.abort(Error('HA browser preparation cancelled'));
  process.once('SIGINT', abort);
  process.once('SIGTERM', abort);
  try {
    console.log(JSON.stringify(await prepareHaBrowserRuntime({ signal: controller.signal })));
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    await waitForManagedGateCommands();
    process.removeListener('SIGINT', abort);
    process.removeListener('SIGTERM', abort);
  }
}
