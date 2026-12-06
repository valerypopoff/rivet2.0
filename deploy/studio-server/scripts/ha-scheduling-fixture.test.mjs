import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createSchedulingPodFactory,
  observeSchedulingPod,
  runSchedulingCommand,
  runSchedulingFixture,
} from './lib/ha-scheduling-fixture.mjs';

const owner = 'fixture-owner';
const identity = { name: 'honor-surge', uid: 'original-pod' };
const ownedNodes = [{ name: 'synthetic-a', uid: 'node-a' }];
const placement = {
  topologySpreadConstraints: [
    {
      topologyKey: 'topology.kubernetes.io/zone',
      minDomains: 3,
      maxSkew: 1,
      whenUnsatisfiable: 'DoNotSchedule',
      nodeTaintsPolicy: 'Honor',
      labelSelector: { matchLabels: { app: 'proxy' } },
    },
  ],
  affinity: {
    podAntiAffinity: { requiredDuringSchedulingIgnoredDuringExecution: [{ topologyKey: 'kubernetes.io/hostname' }] },
  },
};
const factory = () =>
  createSchedulingPodFactory({
    namespace: 'fixture',
    owner,
    labels: { app: 'proxy', 'rivet.test/owner': owner },
    placement,
    ownedNodes,
  });
const pending = () => ({
  metadata: { ...identity, labels: { 'rivet.test/owner': owner } },
  spec: {},
  status: {
    conditions: [
      {
        type: 'PodScheduled',
        status: 'False',
        reason: 'Unschedulable',
        message: 'node(s) did not match pod topology spread constraints',
      },
    ],
  },
});
const assigned = (node = 'synthetic-a') => ({
  ...pending(),
  spec: { nodeName: node },
  status: { conditions: [{ type: 'PodScheduled', status: 'True', reason: 'Scheduled' }] },
});

function observer(sample = () => pending(), readMs = 5) {
  let elapsed = 0;
  const reads = [],
    sleeps = [];
  return {
    reads,
    sleeps,
    options: {
      identity,
      owner,
      expectedNode: null,
      message: 'topology rejection',
      now: () => elapsed,
      read: async (name, timeoutMs) => {
        reads.push({ name, timeoutMs, startedMs: elapsed });
        elapsed += readMs;
        return sample(reads.length, elapsed);
      },
      sleep: async (ms) => {
        sleeps.push(ms);
        elapsed += ms;
      },
    },
  };
}

test('fixture selector excludes real, unlabelled and other-operation Nodes and cannot be replaced', () => {
  const pod = factory()('honor-surge', { nodeSelector: { 'rivet.test/owner': 'foreign' } });
  const nodes = [
    { name: 'owned', labels: { 'rivet.test/owner': owner, 'topology.kubernetes.io/zone': 'a' } },
    { name: 'real', labels: { 'topology.kubernetes.io/zone': 'a' } },
    { name: 'unlabelled', labels: {} },
    { name: 'foreign', labels: { 'rivet.test/owner': 'other', 'topology.kubernetes.io/zone': 'a' } },
  ];
  assert.deepEqual(pod.spec.nodeSelector, { 'rivet.test/owner': owner });
  assert.deepEqual(
    nodes.filter((n) => Object.entries(pod.spec.nodeSelector).every(([k, v]) => n.labels[k] === v)).map((n) => n.name),
    ['owned'],
  );
});

test('fixture retains independent chart placement, revisions and case tolerations', () => {
  const pod = factory();
  const tolerations = [{ key: 'draining', operator: 'Exists', effect: 'NoSchedule' }];
  const seed = pod('seed-0', { nodeName: 'synthetic-a' });
  const surge = pod('tolerated-zone', { tolerations });
  assert.equal(seed.metadata.labels['pod-template-hash'], 'old');
  assert.equal(surge.metadata.labels['pod-template-hash'], 'new');
  assert.deepEqual(surge.spec.topologySpreadConstraints, placement.topologySpreadConstraints);
  assert.deepEqual(surge.spec.affinity, placement.affinity);
  assert.deepEqual(surge.spec.tolerations, tolerations);
  seed.spec.topologySpreadConstraints[0].nodeTaintsPolicy = 'Ignore';
  assert.equal(surge.spec.topologySpreadConstraints[0].nodeTaintsPolicy, 'Honor');
  assert.equal(placement.topologySpreadConstraints[0].nodeTaintsPolicy, 'Honor');
});

test('seed bindings require an owned Node and scheduled cases cannot bypass the scheduler', () => {
  const pod = factory();
  assert.throws(() => pod('seed-0', { nodeName: 'real-worker' }), /owned synthetic Node/);
  assert.throws(() => pod('honor-surge', { nodeName: 'synthetic-a' }), /start unbound/);
  assert.throws(() => pod('seed-0'), /owned synthetic Node/);
});

test('spread domain calculation must honor the fixture selector', () => {
  assert.throws(
    () =>
      createSchedulingPodFactory({
        namespace: 'fixture',
        owner,
        labels: {},
        ownedNodes,
        placement: {
          ...placement,
          topologySpreadConstraints: [{ ...placement.topologySpreadConstraints[0], nodeAffinityPolicy: 'Ignore' }],
        },
      }),
    /honor.*selector/i,
  );
});

test('native commands use a finite cap and accept only positive bounded child timeouts', () => {
  const calls = [];
  const exec = (command, args, options) => {
    calls.push({ command, args, options });
    return '{}';
  };
  runSchedulingCommand('helm', ['template'], { exec });
  runSchedulingCommand('kubectl', ['get', 'pod'], { exec, input: { kind: 'Pod' }, timeoutMs: 731 });
  assert.equal(calls[0].options.timeout, 30_000);
  assert.equal(calls[1].options.timeout, 731);
  assert.equal(calls[1].options.input, '{"kind":"Pod"}');
  for (const timeoutMs of [0, -1, NaN, Infinity, 30_001])
    assert.throws(() => runSchedulingCommand('kubectl', [], { exec, timeoutMs }), /timeout/i);
  assert.equal(calls.length, 2);
});

test('negative placement is observed for the original full window with bounded reads and waits', async () => {
  const h = observer();
  const result = await observeSchedulingPod(h.options);
  assert.equal(result.elapsedMs, 20_000);
  assert.equal(result.observationMs, 20_000);
  assert.equal(result.uid, identity.uid);
  assert.equal(result.node, null);
  assert.equal(result.reason, 'Unschedulable');
  assert.ok(result.samples > 1);
  assert.ok(result.lastObservationMs < result.elapsedMs);
  assert.ok(h.reads.every((r) => r.startedMs < 20_000 && r.timeoutMs > 0 && r.timeoutMs <= 20_000 - r.startedMs));
  assert.ok(h.sleeps.every((ms) => ms > 0 && ms <= 250));
});

test('a first Unschedulable observation cannot hide a later assignment', async () => {
  const h = observer((n) => (n === 1 ? pending() : assigned('real-worker')));
  await assert.rejects(observeSchedulingPod(h.options), /unexpected node real-worker/);
  assert.equal(h.reads.length, 2);
});

test('the final polling interval does not launch a read without ordinary CLI startup time', async () => {
  for (const readMs of [100, 300]) {
    const h = observer(() => pending(), readMs);
    const result = await observeSchedulingPod(h.options);
    assert.equal(result.elapsedMs, 20_000);
    assert.ok(h.reads.every((r) => r.timeoutMs >= readMs));
    assert.ok(result.lastObservationMs >= 19_500);
  }
});

test('a single slow rejection cannot qualify a full negative observation', async () => {
  const h = observer(() => pending(), 19_900);
  await assert.rejects(observeSchedulingPod(h.options), /requires repeated samples/);
  assert.equal(h.reads.length, 1);
});

test('early timer wakeups cannot shorten the original negative observation window', async () => {
  let elapsed = 0,
    reads = 0,
    sleeps = 0;
  const result = await observeSchedulingPod({
    identity,
    owner,
    expectedNode: null,
    message: 'topology rejection',
    now: () => elapsed,
    read: async () => {
      reads++;
      elapsed += 39.1;
      return pending();
    },
    sleep: async (ms) => {
      sleeps++;
      elapsed += Math.max(0.1, ms - 0.77);
    },
  });
  assert.ok(result.elapsedMs >= 20_000);
  assert.ok(result.elapsedMs < 20_001);
  assert.ok(reads > 1 && sleeps > reads);
});

test('negative completion requires the latest valid topology rejection, not an older sample', async () => {
  const h = observer((_, ms) => (ms < 10_000 ? pending() : { ...pending(), status: { conditions: [] } }));
  await assert.rejects(observeSchedulingPod(h.options), /topology rejection/);
});

test('expected positive placement finishes promptly with the original identity', async () => {
  const h = observer(() => assigned());
  const result = await observeSchedulingPod({ ...h.options, expectedNode: 'synthetic-a' });
  assert.equal(result.uid, identity.uid);
  assert.equal(result.node, 'synthetic-a');
  assert.equal(result.elapsedMs, 5);
  assert.equal(h.reads.length, 1);
  assert.equal(h.sleeps.length, 0);
});

test('wrong assignment records the expected and actual Node immediately', async () => {
  const h = observer(() => assigned('real-worker'));
  await assert.rejects(observeSchedulingPod({ ...h.options, expectedNode: 'synthetic-a' }), (error) => {
    assert.equal(error.scheduling.expectedNode, 'synthetic-a');
    assert.equal(error.scheduling.actualNode, 'real-worker');
    assert.equal(error.scheduling.uid, identity.uid);
    return /unexpected node/.test(error.message);
  });
  assert.equal(h.sleeps.length, 0);
});

test('late positive or negative reads cannot qualify a case', async () => {
  for (const expectedNode of [null, 'synthetic-a']) {
    const h = observer(() => (expectedNode ? assigned() : pending()), 20_000);
    await assert.rejects(observeSchedulingPod({ ...h.options, expectedNode }), /observation.*expired/i);
  }
});

test('expiry before the first read launches no child command', async () => {
  const h = observer(() => assigned());
  let calls = 0;
  await assert.rejects(
    observeSchedulingPod({ ...h.options, expectedNode: 'synthetic-a', now: () => (calls++ ? 20_000 : 0) }),
    /observation.*expired/i,
  );
  assert.equal(h.reads.length, 0);
});

test('every observation checks the created Pod UID and owner', async () => {
  for (const metadata of [
    { ...identity, uid: 'replacement', labels: { 'rivet.test/owner': owner } },
    { ...identity, labels: { 'rivet.test/owner': 'foreign' } },
  ]) {
    const h = observer(() => ({ ...assigned(), metadata }));
    await assert.rejects(observeSchedulingPod({ ...h.options, expectedNode: 'synthetic-a' }), /identity|owner/i);
  }
});

test('an unbound observation fails before any read', async () => {
  const h = observer();
  await assert.rejects(observeSchedulingPod({ ...h.options, identity: undefined }), /original Pod identity/);
  assert.equal(h.reads.length, 0);
});

test('failed reads remain failures after an earlier topology rejection', async () => {
  const failure = Error('read failed');
  const h = observer((n) => {
    if (n > 1) throw failure;
    return pending();
  });
  await assert.rejects(observeSchedulingPod(h.options), (error) => error === failure);
});

test('report failure cannot skip cleanup or replace the original fixture failure', async () => {
  const original = Error('original placement failure'),
    report = Error('report write failed');
  const events = [];
  await assert.rejects(
    runSchedulingFixture({
      execute: async () => {
        events.push('execute');
        throw original;
      },
      writeReport: async (failure) => {
        assert.equal(failure, original);
        events.push('report');
        throw report;
      },
      cleanup: async () => {
        events.push('cleanup');
      },
    }),
    (error) => error.cause === original && error.errors[0] === original && error.errors[1] === report,
  );
  assert.deepEqual(events, ['execute', 'report', 'cleanup']);
});

test('cleanup failure stays separate from the original fixture failure', async () => {
  const original = Error('original placement failure'),
    cleanup = Error('cleanup failed');
  await assert.rejects(
    runSchedulingFixture({
      execute: async () => {
        throw original;
      },
      writeReport: async () => {},
      cleanup: async () => {
        throw cleanup;
      },
    }),
    (error) => error.cause === original && error.errors[0] === original && error.errors[1] === cleanup,
  );
});

test('a report failure after successful placement still cleans up and rejects', async () => {
  const failure = Error('report failed');
  let cleaned = false;
  await assert.rejects(
    runSchedulingFixture({
      execute: async () => {},
      writeReport: async () => {
        throw failure;
      },
      cleanup: async () => {
        cleaned = true;
      },
    }),
    (error) => error === failure,
  );
  assert.equal(cleaned, true);
});

test('successful fixture reporting and cleanup retain their original order', async () => {
  const events = [];
  await runSchedulingFixture({
    execute: async () => {
      events.push('execute');
    },
    writeReport: async (failure) => {
      assert.equal(failure, undefined);
      events.push('report');
    },
    cleanup: async () => {
      events.push('cleanup');
    },
  });
  assert.deepEqual(events, ['execute', 'report', 'cleanup']);
});
