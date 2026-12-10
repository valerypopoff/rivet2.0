import assert from 'node:assert/strict';

// Transport-only fixture for the production reader. It never builds a snapshot.
export function stagingProvenanceFixture({
  namespace = 'fixture',
  namespaceUid = 'ns',
  release = 'rivet',
  webImage = 'registry.test/web@sha256:' + 'a'.repeat(64),
  backendImage = 'registry.test/api@sha256:' + 'b'.repeat(64),
  exec,
} = {}) {
  const labels = (component) => ({ 'app.kubernetes.io/component': component, 'app.kubernetes.io/instance': release });
  const metadata = (name) => ({ name, namespace, uid: name + '-uid' });
  const backendController = { metadata: metadata(release + '-ha-backend') };
  const webController = { metadata: { ...metadata(release + '-ha-web'), labels: labels('web') } };
  const webReplicaSet = {
    metadata: {
      ...metadata('web-rs'),
      ownerReferences: [
        { controller: true, kind: 'Deployment', name: webController.metadata.name, uid: webController.metadata.uid },
      ],
    },
  };
  const pod = (name, component, owner, kind, image) => ({
    metadata: {
      ...metadata(name),
      labels: labels(component),
      ownerReferences: [{ controller: true, kind, name: owner.metadata.name, uid: owner.metadata.uid }],
    },
    spec: { containers: [{ name: component, image }] },
    status: { containerStatuses: [{ name: component, containerID: name + '-container', state: { running: {} } }] },
  });
  const backend = pod('backend', 'backend', backendController, 'StatefulSet', backendImage);
  const web = pod('web', 'web', webReplicaSet, 'ReplicaSet', webImage);
  const stores = ['release-gate-postgres', 'release-gate-minio'].map((name) => ({
    service: { metadata: metadata(name + '-service'), spec: { type: 'ClusterIP', selector: { app: name } } },
    deployment: { metadata: metadata(name), spec: { selector: { matchLabels: { app: name } } } },
  }));
  const ns = '/api/v1/namespaces/' + namespace;
  const resources = new Map([
    [ns, { metadata: { name: namespace, uid: namespaceUid } }],
    [ns + '/pods/backend', backend],
    [ns + '/pods/web', web],
    ['/apis/apps/v1/namespaces/' + namespace + '/statefulsets/' + backendController.metadata.name, backendController],
    ['/apis/apps/v1/namespaces/' + namespace + '/replicasets/' + webReplicaSet.metadata.name, webReplicaSet],
    ['/apis/apps/v1/namespaces/' + namespace + '/deployments/' + webController.metadata.name, webController],
  ]);
  for (const { service, deployment } of stores) {
    resources.set(ns + '/services/' + deployment.metadata.name, service);
    resources.set('/apis/apps/v1/namespaces/' + namespace + '/deployments/' + deployment.metadata.name, deployment);
  }
  const api = {
    json: async (method, target) => {
      assert.equal(method, 'GET', 'Metadata fixture permits read-only transport');
      if (target.startsWith(ns + '/pods?')) {
        const url = new URL(target, 'https://fixture.invalid');
        assert.equal(url.searchParams.get('labelSelector'), 'app.kubernetes.io/instance=' + release);
        return structuredClone({ items: [backend, web] });
      }
      assert.ok(resources.has(target), 'Unexpected metadata fixture resource: ' + target);
      return structuredClone(resources.get(target));
    },
    exec: async (target, command, options) => {
      assert.equal(typeof exec, 'function', 'Supply the fixture process transport');
      const selected = options.container === 'backend' ? backend : options.container === 'web' ? web : null;
      assert.ok(selected, 'Unexpected metadata fixture container');
      assert.equal(target, ns + '/pods/' + selected.metadata.name + '/exec');
      assert.deepEqual(command.slice(0, 2), ['node', '-e']);
      assert.equal(command.length, 3);
      assert.equal(typeof command[2], 'string');
      return exec(target, command, options);
    },
  };
  return {
    api,
    backend,
    web,
    backendController,
    webController,
    webReplicaSet,
    stores,
    namespace: () => api.json('GET', ns),
  };
}
