import { spawn } from 'node:child_process';
import { AsyncLocalStorage } from 'node:async_hooks';
import { fileURLToPath } from 'node:url';
import { settleOwnedCommandTree, spawnOwnedWindowsCommand } from './owned-command-tree.mjs';
import { findExecutableOnPath } from './k8s-tools.mjs';

const rootDir = fileURLToPath(new URL('../../../../', import.meta.url));
const scope = new AsyncLocalStorage();
const active = new Set();

// Cancellation applies only to the test phase. Settlement and cleanup run in a
// fresh scope and must remain usable after a failed or interrupted observation.
export const withManagedGateSignal = (signal, action) => scope.run(signal, action);
export const managedGateSignal = () => scope.getStore();
export async function waitForManagedGateCommands() {
  await Promise.all([...active]);
}

export async function runManagedGateCommand(program, args, options = {}) {
  const {
    cwd = rootDir,
    input,
    capture = options.maxOutputBytes !== undefined || process.env.RIVET_QUALIFICATION_RECEIPT_STDOUT === '1',
    allowFailure = false,
    env = process.env,
    signal: commandSignal,
    killAfterMs = 5000,
    settleTree = false,
    retainOnFailure = false,
    maxOutputBytes,
    onOutput,
    timeoutMs,
  } = options;
  if (timeoutMs !== undefined && (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0))
    throw new RangeError('Native command deadline is invalid.');
  const deadline = timeoutMs === undefined ? undefined : performance.now() + timeoutMs;
  if (
    maxOutputBytes !== undefined &&
    (!capture || !Number.isSafeInteger(maxOutputBytes) || maxOutputBytes < 1 || maxOutputBytes > 32 * 1024 * 1024)
  )
    throw new RangeError('Native command output bound is invalid.');
  if (onOutput !== undefined && (typeof onOutput !== 'function' || !capture || maxOutputBytes === undefined))
    throw new TypeError('An output observer requires bounded capture.');
  const ownTree = settleTree || maxOutputBytes !== undefined;
  const phaseSignal = scope.getStore();
  const signals = [
    phaseSignal,
    commandSignal,
    timeoutMs === undefined ? undefined : AbortSignal.timeout(timeoutMs),
  ].filter(Boolean);
  const signal = signals.length > 1 ? AbortSignal.any(signals) : signals[0];
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    // Release workers run on Linux. Give each client its own process group so
    // cancellation also reaches auth helpers that inherited its output pipes.
    const processGroup = process.platform !== 'win32';
    const windowsJob = ownTree && process.platform === 'win32';
    if (windowsJob) {
      // Spread Windows environments lose process.env's case-insensitive lookup.
      const pathKey = Object.keys(env)
        .sort()
        .find((key) => key.toUpperCase() === 'PATH');
      program = findExecutableOnPath(program, { ...env, PATH: env[pathKey] });
      if (!program || !program.toLowerCase().endsWith('.exe'))
        throw Error('Owned release executable is unavailable on this runner.');
    }
    const spawnOptions = {
      cwd,
      shell: false,
      windowsHide: true,
      detached: processGroup,
      env,
      stdio: capture ? ['pipe', 'pipe', 'pipe'] : input == null ? 'inherit' : ['pipe', 'inherit', 'inherit'],
    };
    const child = windowsJob
      ? spawnOwnedWindowsCommand(program, args, { ...spawnOptions, retainOnFailure })
      : spawn(program, args, spawnOptions);
    let stdout = '',
      stderr = '',
      childError,
      timer,
      bytes = 0,
      outputExceeded = false,
      outputObserverFailed = false;
    child.stdin?.on('error', () => {}); // EPIPE is explained by the child's closure.
    child.stdin?.end(input); // Captured commands always receive input or EOF.
    let closed;
    const closure = new Promise((done) => {
      closed = done;
    });
    active.add(closure);
    const terminate = (signal) => {
      try {
        if (processGroup && child.pid) process.kill(-child.pid, signal);
        else child.kill(signal);
      } catch (error) {
        if (error.code !== 'ESRCH') {
          childError ??= error;
          child.kill(signal);
        }
      }
    };
    const abort = () => {
      terminate('SIGTERM');
      // Only this owned client group is killed; never shorten Pod draining.
      timer ??= setTimeout(() => terminate('SIGKILL'), killAfterMs);
    };
    const captureChunk = (chunk, stream) => {
      if (outputExceeded) return;
      bytes += Buffer.byteLength(chunk);
      if (maxOutputBytes !== undefined && bytes > maxOutputBytes) {
        outputExceeded = true;
        childError ??= Object.assign(new Error('Native command output exceeded its limit.'), {
          code: 'RIVET_COMMAND_OUTPUT_LIMIT',
        });
        abort();
        return;
      }
      if (stream === 'stdout') stdout += String(chunk);
      else stderr += String(chunk);
      // Synchronous observers see only accepted, bounded bytes. A failed log
      // sink cancels this command while retaining the original phase signal.
      if (!outputObserverFailed && onOutput) {
        try {
          onOutput(chunk, stream);
        } catch (error) {
          outputObserverFailed = true;
          childError ??= error instanceof Error ? error : new Error(String(error));
          abort();
        }
      }
    };
    child.stdout?.on('data', (chunk) => captureChunk(chunk, 'stdout'));
    child.stderr?.on('data', (chunk) => captureChunk(chunk, 'stderr'));
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    child.once('error', (error) => {
      childError = error;
    });
    let settlement;
    const settle = (code) => {
      if (
        ownTree &&
        processGroup &&
        child.pid &&
        !(retainOnFailure && code !== 0 && !signal?.aborted && !outputExceeded)
      )
        settlement ??= settleOwnedCommandTree(child, killAfterMs).then(
          (confirmed) => {
            if (!confirmed) childError ??= Error('Owned release process-tree shutdown is unconfirmed.');
          },
          (error) => {
            childError ??= error;
          },
        );
      return settlement;
    };
    // Descendants may keep the output pipes open after the CLI exits. Waiting
    // for close before stopping them deadlocks that otherwise successful exit.
    if (ownTree && processGroup) child.once('exit', settle);
    child.once('close', async (code) => {
      // A helper can close/inherit no pipes and outlive the client. Finish its
      // cancelled group even when the client closes before the escalation timer.
      if ((signal?.aborted || outputExceeded) && processGroup) terminate('SIGKILL');
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (ownTree && processGroup) await settle(code);
      active.delete(closure);
      closed(); // A kill request is not proof of closure.
      if (outputExceeded) return reject(childError);
      if (signal?.aborted) return reject(signal.reason);
      if (deadline !== undefined && performance.now() >= deadline)
        return reject(Error('Native command deadline exceeded before success acknowledgement.'));
      if (childError) return reject(childError);
      const exitCode = code ?? 1;
      if (exitCode === 0 || allowFailure) return resolve({ exitCode, stdout, stderr });
      reject(
        new Error(
          `Command failed with exit code ${exitCode}: ${[program, ...args].join(' ')}${stderr ? `\n${stderr}` : ''}`,
        ),
      );
    });
  });
}
