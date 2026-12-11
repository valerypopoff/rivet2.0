import assert from 'node:assert/strict';

export const stagingWriterPath = (writer) => {
  for (const key of ['namespace', 'name']) assert.match(writer[key], /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/);
  assert.ok(typeof writer.uid === 'string' && writer.uid);
  return `/api/v1/namespaces/${writer.namespace}/pods/${writer.name}`;
};

/** Diagnostic classification is deliberately separate from takeover authority. */
export function classifyStagingActor(pod, actor, events = []) {
  if (!pod)
    return {
      state: 'absent',
      actorUid: actor.uid,
      events: events
        .filter((e) => e.involvedObject?.uid === actor.uid)
        .slice(-20)
        .map((e) => ({ reason: e.reason, message: String(e.message ?? '').slice(0, 1024) })),
    };
  if (pod.metadata?.uid !== actor.uid) return { state: 'replaced', actorUid: actor.uid, actualUid: pod.metadata?.uid };
  const related = events.filter((e) => e.involvedObject?.uid === actor.uid);
  const terminated = pod.status?.containerStatuses?.map((c) => c.state?.terminated).filter(Boolean) ?? [];
  const preempted = related.some((e) => e.reason === 'Preempted') || pod.status?.reason === 'Preempted';
  const reason = preempted
    ? 'preempted'
    : terminated.some((c) => c.reason === 'OOMKilled')
      ? 'oom'
      : pod.status?.reason === 'Evicted'
        ? 'evicted'
        : 'terminal';
  const terminal = ['Failed', 'Succeeded'].includes(pod.status?.phase);
  return {
    state: terminal
      ? reason
      : pod.metadata.deletionTimestamp
        ? 'terminating'
        : pod.status?.conditions?.some((c) => c.type === 'Ready' && c.status === 'True')
          ? 'running'
          : 'not-ready',
    actorUid: actor.uid,
    nodeName: pod.spec?.nodeName,
    phase: pod.status?.phase,
    containers: terminated.map(({ reason, exitCode, finishedAt }) => ({ reason, exitCode, finishedAt })),
    events: related.slice(-20).map((e) => ({ reason: e.reason, message: String(e.message ?? '').slice(0, 1024) })),
  };
}

export const stagingActorLost = (observation) =>
  ['absent', 'replaced', 'preempted', 'oom', 'evicted', 'terminal'].includes(observation.state);

export async function stagingWriterNode(api, writer) {
  const pod = await api.json('GET', stagingWriterPath(writer));
  assert.equal(pod?.metadata.uid, writer.uid, 'Writer Pod identity changed');
  assert.ok(!pod.metadata.deletionTimestamp, 'Writer is terminating');
  assert.match(pod.spec?.nodeName ?? '', /^[a-z0-9][a-z0-9.-]*$/);
  const node = await api.json('GET', `/api/v1/nodes/${encodeURIComponent(pod.spec.nodeName)}`);
  assert.ok(
    node?.metadata.uid && node.status?.conditions?.some((c) => c.type === 'Ready' && c.status === 'True'),
    'Writer node is not confirmed Ready',
  );
  return { name: node.metadata.name, uid: node.metadata.uid };
}

/** Validate the shared maintenance proof format, not its authority. Planning
 * consumes an observed proof; execution must still re-observe it before writes. */
export function assertStagingWriterExitProof(proof, writer, node) {
  assert.equal(proof?.protocol, 1, 'Verified writer proof protocol changed');
  assert.deepEqual(proof.writer, writer, 'Verified writer identity changed');
  assert.deepEqual(proof.node, node, 'Verified writer node changed');
  assert.ok(['absent-on-ready-node', 'provider-vm-deleted'].includes(proof.kind), 'Verified writer proof kind changed');
  assert.ok(
    typeof proof.observedAt === 'string' && Number.isFinite(Date.parse(proof.observedAt)),
    'Verified writer observation time is invalid',
  );
  if (proof.kind === 'provider-vm-deleted')
    assert.ok(
      proof.provider && typeof proof.provider === 'object' && !Array.isArray(proof.provider),
      'VM deletion evidence hints are missing',
    );
}

/** A missing API object on an unreachable node is not physical process exit. */
export async function proveStagingWriterExit(api, writer, node, previous, verifyVmDeletion) {
  const pod = await api.json('GET', stagingWriterPath(writer));
  if (pod !== null) {
    assert.equal(pod?.metadata?.name, writer.name, 'Writer Pod observation name is not confirmed');
    assert.equal(pod?.metadata?.namespace, writer.namespace, 'Writer Pod observation namespace is not confirmed');
    assert.ok(typeof pod.metadata.uid === 'string' && pod.metadata.uid, 'Writer Pod observation UID is not confirmed');
  }
  assert.notEqual(
    pod?.metadata.uid,
    writer.uid,
    'A live or paused cleanup owner blocks takeover; writer exit is unconfirmed',
  );
  assert.ok(node?.name && node.uid, 'Writer node exit proof is missing');
  if (previous) {
    assertStagingWriterExitProof(previous, writer, node);
    if (previous.kind === 'provider-vm-deleted') {
      assert.equal(typeof verifyVmDeletion, 'function', 'Authenticated VM deletion verifier is required');
      assert.equal(
        await api.json('GET', `/api/v1/nodes/${encodeURIComponent(node.name)}`),
        null,
        'Original Node name is still present; VM deletion recovery is blocked',
      );
      await verifyVmDeletion(previous, node);
    }
    return previous;
  }
  const current = await api.json('GET', `/api/v1/nodes/${encodeURIComponent(node.name)}`);
  assert.equal(
    current?.metadata.uid,
    node.uid,
    'Original writer node is not confirmed; supply its previously saved writer-exit observation when available',
  );
  assert.ok(
    current.status?.conditions?.some((c) => c.type === 'Ready' && c.status === 'True'),
    'Unknown writer node state blocks takeover',
  );
  return {
    protocol: 1,
    kind: 'absent-on-ready-node',
    writer: structuredClone(writer),
    node: structuredClone(node),
    observedAt: new Date().toISOString(),
  };
}
