import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { stringify, parse, parseAllDocuments } from 'yaml';
// test-style: fixture-read: Load the actual Kind configuration used by CI, not implementation source or string-match assertions.
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { stagingReleasePair } from './test-fixtures/release-pair.mjs';
import {
  CiRetainedKindGate,
  createCiRetainedRegistry,
  createCiBrowserResume,
  createCiRetainedUpgrade,
  installCiRetainedBaseline,
  kindApi,
  settleCiRetainedAcceptedWork,
  startCiRetainedWorkflowTraffic,
} from './ci-retained-lifecycle.mjs';
import { assertCiKindConfig, assertCiKindOwner, installCiKindMetrics } from './lib/ci-kind-target.mjs';
import { autoscalerPolicy } from './lib/execution-autoscaler.mjs';
import {
  ciRetainedBinding,
  assertCiRetainedValidation,
  CI_RETAINED_CONTRACT,
  CI_RETAINED_MAX_TRAFFIC_SAMPLES,
  ciRetainedActorArguments,
} from './lib/ci-retained-validation.mjs';
import { ciValidationFixture } from './test-fixtures/ci-retained-validation.mjs';
import { ciProxyRetirement, ciCompletedUpdate, startCiHandoffProbe } from './lib/ci-handoff-probe.mjs';
import {
  createContinuityAdmissionCode,
  continuityAdmissionCode,
} from './qualification/provider-request-continuity.mjs';
import { pollStagingReadiness } from './lib/staging-readiness-poll.mjs';
import { managedGateSignal } from './lib/managed-gate-command.mjs';
import { ciRetainedDiagnostic, collectCiRetainedDiagnostic } from './lib/ci-retained-diagnostics.mjs';
import { qualifyCiRetainedRecovery } from './lib/ci-retained-recovery.mjs';

test('packaged recovery retains its fifteen-minute limit without extending the normal actor deadline', () => {
  const input = ['binding.json', 'previous.json', 'candidate.json', '/results'];
  assert.equal(ciRetainedActorArguments(input).timeoutMs, 25 * 60000);
  assert.equal(ciRetainedActorArguments([...input, '--recovery-diagnostic']).timeoutMs, 15 * 60000);
  for (const invalid of [[], input.slice(1), [...input, '--longer'], [...input, '--recovery-diagnostic', 'extra']])
    assert.throws(() => ciRetainedActorArguments(invalid));
});

test('compact continuity traffic stays within its data budget for the whole lifecycle', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const intervalMs = 2000,
    lifecycleMs = 25 * 60000;
  let calls = 0;
  const traffic = startCiRetainedWorkflowTraffic(
    {
      async requestWorkflow() {
        calls++;
        return { outputs: {} };
      },
    },
    'https://synthetic.invalid',
  );
  const flush = async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
  };
  try {
    await flush();
    assert.equal(calls, 1);
    t.mock.timers.tick(intervalMs - 1);
    await flush();
    assert.equal(calls, 1, 'A fast server must not create an unbounded recording stream.');
    t.mock.timers.tick(1);
    await flush();
    assert.equal(calls, 2);
    for (let at = 2 * intervalMs; at <= lifecycleMs; at += intervalMs) {
      t.mock.timers.tick(intervalMs);
      await flush();
    }
    assert.equal(calls, 751, 'Traffic must keep running throughout the observation.');
    assert.equal(calls, CI_RETAINED_MAX_TRAFFIC_SAMPLES, 'The storage fixture must cover the actual request budget.');
    assert.equal(traffic.report.samples, calls);
    assert.deepEqual(traffic.report.failures, []);
  } finally {
    const stopped = traffic.stop();
    t.mock.timers.runAll();
    await stopped;
  }
});

test('inventory byte failures preserve only bounded counts in CI diagnostics', () => {
  for (const bytes of [2326834, 'private-value']) {
    const error = new Error(
      JSON.stringify({
        rivetStagingReaderError: 1,
        reader: 'backend',
        name: 'AssertionError',
        site: { line: 184, column: 7 },
        context: {
          stage: 'inventory-serialization',
          table: null,
          rows: 0,
          totalRows: 4299,
          objects: 1361,
          bytes,
          limitBytes: 'untrusted-limit',
          payload: 'private-payload',
        },
      }),
    );
    const diagnostic = ciRetainedDiagnostic(error, { items: [] }, { items: [] });
    assert.deepEqual(diagnostic.error.metadataReader.context, {
      stage: 'inventory-serialization',
      table: null,
      rows: 0,
      totalRows: 4299,
      objects: 1361,
      bytes: typeof bytes === 'number' ? bytes : null,
      limitBytes: 2 * 1024 * 1024,
    });
    assert.doesNotMatch(JSON.stringify(diagnostic), /private-|untrusted-limit/);
  }
});

test('the Kind exec transport forwards its output bound and cancellation to the owned command', async () => {
  const signal = new AbortController().signal;
  let received;
  const api = kindApi({
    binding: {
      cluster: 'rivet-managed-release',
      context: 'kind-rivet-managed-release',
      namespace: 'rivet-staging-ci-test',
    },
    config: { release: 'rivet' },
    kube: async (_args, options) => {
      received = options;
      return { stdout: 'bounded' };
    },
  });
  assert.equal(
    await api.exec('/api/v1/namespaces/rivet-staging-ci-test/pods/backend/exec', ['node', '-e', '0'], {
      container: 'backend',
      maxOutputBytes: 128,
      signal,
    }),
    'bounded',
  );
  assert.equal(received.maxOutputBytes, 128);
  assert.equal(received.signal, signal);
});

test('failed registry acquisition retains the attempted owner instead of the previous registry', async () => {
  const { candidate } = stagingReleasePair();
  for (const point of ['before-owner', 'after-owner', 'final-checkpoint']) {
    const objects = new Map();
    const prior = { previous: true };
    const failure = Error(`injected ${point}`);
    let sequence = 0;
    const gate = {
      binding: { namespace: 'rivet-staging-ci-abcdef123456', controlNamespace: 'control', clusterUid: 'cluster' },
      config: { release: 'rivet' },
      state: prior,
      api: {
        async json(method, resource, object) {
          if (method === 'GET') return structuredClone(objects.get(resource) ?? null);
          if (method === 'POST') {
            const app = object.metadata.name === gate.binding.namespace;
            if (app && point === 'before-owner') throw failure;
            const value = structuredClone({
              ...object,
              metadata: { ...object.metadata, uid: `uid-${++sequence}`, resourceVersion: '1' },
            });
            objects.set(`${resource}/${object.metadata.name}`, value);
            if (app && point === 'after-owner') throw failure;
            return structuredClone(value);
          }
          assert.equal(method, 'PUT');
          if (point === 'final-checkpoint' && JSON.parse(object.data.record).retainedApplication) throw failure;
          const value = structuredClone(object);
          value.metadata.resourceVersion = String(Number(value.metadata.resourceVersion) + 1);
          objects.set(resource, value);
          return structuredClone(value);
        },
      },
    };
    await assert.rejects(createCiRetainedRegistry(gate, candidate, candidate, 'pending'), (error) => error === failure);
    assert.notEqual(gate.state, prior);
    assert.equal(gate.state.operation.operationId.endsWith('-pending'), true);
    assert.equal(gate.operation, gate.state.operation);
    assert.equal((await gate.state.read()).record.acceptedWorkSettled, undefined);
    const writes = objects.size;
    if (point === 'final-checkpoint') {
      await assert.rejects(
        gate.state.change(() => {}),
        (error) => error === failure,
      );
      await assert.rejects(settleCiRetainedAcceptedWork(gate), (error) => error === failure);
      assert.equal(gate.state.acquisitionPending, true);
    } else {
      await settleCiRetainedAcceptedWork(gate);
      assert.equal(gate.state.acquisitionPending, false);
    }
    assert.equal(objects.size, writes, 'A failed acquisition never retries the owner write');
  }
});

test('shared upgrade settlement closes every producer even when one close fails synchronously', async () => {
  const upgrade = createCiRetainedUpgrade({}, {}, {});
  const closed = [];
  upgrade.probes.browser = {
    close() {
      closed.push('browser');
      throw Error('uncertain browser close');
    },
  };
  upgrade.probes.traffic = {
    stop: async () => {
      closed.push('traffic');
    },
  };
  upgrade.probes.web = {
    stop: async () => {
      closed.push('apps');
    },
  };
  upgrade.probes.handoff = {
    settle: async () => {
      closed.push('handoff');
    },
  };
  await assert.rejects(upgrade.settle(), /producer settlement is unconfirmed/);
  assert.deepEqual(closed.sort(), ['apps', 'browser', 'handoff', 'traffic']);
  await assert.rejects(upgrade.run());
  await assert.rejects(upgrade.run(), /must not be replayed/);
});

test('a paused browser resumes after changed frontends and before owner drain, exactly once', async () => {
  const pod = (uid, image) => ({
    metadata: { uid, labels: { 'app.kubernetes.io/component': 'web' } },
    spec: { containers: [{ name: 'web', image }] },
    status: { conditions: [{ type: 'Ready', status: 'True' }] },
  });
  const before = [pod('original', 'old')];
  const templates = [
    { kind: 'Service', metadata: before[0].metadata, spec: { ports: [] } },
    { kind: 'Deployment', metadata: before[0].metadata, spec: { template: { spec: pod('new', 'new').spec } } },
  ];
  let current = before,
    resumes = 0;
  const resume = createCiBrowserResume(
    { pods: async () => current },
    {
      resumeAfterFrontendReplacement: async (_before, options) => {
        assert.equal(current[0].metadata.uid, 'new');
        assert.equal(options.replacedProxy, false);
        resumes++;
      },
    },
    before,
    templates,
    async (_label, read) => {
      assert.equal(await read(), null, 'The original frontend does not satisfy replacement');
      current = [pod('new', 'new')];
      assert.ok(await read());
    },
    false,
  );
  // This is the existing rollout hook's contract: the execution owner cannot
  // finish its drain until the browser releases the paused accepted run.
  await Promise.all([resume(), resume()]);
  assert.equal(resumes, 1);
  await resume();
  assert.equal(resumes, 1, 'The post-rollout observation never sends another Resume');
});

test('unchanged frontends do not delay Resume, and a failed click is never repeated', async () => {
  let clicks = 0;
  const failure = Error('uncertain click');
  const resume = createCiBrowserResume(
    {},
    {
      resumeAfterFrontendReplacement: async () => {
        clicks++;
        throw failure;
      },
    },
    [],
    [],
    () => assert.fail('No frontend changed'),
    false,
  );
  for (let i = 0; i < 2; i++) await assert.rejects(resume(), (error) => error === failure);
  assert.equal(clicks, 1);
});

test('direct compact HTTP probes carry the same fixture authentication as retained API calls', () => {
  const gate = new CiRetainedKindGate({}, 'kubectl', 'helm');
  gate.secrets = { rivetKey: 'synthetic-test-key' };
  assert.deepEqual(gate.probeHeaders, { authorization: 'Bearer synthetic-test-key' });
  gate.uiCookie = 'synthetic-cookie';
  assert.deepEqual(gate.probeHeaders, {
    authorization: 'Bearer synthetic-test-key',
    cookie: 'synthetic-cookie',
  });
});

test('compact handoff admits its own short fixture while the hosted duration guard remains unchanged', async () => {
  const inputs = {
    input: {
      value: JSON.stringify({
        requestId: '12345678-1234-1234-1234-123456789012',
        delayMs: 60000,
        waitForProxyRetirement: true,
      }),
    },
  };
  const load = (name) => {
    if (name === 'node:fs') return { writeFileSync() {}, existsSync: () => true };
    if (name === 'node:perf_hooks') return { performance: { now: () => 0 } };
    if (name === 'node:timers/promises')
      return { setTimeout: () => assert.fail('Already released fixture must not wait') };
    assert.fail(name);
  };
  const execute = (code) =>
    new Function('inputs', 'require', 'process', code)(inputs, load, { env: { HOSTNAME: 'worker' } });
  assert.throws(() => execute(continuityAdmissionCode), /Invalid handoff probe/);
  const result = await execute(createContinuityAdmissionCode(60000));
  assert.equal(result.output.value, inputs.input.value);
  assert.equal(result.delay.value, 60000);
});

test(
  'an early HTTP rejection cancels handoff observation and never replays the request',
  { timeout: 5000 },
  async (t) => {
    let requests = 0,
      reads = 0;
    const server = createServer((request, response) => {
      requests++;
      request.resume();
      response.writeHead(403).end('denied');
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    });
    const gate = {
      config: { baseUrl: `http://127.0.0.1:${server.address().port}` },
      probeHeaders: {},
      requestWorkflow: async (_base, route) =>
        route.endsWith('/upload')
          ? { project: { relativePath: 'fixture', id: 'fixture' } }
          : { projectId: 'fixture', draftRevisionId: 'revision', publicationVersion: 'version' },
      pods: async () => [{ metadata: { name: 'worker', labels: { 'app.kubernetes.io/component': 'execution' } } }],
      kube: async () => {
        reads++;
        return { stdout: 'null' };
      },
    };
    const wait = (_name, check) =>
      pollStagingReadiness(check, {
        timeoutMs: 30000,
        intervalMs: 1000,
        signal: AbortSignal.any([managedGateSignal(), t.signal]),
        timeoutMessage: 'Marker must not hide an already rejected request',
      });
    const template = stringify({ data: { metadata: { mainGraphId: 'graph' }, graphs: { graph: {} } } });
    await assert.rejects(startCiHandoffProbe(gate, template, wait), (error) => error.haHandoffStatus === 403);
    const settledReads = reads;
    await new Promise(setImmediate);
    assert.equal(reads, settledReads, 'Read polling must stop with the rejected caller');
    assert.equal(requests, 1);
  },
);

test('Kind maintenance preserves native mutation guards and rejects broader targets before invoking kubectl', async () => {
  const calls = [];
  const invoke = async (args, options) => {
    calls.push({ args, options });
    return { exitCode: 0, stdout: '{}', stderr: '' };
  };
  const api = kindApi({
    binding: {
      namespace: 'rivet-staging-ci',
      controlNamespace: 'control',
      cluster: 'rivet-managed-release',
      context: 'kind-rivet-managed-release',
    },
    config: { release: 'rivet' },
    kube: invoke,
    kubectl: invoke,
  });
  const patch = [
    { op: 'test', path: '/metadata/uid', value: 'original' },
    { op: 'test', path: '/metadata/resourceVersion', value: 'version' },
    { op: 'replace', path: '/spec/replicas', value: 0 },
  ];
  const controller = '/apis/apps/v1/namespaces/rivet-staging-ci/deployments/rivet-autoscaler';
  await api.json('PATCH', controller, patch, 'application/json-patch+json');
  assert.deepEqual(JSON.parse(calls[0].args[5]), patch);
  const options = { kind: 'DeleteOptions', preconditions: { uid: 'original', resourceVersion: 'version' } };
  for (const resource of [
    '/api/v1/namespaces/rivet-staging-ci',
    '/api/v1/namespaces/control/configmaps/rivet-staging-ci',
    '/api/v1/namespaces/control/configmaps/ci-maintenance-lock',
  ]) {
    await api.json('DELETE', resource, options);
    assert.deepEqual(calls.at(-1).args, ['delete', '--raw', resource, '-f', '-']);
    assert.deepEqual(JSON.parse(calls.at(-1).options.input), options);
  }
  for (const [method, resource, body, type] of [
    ['PATCH', controller, patch.slice(1), 'application/json-patch+json'],
    ['PATCH', controller.replace('rivet-autoscaler', 'backend'), patch, 'application/json-patch+json'],
    ['DELETE', '/api/v1/namespaces/rivet-staging-ci'],
    ['DELETE', '/api/v1/namespaces/control/configmaps/unrelated', options],
    ['POST', '/api/v1/nodes', {}],
    ['DELETE', '/api/v1/namespaces/kube-system', options],
  ])
    await assert.rejects(api.json(method, resource, body, type));
  assert.equal(calls.length, 4, 'Rejected operations never reach Kubernetes');
});

test('the real-service maintenance probe refuses every non-Kind target before starting fixtures', async () => {
  await assert.rejects(
    qualifyCiRetainedRecovery(
      { binding: { cluster: 'production' } },
      () => assert.fail(),
      () => assert.fail(),
    ),
  );
});

test('recovery records the first failing boundary and does not start later fixture work', async () => {
  const failure = Error('fixture creation failed');
  const gate = {
    binding: { cluster: 'rivet-managed-release', context: 'kind-rivet-managed-release' },
    assertProofContext: async () => {},
    prepareRetainedFixture: async () => {
      throw failure;
    },
    exercisePersistence: () => assert.fail('Never continue after the failed boundary'),
  };
  await assert.rejects(
    qualifyCiRetainedRecovery(gate, async () => ({ settings: { projectId: 'kind-only' } })),
    (error) => error === failure,
  );
  assert.equal(gate.retainedRecoveryStep, 'create-fixtures');
});

test('serialized metadata errors report a safe reader location rather than a timeout word in command source', () => {
  const privateValue = 'private-reader-value';
  const error = Error(
    `Command failed: node -e AbortSignal.timeout(90000) ${privateValue}\n` +
      JSON.stringify({
        rivetStagingReaderError: 1,
        reader: 'backend',
        name: 'AssertionError',
        site: { line: 101, column: 9, privateValue },
        context: {
          stage: 'action-ownership',
          table: 'web_app_action_runs',
          rows: 2,
          totalRows: 9,
          objects: 0,
          privateValue,
        },
      }),
  );
  const report = ciRetainedDiagnostic(error, { items: [] }, { items: [] }, undefined, 'read-baseline');
  assert.equal(report.error.category, 'metadata-read');
  assert.deepEqual(report.error.metadataReader, {
    reader: 'backend',
    name: 'AssertionError',
    site: { line: 101, column: 9 },
    context: { stage: 'action-ownership', table: 'web_app_action_runs', rows: 2, totalRows: 9, objects: 0 },
  });
  assert.equal(report.recoveryStep, 'read-baseline');
  assert.ok(!JSON.stringify(report).includes(privateValue));
});

test('failed optional diagnostic reads retain the original safe error and recovery boundary', async () => {
  const failure = Object.assign(Error('private-output'), { code: 'RIVET_COMMAND_OUTPUT_LIMIT' });
  const gate = {
    config: { release: 'rivet' },
    retainedRecoveryStep: 'read-baseline',
    kube: async () => {
      gate.retainedRecoveryStep = 'later-state';
      throw Error('private-read-error');
    },
  };
  const report = await collectCiRetainedDiagnostic(gate, failure);
  assert.equal(report.unavailable, true);
  assert.equal(report.recoveryStep, 'read-baseline');
  assert.equal(report.error.category, 'output-limit');
  assert.ok(!JSON.stringify(report).includes('private'));
});

test('the compact lifecycle captures the inherited predecessor before starting browser or held traffic', async (t) => {
  for (const missingOrigin of [false, true])
    await t.test(missingOrigin ? 'missing origin stops admission' : 'acknowledged predecessor', async (t) => {
      const directory = await mkdtemp(path.join(os.tmpdir(), 'rivet-ci-provenance-'));
      t.after(async () => {
        assert.equal(path.dirname(await realpath(directory)), await realpath(os.tmpdir()));
        assert.ok(path.basename(directory).startsWith('rivet-ci-provenance-'));
        await rm(directory, { recursive: true, force: true });
      });
      const { previous, candidate } = stagingReleasePair();
      const objects = new Map();
      let sequence = 0;
      const gate = {
        binding: {
          namespace: 'rivet-staging-ci-abcdef123456',
          controlNamespace: 'control',
          clusterUid: 'cluster',
          nodeUids: ['node-uid'],
        },
        config: { release: 'rivet', artifactsDir: directory },
        assertProofContext: async () => {},
        kubectl: async (args) => ({
          stdout: JSON.stringify(
            args.includes('nodes')
              ? { items: [{ metadata: { name: 'node', uid: 'node-uid' } }] }
              : {
                  kind: 'NodeMetricsList',
                  items: [
                    {
                      metadata: { name: 'node' },
                      timestamp: new Date().toISOString(),
                      usage: { cpu: '1n', memory: '1Ki' },
                    },
                  ],
                },
          ),
        }),
        createNamespace: async () => {
          gate.namespaceUid = 'namespace-uid';
        },
        createRegistrySecret: async () => {},
        installDependencies: async () => {},
        initialRetainedValues: () => ({}),
        apply: async () => {},
        verifyRetainedInstallation: async () => {},
        api: {
          json: async (method, resource, object) => {
            if (method === 'GET') return structuredClone(objects.get(resource) ?? null);
            if (method === 'POST') {
              const key = `${resource}/${object.metadata.name}`;
              assert.ok(!objects.has(key));
              const created = structuredClone({
                ...object,
                metadata: { ...object.metadata, uid: `uid-${++sequence}`, resourceVersion: '1' },
              });
              objects.set(key, created);
              return structuredClone(created);
            }
            assert.equal(method, 'PUT');
            const current = objects.get(resource);
            assert.equal(current.metadata.uid, object.metadata.uid);
            assert.equal(current.metadata.resourceVersion, object.metadata.resourceVersion);
            const updated = structuredClone(object);
            updated.metadata.resourceVersion = String(Number(current.metadata.resourceVersion) + 1);
            objects.set(resource, updated);
            return structuredClone(updated);
          },
        },
      };
      await installCiRetainedBaseline(gate, previous);
      const seed = (await gate.state.read()).record;
      assert.equal(seed.dataProvenanceOrigin.namespaceUid, 'namespace-uid');
      assert.equal(seed.dataProvenanceOrigin.operationId, seed.operation.operationId);
      if (missingOrigin)
        await gate.state.change((r) => {
          delete r.dataProvenanceOrigin;
        });
      gate.prepareRetainedExecutionProfile = async () => {};
      gate.openProxy = async () => 'https://synthetic.invalid';
      gate.waitForDeveloperRoute = async () => {};
      gate.prepareRetainedFixture = async () => {};
      gate.exercisePersistence = async () => {
        await gate.state.change((r) => {
          r.fixtureCreations = [{ kind: 'project', requestId: 'create', receipt: { id: 'project' } }];
        });
        return { relativePath: 'project' };
      };
      gate.readStagingDataProvenance = async (state) => {
        const { record } = await state.read();
        return {
          protocol: 1,
          operationId: record.operation.operationId,
          namespaceUid: record.namespaceUid,
          tables: { workflows: [{ hash: 'a'.repeat(64), workflow_id: 'project', objects: [] }] },
          objects: [],
          webAssets: [],
        };
      };
      const stopAfterCapture = Error('stop before starting any browser or held traffic');
      gate.requestWorkflow = async () => {
        throw stopAfterCapture;
      };
      const phases = [];
      const upgrade = createCiRetainedUpgrade(gate, previous, candidate, {
        phase: (value) => phases.push(value),
        wait: async () => {},
      });
      await assert.rejects(upgrade.run(), (error) =>
        missingOrigin ? /no complete origin/.test(error.message) : error === stopAfterCapture,
      );
      const next = gate.state;
      assert.equal(next.settings.projectId, 'kind-only');
      const record = (await next.read()).record;
      assert.equal(record.namespaceUid, 'namespace-uid');
      assert.equal(record.retainedApplication.bootstrap, false);
      if (missingOrigin) {
        assert.equal(record.dataProvenanceOrigin, undefined);
        assert.equal(record.dataProvenance, undefined);
      } else {
        assert.deepEqual(record.dataProvenanceOrigin, seed.dataProvenanceOrigin);
        assert.equal(record.dataProvenance.baseline.file, 'staging-data-baseline.json');
        assert.equal(
          JSON.parse(await readFile(path.join(directory, record.dataProvenance.baseline.file), 'utf8')).operationId,
          record.operation.operationId,
        );
      }
      assert.equal(phases.at(-1), 'capture-predecessor-data');
      assert.equal(upgrade.probes.browser, undefined);
      assert.equal(upgrade.probes.handoff, undefined);
      await assert.rejects(upgrade.run(), /must not be replayed/);
    });
});

test('the actual Kind fixture supplies the compact chart topology before any application is installed', async () => {
  const config = parse(await readFile(new URL('./kind-managed-release-cluster.yaml', import.meta.url), 'utf8'));
  const items = config.nodes.map((node, index) => ({
    metadata: {
      name: `rivet-managed-release-${index}`,
      uid: String(index),
      labels: {
        ...node.labels,
        ...(node.role === 'control-plane' ? { 'node-role.kubernetes.io/control-plane': '' } : {}),
      },
    },
  }));
  const binding = {
    cluster: 'rivet-managed-release',
    clusterUid: 'cluster',
    nodeUids: items.map((n) => n.metadata.uid),
  };
  const get = async (path) =>
    path === '/api/v1/namespaces/kube-system' ? { metadata: { uid: 'cluster' } } : { kind: 'NodeList', items };
  await assertCiKindOwner(binding, get);
  delete items[1].metadata.labels['topology.kubernetes.io/zone'];
  await assert.rejects(assertCiKindOwner(binding, get), /topology domains/);
});

test('the compact fixture installs pinned real metrics and waits for every owned node before the autoscaler', async () => {
  const nodes = ['control-plane', 'worker', 'worker2', 'worker3'].map((name, i) => ({
    metadata: { name: `rivet-managed-release-${name}`, uid: String(i) },
  }));
  const fresh = nodes.map((n) => ({
    metadata: { name: n.metadata.name },
    timestamp: new Date().toISOString(),
    usage: { cpu: '1n', memory: '1Ki' },
  }));
  let metrics = [];
  const commands = [];
  const gate = {
    binding: { nodeUids: nodes.map((n) => n.metadata.uid) },
    assertProofContext: async () => commands.push('verified-owner'),
    kubectl: async (args, options) => {
      assert.equal(commands[0], 'verified-owner');
      commands.push(args);
      if (args[0] === 'create') {
        const objects = parseAllDocuments(options.input).map((d) => d.toJS());
        assert.equal(objects.length, 9);
        const container = objects.find((o) => o.kind === 'Deployment').spec.template.spec.containers[0];
        assert.equal(
          container.image,
          'registry.k8s.io/metrics-server/metrics-server:v0.9.1@sha256:9b0ba1926e1d3089673f45461c3c1416109dea33b3ba3434048defd380df329b',
        );
        assert.ok(container.args.includes('--kubelet-insecure-tls'));
      }
      return {
        stdout: JSON.stringify(
          args.includes('/apis/metrics.k8s.io/v1beta1/nodes')
            ? { kind: 'NodeMetricsList', items: metrics }
            : { kind: 'NodeList', items: nodes },
        ),
      };
    },
  };
  await installCiKindMetrics(gate, async (_label, check) => {
    for (const incomplete of [[], fresh.slice(1), fresh.map((m) => ({ ...m, timestamp: '2000-01-01' }))]) {
      metrics = incomplete;
      assert.equal(await check(), false);
    }
    metrics = fresh;
    assert.ok(await check());
    metrics = [...fresh, { ...fresh[0], metadata: { name: 'foreign' } }];
    await assert.rejects(check(), /foreign Kind node/);
  });
  commands.length = 0;
  gate.assertProofContext = async () => {
    throw Error('foreign owner');
  };
  await assert.rejects(
    installCiKindMetrics(gate, () => assert.fail('must not wait')),
    /foreign owner/,
  );
  assert.deepEqual(commands, []);
});

test('a failed install preserves bounded actionable state without credentials or raw Kubernetes messages', async () => {
  const privateValue = 'private-token-do-not-log';
  const error = Error('context deadline exceeded: ' + privateValue);
  error.stack = `Error: ${privateValue}\n at check (file:///app/deploy/studio-server/scripts/ci-retained-lifecycle.mjs:375:11)`;
  error.haBrowserStartup = {
    stage: 'authentication',
    elapsedMs: 12,
    authentication: { status: 401, cookie: false, key: privateValue },
    controls: { login: true, secret: privateValue },
    url: privateValue,
  };
  error.haBrowserObservation = { bound: true, started: false, sentRuns: 1, sentResumes: 0, capability: privateValue };
  error.haBrowserAction = {
    step: 'start-post-save-run',
    controls: { present: true, enabled: false, busy: true, projectMenu: true, outerDialogs: 1, secret: privateValue },
  };
  const resources = {
    items: [
      {
        kind: 'Pod',
        metadata: { name: 'backend', generation: 1 },
        status: {
          phase: 'Pending',
          containerStatuses: [
            {
              name: 'backend',
              restartCount: 2,
              state: { waiting: { reason: 'CrashLoopBackOff', message: privateValue } },
            },
          ],
        },
      },
    ],
  };
  const events = {
    items: [
      {
        reason: 'FailedScheduling',
        involvedObject: { kind: 'Pod', name: 'backend' },
        message: `Insufficient memory, credentials ${privateValue}`,
      },
    ],
  };
  const report = ciRetainedDiagnostic(error, resources, events);
  assert.deepEqual(report.browserStartup, {
    stage: 'authentication',
    elapsedMs: 12,
    status: 401,
    cookie: false,
    controls: { login: true, recordings: false, statistics: false, unavailable: false },
  });
  assert.deepEqual(
    ciRetainedDiagnostic(new AggregateError([error], 'cleanup', { cause: error }), resources, events).browserStartup,
    report.browserStartup,
  );
  const observerError = Error('observer registration failed');
  observerError.haBrowserStartup = { ...error.haBrowserStartup, stage: 'observers' };
  assert.equal(ciRetainedDiagnostic(observerError, resources, events).browserStartup.stage, 'observers');
  assert.equal(report.browserAction.step, 'start-post-save-run');
  assert.equal(report.browserAction.controls.busy, true);
  assert.equal(report.browserAction.controls.enabled, false);
  assert.equal(report.browserAction.controls.projectMenu, true);
  assert.equal(report.browserAction.controls.outerDialogs, 1);
  assert.equal(report.error.category, 'deadline');
  assert.equal(report.browser.bound, true);
  assert.equal(report.browser.started, false);
  assert.equal(report.browser.sentRuns, 1);
  assert.deepEqual(report.error.sites, [
    { file: 'deploy/studio-server/scripts/ci-retained-lifecycle.mjs', line: 375, column: 11 },
  ]);
  const browserError = Error('private selector and body');
  browserError.stack =
    'TimeoutError: private selector and body\n at startHaBrowserProbe (/app/deploy/studio-server/scripts/lib/ha-browser-probe.mjs:412:18)';
  assert.deepEqual(ciRetainedDiagnostic(browserError, resources, events).error.sites, [
    { file: 'deploy/studio-server/scripts/lib/ha-browser-probe.mjs', line: 412, column: 18 },
  ]);
  browserError.stack = `Error: ${privateValue}\n at focused (${new URL('./ci-retained-focused.mjs', import.meta.url)}:73:5)`;
  const hostSites = ciRetainedDiagnostic(browserError, resources, events).error.sites;
  assert.deepEqual(hostSites, [{ file: 'deploy/studio-server/scripts/ci-retained-focused.mjs', line: 73, column: 5 }]);
  assert.ok(!JSON.stringify(hostSites).includes(privateValue));
  assert.equal(
    ciRetainedDiagnostic(Error('execution error at validate-values.yaml:886'), resources, events).error.category,
    'chart-validation',
  );
  assert.equal(report.resources[0].containers[0].waiting, 'CrashLoopBackOff');
  assert.deepEqual(report.warnings[0].causes, ['insufficient-memory']);
  assert.ok(!JSON.stringify(report).includes(privateValue));
  const observed = ciRetainedDiagnostic(error, resources, events, {
    phase: 'complete',
    waitingFor: 'journal',
    policyMatches: false,
    sampleCurrent: true,
    minimum: 1,
    secret: privateValue,
  });
  assert.equal(observed.retainedProfile.policyMatches, false);
  assert.equal(observed.retainedProfile.sampleCurrent, true);
  assert.ok(!JSON.stringify(observed).includes(privateValue));
  assert.throws(() => ciRetainedDiagnostic(error, { ...resources, metadata: { continue: 'next' } }, events));
  const calls = [];
  const collected = await collectCiRetainedDiagnostic(
    {
      config: { release: 'rivet' },
      kube: async (args) => {
        calls.push(args);
        return { stdout: JSON.stringify(args.includes('events') ? events : resources) };
      },
    },
    error,
  );
  assert.deepEqual(collected, report);
  assert.ok(calls.every((args) => args[0] === 'get' && args.includes('--request-timeout=10s')));
  const unavailable = await collectCiRetainedDiagnostic(
    {
      config: { release: 'rivet' },
      kube: async () => {
        throw Error(privateValue);
      },
    },
    error,
  );
  assert.equal(unavailable.unavailable, true);
  assert.deepEqual(unavailable.error, report.error);
});

test('compact disposable fixture renders the real retained policy and tools without a GKE target', async () => {
  const { previous, candidate } = stagingReleasePair();
  const gate = new CiRetainedKindGate(
    {
      context: 'kind-rivet-managed-release',
      namespace: 'rivet-staging-ci-abcdef123456',
      release: 'rivet',
      images: previous.images,
      previousManifest: previous,
      candidateManifest: candidate,
      managedWorkflowSchema: previous.database.managedWorkflowSchema,
      runtimeQualificationPurpose: 'ordinary-upgrade',
      runtimeEdgeProfile: 'compact',
      runtimeAutoscalerPolicy: autoscalerPolicy({ minReplicas: 2, maxReplicas: 3 }),
      registry: { secretName: 'registry' },
      imagePullPolicy: 'IfNotPresent',
      artifactsDir: 'artifacts/ci-retained-test',
    },
    'kubectl',
    'helm',
  );
  gate.namespaceUid = 'real-api-assigned-in-integration';
  const values = gate.values();
  assert.equal(values.replicaCount.proxy, 1);
  assert.equal(values.ha.controlPlane.mode, 'singleton');
  assert.equal(values.resources.execution.requests.memory, '1Gi');
  assert.equal(values.publishedExecutionAdmission.maxActiveRunsPerPod, 4);
  assert.equal(values.autoscaling.executionController.enabled, true);
  assert.equal(values.availability.gkeGateway, true);
  assert.notEqual(values.release.production.manifestDigest, previous.images.api.digest);
});

test('Kind admission rejects ambient, external, executable credentials and a changed API owner', async () => {
  const binding = {
    protocol: 1,
    cluster: 'rivet-managed-release',
    context: 'kind-rivet-managed-release',
    clusterUid: 'original',
    namespace: 'rivet-staging-ci-abcdef123456',
    controlNamespace: 'rivet-staging-ci-abcdef123456-owner',
    nodeUids: ['1', '2', '3', '4'],
    ca: 'owned-ca',
  };
  const config = {
    'current-context': binding.context,
    clusters: [
      {
        name: binding.context,
        cluster: {
          server: 'https://rivet-managed-release-control-plane:6443',
          'certificate-authority-data': 'owned-ca',
        },
      },
    ],
    contexts: [{ name: binding.context, context: { cluster: binding.context, user: 'owner' } }],
    users: [{ name: 'owner', user: { 'client-certificate-data': 'cert', 'client-key-data': 'key' } }],
  };
  assertCiKindConfig(stringify(config), binding);
  const host = structuredClone(config);
  const loopbackServer = 'https://127.0.0.1:54321';
  host.clusters[0].cluster.server = loopbackServer;
  // Host diagnostics cannot silently broaden the published actor's admission.
  assert.throws(() => assertCiKindConfig(stringify(host), binding));
  assertCiKindConfig(stringify(host), binding, { loopbackServer });
  for (const server of ['https://127.0.0.1:54322', 'https://example.test:54321'])
    assert.throws(() => assertCiKindConfig(stringify(host), binding, { loopbackServer: server }));
  assert.throws(() => assertCiKindConfig(stringify(host), { ...binding, ca: 'changed-ca' }, { loopbackServer }));
  for (const mutate of [
    (x) => {
      x['current-context'] = 'production';
    },
    (x) => {
      x.clusters[0].cluster.server = 'https://example.test';
    },
    (x) => {
      x.clusters[0].cluster['insecure-skip-tls-verify'] = true;
    },
    (x) => {
      x.users[0].user.exec = { command: 'gcloud' };
    },
    (x) => {
      x.clusters.push(x.clusters[0]);
    },
  ]) {
    const x = structuredClone(config);
    mutate(x);
    assert.throws(() => assertCiKindConfig(stringify(x), binding));
  }
  const get = async (p) =>
    p.endsWith('kube-system')
      ? { metadata: { uid: 'original' } }
      : {
          kind: 'NodeList',
          items: binding.nodeUids.map((uid, index) => ({
            metadata: {
              uid,
              name: 'rivet-managed-release-' + uid,
              labels: {
                'topology.kubernetes.io/zone': `rivet-ci-zone-${['a', 'a', 'b', 'c'][index]}`,
                ...(index === 0 ? { 'node-role.kubernetes.io/control-plane': '' } : {}),
              },
            },
          })),
        };
  await assertCiKindOwner(binding, get);
  await assert.rejects(assertCiKindOwner({ ...binding, clusterUid: 'replacement' }, get));
  await assert.rejects(assertCiKindOwner({ ...binding, nodeUids: ['1', '2', '3', 'other'] }, get));
});

test('a tooling proof cannot be borrowed from another publication, image pair or incomplete cleanup', () => {
  const { candidate } = stagingReleasePair();
  const publication = {
    protocol: 1,
    validationContract: CI_RETAINED_CONTRACT,
    sourceSha: 'b'.repeat(40),
    runId: '123',
    runAttempt: 1,
    actor: { image: 'ghcr.io/valerypopoff/rivet2.0-studio-server/qualification@sha256:' + 'c'.repeat(64) },
  };
  const binding = ciRetainedBinding(publication, candidate);
  assert.throws(() => ciRetainedBinding({ ...publication, protocol: 'ci-local-actor-pilot-v1' }, candidate));
  const valid = ciValidationFixture(publication, candidate);
  assertCiRetainedValidation(valid, publication, candidate);
  for (const mutate of [
    (r) => {
      delete r.recovery.writerSettlement;
    },
    (r) => {
      r.recovery.writerSettlement.namespaceUid = 'another-namespace';
    },
    (r) => {
      r.recovery.writerSettlement.owners = [];
    },
    (r) => {
      r.recovery.writerSettlement.snapshotHash = 'invalid';
    },
    (r) => {
      r.contract = 'retained-lifecycle-v1';
    },
  ]) {
    const incomplete = structuredClone(valid);
    mutate(incomplete.scenario);
    assert.throws(() => assertCiRetainedValidation(incomplete, publication, candidate));
  }
  const legacy = structuredClone(valid);
  delete legacy.scenario.browser.postSaveRun;
  assertCiRetainedValidation(legacy, publication, candidate);
  for (const change of [
    (r) => {
      r.cleanup.retainedLifecycle.settled = false;
    },
    (r) => {
      r.scenario.browser.acceptedRun.sentResumes = 0;
    },
    (r) => {
      r.scenario.browser.acceptedRun.sentRuns = 2;
    },
    (r) => {
      r.scenario.browser.postSaveRun.requestId = r.scenario.browser.acceptedRun.requestId;
    },
    (r) => {
      r.scenario.toolchain.server = 'v1.32.2';
    },
    (r) => {
      r.scenario.fixture.executionTest = 1;
    },
    (r) => {
      r.actorExitCode = 137;
    },
    (r) => {
      r.scenario.runtime.playwright = '1.53.0';
    },
    (r) => {
      r.scenario.runtime.node = 'v22.0.0';
    },
    (r) => {
      r.scenario.recovery.deleteRequests = 2;
    },
    (r) => {
      r.scenario.recovery.physicalAbsenceVerified = false;
    },
  ]) {
    const altered = structuredClone(valid);
    change(altered);
    assert.throws(() => assertCiRetainedValidation(altered, publication, candidate));
  }
  assert.throws(() =>
    assertCiRetainedValidation(
      {
        protocol: 1,
        binding,
        outcome: 'passed',
        scenario: {
          contract: CI_RETAINED_CONTRACT,
          outcome: 'passed',
          hostedQualification: false,
          candidateManifestDigest: binding.applicationManifestDigest,
        },
      },
      publication,
      candidate,
    ),
  );
  for (const mutate of [
    (p) => p.runAttempt++,
    (p) => {
      p.sourceSha = 'a'.repeat(40);
    },
    (p) => {
      p.actor.image = p.actor.image.replace(/c/g, 'a');
    },
  ]) {
    const changed = structuredClone(publication);
    mutate(changed);
    assert.throws(() => assertCiRetainedValidation({ protocol: 1, binding }, changed, candidate));
  }
  assert.throws(() => ciRetainedBinding({ ...publication, validationContract: undefined }, candidate));
});

test('caller handoff waits for a ready candidate and observed retirement, not completion of the old proxy', () => {
  const old = { metadata: { uid: 'old', labels: { 'app.kubernetes.io/component': 'proxy' } } };
  const template = { spec: { containers: [{ name: 'proxy', image: 'new' }] } };
  const next = {
    metadata: { uid: 'new', labels: old.metadata.labels },
    spec: template.spec,
    status: { conditions: [{ type: 'Ready', status: 'True' }] },
  };
  assert.equal(ciProxyRetirement([old], [old, next], template), null);
  const retiring = structuredClone(old);
  retiring.metadata.deletionTimestamp = '2026-12-06T00:00:00Z';
  assert.deepEqual(ciProxyRetirement([old], [retiring, next], template), { retiringUid: 'old', replacementUid: 'new' });
  next.status.conditions[0].status = 'False';
  assert.equal(ciProxyRetirement([old], [retiring, next], template), null);
});

test('a web-only update can finish without inventing an execution retirement', () => {
  const template = {
    kind: 'Deployment',
    metadata: { labels: { 'app.kubernetes.io/component': 'web' } },
    spec: { template: { spec: { containers: [{ name: 'web', image: 'new' }] } } },
  };
  const old = {
    metadata: { uid: 'old-web', labels: template.metadata.labels },
    spec: { containers: [{ name: 'web', image: 'old' }] },
  };
  const next = {
    metadata: { uid: 'new-web', labels: template.metadata.labels },
    spec: template.spec.template.spec,
    status: { conditions: [{ type: 'Ready', status: 'True' }] },
  };
  assert.equal(ciCompletedUpdate([old], [old, next], [template]), null);
  assert.deepEqual(ciCompletedUpdate([old], [next], [template]), { changedRoles: ['web'] });
  assert.equal(ciCompletedUpdate([next], [next], [template]), null);
});
