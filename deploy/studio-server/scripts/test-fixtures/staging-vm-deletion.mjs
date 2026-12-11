import assert from 'node:assert/strict';
import { verifyStagingVmDeletion } from '../lib/staging-vm-deletion.mjs';
import { proveStagingWriterExit } from '../lib/staging-actor-observation.mjs';

export function stagingVmDeletionFixture(identities = {}) {
  const settings = identities.settings ?? {
    projectId: 'test-project',
    clusterName: 'staging',
    region: 'europe-central2',
  };
  const node = identities.node ?? { name: 'original-node', uid: 'original-node-uid' };
  const writer = identities.writer ?? { name: 'original-actor', namespace: 'runners', uid: 'original-actor-uid' };
  const provider = {
    projectId: settings.projectId,
    zone: 'europe-central2-a',
    instanceId: '123',
    operationId: 'operation-123',
    bindingAt: '2026-01-01T00:01:00Z',
    from: '2026-01-01T00:00:00Z',
    until: '2026-01-01T01:00:00Z',
  };
  const proof = { protocol: 1, kind: 'provider-vm-deleted', writer, node, provider, observedAt: provider.until };
  const binding = {
    timestamp: '2026-01-01T00:01:00Z',
    resource: {
      labels: {
        project_id: settings.projectId,
        cluster_name: settings.clusterName,
        location: settings.region,
      },
    },
    protoPayload: {
      serviceName: 'k8s.io',
      resourceName: 'core/v1/nodes/' + node.name,
      response: {
        metadata: { ...node, annotations: { 'container.googleapis.com/instance_id': provider.instanceId } },
        spec: { providerID: `gce://${settings.projectId}/${provider.zone}/${node.name}` },
      },
    },
  };
  const first = {
    timestamp: '2026-01-01T00:02:00Z',
    operation: {
      id: provider.operationId,
      producer: 'compute.googleapis.com',
      first: true,
    },
    resource: { labels: { project_id: settings.projectId, instance_id: provider.instanceId, zone: provider.zone } },
    protoPayload: {
      serviceName: 'compute.googleapis.com',
      methodName: 'v1.compute.instances.delete',
      response: {
        targetId: provider.instanceId,
        targetLink: `https://www.googleapis.com/compute/v1/projects/${settings.projectId}/zones/${provider.zone}/instances/${node.name}`,
      },
    },
  };
  const last = structuredClone(first);
  last.timestamp = '2026-01-01T00:03:00Z';
  last.operation = { ...last.operation, first: false, last: true };
  const replies = [
    { entries: [binding] },
    { entries: [first, last] },
    { error: { code: 404, errors: [{ reason: 'notFound' }] } },
  ];
  let calls = 0,
    currentPod = null,
    currentNode = null,
    budget = 10000;
  const options = {
    token: async () => 'token',
    remaining: () => {
      assert.ok(budget > 0);
      return budget;
    },
    fetchImpl: async (url, options) => {
      assert.equal(options.headers.authorization, 'Bearer token');
      assert.equal(options.redirect, 'error');
      const n = calls++ % 3;
      if (n < 2) {
        assert.equal(url.split('?')[0], 'https://logging.googleapis.com/v2/entries:list');
        assert.ok(new URL(url).searchParams.get('fields').includes('nextPageToken'));
        if (n === 0) assert.ok(JSON.parse(options.body).filter.includes(`timestamp="${provider.bindingAt}"`));
      } else
        assert.equal(
          url,
          `https://compute.googleapis.com/compute/v1/projects/${settings.projectId}/zones/${provider.zone}/instances/${node.name}`,
        );
      assert.equal(options.method, n < 2 ? 'POST' : 'GET');
      return new Response(JSON.stringify(replies[n]), { status: n < 2 ? 200 : 404 });
    },
  };
  const api = {
    json: async (method, resource) => {
      assert.equal(method, 'GET');
      return resource.includes('/pods/') ? currentPod : currentNode;
    },
  };
  const verify = (p, n) => verifyStagingVmDeletion(p, n, settings, options);
  return {
    proof,
    settings,
    binding,
    first,
    last,
    replies,
    api,
    options,
    verify,
    pod: (p) => {
      currentPod = p;
    },
    node: (n) => {
      currentNode = n;
    },
    expire: () => {
      budget = 0;
    },
    calls: () => calls,
    run: () => proveStagingWriterExit(api, writer, node, proof, verify),
  };
}
