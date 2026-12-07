import assert from 'node:assert/strict';
import test from 'node:test';
import { qualifyCiRetainedRecovery } from './lib/ci-retained-recovery.mjs';
import { collectCiRetainedDiagnostic } from './lib/ci-retained-diagnostics.mjs';
import { ciRetainedRecoveryFixture } from './test-fixtures/ci-retained-recovery.mjs';
import { withManagedGateSignal } from './lib/managed-gate-command.mjs';

test('the complete recovery helper drains every owner, loses one acknowledged DELETE and resumes without replay', async () => {
  const f = ciRetainedRecoveryFixture();
  const result = await qualifyCiRetainedRecovery(f.gate, f.createRegistry, f.wait);
  assert.equal(result.outcome, 'passed');
  assert.equal(result.deleteRequests, 1);
  assert.equal(result.physicalAbsenceVerified, true);
  assert.equal(f.calls.filter((c) => c.method === 'DELETE' && c.resource === f.nsPath).length, 1);
  assert.ok([...f.retirements.values()].every((owner) => owner.snapshot().state === 'drained'));
  assert.equal(f.gate.retainedRecoveryStep, undefined);
});

test('recovery freezes its inventory after the real drain instead of before an owned final write', async () => {
  let hash = 'a'.repeat(64);
  let reads = 0;
  let retireCommands = 0;
  const f = ciRetainedRecoveryFixture({
    beforeExec: ({ command }) => {
      if (command[1] === '/opt/rivet/retire-backend.mjs' && command.length > 2) {
        retireCommands++;
        hash = 'b'.repeat(64);
      }
    },
    readMetadata: () => {
      reads++;
      assert.ok(retireCommands > 0, 'A live inventory must not be called frozen');
      return { tables: { workflows: [{ workflow_id: 'project', hash, objects: [] }] }, objects: [] };
    },
  });
  const result = await qualifyCiRetainedRecovery(f.gate, f.createRegistry, f.wait);
  assert.ok(reads >= 3);
  assert.equal(retireCommands, 4, 'Each owner must be retired once, including across reset resumption');
  assert.equal(result.writerSettlement.protocol, 1);
  assert.equal(result.writerSettlement.owners.length, 4);
  assert.match(result.writerSettlement.snapshotHash, /^[a-f0-9]{64}$/);
  assert.equal(result.deleteRequests, 1);
});

test('an older drained status cannot grant a frozen-inventory proof or allow deletion', async () => {
  const f = ciRetainedRecoveryFixture({ writerSettlementProtocol: 0 });
  await assert.rejects(qualifyCiRetainedRecovery(f.gate, f.createRegistry, f.wait), /settlement is unsupported/);
  assert.equal(f.gate.retainedRecoveryStep, 'prepare-writers');
  assert.equal(f.gate.retainedRecoveryObservation.deleteRequests, 0);
  assert.ok(f.gate.retainedRecoveryObservation.lock.present);
});

test('an owner replacement during the frozen snapshot stops recovery before approval or deletion', async () => {
  let f;
  let first = true;
  f = ciRetainedRecoveryFixture({
    readMetadata: () => {
      if (first) {
        first = false;
        const [name, owner] = f.retirements.entries().next().value;
        f.retirements.set(name, {
          snapshot: () => ({ ...owner.snapshot(), incarnation: 'replacement' }),
          begin: () => assert.fail('A replacement owner must not be retired automatically'),
        });
      }
      return { tables: { workflows: [{ workflow_id: 'project', hash: 'a'.repeat(64), objects: [] }] }, objects: [] };
    },
  });
  await assert.rejects(qualifyCiRetainedRecovery(f.gate, f.createRegistry, f.wait), /incarnation changed/);
  assert.equal(f.gate.retainedRecoveryObservation.deleteRequests, 0);
  assert.ok(f.gate.retainedRecoveryObservation.lock.present);
});

test('an unexpected pre-DELETE error stays primary and stops recovery, even when diagnostic reads fail', async () => {
  const failure = Error('private retirement failure');
  let failed = false;
  const f = ciRetainedRecoveryFixture({
    beforeExec: ({ command }) => {
      if (command[1] === '/opt/rivet/retire-backend.mjs') {
        failed = true;
        throw failure;
      }
    },
    beforeJson: () => {
      if (failed) throw Error('private observation failure');
    },
  });
  await assert.rejects(qualifyCiRetainedRecovery(f.gate, f.createRegistry, f.wait), (e) => e === failure);
  assert.equal(f.gate.retainedRecoveryStep, 'prepare-writers');
  assert.deepEqual(f.gate.retainedRecoveryObservation, {
    outcome: 'rejected-before-delete',
    deleteRequests: 0,
    deleteAcknowledgements: 0,
    journal: { unavailable: true },
    namespace: { unavailable: true },
    application: { unavailable: true },
    lock: { unavailable: true },
  });
  assert.equal(f.calls.filter((c) => c.method === 'DELETE').length, 0);
  f.gate.kube = async () => {
    throw Error('private diagnostic failure');
  };
  const report = await collectCiRetainedDiagnostic(f.gate, failure);
  assert.equal(report.unavailable, true);
  assert.equal(report.recovery.outcome, 'rejected-before-delete');
  assert.ok(!JSON.stringify(report).includes('private'));
});

test('an unacknowledged namespace DELETE never becomes the injected loss or authorizes resume', async () => {
  const failure = Error('private DELETE transport failure');
  const f = ciRetainedRecoveryFixture({
    beforeJson: ({ method, resource }) => {
      if (method === 'DELETE' && resource === f.nsPath) throw failure;
    },
  });
  await assert.rejects(qualifyCiRetainedRecovery(f.gate, f.createRegistry, f.wait), (e) => e === failure);
  const observation = f.gate.retainedRecoveryObservation;
  assert.equal(observation.outcome, 'delete-unacknowledged');
  assert.equal(observation.deleteRequests, 1);
  assert.equal(observation.deleteAcknowledgements, 0);
  assert.equal(observation.journal.phase, 'deleting');
  assert.equal(observation.journal.namespaceDeleteIssued, true);
  assert.deepEqual(observation.namespace, { present: true, expectedUid: true, deleting: false });
  assert.ok(observation.application.present && observation.lock.present);
  assert.equal(f.calls.filter((c) => c.method === 'DELETE').length, 1);
});

test('an underlying lost DELETE reply remains a failure even when its deletion committed', async () => {
  const failure = Error('private real lost reply');
  const f = ciRetainedRecoveryFixture({
    beforeJson: ({ method, resource, objects }) => {
      if (method !== 'DELETE' || resource !== f.nsPath) return;
      for (const [key] of objects)
        if (key === f.nsPath || key.includes('/namespaces/rivet-staging-recovery-test/')) objects.delete(key);
      throw failure;
    },
  });
  await assert.rejects(qualifyCiRetainedRecovery(f.gate, f.createRegistry, f.wait), (e) => e === failure);
  assert.equal(f.gate.retainedRecoveryObservation.outcome, 'delete-unacknowledged');
  assert.equal(f.gate.retainedRecoveryObservation.namespace.present, false);
  assert.equal(f.gate.retainedRecoveryObservation.deleteAcknowledgements, 0);
  assert.equal(f.calls.filter((c) => c.method === 'DELETE').length, 1);
  assert.equal(f.gate.retainedRecoveryObservation.lock.present, true);
});

test('cancelled recovery does not start extra diagnostic API calls or replace the original error', async () => {
  const controller = new AbortController();
  const failure = Error('original cancellation');
  let cancelled = false;
  const f = ciRetainedRecoveryFixture({
    beforeExec: ({ command }) => {
      if (command[1] === '/opt/rivet/retire-backend.mjs') {
        cancelled = true;
        controller.abort(failure);
        throw failure;
      }
    },
    beforeJson: () => assert.equal(cancelled, false, 'No additional reads after cancellation'),
  });
  await assert.rejects(
    withManagedGateSignal(controller.signal, () => qualifyCiRetainedRecovery(f.gate, f.createRegistry, f.wait)),
    (e) => e === failure,
  );
  assert.equal(f.gate.retainedRecoveryObservation.journal.unavailable, true);
  assert.equal(f.gate.retainedRecoveryObservation.lock.unavailable, true);
});

test('a reset that resolves without the injection is rejected and never rerun', async () => {
  let vanished = false;
  const f = ciRetainedRecoveryFixture({
    beforeJson: ({ method, body, objects }) => {
      if (method !== 'PUT' || !body.data?.record) return;
      const record = JSON.parse(body.data.record);
      if (!record.namespaceDeleteIssued || vanished) return;
      vanished = true;
      // Another observer can see absence after durable intent. That may settle
      // the engine, but it does not exercise this diagnostic's lost-reply case.
      for (const [key] of objects)
        if (key === f.nsPath || key.includes('/namespaces/rivet-staging-recovery-test/')) objects.delete(key);
    },
  });
  await assert.rejects(qualifyCiRetainedRecovery(f.gate, f.createRegistry, f.wait), /resolved without the expected/);
  assert.equal(f.gate.retainedRecoveryStep, 'inject-lost-delete');
  assert.equal(f.gate.retainedRecoveryObservation.outcome, 'resolved-without-injection');
  assert.equal(f.gate.retainedRecoveryObservation.deleteRequests, 0);
  assert.equal(f.gate.retainedRecoveryObservation.journal.phase, 'complete');
});

test('a failure while resuming retains the one acknowledged DELETE and leaves the lock owned', async () => {
  const failure = Error('private application deletion failure');
  const f = ciRetainedRecoveryFixture({
    beforeJson: ({ method, resource }) => {
      if (method === 'DELETE' && resource.endsWith('/configmaps/rivet-staging-recovery-test')) throw failure;
    },
  });
  await assert.rejects(qualifyCiRetainedRecovery(f.gate, f.createRegistry, f.wait), (e) => e === failure);
  const observation = f.gate.retainedRecoveryObservation;
  assert.equal(f.gate.retainedRecoveryStep, 'resume-reset');
  assert.equal(observation.outcome, 'resume-failed');
  assert.equal(observation.deleteRequests, 1);
  assert.equal(observation.deleteAcknowledgements, 1);
  assert.equal(observation.namespace.present, false);
  assert.equal(observation.application.expectedUid, true);
  assert.equal(observation.lock.expectedUid, true);
  assert.equal(observation.journal.lockReleaseIssued, false);
});
