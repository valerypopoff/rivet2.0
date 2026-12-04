import assert from 'node:assert/strict';
import test from 'node:test';
import { createExecutionPoolKubernetes } from './lib/execution-pool-kubernetes.mjs';
import { haCandidateReady } from './lib/ha-kubernetes-rollout.mjs';
import { PendingExecutionCpuSample } from './lib/execution-autoscaler-kubernetes.mjs';

function pendingObservation(expected) {
  return (error) => {
    assert.ok(error instanceof PendingExecutionCpuSample);
    const { observedAt, ...details } = JSON.parse(error.message.replace(/^Candidate execution capacity pending: /, ''));
    assert.equal(new Date(observedAt).toISOString(), observedAt);
    assert.deepEqual(details, {
      uid: 'candidate',
      generation: 2,
      observedGeneration: 2,
      requestedReplicas: 3,
      readyReplicas: 3,
      ...expected,
    });
    return true;
  };
}

function fixture({ timeoutMs = 5000, read = () => {}, beforeCandidateGet = () => {} } = {}) {
  const image = 'registry/api@sha256:fixture';
  const previous = { metadata: { name: 'execution', uid: 'previous' }, spec: { replicas: 0 } };
  const candidate = {
    metadata: {
      name: 'execution-next',
      uid: 'candidate',
      generation: 2,
      labels: { 'app.kubernetes.io/instance': 'rivet' },
    },
    spec: { replicas: 3, updateStrategy: { type: 'OnDelete' } },
    status: { observedGeneration: 2, updateRevision: 'revision', readyReplicas: 3 },
  };
  const pending = new Set(),
    unrouted = new Set(),
    calls = [];
  const plan = {
    protocol: 1,
    maxReplicas: 14,
    previous: { name: 'execution', uid: 'previous', replicas: 2 },
    candidate: { name: 'execution-next' },
  };
  let verified = 0,
    candidateReads = 0,
    routingReads = 0;
  const operation = {
    record: {
      executionPool: {
        candidateUid: 'candidate',
        owners: [{ name: 'execution-0' }, { name: 'execution-1' }],
        legacyHttp: { protocol: 1, required: false },
      },
    },
    assertLease() {},
    checkpoint() {
      throw Error('Verification must not write the journal');
    },
  };
  const pool = createExecutionPoolKubernetes({
    plan,
    config: {
      release: 'rivet',
      namespace: 'fixture',
      workload: 'execution-next',
      service: 'execution',
      image,
      poolWorkloads: ['execution', 'execution-next'],
      policy: { maxReplicas: 7 },
    },
    release: 'rivet',
    namespace: 'fixture',
    timeoutMs,
    kube: async (args) => {
      calls.push(args);
      assert.equal(args[0], 'get');
      if (args[1] === '--raw') throw Error('Fresh paired capacity observation required');
      assert.equal(args[1], 'statefulset');
      const controller = args[2] === previous.metadata.name ? previous : candidate;
      if (controller === candidate) candidateReads++;
      await read({ controller, candidate, previous, candidateReads, pending });
      return { stdout: JSON.stringify(controller) };
    },
    observePod: async (name) => {
      if (name.startsWith('execution-next-')) beforeCandidateGet('pod');
      return name.startsWith('execution-next-')
        ? { name, uid: name, image, revision: 'revision', ready: !pending.has(name), terminating: false }
        : previous.spec.replicas > Number(name.split('-').at(-1))
          ? { name, uid: name, ready: true, terminating: false }
          : null;
    },
    readRoutedPeers: async () => {
      beforeCandidateGet('endpointslice');
      routingReads++;
      return new Set(
        Array.from({ length: candidate.spec.replicas }, (_, ordinal) => `execution-next-${ordinal}`).filter(
          (name) => !unrouted.has(name),
        ),
      );
    },
    status: async () => ({ state: 'serving', operationId: null, incarnation: 'incarnation' }),
    bindCandidate: (uid) => assert.equal(uid, 'candidate', 'Candidate identity changed'),
    isCurrent: (pod, revision) => haCandidateReady(pod.name, pod, image, revision),
    verifyProxy: async () => {
      verified++;
    },
    service: { metadata: { name: 'execution' }, spec: { selector: { role: 'execution' } } },
    candidateTemplate: { metadata: { labels: { 'rivet.dev/execution-pool': 'b' } } },
  });
  return {
    pool,
    operation,
    plan,
    pending,
    unrouted,
    calls,
    candidate,
    previous,
    verified: () => verified,
    routingReads: () => routingReads,
  };
}

for (const observation of ['warming', 'generation', 'initial-generation', 'foreign', 'ready']) {
  test(`retirement capacity precheck preserves the full proof (${observation})`, async () => {
    const f = fixture({ timeoutMs: 30 });
    f.previous.spec.replicas = 2;
    f.operation.record.executionPool = {
      protocol: 1,
      phase: observation === 'initial-generation' ? 'preparing' : 'withdrawing',
      plan: f.plan,
      candidateUid: 'candidate',
      owners: [0, 1].map((ordinal) => ({
        name: `execution-${ordinal}`,
        uid: `execution-${ordinal}`,
        incarnation: 'incarnation',
        operationId: `retirement-${ordinal}`,
        probeDone: true,
      })),
    };
    if (observation === 'warming') f.candidate.status.readyReplicas--;
    if (['generation', 'initial-generation'].includes(observation)) delete f.candidate.status.observedGeneration;
    if (observation === 'foreign') f.candidate.metadata.uid = 'foreign';
    await assert.rejects(
      f.pool.run(f.operation),
      observation === 'ready'
        ? /Fresh paired capacity observation required/
        : observation === 'foreign'
          ? /Candidate identity changed/
          : observation === 'initial-generation'
            ? /candidate readiness (?:timed out; owners retained|observation exceeded its deadline).*generation-not-observed/
            : pendingObservation(
                observation === 'generation'
                  ? { observedGeneration: null, condition: 'generation-not-observed' }
                  : { readyReplicas: 2, condition: 'ready-replica-count' },
              ),
    );
    assert.ok(f.calls.every((args) => args[0] === 'get'));
    if (observation === 'initial-generation') assert.equal(f.routingReads(), 0);
    assert.equal(
      f.calls.some((args) => args[1] === '--raw'),
      observation === 'ready',
    );
    assert.equal(
      f.operation.record.executionPool.owners.some((owner) => owner.withdrawIssued),
      false,
    );
  });
}

test('pool completion waits for permitted candidate growth without repeating workload commands', async () => {
  const f = fixture({
    read: ({ candidateReads, pending }) => {
      if (candidateReads >= 2) pending.clear();
    },
  });
  f.pending.add('execution-next-2');
  const result = await f.pool.verify(f.operation);
  assert.equal(result.count, 3);
  assert.equal(f.verified(), 1);
  assert.ok(f.calls.every((args) => args[0] === 'get'));
});

test('pool completion reobserves a confirmed transient controller GET', async () => {
  const f = fixture({
    read: ({ controller, candidate, candidateReads }) => {
      if (controller === candidate && candidateReads === 1)
        throw Error('Error from server (TooManyRequests): fixture read throttled');
    },
  });
  await f.pool.verify(f.operation);
  assert.equal(f.verified(), 1);
  assert.ok(f.calls.filter((args) => args[2] === 'execution-next').length >= 2);
});

test('candidate Pod and routing observations retry throttling but fail closed on access denial', async () => {
  for (const target of ['pod', 'endpointslice']) {
    let attempts = 0;
    const f = fixture({
      beforeCandidateGet: (kind) => {
        if (kind !== target) return;
        if (++attempts === 1) throw Error('Error from server (TooManyRequests): throttled');
        throw Error('Error from server (Forbidden): denied');
      },
    });
    await assert.rejects(f.pool.verify(f.operation), /Forbidden/);
    assert.equal(attempts, 2);
    assert.equal(f.verified(), 0);
  }
});

test('pool completion reobserves a controller generation that changed during its Pod reads', async () => {
  const f = fixture({
    read: ({ controller, candidate, candidateReads }) => {
      if (controller !== candidate) return;
      if (candidateReads === 2) candidate.metadata.generation++;
      if (candidateReads >= 3) candidate.status.observedGeneration = candidate.metadata.generation;
    },
  });
  await f.pool.verify(f.operation);
  assert.equal(f.candidate.status.observedGeneration, f.candidate.metadata.generation);
  assert.equal(f.verified(), 1);
});

test('a candidate controller that starts terminating during its Pod checks cannot prove completion', async () => {
  const f = fixture({
    read: ({ controller, candidate, candidateReads }) => {
      if (controller === candidate && candidateReads === 2)
        candidate.metadata.deletionTimestamp = new Date().toISOString();
    },
  });
  await assert.rejects(f.pool.verify(f.operation), /terminating/);
  assert.equal(f.verified(), 0);
});

test('initial candidate observation retries a throttled controller GET and fails immediately on denial', async () => {
  let reads = 0;
  const f = fixture({
    read: ({ controller, candidate }) => {
      if (controller !== candidate) return;
      throw Error(
        ++reads === 1 ? 'Error from server (TooManyRequests): throttled' : 'Error from server (Forbidden): denied',
      );
    },
  });
  f.previous.spec.replicas = 2;
  delete f.operation.record.executionPool;
  f.operation.checkpoint = async (update) => Object.assign(f.operation.record, update);
  await assert.rejects(f.pool.run(f.operation), /Forbidden/);
  assert.equal(reads, 2);
  assert.equal(f.operation.record.executionPool.phase, 'preparing');
  assert.equal(f.routingReads(), 0);
  assert.equal(
    f.operation.record.executionPool.owners.some((owner) => owner.probeIssued),
    false,
  );
});

test('pool completion keeps hard identity/removal failures and lease loss fenced', async () => {
  for (const fault of ['candidate', 'previous', 'old-replicas', 'retiring', 'lease', 'lease-during-read']) {
    let expired = false;
    const f = fixture({
      read: () => {
        if (fault === 'lease-during-read') expired = true;
      },
    });
    if (fault === 'candidate') f.candidate.metadata.uid = 'foreign';
    if (fault === 'previous') f.previous.metadata.uid = 'foreign';
    if (fault === 'old-replicas') f.previous.spec.replicas = 2;
    if (fault === 'retiring') f.candidate.metadata.deletionTimestamp = new Date().toISOString();
    f.operation.assertLease = () => {
      if (expired || fault === 'lease') throw Error('Lease expired');
    };
    await assert.rejects(f.pool.verify(f.operation));
    assert.equal(f.verified(), 0);
    if (fault !== 'lease-during-read') assert.ok(f.calls.length <= 2);
  }
});

test('pool completion identifies the unresolved pod and condition at its existing deadline', async () => {
  for (const condition of ['pod-not-ready', 'pod-not-routed']) {
    const f = fixture({ timeoutMs: 30 });
    (condition === 'pod-not-ready' ? f.pending : f.unrouted).add('execution-next-2');
    await assert.rejects(f.pool.verify(f.operation), pendingObservation({ condition, pod: 'execution-next-2' }));
    assert.equal(f.verified(), 0);
    assert.ok(f.calls.every((args) => args[0] === 'get'));
  }
});

test('pool completion never waits away a lost serving floor', async () => {
  const f = fixture({ timeoutMs: 30 });
  f.pending.add('execution-next-0');
  f.unrouted.add('execution-next-1');
  await assert.rejects(f.pool.verify(f.operation), /serving floor was lost/);
  assert.equal(f.verified(), 0);
  assert.equal(f.calls.filter((args) => args[2] === 'execution-next').length, 1);
});
