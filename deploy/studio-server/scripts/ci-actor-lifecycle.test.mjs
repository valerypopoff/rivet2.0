import assert from 'node:assert/strict';
import test from 'node:test';
import { settleCiActor } from './lib/ci-actor-lifecycle.mjs';

function fixture() {
  const actor = { id: 'a'.repeat(64), image: 'actor@sha256:' + 'b'.repeat(64), label: '12-1' };
  const target = { clusterUid: 'cluster', namespace: 'owned' };
  const live = {
    Id: actor.id,
    Config: { Image: actor.image, Labels: { 'rivet.ci.retained': actor.label } },
    State: { Running: true, Status: 'running' },
  };
  const calls = [];
  const options = {
    actor,
    target,
    inspect: async () => structuredClone(live),
    stop: async (id) => {
      calls.push(['stop', id]);
      live.State = { Running: false, Status: 'exited' };
    },
    remove: async (id) => calls.push(['remove', id]),
    readSettlement: async () => ({ ...target, acceptedWorkSettled: true }),
  };
  return { options, live, calls };
}
test('cancelled actor is stopped by exact identity and removed only after accepted work settled', async () => {
  const { options, calls } = fixture();
  assert.equal((await settleCiActor(options)).acceptedWorkSettled, true);
  assert.deepEqual(
    calls.map((c) => c[0]),
    ['stop', 'remove'],
  );
});
test('foreign actor, uncertain exit and missing settlement preserve the container', async () => {
  for (const mutate of [
    (f) => {
      f.live.Id = 'c'.repeat(64);
    },
    (f) => {
      f.options.stop = async () => {};
    },
    (f) => {
      f.options.readSettlement = async () => {
        throw Error('No settlement');
      };
    },
    (f) => {
      f.options.readSettlement = async () => ({ namespace: 'foreign', acceptedWorkSettled: true });
    },
  ]) {
    const f = fixture();
    mutate(f);
    await assert.rejects(settleCiActor(f.options));
    assert.ok(!f.calls.some((c) => c[0] === 'remove'));
  }
});
test('container never started needs no invented accepted-work receipt', async () => {
  const f = fixture();
  f.live.State = { Running: false, Status: 'created' };
  f.options.readSettlement = async () => {
    throw Error('Must not read');
  };
  assert.equal((await settleCiActor(f.options)).neverStarted, true);
  assert.deepEqual(
    f.calls.map((c) => c[0]),
    ['remove'],
  );
});
