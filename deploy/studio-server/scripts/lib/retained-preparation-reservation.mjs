import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { claimHaReleaseJournal, readAvailableReleaseJournal } from './deployment-readiness.mjs';
import { releaseOperationJournalName } from './release-operation-journal.mjs';

// Use the same journal as rollout and autoscaling. A completed sample is not
// a lock: acquire it before changing policy or capacity, even at the idle floor.
export async function reserveRetainedPreparation(gate, { manifestDigest, idlePolicyDigest, policyDigest }) {
  await gate.assertProofContext();
  const { state, config, operation } = gate;
  const name = releaseOperationJournalName(config.release);
  const read = async () => {
    const object = JSON.parse((await gate.kube(['get', 'configmap', name, '-o', 'json'])).stdout);
    assert.equal(object.metadata.name, name);
    assert.equal(object.metadata.namespace, config.namespace);
    assert.ok(object.metadata.uid && object.metadata.resourceVersion && !object.metadata.deletionTimestamp);
    return { object, record: JSON.parse(object.data.record) };
  };
  const change = (fn) => state.change((r) => fn(r.executionProfileTransitions.prepare.reservation));
  let reservation = (await state.read()).record.executionProfileTransitions.prepare.reservation;
  if (!reservation) {
    const { resource } = await readAvailableReleaseJournal({
      kube: (...args) => gate.kube(...args),
      name,
      kind: 'ha',
      release: config.release,
      namespace: config.namespace,
      timeoutMs: config.deploymentTimeoutSeconds * 1000,
    });
    assert.ok(resource, 'Retained preparation needs its completed autoscaler journal');
    const previous = JSON.parse(resource.data.record);
    assert.equal(previous.autoscalingProtocol, 1);
    assert.equal(previous.phase, 'complete');
    assert.equal(previous.policyDigest, idlePolicyDigest);
    assert.equal(previous.manifestDigest, manifestDigest);
    reservation = {
      token: randomUUID(),
      runner: `retained-preparation-${operation.operationId}`,
      uid: resource.metadata.uid,
      expiresAt: Date.now() + config.deploymentTimeoutSeconds * 1000,
      phase: 'intent',
    };
    await state.change((r) => {
      r.executionProfileTransitions.prepare.reservation = reservation;
    });
    await gate.assertProofContext();
    const record = {
      protocol: 1,
      phase: 'preflight',
      release: config.release,
      namespace: config.namespace,
      manifestDigest,
      token: reservation.token,
      runner: reservation.runner,
      leaseExpiresAt: reservation.expiresAt,
      retainedPreparation: operation.operationId,
    };
    const result = await claimHaReleaseJournal({
      kube: (...args) => gate.kube(...args),
      name,
      release: config.release,
      namespace: config.namespace,
      timeoutMs: config.deploymentTimeoutSeconds * 1000,
      previousResource: resource,
      record,
    });
    assert.equal(result.metadata.uid, reservation.uid);
    await change((r) => {
      r.phase = 'held';
    });
  }
  const inspect = async () => {
    const current = await read();
    assert.equal(current.object.metadata.uid, reservation.uid, 'Preparation journal was replaced');
    assert.equal(current.record.token, reservation.token, 'Preparation ownership changed');
    assert.equal(current.record.release, config.release);
    assert.equal(current.record.namespace, config.namespace);
    assert.equal(current.record.manifestDigest, manifestDigest);
    return current;
  };
  const guard = async () => {
    await gate.assertProofContext();
    const current = await inspect();
    assert.equal(current.record.protocol, 1);
    assert.equal(current.record.phase, 'preflight', 'Preparation reservation is not held');
    assert.equal(current.record.retainedPreparation, operation.operationId);
    assert.equal(current.record.runner, reservation.runner);
    assert.equal(current.record.leaseExpiresAt, reservation.expiresAt);
    assert.ok(Date.now() < current.record.leaseExpiresAt, 'Preparation reservation expired');
    return current;
  };
  const release = async () => {
    await gate.assertProofContext();
    const current = await inspect();
    const phase = (await state.read()).record.executionProfileTransitions.prepare.reservation.phase;
    if (current.record.autoscalingProtocol === 1 && current.record.phase === 'complete') {
      assert.ok(['release-intent', 'released'].includes(phase), 'Unconfirmed preparation release');
      assert.equal(current.record.policyDigest, policyDigest);
    } else {
      await guard();
      assert.ok(phase !== 'release-intent', 'Uncertain reservation release cannot be replayed');
      await change((r) => {
        r.phase = 'release-intent';
      });
      const record = {
        autoscalingProtocol: 1,
        phase: 'complete',
        release: config.release,
        namespace: config.namespace,
        manifestDigest,
        policyDigest,
        token: reservation.token,
        runner: reservation.runner,
        leaseExpiresAt: Date.now(),
        lastScaleAt: Date.now(),
        lowSince: null,
        lastSampleAt: null,
      };
      const saved = JSON.parse(
        (
          await gate.kube(['replace', '-f', '-', '-o', 'json'], {
            input: JSON.stringify({ ...current.object, data: { record: JSON.stringify(record) } }),
          })
        ).stdout,
      );
      assert.equal(saved.metadata.uid, reservation.uid);
      assert.deepEqual(JSON.parse(saved.data.record), record);
    }
    await change((r) => {
      r.phase = 'released';
    });
  };
  // A lost claim reply can be observed here; it never authorizes a second claim.
  const current = await inspect();
  if (current.record.protocol === 1) {
    await guard();
    if (reservation.phase === 'intent')
      await change((r) => {
        r.phase = 'held';
      });
  } else {
    assert.ok(['release-intent', 'released'].includes(reservation.phase));
    assert.equal(current.record.autoscalingProtocol, 1);
    assert.equal(current.record.policyDigest, policyDigest);
  }
  return {
    held: current.record.protocol === 1,
    guard,
    release,
    async waitForController(name) {
      await guard();
      const remaining = Math.floor((reservation.expiresAt - Date.now()) / 1000);
      assert.ok(remaining > 0, 'Preparation reservation expired');
      // Recreate must finish before releasing the journal: otherwise the old
      // controller could reacquire it using the old idle policy.
      await gate.kube(['rollout', 'status', `deployment/${name}`, `--timeout=${remaining}s`]);
      await guard();
    },
  };
}
