import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readdir, readFile } from 'node:fs/promises';

/** Assign the process tree to its kernel job during creation, before it runs. */
export function spawnOwnedWindowsCommand(
  program,
  args,
  { retainOnFailure = false, stopOnInputClose = false, allowNaturalExit = false, spawnProcess = spawn, ...options },
) {
  return spawnProcess(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-File', fileURLToPath(new URL('./owned-command-windows.ps1', import.meta.url))],
    {
      ...options,
      shell: false,
      windowsHide: true,
      env: {
        ...(options.env ?? process.env),
        RIVET_OWNED_COMMAND_PLAN: Buffer.from(
          JSON.stringify({
            program,
            args,
            cwd: options.cwd ?? process.cwd(),
            retainOnFailure,
            stopOnInputClose,
            allowNaturalExit,
          }),
        ).toString('base64'),
      },
    },
  );
}

/** Bound inspector/helper settlement; false is uncertainty, never success. */
export async function settleOwnedCommandTree(
  child,
  timeoutMs = 5000,
  {
    platform = process.platform,
    signalProcess = process.kill,
    spawnProcess = spawn,
    inspectLinuxGroup = inspectLinuxProcessGroup,
    now = () => performance.now(),
    deadline,
    onDiagnostic,
  } = {},
) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > 2147483647)
    throw new RangeError('Invalid command-tree settlement budget.');
  if (deadline !== undefined && !Number.isFinite(deadline))
    throw new RangeError('Invalid command-tree settlement deadline.');
  const started = now();
  const allocatedMs =
    deadline === undefined ? timeoutMs : Math.max(0, Math.min(timeoutMs, Math.floor(deadline - started)));
  const end = started + allocatedMs;
  let expired = false,
    timeout,
    observation = { reason: 'inspection-not-started' };
  const isSettled = () => expired || now() >= end;
  const onObservation = (value) => {
    if (!expired) observation = value;
  };
  const helpers = new Set();
  try {
    const stopped = await Promise.race([
      stopOwnedCommandTree(child, {
        spawnProcess,
        platform,
        signalProcess,
        inspectLinuxGroup,
        isSettled,
        onObservation,
        onHelper: (helper) => {
          helpers.add(helper);
          helper.once('close', () => helpers.delete(helper));
        },
      }).catch(() => {
        onObservation({ reason: 'inspection-failed' });
        return false;
      }),
      new Promise((resolve) => {
        timeout = setTimeout(() => {
          expired = true;
          resolve(false);
        }, allocatedMs);
      }),
    ]);
    // Timer delivery can lag behind a busy event loop. A late true result is
    // not evidence that shutdown completed within the original allowance.
    const finished = now();
    const timedOut = expired || finished >= end;
    const confirmed = stopped && !timedOut;
    onDiagnostic?.(
      Object.freeze({
        confirmed,
        platform,
        allocatedMs,
        elapsedMs: Math.max(0, finished - started),
        reason: timedOut ? 'settlement-timeout' : confirmed ? 'settled' : observation.reason,
        lastObservation: observation.reason,
        ...(observation.errorCode ? { errorCode: observation.errorCode } : {}),
      }),
    );
    return confirmed;
  } finally {
    expired = true;
    clearTimeout(timeout);
    for (const helper of helpers) {
      tryKill(helper);
      helper.stdout?.destroy();
      helper.unref();
    }
  }
}

export function tryKill(child) {
  try {
    return child.kill('SIGKILL');
  } catch {
    return false;
  }
}

export async function stopOwnedCommandTree(
  child,
  {
    spawnProcess,
    platform,
    onHelper,
    signalProcess,
    isSettled,
    inspectLinuxGroup = inspectLinuxProcessGroup,
    onObservation = () => {},
  },
) {
  if (!Number.isInteger(child.pid) || child.pid <= 0) {
    onObservation({ reason: 'invalid-process' });
    return false;
  }
  if (platform !== 'win32') {
    try {
      signalProcess(-child.pid, 'SIGKILL');
    } catch (error) {
      // The kernel's group lookup is authoritative. Once the owned group is
      // absent, unrelated procfs permissions and churn cannot invalidate exit.
      if (error.code === 'ESRCH') {
        onObservation({ reason: 'group-absent' });
        return !isSettled();
      }
      onObservation({ reason: 'signal-failed', ...safeSystemError(error) });
      return false;
    }
    // Delivery is asynchronous. Parent closure does not prove that every child
    // has left the kernel (a paused child can even retain a listening socket).
    // Poll only this freshly owned process group, under the caller's existing
    // shutdown deadline. Zombies are terminal and may await reaping by PID 1.
    while (!isSettled()) {
      const stopped =
        platform === 'linux'
          ? await inspectLinuxGroup(child.pid, { isSettled, onObservation })
          : await inspectAdapterGroup(child.pid, { spawnProcess, onHelper });
      if (platform !== 'linux')
        onObservation({ reason: stopped === null ? 'adapter-unreadable' : stopped ? 'group-stopped' : 'live-group' });
      if (stopped !== false) return stopped === true && !isSettled();
      if (isSettled()) return false;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return false;
  }
  // This PID is the still-owned child object, not a discovered process name.
  // /T includes its pg_dump/local-restore children; /F cannot be ignored by an
  // adapter's signal handler. Wait for the command before reporting failure.
  return new Promise((resolve) => {
    const taskkill = spawnProcess('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
      shell: false,
      windowsHide: true,
      stdio: 'ignore',
    });
    onHelper(taskkill);
    taskkill.once('error', () => {
      onObservation({ reason: 'adapter-unreadable' });
      tryKill(child);
      resolve(false);
    });
    taskkill.once('close', (code) => {
      onObservation({ reason: code === 0 ? 'group-stopped' : 'adapter-failed' });
      if (code !== 0) tryKill(child);
      resolve(code === 0 && !isSettled());
    });
  });
}

/** Actor images use BusyBox ps. Read Linux's native group/state fields instead
 * of assuming the GNU/BSD ps command line or hiding an unreadable process. */
export async function inspectLinuxProcessGroup(
  group,
  { list = readdir, read = readFile, isSettled = () => false, onObservation = () => {} } = {},
) {
  if (!Number.isSafeInteger(group) || group <= 0) {
    onObservation({ reason: 'invalid-process' });
    return null;
  }
  try {
    onObservation({ reason: 'process-table-scan' });
    const entries = await list('/proc');
    if (entries.length > 65536) {
      onObservation({ reason: 'process-table-limit' });
      return null;
    }
    for (const entry of entries) {
      if (isSettled()) return null;
      if (!/^[1-9][0-9]*$/.test(entry)) continue;
      let stat;
      try {
        stat = await read(`/proc/${entry}/stat`, 'utf8');
      } catch (error) {
        if (['ENOENT', 'ESRCH'].includes(error.code)) continue;
        onObservation({ reason: 'process-stat-unreadable', ...safeSystemError(error) });
        return null;
      }
      const end = stat.lastIndexOf(')');
      const fields = stat
        .slice(end + 2)
        .trim()
        .split(/\s+/);
      if (
        end < 0 ||
        !stat.startsWith(`${entry} (`) ||
        fields.length < 20 ||
        !/^[A-Za-z]$/.test(fields[0]) ||
        !/^\d+$/.test(fields[2])
      ) {
        onObservation({ reason: 'process-stat-malformed' });
        return null;
      }
      if (Number(fields[2]) === group && !/^[ZX]$/.test(fields[0])) {
        onObservation({ reason: 'live-group' });
        return false;
      }
    }
    if (isSettled()) return null;
    onObservation({ reason: 'group-stopped' });
    return true;
  } catch (error) {
    onObservation({ reason: 'process-list-unreadable', ...safeSystemError(error) });
    return null;
  }
}

function safeSystemError(error) {
  // Never include command arguments, process names, paths or arbitrary messages.
  return ['EACCES', 'EPERM', 'EIO', 'ENOENT', 'ESRCH', 'EMFILE', 'ENFILE'].includes(error?.code)
    ? { errorCode: error.code }
    : {};
}

function inspectAdapterGroup(group, { spawnProcess, onHelper }) {
  return new Promise((resolve) => {
    const probe = spawnProcess('ps', ['-axo', 'pgid=,stat='], {
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    onHelper(probe); // The outer shutdown deadline kills/unrefs a hung probe.
    let output = '';
    let invalid = false;
    probe.stdout.on('data', (chunk) => {
      if (output.length + chunk.length > 1024 * 1024) {
        invalid = true;
        tryKill(probe);
      } else output += chunk;
    });
    probe.once('error', () => resolve(null));
    probe.once('close', (code) => {
      if (code !== 0 || invalid || !output.trim()) return resolve(null);
      let live = false;
      for (const line of output.split(/\r?\n/).filter((value) => value.trim())) {
        const entry = /^\s*(\d+)\s+([A-Zt][<NLSsl+EIXV]*)\s*$/.exec(line);
        if (!entry) return resolve(null);
        if (Number(entry[1]) === group && !/^[ZX]/.test(entry[2])) live = true;
      }
      resolve(!live);
    });
  });
}
