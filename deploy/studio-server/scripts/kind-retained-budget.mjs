// One Helm release and one API-assigned budget UID throughout. The calling
// Kind job owns cluster cleanup, including on failure. No cloud credentials.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseAllDocuments } from 'yaml';
import { backendUpgradeBudget } from './lib/backend-upgrade-budget.mjs';
import { transitionRetainedExecutionProfile } from './lib/retained-execution-profile.mjs';
import { assertCiKubernetesToolchain } from './lib/ci-kubernetes-toolchain.mjs';

const [context, mode] = process.argv.slice(2);
assert.ok(context === 'kind-rivet-managed-release' || /^kind-rivet-budget-[a-z0-9-]+$/.test(context));
assert.ok(mode === undefined || mode === '--broken-control');
const config = process.env.KUBECONFIG;
assert.ok(config && !config.includes(path.delimiter), 'One explicit disposable kubeconfig required');
const deadline = performance.now() + 110000;
const run = (tool, args, input) => {
  const timeout = Math.ceil(deadline - performance.now());
  assert.ok(timeout > 0, 'Disposable budget check timed out');
  return execFileSync(tool, args, { encoding: 'utf8', input, timeout, stdio: ['pipe', 'pipe', 'pipe'] });
};
const ns = 'budget-' + randomUUID();
const kubectl = process.env.RIVET_K8S_KUBECTL_BIN || 'kubectl';
const k = (args, input) => run(kubectl, ['--kubeconfig', config, '--context', context, '-n', ns, ...args], input);
const cfg = JSON.parse(k(['config', 'view', '--minify', '-o', 'json']));
assert.equal(cfg.clusters.length, 1);
assert.equal(cfg.clusters[0].name, context);
assert.match(cfg.clusters[0].cluster.server, /^https:\/\/127\.0\.0\.1:\d+\/?$/);
const helm = (args, input) =>
  run(
    process.env.RIVET_K8S_HELM_BIN || 'helm',
    ['--kubeconfig', config, '--kube-context', context, '-n', ns, ...args],
    input,
  );
const versions = JSON.parse(k(['version', '-o', 'json']));
const toolchain = assertCiKubernetesToolchain({
  kind: /^kind (v\S+)/.exec(run('kind', ['version']))?.[1],
  server: versions.serverVersion.gitVersion,
  client: versions.clientVersion.gitVersion,
  helm: helm(['version', '--template', '{{.Version}}']).trim(),
});
console.log(JSON.stringify({ budgetToolchain: toolchain }));
const chart = await mkdtemp(path.join(tmpdir(), 'rivet-budget-chart-'));
try {
  const source = path.join(import.meta.dirname, '../helm');
  await mkdir(path.join(chart, 'templates'));
  // Only deploy the actual budget template and its helpers. The cloud-only
  // workloads, hooks and networking are outside this regression.
  for (const file of ['Chart.yaml', 'values.yaml', 'templates/_helpers.tpl', 'templates/ha-disruption.yaml'])
    await copyFile(path.join(source, file), path.join(chart, file));
  k(['create', 'namespace', ns]); // Never adopt an existing namespace.
  const release = 'budget';
  const name = 'budget-ha-backend';
  const read = () => JSON.parse(k(['get', 'pdb', name, '-o', 'json']));
  const profile = { minReplicas: 1, maxActiveRunsPerPod: 4, requests: { cpu: '100m', memory: '128Mi' } };
  const values = {
    fullnameOverride: release,
    ha: { enabled: true, controlPlane: { mode: 'singleton' }, rolloutResourceVersions: {} },
    resources: { execution: { requests: profile.requests } },
    publishedExecutionAdmission: { mode: 'enforce', maxActiveRunsPerPod: 4 },
    autoscaling: { executionController: { enabled: true }, execution: { minReplicas: 2 } },
    replicaCount: { proxy: 1, execution: 2 },
  };
  const apply = (command, v) => helm([command, release, chart, '-f', '-'], JSON.stringify(v));
  apply('install', values);
  const initial = read(),
    selector = initial.spec.selector;
  const backend = { metadata: { name }, spec: { selector } };
  k(
    ['create', '-f', '-'],
    JSON.stringify({
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: { name },
      spec: {
        replicas: 1,
        selector,
        template: {
          metadata: { labels: selector.matchLabels },
          spec: {
            tolerations: [{ operator: 'Exists' }],
            containers: [{ name: 'backend', image: 'registry.k8s.io/pause:3.10', imagePullPolicy: 'IfNotPresent' }],
          },
        },
      },
    }),
  );
  k(['rollout', 'status', 'deployment/' + name, '--timeout=45s']);
  let lastBudgetVersion;
  const kube = async (args, options) => {
    try {
      const stdout = k(args);
      if (args[0] === 'get' && args[1] === 'pdb') lastBudgetVersion = JSON.parse(stdout).metadata.resourceVersion;
      return { stdout, exitCode: 0 };
    } catch (error) {
      if (!options?.allowFailure || typeof error.status !== 'number') throw error;
      return { exitCode: error.status, stderr: String(error.stderr) };
    }
  };
  const budget = backendUpgradeBudget({
    kube,
    backend,
    namespace: ns,
    release,
    wait: async (check) => {
      while (!(await check())) await sleep(150);
    },
  });
  const op = {
    record: { token: randomUUID() },
    assertLease() {},
    checkpoint: async (delta) => Object.assign(op.record, delta),
  };
  await budget.acquire(op);
  values.ha.rolloutResourceVersions = await budget.templateGuard(op);
  apply('upgrade', values); // Helm stores the guarded manifest.
  await budget.release(op);
  lastBudgetVersion = undefined;
  const record = { phase: 'settled', closed: true, acceptedWorkSettled: true };
  const gate = {
    config: { namespace: ns, release },
    operation: { stagingExecutionProfile: profile, policy: {} },
    state: { read: async () => ({ record }), change: async (fn) => fn(record) },
    assertProofContext: async () => {},
    kube,
    retainedExecutionPool: async () => ({
      backend,
      uid: 'fixture-pool',
      name: 'fixture',
      versions: {},
      frontends: { proxy: 1 },
      replicas: 2,
    }),
    verifyRetainedInstallation: async () => JSON.parse(helm(['status', release, '-o', 'json'])).config,
    waitRetainedExecutionProfile: async () => {}, // No execution pool in this budget-only test.
    apply: async (target) => {
      assert.ok(lastBudgetVersion);
      assert.equal(target.ha.rolloutResourceVersions['restored-pdb/' + name], lastBudgetVersion);
      if (mode) delete target.ha.rolloutResourceVersions['restored-pdb/' + name];
      apply('upgrade', target);
      assert.deepEqual(JSON.parse(helm(['status', release, '-o', 'json'])).config, target);
    },
  };
  if (mode) {
    await assert.rejects(
      transitionRetainedExecutionProfile(gate, { idle: true }),
      (error) =>
        /cannot patch .*PodDisruptionBudget/.test(String(error.stderr)) &&
        /resourceVersion.*must be specified/i.test(String(error.stderr)),
    );
    assert.equal(JSON.parse(helm(['status', release, '-o', 'json'])).info.status, 'failed');
  } else {
    await transitionRetainedExecutionProfile(gate, { idle: true });
    assert.equal(record.executionProfileTransitions.idle.state, 'settled');
    const saved = JSON.parse(helm(['get', 'values', release, '-o', 'json']));
    const manifest = parseAllDocuments(helm(['get', 'manifest', release]))
      .map((d) => d.toJS())
      .find((r) => r?.kind === 'PodDisruptionBudget');
    assert.ok(manifest.metadata.resourceVersion);
    assert.equal(manifest.metadata.resourceVersion, saved.ha.rolloutResourceVersions['restored-pdb/' + name]);
    const status = JSON.parse(helm(['status', release, '-o', 'json']));
    assert.equal(status.version, 3);
    assert.equal(status.info.status, 'deployed');
  }
  const final = read();
  assert.equal(final.metadata.uid, initial.metadata.uid);
  assert.deepEqual(final.spec.selector, selector);
  assert.equal(final.spec.maxUnavailable, 1);
  assert.equal(final.metadata.annotations['rivet.io/backend-upgrade'], undefined);
  console.log(
    mode
      ? 'Historical idle write rejected at the budget version check'
      : 'Restored budget survived the idle Helm upgrade',
  );
} finally {
  await rm(chart, { recursive: true, force: true });
}
