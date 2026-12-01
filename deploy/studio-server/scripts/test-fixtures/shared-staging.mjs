import { settings } from './reusable-staging.mjs';

export function sharedStagingSettings() {
  return {
    ...settings(),
    projectId: 'wartime-storyteller',
    projectNumber: '530337102725',
    clusterName: 'rivet-staging',
    controlNamespace: 'rivet-staging-control',
    runnerNamespace: 'rivet-staging-runners',
    gatewayNamespace: 'rivet-staging-edge',
    productionExclusion: {
      projectId: 'wartime-storyteller',
      region: 'europe-central2',
      clusterName: 'rivet-cluster',
      clusterUid: 'production-cluster',
      clusterServer: 'https://production.invalid',
      namespace: 'rivet',
      namespaceUid: 'production-namespace',
    },
    sharedProjectAccess: {
      coordinatorServiceAccount: 'rivet-staging-coordinator@unstructured-448515.iam.gserviceaccount.com',
      actorServiceAccount: 'rivet-staging-reader@wartime-storyteller.iam.gserviceaccount.com',
      workloadServiceAccounts: ['rivet-staging-reader@wartime-storyteller.iam.gserviceaccount.com'],
    },
  };
}
