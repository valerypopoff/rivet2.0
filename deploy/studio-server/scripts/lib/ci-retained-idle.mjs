import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { backendUpgradeBudget } from './backend-upgrade-budget.mjs';
import { getStudioServerReleaseManifestDigest as digest } from './studio-server-release-manifest.mjs';
import { verifyRetainedStagingCleanup } from './retained-staging-cleanup.mjs';
import { managedGateSignal } from './managed-gate-command.mjs';

/** Exercise the real guarded Helm configuration transition, without claiming
 * a same-image change is an application upgrade. Used only by Kind diagnostics. */
export async function prepareCiIdleTransition(gate, wait) {
  assert.equal(gate.binding?.cluster, 'rivet-managed-release');
  await gate.assertProofContext();
  const { state } = gate;
  await state.change((r) => {
    r.testPhases = { prepare: { state: 'intent' } };
  });
  await gate.prepareRetainedExecutionProfile();
  const values = await gate.verifyRetainedInstallation(gate.operation.candidate);
  const pool = await gate.retainedExecutionPool(values);
  const deadline = performance.now() + 180000;
  const op = {
    record: { token: randomUUID() },
    assertLease() {
      managedGateSignal()?.throwIfAborted();
      assert.ok(performance.now() < deadline, 'Focused budget deadline expired');
    },
    checkpoint: async (delta) => {
      await state.change((r) => {
        r.focusedIdleBudget = { ...r.focusedIdleBudget, ...delta };
      });
      Object.assign(op.record, delta);
    },
  };
  const budget = backendUpgradeBudget({
    kube: async (...args) => {
      await gate.assertProofContext();
      return gate.kube(...args);
    },
    backend: pool.backend,
    namespace: gate.config.namespace,
    release: gate.config.release,
    wait: (check, label) => wait(label, check),
  });
  await budget.acquire(op);
  const active = gate.values(gate.operation.candidate.images);
  active.ha.rolloutResourceVersions = { ...pool.versions, ...(await budget.templateGuard(op)) };
  active.replicaCount = { ...active.replicaCount, ...pool.frontends, execution: pool.replicas };
  active.workflowSchema = { ...active.workflowSchema, migrationJob: { enabled: false } };
  await gate.apply(active, 'focused-idle-guarded-values.json');
  await budget.release(op);
}

/** Same closure as the connected journey, after owned fixture data is removed.
 * A fresh controller observation and the existing ownership verifier decide idle. */
export async function finishCiRetainedIdle(gate, manifest) {
  const { state } = gate;
  const { record } = await state.read();
  assert.ok(record.closed && record.acceptedWorkSettled && record.phase === 'settled');
  await gate.idleRetainedExecutionProfile();
  const receipt = await state.application.finish({
    healthy: true,
    dataCleaned: true,
    manifestDigest: digest(manifest),
  });
  await state.change((r) => {
    r.retainedCleanup = receipt;
  });
  const idle = await verifyRetainedStagingCleanup(state);
  assert.equal(idle.retainedApplication.phase, 'idle');
  assert.equal(idle.retainedApplication.namespaceUid, gate.namespaceUid);
  return idle;
}
