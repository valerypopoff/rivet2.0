import assert from 'node:assert/strict';
import { qualificationHash } from './runtime-qualification-execution.mjs';
import { readStagingDataProvenance, provenanceBytesHash } from './staging-data-provenance.mjs';
import { inspectRetainedReset, executeRetainedReset, RETAINED_RESET } from './retained-staging-maintenance.mjs';
import { maintenanceJournal } from '../maintain-retained-staging.mjs';
import { waitForRetainedAcceptedWork } from './retained-staging-cleanup.mjs';
import { managedGateSignal, withManagedGateSignal } from './managed-gate-command.mjs';
import { drainRetainedReset, verifyRetainedResetWriters } from './reusable-staging-cleanup.mjs';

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

// CI owns this disposable installation and explicitly authorizes preparation.
// Real maintenance keeps its separate approval and immutable deletion plan.
async function prepareCiRetainedWriters(original, assertOriginal, readResources, cloud, wait) {
  assert.equal(original.settings.projectId, 'kind-only');
  await assertOriginal();
  const { record } = await original.read();
  const resources = await readResources();
  await original.change((r) => {
    assert.equal(r.writerPreparation, undefined, 'Writer preparation must not be replayed');
    r.writerPreparation = {
      maintenanceKind: RETAINED_RESET,
      phase: 'settling',
      closed: true,
      namespace: record.namespace,
      namespaceUid: record.namespaceUid,
      release: record.release,
      processes: [],
      workers: [],
      inventory: resources,
      approval: { kind: 'owned-kind-fixture-preparation', operationId: original.operation.operationId },
    };
  });
  const state = {
    ...original,
    operation: original.operation,
    settings: original.settings,
    namespace: () => original.namespace(),
    read: async () => ({ record: (await original.read()).record.writerPreparation }),
    change: async (fn) => {
      await assertOriginal();
      return original.change((r) => fn(r.writerPreparation));
    },
    api: {
      ...original.api,
      json: async (method, resource, ...args) => {
        if (method !== 'GET') {
          await assertOriginal();
          assert.notEqual(
            resource,
            `/api/v1/namespaces/${record.namespace}`,
            'Preparation cannot delete its namespace',
          );
        }
        return original.api.json(method, resource, ...args);
      },
      exec: async (...args) => {
        await assertOriginal();
        return original.api.exec(...args);
      },
    },
  };
  const inventory = async (_state, _cloud, { settlement } = {}) => {
    if (settlement) {
      assert.ok(settlement.length && settlement.every((owner) => owner.state === 'drained'));
      await state.change((r) => {
        r.phase = 'settled';
        r.settlement = settlement;
      });
    } else {
      const known = new Map(resources.map((resource) => [resource.id, resource]));
      for (const current of await readResources()) assert.deepEqual(current, known.get(current.id));
    }
    return resources;
  };
  await drainRetainedReset(state, cloud, wait, inventory);
  return { state, proof: await verifyRetainedResetWriters(state) };
}

/** Real API/storage coverage of the existing maintenance engine, confined to
 * the owned disposable Kind installation. The local-path volume and ConfigMap
 * lock substitutions are not GKE disk, Gateway or Cloud Storage evidence. */
export async function qualifyCiRetainedRecovery(gate, createRegistry, wait) {
  delete gate.retainedRecoveryObservation;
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
  step('quarantine');
  await state.change((r) => {
    r.closed = true;
    r.acceptedWorkSettled = true;
    r.cleanupVerified = true;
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
  let journal, plan;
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
  let deleteAcknowledgements = 0;
  let outcome = 'pending';
  const observe = async () => {
    const observation = { outcome, deleteRequests, deleteAcknowledgements };
    gate.retainedRecoveryObservation = observation;
    const owner = managedGateSignal();
    const cutoff = AbortSignal.timeout(5000);
    const signal = owner ? AbortSignal.any([owner, cutoff]) : cutoff;
    const expected = {
      namespace: original.record.namespaceUid,
      application: original.record.retainedApplication.uid,
      lock: lock.metadata.uid,
    };
    // These optional reads must not replace the first failure, including a
    // cancelled command. Never publish record bodies or command output.
    for (const [name, read] of [
      [
        'journal',
        async () => {
          const record = journal ? (await journal.read()).record : (await state.read()).record.writerPreparation;
          assert.ok(record);
          return {
            phase: record.phase,
            namespaceDeleteIssued: record.namespaceDeleteIssued === true,
            lockReleaseIssued: record.lockReleaseIssued === true,
          };
        },
      ],
      ['namespace', () => api.json('GET', nsPath)],
      ['application', () => api.json('GET', appPath)],
      ['lock', () => api.json('GET', lockPath)],
    ]) {
      try {
        signal.throwIfAborted();
        const value = await withManagedGateSignal(signal, read);
        assert.ok(name === 'journal' || value === null || value?.metadata?.uid);
        observation[name] =
          name === 'journal'
            ? value
            : {
                present: value !== null,
                expectedUid: value?.metadata.uid === expected[name],
                deleting: Boolean(value?.metadata.deletionTimestamp),
              };
      } catch {
        observation[name] = { unavailable: true };
      }
    }
  };
  state.api = {
    ...api,
    json: async (method, resource, ...args) => {
      if (method === 'DELETE' && resource === nsPath) {
        assert.equal(deleteRequests, 0, 'Namespace DELETE must never be replayed');
        deleteRequests++;
        await api.json(method, resource, ...args);
        deleteAcknowledgements++;
        throw lostReply;
      }
      return api.json(method, resource, ...args);
    },
  };
  try {
    step('prepare-writers');
    const writers = await prepareCiRetainedWriters(state, assertOriginal, readResources, cloud, wait);
    step('read-baseline');
    const baseline = await readStagingDataProvenance(state);
    assert.deepEqual(
      await verifyRetainedResetWriters(writers.state),
      writers.proof,
      'Writer ownership changed while capturing the frozen inventory',
    );
    await state.change((r) => {
      assert.equal(r.dataProvenance, undefined, 'Recovery evidence must not be replaced');
      r.dataProvenance = {
        baseline: { sha256: provenanceBytesHash(baseline) },
        settled: { sha256: provenanceBytesHash(baseline) },
        writerSettlement: { ...writers.proof, snapshotHash: provenanceBytesHash(baseline) },
      };
      r.writerPreparation.snapshotHash = provenanceBytesHash(baseline);
    });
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
    plan = await inspectRetainedReset(options);
    step('create-journal');
    journal = await maintenanceJournal(state.api, state.settings.controlNamespace, plan, { create: true });
    const approval = {
      kind: RETAINED_RESET,
      scope: plan.scope,
      provenance: plan.provenance,
      approved: true,
      startsAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 5 * 60000).toISOString(),
    };
    const execute = () => executeRetainedReset({ ...options, plan, approval, journal, cloud, wait });
    step('inject-lost-delete');
    let injected = false;
    try {
      await execute();
    } catch (error) {
      injected = error === lostReply;
      outcome = injected
        ? 'injected-lost-reply'
        : deleteRequests === 0
          ? 'rejected-before-delete'
          : deleteAcknowledgements === 0
            ? 'delete-unacknowledged'
            : 'unexpected-after-acknowledgement';
      if (!injected) throw error; // Preserve the original cause; never resume it.
    }
    if (!injected) {
      outcome = 'resolved-without-injection';
      assert.fail('Retained reset resolved without the expected lost DELETE acknowledgement');
    }
    step('resume-reset');
    outcome = 'resume-failed';
    const result = await execute(); // Observe the durable intent; never send DELETE again.
    assert.equal(deleteRequests, 1);
    assert.equal(deleteAcknowledgements, 1);
    assert.equal(result.qualificationPassed, false);
    assert.equal((await journal.read()).record.phase, 'complete');
    step('verify-absence');
    await gate.assertClusterContext();
    for (const resource of plan.resources)
      if (resource.kind === 'namespace' || resource.kind === 'pv')
        assert.equal(await api.json('GET', resource.apiPath), null);
    assert.equal(await state.application.read(), null);
    await cloud.assertReleased();
    outcome = 'passed';
    delete gate.retainedRecoveryStep;
    return {
      outcome: 'passed',
      namespaceUid: plan.scope.namespaceUid,
      deleteRequests,
      physicalAbsenceVerified: true,
      writerSettlement: plan.writerSettlement,
    };
  } catch (error) {
    if (outcome === 'pending') outcome = 'rejected-before-delete';
    await observe().catch(() => {});
    throw error;
  } finally {
    state.api = api;
  }
}
