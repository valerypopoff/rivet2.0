import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { execFileSync } from 'node:child_process';
import { ReusableStagingState, reusableStagingSettings } from './lib/reusable-staging-state.mjs';
import { coordinatorKubernetes } from './lib/reusable-staging-coordinator.mjs';
import { privateCloudEvidence, deploymentGoogleToken } from './lib/private-cloud-evidence.mjs';
import { maintenanceJournal } from './maintain-retained-staging.mjs';
import { readInspectionToken } from './inspect-retained-staging-quarantine.mjs';
import { maintenanceFetch } from './lib/retained-staging-maintenance.mjs';
import {
  planRetainedReuse,
  executeRetainedReuse,
  assertReuseApproval,
} from './lib/retained-staging-reuse-maintenance.mjs';
import { retainedReuseCompletion, assertRetainedPreparationOrigin } from './lib/retained-staging-reuse.mjs';
import { readStagingDataProvenance, assertStagingDataProvenance } from './lib/staging-data-provenance.mjs';
import { readStagingOriginStores, assertStagingOriginStores } from './lib/staging-bootstrap-origin.mjs';
import { proveStagingWriterExit } from './lib/staging-actor-observation.mjs';
import { waitForRetainedAcceptedWork } from './lib/retained-staging-cleanup.mjs';
import { RetainedStagingRecoveryContext } from './lib/retained-staging-recovery-context.mjs';
import { inspectRetainedIdleTransition } from './lib/retained-execution-profile.mjs';
import { releaseStagingStores } from './lib/staging-store-budgets.mjs';
import { getStudioServerReleaseManifestDigest } from './lib/studio-server-release-manifest.mjs';
import { qualificationHash } from './lib/runtime-qualification-execution.mjs';
import { operationToolingSource } from './lib/release-tooling.mjs';
import { withManagedGateSignal } from './lib/managed-gate-command.mjs';
import { createComputeBackendObserver } from './lib/proxy-continuity-kubernetes.mjs';
import { pollStagingReadiness } from './lib/staging-readiness-poll.mjs';

const help =
  'Staging in-place legacy recovery: --mode inspect|admit|execute|verify --operation rivet-q-RUN-ATTEMPT --bootstrap-operation rivet-q-RUN-ATTEMPT --settings FILE --kubeconfig FILE --bucket BUCKET --output NEW_FILE [--writer-proof FILE] [--plan FILE --approval FILE --snapshot FILE]. No deployment or recording deletion. Inspect/admit/verify are read-only.';

async function readJson(file) {
  const stat = await fs.lstat(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size <= 4 * 1024 * 1024, 'Invalid recovery input');
  return JSON.parse(await fs.readFile(file, 'utf8'));
}

export async function readRetainedWriterProof(file) {
  const input = await readJson(file);
  assert.ok(input && typeof input === 'object' && !Array.isArray(input), 'Invalid saved writer proof');
  if (!Object.hasOwn(input, 'proof')) return input;
  assert.deepEqual(Object.keys(input).sort(), ['at', 'proof'], 'Invalid saved writer receipt envelope');
  assert.ok(
    input.proof && typeof input.proof === 'object' && !Array.isArray(input.proof),
    'Invalid saved writer receipt proof',
  );
  assert.ok(
    typeof input.at === 'string' && input.at === input.proof.observedAt,
    'Invalid saved writer receipt observation time',
  );
  return input.proof;
}

function maintenanceSource() {
  const cwd = fileURLToPath(new URL('../../../', import.meta.url));
  const run = (args) =>
    execFileSync('git', ['--no-replace-objects', ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      timeout: 10000,
    }).trim();
  const sha = run(['rev-parse', 'HEAD']);
  assert.match(sha, /^[a-f0-9]{40}$/);
  return { sha, clean: run(['status', '--porcelain', '--untracked-files=all']) === '' };
}

/** Existing cleanup capabilities, with a separate maintenance fence. The host
 * is not represented as a Kubernetes Pod or as the original cleanup owner. */
export class RetainedReuseContext extends RetainedStagingRecoveryContext {
  constructor(state, { directory, remaining, wait, kubeconfig, token, assertFenced }) {
    super(state, { kind: 'maintenance-journal' }, { directory, remaining, wait });
    this.kubeconfig = path.resolve(kubeconfig);
    this.assertFenced = assertFenced;
    this.accessToken = token;
    this.observeProxyBackend = createComputeBackendObserver(
      { gcpProject: state.settings.projectId, gcpRegion: state.settings.region },
      { accessToken: token, minimumRequestSeconds: 0 },
    );
  }
  async assertProofContext() {
    this.recoveryRemaining();
    await this.assertFenced();
    const ns = await this.state.namespace();
    assert.ok(ns && !ns.metadata.deletionTimestamp);
    this.namespaceUid = ns.metadata.uid;
  }
}

export async function maintainRetainedReuse(values) {
  assert.ok(['inspect', 'admit', 'execute', 'verify'].includes(values.mode), help);
  for (const name of ['operation', 'settings', 'kubeconfig', 'bucket', 'output']) assert.ok(values[name], help);
  assert.match(values.operation, /^rivet-q-[1-9][0-9]*-[1-9][0-9]*$/);
  if (values.mode === 'inspect') assert.match(values['bootstrap-operation'] ?? '', /^rivet-q-[1-9][0-9]*-[1-9][0-9]*$/);
  else {
    assert.ok(values.plan, help);
    if (values.mode === 'execute') assert.ok(values.approval && values.snapshot, help);
    if (values.mode === 'admit') assert.ok(values.snapshot, help);
  }
  const settings = reusableStagingSettings(await readJson(values.settings));
  assert.equal(values.bucket, settings.evidenceBucket, 'Recovery bucket differs from the protected installation');
  const plan = values.plan ? await readJson(values.plan) : null;
  const approval = values.approval ? await readJson(values.approval) : null;
  const previousExit = values['writer-proof']
    ? await readRetainedWriterProof(values['writer-proof'])
    : plan?.writerExit;
  const toolingSource = maintenanceSource();
  let approvalWindow;
  if (values.mode === 'execute') {
    approvalWindow = assertReuseApproval(approval, plan, Date.now(), toolingSource);
    assert.equal(toolingSource.clean, true, 'Recovery execution requires the clean reviewed commit');
  }
  const budget = values.mode === 'execute' ? Date.parse(approvalWindow.expiresAt) - Date.now() : 120000;
  const deadline = performance.now() + budget,
    wallDeadline = Date.now() + budget;
  const remaining = () => {
    const ms = Math.floor(Math.min(deadline - performance.now(), wallDeadline - Date.now()));
    assert.ok(ms > 0, 'Original maintenance deadline expired');
    return ms;
  };
  const suppliedToken = values['token-stdin']
    ? await readInspectionToken(process.stdin, Math.min(30000, remaining()))
    : null;
  const token = () => suppliedToken ?? deploymentGoogleToken(Math.min(10000, remaining()));
  const raw = coordinatorKubernetes(settings, {
    kubeconfig: path.resolve(values.kubeconfig),
    token,
    configTimeoutMs: Math.min(30000, remaining()),
  });
  const api = {
    json: (method, ...args) => {
      assert.ok(values.mode === 'execute' || method === 'GET', 'Read-only recovery cannot write Kubernetes');
      return raw.withTimeout(Math.min(15000, remaining())).json(method, ...args);
    },
    exec: (...args) => raw.withTimeout(Math.min(95000, remaining())).exec(...args),
  };
  const registryPath = `/api/v1/namespaces/${settings.controlNamespace}/configmaps/${values.operation}`;
  const registry = await api.json('GET', registryPath);
  assert.ok(registry?.metadata.uid, 'Original registry is missing');
  const operation = JSON.parse(registry.data.record).operation;
  assert.equal(operation.operationId, values.operation);
  const original = new ReusableStagingState(api, settings, operation);
  original.change = async () => {
    throw Error('Original failed registry is read-only during maintenance');
  };
  const initial = await original.read(),
    current = await original.application.read();
  const evidence = privateCloudEvidence({
    bucket: values.bucket,
    prefix: 'qualification',
    token,
    fetchImpl: maintenanceFetch(remaining),
  });
  const lockOwner = Buffer.from(
    JSON.stringify({ operationId: operation.operationId, sourceSha: operationToolingSource(operation) }),
  );
  const writerExit = await proveStagingWriterExit(api, initial.record.actor, initial.record.actorNode, previousExit);
  const assertOriginal = async () => {
    assert.equal((await original.read()).object.metadata.uid, initial.object.metadata.uid);
    const ns = await original.namespace();
    assert.equal(ns.metadata.uid, initial.record.namespaceUid);
  };
  const wait = (_label, check) => pollStagingReadiness(check, { timeoutMs: remaining(), intervalMs: 1000 });
  const observeAccepted = () => waitForRetainedAcceptedWork(original, wait, { inspectQuarantine: true });
  const save = (value) =>
    fs.writeFile(values.output, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  if (values.mode === 'inspect') {
    const lock = await evidence.lockMetadata();
    assert.ok(lock);
    await evidence.assertOwner(lock.generation, lockOwner);
    await observeAccepted();
    const bootstrap = await api.json(
      'GET',
      `/api/v1/namespaces/${settings.controlNamespace}/configmaps/${values['bootstrap-operation']}`,
    );
    const stores = await readStagingOriginStores(original),
      snapshot = await readStagingDataProvenance(original);
    const prepared = planRetainedReuse({
      original: initial,
      current,
      bootstrap,
      snapshot,
      stores,
      writerExit,
      lockGeneration: lock.generation,
      toolingSource,
    });
    await fs.writeFile(values.output + '.snapshot.json', JSON.stringify(snapshot), { flag: 'wx', mode: 0o600 });
    await save(prepared);
    return {
      outcome: 'prepared',
      planHash: qualificationHash(prepared),
      snapshotFile: values.output + '.snapshot.json',
    };
  }
  assert.equal(plan.scope.registryUid, initial.object.metadata.uid);
  assert.equal(plan.scope.originalRecordHash, qualificationHash(initial.record));
  if (values.mode === 'verify') {
    const completion = retainedReuseCompletion(current, initial.record, initial.object.metadata.uid);
    assert.ok(completion);
    await original.application.verifyReuseContract();
    assertRetainedPreparationOrigin(initial.object, completion.inheritance);
    assertStagingOriginStores(completion.receipt.originProof, await readStagingOriginStores(original));
    const inherited = {
      ...original,
      read: async () => ({ object: initial.object, record: completion.inheritance }),
      namespace: () => original.namespace(),
    };
    const data = await readStagingDataProvenance(inherited);
    assertStagingDataProvenance(data, completion.inheritance, data);
    await evidence.assertReleased();
    await observeAccepted();
    await save({ outcome: 'reusable', qualificationPassed: false, completion: current.record.reuseCompletion });
    return { outcome: 'reusable', qualificationPassed: false };
  }
  await observeAccepted();
  const journal = await maintenanceJournal(api, settings.controlNamespace, plan, { create: values.mode === 'execute' });
  const directory = path.dirname(path.resolve(values.output));
  let activeState = original;
  const context = new RetainedReuseContext(original, {
    directory,
    remaining,
    wait,
    kubeconfig: values.kubeconfig,
    token,
    assertFenced: async () => {
      await assertOriginal();
      await proveStagingWriterExit(api, initial.record.actor, initial.record.actorNode, writerExit);
      const progress = (await journal.read()).record;
      if (progress.lockReleaseIssued) await evidence.assertReleased();
      else await evidence.assertOwner(plan.scope.lockGeneration, lockOwner);
    },
  });
  const manifests = [
    initial.record.retainedApplication.predecessorManifest,
    operation.previous,
    operation.candidate,
  ].filter(Boolean);
  context.cleanupManifest = manifests.find(
    (m) => getStudioServerReleaseManifestDigest(m) === plan.scope.manifestDigest,
  );
  assert.ok(context.cleanupManifest, 'Recovered installation manifest is not an admitted original image set');
  context.currentManifest = context.cleanupManifest;
  const bind = (state) => {
    activeState = state;
    context.state = state;
  };
  context.bindMaintenanceState = async (state, guard) => {
    context.assertFenced = guard;
    bind(state);
    await context.retainedSecrets();
    await context.loadWorkflowKey();
  };
  const beforeSnapshot = await readJson(values.snapshot);
  const bootstrap = await api.json(
    'GET',
    `/api/v1/namespaces/${settings.controlNamespace}/configmaps/${plan.origin.operationId}`,
  );
  try {
    const result = await withManagedGateSignal(AbortSignal.timeout(remaining()), () =>
      executeRetainedReuse({
        plan,
        approval,
        journal,
        original,
        application: original.application,
        gate: context,
        beforeSnapshot,
        bootstrap,
        toolingSource,
        inspectOnly: values.mode === 'admit',
        inspectIdle: async (state) => {
          bind(state);
          await inspectRetainedIdleTransition(context, context.cleanupManifest);
        },
        readData: (state) => readStagingDataProvenance(state ?? activeState),
        readStores: () => readStagingOriginStores(original),
        assertOriginal,
        assertWriterExit: (proof) => proveStagingWriterExit(api, initial.record.actor, initial.record.actorNode, proof),
        assertLock: (generation) => evidence.assertOwner(generation, lockOwner),
        releaseLock: (generation) => evidence.release(generation),
        assertLockReleased: () => evidence.assertReleased(),
        restoreIdle: async (state) => {
          bind(state);
          await context.idleRetainedExecutionProfile();
        },
        releaseGuards: async (state) => {
          bind(state);
          const record = (await state.read()).record;
          await releaseStagingStores(state, record.cleanupOwner);
        },
        verifyReady: async (state) => {
          bind(state);
          const values = await context.verifyRetainedInstallation(context.cleanupManifest);
          if (operation.stagingExecutionProfile) {
            assert.equal(values.autoscaling.execution.minReplicas, operation.stagingExecutionProfile.minReplicas);
            const pool = await context.retainedExecutionPool(values);
            assert.equal(pool.controller.policy.minReplicas, operation.stagingExecutionProfile.minReplicas);
          }
          await waitForRetainedAcceptedWork(state, wait, { inspectQuarantine: true });
          await context.readyPublic();
        },
      }),
    );
    await save(result);
    return result;
  } finally {
    await context.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const keys = [
    'mode',
    'operation',
    'bootstrap-operation',
    'settings',
    'kubeconfig',
    'bucket',
    'output',
    'writer-proof',
    'plan',
    'approval',
    'snapshot',
  ];
  const { values } = parseArgs({
    options: {
      ...Object.fromEntries(keys.map((k) => [k, { type: 'string' }])),
      help: { type: 'boolean' },
      'token-stdin': { type: 'boolean' },
    },
  });
  if (values.help) console.log(help);
  else
    maintainRetainedReuse(values)
      .then((result) => console.log(JSON.stringify(result)))
      .catch((error) => {
        console.error(`${error.name}: ${error.message}`);
        process.exitCode = 1;
      });
}
