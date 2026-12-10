import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createCiRetainedRegistry } from '../ci-retained-lifecycle.mjs';
import { stagingReleasePair } from './release-pair.mjs';
import { createBackendRetirement } from '../../images/api/backend-retirement.mjs';
import { retireBackend } from '../../images/api/retire-backend.mjs';
import { pollManagedStagingReadiness } from '../lib/staging-readiness-poll.mjs';

// Synthetic Kubernetes transport. The caller uses the real registry,
// maintenance journal, provenance validation, retirement protocol and reset.
// This cannot establish Kubernetes GC or packaged-process correctness.
export function ciRetainedRecoveryFixture({ beforeExec, beforeJson, readMetadata, writerSettlementProtocol = 1 } = {}) {
  const namespace = 'rivet-staging-recovery-test',
    controlNamespace = 'control';
  const nsPath = `/api/v1/namespaces/${namespace}`;
  const objects = new Map(),
    calls = [],
    retirements = new Map();
  let version = 0;
  const put = (resource, value) => {
    const object = structuredClone(value);
    object.metadata.uid ??= randomUUID();
    object.metadata.resourceVersion = String(++version);
    objects.set(resource, object);
    return structuredClone(object);
  };
  put(nsPath, { kind: 'Namespace', metadata: { name: namespace } });
  const add = (kind, plural, name, spec = {}, root = '/api/v1') =>
    put(`${root}/namespaces/${namespace}/${plural}/${name}`, { kind, metadata: { name, namespace }, spec });
  const backend = add('StatefulSet', 'statefulsets', 'rivet-ha-backend', {}, '/apis/apps/v1');
  const execution = add('StatefulSet', 'statefulsets', 'rivet-ha-execution', {}, '/apis/apps/v1');
  const web = add('Deployment', 'deployments', 'rivet-web', {}, '/apis/apps/v1');
  web.metadata.labels = { 'app.kubernetes.io/instance': 'rivet', 'app.kubernetes.io/component': 'web' };
  objects.set(`/apis/apps/v1/namespaces/${namespace}/deployments/rivet-web`, web);
  const replicaSet = add('ReplicaSet', 'replicasets', 'rivet-web-1', {}, '/apis/apps/v1');
  replicaSet.metadata.ownerReferences = [
    { controller: true, kind: 'Deployment', name: web.metadata.name, uid: web.metadata.uid },
  ];
  objects.set(`/apis/apps/v1/namespaces/${namespace}/replicasets/rivet-web-1`, replicaSet);
  const { previous, candidate } = stagingReleasePair();
  for (const [name, component, container, controller] of [
    ['rivet-ha-backend-0', 'backend', 'backend', backend],
    ['rivet-ha-execution-0', 'execution', 'api', execution],
    ['rivet-ha-execution-1', 'execution', 'api', execution],
    ['rivet-ha-execution-2', 'execution', 'api', execution],
    ['rivet-web-1', 'web', 'web', replicaSet],
  ]) {
    const pod = add('Pod', 'pods', name, {
      containers: [
        {
          name: container,
          ...(component === 'web'
            ? { image: candidate.images.web.repository + '@' + candidate.images.web.digest }
            : {}),
        },
      ],
    });
    pod.metadata.labels = { 'app.kubernetes.io/instance': 'rivet', 'app.kubernetes.io/component': component };
    pod.metadata.ownerReferences = [
      { controller: true, kind: controller.kind, name: controller.metadata.name, uid: controller.metadata.uid },
    ];
    pod.status = {
      phase: 'Running',
      containerStatuses: [{ name: container, containerID: randomUUID(), state: { running: {} } }],
    };
    objects.set(`${nsPath}/pods/${name}`, pod);
    if (component !== 'web') {
      const incarnation = randomUUID();
      const participant = () => {
        let operationId = null;
        return {
          status: async () => ({ protocol: 1, incarnation, operationId, state: operationId ? 'drained' : 'serving' }),
          begin: async (id) => {
            operationId = id;
          },
        };
      };
      retirements.set(
        name,
        createBackendRetirement({ incarnation, api: participant(), executor: participant(), available: () => true }),
      );
    }
  }
  for (const name of ['release-gate-postgres', 'release-gate-minio']) {
    const selector = { fixture: name };
    add('Service', 'services', name, { type: 'ClusterIP', selector });
    add('Deployment', 'deployments', name, { selector: { matchLabels: selector } }, '/apis/apps/v1');
  }
  const api = {
    async json(method, resource, body) {
      calls.push({ method, resource });
      await beforeJson?.({ method, resource, body, objects, gate });
      const pathname = resource.split('?')[0];
      if (method === 'GET') {
        const value = objects.get(pathname);
        if (value) return structuredClone(value);
        if (/\/(pods|jobs|deployments|statefulsets)$/.test(pathname))
          return {
            items: [...objects.entries()]
              .filter(([key]) => key.startsWith(pathname + '/') && !key.slice(pathname.length + 1).includes('/'))
              .map(([, value]) => structuredClone(value)),
          };
        return null;
      }
      if (method === 'POST') {
        const path = `${pathname}/${body.metadata.name}`;
        assert.ok(!objects.has(path), 'Duplicate fixture create');
        return put(path, body);
      }
      const current = objects.get(pathname);
      assert.ok(current, 'Fixture mutation target must exist');
      if (method === 'PUT') {
        assert.equal(body.metadata.uid, current.metadata.uid);
        assert.equal(body.metadata.resourceVersion, current.metadata.resourceVersion);
        return put(pathname, body);
      }
      assert.equal(method, 'DELETE');
      assert.deepEqual(body.preconditions, {
        uid: current.metadata.uid,
        resourceVersion: current.metadata.resourceVersion,
      });
      objects.delete(pathname);
      if (pathname === nsPath)
        for (const [key] of objects)
          if (key.startsWith(nsPath + '/') || key.includes(`/namespaces/${namespace}/`)) objects.delete(key);
      return { kind: 'Status', status: 'Success' };
    },
    async exec(resource, command, options) {
      calls.push({ method: 'exec', resource });
      await beforeExec?.({ resource, command, options, objects, gate });
      if (command[1] === '/opt/rivet/retire-backend.mjs') {
        const owner = retirements.get(resource.split('/').at(-2));
        assert.ok(owner);
        const [operationId, incarnation] = command.slice(2);
        return JSON.stringify({
          ...(writerSettlementProtocol === 1 ? { writerSettlementProtocol: 1 } : {}),
          ...(operationId
            ? await retireBackend({
                operationId,
                incarnation,
                timeoutMs: 1000,
                wait: () => Promise.resolve(),
                requestStatus: async (_socket, method, body) =>
                  method === 'POST' ? owner.begin(body.operationId, body.incarnation) : owner.snapshot(),
              })
            : owner.snapshot()),
        });
      }
      if (options.container === 'web') return '[]';
      if (!command.at(-1).includes('stagingDataMetadata')) return 'rivet_published_execution_active_runs 0\n';
      const metadata = {
        storagePrefix: 'workflows/',
        tables: {
          workflows: [{ workflow_id: 'project', hash: 'a'.repeat(64), objects: [] }],
          workflow_run_evidence: [],
        },
        objects: [],
        pendingPersistence: 0,
      };
      // The callback returns the full wire payload. Never fill in fields after
      // it runs: missing-field regressions must reach the production decoder.
      return JSON.stringify(readMetadata ? readMetadata(metadata) : metadata);
    },
  };
  const gate = {
    binding: {
      namespace,
      controlNamespace,
      cluster: 'rivet-managed-release',
      context: 'kind-rivet-managed-release',
      clusterUid: 'cluster',
    },
    config: { baseUrl: 'http://fixture.invalid', release: 'rivet', images: candidate.images },
    api,
    assertProofContext: async () => {},
    assertClusterContext: async () => {},
    rollManifestDigest: () => 'sha256:' + 'b'.repeat(64),
    async prepareRetainedFixture() {
      const uid = objects.get(nsPath).metadata.uid;
      await gate.state.change((r) =>
        Object.assign(r, {
          namespaceUid: uid,
          fixtureFolder: { namespaceId: 'folder' },
          fixtureCreations: [{ kind: 'project', requestId: 'request', receipt: { id: 'project' } }],
        }),
      );
      await gate.state.application.namespaceCreated(uid);
    },
    exercisePersistence: async () => {},
    kube: async () => ({
      stdout: JSON.stringify({ items: [...objects.values()].filter((o) => o.metadata.namespace === namespace) }),
    }),
  };
  return {
    gate,
    objects,
    calls,
    retirements,
    nsPath,
    createRegistry: () => createCiRetainedRegistry(gate, previous, candidate, 'recovery'),
    wait: (name, check) => pollManagedStagingReadiness(check, { timeoutMs: 1000, intervalMs: 1, timeoutMessage: name }),
  };
}
