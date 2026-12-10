import { qualificationSettingsFixture } from './test-fixtures/provider-settings.mjs';
import { retained } from './test-fixtures/retained-staging.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { actor } from './test-fixtures/reusable-staging.mjs';
import { ReusableStagingState, stagingOwner } from './lib/reusable-staging-state.mjs';
import { cleanupStaging } from './lib/reusable-staging-cleanup.mjs';
import { retainedApplicationSettings } from './lib/retained-staging-application.mjs';
import { providerProgressStep } from './lib/provider-progress.mjs';
import { qualificationHash } from './lib/runtime-qualification-execution.mjs';
import { checkedRetainedDataHistory } from './lib/retained-data-history.mjs';
import { executeProviderPhase } from './qualification/provider-entry.mjs';
import { fileURLToPath } from 'node:url';
import { KubernetesExecFailed, KubernetesExecOutcomeUnknown } from './lib/execution-autoscaler-kubernetes.mjs';
import {
  createStudioServerReleaseManifest,
  promoteStudioServerReleaseManifest,
  getStudioServerReleaseManifestDigest,
} from './lib/studio-server-release-manifest.mjs';
import {
  settleRetainedStaging,
  waitForRetainedAcceptedWork,
  cleanupRetainedStaging,
  cleanQuarantinedStagingFixtures,
  verifyRetainedStagingCleanup,
} from './lib/retained-staging-cleanup.mjs';

const previous = 'sha256:' + 'a'.repeat(64),
  candidate = 'sha256:' + 'b'.repeat(64);

test('long-lived fixture needs a new janitor observation before admission', async (t) => {
  const f = await retained(t);
  const healthIdentity = structuredClone(f.objects.get(f.health).metadata);
  const staleAt = Date.now() - 61000;
  f.publishJanitorHealth(staleAt);
  await assert.rejects(f.state.arm(actor), /janitor is not freshly healthy/);
  assert.equal(JSON.parse(f.objects.get(f.health).data.health).observedAt, staleAt, 'Reads must not refresh health');
  f.publishJanitorHealth();
  assert.equal(f.objects.get(f.health).metadata.uid, healthIdentity.uid);
  assert.equal(f.objects.get(f.health).metadata.creationTimestamp, healthIdentity.creationTimestamp);
  assert.notEqual(f.objects.get(f.health).metadata.resourceVersion, healthIdentity.resourceVersion);
  await f.state.arm(actor);
  assert.equal((await f.state.read()).record.operation.operationId, f.state.operation.operationId);
});

for (const fault of ['missing origin', 'incomplete namespace history', 'phase-only idle'])
  test(`retained reuse rejects ${fault} before acquiring the application`, async (t) => {
    const f = await retained(t);
    await f.state.arm(actor);
    const ns = await f.state.namespace({ create: true });
    const original = await f.state.read();
    await f.state.change((r) => {
      r.dataProvenanceOrigin = {
        namespaceUid: ns.metadata.uid,
        registryUid: original.object.metadata.uid,
        operationId: r.operation.operationId,
      };
      r.fixtureNamespaceReceiptIds = [];
      r.closed = true;
      r.phase = 'cleaned';
      r.cleanupVerified = true;
      if (fault === 'missing origin') delete r.dataProvenanceOrigin;
      if (fault === 'incomplete namespace history') r.fixtureNamespaceReceiptIds = Array(10001).fill('old');
    });
    await f.state.application.finish({
      healthy: fault !== 'phase-only idle',
      dataCleaned: true,
      manifestDigest: candidate,
    });
    const current = await f.state.application.read();
    if (fault === 'phase-only idle') {
      current.record.phase = 'idle';
      current.record.manifestDigest = candidate;
      f.objects.get(f.state.application.path).data.record = JSON.stringify(current.record);
    }
    const next = f.make('rivet-q-124-1', candidate);
    next.operation.recovery = { contract: 'actor-loss-recovery-v1' };
    const before = f.requests.length;
    await assert.rejects(
      next.application.matchingPredecessor(await next.application.read()),
      /origin|namespace receipt history|idle.*receipt/i,
    );
    assert.ok(f.requests.slice(before).every((r) => r.method === 'GET'));
    assert.equal((await f.state.application.read()).record.owner, undefined);
  });

// Publication/acknowledgement tests below begin after the independent history
// preservation boundary. Its producer and failure cases have their own tests.
function acknowledgedEmptyHistory(record) {
  record.retainedDataHistory = {
    protocol: 1,
    namespaceUid: record.namespaceUid,
    applicationUid: record.retainedApplication.uid,
    applicationNonce: record.creationNonce,
    capturedByOperationId: record.operation.operationId,
    rows: {},
    objects: [],
  };
  record.retainedDataHistorySeal = qualificationHash(record.retainedDataHistory);
}

test('quarantine maintenance fences every fixture write and preserves the failed operation', async () => {
  const id = 'rivet-q-101-1';
  const folder = { relativePath: id, namespaceId: 'folder-id', folders: [], projects: [] };
  const failed = {
    operation: { operationId: id },
    phase: 'cleaned',
    closed: true,
    cleanupVerified: true,
    acceptedWorkSettled: true,
    workers: [{ closed: true }],
    processes: [],
    retainedCleanup: { phase: 'quarantined' },
    fixtureFolder: { relativePath: id, namespaceId: folder.namespaceId },
    namespace: 'rivet-staging-fixture',
    namespaceUid: 'ns',
  };
  const retained = {
    phase: 'quarantined',
    namespace: failed.namespace,
    namespaceUid: 'ns',
    lastOperationId: id,
    lastReceipt: { operationId: id, healthy: false, dataCleaned: false },
  };
  const original = structuredClone([failed, retained]);
  let stored, foreign, stopOnIntent, folders, posted;
  const start = () => {
    stored = { fixtureFolder: structuredClone(failed.fixtureFolder), fixtureProjects: [] };
    foreign = false;
    stopOnIntent = false;
    folders = [folder];
    posted = 0;
  };
  const state = {
    read: async () => ({ record: structuredClone(stored) }),
    change: async (transform) => transform(stored),
  };
  const assertFenced = async () => {
    assert.ok(!(stopOnIntent && stored.fixtureFolderDelete), 'maintenance lock changed');
  };
  const gate = {
    config: { baseUrl: 'https://staging.invalid' },
    requestWorkflow: async (_base, route, options) => {
      if (!options) return { projects: foreign ? [{ id: 'unowned' }] : [], folders };
      assert.equal(route, '/api/workflows/namespace/mutate');
      assert.deepEqual(JSON.parse(options.body).expectedSource, { id: folder.namespaceId });
      posted++;
      folders = [];
    },
  };
  const clean = () => cleanQuarantinedStagingFixtures({ state, gate, failed, retained, assertFenced });
  start();
  foreign = true;
  await assert.rejects(clean(), /outside the failed fixture/);
  assert.equal(posted, 0);
  start();
  stopOnIntent = true;
  await assert.rejects(clean(), /maintenance lock changed/);
  assert.ok(stored.fixtureFolderDelete);
  stopOnIntent = false;
  await assert.rejects(clean(), /observe without replay/);
  assert.equal(posted, 0);
  start();
  await clean();
  assert.equal(posted, 1);
  start();
  await assert.rejects(
    cleanQuarantinedStagingFixtures({
      state,
      gate,
      failed: { ...failed, fixtureCreations: [{ kind: 'export' }] },
      retained,
      assertFenced,
    }),
    /Unacknowledged fixture write/,
  );
  assert.equal(posted, 0);
  assert.deepEqual([failed, retained], original);
});

test('publication-aware retention has an explicit compatibility marker before provider setup', () => {
  const names = { namespace: 'rivet-staging-persistent', recordName: 'rivet-staging-application' };
  for (const protocol of [1, 2])
    assert.deepEqual(retainedApplicationSettings({ protocol, ...names }), { protocol, ...names });
  assert.throws(() => retainedApplicationSettings({ protocol: 3, ...names }), /Unsupported/);
});
for (const interrupted of [false, true])
  test(`shared retained staging carries verified access and receipt ownership (interrupted acquisition: ${interrupted})`, async (t) => {
    const f = await retained(t, undefined, true);
    const runActor = { ...actor, namespace: f.state.settings.runnerNamespace };
    await f.state.arm(runActor);
    const namespace = await f.state.namespace({ create: true });
    const access = (await f.state.read()).record.namespaceAccess;
    await f.state.change((r) => {
      r.fixtureNamespaceReceiptIds = ['prior-live'];
      r.inheritedNamespaceReceiptIds = ['already-pruned'];
      r.fixtureFolderIntent = 'folder-create';
      r.fixtureCreations = [{ requestId: 'project-create' }];
      r.fixtureProjectWrites = {
        delete: { route: '/api/workflows/namespace/mutate', body: { operationId: 'project-delete' } },
      };
      r.fixtureFolderDelete = { operationId: 'folder-delete' };
    });
    assert.equal(Object.keys(access).length, 2);
    await f.state.application.finish({ healthy: true, dataCleaned: true, manifestDigest: candidate });
    await f.state.change((r) => {
      r.closed = true;
      r.cleanupVerified = true;
      r.phase = 'cleaned';
    });
    let next = f.make('rivet-q-124-1', candidate);
    const json = f.api.json.bind(f.api);
    if (interrupted)
      f.api.json = async (method, url, body) => {
        if (method === 'PUT' && url.endsWith('/rivet-q-124-1') && JSON.parse(body.data.record).retainedApplication)
          throw Error('lost bookkeeping');
        return json(method, url, body);
      };
    if (interrupted) {
      await assert.rejects(next.arm(runActor), /lost bookkeeping/);
      f.api.json = json;
      next = new ReusableStagingState(f.api, next.settings, next.operation);
      assert.equal(await next.application.reconcileAcquisition(), true);
    } else await next.arm(runActor);
    assert.equal((await next.namespace()).metadata.uid, namespace.metadata.uid);
    assert.deepEqual((await next.read()).record.namespaceAccess, access);
    assert.deepEqual((await next.read()).record.inheritedNamespaceReceiptIds, [
      'folder-create',
      'folder-delete',
      'prior-live',
      'project-create',
      'project-delete',
    ]);
    assert.equal(f.requests.filter((r) => r.method === 'POST' && r.pathname.endsWith('/rolebindings')).length, 2);
    const bindingPath = `/apis/rbac.authorization.k8s.io/v1/namespaces/${namespace.metadata.name}/rolebindings/rivet-qualification-actor`;
    const binding = f.objects.get(bindingPath);
    binding.metadata.uid = 'replaced-binding';
    const fresh = new ReusableStagingState(f.api, next.settings, next.operation);
    await assert.rejects(fresh.namespace(), /Namespace access was replaced/);
  });

for (const changed of ['missing access', 'namespace', 'application', 'nonce'])
  test(`retained acquisition rejects unverified previous ${changed}`, async (t) => {
    const f = await retained(t, undefined, true);
    await f.state.arm({ ...actor, namespace: f.state.settings.runnerNamespace });
    await f.state.namespace({ create: true });
    await f.state.application.finish({ healthy: true, dataCleaned: true, manifestDigest: candidate });
    await f.state.change((r) => {
      r.closed = true;
      r.cleanupVerified = true;
      if (changed === 'missing access') delete r.namespaceAccess;
      if (changed === 'namespace') r.namespaceUid = 'different-namespace';
      if (changed === 'application') r.retainedApplication.uid = 'different-application';
      if (changed === 'nonce') r.creationNonce = 'different-nonce';
    });
    const next = f.make('rivet-q-124-1', candidate);
    await assert.rejects(
      next.arm({ ...actor, namespace: next.settings.runnerNamespace }),
      /not confirmed|differs from installed production|terminal handoff is incomplete/,
    );
    assert.equal((await f.state.application.read()).record.phase, 'idle');
  });

test('a lost finish receipt cannot skip execution-profile settlement verification', async (t) => {
  const profile = { minReplicas: 1, maxActiveRunsPerPod: 4, requests: { cpu: '500m', memory: '1Gi' } };
  const { state } = await retained(t, profile);
  await state.arm(actor);
  await state.namespace({ create: true });
  await state.claimCleanup(actor);
  await state.change((record) => {
    record.phase = 'settled';
    record.acceptedWorkSettled = true;
  });
  // Finish committed, but its per-attempt receipt was not acknowledged.
  await state.application.finish({ healthy: true, dataCleaned: true, manifestDigest: candidate });
  assert.equal((await state.read()).record.retainedCleanup, undefined);
  await assert.rejects(verifyRetainedStagingCleanup(state), /Idle execution profile was not verified/);
  await state.change((record) => {
    record.executionProfileTransitions = { idle: { state: 'settled' } };
  });
  const verified = await verifyRetainedStagingCleanup(state);
  assert.equal(verified.retainedApplication.phase, 'idle');
});

async function publishedApplication(t) {
  // These cases verify publication identity, not heartbeat expiry. Keep the
  // fixture's janitor fresh while manifest I/O or host-clock adjustments occur.
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const f = await retained(t);
  const tested = createStudioServerReleaseManifest({
    rootDir: fileURLToPath(new URL('../../../', import.meta.url)),
    source: { repository: 'example/rivet', ref: 'refs/heads/main', sha: 'a'.repeat(40) },
    images: Object.fromEntries(
      ['api', 'web', 'proxy', 'executor'].map((name) => [
        name,
        {
          repository: `registry.test/${name}`,
          digest: `sha256:${'c'.repeat(64)}`,
        },
      ]),
    ),
    candidateEvidence: { workflow: 'Build Images', runId: '123', runAttempt: 1 },
    createdAt: '2026-11-05T12:00:00.000Z',
  });
  const published = promoteStudioServerReleaseManifest(tested, {
    promotionEvidence: { workflow: 'Publish qualified exact release', runId: '124', runAttempt: 1 },
    promotedAt: '2026-11-05T13:00:00.000Z',
  });
  const testedDigest = getStudioServerReleaseManifestDigest(tested),
    publishedDigest = getStudioServerReleaseManifestDigest(published);
  assert.notEqual(testedDigest, publishedDigest);
  const state = f.make('rivet-q-123-1', previous, { candidate: tested, candidateManifestDigest: testedDigest });
  await state.arm(actor);
  const namespace = await state.namespace({ create: true });
  await state.application.finish({ healthy: true, dataCleaned: true, manifestDigest: testedDigest });
  await state.change((record) => {
    record.closed = true;
    record.phase = 'cleaned';
    record.cleanupVerified = true;
  });
  return { f, tested, published, publishedDigest, state, namespace };
}

test('the next release reuses the tested application after publication changes its manifest digest', async (t) => {
  const { f, tested, published, publishedDigest, namespace } = await publishedApplication(t);
  const next = f.make('rivet-q-124-1', publishedDigest, { previous: published });
  await next.arm(actor);
  assert.equal((await next.namespace()).metadata.uid, namespace.metadata.uid);
  assert.deepEqual((await next.read()).record.retainedApplication.predecessorManifest, tested);
  // An image, schema, source, chart, lineage or original build change is a
  // different application, even when publication metadata also changed.
});

for (const [name, mutate] of [
  [
    'image',
    (m) => {
      m.images.api.digest = `sha256:${'d'.repeat(64)}`;
    },
  ],
  [
    'chart',
    (m) => {
      m.chart.contentDigest = `sha256:${'d'.repeat(64)}`;
    },
  ],
  [
    'source',
    (m) => {
      m.source.sha = 'd'.repeat(40);
    },
  ],
  [
    'schema',
    (m) => {
      m.database.managedWorkflowSchema.version++;
    },
  ],
  [
    'original build',
    (m) => {
      m.evidence.candidate.runId = '999';
    },
  ],
])
  test(`publication cannot hide a changed retained application ${name}`, async (t) => {
    const { f, published } = await publishedApplication(t);
    const changed = structuredClone(published);
    mutate(changed);
    const rejected = f.make('rivet-q-124-1', getStudioServerReleaseManifestDigest(changed), { previous: changed });
    await assert.rejects(rejected.arm(actor), /differs from installed production/);
  });

test('lost acquisition bookkeeping recovers the same publication-bound predecessor without acquiring again', async (t) => {
  const { f, tested, published, publishedDigest } = await publishedApplication(t);
  const next = f.make('rivet-q-124-1', publishedDigest, { previous: published });
  const json = f.api.json.bind(f.api);
  f.api.json = async (method, url, body) => {
    if (method === 'PUT' && url.endsWith('/rivet-q-124-1') && JSON.parse(body.data.record).retainedApplication)
      throw Error('acquisition bookkeeping interrupted');
    return json(method, url, body);
  };
  await assert.rejects(next.arm(actor), /bookkeeping interrupted/);
  f.api.json = json;
  const recovered = new ReusableStagingState(f.api, next.settings, next.operation);
  assert.equal(await recovered.application.reconcileAcquisition(), true);
  assert.deepEqual((await recovered.read()).record.retainedApplication.predecessorManifest, tested);
  assert.equal((await recovered.application.owned()).record.owner.operationId, next.operation.operationId);
});

test('success retains namespace identity and admits only the exact next production predecessor', async (t) => {
  const f = await retained(t),
    state = f.state;
  await state.arm(actor);
  const namespace = await state.namespace({ create: true });
  await state.application.finish({ healthy: true, dataCleaned: true, manifestDigest: candidate });
  await state.change((record) => {
    record.closed = true;
    record.phase = 'cleaned';
    record.cleanupVerified = true;
  });
  const next = f.make('rivet-q-124-1', candidate);
  await next.arm(actor);
  assert.equal((await next.namespace()).metadata.uid, namespace.metadata.uid);
  assert.equal((await next.read()).record.retainedApplication.bootstrap, false);
  assert.equal(
    f.requests.filter((request) => request.method === 'POST' && request.pathname === '/api/v1/namespaces').length,
    1,
  );
  await assert.rejects(cleanupStaging(next, actor), /must never be deleted/);
  assert.equal(
    f.requests.some((request) => request.method === 'DELETE'),
    false,
  );
});

test('normal and reconciled acquisition carry the exact acknowledged history seal', async (t) => {
  for (const lost of [false, true]) {
    const f = await retained(t);
    await f.state.arm(actor);
    await f.state.namespace({ create: true });
    await f.state.change((record) => {
      acknowledgedEmptyHistory(record);
      record.retainedDataHistory.objects.push('workflows/owned');
      record.retainedDataHistorySeal = qualificationHash(record.retainedDataHistory);
    });
    const original = (await f.state.read()).record;
    await f.state.application.finish({ healthy: true, dataCleaned: true, manifestDigest: candidate });
    await f.state.change((record) => Object.assign(record, { closed: true, phase: 'cleaned', cleanupVerified: true }));
    let next = f.make('rivet-q-124-1', candidate);
    const json = f.api.json.bind(f.api);
    if (lost) {
      f.api.json = async (method, url, body) => {
        if (method === 'PUT' && url.endsWith('/rivet-q-124-1') && JSON.parse(body.data.record).retainedApplication)
          throw Error('bookkeeping reply lost');
        return json(method, url, body);
      };
      await assert.rejects(next.arm(actor), /bookkeeping reply lost/);
      f.api.json = json;
      next = new ReusableStagingState(f.api, next.settings, next.operation);
      assert.equal(await next.application.reconcileAcquisition(), true);
    } else await next.arm(actor);
    const result = (await next.read()).record;
    assert.equal(result.retainedDataHistorySeal, original.retainedDataHistorySeal);
    assert.deepEqual(checkedRetainedDataHistory(result), original.retainedDataHistory);
  }
});

test('a completed predecessor cannot pass off inherited history as its own capture', async (t) => {
  const f = await retained(t);
  await f.state.arm(actor);
  await f.state.namespace({ create: true });
  await f.state.change((record) => {
    acknowledgedEmptyHistory(record);
    record.retainedDataHistory.capturedByOperationId = 'earlier-operation';
    record.retainedDataHistorySeal = qualificationHash(record.retainedDataHistory);
  });
  await f.state.application.finish({ healthy: true, dataCleaned: true, manifestDigest: candidate });
  await f.state.change((record) => Object.assign(record, { closed: true, phase: 'cleaned', cleanupVerified: true }));
  await assert.rejects(f.make('rivet-q-124-1', candidate).arm(actor), /Previous operation did not capture/);
  assert.equal((await f.state.application.read()).record.phase, 'idle');
});

test('busy and quarantined applications are never automatically reset', async (t) => {
  const f = await retained(t);
  await f.state.arm(actor);
  await f.state.namespace({ create: true });
  await assert.rejects(f.make('rivet-q-124-1').arm(actor), /busy or quarantined/);
  await f.state.application.finish({ healthy: false, dataCleaned: false, manifestDigest: candidate });
  await assert.rejects(f.make('rivet-q-125-1').arm(actor), /busy or quarantined/);
  assert.equal(
    f.requests.some((request) => request.method === 'DELETE'),
    false,
  );
});

test('a healthy staging candidate ahead of production is not silently downgraded', async (t) => {
  const f = await retained(t);
  await f.state.arm(actor);
  await f.state.namespace({ create: true });
  await f.state.application.finish({ healthy: true, dataCleaned: true, manifestDigest: candidate });
  await f.state.change((record) => {
    record.closed = true;
    record.phase = 'cleaned';
    record.cleanupVerified = true;
  });
  await assert.rejects(f.make('rivet-q-124-1', previous).arm(actor), /differs from installed production/);
  assert.equal((await f.state.application.read()).record.phase, 'idle');
  assert.equal(
    f.requests.some((request) => request.method === 'DELETE'),
    false,
  );
});

test('an expired/failed test without accepted fixtures quarantines safely and preserves the entire application', async (t) => {
  const f = await retained(t);
  await f.state.arm(actor);
  const namespace = await f.state.namespace({ create: true });
  const wait = async (_label, check) => {
    assert.ok(await check());
  };
  await settleRetainedStaging(f.state, actor, wait);
  const receipt = await cleanupRetainedStaging(f.state, null, actor);
  assert.equal(receipt.phase, 'quarantined');
  const verified = await verifyRetainedStagingCleanup(f.state);
  assert.equal(verified.retainedApplication.namespaceUid, namespace.metadata.uid);
  assert.equal(verified.retainedApplication.dataCleaned, false);
  assert.equal(verified.resources.length, 0);
  assert.equal(
    f.requests.some((request) => request.method === 'DELETE'),
    false,
  );
});

for (const [profile, missing, active, startup] of [
  ['control', undefined, false],
  ['combined', undefined, false],
  ['control', 'execution', false],
  ['combined', 'backend', false],
  ['control', undefined, true],
  ['control', undefined, false, 'starting'],
  ['combined', undefined, false, 'missing-status'],
  ['combined', undefined, false, 'withdrawn'],
  ['control', undefined, false, 'listener-starting'],
  ['control', undefined, false, 'listener-stuck'],
  ['control', undefined, false, 'ready-exit'],
  ['control', undefined, false, 'unknown-exec'],
  ['control', undefined, false, 'generic-exec'],
  ['control', undefined, false, 'foreign-exit'],
  ['control', undefined, false, 'permission'],
  ['control', undefined, false, 'replaced-on-read'],
  ['control', undefined, false, 'deleting-on-read'],
  ['control', undefined, false, 'restarted-after-zero'],
  ['control', undefined, false, 'terminating-after-zero'],
  ['control', undefined, false, 'stopped-after-zero'],
]) {
  test(`retained settlement follows published-execution capability (${profile}, missing ${missing}, active ${active}, startup ${startup})`, async (t) => {
    const { state, store } = await retained(t);
    await state.arm(actor);
    const namespace = await state.namespace({ create: true });
    await state.change((record) => {
      record.fixtureFolder = { relativePath: 'owned', namespaceId: 'owned-id' };
    });
    const { record } = await state.read(),
      probes = [],
      pods = [];
    const containerStatus = (name, started) => ({
      name,
      containerID: `containerd://${name}-original`,
      state: { running: { startedAt: '2026-11-01T00:00:00Z' } },
      started,
      ready: false,
    });
    for (const role of ['backend', 'execution']) {
      const name = `${record.release}-${role}`;
      const metadata = {
        name,
        namespace: namespace.metadata.name,
        labels: {
          [stagingOwner]: state.operation.operationId,
          'app.kubernetes.io/instance': record.release,
          'app.kubernetes.io/component': role,
        },
      };
      const controller = store(`/apis/apps/v1/namespaces/${namespace.metadata.name}/statefulsets/${name}`, {
        metadata,
      });
      pods.push(
        store(`/api/v1/namespaces/${namespace.metadata.name}/pods/${name}-0`, {
          metadata: {
            ...metadata,
            name: `${name}-0`,
            ownerReferences: [{ name, uid: controller.metadata.uid, controller: true, kind: 'StatefulSet' }],
          },
          spec: {
            containers: [
              {
                name: role === 'backend' ? 'backend' : 'api',
                env: [{ name: 'RIVET_API_PROFILE', value: role === 'backend' ? profile : 'execution' }],
                ...(startup ? { startupProbe: { tcpSocket: { port: 8080 } } } : {}),
              },
            ],
          },
          status: {
            phase: 'Running',
            conditions: [{ type: 'Ready', status: startup === 'ready-exit' ? 'True' : 'False' }],
            ...(startup === 'missing-status'
              ? {}
              : {
                  containerStatuses: [containerStatus(role === 'backend' ? 'backend' : 'api', startup !== 'starting')],
                }),
          },
        }),
      );
    }
    let executionSamples = 0,
      observations = 0;
    const starting = ['starting', 'missing-status'].includes(startup);
    state.api.exec = async (url, _command, options) => {
      assert.ok(!starting || observations > 1, 'A container still running its startup probe cannot report metrics');
      const role = url.includes('-backend-') ? 'backend' : 'execution';
      probes.push(role);
      assert.equal(options.container, role === 'backend' ? 'backend' : 'api');
      if (
        (observations === 1 &&
          [
            'listener-starting',
            'ready-exit',
            'unknown-exec',
            'generic-exec',
            'foreign-exit',
            'permission',
            'replaced-on-read',
            'deleting-on-read',
          ].includes(startup)) ||
        startup === 'listener-stuck'
      ) {
        if (startup === 'unknown-exec')
          throw Object.freeze(new KubernetesExecOutcomeUnknown('Kubernetes exec did not report a successful exit.'));
        if (startup === 'permission') throw Error('Kubernetes exec denied (403)');
        if (startup === 'generic-exec') throw Error('Kubernetes exec did not report a successful exit.');
        if (startup === 'foreign-exit') throw new KubernetesExecFailed(126);
        const pod = pods.find((item) => item.metadata.name.includes(`-${role}-`));
        if (startup === 'replaced-on-read') pod.metadata.uid = 'replacement';
        if (startup === 'deleting-on-read') pod.metadata.deletionTimestamp = new Date().toISOString();
        throw new KubernetesExecFailed(1);
      }
      if (role === missing || (role === 'backend' && profile === 'control')) return '';
      if (observations === 1 && role === 'execution') {
        const pod = pods.find((item) => item.metadata.name.includes('-execution-'));
        if (startup === 'restarted-after-zero')
          pod.status.containerStatuses[0].containerID = 'containerd://replacement';
        if (startup === 'terminating-after-zero') pod.metadata.deletionTimestamp = new Date().toISOString();
        if (startup === 'stopped-after-zero') pod.status.containerStatuses[0].state = { waiting: {} };
      }
      const running = role === 'execution' && active && executionSamples++ === 0;
      return `rivet_published_execution_active_runs{profile="${role === 'backend' ? profile : 'execution'}"} ${running ? 1 : 0}\n`;
    };
    const settle = () =>
      settleRetainedStaging(state, actor, async (_label, check) => {
        for (let i = 0; i < 3; i++) {
          observations++;
          if (await check()) return;
          assert.notEqual((await state.read()).record.acceptedWorkSettled, true);
          if (starting)
            for (const pod of pods) pod.status.containerStatuses = [containerStatus(pod.spec.containers[0].name, true)];
          if (startup === 'listener-starting')
            for (const pod of pods) pod.status.conditions = [{ type: 'Ready', status: 'True' }];
        }
        assert.fail('Accepted work did not settle');
      });
    const failure = {
      'listener-stuck': /Accepted work did not settle/,
      'ready-exit': /exec failed \(exit code 1\)/,
      'unknown-exec': /did not report a successful exit/,
      'generic-exec': /did not report a successful exit/,
      'foreign-exit': /exec failed \(exit code 126\)/,
      permission: /denied \(403\)/,
      'replaced-on-read': /owner changed during metrics read/,
      'deleting-on-read': /owner is being removed/,
      'terminating-after-zero': /Accepted work did not settle/,
      'stopped-after-zero': /Accepted work did not settle/,
    }[startup];
    if (missing || failure) {
      await assert.rejects(settle(), failure ?? /Accepted work inventory is unconfirmed/);
      assert.notEqual((await state.read()).record.acceptedWorkSettled, true);
    } else {
      await settle();
      assert.equal((await state.read()).record.acceptedWorkSettled, true);
      assert.equal(
        observations,
        active || starting || ['listener-starting', 'restarted-after-zero'].includes(startup) ? 2 : 1,
      );
      if (startup === 'restarted-after-zero') assert.deepEqual(probes, ['execution', 'execution']);
      assert.equal(probes.includes('backend'), profile === 'combined');
      assert.ok(probes.includes('execution'));
    }
  });
}

test('retained settlement cannot prove zero with only a control Pod or a partial owner inventory', async () => {
  const pod = (role) => ({
    metadata: {
      name: role,
      uid: role,
      labels: { 'app.kubernetes.io/component': role },
      ownerReferences: [{ name: 'controller', uid: 'controller', controller: true }],
    },
    spec: {
      containers: [
        {
          name: role === 'backend' ? 'backend' : 'api',
          env: [{ name: 'RIVET_API_PROFILE', value: role === 'backend' ? 'control' : 'execution' }],
        },
      ],
    },
    status: {
      phase: 'Running',
      containerStatuses: [
        { name: role === 'backend' ? 'backend' : 'api', containerID: 'containerd://original', state: { running: {} } },
      ],
    },
  });
  const observe = async (partial, onlyControl = false) => {
    let podReads = 0,
      observed;
    const items = {
      pods: [pod(onlyControl ? 'backend' : 'execution')],
      statefulsets: [{ metadata: { name: 'controller', uid: 'controller' } }],
      deployments: [],
    };
    const state = {
      read: async () => ({ record: { namespace: 'staging', release: 'rivet', fixtureFolder: {} } }),
      api: {
        json: async (_method, url) => {
          const kind = url.split('?')[0].split('/').at(-1);
          const list = kind === 'pods' ? `pods-${++podReads}` : kind;
          return { items: items[kind], ...(list === partial && { metadata: { continue: 'another-page' } }) };
        },
        exec: async () => 'rivet_published_execution_active_runs 0\n',
      },
    };
    await waitForRetainedAcceptedWork(state, async (_label, check) => {
      observed = await check();
    });
    return observed;
  };
  assert.equal(await observe(undefined, true), false);
  for (const page of ['pods-1', 'statefulsets', 'deployments', 'pods-2'])
    await assert.rejects(observe(page), /inventory is incomplete/);
});

test('retained cleanup and verification run through the actual provider progress wrapper', async (t) => {
  const { state, requests } = await retained(t);
  await state.arm(actor);
  const namespace = await state.namespace({ create: true });
  await settleRetainedStaging(state, actor, async (_label, check) => assert.ok(await check()));
  for (const phase of ['cleanup', 'verifyCleanup']) {
    const id = `worker-${phase}`;
    await state.change((record) => record.workers.push({ id, phase, closed: false }));
    await executeProviderPhase({
      phase,
      state,
      operation: state.operation,
      actor,
      gate: null,
      step: providerProgressStep(state, phase, id, Date.now() + 60_000),
    });
    await state.change((record) => {
      record.workers.find((w) => w.id === id).closed = true;
    });
  }
  const { record } = await state.read();
  assert.equal(record.cleanupVerified, true);
  assert.equal(record.retainedCleanup.phase, 'quarantined');
  assert.equal(record.retainedCleanup.dataCleaned, false);
  assert.equal(record.retainedCleanup.namespaceUid, namespace.metadata.uid);
  assert.equal(
    requests.some((request) => request.method === 'DELETE'),
    false,
  );
});

for (const [bootstrap, profiled] of [
  [true, false],
  [true, true],
  [false, false],
  [false, true],
]) {
  test(`retained ${bootstrap ? 'bootstrap' : 'reuse'}${profiled ? ' with execution profile' : ''} reaches fixture preparation through real progress reporting`, async (t) => {
    const profile = profiled
      ? { minReplicas: 1, maxActiveRunsPerPod: 4, requests: { cpu: '500m', memory: '1Gi' } }
      : undefined;
    const { state } = await retained(t, profile);
    await state.arm(actor);
    await state.namespace({ create: true });
    await state.change((record) => {
      record.retainedApplication.bootstrap = bootstrap;
      record.workers.push({ id: 'prepare-worker', phase: 'prepare', closed: false });
    });
    const neg = { uid: 'proxy-service', region: 'europe-central2', name: 'proxy-neg' };
    const reached = Error('Fixture preparation reached'),
      calls = [];
    const settings = qualificationSettingsFixture(t, { correct: true });
    const operation = { ...state.operation, previous: { images: {} }, candidate: { images: {} } };
    const gate = {
      ...settings.gate,
      operation,
      values: () => ({}),
      createPublicRoute: async () => neg,
      readyPublic: async (binding) => {
        assert.equal(binding, bootstrap ? neg : undefined);
        calls.push('readyPublic');
      },
      predecessorChart: async (manifest) => {
        assert.equal(manifest, gate.currentManifest);
        calls.push('predecessorChart');
        return '/fixture/predecessor-chart';
      },
      prepareRetainedFixture: async () => {
        assert.ok(calls.includes('readyPublic'));
        assert.ok(settings.reads.includes('/api/app-settings/run-recordings'));
        assert.deepEqual(settings.patches, [], 'Already prepared settings require no writes');
        throw reached;
      },
    };
    for (const method of [
      'verifySharedPrerequisites',
      'verifyAdmission',
      'installDependencies',
      'protectStores',
      'apply',
      'retainedSecrets',
      'verifyRetainedInstallation',
      'prepareRetainedExecutionProfile',
    ])
      gate[method] = async () => {
        calls.push(method);
      };
    await assert.rejects(
      executeProviderPhase({
        phase: 'prepare',
        state,
        actor,
        gate,
        operation,
        wait: async () => {}, // Owner readiness is tested separately; exercise phase dispatch here.
        step: providerProgressStep(state, 'prepare', 'prepare-worker', Date.now() + 60_000),
      }),
      (error) => error === reached,
    );
    assert.equal(calls.includes('installDependencies'), bootstrap);
    assert.equal(calls.includes('predecessorChart'), bootstrap);
    assert.equal(calls.includes('verifyRetainedInstallation'), !bootstrap);
    assert.equal(calls.includes('prepareRetainedExecutionProfile'), !bootstrap && profiled);
    assert.equal((await state.read()).record.workers[0].progress.step, 'owned-fixture-folder');
  });
}

for (const phase of ['upgrade', 'autoscaling'])
  test('retained ' + phase + ' verifies settings through real progress without repair', async (t) => {
    const { state } = await retained(t);
    await state.arm(actor);
    await state.namespace({ create: true });
    const workerId = phase + '-worker';
    await state.change((record) => {
      record.workers.push({ id: workerId, phase, closed: false });
    });
    const settings = qualificationSettingsFixture(t, { correct: true });
    const operation = { ...state.operation, previous: { images: {} }, candidate: { images: {} } };
    const gate = {
      ...settings.gate,
      operation,
      verifyStoreProtection: async () => {},
      loadWorkflowKey: async () => {},
    };
    const report = providerProgressStep(state, phase, workerId, Date.now() + 60000);
    const reached = Error('Read-only settings verification completed');
    await assert.rejects(
      executeProviderPhase({
        phase,
        state,
        actor,
        gate,
        operation,
        step: (name, action, ...options) =>
          report(
            name,
            async () => {
              const result = await action();
              if (name === 'preservation-settings-verification') throw reached;
              return result;
            },
            ...options,
          ),
      }),
      (error) => error === reached,
    );
    assert.ok(settings.reads.includes('/api/app-settings/run-recordings'));
    assert.deepEqual(settings.patches, [], 'Later phases cannot configure settings');
    assert.equal((await state.read()).record.workers[0].progress.step, 'working');
  });

test('replaced retained namespace blocks further fixture admission', async (t) => {
  const f = await retained(t);
  await f.state.arm(actor);
  const namespace = await f.state.namespace({ create: true });
  f.store(`/api/v1/namespaces/${namespace.metadata.name}`, {
    ...namespace,
    metadata: { ...namespace.metadata, uid: 'foreign' },
  });
  await assert.rejects(f.state.admission());
});

test('a rejected report quarantines retained staging even when the upgrade process acknowledged success', async (t) => {
  const f = await retained(t),
    state = f.state;
  await state.arm(actor);
  await state.namespace({ create: true });
  await state.claimCleanup(actor);
  await state.change((record) => {
    record.phase = 'settled';
    record.acceptedWorkSettled = true;
    record.testPhases = { upgrade: { state: 'acknowledged' } };
    record.fixtureFolder = { relativePath: 'owned-test', namespaceId: 'owned-id' };
  });
  const gate = {
    retainedSecrets: async () => {
      throw Error('Rejected evidence must preserve fixtures');
    },
  };
  const result = await cleanupRetainedStaging(state, gate, actor, { qualificationPassed: false });
  assert.equal(result.phase, 'quarantined');
  assert.equal(result.dataCleaned, false);
});

test('a rejected acquisition closes its empty attempt without touching the active retained application', async (t) => {
  const f = await retained(t);
  await f.state.arm(actor);
  await f.state.namespace({ create: true });
  const other = f.make('rivet-q-124-1');
  await assert.rejects(other.arm(actor), /busy or quarantined/);
  await settleRetainedStaging(other, actor, async () => {
    throw Error('No accepted work');
  });
  await cleanupRetainedStaging(other, null, actor);
  const verified = await verifyRetainedStagingCleanup(other);
  assert.equal(verified.retainedApplication.phase, 'not-acquired');
  assert.equal((await f.state.application.owned()).record.owner.operationId, f.state.operation.operationId);
});

for (const failure of ['none', 'web-before', 'web-after', 'endpoint-after', 'delete-after', 'revision-changed'])
  test(`retained fixture cleanup follows publication guards and observes interrupted writes (${failure})`, async (t) => {
    const f = await retained(t),
      state = f.state;
    await state.arm(actor);
    await state.namespace({ create: true });
    await state.claimCleanup(actor);
    await state.change((record) => {
      record.phase = 'settled';
      record.acceptedWorkSettled = true;
      record.testPhases = { upgrade: { state: 'acknowledged' } };
      record.fixtureFolder = { relativePath: 'owned-test', namespaceId: 'owned-id' };
      acknowledgedEmptyHistory(record);
    });
    const folders = [{ relativePath: 'owned-test', namespaceId: 'owned-id' }];
    const projects = [
      {
        id: 'owned-project',
        relativePath: 'owned-test/fixture.rivet-project',
        revisionId: 'draft-1',
        published: true,
        webApps: ['ui-1', 'ui-2'],
        version: 1,
      },
      {
        id: 'owned-unpublished',
        relativePath: 'owned-test/unpublished.rivet-project',
        revisionId: 'draft-2',
        published: false,
        webApps: [],
        version: 1,
      },
      {
        id: 'unrelated-project',
        relativePath: 'keep/fixture.rivet-project',
        revisionId: 'draft-keep',
        published: true,
        webApps: [],
        version: 1,
      },
    ];
    const unrelated = structuredClone(projects.at(-1));
    const calls = [];
    let interrupted = false;
    const gate = {
      config: { baseUrl: 'https://fixture.test' },
      retainedSecrets: async () => {},
      loadWorkflowKey: async () => {},
      verifyProtectedProxyAvailability: async () => {},
      readyPublic: async () => {},
      releaseStoreProtection: async (owner) => assert.equal(owner.uid, actor.uid),
      verifyRetainedInstallation: async () => {},
      requestWorkflow: async (_base, route, options = {}) => {
        if (route.endsWith('/tree'))
          return structuredClone({
            folders: folders.map((folder) => ({
              ...folder,
              folders: [],
              projects: projects.filter((p) => p.relativePath.startsWith(folder.relativePath + '/')),
            })),
            projects: projects.filter((p) => !p.relativePath.includes('/')),
          });
        if (route.startsWith('/api/workflows/projects/web-apps?')) {
          const selected = projects.find(
            (p) => p.relativePath === new URL(route, 'https://fixture.test').searchParams.get('relativePath'),
          );
          assert.ok(selected);
          return {
            projectId: selected.id,
            draftRevisionId: failure === 'revision-changed' ? 'changed' : selected.revisionId,
            publicationVersion: String(selected.version),
            project: { ...selected, settings: { status: selected.published ? 'published' : 'unpublished' } },
            webApps: selected.webApps.map((uiGraphId) => ({
              uiGraphId,
              status: 'published',
              publishedSlug: uiGraphId,
            })),
          };
        }
        const body = JSON.parse(options.body);
        const selected = projects.find(
          (p) => p.relativePath === body.relativePath || p.relativePath === body.command?.relativePath,
        );
        calls.push(`${route}:${selected?.id ?? 'folder'}:${body.uiGraphId ?? ''}`);
        const stage = route.includes('/web-apps/') ? 'web' : route.endsWith('/unpublish') ? 'endpoint' : 'delete';
        const interrupt = (when) => {
          if (!interrupted && selected?.id === 'owned-project' && failure === `${stage}-${when}`) {
            interrupted = true;
            throw Error('write acknowledgement unknown');
          }
        };
        interrupt('before');
        if (route.endsWith('/unpublish')) {
          assert.equal(selected?.id, 'owned-project');
          assert.deepEqual(body.preconditions, {
            expectedProjectId: selected.id,
            expectedDraftRevisionId: selected.revisionId,
            expectedPublicationVersion: String(selected.version),
          });
          if (route.includes('/web-apps/')) selected.webApps = selected.webApps.filter((id) => id !== body.uiGraphId);
          else selected.published = false;
          selected.version++;
          interrupt('after');
          return {};
        }
        assert.equal(route, '/api/workflows/namespace/mutate');
        if (body.command.itemType === 'project') {
          assert.ok(['owned-project', 'owned-unpublished'].includes(selected?.id));
          assert.ok(!selected.published && selected.webApps.length === 0, 'Unpublish projects before deletion');
          assert.deepEqual(body.expectedSource, { id: selected.id, revisionId: selected.revisionId });
          projects.splice(projects.indexOf(selected), 1);
          interrupt('after');
        } else {
          assert.equal(body.command.relativePath, 'owned-test');
          assert.ok(
            !projects.some((p) => p.relativePath.startsWith('owned-test/')),
            'Only empty folders can be deleted',
          );
          folders.pop();
        }
        return { deleted: true };
      },
    };
    if (failure === 'none') {
      const receipts = projects.slice(0, 2).map(({ id, relativePath, revisionId }) => ({
        kind: 'project',
        receipt: { id, relativePath, revisionId },
      }));
      for (const [origins, reason] of [
        [[...receipts, { kind: 'export' }], /Unacknowledged fixture write/],
        [receipts.slice(0, 1), /Unexpected project/],
        [
          [
            ...receipts,
            { kind: 'project', receipt: { id: 'missing', relativePath: 'owned-test/missing.rivet-project' } },
          ],
          /inventory is incomplete/,
        ],
      ]) {
        await state.change((r) => {
          r.fixtureCreations = origins;
        });
        await assert.rejects(cleanupRetainedStaging(state, gate, actor, { qualificationPassed: true }), reason);
        assert.deepEqual(calls, [], 'Stop before unpublishing or deleting any fixture');
      }
      await state.change((r) => {
        r.fixtureCreations = receipts;
      });
    }
    if (failure === 'revision-changed') {
      await assert.rejects(
        cleanupRetainedStaging(state, gate, actor, { qualificationPassed: true }),
        /project changed/,
      );
      assert.deepEqual(calls, []);
      assert.equal((await state.application.owned()).record.phase, 'owned');
      return;
    }
    if (failure !== 'none') {
      await assert.rejects(
        cleanupRetainedStaging(state, gate, actor, { qualificationPassed: true }),
        /write acknowledgement unknown/,
      );
      if (failure === 'web-before') {
        const before = [...calls];
        await assert.rejects(
          cleanupRetainedStaging(state, gate, actor, { qualificationPassed: true }),
          /observe without replay/,
        );
        assert.deepEqual(calls, before, 'Never replay a write whose effect is still unconfirmed');
        assert.equal((await state.application.owned()).record.phase, 'owned');
        return;
      }
    }
    const result = await cleanupRetainedStaging(state, gate, actor, { qualificationPassed: true });
    assert.equal(result.phase, 'idle');
    assert.deepEqual(calls, [
      '/api/workflows/projects/web-apps/unpublish:owned-project:ui-1',
      '/api/workflows/projects/web-apps/unpublish:owned-project:ui-2',
      '/api/workflows/projects/unpublish:owned-project:',
      '/api/workflows/namespace/mutate:owned-project:',
      '/api/workflows/namespace/mutate:owned-unpublished:',
      '/api/workflows/namespace/mutate:folder:',
    ]);
    assert.deepEqual(projects, [unrelated]);
    await verifyRetainedStagingCleanup(state);
  });

for (const failure of ['none', 'delete-ack', 'finish-ack'])
  test(`retained cleanup deletes only its exact fixture folder and observes lost acknowledgements (${failure})`, async (t) => {
    const f = await retained(t),
      state = f.state;
    await state.arm(actor);
    await state.namespace({ create: true });
    await state.claimCleanup(actor);
    await state.change((record) => {
      record.phase = 'settled';
      record.acceptedWorkSettled = true;
      record.testPhases = { upgrade: { state: 'acknowledged' } };
      record.fixtureFolder = { relativePath: 'owned-test', namespaceId: 'owned-id' };
      acknowledgedEmptyHistory(record);
    });
    let writes = 0;
    const folders = [
      { relativePath: 'keep', namespaceId: 'unrelated' },
      { relativePath: 'owned-test', namespaceId: 'owned-id' },
    ];
    const gate = {
      config: { baseUrl: 'https://fixture.test' },
      retainedSecrets: async () => {},
      loadWorkflowKey: async () => {},
      requestWorkflow: async (_base, route, options) => {
        if (route.endsWith('/tree'))
          return { folders: folders.map((folder) => ({ ...folder, folders: [], projects: [] })), projects: [] };
        const command = JSON.parse(options.body);
        assert.deepEqual(command.expectedSource, { id: 'owned-id' });
        assert.equal(command.command.relativePath, 'owned-test');
        writes++;
        if (failure === 'delete-ack') throw Error('acknowledgement unknown');
        folders.pop();
      },
      verifyProtectedProxyAvailability: async () => {},
      readyPublic: async () => {},
      releaseStoreProtection: async (owner) => assert.equal(owner.uid, actor.uid),
      verifyRetainedInstallation: async (manifest) => assert.equal(manifest, state.operation.candidate),
    };
    if (failure === 'delete-ack') {
      await assert.rejects(
        cleanupRetainedStaging(state, gate, actor, { qualificationPassed: true }),
        /acknowledgement unknown/,
      );
      await assert.rejects(
        cleanupRetainedStaging(state, gate, actor, { qualificationPassed: true }),
        /observe without replay/,
      );
      assert.equal((await state.application.owned()).record.phase, 'owned');
    } else {
      if (failure === 'finish-ack') {
        const json = state.api.json.bind(state.api);
        let lost = false;
        state.api.json = async (method, url, body) => {
          const result = await json(method, url, body);
          if (
            !lost &&
            method === 'PUT' &&
            url === state.application.path &&
            JSON.parse(body.data.record).phase === 'idle'
          ) {
            lost = true;
            throw Error('finish acknowledgement unknown');
          }
          return result;
        };
        await assert.rejects(
          cleanupRetainedStaging(state, gate, actor, { qualificationPassed: true }),
          /finish acknowledgement unknown/,
        );
        assert.equal((await state.application.read()).record.phase, 'idle', 'The finish write actually committed');
        const completed = structuredClone(f.objects.get(state.application.path));
        for (const field of ['uid', 'nonce', 'receipt-operation']) {
          const changed = structuredClone(completed);
          const application = JSON.parse(changed.data.record);
          if (field === 'uid') changed.metadata.uid = 'replaced';
          if (field === 'nonce') application.nonce = 'replaced';
          if (field === 'receipt-operation') application.lastReceipt.operationId = 'another-operation';
          changed.data.record = JSON.stringify(application);
          f.objects.set(state.application.path, changed);
          await assert.rejects(settleRetainedStaging(state, actor, async () => assert.fail('No fixture work')));
          f.objects.set(state.application.path, structuredClone(completed));
        }
        await settleRetainedStaging(state, actor, async () =>
          assert.fail('Completed cleanup must not redispatch fixture work'),
        );
      }
      const receipt = await cleanupRetainedStaging(state, gate, actor, { qualificationPassed: failure === 'none' });
      assert.equal(receipt.phase, 'idle');
      assert.deepEqual(folders, [{ relativePath: 'keep', namespaceId: 'unrelated' }]);
      await verifyRetainedStagingCleanup(state);
      assert.equal(
        f.requests.filter(
          (request) =>
            request.method === 'PUT' &&
            request.pathname === state.application.path &&
            JSON.parse(request.input.data.record).phase === 'idle',
        ).length,
        1,
        'Never replay completion or downgrade its confirmed outcome',
      );
    }
    assert.equal(writes, 1);
    assert.equal(
      f.requests.some((request) => request.method === 'DELETE'),
      false,
    );
  });

test('ordinary finish reconciliation still rejects predecessor success without admitted recovery', async (t) => {
  const f = await retained(t),
    state = f.state;
  await state.arm(actor);
  await state.namespace({ create: true });
  await state.claimCleanup(actor);
  await state.change((record) => {
    record.phase = 'settled';
    record.acceptedWorkSettled = true;
  });
  await state.application.finish({ healthy: true, dataCleaned: true, manifestDigest: previous });
  await assert.rejects(state.application.reconcileAcquisition(), /manifest is not admitted/);
});

test('a lost quarantine completion reply is observed without turning the attempt healthy', async (t) => {
  const f = await retained(t),
    state = f.state;
  await state.arm(actor);
  await state.namespace({ create: true });
  await state.claimCleanup(actor);
  await state.change((record) => {
    record.phase = 'settled';
    record.acceptedWorkSettled = true;
  });
  const json = state.api.json.bind(state.api);
  let lost = false;
  state.api.json = async (method, url, body) => {
    const result = await json(method, url, body);
    if (
      !lost &&
      method === 'PUT' &&
      url === state.application.path &&
      JSON.parse(body.data.record).phase === 'quarantined'
    ) {
      lost = true;
      throw Error('finish acknowledgement unknown');
    }
    return result;
  };
  await assert.rejects(cleanupRetainedStaging(state, null, actor), /finish acknowledgement unknown/);
  await settleRetainedStaging(state, actor, async () => assert.fail('No accepted work'));
  const receipt = await cleanupRetainedStaging(state, null, actor);
  assert.equal(receipt.phase, 'quarantined');
  assert.equal(receipt.healthy, false);
  assert.equal(receipt.dataCleaned, false);
  await verifyRetainedStagingCleanup(state);
  assert.equal(
    f.requests.filter(
      (request) =>
        request.method === 'PUT' &&
        request.pathname === state.application.path &&
        JSON.parse(request.input.data.record).phase === 'quarantined',
    ).length,
    1,
  );
});
