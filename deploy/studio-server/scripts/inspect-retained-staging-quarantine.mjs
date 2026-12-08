import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { coordinatorKubernetes } from './lib/reusable-staging-coordinator.mjs';
import { ReusableStagingState, reusableStagingSettings } from './lib/reusable-staging-state.mjs';
import { qualificationHash } from './lib/runtime-qualification-execution.mjs';
import { operationToolingSource } from './lib/release-tooling.mjs';
import { deploymentGoogleToken, privateCloudEvidence } from './lib/private-cloud-evidence.mjs';
import { observeStagingJanitor } from './lib/staging-janitor-health.mjs';
import { describeProviderPhaseReceipt } from './lib/provider-phase-receipt.mjs';
import { readQuarantineEvidence } from './lib/quarantine-evidence.mjs';
import { waitForRetainedAcceptedWork } from './lib/retained-staging-cleanup.mjs';
import { executionSampleCommand } from './lib/execution-autoscaler-kubernetes.mjs';
import { elapsed, inspectQuarantineResources, stagingRecoveryReport } from './lib/staging-recovery-report.mjs';
import { compareQuarantineCatalog } from './lib/staging-quarantine-catalog.mjs';
import { liveCatalogReaders } from './lib/staging-quarantine-catalog-readers.mjs';
import { classifyStagingActor, stagingWriterPath } from './lib/staging-actor-observation.mjs';
import { stagingCleanupStatus } from './lib/staging-recovery-contract.mjs';

/** Read-only original-operation diagnosis also works before a prepare receipt
 * or terminal exists. It supplies no cleanup, lock-release or reuse authority. */
export async function inspectStagingRecovery({ settings, operation, terminal, get, lockMetadata }) {
  const { inputHash, ...input } = operation;
  assert.equal(qualificationHash(input), inputHash);
  const state = readOnlyState(settings, operation, get);
  const { object, record } = await state.read();
  const pod = await get(stagingWriterPath(record.actor));
  const events = await get(
    `/api/v1/namespaces/${record.actor.namespace}/events?fieldSelector=${encodeURIComponent('involvedObject.uid=' + record.actor.uid)}&limit=64`,
  );
  assert.ok(
    Array.isArray(events?.items) && events.items.length <= 64 && !events.metadata?.continue,
    'Incomplete original actor events',
  );
  const actorObservation = classifyStagingActor(pod, record.actor, events.items);
  const admission = await lockMetadata();
  const current = await state.read();
  assert.equal(current.object.metadata.uid, object.metadata.uid);
  assert.equal(
    current.object.metadata.resourceVersion,
    object.metadata.resourceVersion,
    'Recovery changed while observing; repeat only this read',
  );
  return {
    protocol: 1,
    operationId: operation.operationId,
    inputHash,
    registryUid: object.metadata.uid,
    namespaceUid: record.namespaceUid ?? null,
    observedAt: new Date().toISOString(),
    outcome: 'recovery-observed',
    ...stagingRecoveryReport(operation, terminal, { record, actorObservation }),
    completion: stagingCleanupStatus(record),
    admission: { state: admission ? 'present' : 'absent', generation: admission?.generation ?? null },
    resetAuthorized: false,
    recoveryAuthorized: false,
    nextReleaseEligible: false,
  };
}

function readOnlyState(settings, operation, get) {
  return new ReusableStagingState(
    {
      json(method, resource) {
        assert.equal(method, 'GET', 'Incomplete live ownership evidence; inspection refuses a write');
        return get(resource);
      },
    },
    settings,
    operation,
  );
}

async function assertNoRunners(get, settings) {
  for (const [api, kind] of [
    ['apis/batch/v1', 'jobs'],
    ['api/v1', 'pods'],
  ]) {
    const list = await get(`/${api}/namespaces/${settings.runnerNamespace}/${kind}?limit=1`);
    assert.ok(
      Array.isArray(list?.items) && !list.metadata?.continue && list.items.length === 0,
      `Could not confirm absence of ${kind} in the dedicated staging runner namespace`,
    );
  }
}

/** Independent observation after separately authorized maintenance. This is
 * not the provider disk/NEG absence receipt and cannot release a lock. */
export async function verifyQuarantineControlClosure({
  settings,
  operation,
  prepared,
  terminal,
  setup,
  prior,
  reviewedReset,
  get,
  assertReleased,
  stage = () => {},
}) {
  stage('original failed terminal, prepare receipt and inspection identity');
  const { inputHash, ...input } = operation;
  assert.equal(qualificationHash(input), inputHash);
  assert.equal(prior.outcome, 'quarantine-observed');
  assert.equal(prior.resetAuthorized, false);
  assert.equal(prior.qualificationPassed, false);
  assert.equal(prior.observedZeroActiveRuns, true);
  assert.equal(prior.originalTerminalHash, qualificationHash(terminal));
  assert.equal(terminal.outcome, 'failed');
  assert.equal(terminal.phase, 'terminal');
  for (const receipt of [terminal, prior, prepared]) {
    assert.equal(receipt.inputHash, inputHash);
    assert.equal(receipt.operationId, operation.operationId);
  }
  assert.equal(prior.lockGeneration, setup.generation);
  assert.equal(setup.operationId, operation.operationId);
  assert.equal(setup.writerClosed, true);
  assert.equal(setup.sourceSha, operationToolingSource(operation));
  assert.equal(setup.driverDigest, operation.driverBundleSha256);
  assert.equal(prepared.expiryIdentity, prior.registryUid);
  assert.equal(prepared.retainedApplication.namespaceUid, prior.namespaceUid);
  stage('unchanged closed registry and shared Gateway');
  const state = readOnlyState(settings, operation, get);
  const { object, record } = await state.read();
  assert.equal(object.metadata.uid, prior.registryUid);
  assert.equal(qualificationHash(record), prior.registryHash);
  assert.ok(
    !object.metadata.deletionTimestamp && record.closed && record.cleanupVerified && record.acceptedWorkSettled,
  );
  assert.equal(record.phase, 'cleaned');
  if (record.operation.recovery)
    assert.ok(stagingCleanupStatus(record).handoffComplete, 'Original recovery handoff is incomplete');
  assert.equal(record.retainedApplication.uid, prior.applicationUid);
  assert.equal(record.retainedCleanup.phase, 'quarantined');
  assert.equal(record.namespaceUid, prior.namespaceUid);
  assert.equal(record.namespace, prior.namespace);
  assert.ok(
    record.workers.length &&
      record.workers.every((w) => w.closed) &&
      record.processes.every((p) => p.state === 'settled'),
  );
  stage('absence of the staging namespace, retained application and runners');
  assert.equal(await state.namespace(), null, 'Staging namespace still exists');
  assert.equal(
    await get(`/api/v1/namespaces/${settings.controlNamespace}/configmaps/${settings.retainedApplication.recordName}`),
    null,
    'Retained application record still exists',
  );
  await assertNoRunners(get, settings);
  stage('final registry identity and absence of the shared lock');
  const latest = await state.read();
  assert.equal(latest.object.metadata.uid, prior.registryUid);
  assert.equal(latest.object.metadata.resourceVersion, object.metadata.resourceVersion);
  await assertReleased();
  const observedAt = new Date().toISOString();
  const recovery = stagingRecoveryReport(operation, terminal, { record });
  const duration = elapsed(recovery.firstFailure.at, observedAt);
  if (reviewedReset !== undefined) {
    // An administrator attests the separately reviewed physical/provider evidence.
    // It is never an input to an admission decision or a deletion.
    assert.equal(reviewedReset.protocol, 1);
    assert.equal(reviewedReset.kind, 'reviewed-staging-reset');
    for (const key of ['operationId', 'namespaceUid', 'registryUid', 'originalTerminalHash'])
      assert.equal(reviewedReset[key], prior[key], 'Maintenance evidence belongs to another installation');
    assert.equal(reviewedReset.physicalCleanupVerified, true);
    assert.equal(reviewedReset.productionHealthVerified, true);
    assert.match(reviewedReset.evidenceSha256, /^[a-f0-9]{64}$/);
    assert.ok(
      elapsed(prior.observedAt, reviewedReset.reviewedAt) !== null &&
        elapsed(reviewedReset.reviewedAt, observedAt) !== null,
      'Maintenance review is outside the observed recovery window',
    );
  }
  return {
    outcome: 'control-closure-observed',
    observedAt,
    failureToControlClosureMs: duration,
    stagingDurationMs: recovery.stagingDurationMs,
    failureToVerifiedReuseMs: reviewedReset ? duration : null,
    verifiedReuseObservedAt: reviewedReset ? observedAt : null,
    ...(reviewedReset ? { reviewedResetHash: qualificationHash(reviewedReset) } : {}),
    operationId: operation.operationId,
    namespaceUid: prior.namespaceUid,
    registryUid: prior.registryUid,
    originalTerminalHash: prior.originalTerminalHash,
    qualificationPassed: false,
    resetAuthorized: false,
  };
}

/** Read-only triage for an upgrade that failed after fixture creation. A verified
 * quarantine is neither authorization to destroy data nor a qualification receipt. */
export async function inspectRetainedStagingQuarantine({
  settings,
  bucket,
  setup,
  operation,
  prepared,
  terminal,
  get,
  assertLock,
  sampleMetrics,
  observeCatalog,
  stage = () => {},
}) {
  stage('archived operation and provider receipts');
  const { inputHash, ...input } = operation;
  assert.equal(qualificationHash(input), inputHash);
  assert.equal(operation.qualification?.tier, 'focused');
  assert.ok(operation.retainedApplication && !operation.sizingRequests && !operation.developerOverlapProfile);
  for (const receipt of [prepared, terminal]) {
    assert.equal(receipt.protocol, 1);
    assert.equal(receipt.operationId, operation.operationId);
    assert.equal(receipt.inputHash, inputHash);
  }
  assert.equal(terminal.phase, 'terminal');
  assert.equal(terminal.outcome, 'failed');
  assert.equal(terminal.failedPhase, 'upgrade');
  assert.equal(prepared.projectId, operation.projectId);
  assert.equal(prepared.projectNumber, operation.projectNumber);
  assert.equal(prepared.stagingClusterUid, operation.staging.clusterUid);
  assert.equal(prepared.inventoryComplete, true);
  assert.deepEqual(prepared.inventory, []);
  assert.ok(prepared.expiryIdentity && prepared.retainedApplication?.namespaceUid);

  // namespace() normally reconciles missing namespace and access acknowledgements.
  // No reconciliation, exec or mutation is possible through this adapter.
  const state = readOnlyState(settings, operation, get);
  const sourceSha = operationToolingSource(operation);
  assert.equal(setup.protocol, 1);
  assert.equal(setup.operationId, operation.operationId);
  assert.equal(setup.sourceSha, sourceSha);
  assert.equal(setup.driverDigest, operation.driverBundleSha256);
  assert.equal(setup.bucket, bucket);
  assert.equal(setup.writerClosed, true, 'Setup writer has not closed');
  assert.ok(!setup.closed && (!setup.updateIssued || setup.updateAcknowledged), 'Setup ownership is unresolved');
  assert.match(setup.generation ?? '', /^[1-9][0-9]*$/, 'Setup lock acquisition is unacknowledged');
  const owner = Buffer.from(JSON.stringify({ operationId: operation.operationId, sourceSha }));
  stage('original cloud lock ownership');
  await assertLock(setup.generation, owner);
  stage('target cluster and closed operation record');
  const { object, record } = await state.read();
  assert.equal(object.metadata.uid, prepared.expiryIdentity);
  assert.ok(!object.metadata.deletionTimestamp);
  assert.equal(record.phase, 'cleaned');
  for (const key of ['closed', 'cleanupVerified', 'acceptedWorkSettled']) assert.equal(record[key], true);
  if (record.operation.recovery)
    assert.ok(stagingCleanupStatus(record).handoffComplete, 'Original recovery handoff is incomplete');
  assert.ok(record.workers.length > 0 && record.workers.every((worker) => worker.closed === true));
  const preparers = record.workers.filter((worker) => worker.phase === 'prepare');
  assert.equal(preparers.length, 1);
  assert.ok(!preparers[0].failed);
  assert.deepEqual(preparers[0].receipt, describeProviderPhaseReceipt(Buffer.from(JSON.stringify(prepared))));
  assert.ok(record.processes.every((producer) => producer.state === 'settled'));
  assert.equal(record.testPhases?.prepare?.state, 'acknowledged');
  assert.ok(['intent', 'acknowledged'].includes(record.testPhases?.upgrade?.state));
  assert.ok(!record.retainedRecovery && !record.namespaceDeleteIssued && !record.fixtureFolderDelete);
  assert.equal(Object.keys(record.fixtureProjectWrites ?? {}).length, 0);
  assert.equal(record.fixtureFolder?.relativePath, operation.operationId);
  assert.ok(record.fixtureFolder.namespaceId);
  assert.equal(record.namespaceUid, prepared.retainedApplication.namespaceUid);
  stage('retained application identity');
  const application = await state.application.read();
  assert.equal(application?.object.metadata.uid, record.retainedApplication?.uid);
  assert.equal(application.record.nonce, record.creationNonce);
  assert.equal(application.record.phase, 'quarantined');
  assert.ok(!application.record.owner);
  assert.equal(application.record.namespaceUid, record.namespaceUid);
  assert.equal(application.record.lastOperationId, operation.operationId);
  const receipt = application.record.lastReceipt;
  assert.equal(receipt.operationId, operation.operationId);
  assert.equal(receipt.healthy, false);
  assert.equal(receipt.dataCleaned, false);
  assert.deepEqual(record.retainedCleanup, {
    ...receipt,
    namespaceUid: record.namespaceUid,
    phase: 'quarantined',
    dataDeletion: 'quarantined',
  });
  stage('absence of the original actor and other runners');
  assert.equal(record.actor.namespace, settings.runnerNamespace);
  assert.ok(record.actor.name && record.actor.uid);
  // A newly created actor Job may not have a Pod yet. Its runner label is on
  // the Pod template, not the Job. This dedicated namespace must be empty.
  await assertNoRunners(get, settings);
  stage('independent janitor health');
  assert.ok(
    await observeStagingJanitor(
      (resource, name) => get(`/api/v1/namespaces/${settings.controlNamespace}/${resource}/${name}`),
      settings,
      operation.driverBundleSha256,
    ),
    'The expected janitor is not healthy',
  );
  stage('final namespace, record and lock identity check');
  const ns = await state.namespace();
  assert.equal(ns?.metadata.uid, record.namespaceUid, 'Retained staging namespace identity is unconfirmed');
  assert.ok(!ns.metadata.deletionTimestamp);
  let resources;
  if (sampleMetrics) {
    stage('fresh zero active work across stable execution owners');
    await waitForRetainedAcceptedWork(
      { read: () => state.read(), api: { json: (...args) => state.api.json(...args), exec: sampleMetrics } },
      async (_label, check) => assert.equal(await check(), true, 'Active work or uncertain worker identity'),
      { inspectQuarantine: true },
    );
    resources = await inspectQuarantineResources(get, record.namespace);
    if (observeCatalog) {
      stage('private fixture catalog comparison');
      await observeCatalog({
        record,
        resources,
        registryUid: object.metadata.uid,
        applicationUid: application.object.metadata.uid,
      });
    }
    const again = await state.namespace();
    assert.ok(again?.metadata.uid === ns.metadata.uid && !again.metadata.deletionTimestamp);
    await assertNoRunners(get, settings);
  }
  const after = await state.read();
  const current = await state.application.read();
  assert.equal(after.object.metadata.uid, object.metadata.uid);
  assert.equal(after.object.metadata.resourceVersion, object.metadata.resourceVersion);
  assert.equal(current?.object.metadata.uid, application.object.metadata.uid);
  assert.equal(current.object.metadata.resourceVersion, application.object.metadata.resourceVersion);
  await assertLock(setup.generation, owner);
  return {
    outcome: 'quarantine-observed',
    operationId: operation.operationId,
    inputHash,
    registryUid: object.metadata.uid,
    applicationUid: application.object.metadata.uid,
    namespace: record.namespace,
    namespaceUid: record.namespaceUid,
    fixtureFolder: { path: record.fixtureFolder.relativePath, id: record.fixtureFolder.namespaceId },
    recovery: stagingRecoveryReport(operation, terminal, { record, resources }),
    originalTerminalHash: qualificationHash(terminal),
    ...(sampleMetrics
      ? {
          observedZeroActiveRuns: true,
          lockGeneration: setup.generation,
          registryHash: qualificationHash(record),
          applicationHash: qualificationHash(application.record),
          observedAt: new Date().toISOString(),
        }
      : {}),
    resetAuthorized: false,
    qualificationPassed: false,
  };
}

const help =
  'Read-only staging recovery inspection. Use --run RUN/ATTEMPT or all four archived files (--operation, --prepared, --terminal, --setup). Required: --settings FILE --context APPROVED_STAGING_CONTEXT --kubeconfig FILE --bucket APPROVED_BUCKET --output FRESH_PRIVATE_FILE. --recheck FILE compares a new observation with a previous run-mode receipt. --verify-control-closure FILE observes closure after separately authorized maintenance. --reviewed-reset-receipt FILE may accompany control closure to record recovery timing after separately verified physical cleanup and production health. --token-stdin accepts a private credential pipe. No deletion or release authorization.';

// A Windows SDK installation normally exposes gcloud.cmd. The host shell can
// launch it and pipe one credential without putting it in argv, a file or a log.
export async function readInspectionToken(input, timeoutMs) {
  assert.ok(!input.isTTY, 'Pipe a credential from the operator credential provider');
  const timer = setTimeout(() => input.destroy(new Error('Credential pipe timed out')), timeoutMs);
  try {
    const chunks = [];
    let length = 0;
    for await (const chunk of input) {
      const bytes = Buffer.from(chunk);
      length += bytes.length;
      assert.ok(length <= 8192, 'Credential pipe exceeded its size limit');
      chunks.push(bytes);
    }
    const token = Buffer.concat(chunks).toString('utf8').trim();
    assert.ok(/^[!-~]+$/.test(token), 'Expected one nonempty credential');
    return token;
  } finally {
    clearTimeout(timer);
  }
}

async function main(stage) {
  const common = ['settings', 'context', 'kubeconfig', 'bucket', 'output'];
  const files = ['operation', 'prepared', 'terminal', 'setup'];
  const keys = [
    ...common,
    ...files,
    'run',
    'recheck',
    'catalog-output',
    'catalog-session',
    'verify-control-closure',
    'reviewed-reset-receipt',
  ];
  const { values } = parseArgs({
    options: {
      help: { type: 'boolean' },
      'token-stdin': { type: 'boolean' },
      'recovery-observation': { type: 'boolean' },
      ...Object.fromEntries(keys.map((key) => [key, { type: 'string' }])),
    },
  });
  if (values.help)
    return console.log(
      help +
        ' With a live --recheck, pair --catalog-session PRIVATE_JSON with --catalog-output FRESH_PRIVATE_FILE for a bounded fixture comparison.',
    );
  assert.ok(
    common.every((key) => values[key]) &&
      (!values['recovery-observation'] ||
        (values.run && !values.recheck && !values['verify-control-closure'] && !values['catalog-output'])) &&
      !!values['catalog-output'] === !!values['catalog-session'] &&
      (!values['catalog-output'] ||
        (values.run &&
          values.recheck &&
          !values['verify-control-closure'] &&
          path.resolve(values.output) !== path.resolve(values['catalog-output']))) &&
      (!values['reviewed-reset-receipt'] || values['verify-control-closure']) &&
      !(values.recheck && values['verify-control-closure']) &&
      (values.run
        ? files.every((k) => !values[k])
        : files.every((k) => values[k]) && !values.recheck && !values['verify-control-closure']),
    help,
  );
  const read = async (key) => JSON.parse(await fs.readFile(values[key], 'utf8'));
  // Select the target and production exclusion from separately approved settings.
  // ReusableStagingState.cluster compares both with the archived operation.
  const settings = reusableStagingSettings(await read('settings'));
  assert.equal(settings.context, values.context);
  stage('pinned staging configuration and credentials');
  const deadline = performance.now() + 120000;
  const remaining = () => {
    const ms = Math.ceil(deadline - performance.now());
    assert.ok(ms > 0, 'Quarantine inspection deadline expired');
    return Math.min(30000, ms);
  };
  const supplied = values['token-stdin'] ? await readInspectionToken(process.stdin, remaining()) : undefined;
  const token = () => supplied ?? deploymentGoogleToken(remaining());
  let evidence;
  if (values.run) {
    stage('generation-pinned staging receipts');
    evidence = await readQuarantineEvidence({
      run: values.run,
      bucket: values.bucket,
      token,
      signal: AbortSignal.timeout(Math.ceil(deadline - performance.now())),
      ...(values['recovery-observation'] ? { purpose: 'recovery-observation' } : {}),
    });
  } else {
    const archived = await read('operation');
    assert.equal(archived.bundleDigest, archived.operation.driverBundleSha256);
    evidence = {
      operation: archived.operation,
      prepared: await read('prepared'),
      setup: await read('setup'),
      terminal: await read('terminal'),
    };
  }
  const api = coordinatorKubernetes(settings, { kubeconfig: values.kubeconfig, token });
  const cloud = privateCloudEvidence({
    bucket: values.bucket,
    prefix: 'qualification',
    token,
    fetchImpl: (url, options) =>
      fetch(url, { ...options, signal: AbortSignal.any([options.signal, AbortSignal.timeout(remaining())]) }),
  });
  const get = (resource) => api.withTimeout(remaining()).json('GET', resource);
  if (values['recovery-observation']) {
    const result = await inspectStagingRecovery({
      settings,
      ...evidence,
      get,
      lockMetadata: () => cloud.lockMetadata(),
    });
    await fs.writeFile(values.output, JSON.stringify(result, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    return { outcome: result.outcome, operationId: result.operationId };
  }
  const priorInspection = values.recheck ? await read('recheck') : undefined;
  let catalog;
  const result = values['verify-control-closure']
    ? await verifyQuarantineControlClosure({
        ...evidence,
        settings,
        prior: await read('verify-control-closure'),
        ...(values['reviewed-reset-receipt'] ? { reviewedReset: await read('reviewed-reset-receipt') } : {}),
        get,
        assertReleased: () => cloud.assertReleased(),
        stage,
      })
    : await inspectRetainedStagingQuarantine({
        settings,
        bucket: values.bucket,
        ...evidence,
        ...(values.run
          ? {
              sampleMetrics: (resource, command, options) => {
                assert.deepEqual(command, executionSampleCommand(8080));
                return api.withTimeout(remaining()).exec(resource, command, options);
              },
              ...(values['catalog-output']
                ? {
                    observeCatalog: async ({ record, resources, registryUid, applicationUid }) => {
                      assert.equal(priorInspection.outcome, 'quarantine-observed');
                      assert.equal(priorInspection.observedZeroActiveRuns, true);
                      assert.deepEqual(
                        [
                          record.namespaceUid,
                          registryUid,
                          applicationUid,
                          qualificationHash(record),
                          qualificationHash(evidence.terminal),
                          resources,
                        ],
                        [
                          priorInspection.namespaceUid,
                          priorInspection.registryUid,
                          priorInspection.applicationUid,
                          priorInspection.registryHash,
                          priorInspection.originalTerminalHash,
                          priorInspection.recovery.resources,
                        ],
                      );
                      // Derive identities from the original live journal. The supplied recheck
                      // receipt is only a comparator, never a source of credentials or targets.
                      const inspection = {
                        ...priorInspection,
                        operationId: evidence.operation.operationId,
                        namespace: record.namespace,
                        fixtureFolder: {
                          path: record.fixtureFolder.relativePath,
                          id: record.fixtureFolder.namespaceId,
                        },
                        recovery: stagingRecoveryReport(evidence.operation, evidence.terminal, { record, resources }),
                      };
                      catalog = await compareQuarantineCatalog({
                        inspection,
                        ...liveCatalogReaders({
                          inspection,
                          release: record.release,
                          get,
                          api,
                          remaining,
                          settings,
                          operation: evidence.operation,
                          sessionPath: values['catalog-session'],
                        }),
                      });
                    },
                  }
                : {}),
            }
          : {}),
        get,
        assertLock: (generation, owner) => cloud.assertOwner(generation, owner),
        stage,
      });
  stage('fresh private inspection receipt');
  if (values.recheck) {
    const { observedAt, ...prior } = priorInspection;
    assert.ok(Date.parse(observedAt) <= Date.parse(result.observedAt), 'Invalid original observation time');
    const { observedAt: _fresh, ...current } = result;
    assert.deepEqual(current, prior, 'Recovery identity or evidence changed');
  }
  remaining();
  await fs.writeFile(values.output, JSON.stringify(result, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  if (catalog) {
    stage('fresh private catalog report');
    await fs.writeFile(
      values['catalog-output'],
      JSON.stringify({ ...catalog, observedAt: result.observedAt }, null, 2) + '\n',
      { flag: 'wx', mode: 0o600 },
    );
    console.log('Private catalog comparison: ' + catalog.outcome + '. No reset was authorized.');
    if (catalog.outcome !== 'catalog-matched') process.exitCode = 1;
  }
  console.log(
    result.outcome === 'control-closure-observed'
      ? result.verifiedReuseObservedAt
        ? 'Control closure verified and recovery timing recorded against the reviewed maintenance receipt. Qualification remains failed.'
        : 'Control closure verified. The separate physical cleanup receipt is still required. Qualification remains failed.'
      : 'Verified the live quarantine identities. Data ownership and separate reset approval are still required.',
  );
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let stage = 'arguments and input files';
  main((value) => {
    stage = value;
  }).catch(() => {
    console.error(`Quarantine inspection stopped at ${stage}. No reset was authorized.`);
    process.exitCode = 1;
  });
}
