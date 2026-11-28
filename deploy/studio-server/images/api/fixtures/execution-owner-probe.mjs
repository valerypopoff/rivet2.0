import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

if (process.argv.includes('--loop')) {
  const native = spawn(process.execPath, ['-e', 'setInterval(()=>{}, 1000)'], {
    detached: true,
    stdio: 'ignore',
  });
  let entered = false;
  while (true) {
    if (!entered) {
      process.send({ entered: true, main: process.pid, native: native.pid });
      entered = true;
    }
  }
} else {
  const binary = '/opt/rivet/hosted-execution-owner';
  const invalid = spawn(binary, ['--parent', '0', process.execPath, '-e', 'process.exit(0)']);
  assert.equal((await once(invalid, 'close'))[0], 1);
  const owner = spawn(
    binary,
    ['--parent', String(process.pid), process.execPath, fileURLToPath(import.meta.url), '--loop'],
    {
      detached: true,
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
      serialization: 'advanced',
    },
  );
  const exit = once(owner, 'close');
  const deadline = delay(10000, undefined, { ref: false }).then(() => {
    throw new Error('Execution owner probe timed out.');
  });
  try {
    const [marker] = await Promise.race([once(owner, 'message'), deadline]);
    assert.equal(marker.entered, true);
    assert.ok(marker.main > 0 && marker.native > 0);
    owner.kill('SIGTERM');
    const [code, signal] = await Promise.race([exit, deadline]);
    assert.equal(code, 143);
    assert.equal(signal, null);
    for (const pid of [marker.main, marker.native]) assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
    console.log(JSON.stringify({ directIpc: true, busyChildStopped: true, detachedChildReaped: true }));
  } finally {
    if (owner.exitCode === null && owner.signalCode === null) owner.kill('SIGTERM');
  }
}
