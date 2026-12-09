import assert from 'node:assert/strict';
import { stagingCleanupStatus } from './lib/staging-recovery-contract.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { coordinatorKubernetes } from './lib/reusable-staging-coordinator.mjs';
import { ReusableStagingState, reusableStagingSettings } from './lib/reusable-staging-state.mjs';
import { stagingCloudReader } from './lib/reusable-staging-cloud.mjs';
import { privateCloudEvidence, deploymentGoogleToken } from './lib/private-cloud-evidence.mjs';
import { inspectRetainedStagingQuarantine, readInspectionToken } from './inspect-retained-staging-quarantine.mjs';
import { readQuarantineEvidence } from './lib/quarantine-evidence.mjs';
import { readStagingDataProvenance } from './lib/staging-data-provenance.mjs';
import { inspectRetainedResetInventory } from './lib/reusable-staging-cleanup.mjs';
import {
  inspectRetainedReset,
  assertResetApproval,
  executeRetainedReset,
  maintenanceFetch,
  RETAINED_RESET,
} from './lib/retained-staging-maintenance.mjs';
import { qualificationHash } from './lib/runtime-qualification-execution.mjs';
import { operationToolingSource } from './lib/release-tooling.mjs';
import { pollStagingReadiness } from './lib/staging-readiness-poll.mjs';
import { executionSampleCommand } from './lib/execution-autoscaler-kubernetes.mjs';
import { RETAINED_REUSE } from './lib/retained-staging-reuse.mjs';

const help =
  'Staging-only maintenance: --mode inspect|execute|verify --run RUN/ATTEMPT --settings FILE --kubeconfig FILE --bucket BUCKET --baseline FILE --settled FILE --output NEW_FILE [--plan FILE --approval FILE --token-stdin]. Inspect is strictly read-only. Execute requires separate, exact scoped deletion approval. No rollout is started.';

export async function maintenanceJournal(api, controlNamespace, plan, { create = false } = {}) {
  assert.ok([RETAINED_RESET, RETAINED_REUSE].includes(plan.scope.kind ?? plan.kind));
  assert.match(plan.scope.release, /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/);
  const name =
    'rivet-maintenance-' +
    qualificationHash(plan.scope)
      .replace(/^sha256:/, '')
      .slice(0, 24);
  const root = `/api/v1/namespaces/${controlNamespace}/configmaps`,
    location = root + '/' + name;
  let object = await api.json('GET', location);
  if (!object && create)
    object = await api.json('POST', root, {
      apiVersion: 'v1',
      kind: 'ConfigMap',
      metadata: { name, namespace: controlNamespace },
      data: {
        record: JSON.stringify({
          maintenanceKind: plan.scope.kind ?? plan.kind,
          scope: plan.scope,
          planDigest: qualificationHash(plan),
          namespace: plan.scope.namespace,
          namespaceUid: plan.scope.namespaceUid,
          phase: 'prepared',
          release: plan.scope.release,
          closed: true,
          inventory: plan.resources,
          writerSettlement: plan.writerSettlement,
          processes: [],
          workers: [],
        }),
      },
    });
  assert.ok(object?.metadata.uid && !object.metadata.deletionTimestamp, 'Maintenance journal is absent or uncertain');
  const uid = object.metadata.uid;
  const read = async () => {
    const current = await api.json('GET', location);
    assert.equal(current?.metadata.uid, uid);
    assert.ok(!current.metadata.deletionTimestamp);
    const record = JSON.parse(current.data.record);
    assert.deepEqual(record.scope, plan.scope);
    assert.equal(record.release, plan.scope.release);
    assert.equal(record.planDigest, qualificationHash(plan));
    assert.deepEqual(record.writerSettlement, plan.writerSettlement);
    return { object: current, record };
  };
  let pending = Promise.resolve();
  return {
    read,
    change(fn) {
      pending = pending.then(async () => {
        const { object, record } = await read();
        await fn(record);
        assert.ok(Buffer.byteLength(JSON.stringify(record)) < 800000);
        const next = await api.json('PUT', location, { ...object, data: { record: JSON.stringify(record) } });
        assert.equal(next.metadata.uid, uid);
      });
      pending.catch(() => {});
      return pending;
    },
  };
}

async function main() {
  const strings = [
    'mode',
    'run',
    'settings',
    'kubeconfig',
    'bucket',
    'baseline',
    'settled',
    'output',
    'plan',
    'approval',
  ];
  const { values } = parseArgs({
    options: {
      ...Object.fromEntries(strings.map((k) => [k, { type: 'string' }])),
      help: { type: 'boolean' },
      'token-stdin': { type: 'boolean' },
    },
  });
  if (values.help) return console.log(help);
  assert.ok(
    ['inspect', 'execute', 'verify'].includes(values.mode) &&
      ['run', 'settings', 'kubeconfig', 'bucket', 'output'].every((k) => values[k]),
    help,
  );
  assert.equal(!!values.baseline, !!values.settled, 'Supply both original provenance files or neither');
  assert.ok(values.mode === 'inspect' || values.plan, help);
  assert.ok(values.mode !== 'execute' || values.approval, help);
  const read = async (file) => {
    const stat = await fs.lstat(file);
    assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size <= 16 * 1024 * 1024);
    return JSON.parse(await fs.readFile(file, 'utf8'));
  };
  const settings = reusableStagingSettings(await read(values.settings));
  const tokenValue = values['token-stdin'] ? await readInspectionToken(process.stdin, 30000) : deploymentGoogleToken();
  const token = () => tokenValue;
  const budget = values.mode === 'execute' ? 90 * 60000 : 120000,
    cutoff = Date.now() + budget,
    elapsedEnd = performance.now() + budget;
  const remaining = () => {
    const ms = Math.min(cutoff - Date.now(), elapsedEnd - performance.now());
    assert.ok(ms > 0, 'Maintenance observation deadline expired');
    return Math.ceil(ms);
  };
  const raw = coordinatorKubernetes(settings, { kubeconfig: values.kubeconfig, token });
  const api = {
    json: (method, ...args) => {
      if (values.mode !== 'execute')
        assert.equal(method, 'GET', 'Inspection and verification cannot mutate Kubernetes');
      return raw.withTimeout(Math.min(15000, remaining())).json(method, ...args);
    },
    exec: (...args) => raw.withTimeout(Math.min(95000, remaining())).exec(...args),
  };
  const archived = await readQuarantineEvidence({
    run: values.run,
    bucket: values.bucket,
    token,
    signal: AbortSignal.timeout(remaining()),
    withProvenance: !values.baseline,
  });
  const { operation, prepared, terminal, setup } = archived;
  assert.equal(terminal.outcome, 'failed');
  assert.equal(terminal.phase, 'terminal');
  assert.equal(setup.writerClosed, true);
  assert.equal(setup.operationId, operation.operationId);
  const fetchImpl = maintenanceFetch(remaining);
  const evidence = privateCloudEvidence({
    bucket: values.bucket,
    prefix: 'qualification',
    token,
    fetchImpl,
  });
  const original = new ReusableStagingState(api, settings, operation);
  const owner = Buffer.from(
    JSON.stringify({ operationId: operation.operationId, sourceSha: operationToolingSource(operation) }),
  );
  const baseline = values.baseline ? await read(values.baseline) : archived.baseline,
    settled = values.settled ? await read(values.settled) : archived.settled;
  const cloud = { ...stagingCloudReader(settings, { token, fetchImpl }), ...evidence };
  let plan, journal;
  const assertOriginal = async () => {
    remaining();
    const { object, record } = await original.read();
    assert.equal(object.metadata.uid, prepared.expiryIdentity);
    assert.ok(record.closed && record.cleanupVerified && record.acceptedWorkSettled);
    if (record.operation.recovery)
      assert.ok(stagingCleanupStatus(record).handoffComplete, 'Original recovery handoff is incomplete');
    assert.ok(record.workers.every((w) => w.closed) && record.processes.every((p) => p.state === 'settled'));
    assert.equal(record.retainedCleanup.phase, 'quarantined');
    assert.equal(record.namespaceUid, prepared.retainedApplication.namespaceUid);
    const progress = journal ? (await journal.read()).record : {};
    const app = await original.application.read();
    if (app) {
      assert.equal(app.object.metadata.uid, record.retainedApplication.uid);
      assert.equal(app.record.phase, 'quarantined');
      assert.equal(app.record.nonce, record.creationNonce);
      assert.ok(!app.record.owner && app.record.lastOperationId === operation.operationId);
    } else
      assert.ok(
        progress.deletions?.[
          `/api/v1/namespaces/${settings.controlNamespace}/configmaps/${settings.retainedApplication.recordName}:${record.retainedApplication.uid}`
        ],
      );
    const ns = await api.json('GET', `/api/v1/namespaces/${record.namespace}`);
    if (ns) assert.equal(ns.metadata.uid, record.namespaceUid);
    else assert.ok(progress.namespaceDeleteIssued);
    try {
      await evidence.assertOwner(setup.generation, owner);
    } catch (error) {
      if (progress.lockReleaseIssued) await evidence.assertReleased();
      else throw error;
    }
  };
  const inspect = async () => {
    // No write-capable adapter is handed to the existing inspector.
    const inspection = await inspectRetainedStagingQuarantine({
      settings,
      operation,
      prepared,
      terminal,
      setup,
      bucket: values.bucket,
      get: (resource) => api.json('GET', resource),
      assertLock: (...a) => evidence.assertOwner(...a),
      sampleMetrics: (resource, command, options) => {
        assert.deepEqual(command, executionSampleCommand(8080));
        return api.exec(resource, command, options);
      },
    });
    return inspectRetainedReset({
      inspection,
      settings,
      original,
      baseline,
      settled,
      assertOriginal,
      readData: () => readStagingDataProvenance(original),
      readResources: () => inspectRetainedResetInventory(original, cloud),
    });
  };
  if (values.mode === 'inspect') plan = await inspect();
  else {
    plan = await read(values.plan);
    assert.equal(plan.scope.kind, RETAINED_RESET);
    assert.equal(plan.scope.operationId, operation.operationId);
    assert.equal(plan.scope.originalTerminalHash, qualificationHash(terminal));
    assert.equal(plan.scope.lockGeneration, setup.generation);
    assert.equal(plan.scope.namespace, settings.retainedApplication.namespace);
    assert.equal(plan.scope.namespaceUid, prepared.retainedApplication.namespaceUid);
    assert.equal(plan.scope.projectNumber, settings.projectNumber);
    assert.equal(plan.scope.clusterUid, settings.clusterUid);
    assert.equal(plan.scope.inputHash, operation.inputHash);
    assert.equal(plan.scope.registryUid, prepared.expiryIdentity);
    const originalRecord = (await original.read()).record;
    assert.equal(plan.scope.applicationUid, originalRecord.retainedApplication.uid);
    assert.equal(plan.scope.release, originalRecord.release);
    if (values.mode === 'execute') {
      assertResetApproval(await read(values.approval), plan);
      // A new maintenance journal is created only after the full read-only
      // plan was reproduced. Resumption instead validates the stored plan hash.
      const name =
        'rivet-maintenance-' +
        qualificationHash(plan.scope)
          .replace(/^sha256:/, '')
          .slice(0, 24);
      if (await api.json('GET', `/api/v1/namespaces/${settings.controlNamespace}/configmaps/${name}`)) {
        journal = await maintenanceJournal(api, settings.controlNamespace, plan);
        await assertOriginal();
      } else {
        await assertOriginal();
        const fresh = await inspect();
        assert.deepEqual(fresh.scope, plan.scope);
        assert.deepEqual(fresh.resources, plan.resources);
        assert.deepEqual(fresh.provenance, plan.provenance);
      }
    }
    journal ??= await maintenanceJournal(api, settings.controlNamespace, plan, { create: values.mode === 'execute' });
    if (values.mode === 'verify') {
      const record = (await journal.read()).record;
      assert.equal(record.phase, 'complete');
      assert.equal(await api.json('GET', `/api/v1/namespaces/${plan.scope.namespace}`), null);
      for (const item of plan.resources.filter(
        (r) => r.resource || !r.apiPath?.includes(`/namespaces/${plan.scope.namespace}/`),
      ))
        assert.equal(item.resource ? await cloud.get(item.resource) : await api.json('GET', item.apiPath), null);
      assert.equal(await original.application.read(), null);
      await evidence.assertReleased();
      plan = { outcome: 'cleanup-independently-verified', scope: plan.scope, qualificationPassed: false };
    } else {
      const approval = await read(values.approval);
      plan = await executeRetainedReset({
        plan,
        approval,
        journal,
        original,
        cloud,
        baseline,
        settled,
        assertOriginal,
        readData: () => readStagingDataProvenance(original),
        readResources: () => inspectRetainedResetInventory(original, cloud),
        wait: (label, check) =>
          pollStagingReadiness(check, {
            timeoutMs: Math.min(300000, remaining()),
            intervalMs: 1500,
            signal: AbortSignal.timeout(remaining()),
            timeoutMessage: label,
          }),
      });
    }
  }
  await fs.writeFile(values.output, JSON.stringify(plan, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  console.log(
    values.mode === 'inspect'
      ? 'Read-only recovery plan saved. Separate approval is required.'
      : values.mode === 'verify'
        ? 'Staging cleanup independently verified. The qualification remains failed.'
        : 'Staging reset finished. Run independent verification before reuse.',
  );
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
