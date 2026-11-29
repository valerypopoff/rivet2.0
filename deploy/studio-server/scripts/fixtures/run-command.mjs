import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
export async function runFixtureCommand(command, args, env, allowFailure = false, timeoutMs = 20 * 60_000) {
  assert.ok(Number.isInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 20 * 60_000);
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: process.cwd(),
      env,
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let timedOut = false;
    let forceStop;
    const timeout = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      forceStop = setTimeout(() => {
        child.kill('SIGKILL');
        // A descendant may have inherited these pipes. Timed-out output is
        // never success evidence; do not wait forever for its final drain.
        child.stdout.destroy();
        child.stderr.destroy();
      }, 5_000);
      forceStop.unref();
    }, timeoutMs);
    timeout.unref();
    const clearTimers = () => {
      clearTimeout(timeout);
      clearTimeout(forceStop);
    };
    let output = '';
    const append = (chunk) => {
      output = (output + chunk).slice(-1024 * 1024);
    };
    child.stdout.on('data', (chunk) => {
      append(chunk);
    });
    child.stderr.on('data', (chunk) => {
      append(chunk);
    });
    child.on('error', (error) => {
      clearTimers();
      reject(error);
    });
    // exit can precede the final stdout/stderr data; close certifies that the
    // bounded diagnostic/JSON tail has actually been collected.
    child.on('close', (code) => {
      clearTimers();
      if (timedOut) {
        if (allowFailure) resolve({ code: 1, output });
        else reject(new Error(`Fixture command ${command} timed out.`));
      } else if (code === 0 || allowFailure) resolve({ code, output });
      else reject(new Error(`Fixture command ${command} failed (${code}). ${output.slice(-6000)}`));
    });
  });
}
