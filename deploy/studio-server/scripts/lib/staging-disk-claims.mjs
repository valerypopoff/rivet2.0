import assert from 'node:assert/strict';

export const stagingReleaseName = 'rivet-qualification';
const recoveryName = stagingReleaseName + '-legacy-restore';
export const stagingStoreNames = Object.freeze(['release-gate-postgres', 'release-gate-minio']);
const gib = 1024n ** 3n;
const maxBytes = 64n * 1024n * gib; // Maximum supported zonal Persistent Disk.

// Kubernetes accepts decimal, binary and exponential quantities. Avoid floating
// point at GiB boundaries and bound exponentiation even for malformed input.
function storageBytes(quantity) {
  const invalid = 'Invalid staging disk storage quantity';
  assert.ok(typeof quantity === 'string' && quantity.length <= 128, invalid);
  const match = /^\+?(\d+(?:\.\d*)?|\.\d+)([eE][+-]?\d+|[KMGTPE]i|[numkMGTPE])?$/.exec(quantity);
  assert.ok(match, invalid);
  const [, amount, unit = ''] = match;
  const [whole, fraction = ''] = amount.split('.');
  let value = BigInt(whole + fraction);
  assert.ok(value > 0n, invalid);
  let exponent = -fraction.length;
  if (unit.endsWith('i')) value *= 1024n ** BigInt('KMGTPE'.indexOf(unit[0]) + 1);
  else if (/^[eE][+-]?\d+$/.test(unit)) exponent += Number(unit.slice(1));
  else if (unit) exponent += { n: -9, u: -6, m: -3, k: 3, M: 6, G: 9, T: 12, P: 15, E: 18 }[unit];
  assert.ok(exponent <= 19, invalid);
  if (exponent < -value.toString().length) return 1n;
  if (exponent >= 0) value *= 10n ** BigInt(exponent);
  else {
    const divisor = 10n ** BigInt(-exponent);
    value = (value + divisor - 1n) / divisor;
  }
  assert.ok(value <= maxBytes, invalid);
  return value;
}
const diskGiB = (bytes) => Number((bytes + gib - 1n) / gib);

export function recoveryBytes(legacyRestore) {
  assert.ok(legacyRestore?.enabled === true, 'Shared HA staging requires installed recovery storage');
  return storageBytes(legacyRestore.size).toString();
}

export function assertAdmittedRecovery(receipt, installed) {
  assert.equal(
    recoveryBytes(installed.qualificationValues?.legacyRestore),
    receipt?.dataDisks?.recoveryBytes,
    'Installed recovery request changed after staging quota admission',
  );
}

export function stagingStoreClaims(namespace, storageClassName) {
  return stagingStoreNames.map((name) => ({
    apiVersion: 'v1',
    kind: 'PersistentVolumeClaim',
    metadata: { name, namespace },
    spec: { accessModes: ['ReadWriteOnce'], storageClassName, resources: { requests: { storage: '2Gi' } } },
  }));
}

export function stagingClassFacts(resource, name) {
  assert.ok(
    resource &&
      name &&
      resource.metadata?.name === name &&
      resource.metadata.uid &&
      !resource.metadata.deletionTimestamp &&
      resource.provisioner === 'pd.csi.storage.gke.io' &&
      resource.reclaimPolicy === 'Delete' &&
      ['pd-balanced', 'pd-ssd'].includes(resource.parameters?.type) &&
      (resource.parameters['replication-type'] ?? 'none') === 'none',
    'Staging disk admission requires the reviewed zonal GKE SSD or balanced storage class',
  );
  return {
    name,
    uid: resource.metadata.uid,
    diskType: resource.parameters.type,
    expandable: resource.allowVolumeExpansion === true,
  };
}

export function reviewedClaimNames(review) {
  assert.ok(
    review?.ownedClaimsGiB === undefined || review.ownedClaimsGiB === 0,
    'Reissue the positive aggregate disk credit as a claim-level placement review',
  );
  const claims = review?.ownedClaims === undefined ? [] : review.ownedClaims;
  assert.ok(Array.isArray(claims) && claims.length <= stagingStoreNames.length + 1, 'Invalid reviewed staging claims');
  const names = claims.map((c) => c?.name);
  assert.ok(
    new Set(names).size === names.length && names.every((n) => stagingStoreNames.includes(n) || n === recoveryName),
    'Unknown or duplicate reviewed staging claim',
  );
  return names;
}

export function assertReusableRequest(name, current, plannedBytes, expandable) {
  const existing = storageBytes(current),
    planned = BigInt(plannedBytes);
  assert.ok(
    existing === planned || (name === recoveryName && existing < planned && expandable),
    'Incompatible retained staging claim requires reconciliation',
  );
}

export function verifiedDiskCredit(approved, live, requestedBytes, expandable) {
  for (const key of ['pvcUid', 'pvUid', 'diskId']) {
    assert.ok(
      typeof live[key] === 'string' && live[key] && approved[key] === live[key],
      'Reviewed staging disk identity changed',
    );
  }
  const existing = storageBytes(live.request);
  assert.ok(
    Number.isSafeInteger(live.allocatedGiB) && live.allocatedGiB >= diskGiB(existing),
    'Retained disk capacity is unconfirmed',
  );
  // The stores are adopted as-is. Only the existing Helm-managed recovery
  // claim on an expansion-enabled class can grow in place on upgrade.
  assertReusableRequest(approved.name, live.request, requestedBytes, expandable);
  return Math.min(diskGiB(BigInt(requestedBytes)), live.allocatedGiB);
}

export function stagingDataDisks({ settings, review, diskInputs }) {
  assert.ok(diskInputs, 'Missing installed staging disk inputs');
  const storageClass = stagingClassFacts(diskInputs.storageClass, settings.storageClassName);
  const bytes = recoveryBytes(diskInputs.legacyRestore);
  const requests = stagingStoreClaims(undefined, storageClass.name).map((c) => [
    c.metadata.name,
    storageBytes(c.spec.resources.requests.storage),
  ]);
  requests.push([recoveryName, BigInt(bytes)]);
  const names = reviewedClaimNames(review);
  const retained = diskInputs.retained;
  if (names.length) {
    assert.ok(
      retained?.namespace &&
        retained.namespace === settings.retainedApplication?.namespace &&
        retained.namespaceUid &&
        retained.namespaceUid === review.stagingNamespaceUid,
      'Reviewed retained staging namespace changed',
    );
    assert.deepEqual(
      retained.claims.map((c) => c.name).sort(),
      [...names].sort(),
      'Reviewed claim evidence is incomplete',
    );
  }
  const creditedDisks = new Set();
  const claims = requests.map(([name, requested]) => {
    const requestedGiB = diskGiB(requested);
    let creditedGiB = 0;
    const approved = review?.ownedClaims?.find((c) => c.name === name);
    if (approved) {
      const live = retained.claims.find((c) => c.name === name);
      creditedGiB = verifiedDiskCredit(approved, live, requested, storageClass.expandable);
      assert.ok(!creditedDisks.has(live.diskId), 'A retained disk was credited twice');
      creditedDisks.add(live.diskId);
    }
    return {
      name,
      requestedBytes: requested.toString(),
      requestedGiB,
      creditedGiB,
      ...(approved ? { pvcUid: approved.pvcUid, pvUid: approved.pvUid, diskId: approved.diskId } : {}),
    };
  });
  const grossGiB = claims.reduce((n, c) => n + c.requestedGiB, 0);
  const creditedGiB = claims.reduce((n, c) => n + c.creditedGiB, 0);
  return {
    storageClass,
    recoveryBytes: bytes,
    claims,
    grossGiB,
    creditedGiB,
    additionalGiB: grossGiB - creditedGiB,
    ...(names.length ? { namespaceUid: retained.namespaceUid } : {}),
  };
}

export function assertChartDiskClaims(resources, { namespace, storageClassName, legacyRestore }) {
  // The admission checks below inspect individual resources. Helm can expand list manifests.
  assert.ok(
    !resources.some((r) => r.kind?.endsWith('List') || Array.isArray(r.items)),
    'Unexpected resource list in staging chart',
  );
  const pvcs = resources.filter((r) => r.kind === 'PersistentVolumeClaim');
  assert.equal(pvcs.length, 1, 'Staging chart must render exactly one recovery PVC');
  const [claim] = pvcs;
  assert.ok(
    claim.metadata?.name === recoveryName &&
      (claim.metadata.namespace ?? namespace) === namespace &&
      claim.spec?.storageClassName === storageClassName,
    'Staging recovery claim identity or storage class changed',
  );
  // Kubernetes accepts both JSON number and string representations of a quantity.
  const storage = claim.spec.resources?.requests?.storage;
  assert.equal(
    storageBytes(typeof storage === 'number' ? String(storage) : storage).toString(),
    recoveryBytes(legacyRestore),
    'Rendered staging recovery request differs from admission',
  );
  assert.ok(
    !resources.some(
      (r) =>
        r.spec?.volumeClaimTemplates?.length ||
        [r.spec, r.spec?.template?.spec, r.spec?.jobTemplate?.spec?.template?.spec].some((pod) =>
          pod?.volumes?.some((v) => v.ephemeral?.volumeClaimTemplate),
        ),
    ),
    'Unaccounted staging volume claim template',
  );
}
