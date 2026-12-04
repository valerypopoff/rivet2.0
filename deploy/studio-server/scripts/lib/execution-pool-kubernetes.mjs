import assert from 'node:assert/strict';
import { createExecutionAutoscalerIO, PendingExecutionCpuSample } from './execution-autoscaler-kubernetes.mjs';
import {
  autoscalerPolicyFromConfig,
  executionPoolDemand,
  requiredExecutionPoolReplicas,
} from './execution-autoscaler.mjs';
import { waitForHaHeadroom, createHeadroomRead } from './ha-rollout-headroom.mjs';
import { runExecutionPoolTransition } from './execution-pool-transition.mjs';
import { createLegacyExecutionHttpHandoff } from './legacy-execution-http-handoff.mjs';
import { executionAdmissionCapacity } from './execution-autoscaler-admission.mjs';
import { observeKubernetesGet } from './kubernetes-read-errors.mjs';

// The existing wait retains its last pending error, and the provider writes the
// terminal error to private evidence. Never write a journal or sample again for diagnostics.
function pendingCandidate(controller, condition, extra) {
  return new PendingExecutionCpuSample(
    'Candidate execution capacity pending: ' +
      JSON.stringify({
        observedAt: new Date().toISOString(),
        uid: controller.metadata.uid,
        generation: controller.metadata.generation ?? null,
        observedGeneration: controller.status?.observedGeneration ?? null,
        requestedReplicas: controller.spec.replicas,
        readyReplicas: controller.status?.readyReplicas ?? null,
        condition,
        ...extra,
      }),
  );
}

export function createExecutionPoolKubernetes({
  plan,
  config,
  kube,
  release,
  namespace,
  timeoutMs,
  observePod,
  readRoutedPeers,
  status,
  beforeRetirement,
  afterRoutingWithdrawal = async () => {},
  withdraw,
  begin,
  waitForRoutingWithdrawal,
  waitForWithdrawal,
  bindCandidate,
  isCurrent,
  verifyProxy,
  artifact,
  service,
  candidateTemplate,
  routingWithdrawalClock,
}) {
  const policy = autoscalerPolicyFromConfig(config),
    ns = encodeURIComponent(namespace);
  let activeOperation;
  const observationTotals = { guards: 0, elapsedMs: 0, maximumGuardMs: 0, poolReads: 0, poolExecs: 0 };
  const readHeadroom = createHeadroomRead({ kube, namespace });
  const read = (name) =>
    readHeadroom(`/apis/apps/v1/namespaces/${ns}/statefulsets/${encodeURIComponent(name)}`, [
      'get',
      'statefulset',
      name,
      '-o',
      'json',
    ]);
  const transport = {
    json: async (method, url) => {
      assert.equal(method, 'GET', 'Pool headroom only reads resources');
      observationTotals.poolReads++;
      return readHeadroom(url);
    },
    exec: async (url, command) => {
      observationTotals.poolExecs++;
      const prefix = `/api/v1/namespaces/${ns}/pods/`;
      assert.ok(url.startsWith(prefix) && url.endsWith('/exec'));
      const name = decodeURIComponent(url.slice(prefix.length, -5));
      assert.ok([plan.previous.name, plan.candidate.name].some((pool) => name.startsWith(pool + '-')));
      return (await kube(['exec', name, '-c', 'api', '--', ...command])).stdout;
    },
  };
  const candidateCount = (controller) => {
    assert.ok(controller.metadata.uid, 'Candidate execution controller identity is missing');
    assert.ok(!controller.metadata.deletionTimestamp, 'Candidate execution controller is terminating');
    assert.equal(controller.metadata.labels?.['app.kubernetes.io/instance'], release);
    assert.equal(controller.spec.updateStrategy.type, 'OnDelete');
    bindCandidate(controller.metadata.uid);
    const count = controller.spec.replicas;
    assert.ok(Number.isSafeInteger(count) && count >= plan.previous.replicas && count <= policy.maxReplicas);
    return count;
  };
  const candidate = async (observation, minimumServing = 0) => {
    const controller = observation
      ? observation.controllers.find((owner) => owner?.metadata.name === plan.candidate.name)
      : await read(plan.candidate.name);
    const count = candidateCount(controller);
    let pending = !(controller.status?.observedGeneration >= controller.metadata.generation)
      ? pendingCandidate(controller, 'generation-not-observed')
      : null;
    let serving = 0;
    if (pending && !minimumServing) return { pending };
    const routed = await observeKubernetesGet(() => readRoutedPeers(plan.candidate.name));
    assert.ok(routed instanceof Set, 'Candidate execution Service routing is unconfirmed');
    for (let index = 0; index < count; index++) {
      const name = `${plan.candidate.name}-${index}`;
      const raw = observation?.pods.find((pod) => pod.metadata.name === name);
      const pod = observation
        ? raw && {
            name,
            uid: raw.metadata.uid,
            image: raw.spec.containers.find((c) => c.name === 'api')?.image,
            revision: raw.metadata.labels?.['controller-revision-hash'],
            ready: raw.status?.conditions?.some((c) => c.type === 'Ready' && c.status === 'True'),
            terminating: !!raw.metadata.deletionTimestamp,
          }
        : await observeKubernetesGet(() => observePod(name));
      if (raw) assert.equal(raw.metadata.labels?.['app.kubernetes.io/instance'], release);
      let condition;
      if (!pod) condition = 'pod-missing';
      else if (pod.terminating) condition = 'pod-terminating';
      else if (!pod.ready) condition = 'pod-not-ready';
      else if (!routed.has(pod.uid)) condition = 'pod-not-routed';
      else if (!(await isCurrent(pod, controller.status?.updateRevision))) condition = 'pod-revision-not-current';
      if (condition) {
        pending ??= pendingCandidate(controller, condition, { pod: name });
        if (!minimumServing) return { pending };
        continue;
      }
      const current = observation
        ? observation.snapshot.pods.find((sample) => sample.uid === pod.uid)
        : await status(pod);
      assert.equal(current.state, 'serving');
      assert.equal(current.operationId, null);
      serving++;
    }
    assert.ok(serving >= minimumServing, 'Candidate execution serving floor was lost');
    const confirmed = observation ? controller : await read(plan.candidate.name);
    assert.equal(confirmed.metadata.uid, controller.metadata.uid);
    if (!observation) candidateCount(confirmed);
    if (pending) return { pending };
    if (!(confirmed.status?.observedGeneration >= confirmed.metadata.generation))
      return { pending: pendingCandidate(confirmed, 'generation-not-observed') };
    if (
      confirmed.metadata.generation !== controller.metadata.generation ||
      confirmed.spec.replicas !== count ||
      confirmed.status?.updateRevision !== controller.status?.updateRevision
    )
      return { pending: pendingCandidate(confirmed, 'controller-changed-during-read') };
    return { uid: controller.metadata.uid, count };
  };
  const assertCapacity = async (state) => {
    const started = performance.now();
    try {
      await verifyProxy(activeOperation);
      await waitForHaHeadroom(
        async () => {
          // Starting Pods cannot authorize retirement. Wait using a cheap GET
          // before starting the paired per-Pod exec observation; repeatedly
          // launching readers during cold growth can itself drive CPU scaling.
          const controller = await read(plan.candidate.name);
          const count = candidateCount(controller);
          assert.equal(controller.metadata.uid, state.candidateUid);
          if (!(controller.status?.observedGeneration >= controller.metadata.generation))
            throw pendingCandidate(controller, 'generation-not-observed');
          if (controller.status?.readyReplicas !== count) throw pendingCandidate(controller, 'ready-replica-count');
          const io = createExecutionAutoscalerIO({ transport, ...config, policy, expectedUid: state.candidateUid });
          const observation = await io.poolSnapshot().catch((error) => {
            if (!(error instanceof PendingExecutionCpuSample)) throw error;
            throw pendingCandidate(controller, 'paired-pool-sample', { reason: error.message });
          });
          const { snapshot, peer } = observation;
          const ready = await candidate(observation);
          if (ready.pending) throw ready.pending;
          assert.equal(ready.uid, state.candidateUid);
          assert.equal(peer.uid, plan.previous.uid);
          assert.ok(
            snapshot.replicas + snapshot.poolCapacity.otherReplicas <= plan.maxReplicas,
            'Execution pools exceed the approved physical/connection capacity',
          );
          assert.ok(snapshot.poolCapacity.totalPods <= plan.maxReplicas);
          const requiredReplicas = Math.max(
            executionPoolDemand(snapshot, peer, policy, { candidateCapacity: true }),
            requiredExecutionPoolReplicas(snapshot, peer, policy),
          );
          if (requiredReplicas > ready.count)
            throw pendingCandidate(
              observation.controllers.find((owner) => owner?.metadata.uid === ready.uid),
              'insufficient-headroom',
              { requiredReplicas },
            );
          // Keep bootstrap and applied capacity distinguishable in the existing
          // handoff artifact. This is the latest guard, not a historical registry.
          observationTotals.admission = [snapshot, peer]
            .filter((pool) => pool.pods.length)
            .map((pool) => ({
              workloadUid: pool.uid,
              deploymentDefaults: [...new Set(pool.pods.map((pod) => pod.admissionPolicy?.deploymentDefault ?? null))],
              effectiveLimits: [...new Set(pool.pods.map((pod) => pod.limit))].sort((a, b) => a - b),
              ...executionAdmissionCapacity(pool.pods),
            }));
          const previous = activeOperation.record.executionPool.capacity;
          await activeOperation.checkpoint({
            executionPool: {
              ...activeOperation.record.executionPool,
              capacity: {
                minimumReady: Math.min(previous?.minimumReady ?? ready.count, ready.count),
                maximumPhysicalPods: Math.max(previous?.maximumPhysicalPods ?? 0, snapshot.poolCapacity.totalPods),
              },
            },
          });
        },
        { timeoutMs },
      );
    } finally {
      const elapsedMs = performance.now() - started;
      observationTotals.guards++;
      observationTotals.elapsedMs += elapsedMs;
      observationTotals.maximumGuardMs = Math.max(observationTotals.maximumGuardMs, elapsedMs);
    }
  };
  const httpHandoff = createLegacyExecutionHttpHandoff({
    kube,
    release,
    namespace,
    plan,
    service,
    candidateTemplate,
    observePod,
    timeoutMs,
    clock: routingWithdrawalClock,
    assertCapacity: () => assertCapacity(activeOperation.record.executionPool),
  });
  const verify = async (state) => {
    const ready = await waitForHaHeadroom(
      async () => {
        activeOperation.assertLease();
        const previous = await read(plan.previous.name);
        assert.equal(previous.metadata.uid, plan.previous.uid);
        assert.equal(previous.spec.replicas, 0);
        for (const owner of state.owners) assert.equal(await observeKubernetesGet(() => observePod(owner.name)), null);
        const current = await candidate(undefined, plan.previous.replicas);
        if (current.pending) throw current.pending;
        assert.equal(current.uid, state.candidateUid, 'Candidate execution pool identity changed');
        return current;
      },
      { timeoutMs },
    );
    activeOperation.assertLease();
    await httpHandoff.finish(activeOperation);
    await verifyProxy(activeOperation);
    return ready;
  };
  const io = {
    candidate: () => candidate(),
    assertCapacity,
    observe: observePod,
    status,
    prepare: (pod) => beforeRetirement(pod, { parallelPool: true }),
    prepareHttpHandoff: httpHandoff.prepare,
    beforeHttpWithdrawal: httpHandoff.beforeWithdraw,
    prepareFence: (pod) => afterRoutingWithdrawal(pod, { parallelPool: true }),
    withdraw,
    begin,
    waitForRoutingWithdrawal,
    waitForWithdrawal,
    verify,
    previous: async () => {
      const value = await read(plan.previous.name);
      return {
        uid: value.metadata.uid,
        replicas: value.spec.replicas,
        resourceVersion: value.metadata.resourceVersion,
      };
    },
    scalePrevious: async (current) => {
      await kube([
        'patch',
        'statefulset',
        plan.previous.name,
        '--type=json',
        '-p',
        JSON.stringify([
          { op: 'test', path: '/metadata/uid', value: current.uid },
          { op: 'test', path: '/metadata/resourceVersion', value: current.resourceVersion },
          { op: 'test', path: '/spec/replicas', value: plan.previous.replicas },
          { op: 'replace', path: '/spec/replicas', value: 0 },
        ]),
      ]);
    },
  };
  return {
    workload: plan.previous.name,
    run: async (operation) => {
      activeOperation = operation;
      const state = await runExecutionPoolTransition({ operation, plan, io, timeoutMs });
      await artifact('ha-execution-pool.json', JSON.stringify({ ...state, observations: observationTotals }, null, 2));
    },
    verify: (operation) => {
      activeOperation = operation;
      return verify(operation.record.executionPool);
    },
  };
}
