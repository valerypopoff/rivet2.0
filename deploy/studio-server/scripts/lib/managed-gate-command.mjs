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

// Managed commands always own their descendants. Capture/logging options only
// control output; they cannot select a different process lifetime. Keep this
// implementation shared by the real runner and deterministic boundary tests.
export function createManagedGateCommand({
  spawnProcess = spawn,
  platform = process.platform,
  signalProcess = process.kill,
  settleCommandTree = settleOwnedCommandTree,
  now = () => performance.now(),
} = {}) {
  return (program, args, options = {}) =>
    executeManagedGateCommand(program, args, options, {
      spawnProcess,
      platform,
      signalProcess,
      settleCommandTree,
      now,
    });
}

export const runManagedGateCommand = createManagedGateCommand();

async function executeManagedGateCommand(
  program,
  args,
  options,
  { spawnProcess, platform, signalProcess, settleCommandTree, now },
) {
  const {
    cwd = rootDir,
    input,
    capture = options.maxOutputBytes !== undefined || process.env.RIVET_QUALIFICATION_RECEIPT_STDOUT === '1',
    allowFailure = false,
    env = process.env,
    signal: commandSignal,
    killAfterMs = 5000,
    retainOnFailure = false,
    maxOutputBytes,
    onOutput,
    onSettlement,
    timeoutMs,
  } = options;
  // Older qualified callers explicitly request this guarantee. Retain that
  // compatible spelling, but never accept an instruction to weaken it.
  if (options.settleTree !== undefined && options.settleTree !== true)
    throw new TypeError('Managed commands require process-tree ownership.');
  for (const [name, value] of Object.entries({ capture, allowFailure, retainOnFailure }))
    if (typeof value !== 'boolean') throw new TypeError(`Native command ${name} must be boolean.`);
  if (timeoutMs !== undefined && (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0))
    throw new RangeError('Native command deadline is invalid.');
  if (!Number.isSafeInteger(killAfterMs) || killAfterMs < 0 || killAfterMs > 2147483647)
    throw new RangeError('Native command kill delay is invalid.');
  const deadline = timeoutMs === undefined ? undefined : now() + timeoutMs;
  if (
    maxOutputBytes !== undefined &&
    (!capture || !Number.isSafeInteger(maxOutputBytes) || maxOutputBytes < 1 || maxOutputBytes > 32 * 1024 * 1024)
  )
    throw new RangeError('Native command output bound is invalid.');
  if (onOutput !== undefined && (typeof onOutput !== 'function' || !capture || maxOutputBytes === undefined))
    throw new TypeError('An output observer requires bounded capture.');
  if (onSettlement !== undefined && typeof onSettlement !== 'function')
    throw new TypeError('A settlement observer must be a function.');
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
    const processGroup = platform !== 'win32';
    if (!processGroup) {
      // Spread Windows environments lose process.env's case-insensitive lookup.
      const pathKey = Object.keys(env)
        .sort()
        .find((key) => key.toUpperCase() === 'PATH');
      program = findExecutableOnPath(program, { ...env, PATH: env[pathKey] });
      if (!program || !program.toLowerCase().endsWith('.exe'))
        throw Object.assign(Error('Owned release executable is unavailable on this runner.'), { code: 'ENOENT' });
    }
    const spawnOptions = {
      cwd,
      shell: false,
      windowsHide: true,
      detached: processGroup,
      env,
      stdio: capture ? ['pipe', 'pipe', 'pipe'] : input == null ? 'inherit' : ['pipe', 'inherit', 'inherit'],
    };
    const child = !processGroup
      ? spawnOwnedWindowsCommand(program, args, { ...spawnOptions, retainOnFailure, spawnProcess })
      : spawnProcess(program, args, spawnOptions);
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
        if (processGroup && child.pid) signalProcess(-child.pid, signal);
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
      childError ??= error;
    });
    let settlement, treeDiagnostic;
    const settle = (code) => {
      // Retention belongs only to an ordinary, timely command failure. A log
      // failure, signal exit or expired deadline still requires owned cleanup.
      const retainObserver =
        retainOnFailure &&
        Number.isInteger(code) &&
        code > 0 &&
        !childError &&
        !signal?.aborted &&
        (deadline === undefined || now() < deadline);
      if (processGroup && child.pid && !retainObserver) {
        // Only the settlement implementation allocates its five-second ceiling
        // within the absolute command deadline. killAfterMs controls escalation.
        settlement ??= settleCommandTree(child, 5000, {
          platform,
          signalProcess,
          spawnProcess,
          now,
          deadline,
          onDiagnostic: (value) => {
            treeDiagnostic = value;
          },
        }).then(
          (confirmed) => {
            if (!confirmed)
              childError ??= Object.assign(Error('Owned release process-tree shutdown is unconfirmed.'), {
                code: 'RIVET_COMMAND_TREE_UNCONFIRMED',
                commandTree: treeDiagnostic,
              });
          },
          (error) => {
            childError ??= error;
          },
        );
      }
      return settlement;
    };
    // Descendants may keep the output pipes open after the CLI exits. Waiting
    // for close before stopping them deadlocks that otherwise successful exit.
    if (processGroup) child.once('exit', settle);
    child.once('close', async (code) => {
      // A helper can close/inherit no pipes and outlive the client. Finish its
      // cancelled group even when the client closes before the escalation timer.
      if ((signal?.aborted || outputExceeded) && processGroup) terminate('SIGKILL');
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (processGroup) await settle(code);
      active.delete(closure);
      closed(); // A kill request is not proof of closure.
      // Diagnostics belong to this command, not to a possibly shared/frozen
      // cancellation Error. Observers cannot turn a failed proof into success.
      let observerError;
      try {
        if (treeDiagnostic) onSettlement?.(treeDiagnostic);
      } catch (error) {
        observerError =
          error instanceof Error ? error : new Error('Native command settlement observer failed.', { cause: error });
      }
      if (outputExceeded) return reject(childError);
      if (signal?.aborted) return reject(signal.reason);
      if (deadline !== undefined && now() >= deadline)
        return reject(Error('Native command deadline exceeded before success acknowledgement.'));
      if (childError) return reject(childError);
      const exitCode = code ?? 1;
      if (exitCode !== 0 && !allowFailure)
        return reject(
          new Error(
            `Command failed with exit code ${exitCode}: ${[program, ...args].join(' ')}${stderr ? `\n${stderr}` : ''}`,
          ),
        );
      if (observerError !== undefined) return reject(observerError);
      resolve({ exitCode, stdout, stderr });
    });
  });
}
