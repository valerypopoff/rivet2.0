import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { parse, parseAllDocuments } from 'yaml';
import { resolveHelmBinOrThrow } from './lib/k8s-tools.mjs';
import {
  overlapQualificationProfile,
  overlapProfileDigest,
  applyOverlapQualificationProfile,
} from './lib/qualification-overlap-profile.mjs';
import { assertOrdinaryRuntimeResources } from './lib/ha-release-evidence.mjs';
import { autoscalerPolicyDigest } from './lib/execution-autoscaler.mjs';
import {
  rollWithHandoverInterruption,
  startProviderOverlapProbe,
  startProviderBrowsers,
} from './qualification/provider-overlap.mjs';
import { stagingReleasePair } from './test-fixtures/release-pair.mjs';
import { prepareOverlapBundle } from './qualification/overlap-bundle-fixture.mjs';
import { executeProviderPhase } from './qualification/provider-entry.mjs';
import { ReusableProviderGate } from './qualification/provider-gate.mjs';

const browserGate = (pods = []) => ({
  config: { baseUrl: 'http://fixture' },
  secrets: { rivetKey: 'synthetic' },
  authenticateBrowser: ReusableProviderGate.prototype.authenticateBrowser,
  pods: async () => pods,
});

const profile = () => ({
  protocol: 1,
  maxConnections: 200,
  reservedConnections: 30,
  poolMaxPerApiPod: 9,
  backendResources: {
    requests: { cpu: '750m', memory: '1536Mi', 'ephemeral-storage': '256Mi' },
    limits: { memory: '3Gi', 'ephemeral-storage': '2Gi' },
  },
});

test('staging browser pair joins one resume and validates after replacement without replay', async () => {
  const { previous, candidate } = stagingReleasePair();
  const calls = [],
    closed = [],
    resumed = [];
  let replaced = false;
  const pair = await startProviderBrowsers(browserGate(['original']), { template: 'fixture' }, previous, candidate, {
    publishBaseline: async (_gate, image) => {
      assert.deepEqual(image, candidate.images.web);
      return { build: 'a'.repeat(64) };
    },
    startBrowser: async (_g, _b, _r, options) => {
      calls.push(options.label);
      return {
        resumeAfterFrontendReplacement: async () => {
          resumed.push(options.label);
        },
        finish: async (before) => {
          assert.equal(replaced, true);
          assert.deepEqual(before, ['original']);
          return { passed: true };
        },
        close: async () => {
          closed.push(options.label);
        },
      };
    },
  });
  await Promise.all([pair.resume(), pair.resume()]);
  assert.equal(resumed.length, 2, 'Each of two accepted runs receives one resume');
  replaced = true;
  const [a, b] = await Promise.all([pair.finish(), pair.finish()]);
  assert.equal(a, b, 'Repeated observation must not execute more runs');
  assert.equal(calls.length, 2);
  assert.deepEqual(a.oldest.image, candidate.images.web);
  await pair.close();
  assert.equal(closed.length, 2);
});

test('failure opening the oldest browser closes the original observer', async () => {
  const { previous, candidate } = stagingReleasePair();
  let opened = 0,
    closed = 0;
  await assert.rejects(
    startProviderBrowsers(browserGate(), { template: 'fixture' }, previous, candidate, {
      publishBaseline: async () => ({ build: 'a'.repeat(64) }),
      startBrowser: async () => {
        if (opened++) throw Error('oldest client failed');
        return {
          close: async () => {
            closed++;
          },
        };
      },
    }),
    /oldest client failed/,
  );
  assert.equal(opened, 2);
  assert.equal(closed, 1);
});

test('baseline preparation finishes before either browser accepts a workflow', async () => {
  const { previous, candidate } = stagingReleasePair();
  let release,
    opened = 0;
  const prepared = new Promise((resolve) => {
    release = resolve;
  });
  const work = startProviderBrowsers(browserGate(), { template: 'fixture' }, previous, candidate, {
    publishBaseline: async () => {
      await prepared;
      return { build: 'a'.repeat(64) };
    },
    startBrowser: async () => {
      opened++;
      return { close: async () => {} };
    },
  });
  try {
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(opened, 0, 'Image/asset preparation must not consume accepted-work lifetime');
  } finally {
    release();
    await (await work).close();
  }
});

test('explicit overlap target retains seven workers/200 connections; actual Helm rejects the old ten-connection pool', () => {
  const original = {
    postgres: { maxConnections: 200, reservedConnections: 30, poolMaxPerApiPod: 10 },
    resources: {},
    autoscaling: { execution: { maxReplicas: 7 } },
  };
  const target = applyOverlapQualificationProfile(original, profile());
  assert.equal(original.postgres.poolMaxPerApiPod, 10);
  assert.equal(target.autoscaling.execution.maxReplicas, 7);
  assert.equal(target.postgres.maxConnections, 200);
  const canonical = overlapQualificationProfile(profile());
  assert.equal(overlapProfileDigest(canonical), overlapProfileDigest(profile()));
  for (const patch of [{ maxConnections: 250 }, { reservedConnections: 0 }])
    assert.throws(() => applyOverlapQualificationProfile(original, { ...profile(), ...patch }));
  const render = (pool) =>
    spawnSync(
      resolveHelmBinOrThrow(process.cwd()),
      [
        'template',
        'rivet',
        'deploy/studio-server/helm',
        '-n',
        'fixture',
        '-f',
        'deploy/studio-server/helm/overlays/local-kubernetes.yaml',
        '-f',
        'deploy/studio-server/helm/overlays/gke-ha.yaml',
        '-f',
        'deploy/studio-server/helm/overlays/gke-runtime-ha.yaml',
        '-f',
        'deploy/studio-server/helm/overlays/gke-compact-edge.yaml',
        '-f',
        'deploy/studio-server/helm/overlays/gke-runtime-autoscaling.yaml',
        '-f',
        '-',
        '--set',
        'objectStorage.bucket=fixture,ha.controlPlane.mode=singleton-overlap,ha.namespaceUid=f70a25bb-0c5f-44e4-9da4-3b347f87331d',
      ],
      {
        input: JSON.stringify({ ...target, postgres: { ...target.postgres, poolMaxPerApiPod: pool } }),
        encoding: 'utf8',
        windowsHide: true,
      },
    );
  const blocked = render(10);
  assert.notEqual(blocked.status, 0);
  assert.match(blocked.stderr, /requires 201 connections/);
  const passed = render(9);
  assert.equal(passed.status, 0, passed.stderr);
  const resources = parseAllDocuments(passed.stdout)
    .map((d) => d.toJS())
    .filter(Boolean);
  const controller = resources.find(
    (r) => r.metadata?.labels?.['app.kubernetes.io/component'] === 'autoscaler' && r.kind === 'Deployment',
  );
  const policy = JSON.parse(
    controller.spec.template.spec.containers[0].env.find((e) => e.name === 'RIVET_AUTOSCALER_CONFIG').value,
  ).policy;
  const proof = {
    protocol: 3,
    autoscalerPolicyDigest: autoscalerPolicyDigest(policy),
    developerOverlap: { profile: canonical },
  };
  assert.doesNotThrow(() => assertOrdinaryRuntimeResources(proof, resources));
  const backend = resources.find(
    (r) => r.kind === 'StatefulSet' && r.metadata.labels['app.kubernetes.io/component'] === 'backend',
  );
  assert.equal(backend.spec.replicas, 1);
  assert.equal(backend.spec.template.spec.containers[0].resources.requests.cpu, '750m');
  backend.spec.template.spec.containers[0].resources.requests.memory = '1Gi';
  assert.throws(() => assertOrdinaryRuntimeResources(proof, resources), /qualified sizing/);
});

test('accepted handover acknowledgement loss recovers the same token once; unrelated failures never retry', async () => {
  let attempts = 0,
    acquires = 0;
  const gate = {
    journalName: 'exact-journal',
    artifact: async () => {},
    kube: async (args) => {
      if (args[0] === 'exec') {
        acquires++;
        return {
          stdout: JSON.stringify({
            incarnation: 'inc',
            housekeeping: { state: 'owner', podUid: 'target', operationId: 'same-token', incarnation: 'inc' },
          }),
        };
      }
      assert.deepEqual(args, ['get', 'configmap', 'exact-journal', '-o', 'json']);
      return {
        stdout: JSON.stringify({
          data: {
            record: JSON.stringify({
              token: 'same-token',
              phase: 'paused',
              leaseExpiresAt: 0,
              owner: { housekeeping: { acquireIssued: true, targetUid: 'target', targetIncarnation: 'inc' } },
            }),
          },
        }),
      };
    },
    roll: async (_images, _singleton, options) => {
      attempts++;
      if (attempts === 1) return options.kube(['exec', 'backend-1', '--housekeeping-acquire']);
      assert.equal(options.resumeToken, 'same-token');
      return { token: options.resumeToken, phase: 'complete' };
    },
  };
  const wait = async (_label, check) => {
    const result = await check();
    assert.ok(result);
    return result;
  };
  assert.equal((await rollWithHandoverInterruption(gate, {}, {}, { wait })).phase, 'complete');
  assert.equal(attempts, 2);
  assert.equal(acquires, 1);
  const originalKube = gate.kube;
  for (const patch of [
    (r) => {
      r.token = 'foreign';
    },
    (r) => {
      r.owner.housekeeping.targetUid = 'replacement';
    },
    (r) => {
      r.owner.housekeeping.targetIncarnation = 'restarted';
    },
  ]) {
    attempts = 0;
    const changed = {
      ...gate,
      kube: async (args, options) => {
        const result = await originalKube(args, options);
        if (args[0] === 'get') {
          const object = JSON.parse(result.stdout),
            record = JSON.parse(object.data.record);
          patch(record);
          object.data.record = JSON.stringify(record);
          return { stdout: JSON.stringify(object) };
        }
        return result;
      },
    };
    await assert.rejects(rollWithHandoverInterruption(changed, {}, {}, { wait }));
    assert.equal(attempts, 1, 'Foreign recovery authority must not start a second rollout');
  }
  const failure = Error('unrelated timeout');
  gate.roll = async () => {
    throw failure;
  };
  await assert.rejects(rollWithHandoverInterruption(gate, {}, {}, { wait }), (error) => error === failure);
  await assert.rejects(
    rollWithHandoverInterruption({ ...gate, roll: async () => ({ phase: 'complete' }) }, {}, {}, { wait }),
    /did not exercise/,
  );
});

test('invalid capacity is rejected before janitor arming or cloud calls', async () => {
  const calls = [];
  await assert.rejects(
    executeProviderPhase({
      phase: 'armExpiry',
      operation: { developerOverlapProfile: profile() },
      gate: {
        verifyOverlapCapacity: async () => {
          throw Error('capacity rejected');
        },
      },
      cloud: { project: async () => calls.push('cloud') },
      state: { arm: async () => calls.push('arm') },
    }),
    /capacity rejected/,
  );
  assert.deepEqual(calls, []);
});

test('bundle observer fixture uses final saved IDs and guarded non-retrying writes', async () => {
  const calls = [],
    ids = ['a'.repeat(8) + '-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'b'.repeat(8) + '-bbbb-4bbb-8bbb-bbbbbbbbbbbb'];
  const folderId = 'c'.repeat(8) + '-cccc-4ccc-8ccc-cccccccccccc';
  const gate = {
    ...browserGate(),
    config: { baseUrl: 'https://isolated.test' },
    requestWorkflow: async (_base, route, options) => {
      const body = options?.body ? JSON.parse(options.body) : null;
      calls.push({ route, body, headers: options?.headers });
      if (route.endsWith('/folders')) return { folder: { namespaceId: folderId, relativePath: 'new' } };
      if (route.endsWith('/upload'))
        return {
          project: {
            id: ids[calls.filter((c) => c.route.endsWith('/upload')).length - 1],
            relativePath: 'new/root.rivet-project',
          },
        };
      if (route.endsWith('/kind')) return { folder: { bundleId: 'new-bundle' } };
      return { projectId: ids[1], draftRevisionId: 'revision', publicationVersion: 'version' };
    },
  };
  const template =
    'data:\n  metadata: { id: original, mainGraphId: main }\n  graphs:\n    main: { metadata: { id: main }, nodes: {} }\n';
  const result = await prepareOverlapBundle(gate, template);
  assert.deepEqual(result.projectIds, [ids[1], ids[0]]);
  const uploads = calls.filter((c) => c.route.endsWith('/upload'));
  assert.equal(uploads.length, 2);
  const root = parse(uploads[1].body.contents);
  assert.equal(root.data.graphs.main.nodes['[child]:subGraph "Child"'].data.targetProjectId, ids[0]);
  assert.ok(uploads.every((c) => c.body.mutation.expectedDestinationId === folderId));
  // Exercise the concrete observer/roll adapter with exact UID/node/claim status
  // stand-ins as well, not only preconstructed publication facts.
  const pod = (name, uid) => ({
    metadata: { name, uid, labels: { 'app.kubernetes.io/component': 'backend' } },
    spec: {
      nodeName: 'same-node',
      volumes: [{ name: 'legacy-restore', persistentVolumeClaim: { claimName: 'restore' } }],
    },
    status: { conditions: [{ type: 'Ready', status: 'True' }] },
  });
  const old = pod('fixture-ha-backend-0', 'old'),
    temporary = pod('fixture-ha-backend-1', 'temporary'),
    replacement = pod('fixture-ha-backend-0', 'new');
  let current = [old],
    rolls = 0,
    stopped = false,
    closed = false;
  const states = new Map();
  const set = (p, state, housekeeping) =>
    states.set(p.metadata.name, {
      state,
      incarnation: p.metadata.uid,
      housekeeping: {
        state: housekeeping,
        protocol: 1,
        podUid: p.metadata.uid,
        incarnation: p.metadata.uid,
        operationId: 'same-token',
      },
    });
  set(old, 'draining', 'owner');
  const wait = async (_label, check) => {
    const value = await check();
    assert.ok(value);
    return value;
  };
  Object.assign(gate.config, { namespace: 'isolated', release: 'fixture' });
  Object.assign(gate, {
    operation: { developerOverlapProfile: profile() },
    journalName: 'journal',
    pods: async () => current,
    artifact: async () => {},
    verifyDeveloperAcceptance: async () => {},
    kube: async (args) => {
      let value;
      if (args[0] === 'exec') value = states.get(args[1]);
      else if (args[1] === 'pod') value = current.find((p) => p.metadata.name === args[2]);
      else if (args[1] === 'pvc')
        value = {
          metadata: { uid: 'claim' },
          status: { phase: 'Bound' },
          spec: { volumeName: 'volume', accessModes: ['ReadWriteOnce'], resources: { requests: { storage: '8Gi' } } },
        };
      else if (args[1] === 'pv')
        value = {
          metadata: { uid: 'volume-uid', name: 'volume' },
          spec: { claimRef: { uid: 'claim', namespace: 'isolated' } },
        };
      else
        value = {
          data: {
            record: JSON.stringify({
              phase: 'paused',
              token: 'same-token',
              leaseExpiresAt: 0,
              owner: { housekeeping: { acquireIssued: true, targetUid: 'temporary', targetIncarnation: 'temporary' } },
            }),
          },
        };
      return { stdout: JSON.stringify(value) };
    },
    roll: async (_images, _singleton, callbacks) => {
      current = [old, temporary];
      set(old, 'draining', 'released');
      set(temporary, 'serving', 'owner');
      if (++rolls === 1) return callbacks.kube(['exec', temporary.metadata.name, '--housekeeping-acquire']);
      assert.equal(callbacks.resumeToken, 'same-token');
      const transfer = async (source, target) =>
        callbacks.artifact(
          'ha-rollout.json',
          JSON.stringify({
            token: 'same-token',
            owner: {
              housekeeping: {
                complete: true,
                sourceUid: source.metadata.uid,
                targetUid: target.metadata.uid,
                sourceIncarnation: source.metadata.uid,
                targetIncarnation: target.metadata.uid,
              },
            },
          }),
        );
      await callbacks.verifyDeveloperReady({
        name: temporary.metadata.name,
        uid: 'temporary',
        incarnation: 'temporary',
      });
      await transfer(old, temporary);
      await callbacks.beforeRetirement({ name: old.metadata.name, uid: 'old' });
      current = [replacement, temporary];
      set(replacement, 'serving', 'owner');
      set(temporary, 'draining', 'released');
      await transfer(temporary, replacement);
      await callbacks.beforeRetirement({ name: temporary.metadata.name, uid: 'temporary' });
      current = [replacement];
      return { phase: 'complete', token: 'same-token' };
    },
  });
  const probes = {
    template,
    editors: [],
    startEditor: async (p) =>
      probes.editors.push({ uid: p.uid, error: null, receipt: { phase: 'passed' }, completed: Promise.resolve() }),
  };
  calls.length = 0;
  const trafficStartup = Error('traffic failed before ownership returned');
  const browserCleanup = Error('browser cleanup failed');
  let startupCloses = 0;
  await assert.rejects(
    startProviderOverlapProbe(
      gate,
      probes,
      { source: { sha: 'a'.repeat(40) }, images: { web: { repository: 'web', digest: 'sha256:' + 'a'.repeat(64) } } },
      { source: { sha: 'b'.repeat(40) }, images: { web: { repository: 'web', digest: 'sha256:' + 'b'.repeat(64) } } },
      {
        publishBaseline: async () => ({ build: 'a'.repeat(64) }),
        startBrowser: async () => ({
          close() {
            if (++startupCloses === 1) throw browserCleanup;
          },
        }),
        startTraffic() {
          throw trafficStartup;
        },
      },
    ),
    (error) => error instanceof AggregateError && error.cause === trafficStartup,
  );
  assert.equal(startupCloses, 2, 'Both started browsers must close when traffic startup fails');
  calls.length = 0;
  const observer = await startProviderOverlapProbe(
    gate,
    probes,
    { source: { sha: 'a'.repeat(40) }, images: { web: { repository: 'web', digest: 'sha256:' + 'a'.repeat(64) } } },
    { source: { sha: 'b'.repeat(40) }, images: { web: { repository: 'web', digest: 'sha256:' + 'b'.repeat(64) } } },
    {
      wait,
      startTraffic: () => ({
        report: { samples: 100, failures: [] },
        stop: async () => {
          stopped = true;
        },
      }),
      publishBaseline: async (image) => ({ ...image, build: 'a'.repeat(64) }),
      startBrowser: async () => ({
        resumeAfterFrontendReplacement: async () => {},
        finish: async (_before, options) => {
          assert.equal(options.frontendReplacement, true);
          return { passed: true };
        },
        close: async () => {
          closed = true;
        },
      }),
    },
  );
  try {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await observer.roll({ beforeRetirement: async () => {} });
    const observed = await observer.finish();
    assert.equal(observed.handoverCount, 2);
    assert.equal(observed.editorRuns.length, 2);
    assert.equal(observed.finalOwnerCount, 1);
    assert.deepEqual(observed.maintenanceClaim.after, observed.maintenanceClaim.before);
    let enterRead, releaseRead;
    const entered = new Promise((resolve) => {
      enterRead = resolve;
    });
    const held = new Promise((resolve) => {
      releaseRead = resolve;
    });
    gate.pods = async () => {
      enterRead();
      await held;
      return current;
    };
    await entered;
    const closing = observer.close();
    try {
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(closed, false, 'The observer must finish before its browser is closed');
    } finally {
      releaseRead();
    }
    await closing;
  } finally {
    await observer.close();
  }
  assert.equal(stopped && closed, true);
  const failure = Error('accepted upload response lost');
  let writes = 0;
  gate.requestWorkflow = async () => {
    writes++;
    throw failure;
  };
  await assert.rejects(prepareOverlapBundle(gate, template), (e) => e === failure);
  assert.equal(writes, 1);
});

test('per-backend acceptance requires the exact UID and process incarnation, not a health-only acknowledgement', async () => {
  const pod = { name: 'backend-1', uid: 'expected-uid', incarnation: 'expected-incarnation' };
  for (const changed of [
    {},
    { podUid: 'other' },
    { incarnation: 'old' },
    { editorSession: false },
    { developerApi: false },
  ]) {
    const gate = {
      kube: async (args) => {
        assert.deepEqual(args.slice(-2), [pod.uid, pod.incarnation]);
        return {
          stdout: JSON.stringify({
            podUid: pod.uid,
            incarnation: pod.incarnation,
            editorSession: true,
            developerApi: true,
            ...changed,
          }),
        };
      },
    };
    const check = ReusableProviderGate.prototype.verifyDeveloperAcceptance.call(gate, pod);
    if (Object.keys(changed).length) await assert.rejects(check);
    else assert.equal((await check).editorSession, true);
  }
});

test('provider managed-fixture command rejects mutable images before any Docker setup', () => {
  const result = spawnSync(
    process.execPath,
    ['deploy/studio-server/scripts/verify-housekeeping-managed.mjs', '--provider-fixture'],
    {
      env: { ...process.env, RIVET_HOUSEKEEPING_TEST_IMAGE: 'unreviewed:latest' },
      encoding: 'utf8',
      windowsHide: true,
    },
  );
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /explicit immutable cached API image/);
});

test('browser pair preserves startup failure when the first browser also fails cleanup', async () => {
  const { previous, candidate } = stagingReleasePair();
  const first = Error('second browser could not start'),
    cleanup = Error('first browser close failed');
  let starts = 0;
  await assert.rejects(
    startProviderBrowsers(browserGate(), { template: 'fixture' }, previous, candidate, {
      publishBaseline: async () => ({ build: 'a'.repeat(64) }),
      startBrowser: async () => {
        if (starts++) throw first;
        return {
          close: async () => {
            throw cleanup;
          },
        };
      },
    }),
    (error) => error instanceof AggregateError && error.cause === first && error.errors.includes(cleanup),
  );
});

test('browser pair joins every close and repeated close joins the same cleanup', async () => {
  const { previous, candidate } = stagingReleasePair();
  const failure = Error('first close failed');
  let release,
    starts = 0,
    closes = 0,
    settled = false;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  const pair = await startProviderBrowsers(browserGate(), { template: 'fixture' }, previous, candidate, {
    publishBaseline: async () => ({ build: 'a'.repeat(64) }),
    startBrowser: async () => {
      const index = starts++;
      return {
        close: async () => {
          closes++;
          if (index === 0) throw failure;
          await held;
        },
      };
    },
  });
  const a = pair.close().then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  const b = pair.close().catch(() => {});
  try {
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(settled, false, 'failure must wait for its peer cleanup');
    assert.equal(closes, 2, 'each browser has one cleanup owner');
  } finally {
    release();
    await Promise.all([a, b]);
  }
});
