import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyStagingVmDeletion } from './lib/staging-vm-deletion.mjs';
import { proveStagingWriterExit } from './lib/staging-actor-observation.mjs';

function fixture() {
  const settings = { projectId: 'test-project', clusterName: 'staging', region: 'europe-central2' };
  const node = { name: 'original-node', uid: 'original-node-uid' };
  const writer = { name: 'original-actor', namespace: 'runners', uid: 'original-actor-uid' };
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
      const n = calls++;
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

test('VM deletion uses authenticated identity, completion and fresh absence through the shared exit contract', async () => {
  const f = fixture();
  assert.deepEqual(await f.run(), f.proof);
  assert.equal(f.calls(), 3);
});

for (const [name, change] of [
  [
    'wrong project',
    (f) => {
      f.proof.provider.projectId = 'other-project';
    },
  ],
  [
    'wrong cluster',
    (f) => {
      f.binding.resource.labels.cluster_name = 'production';
    },
  ],
  [
    'wrong Node UID',
    (f) => {
      f.binding.protoPayload.response.metadata.uid = 'other';
    },
  ],
  [
    'wrong binding timestamp',
    (f) => {
      f.proof.provider.bindingAt = '2026-01-01T00:02:00Z';
    },
  ],
  [
    'wrong provider path',
    (f) => {
      f.binding.protoPayload.response.spec.providerID += '-other';
    },
  ],
  [
    'wrong numeric instance',
    (f) => {
      f.first.resource.labels.instance_id = '456';
    },
  ],
  [
    'wrong operation',
    (f) => {
      f.last.operation.id = 'operation-other';
    },
  ],
  [
    'wrong zone',
    (f) => {
      f.last.resource.labels.zone = 'europe-central2-b';
    },
  ],
  [
    'wrong deletion target',
    (f) => {
      f.first.protoPayload.response.targetId = '456';
    },
  ],
  [
    'missing completion',
    (f) => {
      f.replies[1].entries.pop();
    },
  ],
  [
    'failed completion',
    (f) => {
      f.last.protoPayload.status = { code: 7 };
    },
  ],
  [
    'operation error',
    (f) => {
      f.last.protoPayload.response.error = { errors: [{}] };
    },
  ],
  [
    'deleted before binding',
    (f) => {
      f.last.timestamp = '2026-01-01T00:00:00Z';
    },
  ],
  [
    'partial audit',
    (f) => {
      f.replies[0].nextPageToken = 'more';
    },
  ],
  [
    'unconfirmed VM 404',
    (f) => {
      f.replies[2] = { error: { code: 404 } };
    },
  ],
  [
    'original actor present',
    (f) => {
      f.pod({ metadata: f.proof.writer });
    },
  ],
  [
    'original Node present',
    (f) => {
      f.node({ metadata: f.proof.node });
    },
  ],
  [
    'deadline exhausted',
    (f) => {
      f.expire();
    },
  ],
])
  test(`VM deletion rejects ${name}`, async () => {
    const f = fixture();
    change(f);
    await assert.rejects(f.run());
  });

test('a saved VM-deletion claim cannot be replayed without an authenticated verifier', async () => {
  const f = fixture();
  await assert.rejects(
    proveStagingWriterExit(f.api, f.proof.writer, f.proof.node, f.proof),
    /Authenticated VM deletion verifier is required/,
  );
  assert.equal(f.calls(), 0);
});

for (const status of [200, 403, 500])
  test(`a VM lookup HTTP ${status} cannot establish absence`, async () => {
    const f = fixture(),
      original = f.options.fetchImpl;
    f.options.fetchImpl = async (url, options) =>
      url.startsWith('https://compute.googleapis.com/')
        ? new Response(JSON.stringify({ error: { code: 404, errors: [{ reason: 'notFound' }] } }), { status })
        : original(url, options);
    await assert.rejects(f.run(), /Original VM absence is not confirmed/);
  });

test('VM evidence byte limit remains enforced', async () => {
  const f = fixture();
  f.options.fetchImpl = async () => new Response(' '.repeat(4 * 1024 * 1024 + 1));
  await assert.rejects(f.run(), /VM evidence response too large/);
});

test('credential acquisition cannot outlive the observation budget and still send a request', async () => {
  const f = fixture();
  f.options.token = async () => {
    f.expire();
    return 'token';
  };
  // remaining() is rechecked before issuing an authenticated request.
  await assert.rejects(f.run());
});
