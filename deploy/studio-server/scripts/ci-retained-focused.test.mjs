import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {
  runCiRetainedFocused,
  primeCiRetainedRecovery,
  finishCiRetainedFocused,
  createCiRetiredObjectWitness,
} from './ci-retained-focused.mjs';
import { transitionRetainedExecutionProfile } from './lib/retained-execution-profile.mjs';
import { autoscalerPolicy } from './lib/execution-autoscaler.mjs';
import { prepareCiIdleTransition, finishCiRetainedIdle } from './lib/ci-retained-idle.mjs';
import { prepareFocusedRetained } from '../../../scripts/ci/prepare-focused-retained.mjs';
import { createCiRetainedGate } from './ci-retained-lifecycle.mjs';
import { focusedInputBinding, assertFocusedInputs } from './lib/ci-retained-evidence.mjs';
import { stagingReleasePair } from './test-fixtures/release-pair.mjs';
import { qualificationHash } from './lib/runtime-qualification-execution.mjs';
import { parse, stringify } from 'yaml';
import { spawnSync } from 'node:child_process';

// test-style: fixture-read: Read only this test's generated cleanup receipts, never implementation source.

test('the focused source entry loads without built workspace packages', () => {
  const packages = new URL('../../../packages/', import.meta.url).href;
  const guard = `import { registerHooks } from 'node:module';
    registerHooks({ resolve(specifier, context, nextResolve) {
      const resolved = nextResolve(specifier, context);
      if (resolved.url.startsWith(${JSON.stringify(packages)}) && resolved.url.includes('/dist/'))
        throw Error('Source-only entry imported a built workspace package: ' + resolved.url);
      return resolved;
    } });`;
  const result = spawnSync(
    process.execPath,
    [
      '--import',
      'data:text/javascript,' + encodeURIComponent(guard),
      '--input-type=module',
      '--eval',
      `await import(${JSON.stringify(new URL('./ci-retained-focused.mjs', import.meta.url).href)});`,
    ],
    { encoding: 'utf8', timeout: 10000, maxBuffer: 128 * 1024, windowsHide: true },
  );
  assert.equal(result.status, 0, result.stderr);
});

function recoveryPrimeFixture(fault) {
  const calls = [];
  let folder = true;
  const profile = { minReplicas: 1, maxActiveRunsPerPod: 4, requests: { cpu: '500m', memory: '1Gi' } };
  const baseValues = () => ({
    ha: {},
    replicaCount: { execution: 2 },
    workflowSchema: {},
    resources: { execution: { requests: profile.requests } },
    publishedExecutionAdmission: { mode: 'enforce', maxActiveRunsPerPod: 4 },
    autoscaling: { execution: { minReplicas: 2 }, executionController: { enabled: true } },
  });
  let values = baseValues();
  const record = {
    namespace: 'rivet-staging-ci-prime',
    namespaceUid: 'namespace',
    release: 'rivet',
    retainedApplication: { uid: 'application' },
    creationNonce: 'nonce',
    fixtureCreations: [],
  };
  const operation = {
    operationId: 'prime',
    candidate: stagingReleasePair().candidate,
    stagingExecutionProfile: profile,
    policy: autoscalerPolicy({ minReplicas: 2, maxReplicas: 3 }),
  };
  const application = { phase: 'owned', owner: 'prime' };
  record.operation = operation;
  record.retainedDataHistory = {
    protocol: 1,
    namespaceUid: 'namespace',
    applicationUid: 'application',
    applicationNonce: 'nonce',
    capturedByOperationId: operation.operationId,
    rows: {},
    objects: [],
  };
  record.retainedDataHistorySeal = qualificationHash(record.retainedDataHistory);
  const backend = { metadata: { name: 'backend' }, spec: { selector: { matchLabels: { component: 'backend' } } } };
  const pdb = {
    apiVersion: 'policy/v1',
    kind: 'PodDisruptionBudget',
    metadata: {
      name: 'backend',
      namespace: record.namespace,
      uid: 'budget',
      resourceVersion: '1',
      generation: 1,
      annotations: { 'meta.helm.sh/release-name': 'rivet', 'meta.helm.sh/release-namespace': record.namespace },
    },
    spec: { maxUnavailable: 1, selector: backend.spec.selector },
    status: { observedGeneration: 1, disruptionsAllowed: 0, expectedPods: 1 },
  };
  const pod = {
    metadata: {
      uid: 'pod',
      name: 'backend',
      labels: { 'app.kubernetes.io/component': 'backend' },
      ownerReferences: [{ controller: true, uid: 'controller', name: 'backend' }],
    },
    spec: { containers: [{ name: 'backend' }] },
    status: {
      phase: 'Running',
      containerStatuses: [{ name: 'backend', containerID: 'container', state: { running: {} } }],
    },
  };
  const state = {
    operation,
    read: async () => ({ record }),
    change: async (fn) => fn(record),
    namespace: async () => ({ metadata: { uid: 'namespace' } }),
    application: {
      owned: async () => {
        assert.equal(application.phase, 'owned');
        return { record: application };
      },
      read: async () => ({ object: { metadata: { uid: 'application' } }, record: application }),
      finish: async (receipt) => {
        Object.assign(application, { phase: 'idle', lastOperationId: operation.operationId, lastReceipt: receipt });
        delete application.owner;
        return { ...receipt, namespaceUid: 'namespace', phase: 'idle' };
      },
    },
    api: {
      json: async (_method, resource) => ({
        items: resource.includes('/pods')
          ? [pod]
          : resource.includes('/statefulsets')
            ? [{ metadata: { uid: 'controller', name: 'backend' } }]
            : [],
      }),
      exec: async () => 'rivet_published_execution_active_runs 0\n',
    },
  };
  const gate = {
    state,
    operation,
    binding: { cluster: 'rivet-managed-release' },
    namespaceUid: 'namespace',
    config: { namespace: record.namespace, release: 'rivet' },
    assertProofContext: async () => {},
    prepareRetainedExecutionProfile: async () => {
      calls.push('capacity');
    },
    verifyRetainedInstallation: async () => structuredClone(values),
    retainedExecutionPool: async () => ({
      uid: 'execution',
      name: 'execution',
      backend,
      versions: { execution: '1' },
      frontends: { proxy: 1 },
      replicas: 2,
    }),
    values: baseValues,
    kube: async (args) => {
      if (args[0] === 'get') return { stdout: JSON.stringify(pdb) };
      assert.equal(args[0], 'patch');
      const patches = JSON.parse(args.at(-1));
      assert.equal(patches[0].value, pdb.metadata.uid);
      assert.equal(patches[1].value, pdb.metadata.resourceVersion);
      for (const patch of patches.slice(2)) {
        if (patch.path === '/spec/maxUnavailable') pdb.spec.maxUnavailable = patch.value;
        else if (patch.op === 'add') pdb.metadata.annotations['rivet.io/backend-upgrade'] = patch.value;
        else if (patch.op === 'remove') delete pdb.metadata.annotations['rivet.io/backend-upgrade'];
      }
      pdb.metadata.resourceVersion = String(Number(pdb.metadata.resourceVersion) + 1);
      pdb.metadata.generation++;
      pdb.status.observedGeneration = pdb.metadata.generation;
      calls.push(pdb.spec.maxUnavailable === 0 ? 'hold-budget' : 'release-budget');
      if (fault === 'replacement' && pdb.spec.maxUnavailable === 1) pdb.metadata.uid = 'replaced';
      return { exitCode: 0 };
    },
    apply: async (next, name) => {
      calls.push(name === 'retained-execution-idle.json' ? 'idle-apply' : 'guarded-apply');
      values = structuredClone(next);
      if (fault === 'missing') values.ha.rolloutResourceVersions = {};
      if (fault === 'conflict') values.ha.rolloutResourceVersions['restored-pdb/backend'] = 'conflict';
      if (fault === 'apply') throw Error('guarded apply failed');
    },
    openProxy: async () => {
      calls.push('open-edge');
      return 'http://127.0.0.1';
    },
    waitForDeveloperRoute: async () => {},
    prepareRetainedFixture: async () => {
      calls.push('fixture');
      record.fixtureFolder = { relativePath: 'prime', namespaceId: 'folder' };
    },
    exercisePersistence: async () => {
      calls.push('use-fixture');
    },
    requestWorkflow: async (_base, route, options) => {
      if (options?.method === 'POST') {
        assert.equal(route, '/api/workflows/namespace/mutate');
        folder = false;
        calls.push('delete-fixture');
        return {};
      }
      return { folders: folder ? [{ ...record.fixtureFolder, projects: [], folders: [] }] : [] };
    },
    idleRetainedExecutionProfile: async () => {
      await transitionRetainedExecutionProfile(gate, { idle: true });
      calls.push('idle');
    },
    waitRetainedExecutionProfile: async ({ idle, minimum }) => {
      assert.equal(idle, true);
      assert.equal(minimum, 1);
    },
  };
  return { gate, calls, record, pdb, wait: async (_label, check) => assert.ok(await check()) };
}

test('the actual recovery prime carries the guarded budget through fixture use into verified idle', async () => {
  const f = recoveryPrimeFixture();
  const receipt = await primeCiRetainedRecovery(f.gate, f.gate.operation.candidate, f.wait, () => {}, {
    exerciseRetirement: async () => ({ keys: [], report: { objects: 0 } }),
  });
  assert.deepEqual(f.calls, [
    'capacity',
    'hold-budget',
    'guarded-apply',
    'release-budget',
    'open-edge',
    'fixture',
    'use-fixture',
    'delete-fixture',
    'idle-apply',
    'idle',
  ]);
  assert.equal(receipt.retainedApplication.phase, 'idle');
  assert.equal(f.pdb.spec.maxUnavailable, 1);
  assert.equal(f.pdb.metadata.annotations['rivet.io/backend-upgrade'], undefined);
  assert.equal(f.record.cleanupVerified, true);
});

test('the recovery prime rejects missing, conflicting or replaced guards and never passes failed setup', async () => {
  for (const fault of ['missing', 'conflict', 'replacement', 'apply']) {
    const f = recoveryPrimeFixture(fault);
    await assert.rejects(primeCiRetainedRecovery(f.gate, f.gate.operation.candidate, f.wait));
    assert.ok(!f.calls.includes('idle'));
    assert.notEqual(f.record.cleanupVerified, true);
    if (fault === 'apply') assert.ok(!f.calls.includes('open-edge'));
  }
});

test('the focused retirement witness requires a real rejected save and independent unreferenced-object observation without replay', async () => {
  const project = parse(
    await fs.readFile(new URL('./fixtures/managed-release-gate.rivet-project', import.meta.url), 'utf8'),
  );
  project.data.metadata.id = '11111111-1111-4111-8111-111111111111';
  const relativePath = 'first/Test.rivet-project';
  const key = `workflows/${project.data.metadata.id}/revisions/22222222-2222-4222-8222-222222222222/project.rivet-project`;
  const oldRevision = '33333333-3333-4333-8333-333333333333';
  const newRevision = '44444444-4444-4444-8444-444444444444';
  for (const mode of [
    'pass',
    'missing-object',
    'unexpected-success',
    'lost-response',
    'wrong-save-id',
    'changed-on-rejection',
    'other-project',
    'wrong-version',
    'invalid-yaml',
  ]) {
    const record = {
      operation: { operationId: 'first' },
      namespaceUid: 'namespace',
      fixtureFolder: { relativePath: 'first', namespaceId: 'folder' },
      fixtureCreations: [
        { kind: 'project', requestId: 'create', receipt: { id: project.data.metadata.id, relativePath } },
      ],
    };
    let reads = 0,
      saves = 0,
      sends = 0;
    let currentContents = stringify(project),
      currentRevision = oldRevision;
    if (mode === 'wrong-version') currentContents = stringify({ ...project, version: 5 });
    if (mode === 'invalid-yaml') currentContents = 'data: [broken';
    const gate = {
      config: { baseUrl: 'http://127.0.0.1:1234' },
      probeHeaders: { authorization: 'fixture-only' },
      state: { read: async () => ({ record }) },
      requestWorkflow: async (_base, route, options) => {
        const body = JSON.parse(options.body);
        assert.equal(body.path, '/managed/workflows/' + relativePath);
        if (route === '/api/projects/load')
          return { contents: currentContents, datasetsContents: null, revisionId: currentRevision };
        assert.equal(route, '/api/projects/save');
        saves++;
        assert.equal(body.expectedRevisionId, oldRevision);
        const expected = structuredClone(project);
        expected.data.metadata.description = 'CI retired-object baseline';
        assert.deepEqual(parse(body.contents), expected, 'The witness must preserve all other project data');
        currentContents = body.contents;
        currentRevision = newRevision;
        return {
          revisionId: newRevision,
          path: body.path,
          project: { id: mode === 'wrong-save-id' ? oldRevision : project.data.metadata.id },
        };
      },
    };
    const promise = createCiRetiredObjectWitness(
      gate,
      { relativePath },
      {
        readData: async () => ({
          protocol: 1,
          operationId: 'first',
          namespaceUid: 'namespace',
          objects: [],
          tables: {
            workflows: [
              { hash: 'a'.repeat(64), workflow_id: project.data.metadata.id, relative_path: relativePath, objects: [] },
            ],
            managed_object_deletion_outbox:
              reads++ && mode !== 'missing-object'
                ? [
                    {
                      hash: 'b'.repeat(64),
                      objects: [mode === 'other-project' ? key.replace(project.data.metadata.id, oldRevision) : key],
                      domain: 'workflow-precommit-blob-cleanup',
                      status: 'pending',
                    },
                  ]
                : [],
          },
        }),
        fetchImpl: async (_url, options) => {
          sends++;
          assert.equal(options.redirect, 'manual');
          assert.equal(options.headers.authorization, 'fixture-only');
          assert.equal(JSON.parse(options.body).expectedRevisionId, oldRevision);
          const expected = structuredClone(project);
          expected.data.metadata.description = 'CI rejected stale-save object';
          assert.deepEqual(parse(JSON.parse(options.body).contents), expected);
          if (mode === 'lost-response') throw Error('Uncertain reply');
          if (mode === 'changed-on-rejection') currentContents = JSON.parse(options.body).contents;
          return {
            status: mode === 'unexpected-success' ? 200 : 409,
            json: async () => ({ error: 'Project has changed since it was opened.' }),
          };
        },
      },
    );
    if (mode === 'pass') {
      const result = await promise;
      assert.deepEqual(result.keys, [key]);
      assert.equal(result.report.objects, 1);
      assert.ok(!JSON.stringify(result.report).includes(key));
    } else await assert.rejects(promise);
    const rejectedFormat = ['wrong-version', 'invalid-yaml'].includes(mode);
    assert.equal(saves, rejectedFormat ? 0 : 1);
    assert.equal(sends, rejectedFormat || mode === 'wrong-save-id' ? 0 : 1);
  }
});

test('the focused finalizer preserves work and cleanup failures with the frozen identity and still closes every layer', async () => {
  for (const mode of ['work', 'cleanup', 'both', 'artifact']) {
    const work = Error('private-work-detail');
    const cleanup = Error('private-cleanup-detail');
    const files = new Map();
    const calls = [];
    const evidence = {
      toolingSource: 'a'.repeat(40),
      applicationRunId: '123',
      candidateManifestDigest: 'sha256:' + 'b'.repeat(64),
    };
    const input = { binding: { clusterUid: 'cluster', namespace: 'rivet-staging-ci' }, evidence };
    const gate = {
      config: { release: 'rivet' },
      namespaceUid: 'namespace',
      retainedRecoveryStep: 'read-baseline',
      kube: async () => {
        throw Error('private-optional-read');
      },
      close: async () => {
        calls.push('close');
        if (['cleanup', 'both'].includes(mode)) throw cleanup;
      },
      artifact: async (name, value) => {
        calls.push(name);
        if (mode === 'artifact' && name === 'focused-failure.json') throw Error('artifact unavailable');
        files.set(name, JSON.parse(value));
      },
    };
    const failure = mode === 'cleanup' ? undefined : work;
    await assert.rejects(
      finishCiRetainedFocused(gate, {
        input,
        scenario: 'recovery',
        phase: 'interrupted-maintenance',
        failure,
        upgrade: {
          settle: async () => {
            calls.push('producers');
          },
        },
        report: {
          http: { samples: 3, failures: ['private-response'] },
          primeIdle: { phase: 'idle' },
          private: 'private-body',
        },
      }),
      (error) =>
        mode === 'both'
          ? error instanceof AggregateError && error.errors[0] === work && error.errors[1] === cleanup
          : error === (failure ?? cleanup),
    );
    assert.equal(calls[0], 'producers');
    assert.ok(calls.includes('close'));
    assert.ok(calls.includes('focused-settlement.json'));
    assert.ok(!files.has('focused-result.json'));
    if (mode === 'artifact') continue;
    const receipt = files.get('focused-failure.json');
    assert.deepEqual(receipt.evidence, evidence);
    assert.equal(receipt.releaseEligible, false);
    assert.equal(receipt.qualificationPassed, false);
    assert.equal(receipt.acceptedWorkSettled, true);
    assert.equal(receipt.cleanup.outcome, mode === 'work' ? 'passed' : 'failed');
    assert.equal(receipt.firstFailedCheck, mode === 'cleanup' ? 'close-gate' : 'interrupted-maintenance');
    assert.deepEqual(receipt.progress.traffic.http, { samples: 3, failures: 1 });
    assert.equal(receipt.progress.primeIdleObserved, true);
    assert.ok(!JSON.stringify(receipt).includes('private'));
  }
});

test('failed producer settlement is not credited as accepted-work settlement and cannot skip gate closure', async () => {
  const failure = Error('unconfirmed producer');
  const files = new Map();
  let closed = false;
  await assert.rejects(
    finishCiRetainedFocused(
      {
        config: { release: 'rivet' },
        close: async () => {
          closed = true;
        },
        artifact: async (name, value) => files.set(name, JSON.parse(value)),
      },
      {
        input: { binding: { clusterUid: 'cluster', namespace: 'rivet-staging-ci' }, evidence: {} },
        scenario: 'recovery',
        phase: 'complete',
        upgrade: {
          settle: async () => {
            throw failure;
          },
        },
      },
    ),
    (error) => error === failure,
  );
  assert.equal(closed, true);
  assert.equal(files.get('focused-settlement.json').acceptedWorkSettled, false);
  assert.equal(files.get('focused-failure.json').firstFailedCheck, 'settle-producers');
});

test('focused diagnostics reject full qualification and foreign targets before any operation', async () => {
  for (const scenario of ['full', 'upgrade', '', undefined])
    await assert.rejects(runCiRetainedFocused({}, scenario), /Unknown focused/);
  await assert.rejects(prepareCiIdleTransition({ binding: { cluster: 'production' } }), /rivet-managed-release/);
  for (const record of [{}, { closed: true, acceptedWorkSettled: false, phase: 'settled' }])
    await assert.rejects(finishCiRetainedIdle({ state: { read: async () => ({ record }) } }, {}));
});

test('focused setup verifies its gate transport and owner before toolchain commands', async () => {
  const marker = Error('read-only target admission');
  const { candidate } = stagingReleasePair();
  class TargetAdmission {
    async assertProofContext() {
      throw marker;
    }
    kubectl() {
      assert.fail('Toolchain reads must follow target admission');
    }
  }
  await assert.rejects(
    createCiRetainedGate(
      {
        binding: { cluster: 'rivet-managed-release', context: 'kind-rivet-managed-release' },
        previous: candidate,
        candidate,
      },
      { Gate: TargetAdmission, actorTools: false },
    ),
    (error) => error === marker,
  );
});

test('focused cleanup credits only the original run, cluster and confirmed accepted-work settlement', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-focused-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const receipt = path.join(directory, 'cluster.json');
  const input = path.join(directory, 'input.json');
  const result = path.join(directory, 'focused-settlement.json');
  const binding = { clusterUid: 'cluster-one', namespace: 'namespace-one' };
  const cluster = {
    state: 'owned',
    cluster: 'rivet-managed-release',
    kubeconfig: path.join(directory, 'config'),
    owner: { repository: 'example/rivet', runId: '123', runAttempt: 1, scenario: 'upgrade' },
    retainedLifecycle: { ...binding, settled: false },
  };
  const env = {
    GITHUB_ACTIONS: 'true',
    GITHUB_REPOSITORY: 'example/rivet',
    GITHUB_RUN_ID: '123',
    GITHUB_RUN_ATTEMPT: '1',
    KUBECONFIG: cluster.kubeconfig,
    RIVET_HA_CLUSTER_RECEIPT: receipt,
  };
  const settlement = { ...binding, acceptedWorkSettled: true };
  await fs.writeFile(input, JSON.stringify({ binding, artifactsDir: directory }));
  const original = JSON.stringify(cluster);
  for (const change of [
    (s) => {
      s.acceptedWorkSettled = false;
    },
    (s) => {
      s.clusterUid = 'replacement';
    },
    (s) => {
      s.namespace = 'replacement';
    },
  ]) {
    await fs.writeFile(receipt, original);
    const invalid = structuredClone(settlement);
    change(invalid);
    await fs.writeFile(result, JSON.stringify(invalid));
    await assert.rejects(prepareFocusedRetained('settle', input, env));
    assert.equal(await fs.readFile(receipt, 'utf8'), original);
  }
  await fs.writeFile(receipt, original);
  await fs.writeFile(result, JSON.stringify(settlement));
  await assert.rejects(prepareFocusedRetained('settle', input, { ...env, GITHUB_RUN_ATTEMPT: '2' }));
  assert.equal(await fs.readFile(receipt, 'utf8'), original);
  await prepareFocusedRetained('settle', input, env);
  assert.deepEqual(JSON.parse(await fs.readFile(receipt, 'utf8')), {
    ...cluster,
    retainedLifecycle: { ...binding, settled: true },
  });
});

test('diagnostic inputs are frozen once and unavailable images or changed inputs fail before cluster commands', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-diagnostic-freeze-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const { previous, candidate } = stagingReleasePair();
  const manifestFile = path.join(directory, 'candidate.json'),
    previousFile = path.join(directory, 'previous.json');
  await fs.writeFile(manifestFile, JSON.stringify(candidate));
  await fs.writeFile(previousFile, JSON.stringify(previous));
  const env = {
    GITHUB_ACTIONS: 'true',
    GITHUB_REPOSITORY: 'valerypopoff/rivet2.0',
    GITHUB_SHA: 'c'.repeat(40),
    GITHUB_RUN_ID: '456',
    GITHUB_RUN_ATTEMPT: '1',
    APPLICATION_BUILD_RUN_ID: '123',
    FOCUSED_CASE: 'browser',
    PREVIOUS_RELEASE_MANIFEST: previousFile,
  };
  const output = path.join(directory, 'frozen');
  const commands = [];
  const dependencies = {
    output,
    packageChart: async () => ({ originalChart: true }),
    command: async (bin, args) => {
      assert.equal(bin, 'docker');
      assert.deepEqual(args.slice(0, 2), ['manifest', 'inspect']);
      commands.push(args.at(-1));
      return { stdout: '{}' };
    },
  };
  await prepareFocusedRetained('freeze', manifestFile, env, dependencies);
  assert.equal(commands.length, 8);
  await assert.rejects(prepareFocusedRetained('freeze', manifestFile, env, dependencies), /EEXIST/);
  const receipt = path.join(directory, 'cluster.json'),
    kubeconfig = path.join(directory, 'config');
  await fs.writeFile(
    receipt,
    JSON.stringify({
      state: 'owned',
      cluster: 'rivet-managed-release',
      kubeconfig,
      owner: { repository: env.GITHUB_REPOSITORY, runId: env.GITHUB_RUN_ID, runAttempt: 1, scenario: 'upgrade' },
    }),
  );
  await assert.rejects(
    prepareFocusedRetained(
      'prepare',
      manifestFile,
      { ...env, GITHUB_SHA: 'd'.repeat(40), KUBECONFIG: kubeconfig, RIVET_HA_CLUSTER_RECEIPT: receipt },
      dependencies,
    ),
    /Frozen diagnostic inputs changed/,
  );
  const failedOutput = path.join(directory, 'unavailable');
  await assert.rejects(
    prepareFocusedRetained('freeze', manifestFile, env, {
      ...dependencies,
      output: failedOutput,
      command: async () => {
        throw Error('image unavailable');
      },
    }),
    /image unavailable/,
  );
  await assert.rejects(fs.access(path.join(failedOutput, 'experiment.json')), /ENOENT/);
});

test('recovery candidate provenance is required, frozen and rejected by other scenarios', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-recovery-freeze-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const { candidate } = stagingReleasePair();
  const file = path.join(directory, 'candidate.json');
  const sourceFile = `${file}.recovery.json`;
  await fs.writeFile(file, JSON.stringify(candidate));
  const env = {
    GITHUB_ACTIONS: 'true',
    GITHUB_REPOSITORY: 'valerypopoff/rivet2.0',
    GITHUB_SHA: 'c'.repeat(40),
    GITHUB_RUN_ID: '456',
    GITHUB_RUN_ATTEMPT: '1',
    APPLICATION_BUILD_RUN_ID: '123',
    FOCUSED_CASE: 'recovery',
  };
  const recoveryInput = {
    protocol: 1,
    purpose: 'retained-recovery-candidate',
    releaseEligible: false,
    producer: {
      repository: candidate.source.repository,
      runId: '123',
      runAttempt: candidate.evidence.candidate.runAttempt,
      sourceSha: candidate.source.sha,
      conclusion: 'failure',
    },
    artifact: { id: 1234, digest: 'sha256:' + 'e'.repeat(64) },
  };
  const { getStudioServerReleaseManifestDigest } = await import('./lib/studio-server-release-manifest.mjs');
  recoveryInput.candidateManifestDigest = getStudioServerReleaseManifestDigest(candidate);
  const output = path.join(directory, 'frozen');
  const dependencies = {
    output,
    command: async (bin) => {
      assert.equal(bin, 'docker');
      return { stdout: '{}' };
    },
  };
  await assert.rejects(prepareFocusedRetained('freeze', file, env, dependencies), /ENOENT/);
  await fs.writeFile(sourceFile, JSON.stringify(recoveryInput));
  await prepareFocusedRetained('freeze', file, env, dependencies);
  const frozen = JSON.parse(await fs.readFile(path.join(output, 'experiment.json'), 'utf8'));
  assert.deepEqual(frozen.evidence.recoveryInput, recoveryInput);
  assertFocusedInputs(frozen, 'recovery', env);
  const changed = structuredClone(frozen);
  changed.recoveryInput.artifact.id++;
  assert.throws(() => assertFocusedInputs(changed, 'recovery', env), /Diagnostic inputs changed/);
  for (const scenario of ['idle', 'browser'])
    assert.throws(() =>
      focusedInputBinding({ manifest: candidate, previous: candidate, scenario, recoveryInput }, env),
    );
  recoveryInput.releaseEligible = true;
  assert.throws(() => focusedInputBinding({ manifest: candidate, scenario: 'recovery', recoveryInput }, env));
});
