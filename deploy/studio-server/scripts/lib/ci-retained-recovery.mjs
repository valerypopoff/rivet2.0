import assert from 'node:assert/strict';
import { qualificationHash } from './runtime-qualification-execution.mjs';
import { readStagingDataProvenance, provenanceBytesHash } from './staging-data-provenance.mjs';
import { inspectRetainedReset, executeRetainedReset, RETAINED_RESET } from './retained-staging-maintenance.mjs';
import { maintenanceJournal } from '../maintain-retained-staging.mjs';
import { waitForRetainedAcceptedWork } from './retained-staging-cleanup.mjs';

const paths = {
  Pod: ['/api/v1', 'pods'],
  Service: ['/api/v1', 'services'],
  PersistentVolumeClaim: ['/api/v1', 'persistentvolumeclaims'],
  ConfigMap: ['/api/v1', 'configmaps'],
  Secret: ['/api/v1', 'secrets'],
  Deployment: ['/apis/apps/v1', 'deployments'],
  StatefulSet: ['/apis/apps/v1', 'statefulsets'],
  ReplicaSet: ['/apis/apps/v1', 'replicasets'],
  Job: ['/apis/batch/v1', 'jobs'],
  Role: ['/apis/rbac.authorization.k8s.io/v1', 'roles'],
  RoleBinding: ['/apis/rbac.authorization.k8s.io/v1', 'rolebindings'],
};

/** Real API/storage coverage of the existing maintenance engine, confined to
 * the owned disposable Kind installation. The local-path volume and ConfigMap
 * lock substitutions are not GKE disk, Gateway or Cloud Storage evidence. */
export async function qualifyCiRetainedRecovery(gate, createRegistry, wait) {
  const step = (name) => {
    gate.retainedRecoveryStep = name;
  };
  step('verify-target');
  assert.equal(gate.binding?.cluster, 'rivet-managed-release');
  assert.equal(gate.binding.context, 'kind-rivet-managed-release');
  await gate.assertProofContext();
  step('create-registry');
  const state = await createRegistry();
  assert.equal(state.settings.projectId, 'kind-only');
  step('create-fixtures');
  await gate.prepareRetainedFixture();
  step('exercise-fixtures');
  await gate.exercisePersistence(gate.config.baseUrl);
  step('settle-fixtures');
  await waitForRetainedAcceptedWork(state, wait);
  step('read-baseline');
  const baseline = await readStagingDataProvenance(state);
  step('quarantine');
  await state.change((r) => {
    r.closed = true;
    r.acceptedWorkSettled = true;
    r.cleanupVerified = true;
    r.dataProvenance = {
      baseline: { sha256: provenanceBytesHash(baseline) },
      settled: { sha256: provenanceBytesHash(baseline) },
    };
  });
  const quarantine = await state.application.finish({
    healthy: false,
    dataCleaned: false,
    manifestDigest: gate.rollManifestDigest(gate.config.images),
  });
  await state.change((r) => {
    r.retainedCleanup = quarantine;
  });
  const original = await state.read();
  const nsPath = `/api/v1/namespaces/${state.settings.retainedApplication.namespace}`;
  const appPath = state.application.path;
  const locks = `/api/v1/namespaces/${state.settings.controlNamespace}/configmaps`;
  step('create-lock');
  const lock = await state.api.json('POST', locks, {
    apiVersion: 'v1',
    kind: 'ConfigMap',
    metadata: { name: 'ci-maintenance-lock' },
    data: { operationId: state.operation.operationId },
  });
  const lockPath = `${locks}/${lock.metadata.name}`;
  let journal;
  const assertOriginal = async () => {
    await gate.assertClusterContext();
    const { object, record } = await state.read();
    assert.equal(object.metadata.uid, original.object.metadata.uid);
    assert.ok(record.closed && record.acceptedWorkSettled && record.cleanupVerified);
    assert.equal(record.retainedCleanup.phase, 'quarantined');
    const progress = journal ? (await journal.read()).record : {};
    const app = await state.application.read();
    if (app) {
      assert.equal(app.object.metadata.uid, record.retainedApplication.uid);
      assert.equal(app.record.phase, 'quarantined');
      assert.ok(!app.record.owner && app.record.lastOperationId === state.operation.operationId);
    } else assert.ok(progress.deletions?.[`${appPath}:${record.retainedApplication.uid}`]);
    const ns = await state.namespace();
    if (ns) assert.equal(ns.metadata.uid, record.namespaceUid);
    else assert.ok(progress.namespaceDeleteIssued);
    const currentLock = await state.api.json('GET', lockPath);
    if (currentLock) assert.equal(currentLock.metadata.uid, lock.metadata.uid);
    else assert.ok(progress.lockReleaseIssued);
  };
  const readResources = async () => {
    await assertOriginal();
    const namespace = await state.namespace();
    assert.ok(namespace && !namespace.metadata.deletionTimestamp);
    const item = (object, kind, apiPath) => ({
      id: `k8s:${gate.binding.clusterUid}:${object.metadata.uid}`,
      uid: object.metadata.uid,
      namespaceUid: namespace.metadata.uid,
      kind,
      apiPath,
    });
    const result = [item(namespace, 'namespace', nsPath)];
    const objects = JSON.parse(
      (
        await gate.kube([
          'get',
          'pods,services,pvc,configmaps,secrets,deployments,statefulsets,replicasets,jobs,roles,rolebindings',
          '-o',
          'json',
        ])
      ).stdout,
    );
    assert.ok(Array.isArray(objects.items) && !objects.metadata?.continue && objects.items.length <= 128);
    for (const object of objects.items) {
      assert.equal(object.metadata.namespace, namespace.metadata.name);
      const [root, plural] = paths[object.kind] ?? [];
      assert.ok(root && plural && object.metadata.uid);
      result.push(
        item(
          object,
          object.kind.toLowerCase(),
          `${root}/namespaces/${namespace.metadata.name}/${plural}/${object.metadata.name}`,
        ),
      );
      if (object.kind === 'PersistentVolumeClaim') {
        const volumePath = `/api/v1/persistentvolumes/${object.spec.volumeName}`;
        const volume = await state.api.json('GET', volumePath);
        assert.equal(volume?.spec.claimRef.uid, object.metadata.uid);
        assert.equal(volume.spec.claimRef.namespace, namespace.metadata.name);
        assert.equal(volume.spec.persistentVolumeReclaimPolicy, 'Delete');
        result.push(item(volume, 'pv', volumePath));
      }
    }
    return result.sort((a, b) => a.id.localeCompare(b.id));
  };
  const inspection = {
    outcome: 'quarantine-observed',
    qualificationPassed: false,
    resetAuthorized: false,
    observedZeroActiveRuns: true,
    operationId: state.operation.operationId,
    inputHash: state.operation.inputHash,
    registryUid: original.object.metadata.uid,
    applicationUid: original.record.retainedApplication.uid,
    namespace: original.record.namespace,
    namespaceUid: original.record.namespaceUid,
    lockGeneration: lock.metadata.resourceVersion,
    originalTerminalHash: qualificationHash({ outcome: 'injected-ci-failure', operation: state.operation.operationId }),
  };
  const options = {
    original: state,
    settings: state.settings,
    inspection,
    baseline,
    settled: baseline,
    readData: () => readStagingDataProvenance(state),
    readResources,
    assertOriginal,
  };
  step('inspect-reset');
  const plan = await inspectRetainedReset(options);
  step('create-journal');
  journal = await maintenanceJournal(state.api, state.settings.controlNamespace, plan, { create: true });
  const approval = {
    kind: RETAINED_RESET,
    scope: plan.scope,
    provenance: plan.provenance,
    approved: true,
    startsAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 5 * 60000).toISOString(),
  }; // Synthetic authorization for this CI-owned Kind fixture only.
  const cloud = {
    get: () => assert.fail('A Kind proof must not query GCP resources'),
    release: async (generation) => {
      assert.equal(generation, lock.metadata.resourceVersion);
      await state.api.json('DELETE', lockPath, {
        apiVersion: 'v1',
        kind: 'DeleteOptions',
        preconditions: { uid: lock.metadata.uid, resourceVersion: lock.metadata.resourceVersion },
      });
    },
    assertReleased: async () => assert.equal(await state.api.json('GET', lockPath), null),
  };
  const api = state.api;
  const lostReply = Error('Injected loss of the acknowledged Kind namespace DELETE response');
  let deleteRequests = 0;
  state.api = {
    ...api,
    json: async (method, resource, ...args) => {
      const result = await api.json(method, resource, ...args);
      if (method === 'DELETE' && resource === nsPath) {
        deleteRequests++;
        throw lostReply;
      }
      return result;
    },
  };
  try {
    const execute = () => executeRetainedReset({ ...options, plan, approval, journal, cloud, wait });
    step('inject-lost-delete');
    await assert.rejects(execute(), (error) => error === lostReply);
    step('resume-reset');
    const result = await execute(); // Observe the durable intent; never send DELETE again.
    assert.equal(deleteRequests, 1);
    assert.equal(result.qualificationPassed, false);
    assert.equal((await journal.read()).record.phase, 'complete');
    step('verify-absence');
    await gate.assertClusterContext();
    for (const resource of plan.resources)
      if (resource.kind === 'namespace' || resource.kind === 'pv')
        assert.equal(await api.json('GET', resource.apiPath), null);
    assert.equal(await state.application.read(), null);
    await cloud.assertReleased();
    delete gate.retainedRecoveryStep;
    return { outcome: 'passed', namespaceUid: plan.scope.namespaceUid, deleteRequests, physicalAbsenceVerified: true };
  } finally {
    state.api = api;
  }
}
