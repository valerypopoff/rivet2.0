import assert from 'node:assert/strict';
import { applyExecutionProfile, assertExecutionProfile, executionProfile } from './execution-profile.mjs';
import { autoscalerPolicyDigest, autoscalerPolicyFromConfig } from './execution-autoscaler.mjs';
import { restoredBackendBudgetGuard, normalBackendBudgetGuard } from './backend-upgrade-budget.mjs';
import { assertStagingBootstrapOrigin, retainedStagingOriginProof } from './staging-bootstrap-origin.mjs';
import { qualificationExecutionBaseline } from './ha-release-evidence.mjs';
import { qualificationHash } from './runtime-qualification-execution.mjs';
import { objectDigest } from './guarded-kubernetes-patch.mjs';
import { RETAINED_REUSE } from './retained-staging-reuse.mjs';
import { reserveRetainedPreparation } from './retained-preparation-reservation.mjs';

// Helm serializes maps in its own key order. Existing journals retain their
// exact legacy digest contract and can never authorize a second write.
const idleValuesDigest = (values, intent) =>
  intent.valuesDigest.startsWith('canonical-sha256:')
    ? 'canonical-sha256:' + objectDigest(values)
    : qualificationHash(values);

/** Before observation, touch only the controller policy and upward replica
 * count. Reapplying the candidate chart here could prematurely update the old
 * application's templates. Each CAS write has its own read-back-only recovery. */
async function prepareRetainedTestCapacity(gate, profile) {
  const { operation, state } = gate;
  await gate.assertProofContext();
  let { record } = await state.read();
  assert.equal(record.testPhases?.prepare?.state, 'intent');
  const values = await gate.verifyRetainedInstallation(gate.currentManifest);
  assertExecutionProfile(values, profile);
  let pool = await gate.retainedExecutionPool(values);
  assert.deepEqual(
    { ...pool.controller.policy, minReplicas: operation.policy.minReplicas },
    operation.policy,
    'Retained controller policy changed beyond its idle floor',
  );
  if (!record.executionProfileTransitions?.prepare) {
    // Wait for a completed observation, then reserve the shared journal below.
    // Spare workers during stabilization are healthy capacity, not a reason to
    // wait for an entire scale-down before immediately growing again.
    const minimum = values.autoscaling.execution.minReplicas;
    assert.ok([1, 2].includes(minimum));
    assert.equal(pool.controller.policy.minReplicas, minimum, 'Retained idle policy differs from its saved values');
    await gate.waitRetainedExecutionProfile({
      uid: pool.uid,
      name: pool.name,
      idle: true,
      minimum,
      manifest: gate.currentManifest,
      profile,
      after: Date.now(),
      policyDigest: autoscalerPolicyDigest({ ...operation.policy, minReplicas: minimum }),
    });
    const settled = await gate.retainedExecutionPool(values);
    assert.equal(settled.uid, pool.uid, 'Retained execution owner was replaced during idle settlement');
    pool = settled;
    await state.change((current) => {
      current.executionProfileTransitions ??= {};
      current.executionProfileTransitions.prepare = {
        uid: pool.uid,
        name: pool.name,
        startedAt: Date.now(),
        state: 'intent',
        steps: {},
      };
    });
  }
  const receipt = (await state.read()).record.executionProfileTransitions.prepare;
  assert.equal(receipt.uid, pool.uid, 'Retained execution owner was replaced');
  assert.equal(receipt.name, pool.name);
  const reservation = await reserveRetainedPreparation(gate, {
    manifestDigest: values.release.production.manifestDigest,
    idlePolicyDigest: autoscalerPolicyDigest(pool.controller.policy),
    policyDigest: autoscalerPolicyDigest(operation.policy),
  });
  for (const [key, kind, name, uid] of [
    ['controller', 'deployment', pool.controller.name, pool.controller.uid],
    ['workers', 'statefulset', pool.name, pool.uid],
  ]) {
    await gate.assertProofContext();
    const object = JSON.parse((await gate.kube(['get', kind, name, '-o', 'json'])).stdout);
    assert.equal(object.metadata.uid, uid);
    assert.ok(object.metadata.resourceVersion && !object.metadata.deletionTimestamp);
    let field = '/spec/replicas',
      before = object.spec.replicas,
      target = Math.max(before, qualificationExecutionBaseline(operation));
    if (key === 'controller') {
      const containers = object.spec.template.spec.containers;
      const container = containers.findIndex((item) => item.name === 'autoscaler');
      assert.ok(container >= 0);
      const env = containers[container].env.findIndex((item) => item.name === 'RIVET_AUTOSCALER_CONFIG');
      assert.ok(env >= 0 && !containers[container].env[env].valueFrom);
      before = containers[container].env[env].value;
      const config = JSON.parse(before);
      assert.equal(config.namespace, gate.config.namespace);
      assert.equal(config.release, gate.config.release);
      assert.equal(config.workload, pool.name);
      assert.equal(config.manifestDigest, values.release.production.manifestDigest);
      assert.equal(config.image, `${values.images.api.repository}@${values.images.api.digest}`);
      assert.deepEqual(
        { ...autoscalerPolicyFromConfig(config), minReplicas: operation.policy.minReplicas },
        operation.policy,
        'Retained controller policy changed beyond its idle floor',
      );
      const desired = { ...config, policy: { ...config.policy, minReplicas: operation.policy.minReplicas } };
      delete desired.stagingSingleExecution;
      target = JSON.stringify(desired);
      field = `/spec/template/spec/containers/${container}/env/${env}/value`;
    } else assert.ok(Number.isSafeInteger(before) && before >= 1 && before <= operation.policy.maxReplicas);
    record = (await state.read()).record;
    const intent = record.executionProfileTransitions.prepare.steps[key];
    if (intent) {
      assert.equal(intent.uid, uid, 'Retained preparation owner was replaced');
      assert.ok(
        key === 'workers' ? before >= intent.target : before === intent.target,
        'Uncertain retained preparation write is not confirmed; do not replay',
      );
      if (key === 'controller') assert.equal(intent.target, target);
    } else {
      await state.change((current) => {
        current.executionProfileTransitions.prepare.steps[key] = {
          uid,
          target,
          state: before === target ? 'observed' : 'intent',
        };
      });
      if (before !== target) {
        await reservation.guard();
        await gate.kube([
          'patch',
          kind,
          name,
          '--type=json',
          '-p',
          JSON.stringify([
            { op: 'test', path: '/metadata/uid', value: uid },
            { op: 'test', path: '/metadata/resourceVersion', value: object.metadata.resourceVersion },
            { op: 'test', path: field, value: before },
            { op: 'replace', path: field, value: target },
          ]),
        ]);
      }
    }
    await state.change((current) => {
      current.executionProfileTransitions.prepare.steps[key].state = 'acknowledged';
    });
  }
  if (reservation.held) await reservation.waitForController(pool.controller.name);
  await reservation.release();
  const policyDigest = autoscalerPolicyDigest(operation.policy);
  await gate.waitRetainedExecutionProfile({
    uid: pool.uid,
    name: pool.name,
    idle: false,
    minimum: operation.policy.minReplicas,
    profile,
    policyDigest,
    after: receipt.startedAt,
  });
  await state.change((current) => {
    current.executionProfileTransitions.prepare.state = 'settled';
  });
}

/** Read-only admission shared by recovery and the actual idle transition.
 * A reviewed legacy import observes a current normal budget; it does not
 * manufacture an earlier upgrade or an initially-empty-store receipt. */
export async function inspectRetainedIdleTransition(gate, manifest = gate.operation.candidate) {
  if (!gate.operation.stagingExecutionProfile) return null;
  const profile = executionProfile(gate.operation.stagingExecutionProfile, { staging: true });
  await gate.assertProofContext();
  const { object, record } = await gate.state.read();
  assert.ok(record.closed && record.acceptedWorkSettled && record.phase === 'settled');
  const values = await gate.verifyRetainedInstallation(manifest);
  assertExecutionProfile(values, profile);
  assert.equal(values.autoscaling.executionController?.enabled, true);
  assert.notEqual(values.autoscaling.executionController.suspended, true);
  const pool = await gate.retainedExecutionPool(values);
  const budgetContext = {
    kube: (args) => gate.kube(args),
    backend: pool.backend,
    namespace: gate.config.namespace,
    release: gate.config.release,
  };
  const intent = record.executionProfileTransitions?.idle;
  const versions = values.ha.rolloutResourceVersions;
  const noGuards =
    versions === undefined ||
    (versions && typeof versions === 'object' && !Array.isArray(versions) && Object.keys(versions).length === 0);
  let budgetGuard;
  if (intent) {
    assert.equal(pool.uid, intent.uid, 'Retained execution owner was replaced');
    assert.equal(pool.name, intent.name);
    assert.equal(
      idleValuesDigest(values, intent),
      intent.valuesDigest,
      'Uncertain retained profile write is not confirmed; do not replay',
    );
    assert.equal(intent.minimum, profile.minReplicas);
    budgetGuard = await restoredBackendBudgetGuard(budgetContext, values.ha.rolloutResourceVersions);
  } else if (gate.lastVerifiedHelmVersion === 1 && noGuards) {
    if (record.retainedApplication?.bootstrap) {
      const origin = assertStagingBootstrapOrigin(record);
      assert.equal(origin.registryUid, object.metadata.uid, 'Bootstrap origin registry changed');
      assert.equal(record.helmWrites?.length, 1, 'Bootstrap has more than one Helm write intent');
      const original = record.helmWrites[0];
      assert.ok(['intent', 'acknowledged'].includes(original.state), 'Bootstrap Helm intent is unconfirmed');
      if (original.version !== undefined) assert.equal(original.version, 1);
      assert.equal(original.valuesDigest, objectDigest(values), 'Bootstrap Helm values changed');
      assert.equal(original.manifestDigest, values.release.production.manifestDigest, 'Bootstrap manifest changed');
    } else {
      assert.equal(record.maintenanceKind, RETAINED_REUSE, 'Missing reviewed legacy maintenance authority');
      assert.equal(record.cleanupOwner?.kind, 'maintenance-journal');
      assert.equal(record.cleanupOwner.uid, object.metadata.uid, 'Legacy idle maintenance journal changed');
      const proof = retainedStagingOriginProof(record);
      if (record.preservation) assert.deepEqual(proof, record.preservation.originProof);
      else assert.equal(proof.kind, 'reviewed-legacy-import');
      assert.equal(record.scope?.namespaceUid, record.namespaceUid);
      assert.equal(record.scope?.applicationUid, proof.applicationUid);
      assert.equal(record.scope?.applicationNonce, proof.applicationNonce);
      if (!record.preservation)
        assert.equal(proof.evidence.planHash, record.planDigest, 'Legacy idle reviewed plan changed');
      else assert.match(record.planDigest, /^[a-f0-9]{64}$/);
      assert.equal(
        record.scope?.manifestDigest,
        values.release.production.manifestDigest,
        'Legacy idle manifest changed',
      );
      assert.equal(record.scope?.namespace, gate.config.namespace);
      assert.equal(record.scope?.release, gate.config.release);
    }
    budgetGuard = await normalBackendBudgetGuard(budgetContext);
  } else budgetGuard = await restoredBackendBudgetGuard(budgetContext, values.ha.rolloutResourceVersions);
  return { profile, record, values, pool, budgetContext, budgetGuard };
}

/** Change only the retained application's idle/test floor, under its existing
 * operation owner. Helm never directly reduces replicas: the autoscaler drains
 * accepted work. An uncertain Helm write is observed, never replayed. */
export async function transitionRetainedExecutionProfile(gate, { idle, manifest = gate.operation.candidate }) {
  const operation = gate.operation;
  if (!operation.stagingExecutionProfile) return;
  if (!idle)
    return prepareRetainedTestCapacity(gate, executionProfile(operation.stagingExecutionProfile, { staging: true }));
  const { profile, record, values, pool, budgetContext, budgetGuard } = await inspectRetainedIdleTransition(
    gate,
    manifest,
  );
  const state = gate.state;
  const minimum = profile.minReplicas;
  let intent = record.executionProfileTransitions?.idle;
  if (!intent) {
    const target = applyExecutionProfile(values, profile);
    target.ha.rolloutResourceVersions = { ...pool.versions, ...budgetGuard };
    target.replicaCount = { ...target.replicaCount, ...pool.frontends };
    target.ha.stagingSingleExecution = minimum === 1;
    target.autoscaling.execution.minReplicas = minimum;
    target.replicaCount.execution = pool.replicas;
    target.workflowSchema = { ...target.workflowSchema, migrationJob: { enabled: false } };
    intent = {
      uid: pool.uid,
      name: pool.name,
      valuesDigest: 'canonical-sha256:' + objectDigest(target),
      minimum,
      startedAt: Date.now(),
      state: 'intent',
    };
    await state.change((current) => {
      current.executionProfileTransitions ??= {};
      assert.ok(!current.executionProfileTransitions.idle);
      current.executionProfileTransitions.idle = intent;
    });
    // No application images/settings/template are changed by this transition.
    await gate.apply(target, 'retained-execution-idle.json');
    await state.change((current) => {
      current.executionProfileTransitions.idle.state = 'acknowledged';
    });
  }
  // A successful command acknowledgement is not proof that its exact values
  // became the current deployed Helm revision. Check before waiting on a
  // controller that may otherwise still be running the previous policy.
  const deployed = await gate.verifyRetainedInstallation(manifest);
  assert.equal(idleValuesDigest(deployed, intent), intent.valuesDigest, 'Retained profile write is not confirmed');
  const policyDigest = autoscalerPolicyDigest({ ...operation.policy, minReplicas: minimum });
  await gate.waitRetainedExecutionProfile({
    uid: intent.uid,
    name: intent.name,
    idle,
    minimum,
    policyDigest,
    profile,
    after: intent.startedAt,
    manifest,
  });
  // Controller scaling does not edit Helm's values. Read back an acknowledged
  // write too, so an intervening operator change cannot acquire an idle receipt.
  const confirmed = await gate.verifyRetainedInstallation(manifest);
  assert.equal(
    idleValuesDigest(confirmed, intent),
    intent.valuesDigest,
    'Retained profile values changed during settlement',
  );
  await restoredBackendBudgetGuard(budgetContext, confirmed.ha.rolloutResourceVersions);
  await state.change((current) => {
    current.executionProfileTransitions.idle = { ...intent, state: 'settled', policyDigest };
  });
}
