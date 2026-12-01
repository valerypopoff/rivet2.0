import assert from 'node:assert/strict';

const word = (value) => {
  assert.ok(
    typeof value === 'string' && value.length > 0 && value.length <= 253 && !/[\r\n\0]/.test(value),
    'Staging target identity is missing or malformed',
  );
};
const server = (value) => {
  word(value);
  const url = new URL(value);
  assert.equal(url.protocol, 'https:');
  assert.equal(url.href, url.origin + '/');
  return url.origin;
};

/** The exclusion is non-secret, hash-bound evidence from hosted preparation.
 * It never grants access; live target checks remain mandatory at each writer. */
export function assertStagingTarget(target) {
  const excluded = target.productionExclusion;
  assert.ok(
    target.projectId !== 'wartime-storyteller' || excluded,
    'Shared-project staging requires a verified production exclusion',
  );
  if (!excluded) return;
  assert.deepEqual(
    Object.keys(excluded).sort(),
    ['projectId', 'region', 'clusterName', 'clusterUid', 'clusterServer', 'namespace', 'namespaceUid'].sort(),
    'Unexpected production exclusion fields',
  );
  for (const key of ['projectId', 'region', 'clusterName', 'clusterUid', 'namespace', 'namespaceUid'])
    word(excluded[key]);
  for (const key of ['projectId', 'region', 'clusterName', 'clusterUid']) word(target[key]);
  assert.notEqual(target.clusterUid, excluded.clusterUid, 'Staging cannot share the production cluster');
  assert.notEqual(
    server(target.clusterServer),
    server(excluded.clusterServer),
    'Staging cannot use the production API',
  );
  assert.notDeepEqual(
    [target.projectId, target.region, target.clusterName],
    [excluded.projectId, excluded.region, excluded.clusterName],
    'Staging cannot target the production cluster resource',
  );
  if (target.projectId === 'wartime-storyteller') assert.equal(excluded.projectId, target.projectId);
  const namespaces = ['controlNamespace', 'runnerNamespace', 'gatewayNamespace'].map((key) => target[key]);
  if (target.retainedApplication) namespaces.push(target.retainedApplication.namespace);
  for (const namespace of namespaces) {
    word(namespace);
    assert.notEqual(namespace, excluded.namespace, 'Production namespace cannot belong to staging');
    if (target.projectId === excluded.projectId)
      assert.match(namespace, /^rivet-staging-[a-z0-9-]+$/, 'Shared-project namespaces must be staging-specific');
  }
}
