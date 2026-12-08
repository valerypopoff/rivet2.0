import assert from 'node:assert/strict';

// Read-only, store-native observations before the application/migrations start.
export const freshPostgresCommand = [
  'psql',
  '--no-psqlrc',
  '-U',
  'rivet',
  '-d',
  'rivet',
  '-At',
  '-v',
  'ON_ERROR_STOP=1',
  '-c',
  "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname NOT LIKE 'pg_%' AND n.nspname <> 'information_schema'",
];
export const freshMinioCommand = [
  'sh',
  '-ec',
  'test -d "$1"; for entry in "$1"/* "$1"/.[!.]* "$1"/..?*; do ' +
    'if [ "$entry" = "$1/.minio.sys" ]; then test -d "$entry"; test ! -L "$entry"; continue; fi; ' +
    'if [ -e "$entry" ] || [ -L "$entry" ]; then exit 1; fi; done; printf empty',
  'staging-store-origin',
  '/data',
];

export async function captureStagingBootstrapOrigin(
  gate,
  { assertVolume = (pv) => assert.equal(pv.spec.csi?.driver, 'pd.csi.storage.gke.io') } = {},
) {
  const state = gate.state;
  if (!state.operation.recovery || !state.application) return;
  const { object, record } = await state.read();
  assert.ok(record.retainedApplication.bootstrap && !record.bootstrapOrigin && !record.installationIntent);
  const ns = `/api/v1/namespaces/${record.namespace}`;
  const namespace = await state.namespace();
  const stores = [];
  for (const [name, command, container] of [
    ['release-gate-postgres', freshPostgresCommand, 'postgres'],
    ['release-gate-minio', freshMinioCommand, 'minio'],
  ]) {
    const claim = await state.api.json('GET', `${ns}/persistentvolumeclaims/${name}`);
    const deployment = await state.api.json('GET', `/apis/apps/v1/namespaces/${record.namespace}/deployments/${name}`);
    assert.ok(
      claim?.metadata.uid &&
        deployment?.metadata.uid &&
        !claim.metadata.deletionTimestamp &&
        !deployment.metadata.deletionTimestamp,
    );
    assert.equal(claim.status?.phase, 'Bound');
    const pv = await state.api.json('GET', `/api/v1/persistentvolumes/${claim.spec.volumeName}`);
    assert.equal(pv?.spec?.claimRef?.uid, claim.metadata.uid);
    assert.equal(pv.spec.claimRef.namespace, record.namespace);
    assert.ok(
      pv.metadata.uid && Date.parse(pv.metadata.creationTimestamp) >= Date.parse(namespace.metadata.creationTimestamp),
      'Pre-existing storage is not a fresh origin',
    );
    assertVolume(pv);
    const selector = Object.entries(deployment.spec.selector.matchLabels)
      .map(([k, v]) => `${k}=${v}`)
      .join(',');
    const list = await state.api.json('GET', `${ns}/pods?labelSelector=${encodeURIComponent(selector)}`);
    assert.ok(Array.isArray(list?.items) && !list.metadata?.continue);
    const pods = list.items.filter((p) => !p.metadata.deletionTimestamp);
    assert.equal(pods.length, 1);
    const pod = pods[0],
      identity = pod.status?.containerStatuses?.find((c) => c.name === container)?.containerID;
    assert.ok(identity && pod.status.phase === 'Running');
    const ref = pod.metadata.ownerReferences?.find((r) => r.controller && r.kind === 'ReplicaSet');
    assert.ok(ref);
    const rs = await state.api.json('GET', `/apis/apps/v1/namespaces/${record.namespace}/replicasets/${ref.name}`);
    assert.equal(rs?.metadata.uid, ref.uid);
    assert.ok(rs.metadata.ownerReferences?.some((r) => r.controller && r.uid === deployment.metadata.uid));
    const path = `${ns}/pods/${pod.metadata.name}`;
    const output = await state.api.exec(`${path}/exec`, command, { container }).catch(() => {
      throw Error(`Bootstrap origin inspection failed in the pinned ${container} image`);
    });
    assert.equal(output.trim(), container === 'postgres' ? '0' : 'empty', 'New staging stores already contain data');
    const after = await state.api.json('GET', path);
    assert.equal(after?.metadata.uid, pod.metadata.uid);
    assert.equal(after.status?.containerStatuses?.find((c) => c.name === container)?.containerID, identity);
    assert.ok(!after.metadata.deletionTimestamp);
    stores.push({
      name,
      claimUid: claim.metadata.uid,
      volumeUid: pv.metadata.uid,
      deploymentUid: deployment.metadata.uid,
      podUid: pod.metadata.uid,
      containerId: identity,
      empty: true,
    });
  }
  const origin = {
    protocol: 1,
    operationId: state.operation.operationId,
    registryUid: object.metadata.uid,
    namespaceUid: record.namespaceUid,
    stores,
    observedAt: new Date().toISOString(),
  };
  await state.change((r) => {
    assert.ok(!r.bootstrapOrigin && !r.installationIntent);
    r.bootstrapOrigin = origin;
  });
}

export function assertStagingBootstrapOrigin(record) {
  const origin = record.bootstrapOrigin;
  assert.equal(origin?.protocol, 1, 'Bootstrap has no acknowledged store-native origin');
  assert.equal(origin.operationId, record.operation.operationId);
  assert.equal(origin.namespaceUid, record.namespaceUid);
  assert.ok(origin.registryUid && Number.isFinite(Date.parse(origin.observedAt)));
  assert.deepEqual(origin.stores.map((s) => s.name).sort(), ['release-gate-minio', 'release-gate-postgres']);
  for (const s of origin.stores)
    assert.ok(s.empty === true && s.claimUid && s.volumeUid && s.deploymentUid && s.podUid && s.containerId);
  return origin;
}
