import fs from 'node:fs';
import { runManagedGateCommand } from '../../deploy/studio-server/scripts/lib/managed-gate-command.mjs';

export async function runLocalCommand(program, args, { log, ...options } = {}) {
  if (!log) return runManagedGateCommand(program, args, options);
  const descriptor = fs.openSync(log, 'w', 0o644);
  let failed = false;
  try {
    return await runManagedGateCommand(program, args, {
      ...options,
      onOutput: (chunk) => fs.writeSync(descriptor, chunk),
    });
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    try {
      fs.closeSync(descriptor);
    } catch (error) {
      if (!failed) throw error;
    }
  }
}
