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
  const state = new ReusableStagingState(
    {
      json(method, resource) {
        assert.equal(method, 'GET', 'Incomplete live ownership evidence; inspection refuses a write');
        return get(resource);
      },
    },
    settings,
    operation,
  );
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
    originalTerminalHash: qualificationHash(terminal),
    resetAuthorized: false,
    qualificationPassed: false,
  };
}

const help =
  'Read-only inspection of a failed staging upgrade. Required: --settings FILE --context APPROVED_STAGING_CONTEXT --kubeconfig FILE --operation FILE --prepared FILE --terminal FILE --bucket APPROVED_BUCKET --setup ORIGINAL_STAGING_SETUP_FILE --output FRESH_PRIVATE_FILE. Use --token-stdin to pipe a short-lived operator credential from gcloud. No apply or reset mode.';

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
  const keys = ['settings', 'context', 'kubeconfig', 'operation', 'prepared', 'terminal', 'bucket', 'setup', 'output'];
  const { values } = parseArgs({
    options: {
      help: { type: 'boolean' },
      'token-stdin': { type: 'boolean' },
      ...Object.fromEntries(keys.map((key) => [key, { type: 'string' }])),
    },
  });
  if (values.help) return console.log(help);
  assert.ok(
    keys.every((key) => values[key]),
    help,
  );
  const read = async (key) => JSON.parse(await fs.readFile(values[key], 'utf8'));
  const archived = await read('operation');
  const operation = archived.operation;
  assert.equal(archived.bundleDigest, operation.driverBundleSha256);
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
  const api = coordinatorKubernetes(settings, { kubeconfig: values.kubeconfig, token });
  const cloud = privateCloudEvidence({
    bucket: values.bucket,
    prefix: 'qualification',
    token,
    fetchImpl: (url, options) =>
      fetch(url, { ...options, signal: AbortSignal.any([options.signal, AbortSignal.timeout(remaining())]) }),
  });
  const result = await inspectRetainedStagingQuarantine({
    settings,
    setup: await read('setup'),
    bucket: values.bucket,
    operation,
    prepared: await read('prepared'),
    terminal: await read('terminal'),
    get: (resource) => api.withTimeout(remaining()).json('GET', resource),
    assertLock: (generation, owner) => cloud.assertOwner(generation, owner),
    stage,
  });
  stage('fresh private inspection receipt');
  remaining();
  await fs.writeFile(values.output, JSON.stringify(result, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  console.log(
    'Verified the live quarantine identities. Data ownership and separate reset approval are still required.',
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
