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

/** A missing API object on an unreachable node is not physical process exit. */
export async function proveStagingWriterExit(api, writer, node, previous) {
  const pod = await api.json('GET', stagingWriterPath(writer));
  assert.notEqual(
    pod?.metadata.uid,
    writer.uid,
    'A live or paused cleanup owner blocks takeover; writer exit is unconfirmed',
  );
  assert.ok(node?.name && node.uid, 'Writer node exit proof is missing');
  if (previous) {
    assert.equal(previous.protocol, 1);
    assert.deepEqual(previous.writer, writer, 'Verified writer identity changed');
    assert.deepEqual(previous.node, node, 'Verified writer node changed');
    assert.equal(previous.kind, 'absent-on-ready-node');
    assert.ok(Number.isFinite(Date.parse(previous.observedAt)));
    return previous;
  }
  const current = await api.json('GET', `/api/v1/nodes/${encodeURIComponent(node.name)}`);
  assert.equal(current?.metadata.uid, node.uid, 'Original writer node is not confirmed');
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
