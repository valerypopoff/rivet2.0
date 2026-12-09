import fs from 'node:fs';
import { runManagedGateCommand } from '../../deploy/studio-server/scripts/lib/managed-gate-command.mjs';

export async function runLocalCommand(program, args, { log, phaseDeadline, ...options } = {}) {
  if (phaseDeadline) {
    const remaining = phaseDeadline.remaining();
    if (options.timeoutMs === undefined) options.timeoutMs = remaining;
    else if (Number.isSafeInteger(options.timeoutMs) && options.timeoutMs > 0)
      options.timeoutMs = Math.min(options.timeoutMs, remaining);
    const phaseSignal = phaseDeadline.signal();
    options.signal = options.signal ? AbortSignal.any([options.signal, phaseSignal]) : phaseSignal;
  }
  const execute = async (commandOptions) => {
    const result = await runManagedGateCommand(program, args, commandOptions);
    phaseDeadline?.remaining(); // A delayed timer callback cannot admit a late reply.
    return result;
  };
  if (!log) return execute(options);
  if (options.onOutput !== undefined && typeof options.onOutput !== 'function')
    throw new TypeError('An output observer must be a function.');
  const descriptor = fs.openSync(log, 'w', 0o644);
  let failed = false;
  try {
    return await execute({
      ...options,
      onOutput: (chunk, stream) => {
        fs.writeSync(descriptor, chunk);
        options.onOutput?.(chunk, stream);
      },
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
