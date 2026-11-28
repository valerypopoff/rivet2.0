import { setTimeout as delay } from 'node:timers/promises';
import { WindowsProcessJobs } from './windows-process-jobs.js';
import { readLinuxProcessIdentity } from './linux-process.js';

if (!process.send) throw new Error('Execution guardian requires its API owner.');
const workers = new Map<number, string>();
let closing = false;
let commands = Promise.resolve();
const windowsJobs = process.platform === 'win32' ? new WindowsProcessJobs(() => process.exit(1)) : undefined;
async function identity(pid: number): Promise<string | undefined> {
  if (process.platform !== 'linux') throw new Error('Execution guardian is supported on Windows and Linux only.');
  const value = await readLinuxProcessIdentity(pid);
  if (value && value.group !== pid) throw new Error('Execution worker has no owned process group.');
  return value?.birth;
}
function groupExists(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw error;
  }
}
async function terminate(pid: number): Promise<void> {
  const birth = workers.get(pid);
  if (!birth) throw new Error('Execution process is not registered.');
  if (windowsJobs) await windowsJobs.terminate(pid, birth);
  else {
    const current = await identity(pid);
    if (current && current !== birth) throw new Error('Execution worker identity changed.');
    // A Linux process-group ID remains owned while members remain. Children of
    // the session leader inherit this group unless explicitly detached.
    // The native subreaper owns detached descendants too. Let it kill/reap
    // the complete tree before it exits; a group SIGKILL would destroy it first.
    if (current) {
      try {
        process.kill(pid, 'SIGTERM');
      } catch (error) {
        // The owner may exit between identity lookup and signalling. Still
        // require the complete process group to disappear below.
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
      }
    }
    const deadline = performance.now() + 5000;
    while (groupExists(pid)) {
      if (performance.now() > deadline) throw new Error('Execution process group exit not confirmed.');
      await delay(10);
    }
  }
  workers.delete(pid);
}
async function closeAll() {
  closing = true;
  await Promise.all([...workers.keys()].map(terminate));
  await windowsJobs?.close();
}
process.on('message', (request: { type?: string; id?: number; pid?: number }) => {
  if (!request || !Number.isSafeInteger(request.id)) return;
  commands = commands.then(async () => {
    try {
      if (request.type === 'close') await closeAll();
      else {
        const pid = request.pid!;
        if (closing || !Number.isSafeInteger(pid) || pid <= 0) throw new Error('Invalid guardian operation.');
        if (request.type === 'register') {
          if (workers.has(pid)) throw new Error('Worker is already registered.');
          const birth = windowsJobs ? await windowsJobs.register(pid) : await identity(pid);
          if (!birth) throw new Error('Execution worker exited before registration.');
          workers.set(pid, birth);
        } else if (request.type === 'terminate') await terminate(pid);
        else throw new Error('Unknown guardian operation.');
      }
      process.send?.({ id: request.id });
      if (request.type === 'close') process.disconnect();
    } catch {
      process.send?.({ id: request.id, error: 'Execution process ownership/settlement was not confirmed.' });
    }
  });
});
process.once('disconnect', () => {
  // This loop is independent of authored Code. Retain ownership and retry if
  // an OS termination observation fails instead of abandoning runnable work.
  void (async () => {
    await commands;
    while (workers.size) {
      try {
        await closeAll();
      } catch {
        await delay(1000);
      }
    }
    await windowsJobs?.close();
  })();
});
