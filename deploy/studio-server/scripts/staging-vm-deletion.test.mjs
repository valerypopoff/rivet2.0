import assert from 'node:assert/strict';
import test from 'node:test';
import { proveStagingWriterExit } from './lib/staging-actor-observation.mjs';
import { stagingVmDeletionFixture as fixture } from './test-fixtures/staging-vm-deletion.mjs';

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
