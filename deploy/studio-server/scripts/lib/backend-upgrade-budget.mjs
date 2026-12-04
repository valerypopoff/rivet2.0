import { isDeepStrictEqual } from 'node:util';

const marker = 'rivet.io/backend-upgrade';
const annotationPath = '/metadata/annotations/rivet.io~1backend-upgrade';

/** Temporarily tighten the existing budget. Never create a second matching PDB. */
export function backendUpgradeBudget({ kube, backend, namespace, release, wait }) {
  const name = backend.metadata.name;
  let unconfirmedWrite = false;
  const read = async (op) => {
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
      (op.record.backendBudgetUid && m.uid !== op.record.backendBudgetUid)
    )
      throw Error('Unexpected backend disruption budget identity or policy; rollout blocked.');
    return pdb;
  };
  const held = (pdb, op) => pdb.spec.maxUnavailable === 0 && pdb.metadata.annotations[marker] === op.record.token;
  const normal = (pdb) => pdb.spec.maxUnavailable === 1 && pdb.metadata.annotations[marker] === undefined;
  const patch = async (op, pdb, acquire) => {
    op.assertLease();
    unconfirmedWrite = true;
    await kube([
      'patch',
      'pdb',
      name,
      '--type=json',
      '-p',
      JSON.stringify([
        { op: 'test', path: '/metadata/uid', value: pdb.metadata.uid },
        { op: 'test', path: '/metadata/resourceVersion', value: pdb.metadata.resourceVersion },
        { op: 'replace', path: '/spec/maxUnavailable', value: acquire ? 0 : 1 },
        acquire ? { op: 'add', path: annotationPath, value: op.record.token } : { op: 'remove', path: annotationPath },
      ]),
    ]);
    unconfirmedWrite = false;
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
      if (!op.record.backendBudgetUid) {
        if (!normal(pdb)) throw Error('Backend disruption budget is already guarded or changed.');
        await op.checkpoint({ backendBudgetUid: pdb.metadata.uid });
      }
      if (!held(pdb, op)) {
        if (!normal(pdb)) throw Error('Cannot take over another backend disruption budget.');
        await patch(op, pdb, true);
      }
      await verify(op);
    },
    async templateGuard(op) {
      const pdb = await read(op);
      if (!held(pdb, op)) throw Error('Cannot apply templates without backend eviction protection.');
      return { [`pdb/${name}`]: pdb.metadata.resourceVersion };
    },
    verify,
    async release(op, { allowAlreadyNormal = false } = {}) {
      if (unconfirmedWrite)
        throw Error(
          'Backend budget write acknowledgement is unknown; inspect the exact budget and journal before recovery.',
        );
      if (!op.record.backendBudgetUid) return;
      const pdb = await read(op);
      if (held(pdb, op)) await patch(op, pdb, false);
      else if (!allowAlreadyNormal || !normal(pdb))
        throw Error('Cannot release a foreign or changed backend disruption budget.');
      if (!normal(await read(op))) throw Error('Normal backend disruption budget was not restored.');
    },
  };
}
