import assert from 'node:assert/strict';
import test from 'node:test';
import { retained } from './test-fixtures/retained-staging.mjs';
import { actor } from './test-fixtures/reusable-staging.mjs';
import {
  captureStagingBootstrapOrigin,
  retainedStagingOriginProof,
  freshPostgresCommand,
  freshMinioCommand,
  assertStagingOriginStores,
  readStagingOriginStores,
} from './lib/staging-bootstrap-origin.mjs';
import { assertRetainedPreparationOrigin } from './lib/retained-staging-reuse.mjs';

async function freshFixture(t) {
  const f = await retained(t);
  await f.state.arm(actor);
  const ns = await f.state.namespace({ create: true });
  f.state.operation.recovery = {}; // Select the native capture; state journal itself stays immutable.
  const executed = [];
  for (const [name, container] of [
    ['release-gate-minio', 'minio'],
    ['release-gate-postgres', 'postgres'],
  ]) {
    f.store(`/api/v1/namespaces/${ns.metadata.name}/persistentvolumeclaims/${name}`, {
      metadata: { uid: name + '-claim' },
      spec: { volumeName: name },
      status: { phase: 'Bound' },
    });
    f.store(`/api/v1/persistentvolumes/${name}`, {
      metadata: { uid: name + '-volume', creationTimestamp: new Date().toISOString() },
      spec: {
        claimRef: { uid: name + '-claim', namespace: ns.metadata.name },
        csi: { driver: 'pd.csi.storage.gke.io' },
      },
    });
    f.store(`/apis/apps/v1/namespaces/${ns.metadata.name}/deployments/${name}`, {
      metadata: { uid: name + '-deployment' },
      spec: { selector: { matchLabels: { app: name } } },
    });
    f.store(`/apis/apps/v1/namespaces/${ns.metadata.name}/replicasets/${name}`, {
      metadata: { uid: name + '-rs', ownerReferences: [{ controller: true, uid: name + '-deployment' }] },
    });
    f.store(`/api/v1/namespaces/${ns.metadata.name}/pods/${name}`, {
      metadata: {
        name,
        uid: name + '-pod',
        labels: { app: name },
        ownerReferences: [{ controller: true, kind: 'ReplicaSet', name, uid: name + '-rs' }],
      },
      status: { phase: 'Running', containerStatuses: [{ name: container, containerID: name + '-container' }] },
    });
  }
  f.state.api.exec = async (_path, command) => {
    executed.push(command);
    if (command[0] === 'psql') {
      assert.deepEqual(command, freshPostgresCommand);
      return '0';
    }
    assert.deepEqual(command, freshMinioCommand);
    return 'empty';
  };
  const json = f.state.api.json.bind(f.state.api);
  f.state.api.json = async (method, url, ...args) => {
    if (method === 'GET' && url.includes('/pods?labelSelector=')) {
      const selector = decodeURIComponent(url.split('labelSelector=')[1]);
      const name = selector.slice('app='.length);
      return { items: [await json('GET', `/api/v1/namespaces/${ns.metadata.name}/pods/${name}`)] };
    }
    return json(method, url, ...args);
  };
  return { ...f, executed };
}

for (const lost of [false, true])
  test(`native origin is atomic and survives the next owner (${lost ? 'lost acknowledgement' : 'ordinary'})`, async (t) => {
    const f = await freshFixture(t);
    const originalChange = f.state.change.bind(f.state);
    if (lost)
      f.state.change = async (fn) => {
        await originalChange(fn);
        throw Error('lost native receipt');
      };
    const capture = captureStagingBootstrapOrigin({ state: f.state });
    if (lost) await assert.rejects(capture, /lost native receipt/);
    else await capture;
    f.state.change = originalChange;
    const captured = await f.state.read();
    assert.equal(retainedStagingOriginProof(captured.record).kind, 'native-bootstrap');
    assert.deepEqual(captured.record.dataProvenanceOrigin, {
      namespaceUid: captured.record.namespaceUid,
      registryUid: captured.object.metadata.uid,
      operationId: captured.record.operation.operationId,
    });
    await assert.rejects(captureStagingBootstrapOrigin({ state: f.state }));
    assert.equal(f.executed.length, 2, 'Do not repeat native probes after an acknowledged/uncertain capture');
    delete f.state.operation.recovery;
    await f.state.change((r) => {
      r.closed = true;
      r.phase = 'cleaned';
      r.cleanupVerified = true;
    });
    await f.state.application.finish({
      healthy: true,
      dataCleaned: true,
      manifestDigest: f.state.operation.candidateManifestDigest,
    });
    const next = f.make('rivet-q-124-1', f.state.operation.candidateManifestDigest);
    await next.arm(actor);
    const inherited = await next.read();
    assertRetainedPreparationOrigin(inherited.object, inherited.record);
    assert.deepEqual(inherited.record.dataProvenanceOrigin, captured.record.dataProvenanceOrigin);
    assertStagingOriginStores(retainedStagingOriginProof(inherited.record), await readStagingOriginStores(next));
    const changed = await readStagingOriginStores(next);
    changed[0].volumeUid = 'replacement';
    assert.throws(
      () => assertStagingOriginStores(retainedStagingOriginProof(inherited.record), changed),
      /physical stores changed/,
    );
  });
