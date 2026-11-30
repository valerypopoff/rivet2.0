// Runs read-only under the packaged tini, with an outer container deadline.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

const limit = (promise) =>
  Promise.race([
    promise,
    delay(5000, undefined, { ref: false }).then(() => {
      throw new Error('Packaged init probe exceeded its phase deadline.');
    }),
  ]);
async function identity(pid) {
  try {
    const stat = await readFile(`/proc/${pid}/stat`, 'utf8');
    const fields = stat
      .slice(stat.lastIndexOf(')') + 2)
      .trim()
      .split(/\s+/);
    return { state: fields[0], parent: Number(fields[1]), birth: fields[19] };
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
}
async function waitFor(predicate) {
  const deadline = performance.now() + 5000;
  while (!(await predicate())) {
    assert.ok(performance.now() < deadline, 'Packaged init probe exceeded its phase deadline.');
    await delay(10);
  }
}
const child = (source) =>
  spawn(process.execPath, ['--input-type=module', '-e', source], {
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
  });
assert.equal((await readFile(`/proc/${process.ppid}/comm`, 'utf8')).trim(), 'tini');

const owner = child(`
  import { spawn } from 'node:child_process';
  const descendant = spawn(process.execPath, ['-e', 'setInterval(()=>{}, 1000)'], { stdio: 'ignore' });
  process.send({ descendant: descendant.pid });
  setInterval(()=>{}, 1000);
`);
const ownerExited = once(owner, 'close');
let descendant;
let original;
let signalChild;
let signalExited;
try {
  [{ descendant }] = await limit(once(owner, 'message'));
  original = await identity(descendant);
  assert.ok(original);
  owner.kill('SIGKILL');
  await limit(ownerExited);
  await waitFor(async () => (await identity(descendant))?.parent === process.ppid);
  assert.equal((await identity(descendant))?.birth, original.birth);
  process.kill(descendant, 'SIGKILL');
  await waitFor(async () => !(await identity(descendant)));

  signalChild = child(`
    let signals = 0;
    process.on('SIGTERM', () => signals++);
    process.on('message', () => setTimeout(() => process.send({ signals }), 100));
    process.send('ready');
  `);
  signalExited = once(signalChild, 'close');
  await limit(once(signalChild, 'message'));
  const forwarded = once(process, 'SIGTERM');
  process.kill(process.ppid, 'SIGTERM');
  await limit(forwarded);
  const reported = once(signalChild, 'message');
  signalChild.send('report');
  const [report] = await limit(reported);
  assert.equal(report.signals, 0, 'Init must leave descendant shutdown to the backend supervisor.');

  const status = spawn('/sbin/tini', ['-s', '--', process.execPath, '-e', 'process.exit(23)'], { stdio: 'inherit' });
  assert.deepEqual(await limit(once(status, 'close')), [23, null]);
  console.log(
    JSON.stringify({ orphanReaped: true, shutdownForwardedOnlyToSupervisor: true, exitStatusPreserved: true }),
  );
} finally {
  owner.kill('SIGKILL');
  await limit(ownerExited);
  if (signalChild) {
    signalChild.kill('SIGKILL');
    await limit(signalExited);
  }
  if (original && (await identity(descendant))?.birth === original.birth) process.kill(descendant, 'SIGKILL');
}
