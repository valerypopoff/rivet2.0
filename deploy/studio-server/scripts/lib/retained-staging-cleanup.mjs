import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { executionSampleCommand, KubernetesExecFailed } from './execution-autoscaler-kubernetes.mjs';
import { settleStagingProcesses } from './reusable-staging-cleanup.mjs';
import { qualificationHash } from './runtime-qualification-execution.mjs';
import { preserveRetainedDataHistory, noteStagingReadFailure } from './staging-data-provenance.mjs';
import { retainedStagingReuseEvidence } from './retained-staging-reuse.mjs';

export async function settleRetainedStaging(state, owner, wait) {
  await state.claimCleanup(owner);
  if (!(await state.application.reconcileAcquisition())) {
    await state.change((record) => {
      record.phase = 'settled';
      record.acceptedWorkSettled = true;
      record.retainedCleanup = {
        phase: 'not-acquired',
        operationId: state.operation.operationId,
        healthy: false,
        dataCleaned: true,
      };
    });
    return [];
  }
  if (state.operation.recovery) {
    const { record } = await state.read();
    const jobs = await state.api.json('GET', `/apis/batch/v1/namespaces/${record.namespace}/jobs?limit=128`);
    assert.ok(
      Array.isArray(jobs?.items) && !jobs.metadata?.continue && jobs.items.length <= 128,
      'Original installation Job inventory is incomplete',
    );
    assert.ok(
      jobs.items.every(
        (job) =>
          !job.metadata.deletionTimestamp &&
          job.status?.conditions?.some((c) => ['Complete', 'Failed'].includes(c.type) && c.status === 'True') &&
          !(job.status.active > 0),
      ),
      'Original installation Job remains active or unconfirmed; preserve staging',
    );
    const children = await state.api.json('GET', `/api/v1/namespaces/${record.namespace}/pods?limit=512`);
    assert.ok(
      Array.isArray(children?.items) && !children.metadata?.continue && children.items.length <= 512,
      'Original installation Job child inventory is incomplete',
    );
    for (const pod of children.items.filter((p) => p.metadata.ownerReferences?.some((o) => o.kind === 'Job'))) {
      // A Job condition/active count alone can precede its container exit. This
      // also covers orphan children whose parent was garbage-collected.
      const stopped = (containers, statuses) =>
        containers.every((c) => {
          const status = statuses?.find((s) => s.name === c.name);
          return status?.state?.terminated && !status.state.running && !status.state.waiting;
        });
      assert.ok(
        ['Succeeded', 'Failed'].includes(pod.status?.phase) &&
          stopped(pod.spec.containers, pod.status.containerStatuses) &&
          stopped(pod.spec.initContainers ?? [], pod.status.initContainerStatuses),
        'Original installation Job child remains active or unconfirmed; preserve staging',
      );
    }
  }
  await settleStagingProcesses(state, wait);
  await waitForRetainedAcceptedWork(state, wait);
  await state.change((current) => {
    current.phase = 'settled';
    current.inventory = [];
    current.acceptedWorkSettled = true;
  });
  return [];
}

// A Pod keeps its UID across container restarts. Bind the gauge to the running
// container before and after the exec. Drained owners need not be Ready.
function retainedWorkContainer(pod) {
  if (pod.metadata.deletionTimestamp || pod.status?.phase !== 'Running') return null;
  const name = pod.metadata.labels['app.kubernetes.io/component'] === 'backend' ? 'backend' : 'api';
  const container = pod.spec.containers.find((item) => item.name === name);
  assert.ok(container, 'Retained work container is missing');
  const profile = container.env?.find((item) => item.name === 'RIVET_API_PROFILE');
  // Split control does not own published executions. It still participates in membership checks.
  if (name === 'backend' && profile?.value === 'control' && !profile.valueFrom) return { name, id: null };
  const status = pod.status.containerStatuses?.find((item) => item.name === name);
  if (
    !status?.state?.running ||
    typeof status.containerID !== 'string' ||
    !status.containerID.trim() ||
    status.started === false ||
    (container.startupProbe && status.started !== true)
  )
    return null;
  return { name, id: status.containerID };
}

/** Read-only accepted-work proof, also used by explicit cleanup-only recovery. */
export async function waitForRetainedAcceptedWork(state, wait, { inspectQuarantine = false } = {}) {
  const { record } = await state.read(),
    ns = encodeURIComponent(record.namespace);
  if (inspectQuarantine) assert.ok(record.fixtureFolder && record.retainedCleanup?.phase === 'quarantined');
  if (record.fixtureFolder && (inspectQuarantine || !['idle', 'quarantined'].includes(record.retainedCleanup?.phase)))
    await wait('retained staging accepted work completion', async () => {
      const selector = encodeURIComponent(`app.kubernetes.io/instance=${record.release}`);
      const inventory = async (group, kind) => {
        const list = await state.api.json('GET', `/${group}/namespaces/${ns}/${kind}?labelSelector=${selector}`);
        assert.ok(Array.isArray(list?.items) && !list.metadata?.continue, `Retained ${kind} inventory is incomplete`);
        return list.items;
      };
      const listOwners = async () =>
        (await inventory('api/v1', 'pods')).filter((pod) =>
          ['backend', 'execution'].includes(pod.metadata.labels?.['app.kubernetes.io/component']),
        );
      const pods = await listOwners();
      if (!pods.length) return false;
      const controllers = (
        await Promise.all(['statefulsets', 'deployments'].map((kind) => inventory('apis/apps/v1', kind)))
      ).flat();
      const owners = new Map();
      let sampledOwner = false;
      for (const pod of pods) {
        assert.ok(
          pod.metadata.ownerReferences?.some(
            (ref) =>
              ref.controller &&
              controllers.some(
                (controller) => controller.metadata.uid === ref.uid && controller.metadata.name === ref.name,
              ),
          ),
          'Retained work owner is foreign',
        );
        const container = retainedWorkContainer(pod);
        if (!container) return false;
        const uid = pod.metadata.uid;
        assert.ok(typeof uid === 'string' && uid && !owners.has(uid), 'Retained work owner UID is missing or repeated');
        owners.set(uid, container.id);
        if (container.id === null) continue;
        let metrics;
        try {
          metrics = await state.api.exec(
            `/api/v1/namespaces/${ns}/pods/${encodeURIComponent(pod.metadata.name)}/exec`,
            executionSampleCommand(8080),
            { container: container.name },
          );
        } catch (error) {
          noteStagingReadFailure(error, 'accepted-work-metrics');
          // The supervisor's livez startup probe can pass before the API's
          // metrics listener exists. Only this failed read on an unready owner
          // may wait again; it never proves zero work or replays a mutation.
          if (
            !(error instanceof KubernetesExecFailed) ||
            error.exitCode !== 1 ||
            pod.status.conditions?.some((condition) => condition.type === 'Ready' && condition.status === 'True')
          )
            throw error;
          const current = (await listOwners()).find((item) => item.metadata.name === pod.metadata.name);
          assert.equal(current?.metadata.uid, pod.metadata.uid, 'Retained work owner changed during metrics read');
          assert.ok(!current.metadata.deletionTimestamp, 'Retained work owner is being removed');
          return false;
        }
        const samples = metrics
          .split('\n')
          .filter((line) => /^rivet_published_execution_active_runs(?:\{| )/.test(line));
        assert.equal(samples.length, 1, 'Accepted work inventory is unconfirmed');
        const active = Number(samples[0].trim().split(/\s+/).at(-1));
        assert.ok(Number.isFinite(active) && active >= 0);
        if (active > 0) return false;
        sampledOwner = true;
      }
      if (!sampledOwner) return false;
      for (const pod of await listOwners()) {
        const container = retainedWorkContainer(pod);
        if (!container || owners.get(pod.metadata.uid) !== container.id) return false;
        owners.delete(pod.metadata.uid);
      }
      return owners.size === 0;
    });
}

function assertFixtureOrigins(creations, owned) {
  if (creations) {
    assert.ok(
      creations.every((i) => i.receipt),
      'Unacknowledged fixture write requires inspection',
    );
    const origins = new Map(
      creations.filter((i) => i.kind === 'project').map((i) => [i.receipt.id, i.receipt.relativePath]),
    );
    for (const project of owned) {
      assert.ok(
        origins.has(project.id) && origins.get(project.id) === project.relativePath,
        'Unexpected project in the owned staging fixture folder',
      );
      origins.delete(project.id);
    }
    assert.equal(origins.size, 0, 'Original fixture inventory is incomplete');
  }
}

async function cleanupFixtureProjects(state, gate, folder) {
  assert.ok(Array.isArray(folder.projects) && Array.isArray(folder.folders));
  assert.equal(folder.folders.length, 0, 'Unexpected nested fixture folder');
  const owned = folder.projects;
  let { record } = await state.read();
  // Once deletion starts, compare origins with the original frozen inventory.
  // The checks below reconcile missing live projects against their individual write intents.
  assertFixtureOrigins(record.fixtureCreations, record.fixtureProjects ?? owned);
  if (!record.fixtureProjects) {
    const projects = owned.map(({ id, relativePath, revisionId }) => {
      assert.ok(id && revisionId && path.posix.dirname(relativePath) === folder.relativePath);
      return { id, relativePath, revisionId };
    });
    await state.change((current) => {
      current.fixtureProjects = projects;
    });
    record = (await state.read()).record;
  }
  const projects = record.fixtureProjects;
  assert.ok(
    owned.every((item) => projects.some((p) => p.id === item.id && p.relativePath === item.relativePath)),
    'Fixture project inventory changed during cleanup',
  );
  const write = async (key, route, body) => {
    await state.change((current) => {
      current.fixtureProjectWrites ??= {};
      assert.ok(
        !Object.hasOwn(current.fixtureProjectWrites, key),
        'Fixture write acknowledgement is unknown; observe without replay',
      );
      current.fixtureProjectWrites[key] = { route, body };
    });
    await gate.requestWorkflow(gate.config.baseUrl, route, {
      method: 'POST',
      headers: { 'X-Rivet-Namespace-Intent': '1' },
      body: JSON.stringify(body),
    });
  };
  for (const project of projects) {
    if (!owned.some((item) => item.id === project.id && item.relativePath === project.relativePath)) {
      assert.ok(
        record.fixtureProjectWrites?.[`${project.id}:delete`],
        'Fixture project disappeared without deletion intent',
      );
      continue;
    }
    const snapshot = async () => {
      const value = await gate.requestWorkflow(
        gate.config.baseUrl,
        `/api/workflows/projects/web-apps?relativePath=${encodeURIComponent(project.relativePath)}`,
      );
      assert.equal(value.projectId, project.id, 'Fixture project was replaced');
      assert.equal(value.draftRevisionId, project.revisionId, 'Fixture project changed during cleanup');
      assert.ok(
        typeof value.publicationVersion === 'string' && value.publicationVersion && Array.isArray(value.webApps),
      );
      return value;
    };
    const preconditions = (value) => ({
      expectedProjectId: value.projectId,
      expectedDraftRevisionId: value.draftRevisionId,
      expectedPublicationVersion: value.publicationVersion,
    });
    let current = await snapshot();
    for (const app of current.webApps.filter((item) => item.status !== 'unpublished')) {
      assert.ok(app.uiGraphId);
      await write(`${project.id}:web:${app.uiGraphId}`, '/api/workflows/projects/web-apps/unpublish', {
        relativePath: project.relativePath,
        uiGraphId: app.uiGraphId,
        preconditions: preconditions(current),
      });
      current = await snapshot(); // Every publication mutation advances its version.
    }
    assert.ok(['published', 'unpublished_changes', 'unpublished'].includes(current.project?.settings?.status));
    if (current.project.settings.status !== 'unpublished') {
      await write(`${project.id}:endpoint`, '/api/workflows/projects/unpublish', {
        relativePath: project.relativePath,
        preconditions: preconditions(current),
      });
      current = await snapshot();
    }
    assert.equal(current.project.settings.status, 'unpublished');
    assert.ok(current.webApps.every((item) => item.status === 'unpublished'));
    await write(`${project.id}:delete`, '/api/workflows/namespace/mutate', {
      operationId: randomUUID(),
      expiresAt: new Date(Date.now() + 600000).toISOString(),
      command: { kind: 'delete', itemType: 'project', relativePath: project.relativePath },
      expectedSource: { id: project.id, revisionId: project.revisionId },
    });
  }
}

export async function removeOwnedFixtureFolder(state, gate, record) {
  const tree = await gate.requestWorkflow(gate.config.baseUrl, '/api/workflows/tree');
  assert.ok(Array.isArray(tree.folders));
  const folder = tree.folders.find((item) => item.relativePath === record.fixtureFolder.relativePath);
  if (folder) {
    assert.equal(folder.namespaceId, record.fixtureFolder.namespaceId, 'Fixture folder was replaced');
    assert.ok(!record.fixtureFolderDelete, 'Fixture deletion acknowledgement is unknown; observe without replay');
    // CI's direct callers and normal provider cleanup share this boundary.
    // Explicit quarantine maintenance has its own reviewed/fenced state wrapper.
    if (state.application)
      await preserveRetainedDataHistory(state, gate.readStagingDataProvenance, gate.config.artifactsDir);
    await cleanupFixtureProjects(state, gate, folder);
    const request = {
      operationId: randomUUID(),
      expiresAt: new Date(Date.now() + 600000).toISOString(),
      command: { kind: 'delete', itemType: 'folder', relativePath: folder.relativePath },
      expectedSource: { id: folder.namespaceId },
    };
    await state.change((current) => {
      current.fixtureFolderDelete = request;
    });
    await gate.requestWorkflow(gate.config.baseUrl, '/api/workflows/namespace/mutate', {
      method: 'POST',
      headers: { 'X-Rivet-Namespace-Intent': '1' },
      body: JSON.stringify(request),
    });
  } else assert.ok(record.fixtureFolderDelete, 'Fixture data disappeared without its deletion intent');
  const remaining = await gate.requestWorkflow(gate.config.baseUrl, '/api/workflows/tree');
  assert.ok(!remaining.folders.some((item) => item.relativePath === record.fixtureFolder.relativePath));
}

// Maintenance has its own journal and fence. A failed operation can lose only
// its archived fixtures and never obtains an upgrade or qualification receipt.
export async function cleanQuarantinedStagingFixtures({ state, gate, failed, retained, assertFenced }) {
  const operationId = failed.operation.operationId;
  assert.match(operationId, /^rivet-q-[1-9][0-9]*-[1-9][0-9]*$/);
  assert.ok(failed.closed && failed.cleanupVerified && failed.acceptedWorkSettled && failed.phase === 'cleaned');
  assert.ok(failed.workers.length && failed.workers.every((worker) => worker.closed) && failed.processes.length === 0);
  assert.equal(failed.retainedCleanup.phase, 'quarantined');
  assert.equal(retained.phase, 'quarantined');
  assert.ok(!retained.owner && retained.lastReceipt.healthy === false && retained.lastReceipt.dataCleaned === false);
  assert.equal(retained.lastOperationId, operationId);
  assert.equal(retained.lastReceipt.operationId, operationId);
  assert.equal(retained.namespaceUid, failed.namespaceUid);
  assert.equal(retained.namespace, failed.namespace);
  assert.equal(failed.fixtureFolder.relativePath, operationId);
  assert.ok(failed.fixtureFolder.namespaceId);
  assert.ok(
    !failed.fixtureFolderDelete && !Object.keys(failed.fixtureProjectWrites ?? {}).length,
    'Earlier fixture writes require reconciliation in their own operation',
  );
  await assertFenced();
  const { record } = await state.read();
  assert.deepEqual(record.fixtureFolder, failed.fixtureFolder);
  assert.ok(Array.isArray(record.fixtureProjects), 'Maintenance requires the archived project inventory');
  assertFixtureOrigins(failed.fixtureCreations, record.fixtureProjects);
  const tree = await gate.requestWorkflow(gate.config.baseUrl, '/api/workflows/tree');
  assert.ok(
    Array.isArray(tree.projects) &&
      tree.projects.length === 0 &&
      tree.folders.every((item) => item.relativePath === operationId),
    'The staging application contains data outside the failed fixture folder',
  );
  await removeOwnedFixtureFolder(
    {
      read: () => state.read(),
      change: async (transform) => {
        await assertFenced();
        await state.change(transform);
      },
    },
    {
      config: gate.config,
      requestWorkflow: async (base, route, options) => {
        if (options?.method === 'POST') await assertFenced();
        return gate.requestWorkflow(base, route, options);
      },
    },
    record,
  );
  await assertFenced();
  const after = await gate.requestWorkflow(gate.config.baseUrl, '/api/workflows/tree');
  assert.deepEqual(after.projects, []);
  assert.deepEqual(after.folders, []);
}

export async function cleanupRetainedStaging(
  state,
  gate,
  owner,
  { qualificationPassed = false, recovery = false } = {},
) {
  assert.equal(typeof qualificationPassed, 'boolean');
  const { record } = await state.read();
  assert.ok(
    record.closed && record.cleanupOwner.uid === owner.uid && record.phase === 'settled' && record.acceptedWorkSettled,
  );
  if (['not-acquired', 'idle', 'quarantined'].includes(record.retainedCleanup?.phase)) return record.retainedCleanup;
  let healthy = false,
    dataCleaned = false;
  const recoverable = recovery && state.operation.recovery && gate?.cleanupManifest;
  if (
    (qualificationPassed && record.testPhases?.upgrade?.state === 'acknowledged' && record.fixtureFolder && gate) ||
    recoverable
  ) {
    gate.cleanupOwner = owner;
    await gate.retainedSecrets();
    await gate.loadWorkflowKey();
    if (record.fixtureFolder) await removeOwnedFixtureFolder(state, gate, record);
    else
      assert.ok(
        !record.fixtureFolderIntent && !record.fixtureCreations,
        'Unacknowledged fixture creation blocks automatic recovery',
      );
    dataCleaned = true; // Guarded logical deletion; normal housekeeping owns blob GC.
    await gate.verifyProtectedProxyAvailability();
    if (state.operation.stagingExecutionProfile) await gate.idleRetainedExecutionProfile();
    else await gate.verifyRetainedInstallation(gate.cleanupManifest ?? state.operation.candidate);
    await gate.readyPublic();
    await gate.releaseStoreProtection(owner);
    healthy = true;
  }
  const receipt = await state.application.finish({
    healthy,
    dataCleaned,
    manifestDigest: healthy
      ? recoverable
        ? gate.providerValues.release.production.manifestDigest
        : state.operation.candidateManifestDigest
      : state.operation.predecessorManifestDigest,
  });
  await state.change((current) => {
    current.retainedCleanup = receipt;
  });
  return receipt;
}

export async function verifyRetainedStagingCleanup(state) {
  const { object, record } = await state.read(),
    current = await state.application.read();
  if (current?.record.reuseCompletion && current.record.lastOperationId === state.operation.operationId) {
    retainedStagingReuseEvidence(object, current, { requireProvenance: true });
    // Later reuse is a different result. Do not rewrite the failed receipt or
    // invalidate the original-record hash bound by the maintenance journal.
    return {
      inventoryComplete: true,
      inventoryHash: qualificationHash(record.inventory ?? []),
      resources: [],
      uncertainWrites: 0,
      retainedApplication: record.retainedCleanup,
    };
  }
  if (record.retainedCleanup?.phase === 'not-acquired') {
    assert.equal(await state.application.reconcileAcquisition(), false);
    assert.ok(record.closed && record.acceptedWorkSettled);
    const result = {
      inventoryComplete: true,
      inventoryHash: qualificationHash([]),
      resources: [],
      uncertainWrites: 0,
      retainedApplication: record.retainedCleanup,
    };
    await state.change((value) => {
      value.phase = 'cleaned';
      value.cleanupVerified = true;
    });
    return result;
  }
  const receipt =
    record.retainedCleanup ??
    (current?.record.lastOperationId === state.operation.operationId ? current.record.lastReceipt : null);
  assert.ok(receipt && record.closed && record.acceptedWorkSettled);
  // lastReceipt deliberately has no phase. After a lost finish acknowledgement
  // it may be the only available receipt; use the persisted application state.
  if (current.record.phase === 'idle' && state.operation.stagingExecutionProfile)
    assert.equal(record.executionProfileTransitions?.idle?.state, 'settled', 'Idle execution profile was not verified');
  if (current.record.phase === 'idle' && record.storeDisruptionGuards)
    assert.equal(record.storeDisruptionGuards.phase, 'released', 'Staging stores are still protected after cleanup');
  assert.equal(current.object.metadata.uid, record.retainedApplication.uid);
  assert.equal(current.record.lastOperationId, state.operation.operationId);
  assert.ok(['idle', 'quarantined'].includes(current.record.phase) && !current.record.owner);
  const namespace = await state.namespace();
  assert.equal(namespace?.metadata.uid ?? null, record.namespaceUid, 'Retained application namespace changed');
  const result = {
    inventoryComplete: true,
    inventoryHash: qualificationHash([]),
    resources: [],
    uncertainWrites: 0,
    retainedApplication: {
      ...receipt,
      namespaceUid: record.namespaceUid,
      phase: current.record.phase,
      dataDeletion: receipt.dataCleaned ? 'logical' : 'quarantined',
    },
  };
  await state.change((value) => {
    value.phase = 'cleaned';
    value.cleanupVerified = true;
    value.retainedCleanup = result.retainedApplication;
  });
  return result;
}
