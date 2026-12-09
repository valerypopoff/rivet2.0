import assert from 'node:assert/strict';
import test from 'node:test';
import { stagingStoreNames } from './lib/staging-disk-claims.mjs';
import { protectStagingStores, releaseStagingStores, verifyStagingStores } from './lib/staging-store-budgets.mjs';

const ns = 'rivet-staging-fixture',
  owner = { uid: 'cleanup' };
const ready = { observedGeneration: 1, expectedPods: 1, currentHealthy: 1, desiredHealthy: 1, disruptionsAllowed: 0 };
const verified = async (_label, check, timeout) => {
  assert.equal(timeout, 60_000);
  assert.equal(await check(), true);
};
function fixture() {
  const record = { namespace: ns },
    budgets = new Map(),
    deletes = [];
  const deployments = new Map(
    stagingStoreNames.map((name) => [
      name,
      {
        kind: 'Deployment',
        metadata: { name, namespace: ns, uid: name + '-deployment' },
        spec: {
          replicas: 1,
          selector: { matchLabels: { app: name } },
          template: {
            metadata: { labels: { app: name } },
            spec: { volumes: [{ persistentVolumeClaim: { claimName: name } }] },
          },
        },
      },
    ]),
  );
  const state = {
    operation: { operationId: 'qualification' },
    admission: async () => {},
    application: { owned: async () => {} },
    namespace: async () => ({ metadata: { name: ns } }),
    read: async () => ({ record: structuredClone(record) }),
    change: async (fn) => fn(record),
    api: {
      json: async (method, url, body) => {
        const name = url.split('/').at(-1);
        if (method === 'GET') return (url.includes('/deployments/') ? deployments : budgets).get(name) ?? null;
        if (method === 'POST') {
          assert.equal(name, 'poddisruptionbudgets');
          const { metadata } = body;
          assert.equal(budgets.has(metadata.name), false);
          const created = {
            ...body,
            metadata: { ...metadata, generation: 1, uid: metadata.name + '-pdb', resourceVersion: '37' },
            status: { ...ready },
          };
          budgets.set(metadata.name, created);
          return created;
        }
        assert.equal(method, 'DELETE');
        const m = budgets.get(name).metadata;
        assert.equal(record.storeDisruptionGuards.phase, 'releasing');
        assert.deepEqual(body.preconditions, { uid: m.uid, resourceVersion: m.resourceVersion });
        deletes.push(name);
        budgets.delete(name);
      },
    },
  };
  const settle = () =>
    Object.assign(record, { phase: 'settled', closed: true, acceptedWorkSettled: true, cleanupOwner: owner });
  return { state, record, budgets, deployments, deletes, settle };
}
test('both singleton stores must have observed healthy zero-eviction budgets before work, then release after settlement', async () => {
  const f = fixture();
  await protectStagingStores(f.state, async (label, check, timeout) => {
    for (const name of stagingStoreNames) {
      const b = f.budgets.get(name);
      assert.deepEqual(b.spec, { minAvailable: 1, selector: { matchLabels: { app: name } } });
      for (const pending of [{ observedGeneration: 0 }, { currentHealthy: 0 }, { disruptionsAllowed: 1 }]) {
        Object.assign(b.status, pending);
        assert.equal(await check(), false);
        Object.assign(b.status, ready);
      }
    }
    await verified(label, check, timeout);
  });
  await assert.rejects(releaseStagingStores(f.state, owner));
  f.settle();
  await assert.rejects(releaseStagingStores(f.state, { uid: 'other' }));
  assert.deepEqual(f.deletes, []);
  await releaseStagingStores(f.state, owner);
  await releaseStagingStores(f.state, owner);
  assert.deepEqual(f.deletes, stagingStoreNames);
  assert.equal(f.record.storeDisruptionGuards.phase, 'released');
});
test('missing store-protection acknowledgement blocks release with an actionable assertion', async () => {
  const f = fixture();
  f.settle();
  await assert.rejects(releaseStagingStores(f.state, owner), /Staging store protection was not acknowledged/);
  assert.deepEqual(f.deletes, []);
});

test('foreign replacement or uncertain budget deletion prevents clean idle without repeating a write', async () => {
  const f = fixture(),
    [first, second] = stagingStoreNames;
  await protectStagingStores(f.state, verified);
  f.deployments.get(second).metadata.uid = 'replacement';
  await assert.rejects(verifyStagingStores(f.state, verified), /replaced/);
  f.settle();
  await assert.rejects(releaseStagingStores(f.state, owner), /replaced/);
  f.deployments.get(second).metadata.uid = second + '-deployment';
  const old = f.budgets.get(second).metadata.uid;
  f.budgets.get(second).metadata.uid = 'foreign';
  await assert.rejects(releaseStagingStores(f.state, owner));
  assert.deepEqual(f.deletes, []);
  f.budgets.get(second).metadata.uid = old;
  const request = f.state.api.json;
  let lost = false;
  f.state.api.json = async (...args) => {
    const response = await request(...args);
    if (args[0] === 'DELETE' && !lost) {
      lost = true;
      throw Error('lost acknowledgement');
    }
    return response;
  };
  await assert.rejects(releaseStagingStores(f.state, owner), /lost acknowledgement/);
  await releaseStagingStores(f.state, owner);
  assert.deepEqual(f.deletes, [first, second], 'Continue only the never-issued deletion after observing the first');
  assert.equal(f.budgets.has(second), false);
});

test('an issued guard deletion still present never receives a duplicate request', async () => {
  const f = fixture();
  await protectStagingStores(f.state, verified);
  f.settle();
  const request = f.state.api.json;
  let calls = 0;
  f.state.api.json = async (...args) => {
    if (args[0] === 'DELETE') {
      calls++;
      throw Error('unknown outcome');
    }
    return request(...args);
  };
  await assert.rejects(releaseStagingStores(f.state, owner), /unknown outcome/);
  await assert.rejects(releaseStagingStores(f.state, owner), /observe without replay/);
  assert.equal(calls, 1);
});
