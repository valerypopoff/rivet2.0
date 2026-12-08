import fs from 'node:fs/promises';
import path from 'node:path';
import { runManagedGateCommand } from './managed-gate-command.mjs';
import { parse } from 'yaml';

/** Helm stores the submitted overlay plus overrides in release.config. Bind
 * that exact input, rather than a hash that omits the shared overlay. */
export async function submittedHaReleaseValues(values, overlay) {
  const merge = (base, override) => {
    const result = { ...base };
    for (const [key, value] of Object.entries(override))
      result[key] =
        value &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        result[key] &&
        typeof result[key] === 'object' &&
        !Array.isArray(result[key])
          ? merge(result[key], value)
          : structuredClone(value);
    return result;
  };
  return merge(parse(await fs.readFile(overlay, 'utf8')), JSON.parse(JSON.stringify(values)));
}

export function haReleaseValuesArguments(
  config,
  file,
  { chartDirectory, overlay, waitForReady = true, allowInstall = true },
) {
  return [
    '--kube-context',
    config.context,
    'upgrade',
    ...(allowInstall ? ['--install'] : []),
    config.release,
    chartDirectory,
    '-n',
    config.namespace,
    '-f',
    overlay,
    '-f',
    file,
    ...(waitForReady ? ['--wait', '--wait-for-jobs'] : []),
    // The cleanup-only path changes the idle floor of an existing release.
    // It must neither rerun schema/bootstrap hooks nor prune original evidence.
    ...(!allowInstall ? ['--no-hooks', '--history-max', '0'] : []),
    '--timeout',
    '600s',
  ];
}

/** One Helm-values write implementation for the normal and cleanup-only gates. */
export async function applyHaReleaseValues(gate, values, name, options) {
  const file = path.join(gate.config.artifactsDir, name);
  await fs.mkdir(gate.config.artifactsDir, { recursive: true });
  await fs.writeFile(file, JSON.stringify(values));
  await options.beforeWrite?.();
  await runManagedGateCommand(
    gate.helmBin,
    haReleaseValuesArguments(gate.config, file, options),
    gate.retainedCommandOptions,
  );
  return file;
}
