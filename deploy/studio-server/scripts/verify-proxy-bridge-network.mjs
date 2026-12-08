import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { stringify } from 'yaml';
import { runManagedGateCommand } from './lib/managed-gate-command.mjs';
import { CI_KIND_NODE_IMAGE, CI_KIND_VERSION } from './lib/ci-kubernetes-toolchain.mjs';
import { planProxyBridgeAccess } from './lib/proxy-bridge-access.mjs';

// Standalone disposable proof: no ambient kubeconfig or cloud credentials are
// used. The ordinary Kind fixture has no policy enforcement prerequisite.
export async function prepareNetworkProofDirectory(
  output,
  workspace = fileURLToPath(new URL('../../../', import.meta.url)),
) {
  assert.equal(typeof output, 'string', 'A new proof directory is required');
  const directory = path.resolve(output),
    artifacts = path.resolve(workspace, 'artifacts');
  assert.equal(path.dirname(directory), artifacts, 'Network proof output must be directly inside workspace artifacts');
  await fs.mkdir(artifacts, { recursive: true });
  await fs.mkdir(directory);
  return directory;
}

export async function verifyProxyBridgeNetwork({
  kind = 'kind',
  kubectl = 'kubectl',
  docker = 'docker',
  output,
  checks = 'network',
}) {
  const selected = checks.split(',');
  assert.ok(
    selected.length &&
      new Set(selected).size === selected.length &&
      selected.every((c) => ['network', 'scheduling'].includes(c)),
    'Unknown or duplicate adapter check',
  );
  const token = randomUUID(),
    cluster = `rivet-netpol-${token.slice(0, 8)}`,
    namespace = 'bridge-fixture';
  const directory = await prepareNetworkProofDirectory(output);
  const kubeconfig = path.join(directory, 'kubeconfig'),
    config = path.join(directory, 'kind.yaml');
  const startedAt = Date.now();
  const deadline = startedAt + 600_000,
    evidence = {
      token,
      cluster,
      selectedChecks: selected,
      checks: [],
      passed: false,
      cleanup: false,
      timings: {},
      scope: selected.includes('network') ? 'network-policy-diagnostic' : 'scheduler-only',
    };
  evidence.sourceDigests = {};
  for (const relative of [
    './verify-proxy-bridge-network.mjs',
    './lib/proxy-bridge-access.mjs',
    './fixtures/kind-network-policy.yaml',
  ])
    evidence.sourceDigests[relative] = createHash('sha256')
      .update(await fs.readFile(new URL(relative, import.meta.url)))
      .digest('hex');
  const call = (program, args, extra = {}, end = deadline) =>
    runManagedGateCommand(program, args, {
      capture: true,
      maxOutputBytes: 2 * 1024 * 1024,
      timeoutMs: Math.max(1, end - Date.now()),
      ...extra,
    });
  const k = (args, extra) =>
    call(
      kubectl,
      ['--kubeconfig', kubeconfig, '--context', `kind-${cluster}`, '--request-timeout=15s', ...args],
      extra,
    );
  const create = (value) => k(['create', '-f', '-'], { input: JSON.stringify(value) });
  const ownedNodes = async (end) => {
    const { stdout } = await call(
      docker,
      ['ps', '-aq', '--no-trunc', '--filter', `label=io.x-k8s.kind.cluster=${cluster}`],
      {},
      end,
    );
    return stdout.trim().split(/\s+/).filter(Boolean);
  };
  assert.deepEqual(await ownedNodes(deadline), []);
  assert.match(
    (await call(kind, ['version'])).stdout,
    new RegExp(`^kind ${CI_KIND_VERSION.replaceAll('.', '\\.')}\\b`),
  );
  const cgroupVersion = (await call(docker, ['info', '--format', '{{.CgroupVersion}}'])).stdout.trim();
  assert.ok(['1', '2'].includes(cgroupVersion));
  evidence.cgroupVersion = cgroupVersion;
  const schedulerOnly = !selected.includes('network');
  const etcdDirectory = '/tmp/rivet-scheduler-etcd';
  const patches = [];
  // Docker Desktop's existing cgroup-v1 engine needs the documented kubelet
  // compatibility setting. It is scoped to this disposable test, not the
  // shared CI configuration or a production workload.
  if (cgroupVersion === '1')
    patches.push('kind: KubeletConfiguration\napiVersion: kubelet.config.k8s.io/v1beta1\nfailCgroupV1: false\n');
  // Scheduling has no durable-data claim. Kind's /tmp is tmpfs: use it for
  // this disposable control plane without disabling etcd's sync semantics.
  if (schedulerOnly)
    patches.push(
      `kind: ClusterConfiguration\napiVersion: kubeadm.k8s.io/v1beta4\netcd:\n  local:\n    dataDir: ${etcdDirectory}\n`,
    );
  await fs.writeFile(
    config,
    stringify({
      kind: 'Cluster',
      apiVersion: 'kind.x-k8s.io/v1alpha4',
      kubeadmConfigPatches: patches,
      nodes: [{ role: 'control-plane' }, ...(schedulerOnly ? [] : [{ role: 'worker' }])],
    }),
  );
  let creationAttempted = false,
    primary;
  try {
    creationAttempted = true;
    await call(kind, [
      'create',
      'cluster',
      '--name',
      cluster,
      '--image',
      CI_KIND_NODE_IMAGE,
      '--config',
      config,
      '--kubeconfig',
      kubeconfig,
      '--wait',
      '120s',
      '--retain',
    ]);
    if (schedulerOnly) {
      const nodes = await ownedNodes(deadline);
      assert.equal(nodes.length, 1, 'Scheduler fixture requires its one owned control plane');
      const pods = JSON.parse(
        (await k(['-n', 'kube-system', 'get', 'pods', '-l', 'component=etcd', '-o', 'json'])).stdout,
      ).items;
      assert.equal(pods.length, 1);
      assert.ok(
        pods[0].spec.containers[0].command.includes(`--data-dir=${etcdDirectory}`),
        'The actual etcd Pod must use the disposable data directory',
      );
      const filesystem = (
        await call(docker, ['exec', nodes[0], 'findmnt', '-n', '-o', 'FSTYPE', '-T', etcdDirectory])
      ).stdout.trim();
      assert.equal(filesystem, 'tmpfs', 'Scheduler data must not depend on host disk flush latency');
      evidence.etcdStorage = { directory: etcdDirectory, filesystem, disposable: true };
    }
    evidence.timings.setupMs = Date.now() - startedAt;
    const checksStartedAt = Date.now();
    if (selected.includes('scheduling')) {
      await call(
        process.execPath,
        ['.yarn/releases/yarn-4.17.1.cjs', 'node', 'deploy/studio-server/scripts/verify-ha-scheduling.mjs'],
        {
          env: {
            ...process.env,
            KUBECONFIG: kubeconfig,
            RIVET_HA_SCHEDULING_CONTEXT: `kind-${cluster}`,
            RIVET_HA_SCHEDULING_ARTIFACTS: path.join(directory, 'scheduling'),
            RIVET_K8S_KUBECTL_BIN: kubectl,
          },
        },
      );
      evidence.checks.push('six real scheduler placement cases and owned fixture cleanup');
    }
    if (selected.includes('network')) {
      const manifest = await fs.readFile(new URL('./fixtures/kind-network-policy.yaml', import.meta.url));
      assert.equal(
        createHash('sha256').update(manifest).digest('hex'),
        '52b6fe61579c4cb420c1aad618d1f39cb4fd6bb7d25d7def89b56db867204fb1',
      );
      await k(['create', '-f', '-'], { input: manifest });
      await k(['-n', 'kube-system', 'rollout', 'status', 'daemonset/kube-router', '--timeout=120s']);
      const image = 'node@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5';
      for (const ns of [namespace, 'foreign-fixture'])
        await create({
          apiVersion: 'v1',
          kind: 'Namespace',
          metadata: { name: ns, labels: { 'rivet.dev/network-proof': token } },
        });
      const identity = { 'app.kubernetes.io/name': 'rivet', 'app.kubernetes.io/instance': 'rivet' };
      const source = {
        ...identity,
        'app.kubernetes.io/instance': 'rivet-pc-fixture',
        'app.kubernetes.io/component': 'proxy-bridge',
        'rivet.dev/continuity-operation': token,
      };
      const server = `require('http').createServer((q,s)=>{s.setHeader('content-type','application/json');s.end(JSON.stringify({hostedMode:true,apiBaseUrl:'/api'}))}).listen(Number(process.argv[1]),'0.0.0.0')`;
      for (const [component, ports] of [
        [
          'backend',
          [
            ['api-http', 8080],
            ['executor-http', 21889],
            ['unapproved', 9090],
          ],
        ],
        ['web', [['web-http', 3000]]],
        ['execution', [['execution-http', 21890]]],
      ]) {
        await create({
          apiVersion: 'v1',
          kind: 'Pod',
          metadata: { name: component, namespace, labels: { ...identity, 'app.kubernetes.io/component': component } },
          spec: {
            nodeName: `${cluster}-worker`,
            containers: ports.map(([name, port]) => ({
              name,
              image,
              command: ['node', '-e', server, String(port)],
              ports: [{ name, containerPort: port }],
            })),
          },
        });
      }
      for (const [name, ns, labels] of [
        ['bridge', namespace, source],
        ['wrong-token', namespace, { ...source, 'rivet.dev/continuity-operation': 'foreign' }],
        ['foreign-namespace', 'foreign-fixture', source],
      ])
        await create({
          apiVersion: 'v1',
          kind: 'Pod',
          metadata: { name, namespace: ns, labels },
          spec: {
            nodeName: `${cluster}-control-plane`,
            containers: [{ name: 'probe', image, command: ['node', '-e', 'setInterval(()=>{},3600000)'] }],
          },
        });
      for (const ns of [namespace, 'foreign-fixture'])
        await k(['-n', ns, 'wait', '--for=condition=Ready', 'pods', '--all', '--timeout=180s']);
      const env = [],
        services = [];
      for (const [role, component, port, targetPort] of [
        ['API', 'backend', 8080, 'api-http'],
        ['WEB', 'web', 3000, 'web-http'],
        ['EXECUTION', 'execution', 21890, 'execution-http'],
        ['EXECUTOR', 'backend', 21889, 'executor-http'],
      ]) {
        const name = role.toLowerCase();
        await create({
          apiVersion: 'v1',
          kind: 'Service',
          metadata: { name, namespace },
          spec: { selector: { ...identity, 'app.kubernetes.io/component': component }, ports: [{ port, targetPort }] },
        });
        services.push(JSON.parse((await k(['-n', namespace, 'get', 'service', name, '-o', 'json'])).stdout));
        env.push(
          { name: `RIVET_${role}_UPSTREAM_HOST`, value: `${name}.${namespace}.svc.cluster.local` },
          { name: `RIVET_${role}_UPSTREAM_PORT`, value: String(port) },
        );
      }
      const isolation = {
        apiVersion: 'networking.k8s.io/v1',
        kind: 'NetworkPolicy',
        metadata: { name: 'private-control-web', namespace },
        spec: {
          podSelector: {
            matchLabels: identity,
            matchExpressions: [{ key: 'app.kubernetes.io/component', operator: 'In', values: ['backend', 'web'] }],
          },
          policyTypes: ['Ingress'],
          ingress: [
            {
              from: [{ podSelector: { matchLabels: identity } }],
              ports: [8080, 21889, 21890, 3000].map((port) => ({ port, protocol: 'TCP' })),
            },
          ],
        },
      };
      const podIP = {};
      for (const name of ['backend', 'web', 'execution'])
        podIP[name] = JSON.parse((await k(['-n', namespace, 'get', 'pod', name, '-o', 'json'])).stdout).status.podIP;
      const reachable = async (pod, component, port, ns = namespace) => {
        const script = `fetch(${JSON.stringify(`http://${podIP[component]}:${port}/`)},{signal:AbortSignal.timeout(1200)}).then(r=>{if(r.status!==200)process.exitCode=2},()=>{process.exitCode=3})`;
        const result = await k(['-n', ns, 'exec', pod, '--', 'node', '-e', script], { allowFailure: true });
        assert.ok([0, 3].includes(result.exitCode), 'Probe command failed instead of observing connectivity');
        return result.exitCode === 0;
      };
      // Negative observations must be stable; a temporarily pending policy does
      // not prove enforcement. Execution remains a positive liveness control.
      const check = async (label, test) => {
        await test();
        evidence.checks.push(label);
        console.log(label);
      };
      await check('all destination servers are reachable before isolation', async () => {
        for (const [component, port] of [
          ['backend', 8080],
          ['backend', 21889],
          ['web', 3000],
          ['execution', 21890],
        ])
          assert.equal(await reachable('bridge', component, port), true);
      });
      await create(isolation);
      const enforcingDeadline = Math.min(deadline, Date.now() + 30_000);
      while ((await reachable('bridge', 'backend', 8080)) || (await reachable('bridge', 'web', 3000))) {
        assert.ok(Date.now() < enforcingDeadline, 'Network isolation was not enforced');
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      await check('execution stays reachable while API and web are blocked', async () => {
        for (let i = 0; i < 3; i++) {
          assert.equal(await reachable('bridge', 'execution', 21890), true);
          assert.equal(await reachable('bridge', 'backend', 8080), false);
          assert.equal(await reachable('bridge', 'web', 3000), false);
        }
      });
      const policies = JSON.parse((await k(['-n', namespace, 'get', 'networkpolicy', '-o', 'json'])).stdout).items;
      const access = planProxyBridgeAccess({
        namespace,
        release: 'rivet',
        services,
        policies,
        baseline: {
          deployment: {
            spec: { template: { metadata: { labels: identity }, spec: { containers: [{ name: 'proxy', env }] } } },
          },
        },
        bridge: {
          name: 'rivet-pc-fixture',
          entries: [
            {
              desired: {
                kind: 'Service',
                metadata: {
                  name: 'rivet-pc-fixture',
                  namespace,
                  labels: source,
                  annotations: { 'rivet.dev/continuity-operation': token },
                },
              },
            },
            { desired: { kind: 'Deployment', spec: { template: { metadata: { labels: source } } } } },
          ],
        },
      });
      for (const policy of access.policies) await create(policy);
      await check('owned bridge reaches all required ports', async () => {
        const grantDeadline = Math.min(deadline, Date.now() + 30_000);
        for (const [component, port] of [
          ['backend', 8080],
          ['backend', 21889],
          ['web', 3000],
          ['execution', 21890],
        ]) {
          while (!(await reachable('bridge', component, port))) {
            assert.ok(Date.now() < grantDeadline, 'Owned bridge permission was not enforced');
            await new Promise((resolve) => setTimeout(resolve, 250));
          }
        }
      });
      await check('foreign token namespace and port remain blocked', async () => {
        for (let i = 0; i < 3; i++) {
          assert.equal(await reachable('wrong-token', 'backend', 8080), false);
          assert.equal(await reachable('foreign-namespace', 'web', 3000, 'foreign-fixture'), false);
          assert.equal(await reachable('bridge', 'backend', 9090), false);
        }
      });
    }
    evidence.passed = true;
    evidence.timings.checksMs = Date.now() - checksStartedAt;
  } catch (error) {
    primary = error;
    evidence.error = error.message;
    if (creationAttempted) {
      try {
        await call(
          kind,
          ['export', 'logs', '--name', cluster, path.join(directory, 'cluster-logs')],
          {},
          Date.now() + 30_000,
        );
      } catch (diagnostic) {
        evidence.diagnosticError = diagnostic.message;
      }
    }
  } finally {
    if (creationAttempted) {
      const cleanupStartedAt = Date.now();
      const cleanupDeadline = Date.now() + 180_000;
      try {
        // Unique name was observed absent before create; all remaining nodes
        // must still carry the exact Kind ownership label before deletion.
        evidence.nodes = await ownedNodes(cleanupDeadline);
        for (const id of evidence.nodes) {
          const inspect = JSON.parse((await call(docker, ['inspect', id], {}, cleanupDeadline)).stdout)[0];
          assert.equal(inspect.Config.Labels['io.x-k8s.kind.cluster'], cluster);
        }
        const removed = await call(
          kind,
          ['delete', 'cluster', '--name', cluster],
          { allowFailure: true },
          cleanupDeadline,
        );
        if (removed.exitCode !== 0) {
          // A missed Docker exit event can outlive the command. Observe the
          // exact IDs; only remove stopped containers, without another kill.
          for (const id of await ownedNodes(cleanupDeadline)) {
            let container;
            do {
              container = JSON.parse((await call(docker, ['inspect', id], {}, cleanupDeadline)).stdout)[0];
              assert.equal(container.Config.Labels['io.x-k8s.kind.cluster'], cluster);
              if (!container.State.Running) break;
              assert.ok(Date.now() < cleanupDeadline - 5000, 'Owned node has not stopped');
              await new Promise((resolve) => setTimeout(resolve, 500));
            } while (true);
            await call(docker, ['rm', '-v', id], {}, cleanupDeadline);
          }
        }
        assert.deepEqual(await ownedNodes(cleanupDeadline), []);
        evidence.cleanup = true;
      } catch (error) {
        primary = new AggregateError([primary, error].filter(Boolean), 'Network proof cleanup is unconfirmed');
      }
      evidence.timings.cleanupMs = Date.now() - cleanupStartedAt;
    }
    evidence.timings.totalMs = Date.now() - startedAt;
    await fs.writeFile(path.join(directory, 'result.json'), JSON.stringify(evidence, null, 2));
  }
  if (primary) throw primary;
  return evidence;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2),
    options = {};
  for (let i = 0; i < args.length; i += 2) {
    assert.ok(['--kind', '--kubectl', '--docker', '--output', '--checks'].includes(args[i]) && args[i + 1]);
    options[args[i].slice(2)] = args[i + 1];
  }
  assert.ok(options.output, '--output is required and must be new');
  console.log(JSON.stringify(await verifyProxyBridgeNetwork(options)));
}
