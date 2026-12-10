import { isDeepStrictEqual } from 'node:util';
import assert from 'node:assert/strict';
import { effectDigest, sendGuardedPatch, writeBasis, writeGuarded } from './guarded-kubernetes-patch.mjs';

const marker = 'rivet.io/backend-upgrade';
const annotationPath = '/metadata/annotations/rivet.io~1backend-upgrade';
const normal = (pdb) => pdb.spec.maxUnavailable === 1 && pdb.metadata.annotations[marker] === undefined;

async function readBackendBudget({ kube, backend, namespace, release }, expectedUid) {
  const name = backend.metadata.name;
  const pdb = JSON.parse((await kube(['get', 'pdb', name, '-o', 'json'])).stdout);
  const m = pdb.metadata;
  if (
    pdb.apiVersion !== 'policy/v1' ||
    pdb.kind !== 'PodDisruptionBudget' ||
    m.name !== name ||
    m.namespace !== namespace ||
    !m.uid ||
    !m.resourceVersion ||
    m.deletionTimestamp ||
    m.annotations?.['meta.helm.sh/release-name'] !== release ||
    m.annotations?.['meta.helm.sh/release-namespace'] !== namespace ||
    !isDeepStrictEqual(pdb.spec.selector, backend.spec.selector) ||
    pdb.spec.minAvailable !== undefined ||
    ![0, 1].includes(pdb.spec.maxUnavailable) ||
    (pdb.spec.unhealthyPodEvictionPolicy ?? 'IfHealthyBudget') !== 'IfHealthyBudget' ||
    (expectedUid && m.uid !== expectedUid)
  )
    throw Error('Unexpected backend disruption budget identity or policy; rollout blocked.');
  return pdb;
}

/** An initial installation has no earlier upgrade guard. Observe its real
 * normal budget; the caller must prove bootstrap or reviewed legacy authority. */
export async function normalBackendBudgetGuard(context) {
  const pdb = await readBackendBudget(context);
  assert.ok(normal(pdb), 'Initial installation backend budget is guarded or changed');
  return {
    [`restored-pdb/${pdb.metadata.name}`]: pdb.metadata.resourceVersion,
    [`pdb-uid/${pdb.metadata.name}`]: pdb.metadata.uid,
  };
}

/** Read back the released budget, including on recovery where only the idle Helm revision remains. */
export async function restoredBackendBudgetGuard(context, deployedVersions) {
  const name = context.backend?.metadata.name;
  assert.ok(name && context.backend.spec.selector?.matchLabels, 'Cannot identify the retained backend for the budget');
  const heldVersion = deployedVersions?.[`pdb/${name}`];
  const restoredVersion = deployedVersions?.[`restored-pdb/${name}`];
  const uid = deployedVersions?.[`pdb-uid/${name}`];
  assert.ok(
    uid && Boolean(heldVersion) !== Boolean(restoredVersion),
    'Missing or conflicting deployed backend budget guards',
  );
  const pdb = await readBackendBudget(context, uid);
  assert.ok(normal(pdb) && pdb.metadata.resourceVersion !== heldVersion, 'Backend budget restoration is unconfirmed');
  return { [`restored-pdb/${name}`]: pdb.metadata.resourceVersion, [`pdb-uid/${name}`]: uid };
}

/** Temporarily tighten the existing budget. Never create a second matching PDB. */
export function backendUpgradeBudget({
  kube,
  backend,
  namespace,
  release,
  wait,
  timeoutMs = 30000,
  now = () => performance.now(),
}) {
  const name = backend.metadata.name;
  const read = (op) => readBackendBudget({ kube, backend, namespace, release }, op.record.backendBudgetUid);
  const held = (pdb, op) => pdb.spec.maxUnavailable === 0 && pdb.metadata.annotations[marker] === op.record.token;
  const patch = async (op, original, acquire) => {
    const deadline = now() + timeoutMs;
    const active = () => {
      op.assertLease();
      assert.ok(now() < deadline, 'Backend budget patch deadline expired');
    };
    const action = acquire ? 'acquire' : 'release';
    assert.notEqual(op.record.backendBudgetIntent, action, 'Backend budget write acknowledgement is unknown');
    const annotations = { ...original.metadata.annotations };
    if (acquire) annotations[marker] = op.record.token;
    else delete annotations[marker];
    const expected = effectDigest(original, { ...original.spec, maxUnavailable: acquire ? 0 : 1 }, annotations);
    await op.checkpoint({
      backendBudgetUid: original.metadata.uid,
      backendBudgetIntent: action,
      backendBudgetEffectDigest: expected,
    });
    const current = await read(op);
    assert.deepEqual(writeBasis(current), writeBasis(original), 'Backend budget changed during checkpoint');
    const changes = [
      { op: 'replace', path: '/spec/maxUnavailable', value: acquire ? 0 : 1 },
      acquire ? { op: 'add', path: annotationPath, value: op.record.token } : { op: 'remove', path: annotationPath },
    ];
    await writeGuarded({
      current,
      read: () => read(op),
      active,
      write: (r) => sendGuardedPatch(kube, ['patch', 'pdb', name], r, changes),
      applied: acquire ? (r) => held(r, op) && effectDigest(r) === expected : undefined,
    });
    active();
    await op.checkpoint({ backendBudgetIntent: acquire ? 'held' : 'restored' });
  };
  async function verify(op) {
    await wait(async () => {
      op.assertLease();
      const pdb = await read(op);
      if (!held(pdb, op)) throw Error('Backend eviction protection was lost; rollout blocked.');
      return (
        Number.isSafeInteger(pdb.metadata.generation) &&
        pdb.status?.observedGeneration === pdb.metadata.generation &&
        pdb.status.disruptionsAllowed === 0 &&
        pdb.status.expectedPods > 0 &&
        Object.keys(pdb.status.disruptedPods ?? {}).length === 0
      );
    }, 'backend eviction protection');
  }
  return {
    async acquire(op) {
      const pdb = await read(op);
      if (!op.record.backendBudgetUid && !normal(pdb))
        throw Error('Backend disruption budget is already guarded or changed.');
      if (!held(pdb, op)) {
        if (!normal(pdb)) throw Error('Cannot take over another backend disruption budget.');
        if (op.record.backendBudgetUid && op.record.backendBudgetIntent !== 'restored')
          throw Error('Backend budget acquisition is unconfirmed; no write replayed.');
        await patch(op, pdb, true);
      } else if (op.record.backendBudgetIntent === 'release')
        throw Error('Backend budget release acknowledgement is unknown');
      else if (op.record.backendBudgetIntent === 'acquire') {
        assert.equal(
          effectDigest(pdb),
          op.record.backendBudgetEffectDigest,
          'Pending backend budget ownership changed',
        );
        await op.checkpoint({ backendBudgetIntent: 'held' });
      }
      await verify(op);
    },
    async templateGuard(op) {
      const pdb = await read(op);
      if (!held(pdb, op)) throw Error('Cannot apply templates without backend eviction protection.');
      return { [`pdb/${name}`]: pdb.metadata.resourceVersion, [`pdb-uid/${name}`]: pdb.metadata.uid };
    },
    verify,
    async release(op, { allowAlreadyNormal = false } = {}) {
      if (!op.record.backendBudgetUid) return;
      const pdb = await read(op);
      if (op.record.backendBudgetIntent === 'acquire' && held(pdb, op))
        assert.equal(
          effectDigest(pdb),
          op.record.backendBudgetEffectDigest,
          'Pending backend budget ownership changed',
        );
      if (held(pdb, op)) await patch(op, pdb, false);
      else if (!allowAlreadyNormal || !normal(pdb))
        throw Error('Cannot release a foreign or changed backend disruption budget.');
      else if (op.record.backendBudgetIntent === 'acquire')
        throw Error('Backend budget acquisition acknowledgement is unknown; leave the journal intact.');
      else if (op.record.backendBudgetIntent === 'held')
        throw Error('Backend budget protection was removed outside the owned operation');
      else if (op.record.backendBudgetIntent === 'release') {
        assert.equal(
          effectDigest(pdb),
          op.record.backendBudgetEffectDigest,
          'Backend budget restoration is unconfirmed',
        );
        await op.checkpoint({ backendBudgetIntent: 'restored' });
      }
      if (!normal(await read(op))) throw Error('Normal backend disruption budget was not restored.');
    },
  };
}
