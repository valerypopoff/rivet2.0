import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { parseAllDocuments } from 'yaml';
import { resolveHelmBinOrThrow } from './lib/k8s-tools.mjs';
import { readManagedWorkflowSchemaReleaseContract } from './lib/studio-server-release-manifest.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const helm = resolveHelmBinOrThrow(root);
const runHelm = promisify(execFile);
const chart = 'deploy/studio-server/helm';
const compact = ['gke-ha', 'gke-runtime-ha', 'gke-compact-edge', 'gke-runtime-autoscaling'].flatMap((name) => [
  '-f',
  `${chart}/overlays/${name}.yaml`,
]);
const component = (doc) => doc.metadata.labels['app.kubernetes.io/component'];
const claims = (docs) => docs.filter((d) => d.kind === 'PersistentVolumeClaim');
const workloads = (docs) => docs.filter((doc) => ['StatefulSet', 'Deployment'].includes(doc.kind));
const apiProfile = (container) => container.env?.find((e) => e.name === 'RIVET_API_PROFILE')?.value;

async function render(...args) {
  const { stdout } = await runHelm(
    helm,
    [
      'template',
      'rivet',
      chart,
      '-f',
      `${chart}/overlays/local-kubernetes.yaml`,
      '--set',
      'objectStorage.bucket=fixture,postgres.maxConnections=200',
      ...args,
    ],
    // Keep Helm settings such as HELM_KUBEAPISERVER and HELM_NAMESPACE out of the fixture.
    {
      cwd: root,
      encoding: 'utf8',
      timeout: 20000,
      env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('HELM_'))),
    },
  );
  return parseAllDocuments(stdout)
    .map((doc) => {
      if (doc.errors.length) throw doc.errors[0];
      return doc.toJS();
    })
    .filter(Boolean);
}

let serving;
test.before(async () => {
  serving = await render(...compact);
});

test('compact HA uses native autoscaling and both API roles advertise the current schema and monitoring inputs', () => {
  const { version } = readManagedWorkflowSchemaReleaseContract(root);
  const api = serving.find((r) => r.kind === 'Service' && r.metadata.name.endsWith('-api'));
  assert.deepEqual(
    serving
      .filter((r) => r.kind === 'HorizontalPodAutoscaler')
      .map(component)
      .sort(),
    ['execution', 'proxy'],
  );
  assert.ok(!serving.some((r) => r.metadata.labels?.['app.kubernetes.io/component'] === 'autoscaler'));
  const profiles = new Set();
  for (const workload of workloads(serving)) {
    for (const container of workload.spec.template.spec.containers) {
      const role = apiProfile(container);
      const env = new Map(container.env?.map((e) => [e.name, e]));
      const monitoring = env.get('RIVET_DEPLOYMENT_RESOURCE_MONITORING');
      if (!role) {
        assert.equal(monitoring, undefined);
        continue;
      }
      profiles.add(role);
      for (const bound of ['MIN', 'MAX'])
        assert.equal(env.get(`RIVET_DEPLOYMENT_MANAGED_WORKFLOW_SCHEMA_${bound}_VERSION`).value, String(version));
      const config = JSON.parse(monitoring.value);
      assert.equal(config.enabled, true);
      assert.equal(config.containerized, true);
      assert.equal(
        config.reportUrl,
        `http://${api.metadata.name}.default.svc.cluster.local:${api.spec.ports[0].port}/internal/resource-monitoring`,
      );
      for (const field of ['CPU', 'MEMORY'])
        assert.equal(
          env.get(`RIVET_RESOURCE_${field}_REQUEST`).valueFrom.resourceFieldRef.containerName,
          container.name,
        );
      assert.equal(config.allocation.cpuLimitMillicores, null);
      assert.equal(config.allocation.memoryLimitBytes, null);
      assert.ok(!env.has('GOOGLE_APPLICATION_CREDENTIALS'));
    }
  }
  assert.deepEqual([...profiles].sort(), ['control', 'execution']);
});

test('example execution profiles preserve resource requests and allow a fixed single worker only in staging', async () => {
  for (const [profile, namespace, cpu, memory, runs, min, max] of [
    ['production', 'rivet', '2', '8Gi', 32, 2, 7],
    ['staging', 'rivet-staging-app', '500m', '1Gi', 4, 1, 1],
  ]) {
    const args = [...compact, '-f', `deploy/studio-server/examples/execution-${profile}.values.example.yaml`];
    const docs = await render(...args, '-n', namespace);
    const execution = workloads(docs).find((r) => component(r) === 'execution');
    const hpa = docs.find(
      (r) => r.kind === 'HorizontalPodAutoscaler' && r.spec.scaleTargetRef.name === execution.metadata.name,
    );
    assert.deepEqual([execution.spec.replicas, hpa.spec.minReplicas, hpa.spec.maxReplicas], [min, min, max]);
    const worker = execution.spec.template.spec.containers.find((c) => apiProfile(c) === 'execution');
    assert.equal(String(worker.resources.requests.cpu), cpu);
    assert.equal(worker.resources.requests.memory, memory);
    for (const container of workloads(docs)
      .flatMap((r) => r.spec.template.spec.containers)
      .filter(apiProfile)) {
      const env = new Map(container.env.map((e) => [e.name, e.value]));
      assert.deepEqual(JSON.parse(env.get('RIVET_DEPLOYMENT_PUBLISHED_EXECUTION_DEFAULTS')), {
        mode: 'enforce',
        maxActiveRunsPerPod: runs,
      });
      assert.equal(
        env.get('RIVET_DEPLOYMENT_PUBLISHED_EXECUTION_MAX_ACTIVE_RUNS'),
        container === worker ? String(runs) : undefined,
      );
    }
    if (profile === 'staging') {
      await assert.rejects(render(...args, '-n', 'rivet'), /ha.stagingSingleExecution/);
      await assert.rejects(
        render(...args, '-n', namespace, '--set', 'autoscaling.execution.maxReplicas=2'),
        /fixed one-worker HPA/,
      );
    }
  }
});

test('compact HA validates the execution floor and budgets the maximum including maintenance', async () => {
  await assert.rejects(render(...compact, '--set', 'autoscaling.execution.minReplicas=1'), /minimum of two/);
  await assert.rejects(render(...compact, '--set', 'autoscaling.execution.maxReplicas=10'), /PostgreSQL capacity/);
  await assert.rejects(
    render(...compact, '--set', 'env.RIVET_DEPLOYMENT_PUBLISHED_EXECUTION_DEFAULTS=shadow'),
    /chart-owned/,
  );
});

test('compact maintenance validation preserves workload and disk identities and stops traffic and timers', async () => {
  const validation = await render(
    ...compact,
    '--set',
    [
      'workflowSchema.maintenanceValidation=true',
      'replicaCount.proxy=0',
      'replicaCount.web=0',
      'replicaCount.evaluation=0',
      'autoscaling.execution.enabled=false',
      'autoscaling.proxy.enabled=false',
    ].join(','),
  );
  assert.ok(!validation.some((r) => r.kind === 'HorizontalPodAutoscaler'));
  assert.equal(claims(serving).length, 1);
  assert.deepEqual(claims(validation), claims(serving));
  for (const role of ['backend', 'execution', 'proxy', 'web']) {
    const find = (docs) => workloads(docs).find((d) => component(d) === role);
    const before = find(serving),
      during = find(validation);
    assert.ok(before && during, role);
    assert.equal(during.metadata.name, before.metadata.name, role);
    assert.equal(during.kind, before.kind, role);
    assert.deepEqual(during.spec.selector, before.spec.selector, role);
    assert.equal(during.spec.serviceName, before.spec.serviceName, role);
    assert.deepEqual(during.spec.template.spec.volumes, before.spec.template.spec.volumes, role);
    assert.equal(during.spec.replicas, ['proxy', 'web'].includes(role) ? 0 : before.spec.replicas, role);
    for (const container of during.spec.template.spec.containers) {
      assert.equal(container.lifecycle.preStop.exec.command.at(-1), 'sleep 0');
      if (!apiProfile(container)) continue;
      const env = new Map(container.env.map((e) => [e.name, e.value]));
      assert.equal(env.get('RIVET_RELEASE_MAINTENANCE'), 'true');
      assert.equal(env.get('RIVET_RUNTIME_LIBRARIES_JOB_WORKER_ENABLED'), 'false');
      assert.equal(env.get('RIVET_MANAGED_MAINTENANCE_ENABLED'), 'false');
    }
  }
});

// Client-only helm template always returns an empty lookup. Give server dry-run
// a private discovery endpoint so it can see a claim from a previous release.
test('upgrades retain the installed disk, mounting it only for HA', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'rivet-helm-lookup-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const kubeconfig = path.join(dir, 'config');
  const spec = { resources: { requests: { storage: '97Gi' } }, storageClassName: 'previous-class' };
  let name;
  const server = createServer((req, res) => {
    const route = req.url.split('?')[0];
    res.setHeader('content-type', 'application/json');
    const send = (body) => res.end(JSON.stringify(body));
    if (req.method !== 'GET') return res.writeHead(405).end();
    if (route === '/version') return send({ major: '1', minor: '32', gitVersion: 'v1.32.1' });
    if (route === '/api') return send({ kind: 'APIVersions', versions: ['v1'] });
    if (route === '/apis') return send({ kind: 'APIGroupList', groups: [] });
    if (route === '/api/v1' || route === '/apis/apps/v1') {
      const core = route === '/api/v1';
      const kinds = core ? ['PersistentVolumeClaim'] : ['StatefulSet', 'Deployment'];
      return send({
        kind: 'APIResourceList',
        groupVersion: core ? 'v1' : 'apps/v1',
        resources: kinds.map((kind) => ({
          kind,
          name: kind.toLowerCase() + 's',
          namespaced: true,
          verbs: ['get'],
        })),
      });
    }
    if (route === '/api/v1/namespaces/default/persistentvolumeclaims/' + name)
      return send({ apiVersion: 'v1', kind: 'PersistentVolumeClaim', metadata: { name, namespace: 'default' }, spec });
    res.statusCode = 404;
    send({ apiVersion: 'v1', kind: 'Status', status: 'Failure', reason: 'NotFound', code: 404 });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await writeFile(
    kubeconfig,
    JSON.stringify({
      apiVersion: 'v1',
      kind: 'Config',
      clusters: [{ name: 'local', cluster: { server: 'http://127.0.0.1:' + server.address().port } }],
      contexts: [{ name: 'local', context: { cluster: 'local' } }],
      'current-context': 'local',
    }),
    { mode: 0o600 },
  );
  for (const [suffix, ha] of [
    ['legacy-restore', true],
    ['legacy-restore', false],
    ['maintenance', true],
  ]) {
    name = 'rivet-rivet-' + suffix;
    const docs = await render(
      ...(ha ? compact : []),
      '--is-upgrade',
      '--dry-run=server',
      '--kubeconfig',
      kubeconfig,
      '--set',
      'maintenanceStorage.storageClassName=new-class',
    );
    const retained = claims(docs);
    assert.deepEqual(
      retained.map((c) => c.metadata.name),
      [name],
    );
    assert.equal(retained[0].spec.storageClassName, spec.storageClassName);
    assert.deepEqual(retained[0].spec.resources, spec.resources);
    const mounts = workloads(docs)
      .flatMap((d) => d.spec.template.spec.volumes ?? [])
      .filter((v) => v.name === 'maintenance');
    assert.deepEqual(
      mounts.map((v) => v.persistentVolumeClaim.claimName),
      ha ? [name] : [],
    );
  }
});
