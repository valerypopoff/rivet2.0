import assert from 'node:assert/strict';
import { recoveryBytes, reviewedClaimNames, stagingClassFacts } from './staging-disk-claims.mjs';

export const retainedDiskFields = 'id,name,sizeGb,status,type,zone';

// Both inspection phases read the same installed release. Helm values can
// contain credentials. Never attach its output or a JSON parser excerpt to errors.
export function installedValuesArgs({ context, release, namespace }) {
  return ['--kube-context', context, 'get', 'values', release, '-n', namespace, '--all', '-o', 'json'];
}
export function parseInstalledValues(text) {
  try {
    return JSON.parse(text);
  } catch {
    throw Error('Could not parse installed Helm values');
  }
}
export function recoveryFields(legacyRestore) {
  return Object.fromEntries(
    ['enabled', 'size'].filter((k) => legacyRestore?.[k] !== undefined).map((k) => [k, legacyRestore[k]]),
  );
}

export async function readInstalledRecovery(production, runHelm) {
  let text;
  try {
    text = await runHelm(installedValuesArgs(production));
  } catch (error) {
    // Native errors can embed Helm output. Preserve only the failure class.
    const message = /forbidden|permission.?denied/i.test(String(error.stderr ?? error.message))
      ? 'Permission denied reading installed recovery settings'
      : 'Could not read installed recovery settings';
    throw Object.assign(new Error(message), { code: error.code });
  }
  return recoveryFields(parseInstalledValues(text)?.legacyRestore);
}

// Read only named objects, and only inspect disks when reviewing positive
// credit. The caller supplies a bounded reader pinned to the staging context.
export async function readStagingDiskInputs({ settings, review, readRecovery, read, readDisk }) {
  const names = reviewedClaimNames(review);
  const legacyRestore = await readRecovery();
  recoveryBytes(legacyRestore);
  const storageClass = await read('storageclass', settings.storageClassName, null);
  const facts = stagingClassFacts(storageClass, settings.storageClassName);
  // Only reviewed fields may cross the operator's process boundary.
  const inputs = {
    legacyRestore,
    storageClass: {
      metadata: { name: facts.name, uid: facts.uid },
      provisioner: storageClass.provisioner,
      reclaimPolicy: storageClass.reclaimPolicy,
      parameters: { type: facts.diskType },
      allowVolumeExpansion: facts.expandable,
    },
  };
  if (!names.length) return inputs;
  const target = settings.retainedApplication;
  assert.ok(target?.namespace && target.recordName, 'Fresh staging cannot claim retained disk credit');
  const recordObject = await read('configmap', target.recordName, settings.controlNamespace);
  assert.ok(
    recordObject?.metadata?.uid && !recordObject.metadata.deletionTimestamp,
    'Retained staging owner is unavailable',
  );
  const owner = JSON.parse(recordObject.data.record);
  const ns = await read('namespace', target.namespace, null);
  const namespaceUid = ns?.metadata?.uid;
  assert.ok(
    namespaceUid &&
      ns.metadata.name === target.namespace &&
      !ns.metadata.deletionTimestamp &&
      owner.nonce &&
      ns.metadata.annotations?.['rivet.dev/qualification-nonce'] === owner.nonce &&
      owner.protocol === 1 &&
      owner.phase === 'idle' &&
      owner.clusterUid === settings.clusterUid &&
      owner.projectNumber === settings.projectNumber &&
      owner.namespace === target.namespace &&
      owner.namespaceUid === namespaceUid &&
      review.stagingNamespaceUid === namespaceUid,
    'Reviewed retained staging namespace changed or is not idle',
  );
  const claims = [];
  for (const approved of review.ownedClaims) {
    claims.push(
      await readRetainedClaim({
        settings,
        namespace: target.namespace,
        name: approved.name,
        storageClass: facts,
        read,
        readDisk,
        approved,
      }),
    );
  }
  return { ...inputs, retained: { namespace: target.namespace, namespaceUid, claims } };
}

// The actor repeats the same binding and backing-disk observation when adopting
// a credited claim. Uncredited stores still need a compatible bound PVC.
export async function readRetainedClaim({ settings, namespace, name, storageClass, read, readDisk, approved }) {
  const pvc = await read('pvc', name, namespace);
  assert.ok(
    pvc?.metadata?.uid &&
      pvc.metadata.name === name &&
      pvc.metadata.namespace === namespace &&
      !pvc.metadata.deletionTimestamp &&
      pvc.status?.phase === 'Bound' &&
      pvc.spec?.storageClassName === storageClass.name &&
      pvc.spec.volumeName,
    'Retained staging claim is missing or not bound',
  );
  const claim = { name, pvcUid: pvc.metadata.uid, request: pvc.spec.resources?.requests?.storage };
  if (!approved) return claim;
  assert.equal(claim.pvcUid, approved.pvcUid, 'Reviewed staging claim identity changed');
  const pv = await read('pv', pvc.spec.volumeName, null);
  const ref = pv?.spec?.claimRef;
  assert.ok(
    pv?.metadata?.uid &&
      pv.metadata.name === pvc.spec.volumeName &&
      !pv.metadata.deletionTimestamp &&
      pv.status?.phase === 'Bound' &&
      ref?.uid === pvc.metadata.uid &&
      ref.name === name &&
      ref.namespace === namespace &&
      pv.spec.storageClassName === storageClass.name &&
      pv.spec.csi?.driver === 'pd.csi.storage.gke.io',
    'Retained staging volume binding changed',
  );
  assert.equal(pv.metadata.uid, approved.pvUid, 'Reviewed staging volume identity changed');
  const handle = pv.spec.csi.volumeHandle;
  const parts = /^projects\/([\w-]+)\/zones\/([a-z0-9-]+-[a-z])\/disks\/([a-z0-9-]+)$/.exec(handle);
  assert.ok(
    parts &&
      [settings.projectId, settings.projectNumber].includes(parts[1]) &&
      parts[2].slice(0, -2) === settings.region,
    'Foreign or regional staging disk',
  );
  const disk = await readDisk(parts[2], parts[3]);
  assert.ok(disk?.status === 'READY', 'Retained staging disk is not ready');
  assert.ok(
    typeof disk.id === 'string' &&
      /^[1-9]\d*$/.test(disk.id) &&
      disk.name === parts[3] &&
      disk.zone?.endsWith('/zones/' + parts[2]) &&
      disk.type?.endsWith('/zones/' + parts[2] + '/diskTypes/' + storageClass.diskType),
    'Retained disk identity or class changed',
  );
  const size = disk.sizeGb;
  const allocatedGiB = typeof size === 'string' && /^[1-9]\d*$/.test(size) ? Number(size) : size;
  return { ...claim, pvUid: pv.metadata.uid, diskId: disk.id, allocatedGiB };
}
