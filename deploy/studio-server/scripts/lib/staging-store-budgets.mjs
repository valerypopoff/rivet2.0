import assert from 'node:assert/strict';
import { stagingOwner } from './reusable-staging-state.mjs';
import { stagingStoreNames } from './staging-disk-claims.mjs';

const collection = (ns) => `/apis/policy/v1/namespaces/${ns}/poddisruptionbudgets`;

function assertBudget(budget, ns, name, operationId, deploymentUid) {
  assert.ok(budget?.kind === 'PodDisruptionBudget' && budget.apiVersion === 'policy/v1');
  const m = budget.metadata;
  assert.ok(m.namespace === ns && m.name === name && m.uid && m.resourceVersion && !m.deletionTimestamp);
  assert.ok(Number.isSafeInteger(m.generation) && m.generation > 0);
  assert.equal(m.labels?.[stagingOwner], operationId);
  assert.deepEqual(
    m.ownerReferences?.map(({ apiVersion, kind, name, uid }) => ({ apiVersion, kind, name, uid })),
    [{ apiVersion: 'apps/v1', kind: 'Deployment', name, uid: deploymentUid }],
  );
  assert.equal(budget.spec.minAvailable, 1);
  assert.equal(budget.spec.maxUnavailable, undefined);
  assert.equal(budget.spec.unhealthyPodEvictionPolicy ?? 'IfHealthyBudget', 'IfHealthyBudget');
  assert.deepEqual(budget.spec.selector, { matchLabels: { app: name } });
}

// The provider records a non-replayable prepare intent before calling this.
// A conflict or lost create acknowledgement leaves the installation quarantined.
export async function protectStagingStores(state, wait) {
  const ns = (await state.namespace()).metadata.name;
  const operationId = state.operation.operationId;
  const guards = {};
  for (const name of stagingStoreNames) {
    await state.admission();
    const dep = await state.api.json('GET', `/apis/apps/v1/namespaces/${ns}/deployments/${name}`);
    assert.ok(dep?.kind === 'Deployment' && dep.metadata.uid && !dep.metadata.deletionTimestamp);
    assert.deepEqual([dep.metadata.namespace, dep.metadata.name, dep.spec.replicas], [ns, name, 1]);
    assert.deepEqual(dep.spec.selector, { matchLabels: { app: name } });
    assert.equal(dep.spec.template.metadata.labels.app, name);
    assert.ok(dep.spec.template.spec.volumes.some((v) => v.persistentVolumeClaim?.claimName === name));
    const budget = await state.api.json('POST', collection(ns), {
      apiVersion: 'policy/v1',
      kind: 'PodDisruptionBudget',
      metadata: {
        name,
        namespace: ns,
        labels: { [stagingOwner]: operationId },
        ownerReferences: [{ apiVersion: 'apps/v1', kind: 'Deployment', name, uid: dep.metadata.uid }],
      },
      spec: { minAvailable: 1, selector: dep.spec.selector },
    });
    assertBudget(budget, ns, name, operationId, dep.metadata.uid);
    guards[name] = { uid: budget.metadata.uid, deploymentUid: dep.metadata.uid };
  }
  await state.change((r) => {
    assert.ok(!r.closed && !r.storeDisruptionGuards);
    r.storeDisruptionGuards = { guards, phase: 'held' };
  });
  await verifyStagingStores(state, wait);
}

async function verifyStoreOwners(state, ns, guards) {
  for (const name of stagingStoreNames) {
    const deployment = await state.api.json('GET', `/apis/apps/v1/namespaces/${ns}/deployments/${name}`);
    assert.ok(
      deployment && !deployment.metadata.deletionTimestamp && deployment.metadata.uid === guards[name].deploymentUid,
      'Protected staging store was replaced or is terminating',
    );
  }
}

export async function verifyStagingStores(state, wait) {
  const { record } = await state.read();
  const { guards, phase } = record.storeDisruptionGuards;
  assert.equal(phase, 'held');
  await verifyStoreOwners(state, record.namespace, guards);
  await wait(
    'both staging stores protected from voluntary eviction',
    async () => {
      for (const name of stagingStoreNames) {
        const b = await state.api.json('GET', collection(record.namespace) + '/' + name);
        assertBudget(b, record.namespace, name, state.operation.operationId, guards[name].deploymentUid);
        assert.equal(b.metadata.uid, guards[name].uid);
        const s = b.status;
        if (
          !s ||
          s.observedGeneration !== b.metadata.generation ||
          s.expectedPods !== 1 ||
          s.currentHealthy !== 1 ||
          s.desiredHealthy !== 1 ||
          s.disruptionsAllowed !== 0
        )
          return false;
      }
      return true;
    },
    60000,
  );
}

// Called after settlement and before declaring retained staging idle. Never
// delete by name alone or replay an uncertain delete. Failed runs stay fenced
// for recovery; temporary namespaces remove their budgets with the stores.
export async function releaseStagingStores(state, owner) {
  const { record } = await state.read();
  const held = record.storeDisruptionGuards;
  assert.ok(record.closed && record.phase === 'settled' && record.acceptedWorkSettled);
  assert.equal(record.cleanupOwner.uid, owner.uid);
  await state.application.owned();
  const ns = (await state.namespace()).metadata.name;
  assert.equal(ns, record.namespace);
  assert.ok(held, 'Staging store protection was not acknowledged');
  const url = (name) => collection(ns) + '/' + name;
  if (held.phase === 'held') {
    await verifyStoreOwners(state, ns, held.guards);
    const preconditions = {};
    for (const name of stagingStoreNames) {
      const b = await state.api.json('GET', url(name));
      assertBudget(b, ns, name, state.operation.operationId, held.guards[name].deploymentUid);
      assert.equal(b.metadata.uid, held.guards[name].uid);
      preconditions[name] = { uid: b.metadata.uid, resourceVersion: b.metadata.resourceVersion };
    }
    await state.change((r) => {
      assert.equal(r.cleanupOwner.uid, owner.uid);
      assert.deepEqual(r.storeDisruptionGuards, held);
      r.storeDisruptionGuards = { ...held, phase: 'releasing', preconditions, deleteIssued: {} };
    });
  } else assert.ok(['releasing', 'released'].includes(held.phase));
  const pending = (await state.read()).record.storeDisruptionGuards;
  if (pending.phase === 'releasing' && pending.deleteIssued) {
    for (const name of stagingStoreNames) {
      const current = await state.api.json('GET', url(name));
      if (!current) {
        assert.ok(pending.deleteIssued[name], 'Store guard disappeared before its deletion intent');
        continue;
      }
      assert.ok(!pending.deleteIssued[name], 'Store guard delete is uncertain; observe without replay');
      assert.equal(current.metadata.uid, pending.preconditions[name].uid);
      assert.equal(current.metadata.resourceVersion, pending.preconditions[name].resourceVersion);
      await state.change((r) => {
        r.storeDisruptionGuards.deleteIssued[name] = true;
      });
      await state.api.json('DELETE', url(name), {
        apiVersion: 'v1',
        kind: 'DeleteOptions',
        preconditions: pending.preconditions[name],
      });
    }
  }
  for (const name of stagingStoreNames)
    assert.equal(
      await state.api.json('GET', url(name)),
      null,
      'Staging store budget release is unconfirmed; do not replay',
    );
  if (held.phase !== 'released')
    await state.change((r) => {
      assert.equal(r.cleanupOwner.uid, owner.uid);
      assert.equal(r.storeDisruptionGuards.phase, 'releasing');
      r.storeDisruptionGuards.phase = 'released';
    });
}
