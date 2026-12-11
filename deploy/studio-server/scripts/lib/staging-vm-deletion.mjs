import assert from 'node:assert/strict';

/** Hints select records; only authenticated provider reads establish exit.
 * This adapter is used by the local maintenance command, never as a waiver. */
export async function verifyStagingVmDeletion(proof, node, settings, { token, remaining, fetchImpl = fetch }) {
  const e = proof.provider;
  assert.ok(e && typeof e === 'object', 'VM deletion evidence hints are missing');
  assert.equal(e.projectId, settings.projectId, 'VM deletion project changed');
  assert.match(e.projectId, /^[a-z][a-z0-9-]{4,61}[a-z0-9]$/);
  assert.match(e.zone ?? '', /^[a-z]+-[a-z]+[0-9]+-[a-z]$/);
  assert.equal(e.zone.slice(0, -2), settings.region, 'VM deletion region changed');
  assert.match(node.name, /^[a-z0-9][a-z0-9-]{0,62}$/);
  assert.match(e.instanceId ?? '', /^[1-9][0-9]{0,19}$/);
  assert.match(e.operationId ?? '', /^operation-[a-z0-9-]{1,180}$/);
  const from = Date.parse(e.from),
    until = Date.parse(e.until);
  assert.ok(
    typeof e.from === 'string' &&
      typeof e.until === 'string' &&
      Number.isFinite(from) &&
      Number.isFinite(until) &&
      from < until &&
      until <= Date.now() &&
      until - from <= 31 * 86400000,
    'Invalid VM audit interval',
  );
  assert.ok(
    typeof e.bindingAt === 'string' && from <= Date.parse(e.bindingAt) && Date.parse(e.bindingAt) <= until,
    'Invalid original Node binding timestamp',
  );
  const request = async (url, body) => {
    const signal = AbortSignal.timeout(Math.min(15000, remaining()));
    const accessToken = await token();
    signal.throwIfAborted();
    remaining();
    assert.ok(typeof accessToken === 'string' && accessToken && !/\s/.test(accessToken), 'Cloud token unavailable');
    const response = await fetchImpl(url, {
      method: body ? 'POST' : 'GET',
      redirect: 'error',
      signal,
      headers: { authorization: `Bearer ${accessToken}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    let bytes = 0;
    const chunks = [];
    for await (const chunk of response.body) {
      bytes += chunk.length;
      assert.ok(bytes <= 4 * 1024 * 1024, 'VM evidence response too large');
      chunks.push(chunk);
    }
    signal.throwIfAborted();
    remaining();
    return { status: response.status, value: JSON.parse(Buffer.concat(chunks).toString('utf8')) };
  };
  const logs = async (filter) => {
    // protoPayload is protobuf Any: select it whole, not schema-specific children.
    const fields = 'entries(timestamp,operation,resource,protoPayload),nextPageToken';
    const result = await request(
      'https://logging.googleapis.com/v2/entries:list?fields=' + encodeURIComponent(fields),
      {
        resourceNames: [`projects/${e.projectId}`],
        filter: `timestamp >= ${JSON.stringify(e.from)} AND timestamp <= ${JSON.stringify(e.until)} AND (${filter})`,
        pageSize: 100,
        orderBy: 'timestamp asc',
      },
    );
    assert.equal(result.status, 200, 'VM audit read failed');
    assert.ok(!result.value.nextPageToken, 'VM audit evidence is incomplete');
    assert.ok(Array.isArray(result.value.entries) && result.value.entries.length <= 100, 'VM audit entries missing');
    return result.value.entries;
  };
  const providerId = `gce://${e.projectId}/${e.zone}/${node.name}`;
  const bindings = await logs(
    `timestamp=${JSON.stringify(e.bindingAt)} AND protoPayload.serviceName="k8s.io" AND protoPayload.resourceName=${JSON.stringify('core/v1/nodes/' + node.name)} AND protoPayload.response.metadata.uid=${JSON.stringify(node.uid)} AND protoPayload.response.spec.providerID:*`,
  );
  const bound = bindings.find((entry) => {
    const p = entry.protoPayload,
      labels = entry.resource?.labels;
    return (
      Date.parse(entry.timestamp) === Date.parse(e.bindingAt) &&
      labels?.project_id === e.projectId &&
      labels.cluster_name === settings.clusterName &&
      labels.location === settings.region &&
      p.serviceName === 'k8s.io' &&
      p.resourceName === 'core/v1/nodes/' + node.name &&
      (p.status?.code ?? 0) === 0 &&
      p.response?.metadata?.uid === node.uid &&
      p.response.metadata.name === node.name &&
      p.response.spec?.providerID === providerId &&
      p.response.metadata.annotations?.['container.googleapis.com/instance_id'] === e.instanceId
    );
  });
  assert.ok(bound, 'Original Node is not bound to this VM');
  const entries = await logs(
    `protoPayload.serviceName="compute.googleapis.com" AND protoPayload.methodName="v1.compute.instances.delete" AND operation.id=${JSON.stringify(e.operationId)}`,
  );
  const first = entries.find((entry) => entry.operation?.first === true);
  const last = entries.find((entry) => entry.operation?.last === true);
  assert.ok(first && last, 'Successful VM deletion completion is missing');
  for (const entry of [first, last]) {
    assert.equal(entry.operation.id, e.operationId);
    assert.equal(entry.operation.producer, 'compute.googleapis.com');
    assert.equal(entry.protoPayload.serviceName, 'compute.googleapis.com');
    assert.equal(entry.protoPayload.methodName, 'v1.compute.instances.delete');
    assert.equal(entry.resource?.labels?.project_id, e.projectId);
    assert.equal(entry.resource.labels.instance_id, e.instanceId);
    assert.equal(entry.resource.labels.zone, e.zone);
    assert.equal(entry.protoPayload.status?.code ?? 0, 0, 'VM deletion failed');
    assert.ok(!entry.protoPayload.response?.error, 'VM deletion failed');
  }
  assert.equal(first.protoPayload.response?.targetId, e.instanceId);
  assert.equal(
    first.protoPayload.response?.targetLink,
    `https://www.googleapis.com/compute/v1/projects/${e.projectId}/zones/${e.zone}/instances/${node.name}`,
  );
  assert.ok(
    from <= Date.parse(bound.timestamp) &&
      Date.parse(bound.timestamp) < Date.parse(first.timestamp) &&
      Date.parse(first.timestamp) <= Date.parse(last.timestamp) &&
      Date.parse(last.timestamp) <= until,
    'VM deletion chronology is invalid',
  );
  const vm = await request(
    `https://compute.googleapis.com/compute/v1/projects/${e.projectId}/zones/${e.zone}/instances/${node.name}`,
  );
  assert.equal(vm.status, 404, 'Original VM absence is not confirmed');
  assert.equal(vm.value.error?.code, 404);
  assert.ok(
    vm.value.error.errors?.some((error) => error.reason === 'notFound'),
    'VM absence response is invalid',
  );
}
