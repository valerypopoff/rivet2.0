import {
  inspectQuarantineResources,
  saveStagingFailureReport,
  stagingRecoveryReport,
} from './lib/staging-recovery-report.mjs';
import { qualificationPhaseSummary } from './lib/qualification-phase-summary.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { PassThrough, Readable } from 'node:stream';
import {
  inspectRetainedStagingQuarantine,
  readInspectionToken,
  verifyQuarantineControlClosure,
} from './inspect-retained-staging-quarantine.mjs';
import { verifyRetainedStagingCleanup } from './lib/retained-staging-cleanup.mjs';
import { describeProviderPhaseReceipt } from './lib/provider-phase-receipt.mjs';
import { qualificationHash } from './lib/runtime-qualification-execution.mjs';
import { actor, fixture, operation, settings } from './test-fixtures/reusable-staging.mjs';
import { readQuarantineEvidence } from './lib/quarantine-evidence.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { journalFixtureUpload, journalFixtureExport } from './qualification/fixture-journal.mjs';
import { ReusableProviderGate } from './qualification/provider-gate.mjs';

test('an uncertain folder creation remains identifiable and cannot be dispatched twice', async () => {
  const record = {};
  let writes = 0;
  const gate = {
    config: { baseUrl: 'https://fixture.invalid' },
    operation: { operationId: 'rivet-q-123-1' },
    state: { read: async () => ({ record: structuredClone(record) }), change: async (change) => change(record) },
    requestWorkflow: async () => {
      writes++;
      throw Error('Lost folder acknowledgement');
    },
  };
  const create = () => ReusableProviderGate.prototype.prepareRetainedFixture.call(gate);
  await Promise.all([assert.rejects(create(), /Lost folder/), assert.rejects(create(), /Never replay/)]);
  assert.equal(writes, 1);
  const report = stagingRecoveryReport(gate.operation, {}, { record });
  assert.ok(report.fixtureFolderRequestId);
  assert.equal(report.fixtureFolderRequestId, record.fixtureFolderIntent);
  assert.equal(report.fixtureFolder, null);
  assert.ok(report.blockers.includes('fixture folder acknowledgement is missing; do not replay'));
});

test('failed qualification reports the first observed problem and keeps unknown work and inventory explicit', () => {
  const t = new Date('2026-12-01T00:00:00Z').getTime(),
    at = (ms) => new Date(t + ms).toISOString();
  const operation = { startedAt: at(-30000) };
  const terminal = { startedAt: at(0), failedPhase: 'upgrade', failureDetectedAt: at(10000), finishedAt: at(15000) };
  const unknown = stagingRecoveryReport(operation, terminal);
  assert.deepEqual(unknown.firstFailure, { phase: 'upgrade', at: at(10000) });
  assert.equal(unknown.stagingDurationMs, 15000);
  assert.equal(unknown.acceptedWorkSettled, null);
  assert.equal(unknown.resources, null);
  const report = stagingRecoveryReport(operation, terminal, {
    record: {
      workers: [
        {
          phase: 'upgrade',
          failureDetectedAt: t + 2000,
          firstFailure: { check: 'caller-response', detail: 'PRIVATE' },
        },
      ],
      fixtureCreations: [{ kind: 'export', requestId: 'original', relativePath: 'fixture/file', version: 'latest' }],
    },
  });
  assert.deepEqual(report.firstFailure, { phase: 'upgrade', check: 'caller-response', at: at(2000) });
  assert.ok(report.blockers.some((s) => s.includes('do not replay')));
  assert.ok(report.blockers.some((s) => s.includes('writers')));
  assert.ok(!JSON.stringify(report).includes('PRIVATE'));
});

test('coordinator failure reports cover setup, failed qualification and uncertain release without guessing or replay', async () => {
  const op = { operationId: 'rivet-q-123-1', inputHash: 'fixture', retainedApplication: {} };
  const detectedAt = '2026-12-05T12:05:00Z';
  const passed = {
    phase: 'terminal',
    outcome: 'passed',
    cleanupVerified: true,
    retainedDisposition: 'idle',
    phaseResults: { settle: 'passed', verifyCleanup: 'passed' },
    startedAt: '2026-12-05T12:00:00Z',
    finishedAt: '2026-12-05T12:04:00Z',
  };
  const earlier = { phase: 'upgrade', check: 'caller-response', at: '2026-12-05T12:02:00Z' };
  const failed = {
    ...passed,
    outcome: 'failed',
    failedPhase: 'upgrade',
    retainedDisposition: 'quarantined',
    firstFailure: earlier,
  };
  for (const [step, state, expected] of [
    ['actor preparation', undefined, null],
    ['qualification', failed, false],
    ['qualification', passed, null],
    ['lock release', passed, true],
  ]) {
    let reads = 0,
      bytes,
      archived;
    const receipt = await saveStagingFailureReport({
      operation: op,
      step,
      state,
      detectedAt,
      reportedFailure:
        state === failed ? { phase: 'upgrade', check: 'recording-verification', at: detectedAt } : undefined,
      observe: async () => {
        reads++;
        throw Error('observation unavailable');
      },
      save: async (value) => {
        bytes = value;
        if (!state) throw Error('runner storage unavailable');
      },
      publish: async (value) => {
        archived = value;
        if (state === passed) throw Error('archive unavailable');
      },
    });
    assert.deepEqual(bytes, archived);
    const report = JSON.parse(bytes);
    assert.equal(reads, Number(step === 'qualification'));
    assert.equal(report.qualificationPassed, expected);
    assert.equal(report.resetAuthorized, false);
    assert.equal(report.originalTerminalHash, state ? qualificationHash(state) : null);
    assert.deepEqual(report.firstFailure, state === failed ? earlier : { phase: step, at: detectedAt });
    assert.equal(report.stagingDurationMs, state ? 240000 : null);
    assert.equal(report.resources, null);
    if (state === passed)
      assert.deepEqual(report.blockers, ['verify coordinator evidence and original lock outcome before reuse']);
    assert.deepEqual(receipt, { step, local: !!state, archived: state !== passed });
    const summary = qualificationPhaseSummary(state, op, undefined, receipt);
    assert.ok(summary.includes('Publication is blocked'));
    assert.ok(summary.includes(state === passed ? 'Archival is unconfirmed' : 'in the original evidence prefix'));
  }
});

test('fixture creation keeps the original project, revision and export receipts and never repeats an uncertain write', async () => {
  const folder = { relativePath: 'rivet-q-123-1', namespaceId: randomUUID() };
  let record = { operation: { operationId: folder.relativePath }, fixtureFolder: folder };
  const state = {
    change: async (fn) => {
      const next = structuredClone(record);
      fn(next);
      record = structuredClone(next);
    },
  };
  const upload = {
    fileName: 'Test.rivet-project',
    mutation: { operationId: randomUUID(), expectedDestinationId: folder.namespaceId },
  };
  const project = {
    id: randomUUID(),
    revisionId: randomUUID(),
    relativePath: folder.relativePath + '/' + upload.fileName,
  };
  await journalFixtureUpload(state, folder, upload, async () => ({
    project: { ...project, contents: 'never journal this' },
  }));
  const req = { requestId: randomUUID(), relativePath: project.relativePath, version: 'published' };
  await journalFixtureExport(state, folder, req, async () => ({ id: req.requestId }));
  assert.deepEqual(
    record.fixtureCreations.map((i) => i.receipt),
    [project, { id: req.requestId }],
  );
  const unknown = { ...req, requestId: randomUUID() };
  let writes = 0;
  const lost = async () => {
    writes++;
    throw Error('lost acknowledgement');
  };
  await assert.rejects(journalFixtureExport(state, folder, unknown, lost), /lost acknowledgement/);
  await assert.rejects(journalFixtureExport(state, folder, unknown, lost), /Cannot replay/);
  assert.equal(writes, 1);
  assert.equal(record.fixtureCreations.at(-1).receipt, undefined);
  await assert.rejects(
    journalFixtureExport(state, folder, { ...req, requestId: randomUUID() }, async () => ({ id: randomUUID() })),
    /another request/,
  );
});

test('read-only inventory includes bound claims and routes, omits contents, and rejects incomplete observations', async () => {
  const ns = 'staging';
  const kinds = {
    persistentvolumeclaims: 'PersistentVolumeClaim',
    httproutes: 'HTTPRoute',
    deployments: 'Deployment',
    statefulsets: 'StatefulSet',
  };
  const list = (path) => {
    const m = path.match(/\/namespaces\/staging\/(\w+)\?limit=128$/);
    assert.ok(m);
    const kind = kinds[m[1]];
    return {
      kind: kind + 'List',
      items: [
        {
          metadata: { name: 'fixture', uid: kind + '-uid', namespace: ns },
          spec: { template: { private: 'redact' }, volumeName: 'pv', resources: { requests: { storage: '2Gi' } } },
        },
      ],
    };
  };
  const resources = await inspectQuarantineResources(list, ns);
  assert.equal(resources.length, 4);
  assert.deepEqual(resources[0], {
    kind: 'PersistentVolumeClaim',
    name: 'fixture',
    uid: 'PersistentVolumeClaim-uid',
    volumeName: 'pv',
    requestedStorage: '2Gi',
  });
  assert.ok(!JSON.stringify(resources).includes('redact'));
  await assert.rejects(
    inspectQuarantineResources((p) => ({ ...list(p), metadata: { continue: 'next' } }), ns),
    /Incomplete/,
  );
  await assert.rejects(
    inspectQuarantineResources((p) => {
      const value = list(p);
      value.items[0].metadata.namespace = 'foreign';
      return value;
    }, ns),
  );
});

test('quarantine inspection verifies live identities and original receipts using reads only', async (t) => {
  const retainedApplication = { protocol: 2, namespace: 'rivet-staging-fixture', recordName: 'rivet-staging-app' };
  const configuration = {
    ...settings(),
    hostname: 'fixture.qualification.example.test',
    qualificationSuite: 'focused',
    retainedApplication,
  };
  const { inputHash: _, ...original } = operation();
  const input = {
    ...original,
    retainedApplication,
    qualification: { tier: 'focused', tooling: { sourceSha: 'a'.repeat(40) } },
  };
  const op = { ...input, inputHash: qualificationHash(input) };
  const f = await fixture(t, op, { configuration });
  const reg = await f.state.arm(actor);
  const namespace = await f.state.namespace({ create: true });
  const folder = { relativePath: op.operationId, namespaceId: 'folder-uid' };
  const base = { protocol: 1, operationId: op.operationId, inputHash: op.inputHash };
  const prepared = {
    ...base,
    projectId: op.projectId,
    projectNumber: op.projectNumber,
    stagingClusterUid: configuration.clusterUid,
    inventoryComplete: true,
    inventory: [],
    expiryIdentity: reg.identity,
    retainedApplication: { namespaceUid: namespace.metadata.uid },
  };
  const receipt = await f.state.application.finish({
    healthy: false,
    dataCleaned: false,
    manifestDigest: 'predecessor',
  });
  await f.state.change((r) =>
    Object.assign(r, {
      phase: 'settled',
      closed: true,
      acceptedWorkSettled: true,
      workers: [
        {
          phase: 'prepare',
          closed: true,
          receipt: describeProviderPhaseReceipt(Buffer.from(JSON.stringify(prepared))),
        },
        { phase: 'upgrade', closed: true, failed: true },
      ],
      testPhases: { prepare: { state: 'acknowledged' }, upgrade: { state: 'intent' } },
      retainedCleanup: receipt,
      fixtureFolder: folder,
    }),
  );
  await verifyRetainedStagingCleanup(f.state);
  const actorPath = `/api/v1/namespaces/${actor.namespace}/pods/${actor.name}`;
  const actorPod = f.objects.get(actorPath);
  f.objects.delete(actorPath);
  const terminal = { ...base, phase: 'terminal', outcome: 'failed', failedPhase: 'upgrade', cleanupVerified: false };
  let locks = 0;
  const bucket = 'qualification-test-evidence';
  const setup = {
    protocol: 1,
    sourceSha: input.qualification.tooling.sourceSha,
    operationId: op.operationId,
    driverDigest: op.driverBundleSha256,
    bucket,
    writerClosed: true,
    generation: '51',
  };
  const args = {
    settings: configuration,
    setup,
    bucket,
    operation: op,
    prepared,
    terminal,
    get: (resource) => f.api.json('GET', resource),
    assertLock: (generation, owner) => {
      assert.equal(generation, setup.generation);
      assert.deepEqual(JSON.parse(owner.toString()), {
        operationId: op.operationId,
        sourceSha: input.qualification.tooling.sourceSha,
      });
      locks++;
    },
  };
  f.requests.length = 0;
  const result = await inspectRetainedStagingQuarantine(args);
  assert.equal(locks, 2);
  assert.equal(result.namespaceUid, namespace.metadata.uid);
  assert.equal(result.originalTerminalHash, qualificationHash(terminal));
  assert.equal(result.resetAuthorized, false);
  assert.equal(result.qualificationPassed, false);
  assert.equal(result.recovery.acceptedWorkSettled, true);
  assert.equal(result.recovery.fixtureCreations, null, 'Older evidence has no origin receipts');
  assert.equal(result.recovery.firstFailure.phase, 'upgrade');

  for (const delta of [
    { bucket: 'other-installation' },
    { operationId: 'rivet-q-124-1' },
    { writerClosed: false },
    { generation: undefined },
    { closed: true },
    { updateIssued: true, updateAcknowledged: false },
  ]) {
    await assert.rejects(inspectRetainedStagingQuarantine({ ...args, setup: { ...setup, ...delta } }));
  }
  assert.equal(locks, 2, 'Invalid original setup cannot reach the cloud lock');
  // Historical settlement alone must not become a fresh zero-work receipt.
  await assert.rejects(
    inspectRetainedStagingQuarantine({
      ...args,
      sampleMetrics: () => {
        throw Error('no metric');
      },
    }),
  );
  const prior = {
    ...result,
    observedZeroActiveRuns: true,
    lockGeneration: setup.generation,
    registryHash: qualificationHash((await f.state.read()).record),
  };
  const closure = { ...args, prior, assertReleased: async () => {} };
  await assert.rejects(verifyQuarantineControlClosure(closure), /namespace still exists/);
  await assert.rejects(
    verifyQuarantineControlClosure({ ...closure, prior: { ...prior, originalTerminalHash: 'foreign' } }),
  );
  const absentPaths = [
    `/api/v1/namespaces/${result.namespace}`,
    `/api/v1/namespaces/${configuration.controlNamespace}/configmaps/${retainedApplication.recordName}`,
  ];
  const afterReset = { ...closure, get: (path) => (absentPaths.includes(path) ? null : args.get(path)) };
  const closed = await verifyQuarantineControlClosure(afterReset);
  assert.equal(closed.outcome, 'control-closure-observed');
  assert.equal(closed.failureToControlClosureMs, null, 'Unknown historical failure time cannot produce a duration');
  assert.equal(closed.failureToVerifiedReuseMs, null);
  const failureAt = new Date(Date.now() - 60000).toISOString();
  const timedTerminal = {
    ...terminal,
    failureDetectedAt: failureAt,
    finishedAt: new Date(Date.now() - 30000).toISOString(),
  };
  const timedPrior = {
    ...prior,
    observedAt: new Date(Date.now() - 20000).toISOString(),
    originalTerminalHash: qualificationHash(timedTerminal),
  };
  const reviewedReset = {
    protocol: 1,
    kind: 'reviewed-staging-reset',
    operationId: op.operationId,
    registryUid: prior.registryUid,
    namespaceUid: prior.namespaceUid,
    originalTerminalHash: timedPrior.originalTerminalHash,
    physicalCleanupVerified: true,
    productionHealthVerified: true,
    evidenceSha256: 'a'.repeat(64),
    reviewedAt: new Date().toISOString(),
  };
  const timed = { ...afterReset, terminal: timedTerminal, prior: timedPrior };
  const timing = await verifyQuarantineControlClosure({ ...timed, reviewedReset });
  assert.equal(timing.failureToVerifiedReuseMs, Date.parse(timing.verifiedReuseObservedAt) - Date.parse(failureAt));
  assert.equal(timing.qualificationPassed, false);
  for (const change of [
    { namespaceUid: 'other' },
    { productionHealthVerified: false },
    { reviewedAt: failureAt },
    { evidenceSha256: 'missing' },
  ])
    await assert.rejects(verifyQuarantineControlClosure({ ...timed, reviewedReset: { ...reviewedReset, ...change } }));
  await assert.rejects(
    verifyQuarantineControlClosure({
      ...afterReset,
      assertReleased: async () => {
        throw Error('lock held');
      },
    }),
    /lock held/,
  );
  const registry = f.objects.get(`/api/v1/namespaces/${configuration.controlNamespace}/configmaps/${op.operationId}`);
  const saved = registry.data.record;
  for (const edit of [
    (r) => {
      r.acceptedWorkSettled = false;
    },
    (r) => {
      r.workers[0].closed = false;
    },
    (r) => {
      r.retainedApplication.uid = 'replacement';
    },
    (r) => {
      r.fixtureFolder.relativePath = 'foreign';
    },
    (r) => {
      r.fixtureProjectWrites = { uncertain: {} };
    },
    (r) => {
      r.namespaceDeleteIssued = true;
    },
  ]) {
    const changed = JSON.parse(saved);
    edit(changed);
    registry.data.record = JSON.stringify(changed);
    await assert.rejects(inspectRetainedStagingQuarantine(args));
  }
  registry.data.record = saved;
  await assert.rejects(
    inspectRetainedStagingQuarantine({ ...args, prepared: { ...prepared, expiryIdentity: 'recreated' } }),
  );
  await assert.rejects(inspectRetainedStagingQuarantine({ ...args, terminal: { ...terminal, outcome: 'passed' } }));
  let lockReads = 0;
  await assert.rejects(
    inspectRetainedStagingQuarantine({
      ...args,
      assertLock: () => {
        if (++lockReads === 2) throw Error('changed generation');
      },
    }),
    /generation/,
  );
  assert.equal(lockReads, 2);
  const namespacePath = `/api/v1/namespaces/${namespace.metadata.name}`;
  const originalNamespace = f.objects.get(namespacePath);
  await assert.rejects(
    inspectRetainedStagingQuarantine({
      ...args,
      get: (resource) => {
        if (resource.endsWith('/configmaps/rivet-qualification-janitor-health')) f.objects.delete(namespacePath);
        return args.get(resource);
      },
    }),
    /namespace identity/,
  );
  f.objects.set(namespacePath, originalNamespace);
  let registryReads = 0;
  await assert.rejects(
    inspectRetainedStagingQuarantine({
      ...args,
      get: async (resource) => {
        if (resource.endsWith(`/configmaps/${op.operationId}`) && ++registryReads >= 2) {
          const reread = await args.get(resource);
          const changed = JSON.parse(reread.data.record);
          changed.namespaceUid = null; // namespace() would normally reconcile this via state.change().
          reread.data.record = JSON.stringify(changed);
          return reread;
        }
        return args.get(resource);
      },
    }),
    /refuses a write/,
  );
  const queuedJob = `/apis/batch/v1/namespaces/${configuration.runnerNamespace}/jobs/rivet-q-124-1`;
  f.objects.set(queuedJob, { metadata: { name: 'rivet-q-124-1' } });
  await assert.rejects(inspectRetainedStagingQuarantine(args), /absence of jobs/);
  f.objects.delete(queuedJob);
  f.objects.set(actorPath, actorPod);
  await assert.rejects(inspectRetainedStagingQuarantine(args), /absence of pods/);
  assert.ok(f.requests.length && f.requests.every((req) => req.method === 'GET'));
  assert.deepEqual(f.execCalls, []);
});
test('operator credential pipe accepts one bounded value and stops on missing, noisy or stalled input', async () => {
  assert.equal(await readInspectionToken(Readable.from(['fixture', '-token\r\n']), 1000), 'fixture-token');
  for (const value of ['', 'token\nother text', 't'.repeat(8193)])
    await assert.rejects(readInspectionToken(Readable.from([value]), 1000));
  await assert.rejects(readInspectionToken(new PassThrough(), 10), /timed out/);
});

test('run-mode recovery reads only unambiguous immutable coordinator receipts at their listed generations', async () => {
  const run = '12345/1',
    operationId = 'rivet-q-12345-1',
    prefix = 'qualification/' + operationId + '/',
    bucket = 'test-staging';
  const objects = [],
    downloaded = [];
  function add(file, content) {
    const bytes = Buffer.from(JSON.stringify(content)),
      digest = createHash('sha256').update(bytes).digest('hex');
    objects.push({
      name: file + '/' + digest,
      bytes,
      generation: String(objects.length + 1),
      size: String(bytes.length),
    });
  }
  const op = { operationId, driverBundleSha256: 'test' };
  add(prefix + 'operation.json', { operation: op, bundleDigest: 'test' });
  add(prefix + '000-state.json', { phase: 'upgrade' });
  add(prefix + '001-state.json', { phase: 'terminal', outcome: 'failed', operationId });
  add(prefix + 'prepare-receipt.json', { operationId });
  const setup = 'qualification/setup/' + operationId + '/receipt.json';
  add(setup, { bucket, operationId, writerClosed: false });
  add(setup, { bucket, operationId, writerClosed: true });
  let truncated = false;
  const args = {
    run,
    bucket,
    token: () => 'fixture',
    signal: AbortSignal.timeout(3000),
    fetchImpl: async (url, opts) => {
      assert.equal(opts.redirect, 'error');
      const u = new URL(url),
        q = u.searchParams;
      if (q.has('prefix')) {
        const items = objects.filter(
          (o) =>
            o.name.startsWith(q.get('prefix')) &&
            (!q.get('matchGlob').includes('???') || o.name.includes('-state.json/')),
        );
        return Response.json({
          items: items.map(({ bytes, ...item }) => item),
          ...(truncated ? { nextPageToken: 'more' } : {}),
        });
      }
      const name = decodeURIComponent(u.pathname.split('/').at(-1)),
        item = objects.find((o) => o.name === name);
      downloaded.push(name);
      assert.equal(q.get('generation'), item.generation);
      return new Response(item.bytes);
    },
  };
  assert.deepEqual((await readQuarantineEvidence(args)).operation, op);
  const beforePrepare = objects.splice(2);
  objects[1].bytes = Buffer.from(JSON.stringify({ phase: 'prepare', operationId }));
  const observedHash = createHash('sha256').update(objects[1].bytes).digest('hex');
  objects[1].name = prefix + '000-state.json/' + observedHash;
  objects[1].size = String(objects[1].bytes.length);
  downloaded.length = 0;
  const early = await readQuarantineEvidence({
    ...args,
    purpose: 'recovery-observation',
    token: async () => 'fixture',
  });
  assert.equal(early.observationOnly, true);
  assert.equal(early.terminal.phase, 'prepare');
  assert.equal(early.prepared, undefined);
  assert.ok(downloaded.every((name) => !name.includes('prepare-receipt') && !name.includes('setup/')));
  await assert.rejects(readQuarantineEvidence(args), /terminal/);
  objects.push(...beforePrepare);
  assert.ok(!downloaded.some((n) => n.includes('actor-export')));
  add(prefix + 'staging-data-baseline.json', { protocol: 1, phase: 'baseline' });
  add(prefix + 'staging-data-settled.json', { protocol: 1, phase: 'settled' });
  const provenance = await readQuarantineEvidence({ ...args, withProvenance: true });
  assert.equal(provenance.baseline.phase, 'baseline');
  assert.equal(provenance.settled.phase, 'settled');
  assert.ok(!downloaded.some((n) => n.includes('actor-export')));
  truncated = true;
  await assert.rejects(readQuarantineEvidence(args), /incomplete/);
  truncated = false;
  add(prefix + '001-state.json', { phase: 'terminal', outcome: 'passed' });
  await assert.rejects(readQuarantineEvidence(args), /incomplete state history/);
  objects.pop();
  add(setup, { bucket, operationId, writerClosed: true, closed: true });
  await assert.rejects(readQuarantineEvidence(args));
  objects.pop();
  objects[0].bytes[1] ^= 1;
  await assert.rejects(readQuarantineEvidence(args), /checksum/);
});

test('quarantine catalog compares the complete tree, snapshot and export identities with the original receipts', async (t) => {
  const { compareQuarantineCatalog } = await import('./lib/staging-quarantine-catalog.mjs');
  const id = randomUUID(),
    initial = randomUUID(),
    current = randomUUID(),
    folder = randomUUID(),
    exportId = randomUUID();
  const installation = 'qualified-namespace/rivet-qualification',
    prefix = createHash('sha256').update(installation).digest('hex') + '/';
  const path = 'attempt/fixture.rivet-project';
  const options = () => ({
    inspection: {
      outcome: 'quarantine-observed',
      observedZeroActiveRuns: true,
      operationId: 'attempt',
      namespaceUid: 'ns',
      registryUid: 'registry',
      applicationUid: 'app',
      originalTerminalHash: 'terminal',
      fixtureFolder: { path: 'attempt', id: folder },
      recovery: {
        fixtureCreations: [
          { kind: 'project', requestId: randomUUID(), receipt: { id, revisionId: initial, relativePath: path } },
          { kind: 'export', requestId: exportId, version: 'latest', relativePath: path, receipt: { id: exportId } },
        ],
      },
    },
    owner: async () => ({ installation, postgres: { uid: 'pod' } }),
    database: async () => ({
      folders: [['attempt', folder, '', null]],
      projects: [[path, id, 'attempt', current]],
      revisions: [
        [initial, id],
        [current, id],
      ],
      treeNeedsBackfill: false,
    }),
    tree: async () => ({
      root: '/',
      projects: [],
      folders: [
        {
          relativePath: 'attempt',
          namespaceId: folder,
          bundleId: null,
          folders: [],
          projects: [{ relativePath: path, id, revisionId: current }],
        },
      ],
    }),
    exports: async () => ['status.json', 'archive-' + randomUUID() + '.zip'].map((f) => prefix + exportId + '/' + f),
  });
  const ok = await compareQuarantineCatalog(options());
  assert.equal(ok.outcome, 'catalog-matched');
  assert.equal(ok.resetAuthorized, false);
  for (const [label, change, outcome] of [
    [
      'foreign database project',
      async (o) => {
        const d = await o.database();
        d.projects.push(['outside', randomUUID(), '', current]);
        o.database = async () => d;
      },
      'foreign-or-changed',
    ],
    [
      'foreign root project',
      async (o) => {
        const r = await o.tree();
        r.projects.push({ id });
        o.tree = async () => r;
      },
      'foreign-or-changed',
    ],
    ['lost acknowledgement', (o) => (o.inspection.recovery.fixtureCreations[1].receipt = null), 'incomplete'],
    ['expired archive', (o) => (o.exports = async () => []), 'incomplete'],
    [
      'foreign export',
      async (o) => {
        const keys = await o.exports();
        o.exports = async () => [...keys, prefix + randomUUID() + '/status.json'];
      },
      'foreign-or-changed',
    ],
    [
      'possible backfill',
      async (o) => {
        const d = await o.database();
        o.database = async () => ({ ...d, treeNeedsBackfill: true });
      },
      'incomplete',
    ],
    [
      'truncated snapshot',
      async (o) => {
        const d = await o.database();
        o.database = async () => ({ ...d, revisions: Array(513).fill([current, id]) });
      },
      'incomplete',
    ],
    [
      'read deadline',
      (o) =>
        (o.database = async () => {
          throw Error('private connection detail');
        }),
      'incomplete',
    ],
    [
      'owner replaced',
      (o) => {
        let n = 0;
        o.owner = async () => ({ installation, uid: ++n });
      },
      'foreign-or-changed',
    ],
  ])
    await t.test(label, async () => {
      const o = options();
      await change(o);
      const tree = o.tree;
      let reads = 0;
      o.tree = () => {
        reads++;
        return tree();
      };
      const report = await compareQuarantineCatalog(o);
      assert.equal(report.outcome, outcome);
      assert.equal(report.resetAuthorized, false);
      assert.ok(!JSON.stringify(report).includes('private connection detail'));
      if (
        [
          'foreign database project',
          'possible backfill',
          'truncated snapshot',
          'read deadline',
          'lost acknowledgement',
        ].includes(label)
      )
        assert.equal(reads, 0);
    });
});

test('live catalog readers bind the store Pods, volumes, backend and route before issuing their fixed observations', async (t) => {
  const { liveCatalogReaders } = await import('./lib/staging-quarantine-catalog-readers.mjs');
  const ns = 'fixture',
    release = 'rivet-qualification',
    hostname = 'fixture.staging.invalid',
    app = release + '-ha-backend';
  const img = 'test@sha256:' + 'a'.repeat(64),
    objects = new Map(),
    resources = [];
  const v1 = '/api/v1/namespaces/' + ns,
    apps = '/apis/apps/v1/namespaces/' + ns;
  const put = (path, kind, name, fields = {}) => {
    const item = { kind, metadata: { name, namespace: ns, uid: kind + '-' + name }, ...fields };
    objects.set(path, item);
    return item;
  };
  const ref = (o) => ({ controller: true, kind: o.kind, name: o.metadata.name, uid: o.metadata.uid });
  put(v1, 'Namespace', ns);
  for (const [name, container] of [
    ['release-gate-postgres', 'postgres'],
    ['release-gate-minio', 'minio'],
    [app, 'backend'],
  ]) {
    const store = container !== 'backend';
    const d = put(
      apps + '/' + (store ? 'deployments' : 'statefulsets') + '/' + name,
      store ? 'Deployment' : 'StatefulSet',
      name,
      { spec: { selector: { matchLabels: { app: name } } } },
    );
    resources.push({ kind: d.kind, ...d.metadata });
    let parent = d;
    if (store) {
      parent = put(apps + '/replicasets/' + name + '-rs', 'ReplicaSet', name + '-rs');
      parent.metadata.ownerReferences = [ref(d)];
      const c = put(v1 + '/persistentvolumeclaims/' + name, 'PersistentVolumeClaim', name, {
        status: { phase: 'Bound' },
        spec: { volumeName: 'pv-' + name },
      });
      resources.push({ kind: c.kind, ...c.metadata, volumeName: c.spec.volumeName });
    }
    const p = put(v1 + '/pods/' + name + '-pod', 'Pod', name + '-pod', {
      spec: {
        containers: [
          {
            name: container,
            image: img,
            volumeMounts: [
              { name: 'data', mountPath: container === 'postgres' ? '/var/lib/postgresql/data' : '/data' },
            ],
          },
        ],
        volumes: [{ name: 'data', persistentVolumeClaim: { claimName: name } }],
      },
      status: {
        phase: 'Running',
        podIP: '10.0.0.1',
        containerStatuses: [{ name: container, containerID: 'cid', imageID: img, state: { running: {} } }],
      },
    });
    p.metadata.ownerReferences = [ref(parent)];
    objects.set(v1 + '/pods?limit=2&labelSelector=' + encodeURIComponent('app=' + name), {
      kind: 'PodList',
      items: [p],
    });
  }
  const route = put('route', 'HTTPRoute', 'qualification', {
    spec: {
      hostnames: [hostname],
      parentRefs: [{ name: 'gateway', namespace: 'shared' }],
      rules: [{ backendRefs: [{ name: release + '-proxy' }] }],
    },
  });
  resources.push({ kind: 'HTTPRoute', ...route.metadata });
  objects.set('/apis/gateway.networking.k8s.io/v1/namespaces/' + ns + '/httproutes?limit=128', {
    kind: 'HTTPRouteList',
    items: [route],
  });
  const execs = [];
  const readers = liveCatalogReaders({
    inspection: { namespace: ns, namespaceUid: 'Namespace-' + ns, recovery: { resources } },
    release,
    settings: {
      domain: 'staging.invalid',
      gatewayName: 'gateway',
      gatewayNamespace: 'shared',
      postgresImage: img,
      objectStorageImage: img,
    },
    operation: { operationId: 'fixture' },
    get: async (path) => {
      assert.ok(objects.has(path));
      return objects.get(path);
    },
    remaining: () => 5000,
    api: {
      withTimeout: () => ({
        exec: async (path, argv, opts) => {
          execs.push({ path, argv, opts });
          return '[]';
        },
      }),
    },
  });
  const o = await readers.owner();
  await readers.database(o);
  await readers.exports(o);
  assert.deepEqual(
    execs.map((x) => [x.path, x.opts.container, x.argv[0]]),
    [
      [v1 + '/pods/release-gate-postgres-pod/exec', 'postgres', 'psql'],
      [v1 + '/pods/' + app + '-pod/exec', 'backend', 'node'],
    ],
  );
  assert.match(execs[0].argv.at(-1), /REPEATABLE READ READ ONLY/);

  // Kubernetes may omit item type metadata while retaining the typed list envelope.
  const podLists = [...objects.values()].filter((o) => o.kind === 'PodList');
  for (const list of podLists) delete list.items[0].kind;
  delete route.kind;
  await t.test('accepts omitted Pod and route item kinds in the correct typed lists', async () => {
    assert.deepEqual(await readers.owner(), o);
  });
  const pod = podLists[0].items[0];
  const rejectsChange = async (title, target, key, value) => {
    await t.test(title, async () => {
      const old = target[key];
      target[key] = value;
      try {
        await assert.rejects(readers.owner());
      } finally {
        if (old === undefined) delete target[key];
        else target[key] = old;
      }
    });
  };
  await rejectsChange('rejects an explicitly wrong Pod kind', pod, 'kind', 'Secret');
  await rejectsChange('rejects an explicitly wrong route kind', route, 'kind', 'Service');
  await rejectsChange('rejects a foreign Pod namespace without item kind', pod.metadata, 'namespace', 'other');
  await rejectsChange('rejects a missing Pod UID without item kind', pod.metadata, 'uid', undefined);
  await rejectsChange(
    'rejects a deleting Pod without item kind',
    pod.metadata,
    'deletionTimestamp',
    '2026-12-07T00:00:00Z',
  );
  await rejectsChange('rejects a wrong list envelope', podLists[0], 'kind', 'SecretList');
  await rejectsChange('rejects an incomplete list', podLists[0], 'metadata', { continue: 'next-page' });
  await rejectsChange('rejects a changed route UID without item kind', route.metadata, 'uid', 'replacement');
  await rejectsChange(
    'still requires a kind on individually read controllers',
    objects.get(apps + '/deployments/release-gate-postgres'),
    'kind',
    undefined,
  );

  objects.get(apps + '/replicasets/release-gate-postgres-rs').metadata.ownerReferences[0].uid = 'replacement';
  await assert.rejects(readers.owner());
  assert.equal(execs.length, 2);
});

test('the private tree read sends only the staging session to its exact origin and refuses partial responses', async (t) => {
  const { liveCatalogReaders } = await import('./lib/staging-quarantine-catalog-readers.mjs');
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'rivet-catalog-session-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const sessionPath = join(dir, 'private.json'),
    origin = 'https://fixture.staging.invalid';
  const session = { origin, cookie: 'rivet_ui_token=synthetic' };
  await writeFile(sessionPath, JSON.stringify(session), { mode: 0o600 });
  let requests = 0,
    partial = false;
  const { tree } = liveCatalogReaders({
    inspection: { namespace: 'fixture' },
    release: 'rivet',
    sessionPath,
    settings: { domain: 'staging.invalid' },
    operation: { operationId: 'fixture' },
    remaining: () => 1000,
    fetchImpl: async (url, opts) => {
      requests++;
      assert.equal(url, origin + '/api/workflows/tree');
      assert.equal(opts.redirect, 'error');
      assert.deepEqual(opts.headers, { cookie: session.cookie });
      assert.ok(opts.signal);
      return Response.json(
        { root: '/', folders: [], projects: [] },
        { headers: partial ? { Link: '<next>; rel=next' } : {} },
      );
    },
  });
  assert.equal((await tree()).root, '/');
  partial = true;
  await assert.rejects(tree());
  await writeFile(sessionPath, JSON.stringify({ ...session, origin: 'https://other.invalid' }));
  await assert.rejects(tree());
  assert.equal(requests, 2);
});
