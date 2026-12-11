import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { execFileSync } from 'node:child_process';
import { readConcurrently } from './lib/read-concurrently.mjs';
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
  assertRecoverySnapshot,
  recoveryPreservationDifference,
  assertPreservedInstallation,
} from './lib/retained-staging-reuse-maintenance.mjs';
import { retainedReuseCompletion, assertRetainedPreparationOrigin } from './lib/retained-staging-reuse.mjs';
import { readStagingDataProvenance, stagingReadFailureDiagnostic } from './lib/staging-data-provenance.mjs';
import { readStagingOriginStores, assertStagingOriginStores } from './lib/staging-bootstrap-origin.mjs';
import { proveStagingWriterExit } from './lib/staging-actor-observation.mjs';
import { verifyStagingVmDeletion } from './lib/staging-vm-deletion.mjs';
import { waitForRetainedAcceptedWork } from './lib/retained-staging-cleanup.mjs';
import { RetainedStagingRecoveryContext } from './lib/retained-staging-recovery-context.mjs';
import { inspectRetainedIdleTransition } from './lib/retained-execution-profile.mjs';
import { releaseStagingStores } from './lib/staging-store-budgets.mjs';
import { getStudioServerReleaseManifestDigest } from './lib/studio-server-release-manifest.mjs';
import { objectDigest } from './lib/guarded-kubernetes-patch.mjs';
import { releaseOperationJournalName } from './lib/release-operation-journal.mjs';
import { qualificationHash } from './lib/runtime-qualification-execution.mjs';
import { operationToolingSource } from './lib/release-tooling.mjs';
import { withManagedGateSignal } from './lib/managed-gate-command.mjs';
import { createComputeBackendObserver } from './lib/proxy-continuity-kubernetes.mjs';
import { pollStagingReadiness } from './lib/staging-readiness-poll.mjs';
import { loadRetainedSecrets } from './lib/retained-staging-access.mjs';

const help =
  'Staging recording-preserving recovery: --mode inspect|admit|execute|verify --operation rivet-q-RUN-ATTEMPT [--bootstrap-operation rivet-q-RUN-ATTEMPT] --settings FILE --kubeconfig FILE --bucket BUCKET --output NEW_FILE [--writer-proof FILE] [--plan FILE --approval FILE --snapshot FILE]. No deployment or recording deletion. Inspect/admit/verify are read-only.';

async function readJson(file) {
  const stat = await fs.lstat(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size <= 4 * 1024 * 1024, 'Invalid recovery input');
  return JSON.parse(await fs.readFile(file, 'utf8'));
}

export async function readRetainedReuseSnapshot(file, plan) {
  const snapshot = await readJson(file);
  assert.equal(qualificationHash(snapshot), plan.snapshotHash, 'Reviewed recovery snapshot changed');
  return snapshot;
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
    execFileSync('git', ['--no-replace-objects', '-c', 'core.fsmonitor=false', ...args], {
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
  async verifyReady() {
    const values = await this.verifyRetainedInstallation(this.cleanupManifest);
    if (this.operation.stagingExecutionProfile) {
      assert.equal(values.autoscaling.execution.minReplicas, this.operation.stagingExecutionProfile.minReplicas);
      const pool = await this.retainedExecutionPool(values);
      assert.equal(pool.controller.policy.minReplicas, this.operation.stagingExecutionProfile.minReplicas);
    }
    await waitForRetainedAcceptedWork(this.state, this.wait, { inspectQuarantine: true });
    await this.readyPublic();
  }
  async assertProofContext() {
    this.recoveryRemaining();
    await this.assertFenced();
    const ns = await this.state.namespace();
    assert.ok(ns && !ns.metadata.deletionTimestamp);
    this.namespaceUid = ns.metadata.uid;
  }
}

export async function readRetainedRecoveryProvenance(record, evidence) {
  const result = {};
  for (const phase of ['baseline', 'settled']) {
    const ref = record.dataProvenance?.[phase];
    if (ref === undefined) continue;
    assert.equal(ref.file, 'staging-data-' + phase + '.json', 'Unexpected original provenance file');
    const { bytes } = await evidence.read(record.operation.operationId + '/' + ref.file, {
      sha256: ref.sha256,
      maxBytes: 2 * 1024 * 1024,
    });
    result[phase] = JSON.parse(bytes);
  }
  return result;
}

/** Read installed values and every live application image; no install capability. */
export async function observePreservedInstallation(gate) {
  const values = await gate.verifyRetainedInstallation(gate.cleanupManifest);
  const roles = {
    backend: ['api', 'backend'],
    execution: ['api', 'api'],
    proxy: ['proxy', 'proxy'],
    web: ['web', 'web'],
    autoscaler: ['api', 'autoscaler'],
  };
  const seen = new Set();
  for (const pod of await gate.pods()) {
    const role = pod.metadata.labels?.['app.kubernetes.io/component'];
    if (!roles[role]) continue;
    assert.ok(pod.metadata.uid && !pod.metadata.deletionTimestamp, 'Application owner is unfinished');
    const [image, container] = roles[role],
      expected = gate.cleanupManifest.images[image];
    assert.equal(
      pod.spec.containers.find((c) => c.name === container)?.image,
      expected.repository + '@' + expected.digest,
      'Application images changed during recovery',
    );
    seen.add(role);
  }
  assert.deepEqual([...seen].sort(), Object.keys(roles).sort(), 'Incomplete installed application inventory');
  return {
    manifestDigest: values.release.production.manifestDigest,
    version: gate.lastVerifiedHelmVersion,
    valuesDigest: objectDigest(values),
  };
}

/** The CLI and local regression use this exact inspection-to-plan boundary. */
export async function inspectRetainedReuse({
  original,
  current,
  writerExit,
  lockGeneration,
  toolingSource,
  evidence,
  readData,
  readStores,
  inspectInstallation,
  readBootstrap,
}) {
  const acknowledged = original.record.dataProvenance?.baseline !== undefined;
  const archived = acknowledged ? await readRetainedRecoveryProvenance(original.record, evidence) : {};
  const bootstrap = acknowledged ? undefined : await readBootstrap();
  const installation = acknowledged ? await inspectInstallation() : undefined;
  const stores = await readStores(),
    snapshot = await readData();
  const plan = planRetainedReuse({
    original,
    current,
    writerExit,
    lockGeneration,
    toolingSource,
    bootstrap,
    installation,
    stores,
    snapshot,
    ...archived,
  });
  return { plan, snapshot, ...archived };
}

/** The mode=verify branch: completion-bound reads, never cleanup or acquisition. */
export async function verifyRetainedReuse({
  original,
  current,
  plan,
  reviewed,
  createContext,
  assertOriginal,
  assertReleased,
  observeAccepted,
  readData = readStagingDataProvenance,
  readStores = readStagingOriginStores,
}) {
  const initial = await original.read();
  assert.equal(initial.object.metadata.uid, plan.scope.registryUid);
  assert.equal(qualificationHash(initial.record), plan.scope.originalRecordHash);
  const completion = retainedReuseCompletion(current, initial.record, initial.object.metadata.uid);
  assert.ok(completion);
  assert.equal(current.record.reuseCompletion.planHash, qualificationHash(plan), 'Completion belongs to another plan');
  assert.equal(qualificationHash(reviewed), plan.snapshotHash, 'Reviewed recovery snapshot changed');
  await original.application.verifyReuseContract();
  assertRetainedPreparationOrigin(initial.object, completion.inheritance);
  const assertCompleted = async () => {
    const [, , observed] = await readConcurrently([assertOriginal, assertReleased, () => original.application.read()]);
    assert.equal(observed.object.metadata.uid, current.object.metadata.uid, 'Recovered application identity changed');
    assert.equal(
      qualificationHash(observed.record),
      qualificationHash(current.record),
      'Application changed during verification',
    );
    assert.equal(observed.record.phase, 'idle');
    assert.ok(!observed.record.owner, 'Recovered installation has a new owner');
    retainedReuseCompletion(observed, initial.record, initial.object.metadata.uid);
    return observed;
  };
  await assertCompleted();
  assertStagingOriginStores(completion.receipt.originProof, await readStores(original));
  const inherited = {
    ...original,
    read: async () => ({ object: initial.object, record: completion.inheritance }),
    namespace: () => original.namespace(),
  };
  const proof = assertRecoverySnapshot(await readData(inherited), completion.inheritance, { reviewed });
  const context = createContext(assertCompleted);
  try {
    assert.equal(typeof context.recoveryRemaining, 'function', 'Verification requires the read-only recovery context');
    // Loading does not grant ownership. The completed journal and immutable
    // application identity fence the same secret-identity reader used by actors.
    await context.assertProofContext();
    await loadRetainedSecrets(context, await assertCompleted());
    await context.assertProofContext();
    if (plan.protocol === 2)
      assertPreservedInstallation(
        await observePreservedInstallation(context),
        plan.preservation.installation,
        JSON.parse(current.completion.data.record).executionProfileTransitions?.idle,
      );
    await context.verifyReady();
    await observeAccepted();
    await assertCompleted();
    return {
      outcome: 'reusable',
      qualificationPassed: false,
      completion: current.record.reuseCompletion,
      ...(proof.preservation ? { preservation: proof.preservation } : {}),
    };
  } finally {
    await context.close();
  }
}

export async function maintainRetainedReuse(values) {
  assert.ok(['inspect', 'admit', 'execute', 'verify'].includes(values.mode), help);
  for (const name of ['operation', 'settings', 'kubeconfig', 'bucket', 'output']) assert.ok(values[name], help);
  assert.match(values.operation, /^rivet-q-[1-9][0-9]*-[1-9][0-9]*$/);
  if (values.mode !== 'inspect') {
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
  const verifyVmDeletion = (proof, node) => verifyStagingVmDeletion(proof, node, settings, { token, remaining });
  const writerExit = await proveStagingWriterExit(
    api,
    initial.record.actor,
    initial.record.actorNode,
    previousExit,
    verifyVmDeletion,
  );
  const assertOriginal = async () => {
    const latest = await original.read();
    assert.equal(latest.object.metadata.uid, initial.object.metadata.uid);
    assert.equal(qualificationHash(latest.record), qualificationHash(initial.record), 'Original failed record changed');
    const ns = await original.namespace();
    assert.equal(ns.metadata.uid, initial.record.namespaceUid);
  };
  const wait = (_label, check) => pollStagingReadiness(check, { timeoutMs: remaining(), intervalMs: 1000 });
  const observeAccepted = () => waitForRetainedAcceptedWork(original, wait, { inspectQuarantine: true });
  const createContext = (assertFenced) => {
    const context = new RetainedReuseContext(original, {
      directory: path.dirname(path.resolve(values.output)),
      remaining,
      wait,
      kubeconfig: values.kubeconfig,
      token,
      assertFenced,
    });
    context.config.release = initial.record.release;
    context.journalName = releaseOperationJournalName(initial.record.release);
    context.cleanupManifest = [
      initial.record.retainedApplication.predecessorManifest,
      operation.previous,
      operation.candidate,
    ]
      .filter(Boolean)
      .find((m) => getStudioServerReleaseManifestDigest(m) === current.record.manifestDigest);
    assert.ok(context.cleanupManifest, 'Recovered installation manifest is not an admitted original image set');
    context.currentManifest = context.cleanupManifest;
    return context;
  };
  const save = (value) =>
    fs.writeFile(values.output, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  if (values.mode === 'inspect') {
    const lock = await evidence.lockMetadata();
    assert.ok(lock);
    await evidence.assertOwner(lock.generation, lockOwner);
    await observeAccepted();
    const inspectInstallation = async () => {
      const context = createContext(async () => {
        await assertOriginal();
        await evidence.assertOwner(lock.generation, lockOwner);
      });
      try {
        return await observePreservedInstallation(context);
      } finally {
        await context.close();
      }
    };
    const {
      plan: prepared,
      snapshot,
      ...archived
    } = await inspectRetainedReuse({
      original: initial,
      current,
      writerExit,
      lockGeneration: lock.generation,
      toolingSource,
      evidence,
      readData: () => readStagingDataProvenance(original),
      readStores: () => readStagingOriginStores(original),
      inspectInstallation,
      readBootstrap: async () => {
        assert.match(
          values['bootstrap-operation'] ?? '',
          /^rivet-q-[1-9][0-9]*-[1-9][0-9]*$/,
          'Legacy import requires its original bootstrap',
        );
        return api.json(
          'GET',
          '/api/v1/namespaces/' + settings.controlNamespace + '/configmaps/' + values['bootstrap-operation'],
        );
      },
    });
    for (const [phase, data] of Object.entries(archived))
      await fs.writeFile(values.output + '.' + phase + '.json', JSON.stringify(data), { flag: 'wx', mode: 0o600 });
    await fs.writeFile(values.output + '.snapshot.json', JSON.stringify(snapshot), { flag: 'wx', mode: 0o600 });
    await save(prepared);
    return {
      outcome: 'prepared',
      planHash: qualificationHash(prepared),
      ...(prepared.configurationReview ? { configurationReview: prepared.configurationReview } : {}),
      ...(prepared.preservation?.retention ? { retention: prepared.preservation.retention } : {}),
      snapshotFile: values.output + '.snapshot.json',
    };
  }
  assert.equal(plan.scope.registryUid, initial.object.metadata.uid);
  assert.equal(plan.scope.originalRecordHash, qualificationHash(initial.record));
  if (values.mode === 'verify') {
    const reviewed = await readRetainedReuseSnapshot(values.snapshot ?? values.plan + '.snapshot.json', plan);
    const result = await verifyRetainedReuse({
      original,
      current,
      plan,
      reviewed,
      createContext,
      assertOriginal,
      assertReleased: () => evidence.assertReleased(),
      observeAccepted,
    });
    await save(result);
    return { outcome: result.outcome, qualificationPassed: false };
  }
  await observeAccepted();
  const journal = await maintenanceJournal(api, settings.controlNamespace, plan, { create: values.mode === 'execute' });
  let activeState = original;
  const context = createContext(async () => {
    await assertOriginal();
    await proveStagingWriterExit(api, initial.record.actor, initial.record.actorNode, writerExit, verifyVmDeletion);
    const progress = (await journal.read()).record;
    if (progress.lockReleaseIssued) await evidence.assertReleased();
    else await evidence.assertOwner(plan.scope.lockGeneration, lockOwner);
  });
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
  const beforeSnapshot = await readRetainedReuseSnapshot(values.snapshot, plan);
  const bootstrap =
    plan.protocol === 1
      ? await api.json(
          'GET',
          '/api/v1/namespaces/' + settings.controlNamespace + '/configmaps/' + plan.origin.operationId,
        )
      : undefined;
  const baseline = plan.protocol === 2 ? await readJson(values.plan + '.baseline.json') : undefined;
  const settled = plan.preservation?.settledHash ? await readJson(values.plan + '.settled.json') : undefined;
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
        baseline,
        settled,
        inspectInstallation: () => observePreservedInstallation(context),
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
        assertWriterExit: (proof) =>
          proveStagingWriterExit(api, initial.record.actor, initial.record.actorNode, proof, verifyVmDeletion),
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
          await context.verifyReady();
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
        const difference = recoveryPreservationDifference(error);
        if (difference) console.error(JSON.stringify({ rivetStagingPreservation: difference }));
        const read = stagingReadFailureDiagnostic(error);
        if (read) console.error(JSON.stringify({ rivetStagingRead: read }));
        process.exitCode = 1;
      });
}
