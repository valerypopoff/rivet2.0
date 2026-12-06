import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

export function runSchedulingCommand(command, args, { input, timeoutMs = 30_000, exec = execFileSync } = {}) {
  assert.ok(
    Number.isSafeInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 30_000,
    'Invalid scheduling command timeout',
  );
  return exec(command, args, {
    encoding: 'utf8',
    input: input && JSON.stringify(input),
    stdio: ['pipe', 'pipe', 'pipe'],
    timeout: timeoutMs,
  });
}

export function createSchedulingPodFactory({ namespace, owner, labels, placement, ownedNodes }) {
  const assertSpread = (spec) => {
    assert.ok(spec.topologySpreadConstraints?.length, 'Scheduling fixture requires chart topology spread');
    assert.ok(
      spec.topologySpreadConstraints.every((c) => (c.nodeAffinityPolicy ?? 'Honor') === 'Honor'),
      'Topology spread must honor the fixture Node selector',
    );
  };
  assertSpread(placement);
  return (name, spec = {}) => {
    const seed = name.startsWith('seed');
    if (seed)
      assert.ok(
        ownedNodes.some((n) => n.name === spec.nodeName && n.uid),
        'Seed requires an owned synthetic Node',
      );
    else assert.equal(spec.nodeName, undefined, 'Scheduler test Pods must start unbound');
    const podSpec = {
      terminationGracePeriodSeconds: 0,
      containers: [{ name: 'fixture', image: 'registry.k8s.io/pause:3.10' }],
      topologySpreadConstraints: structuredClone(placement.topologySpreadConstraints),
      affinity: structuredClone(placement.affinity),
      ...spec,
      nodeSelector: { 'rivet.test/owner': owner },
    };
    assertSpread(podSpec);
    return {
      apiVersion: 'v1',
      kind: 'Pod',
      metadata: { name, namespace, labels: { ...labels, 'pod-template-hash': seed ? 'old' : 'new' } },
      spec: podSpec,
    };
  };
}

export async function observeSchedulingPod({
  identity,
  owner,
  expectedNode,
  message,
  read,
  now = () => performance.now(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  const started = now(),
    deadline = started + 20_000;
  let current,
    condition,
    lastObservationMs,
    samples = 0;
  const result = () => ({
    name: identity.name,
    uid: identity.uid,
    node: current.spec.nodeName ?? null,
    reason: condition?.reason ?? 'Scheduled',
    message,
    elapsedMs: now() - started,
    observationMs: 20_000,
    lastObservationMs,
    samples,
  });
  try {
    assert.ok(
      identity?.name && identity.uid && owner,
      'Scheduling observation requires its original Pod identity and owner',
    );
    for (;;) {
      const remaining = deadline - now();
      if (remaining < 1 || (!expectedNode && samples && remaining <= 250)) {
        // A final fractional millisecond cannot be passed as an unbounded zero
        // timeout. The last negative polling interval is a wait, not a new CLI
        // read that would be killed before its normal startup can finish.
        if (!current) throw Error(`${identity.name}: observation window expired`);
        if (remaining > 0) {
          // Native timers can wake slightly early. Recheck the original clock
          // instead of claiming a full window after one requested delay.
          await sleep(Math.max(1, remaining));
          continue;
        }
        break;
      }
      current = await read(identity.name, Math.floor(Math.min(30_000, remaining)));
      if (now() >= deadline) throw Error(`${identity.name}: observation window expired during read`);
      assert.equal(current.metadata?.name, identity.name, 'Scheduling Pod identity changed');
      assert.equal(current.metadata?.uid, identity.uid, 'Scheduling Pod identity changed');
      assert.equal(current.metadata?.labels?.['rivet.test/owner'], owner, 'Scheduling Pod owner changed');
      condition = current.status?.conditions?.find((c) => c.type === 'PodScheduled');
      lastObservationMs = now() - started;
      samples++;
      if (current.spec.nodeName && current.spec.nodeName !== expectedNode)
        throw Error(
          `${identity.name}: assigned to unexpected node ${current.spec.nodeName}; expected ${expectedNode ?? 'Pending'}`,
        );
      if (expectedNode && current.spec.nodeName === expectedNode) return result();
      const waitMs = Math.min(250, deadline - now());
      if (waitMs > 0) await sleep(waitMs);
      if (now() >= deadline) break;
    }
    assert.ok(samples > 1, `${identity.name}: negative observation requires repeated samples`);
    assert.ok(
      !expectedNode &&
        current &&
        !current.spec.nodeName &&
        condition?.status === 'False' &&
        condition.reason === 'Unschedulable' &&
        /topology spread/i.test(condition.message),
      `${identity.name}: expected ${message}`,
    );
    return result();
  } catch (error) {
    error.scheduling = {
      name: identity?.name ?? null,
      uid: identity?.uid ?? null,
      expectedNode: expectedNode ?? null,
      actualNode: current?.spec?.nodeName ?? null,
      reason: condition?.reason ?? null,
      elapsedMs: now() - started,
      lastObservationMs,
      samples,
    };
    throw error;
  }
}

export async function runSchedulingFixture({ execute, writeReport, cleanup }) {
  let failure;
  const errors = [];
  try {
    await execute();
  } catch (error) {
    failure = error;
    errors.push(error);
  }
  try {
    await writeReport(failure);
  } catch (error) {
    errors.push(error);
  }
  try {
    await cleanup();
  } catch (error) {
    errors.push(error);
  }
  if (errors.length === 1) throw errors[0];
  if (errors.length)
    throw new AggregateError(errors, 'Scheduling fixture failed; additional reporting or cleanup failures', {
      cause: errors[0],
    });
}
