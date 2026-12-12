import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Server } from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHousekeepingSupervisor } from './housekeeping-supervisor.mjs';
import { handoverHousekeeping } from '../../scripts/lib/housekeeping-handover.mjs';
import { unusedLoopbackPorts } from './fixtures/loopback-ports.mjs';

// test-style: fixture-read: Inspect only test-owned owner descriptors and synthetic process state.

function trackPortReservations(t, failThirdBind) {
  const listeners = [];
  const listen = Server.prototype.listen;
  t.mock.method(Server.prototype, 'listen', function (...args) {
    assert.ok(
      listeners.every((server) => server.listening),
      'earlier ports must still be reserved',
    );
    listeners.push(this);
    if (failThirdBind && listeners.length === 3) {
      queueMicrotask(() => this.emit('error', failThirdBind));
      return this;
    }
    return Reflect.apply(listen, this, args);
  });
  t.after(async () => {
    await Promise.all(
      listeners.filter((server) => server.listening).map((server) => new Promise((r) => server.close(r))),
    );
  });
  return listeners;
}

test('fixture port groups keep earlier selections bound until the complete group is allocated', async (t) => {
  const listeners = trackPortReservations(t);
  const ports = await unusedLoopbackPorts(4);
  assert.equal(new Set(ports).size, 4);
  assert.equal(listeners.length, 4);
  assert.ok(
    listeners.every((server) => !server.listening),
    'all reservations must be released for child startup',
  );
});

test('fixture port groups release earlier reservations if a later bind fails', async (t) => {
  const failure = new Error('fixture bind failure');
  const listeners = trackPortReservations(t, failure);
  await assert.rejects(unusedLoopbackPorts(4), (error) => error === failure);
  assert.ok(
    listeners.every((server) => !server.listening),
    'a failed allocation must not retain listeners',
  );
});

function worker(root, port, namespace) {
  const uid = randomUUID();
  const incarnation = randomUUID();
  const supervisor = createHousekeepingSupervisor({
    env: {
      ...process.env,
      RIVET_MAINTENANCE_ROOT: root,
      RIVET_POD_UID: uid,
      RIVET_POD_IP: '127.0.0.1',
      RIVET_NAMESPACE_UID: namespace,
      RIVET_HOUSEKEEPING_PORT: String(port),
    },
    incarnation,
    token: randomUUID(),
    timeoutMs: 3000,
    command: [process.execPath, fileURLToPath(new URL('./fixtures/housekeeping-api.mjs', import.meta.url))],
  });
  return { uid, incarnation, port, supervisor };
}

test('real worker handover withdraws admission before releasing the disk lock', async (t) => {
  assert.equal(process.platform, 'linux', 'Mandatory Linux process test.');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-handover-'));
  const namespace = randomUUID();
  const [firstPort, secondPort] = await unusedLoopbackPorts(2);
  const first = worker(root, firstPort, namespace).supervisor;
  const second = worker(root, secondPort, namespace).supervisor;
  const owner = async () => JSON.parse(await fs.readFile(path.join(root, 'housekeeping-owner.json'), 'utf8'));
  const busy = path.join(root, 'busy');
  t.after(async () => {
    await fs.rm(busy, { force: true });
    await Promise.all([first.stop(), second.stop()]);
    await fs.rm(root, { recursive: true, force: true });
  });
  const id = randomUUID();
  assert.equal((await first.command('acquire', id)).state, 'owner');
  assert.equal((await first.command('acquire', id)).state, 'owner', 'same-operation observation is idempotent');
  assert.throws(() => first.command('acquire', randomUUID()), /operation identity changed/);
  assert.equal(first.snapshot().state, 'owner', 'foreign command must not poison a healthy owner');
  const descriptor = await owner();
  assert.equal(descriptor.namespaceUid, namespace);
  assert.equal((await second.command('acquire', id)).state, 'standby');
  await fs.writeFile(busy, 'bundle export in progress');
  const release = first.command('release', id);
  const deadline = AbortSignal.timeout(3000);
  while ((await fetch(`http://127.0.0.1:${firstPort}/readyz`, { signal: deadline })).ok)
    await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(first.snapshot().state, 'draining');
  assert.equal((await second.command('acquire', id)).state, 'standby', 'busy owner cannot be replaced');
  const withdrawing = await owner();
  assert.equal(withdrawing.incarnation, descriptor.incarnation);
  assert.equal(withdrawing.state, 'handover');
  assert.equal(withdrawing.capability, undefined);
  await fs.unlink(busy);
  assert.equal((await release).state, 'released');
  assert.equal((await second.command('acquire', id)).state, 'owner');
  assert.notEqual((await owner()).incarnation, descriptor.incarnation);
  await second.command('release', id);
});

test('an unavailable replacement lock mount never stops the healthy real worker', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-target-unavailable-'));
  const [sourcePort, targetPort] = await unusedLoopbackPorts(2);
  const namespace = randomUUID();
  const source = worker(root, sourcePort, namespace);
  const target = worker(path.join(root, 'unavailable-mount'), targetPort, namespace);
  t.after(async () => {
    await source.supervisor.stop();
    await target.supervisor.stop();
    await fs.rm(root, { recursive: true, force: true });
  });
  await source.supervisor.command('acquire', randomUUID());
  await assert.rejects(target.supervisor.command('acquire', randomUUID()), { code: 'ENOENT' });
  assert.equal(target.supervisor.snapshot().state, 'failed');
  const operation = {
    record: { token: randomUUID(), owner: {} },
    assertLease() {},
    async checkpoint(patch) {
      Object.assign(this.record, patch);
    },
  };
  let commands = 0;
  await assert.rejects(
    handoverHousekeeping({
      source,
      target,
      operation,
      timeoutMs: 3000,
      // Developer readiness is independent of the failed maintenance process.
      confirmReady: async () => {},
      status: async (pod) => ({ incarnation: pod.incarnation, housekeeping: pod.supervisor.snapshot() }),
      command: async (pod, action, id) => {
        commands++;
        return pod.supervisor.command(action, id);
      },
    }),
    /target cannot acquire ownership/,
  );
  assert.equal(commands, 0);
  assert.equal(source.supervisor.snapshot().state, 'owner');
  assert.equal((await fetch(`http://127.0.0.1:${source.port}/readyz`)).status, 200);
  assert.equal(operation.record.owner.housekeeping, undefined);
});

for (const duringPublication of [false, true])
  test(`worker crash ${duringPublication ? 'during publication' : 'after readiness'} retains fencing until its real supervisor exits`, async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-crash-owner-'));
    const [port, followerPort] = await unusedLoopbackPorts(2);
    const incarnation = randomUUID();
    const env = {
      ...process.env,
      RIVET_MAINTENANCE_ROOT: root,
      RIVET_POD_UID: randomUUID(),
      RIVET_POD_IP: '127.0.0.1',
      RIVET_NAMESPACE_UID: randomUUID(),
      RIVET_HOUSEKEEPING_PORT: String(port),
      RIVET_PROCESS_INCARNATION: incarnation,
      RIVET_ROLLING_RETIREMENT_TOKEN: randomUUID(),
      RIVET_FIXTURE_CRASH_DURING_PUBLICATION: duringPublication ? '1' : '0',
    };
    const parent = spawn(
      process.execPath,
      [fileURLToPath(new URL('./fixtures/housekeeping-owner-process.mjs', import.meta.url))],
      { env, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] },
    );
    const closed = new Promise((resolve) => parent.once('close', resolve));
    let observed;
    parent.on('message', (message) => {
      observed = message.state;
    });
    const wait = async (state) => {
      const end = Date.now() + 5000;
      while (observed !== state && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(observed, state);
    };
    const follower = worker(root, followerPort, env.RIVET_NAMESPACE_UID).supervisor;
    t.after(async () => {
      parent.kill('SIGKILL');
      await closed;
      await follower.stop();
      await fs.rm(root, { recursive: true, force: true });
    });
    if (!duringPublication) {
      await wait('owner');
      await fetch(`http://127.0.0.1:${port}/crash`);
    }
    await wait('failed');
    assert.equal((await follower.command('acquire', randomUUID())).state, 'standby');
    parent.kill('SIGKILL');
    await closed;
    assert.equal((await follower.command('acquire', randomUUID())).state, 'owner');
    const descriptor = JSON.parse(await fs.readFile(path.join(root, 'housekeeping-owner.json'), 'utf8'));
    assert.notEqual(descriptor.incarnation, incarnation);
  });
