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
import { createHash } from 'node:crypto';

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
  assert.equal((await verifyQuarantineControlClosure(afterReset)).outcome, 'control-closure-observed');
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
