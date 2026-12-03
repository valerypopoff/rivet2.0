// One bound PVC, its owner and its backing disk as returned by the named read APIs.
export function retainedClaimFixture(
  settings,
  { name = 'release-gate-postgres', index = 0, request = '2Gi', allocatedGiB = 2 } = {},
) {
  const { namespace, recordName } = settings.retainedApplication;
  const zone = settings.region + '-b',
    zoneUrl = `https://www.googleapis.com/compute/v1/projects/${settings.projectId}/zones/${zone}`,
    diskName = 'store-' + index;
  const uid = 'claim-' + index,
    volumeName = 'pv-' + index;
  const record = {
    protocol: 1,
    phase: 'idle',
    nonce: 'owner-nonce',
    clusterUid: settings.clusterUid,
    projectNumber: settings.projectNumber,
    namespace,
    namespaceUid: 'ns',
  };
  return {
    configmap: {
      metadata: { name: recordName, namespace: settings.controlNamespace, uid: 'owner' },
      data: { record: JSON.stringify(record) },
    },
    namespace: {
      metadata: { name: namespace, uid: 'ns', annotations: { 'rivet.dev/qualification-nonce': record.nonce } },
    },
    pvc: {
      metadata: { name, namespace, uid },
      status: { phase: 'Bound' },
      spec: { volumeName, storageClassName: settings.storageClassName, resources: { requests: { storage: request } } },
    },
    pv: {
      metadata: { name: volumeName, uid: 'volume-' + index },
      status: { phase: 'Bound' },
      spec: {
        claimRef: { name, namespace, uid },
        storageClassName: settings.storageClassName,
        csi: {
          driver: 'pd.csi.storage.gke.io',
          volumeHandle: `projects/${settings.projectId}/zones/${zone}/disks/${diskName}`,
        },
      },
    },
    disk: {
      id: String(100 + index),
      name: diskName,
      sizeGb: String(allocatedGiB),
      status: 'READY',
      zone: zoneUrl,
      type: zoneUrl + '/diskTypes/pd-balanced',
    },
  };
}

export function diskFixture(size = '64Gi') {
  return {
    legacyRestore: { enabled: true, size },
    storageClass: {
      metadata: { name: 'standard-rwo', uid: 'class-uid' },
      provisioner: 'pd.csi.storage.gke.io',
      reclaimPolicy: 'Delete',
      parameters: { type: 'pd-balanced' },
      allowVolumeExpansion: true,
    },
  };
}
