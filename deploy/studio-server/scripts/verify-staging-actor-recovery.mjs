import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { parseAllDocuments } from 'yaml';
import { runManagedGateCommand, withManagedGateSignal } from './lib/managed-gate-command.mjs';
import { pollManagedStagingReadiness } from './lib/staging-readiness-poll.mjs';
import { packageReusableStaging } from './package-reusable-staging.mjs';
import { stagingActorJob } from './lib/reusable-staging-coordinator.mjs';
import { CI_KIND_NODE_IMAGE } from './lib/ci-kubernetes-toolchain.mjs';
import {
  getStudioServerReleaseManifestDigest,
  assertReleaseManifestMatchesCurrentChart,
} from './lib/studio-server-release-manifest.mjs';
import { qualificationHash } from './lib/runtime-qualification-execution.mjs';
import { stagingCleanupStatus, STAGING_RECOVERY_CONTRACT } from './lib/staging-recovery-contract.mjs';
import {
  CI_ACTOR_RECOVERY_CONTRACT,
  CI_ACTOR_RECOVERY_PROOF_MAX_MS,
  assertCiActorRecovery,
} from './lib/ci-actor-recovery-validation.mjs';
import { finalizeStagingGlobalAdmission } from './lib/staging-global-finalization.mjs';
import { ReusableStagingState, reusableStagingSettings } from './lib/reusable-staging-state.mjs';
import { assertLocalEngine } from '../../../scripts/ci/rehearse-source-contracts.mjs';
import { installCiKindMetrics } from './lib/ci-kind-target.mjs';
import { autoscalerPolicy } from './lib/execution-autoscaler.mjs';
import { recoveryCloudFixture } from './fixtures/actor-recovery-cloud.mjs';
import { freshMinioCommand } from './lib/staging-bootstrap-origin.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const controlNamespace = 'rivet-staging-proof-control',
  runnerNamespace = 'rivet-staging-proof-runner';

export function assertActorRecoveryEngine(endpoint, info) {
  // Standard hosted runners advertise 16 GB and report about 15.6 GiB usable.
  // This fixture does not run the local profile's 16-GiB limited container.
  assertLocalEngine(endpoint, info, { minimumMemoryGiB: 15 });
}

export function actorRecoveryDisposition(record, expected) {
  const status = stagingCleanupStatus(record);
  const hold = record.recovery?.hold;
  if (expected === 'idle') {
    assert.ok(!hold, `Recovery held at ${hold?.boundary}`);
    assert.ok(!status.handoffComplete || status.idle, `Recovery completed as ${status.disposition}; expected idle`);
    return status.idle && record;
  }
  assert.equal(expected, 'held');
  assert.ok(!status.handoffComplete, 'An unfinished installation unexpectedly completed recovery');
  if (hold) assert.equal(hold.boundary, 'application-settlement');
  return !!hold && record;
}

export async function finalizeActorRecoveryProof({ proof, primary, cleanup, save }) {
  const errors = primary ? [primary] : [];
  if (primary) proof.primaryFailure = { name: primary.name, message: String(primary.message).slice(0, 16384) };
  proof.cleanup = { state: 'pending' };
  const persist = async () => {
    try {
      await save(proof);
    } catch (error) {
      errors.push(error);
    }
  };
  await persist(); // Preserve the original failure before a cleanup can mask it.
  try {
    proof.cleanup = await cleanup();
  } catch (error) {
    errors.push(error);
    proof.cleanup = { state: 'unconfirmed', message: String(error.message).slice(0, 8192) };
  }
  if (errors.length) proof.outcome = 'failed';
  await persist();
  if (errors.length)
    throw new AggregateError(errors, 'Actor recovery proof failed; original failure and cleanup retained');
}
export async function cleanupActorRecoveryCluster({
  cluster,
  ids,
  deadline,
  readNodes,
  deleteCluster,
  removeStoppedNode,
  now = Date.now,
}) {
  assert.match(cluster, /^rivet-actor-recovery-[a-f0-9]{8}$/);
  assert.ok(ids.length <= 2 && new Set(ids).size === ids.length && ids.every((id) => /^[a-f0-9]{64}$/.test(id)));
  const duration = deadline - now(),
    started = performance.now();
  assert.ok(Number.isSafeInteger(duration) && duration > 0 && duration <= 120000, 'Invalid original cleanup deadline');
  const remaining = () => {
    const ms = Math.ceil(Math.min(deadline - now(), duration - (performance.now() - started)));
    assert.ok(ms > 0, 'Original owned-cluster cleanup deadline expired');
    return ms;
  };
  return withManagedGateSignal(AbortSignal.timeout(duration), async () => {
    const read = async () => {
      const nodes = await readNodes();
      if (nodes === null) return null; // An inspect race is not proof of absence.
      assert.ok(
        Array.isArray(nodes) &&
          new Set(nodes.map((n) => n.id)).size === nodes.length &&
          nodes.every((node) => node.cluster === cluster && ids.includes(node.id)),
        'Foreign node appeared in the owned proof',
      );
      assert.ok(
        nodes.every(
          (node) => node.state && typeof node.state.Running === 'boolean' && Number.isSafeInteger(node.state.Pid),
        ),
        'Owned node state is incomplete',
      );
      return nodes;
    };
    const poll = (check) =>
      pollManagedStagingReadiness(check, {
        timeoutMs: remaining(),
        intervalMs: 250,
        now,
        timeoutMessage: 'Owned actor recovery cluster cleanup is unconfirmed',
      });
    const initial = await poll(async () => {
      const nodes = await read();
      return nodes && { nodes };
    });
    if (!initial.nodes.length) return { state: 'removed', ids };
    let initialDeleteFailure;
    try {
      remaining();
      await deleteCluster();
    } catch (error) {
      initialDeleteFailure = String(error.message).slice(0, 8192);
    }
    const attempted = new Set(),
      stoppedNodes = [],
      unconfirmedRemoveReplies = [];
    await poll(async (active) => {
      const nodes = await read();
      if (!nodes) return false;
      if (!nodes.length) return true;
      let removed = false;
      for (const node of nodes) {
        const state = node.state;
        if (
          attempted.has(node.id) ||
          state.Status !== 'exited' ||
          state.Running !== false ||
          state.Pid !== 0 ||
          state.Paused !== false ||
          state.Restarting !== false ||
          state.Dead !== false
        )
          continue;
        active();
        attempted.add(node.id); // A lost reply permits observation, never a second removal dispatch.
        stoppedNodes.push({ id: node.id, exitCode: state.ExitCode, finishedAt: state.FinishedAt });
        try {
          await removeStoppedNode(node.id);
        } catch (error) {
          unconfirmedRemoveReplies.push({ id: node.id, message: String(error.message).slice(0, 8192) });
        }
        removed = true;
      }
      if (!removed) return false;
      const after = await read();
      return after !== null && after.length === 0;
    });
    return {
      state: 'removed',
      ids,
      ...(initialDeleteFailure || attempted.size
        ? { reconciled: true, initialDeleteFailure, stoppedNodes, unconfirmedRemoveReplies }
        : {}),
    };
  });
}

export function actorRecoverySettings(
  publication,
  { clusterUid = 'preflight', gatewayUid = 'preflight', index = 0, registrySecret } = {},
) {
  assert.ok(index === 0 || index === 1);
  return reusableStagingSettings({
    protocol: 1,
    mode: 'reusable-cluster',
    projectId: 'isolated-staging',
    projectNumber: '601520844163',
    region: 'europe-central2',
    clusterUid,
    gatewayUid,
    clusterServer: 'https://kubernetes.default.svc/',
    context: 'fixture',
    controlNamespace,
    runnerNamespace,
    gatewayNamespace: controlNamespace,
    gatewayName: 'fixture-edge',
    storageClassName: 'standard',
    domain: 'qualification.example.test',
    hostname: 'run.qualification.example.test',
    qualificationSuite: 'focused',
    trustedClients: ['127.0.0.1/32'],
    trustedForwardingProxies: ['192.0.2.1/32', '192.0.2.2/32'],
    actorImage: publication.actor.image,
    postgresImage: 'postgres:16.8-alpine@sha256:3b057e1c2c6dfee60a30950096f3fab33be141dbb0fdd7af3d477083de94166c',
    objectStorageImage: publication.minio.image,
    ...(registrySecret ? { registrySecret } : {}),
    recoveryContract: STAGING_RECOVERY_CONTRACT,
    evidenceBucket: 'local-controller-proof',
    ...(index === 0
      ? { executionProfile: { minReplicas: 1, maxActiveRunsPerPod: 4, requests: { cpu: '500m', memory: '1Gi' } } }
      : {}),
    retainedApplication: {
      protocol: 1,
      namespace: `rivet-staging-proof-app-${index}`,
      recordName: `rivet-staging-proof-record-${index}`,
    },
  });
}
export async function verifyStagingActorRecovery({
  publicationFile,
  output,
  kind = 'kind',
  kubectl = 'kubectl',
  mirror,
}) {
  const publication = JSON.parse(await fs.readFile(publicationFile, 'utf8'));
  assert.match(publication.sourceSha, /^[a-f0-9]{40}$/);
  assert.ok([0, 1].includes(publication.protocol));
  if (publication.protocol === 0) {
    assert.equal(publication.releaseEligible, false);
    assert.ok(mirror, 'Diagnostic local images require an explicit --mirror before cluster creation');
  }
  for (const index of [0, 1]) actorRecoverySettings(publication, { index });
  const manifest = JSON.parse(
    await fs.readFile(
      process.env.CANDIDATE_RELEASE_MANIFEST ?? 'artifacts/application/candidate-release-manifest.json',
      'utf8',
    ),
  );
  assertReleaseManifestMatchesCurrentChart(manifest, root, { requirePromoted: false });
  if (mirror) {
    assert.match(mirror, /^[a-z0-9][a-z0-9-]*:5000$/);
    const images = [
      publication.actor.image,
      publication.janitor.image,
      publication.minio.image,
      ...Object.values(manifest.images).map((i) => `${i.repository}@${i.digest}`),
    ];
    const checks = await Promise.allSettled(
      images.map(async (reference) => {
        const match = /^ghcr\.io\/([^@]+)@(sha256:[a-f0-9]{64})$/.exec(reference);
        assert.ok(match, 'Unsupported local mirror input');
        const response = await fetch(`http://${mirror}/v2/${match[1]}/manifests/${match[2]}`, {
          method: 'HEAD',
          redirect: 'error',
          signal: AbortSignal.timeout(20000),
          headers: {
            accept:
              'application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json, application/vnd.docker.distribution.manifest.list.v2+json',
          },
        });
        assert.equal(response.status, 200, 'Local mirror is missing an exact proof image');
        assert.equal(response.headers.get('docker-content-digest'), match[2]);
      }),
    );
    for (const check of checks) if (check.status === 'rejected') throw check.reason;
  }
  const directory = path.resolve(output);
  assert.equal(path.dirname(directory), path.join(root, 'artifacts'));
  await fs.mkdir(directory, { mode: 0o700 });
  const cluster = `rivet-actor-recovery-${randomUUID().slice(0, 8)}`,
    kubeconfig = path.join(directory, 'kubeconfig');
  const started = Date.now(),
    end = started + CI_ACTOR_RECOVERY_PROOF_MAX_MS;
  let dockerContext;
  const childEnv = { ...process.env };
  delete childEnv.DOCKER_HOST;
  const run = (program, args, options = {}, cutoff = end) => {
    const timeoutMs = cutoff - Date.now();
    assert.ok(timeoutMs > 0, 'Original controller proof deadline expired');
    return runManagedGateCommand(
      program,
      program === 'docker' && dockerContext ? ['--context', dockerContext, ...args] : args,
      { capture: true, maxOutputBytes: 2 * 1024 * 1024, timeoutMs, env: childEnv, ...options },
    );
  };
  const k = (args, options, cutoff) =>
    run(
      kubectl,
      ['--kubeconfig', kubeconfig, '--context', `kind-${cluster}`, '--request-timeout=15s', ...args],
      options,
      cutoff,
    );
  const read = async (args) => JSON.parse((await k([...args, '-o', 'json'])).stdout);
  const create = (object) => k(['create', '-f', '-'], { input: JSON.stringify(object) });
  const wait = async (label, check) => {
    for (;;) {
      assert.ok(Date.now() < end, `Controller proof deadline: ${label}`);
      const result = await check();
      assert.ok(Date.now() < end, `Late controller proof: ${label}`);
      if (result) return result;
      await new Promise((r) => setTimeout(r, 500));
    }
  };
  const ownedNodes = async (cutoff) =>
    (
      await run('docker', ['ps', '-aq', '--no-trunc', '--filter', `label=io.x-k8s.kind.cluster=${cluster}`], {}, cutoff)
    ).stdout
      .trim()
      .split(/\s+/)
      .filter(Boolean);
  dockerContext = process.env.DOCKER_CONTEXT ?? (await run('docker', ['context', 'show'])).stdout.trim();
  assert.match(dockerContext, /^[a-zA-Z0-9_.-]+$/);
  childEnv.DOCKER_CONTEXT = dockerContext;
  const engineEndpoint = JSON.parse(
      (await run('docker', ['context', 'inspect', dockerContext, '--format', '{{json .Endpoints.docker.Host}}']))
        .stdout,
    ),
    engine = JSON.parse((await run('docker', ['info', '--format', '{{json .}}'])).stdout);
  await fs.writeFile(
    path.join(directory, 'engine.json'),
    JSON.stringify({ OSType: engine.OSType, NCPU: engine.NCPU, MemTotal: engine.MemTotal, minimumMemoryGiB: 15 }),
    { flag: 'wx', mode: 0o600 },
  );
  assertActorRecoveryEngine(engineEndpoint, engine);
  assert.deepEqual(await ownedNodes(end), []);
  // Check the actual vendor shell before allocating Kubernetes. No stores or
  // credentials are reused: --rm owns each disposable container/data volume.
  for (const prefix of ['', 'printf original > /data/original-recording; ', 'printf original > /data/.unexpected; ']) {
    const result = await run(
      'docker',
      [
        'run',
        '--rm',
        '--label',
        `rivet.actor-proof=${cluster}`,
        '--entrypoint',
        freshMinioCommand[0],
        publication.minio.image,
        freshMinioCommand[1],
        prefix + freshMinioCommand[2],
        ...freshMinioCommand.slice(3),
      ],
      { allowFailure: true },
    );
    if (!prefix) {
      assert.equal(result.exitCode, 0, 'Packaged MinIO origin reader is incompatible');
      assert.equal(result.stdout, 'empty');
    } else assert.notEqual(result.exitCode, 0, 'Packaged MinIO origin reader ignored existing data');
  }
  const cgroups = (await run('docker', ['info', '--format', '{{.CgroupVersion}}'])).stdout.trim();
  assert.ok(['1', '2'].includes(cgroups));
  const config = path.join(directory, 'kind.yaml');
  await fs.writeFile(
    config,
    'kind: Cluster\napiVersion: kind.x-k8s.io/v1alpha4\n' +
      (cgroups === '1'
        ? 'kubeadmConfigPatches:\n- |\n  kind: KubeletConfiguration\n  apiVersion: kubelet.config.k8s.io/v1beta1\n  failCgroupV1: false\n'
        : '') +
      'nodes:\n- role: control-plane\n- role: worker\n',
  );
  const proof = {
    protocol: publication.protocol,
    contract: CI_ACTOR_RECOVERY_CONTRACT,
    provider: 'kind-controller-boundary',
    sourceSha: publication.sourceSha,
    publicationDigest: qualificationHash(publication),
    applicationManifestDigest: getStudioServerReleaseManifestDigest(manifest),
    actorImage: publication.actor.image,
    janitorImage: publication.janitor.image,
    janitorRuntimeSha256: publication.janitor.runtimeSha256,
    runId: publication.runId,
    runAttempt: publication.runAttempt,
    cluster,
    cases: [],
    outcome: 'failed',
  };
  let ids = [],
    primary;
  try {
    await run(kind, [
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
      '90s',
    ]);
    ids = await ownedNodes(end);
    assert.equal(ids.length, 2);
    await fs.writeFile(path.join(directory, 'owner.json'), JSON.stringify({ cluster, ids }), { flag: 'wx' });
    if (process.env.RIVET_ACTOR_CONTROL_INTERNAL === 'true')
      await fs.writeFile(kubeconfig, (await run(kind, ['get', 'kubeconfig', '--name', cluster, '--internal'])).stdout);
    if (mirror) {
      assert.match(mirror, /^[a-z0-9][a-z0-9-]*:5000$/);
      for (const id of ids)
        await run('docker', [
          'exec',
          id,
          'sh',
          '-ec',
          'mkdir -p /etc/containerd/certs.d/ghcr.io; printf "%s" "$1" > /etc/containerd/certs.d/ghcr.io/hosts.toml',
          'owned-image-mirror',
          `server = "https://ghcr.io"\n[host."http://${mirror}"]\n  capabilities = ["pull", "resolve"]\n`,
        ]);
    }
    const control = controlNamespace,
      runner = runnerNamespace;
    for (const namespace of [control, runner])
      await create({ apiVersion: 'v1', kind: 'Namespace', metadata: { name: namespace } });
    await create({
      apiVersion: 'apiextensions.k8s.io/v1',
      kind: 'CustomResourceDefinition',
      metadata: {
        name: 'gateways.gateway.networking.k8s.io',
        annotations: { 'api-approved.kubernetes.io': 'unapproved, controller proof identity only' },
      },
      spec: {
        group: 'gateway.networking.k8s.io',
        names: { kind: 'Gateway', plural: 'gateways', singular: 'gateway' },
        scope: 'Namespaced',
        versions: [
          {
            name: 'v1',
            served: true,
            storage: true,
            schema: { openAPIV3Schema: { type: 'object', 'x-kubernetes-preserve-unknown-fields': true } },
          },
        ],
      },
    });
    await k(['wait', '--for=condition=Established', 'crd/gateways.gateway.networking.k8s.io', '--timeout=20s']);
    await create({
      apiVersion: 'gateway.networking.k8s.io/v1',
      kind: 'Gateway',
      metadata: { name: 'fixture-edge', namespace: control },
    });
    const system = await read(['get', 'namespace', 'kube-system']),
      gateway = await read(['get', 'gateway', 'fixture-edge', '-n', control]);
    proof.clusterUid = system.metadata.uid;
    const nodes = (await read(['get', 'nodes'])).items;
    for (const [index, node] of nodes.entries())
      await k(['label', 'node', node.metadata.name, `topology.kubernetes.io/zone=proof-zone-${index}`]);
    await installCiKindMetrics(
      {
        assertProofContext: async () => {},
        binding: { nodeUids: nodes.map((n) => n.metadata.uid) },
        kubectl: (args, options) => k(args, options),
      },
      wait,
    );
    const worker = nodes.find((n) => !Object.hasOwn(n.metadata.labels, 'node-role.kubernetes.io/control-plane'));
    await k(['label', 'node', worker.metadata.name, `rivet.actor-proof/worker=${cluster}`]);
    let registrySecret;
    if (process.env.GH_TOKEN && !mirror) {
      const name = 'rivet-proof-registry';
      const secret = {
        apiVersion: 'v1',
        kind: 'Secret',
        metadata: { name, namespace: runner },
        type: 'kubernetes.io/dockerconfigjson',
        data: {
          '.dockerconfigjson': Buffer.from(
            JSON.stringify({
              auths: {
                'ghcr.io': {
                  auth: Buffer.from(`${process.env.GITHUB_ACTOR}:${process.env.GH_TOKEN}`).toString('base64'),
                },
              },
            }),
          ).toString('base64'),
        },
      };
      await create(secret);
      registrySecret = { name, uid: (await read(['get', 'secret', name, '-n', runner])).metadata.uid };
    }
    await create({
      apiVersion: 'v1',
      kind: 'ServiceAccount',
      metadata: { name: 'rivet-qualification-actor', namespace: runner },
    });
    // The real package RBAC is installed, not a cluster-admin substitute.
    const actorRole = (await import('./lib/reusable-staging-coordinator.mjs')).stagingActorRole('actor-proof');
    await create(actorRole);
    await create({
      apiVersion: 'rbac.authorization.k8s.io/v1',
      kind: 'ClusterRoleBinding',
      metadata: { name: 'actor-proof' },
      roleRef: { apiGroup: 'rbac.authorization.k8s.io', kind: 'ClusterRole', name: 'actor-proof' },
      subjects: [{ kind: 'ServiceAccount', name: 'rivet-qualification-actor', namespace: runner }],
    });
    await create({
      apiVersion: 'scheduling.k8s.io/v1',
      kind: 'PriorityClass',
      metadata: { name: 'actor-proof-preemptor' },
      value: 1000,
      globalDefault: false,
    });
    await create({
      apiVersion: 'scheduling.k8s.io/v1',
      kind: 'PriorityClass',
      metadata: { name: 'actor-proof-stores' },
      value: 2000,
      globalDefault: false,
    });
    await create({
      apiVersion: 'scheduling.k8s.io/v1',
      kind: 'PriorityClass',
      metadata: { name: 'actor-proof-victim' },
      value: -1000,
      globalDefault: false,
    });
    for (const [index, disposition] of ['idle', 'held'].entries()) {
      const settings = actorRecoverySettings(publication, {
        index,
        clusterUid: system.metadata.uid,
        gatewayUid: gateway.metadata.uid,
        registrySecret,
      });
      const packageDirectory = path.join(directory, `package-${index}`);
      const packaged = await packageReusableStaging({
        settings,
        output: packageDirectory,
        janitorImage: publication.janitor.image,
        googleServiceAccount: 'fixture@isolated-staging.iam.gserviceaccount.com',
      });
      const objects = parseAllDocuments(await fs.readFile(path.join(packageDirectory, 'janitor.yaml'), 'utf8')).map(
        (d) => d.toJS(),
      );
      const code = objects.find((o) => o.kind === 'ConfigMap' && o.immutable);
      assert.equal(hash(Buffer.from(code.data['janitor.mjs'])), publication.janitor.runtimeSha256);
      const deployment = objects.find((o) => o.kind === 'Deployment');
      const entryName = `janitor-fixture-${index}`;
      await create({
        apiVersion: 'v1',
        kind: 'ConfigMap',
        metadata: { name: entryName, namespace: control },
        immutable: true,
        data: {
          'entry.mjs': await fs.readFile(new URL('./fixtures/actor-recovery-janitor.mjs', import.meta.url), 'utf8'),
        },
      });
      deployment.spec.template.spec.nodeSelector = { 'node-role.kubernetes.io/control-plane': '' };
      deployment.spec.template.spec.tolerations = [
        { key: 'node-role.kubernetes.io/control-plane', operator: 'Exists', effect: 'NoSchedule' },
      ];
      deployment.spec.template.spec.containers[0].command = ['node', '/fixture/entry.mjs'];
      deployment.spec.template.spec.volumes.push({ name: 'fixture', configMap: { name: entryName } });
      deployment.spec.template.spec.containers[0].volumeMounts.push({
        name: 'fixture',
        mountPath: '/fixture',
        readOnly: true,
      });
      if (registrySecret) {
        const secret = await read(['get', 'secret', registrySecret.name, '-n', runner]);
        if (!index) await create({ ...secret, metadata: { name: registrySecret.name, namespace: control } });
        deployment.spec.template.spec.imagePullSecrets = [{ name: registrySecret.name }];
      }
      for (const o of objects)
        if (index && !['Deployment'].includes(o.kind)) {
          const exists = await k([
            'get',
            o.kind,
            o.metadata.name,
            ...(o.metadata.namespace ? ['-n', o.metadata.namespace] : []),
            '--ignore-not-found',
          ]);
          if (!exists.stdout.trim()) await create(o);
        } else
          await (index && o.kind === 'Deployment'
            ? k(['replace', '-f', '-'], { input: JSON.stringify(o) })
            : create(o));
      await k(['rollout', 'status', 'deployment/rivet-qualification-janitor', '-n', control, '--timeout=120s']);
      await wait(
        'fresh janitor',
        async () =>
          JSON.parse(
            (await read(['get', 'configmap', 'rivet-qualification-janitor-health', '-n', control])).data.health,
          ).driverDigest === packaged.driverDigest,
      );
      const operationId = `rivet-q-${1000 + index}-1`,
        startedAt = new Date().toISOString();
      const operation = {
        protocol: 1,
        operationId,
        projectId: settings.projectId,
        projectNumber: settings.projectNumber,
        startedAt,
        expiresAt: new Date(Date.now() + 1800000).toISOString(),
        maxUsd: 1,
        driverBundleSha256: packaged.driverDigest,
        staging: {
          clusterUid: settings.clusterUid,
          gatewayUid: settings.gatewayUid,
          clusterServer: settings.clusterServer,
        },
        retainedApplication: settings.retainedApplication,
        candidate: manifest,
        previous: manifest,
        candidateManifestDigest: getStudioServerReleaseManifestDigest(manifest),
        predecessorManifestDigest: getStudioServerReleaseManifestDigest(manifest),
        installed: { qualificationValues: {} },
        recovery: {
          contract: STAGING_RECOVERY_CONTRACT,
          maxRecoveryMs: 600000,
          evidenceBucket: settings.evidenceBucket,
          lockGeneration: '123',
          cleanupDeadline: new Date(Date.now() + 3600000).toISOString(),
        },
      };
      operation.policy = autoscalerPolicy({ minReplicas: 2, maxReplicas: 3 });
      if (settings.executionProfile) operation.stagingExecutionProfile = settings.executionProfile;
      const ns = operation.retainedApplication.namespace;
      const imagePullSecrets = registrySecret ? [{ name: registrySecret.name }] : undefined;
      const workload =
        disposition === 'held'
          ? {
              apiVersion: 'batch/v1',
              kind: 'Job',
              metadata: {
                name: 'original-install-hook',
                namespace: ns,
                annotations: { 'helm.sh/hook': 'pre-install' },
              },
              spec: {
                template: {
                  spec: {
                    restartPolicy: 'Never',
                    imagePullSecrets,
                    containers: [
                      {
                        name: 'held-install',
                        image: publication.actor.image,
                        command: ['node', '-e', 'setInterval(()=>{},1000)'],
                      },
                    ],
                  },
                },
              },
            }
          : undefined;
      const packet = {
        sourceSha: publication.sourceSha,
        settings,
        operation,
        case: disposition,
        workload,
        values: {
          images: manifest.images,
          release: { production: { manifestDigest: getStudioServerReleaseManifestDigest(manifest) } },
        },
      };
      const packetName = `fixture-packet-${index}`;
      const nativeConfig = {
        apiVersion: 'v1',
        kind: 'Config',
        clusters: [
          {
            name: 'staging',
            cluster: {
              server: settings.clusterServer,
              'certificate-authority': '/var/run/secrets/kubernetes.io/serviceaccount/ca.crt',
            },
          },
        ],
        users: [{ name: 'actor', user: { tokenFile: '/var/run/secrets/kubernetes.io/serviceaccount/token' } }],
        contexts: [{ name: 'fixture', context: { cluster: 'staging', user: 'actor' } }],
        'current-context': 'fixture',
      };
      await create({
        apiVersion: 'v1',
        kind: 'ConfigMap',
        metadata: { name: packetName, namespace: runner },
        immutable: true,
        data: { 'packet.json': JSON.stringify(packet), 'kubeconfig.json': JSON.stringify(nativeConfig) },
      });
      const job = stagingActorJob(operation, settings);
      job.spec.template.spec.priorityClassName = 'actor-proof-victim';
      job.spec.template.spec.nodeSelector = { 'rivet.actor-proof/worker': cluster };
      job.spec.template.spec.volumes.push({ name: 'fixture', configMap: { name: packetName } });
      job.spec.template.spec.containers[0].volumeMounts.push({
        name: 'fixture',
        mountPath: '/fixture',
        readOnly: true,
      });
      await create(job);
      const actor = await wait('original actor ready', async () =>
        (await read(['get', 'pods', '-n', runner, '-l', `job-name=${operationId}`])).items.find((p) =>
          p.status.conditions?.some((c) => c.type === 'Ready' && c.status === 'True'),
        ),
      );
      const workerFile = '/app/deploy/studio-server/scripts/fixtures/actor-recovery-worker.mjs';
      await k(['exec', '-n', runner, actor.metadata.name, '--', 'node', workerFile, 'setup']);
      const install = k(['exec', '-n', runner, actor.metadata.name, '--', 'node', workerFile, 'install']);
      install.catch(() => {});
      await wait('original Helm intent', async () => {
        const response = await k(
          [
            'exec',
            '-n',
            runner,
            actor.metadata.name,
            '--',
            'helm',
            '--kubeconfig',
            '/fixture/kubeconfig.json',
            'status',
            'rivet-qualification',
            '-n',
            ns,
            '-o',
            'json',
          ],
          { allowFailure: true },
        );
        if (response.exitCode) return false;
        const release = JSON.parse(response.stdout);
        return release.info.status === (disposition === 'idle' ? 'deployed' : 'pending-install');
      });
      const milli = (cpu = '0') => (cpu.endsWith('m') ? Number(cpu.slice(0, -1)) : Number(cpu) * 1000);
      const orphan = JSON.parse(
        (await k(['exec', '-n', runner, actor.metadata.name, '--', 'node', workerFile, 'orphan-parent'])).stdout,
      );
      assert.equal(orphan.detachedChildAlive, true);
      const millis = milli(worker.status.allocatable.cpu);
      const resident = (
        await read(['get', 'pods', '-A', '--field-selector', `spec.nodeName=${worker.metadata.name}`])
      ).items.filter((p) => p.metadata.uid !== actor.metadata.uid && !['Succeeded', 'Failed'].includes(p.status.phase));
      const reserved = resident.reduce(
        (total, p) => total + p.spec.containers.reduce((sum, c) => sum + milli(c.resources?.requests?.cpu), 0),
        0,
      );
      assert.ok(millis - reserved - 500 > 0);
      const lossAt = Date.now(),
        preemptor = `preemptor-${index}`;
      await create({
        apiVersion: 'v1',
        kind: 'Pod',
        metadata: { name: preemptor, namespace: runner },
        spec: {
          priorityClassName: 'actor-proof-preemptor',
          nodeSelector: { 'rivet.actor-proof/worker': cluster },
          imagePullSecrets,
          containers: [
            {
              name: 'preemptor',
              image: publication.actor.image,
              command: ['node', '-e', 'setInterval(()=>{},1000)'],
              resources: { requests: { cpu: `${millis - reserved - 500}m`, memory: '64Mi' } },
            },
          ],
        },
      });
      const record = await wait('independent recovery result', async () => {
        const r = JSON.parse((await read(['get', 'configmap', operationId, '-n', control])).data.record);
        return actorRecoveryDisposition(r, disposition);
      });
      assert.equal((await k(['get', 'job', operationId, '-n', runner, '--ignore-not-found'])).stdout.trim(), '');
      assert.equal(
        (await k(['get', 'pod', actor.metadata.name, '-n', runner, '--ignore-not-found'])).stdout.trim(),
        '',
      );
      await install.catch(() => {});
      assert.equal(record.workers.length, 1);
      assert.equal(record.helmWrites.length, 1);
      if (disposition === 'idle')
        assert.equal(
          record.executionProfileTransitions?.idle?.state,
          'settled',
          'Native Helm idle transition was not verified',
        );
      const events = (
        await read(['get', 'events', '-n', runner, '--field-selector', `involvedObject.uid=${actor.metadata.uid}`])
      ).items;
      assert.ok(events.some((e) => e.reason === 'Preempted'));
      const probe = {
        apiVersion: 'v1',
        kind: 'Pod',
        metadata: { name: `recording-probe-${index}`, namespace: runner },
        spec: {
          serviceAccountName: 'rivet-qualification-actor',
          restartPolicy: 'Never',
          imagePullSecrets,
          volumes: [{ name: 'fixture', configMap: { name: packetName } }],
          containers: [
            {
              name: 'probe',
              image: publication.actor.image,
              command: ['node', workerFile, 'check'],
              volumeMounts: [{ name: 'fixture', mountPath: '/fixture', readOnly: true }],
            },
          ],
        },
      };
      await create(probe);
      await k([
        'wait',
        '-n',
        runner,
        '--for=jsonpath={.status.phase}=Succeeded',
        `pod/recording-probe-${index}`,
        '--timeout=60s',
      ]);
      const data = JSON.parse((await k(['logs', '-n', runner, `recording-probe-${index}`])).stdout);
      assert.equal(data.rows, 1);
      assert.equal(data.objects, 1);
      let originalAdmissionClosed = false;
      if (disposition === 'idle') {
        const api = {
          json: async (method, resource, body) => {
            if (method === 'GET') return JSON.parse((await k(['get', '--raw', resource])).stdout);
            assert.equal(method, 'PUT');
            return JSON.parse(
              (await k(['replace', '--raw', resource, '-f', '-'], { input: JSON.stringify(body) })).stdout,
            );
          },
        };
        const boundOperation = record.operation;
        const finalState = new ReusableStagingState(api, settings, boundOperation);
        const ownerBytes = Buffer.from(JSON.stringify({ operationId, sourceSha: publication.sourceSha }));
        const cloud = await recoveryCloudFixture(ownerBytes, { lostReply: true });
        try {
          originalAdmissionClosed = (await finalizeStagingGlobalAdmission(finalState, cloud.evidence, ownerBytes))
            .originalAdmissionClosed;
          assert.equal(cloud.deletes(), 1);
        } finally {
          await cloud.close();
        }
      }
      proof.cases.push({
        operationId,
        registryUid: (await read(['get', 'configmap', operationId, '-n', control])).metadata.uid,
        namespaceUid: record.namespaceUid,
        actorJobUid: record.actorJob.uid,
        actorPodUid: actor.metadata.uid,
        actorNodeUid: record.actorNode.uid,
        cleanupOwnerUid: record.cleanupOwner?.uid ?? record.recoveryReceipt?.owner.uid,
        driverBundleSha256: packaged.driverDigest,
        dispatches: record.helmWrites.length,
        qualificationOutcome: 'failed',
        disposition,
        handoffComplete: stagingCleanupStatus(record).handoffComplete,
        holdBoundary: record.recovery?.hold?.boundary,
        originalActorAbsent: true,
        originalJobAbsent: true,
        orphanedChildProved: orphan.detachedChildAlive && orphan.parentKilled,
        replayed: false,
        recordingsPreserved: true,
        preemptionReason: 'Preempted',
        recoveryMs: Date.now() - lossAt,
        receiptSha256: hash(Buffer.from(JSON.stringify(record.recoveryReceipt ?? record.recovery.hold))),
        originalAdmissionClosed,
      });
      await k(['delete', 'pod', preemptor, '-n', runner, '--wait=true', '--timeout=40s']);
    }
    proof.driverBundleSha256 = qualificationHash(proof.cases.map((c) => c.driverBundleSha256));
    proof.outcome = 'passed';
  } catch (error) {
    primary = error;
    proof.failure = 'controller-boundary-unconfirmed';
    try {
      await fs.writeFile(
        path.join(directory, 'pods.json'),
        (await k(['get', 'pods', '-A', '-o', 'json'], {}, Date.now() + 15000)).stdout,
      );
    } catch {
      /* Bounded diagnostic only. */
    }
    for (const [name, args] of [
      ['events', ['get', 'events', '-A', '-o', 'json']],
      ['registries', ['get', 'configmaps', '-n', 'rivet-staging-proof-control', '-o', 'json']],
      [
        'janitor',
        ['logs', '-n', 'rivet-staging-proof-control', 'deployment/rivet-qualification-janitor', '--tail=100'],
      ],
    ]) {
      try {
        await fs.writeFile(path.join(directory, name + '.log'), (await k(args, {}, Date.now() + 5000)).stdout);
      } catch {
        /* Diagnostics never extend the recovery or authorize a retry. */
      }
    }
  } finally {
    proof.elapsedMs = Date.now() - started;
    const cleanupEnd = Date.now() + 120000;
    await finalizeActorRecoveryProof({
      proof,
      primary,
      save: (result) =>
        fs.writeFile(path.join(directory, 'result.json'), JSON.stringify(result, null, 2), { mode: 0o600 }),
      cleanup: async () => {
        const current = await ownedNodes(cleanupEnd);
        assert.ok(!ids.length || current.every((id) => ids.includes(id)), 'Foreign node appeared in the owned proof');
        const removed = await cleanupActorRecoveryCluster({
          cluster,
          ids: ids.length ? ids : current,
          deadline: cleanupEnd,
          readNodes: async () => {
            const present = await ownedNodes(cleanupEnd);
            if (!present.length) return [];
            const result = await run(
              'docker',
              ['inspect', '--format', '[{{json .Id}},{{json .State}},{{json .Config.Labels}}]', ...present],
              { allowFailure: true },
              cleanupEnd,
            );
            if (result.exitCode) return null;
            const nodes = result.stdout
              .trim()
              .split('\n')
              .map((line) => JSON.parse(line));
            assert.equal(nodes.length, present.length, 'Owned node inspection is incomplete');
            return nodes.map(([id, state, labels]) => ({ id, state, cluster: labels['io.x-k8s.kind.cluster'] }));
          },
          deleteCluster: () => run(kind, ['delete', 'cluster', '--name', cluster], {}, cleanupEnd),
          removeStoppedNode: (id) => run('docker', ['rm', '--volumes', id], {}, cleanupEnd),
        });
        await fs.rm(kubeconfig, { force: true });
        return { ...removed, elapsedMs: Date.now() - (cleanupEnd - 120000) };
      },
    });
  }
  if (primary) throw primary;
  assertCiActorRecovery(proof, publication, manifest);
  await fs.writeFile(path.join(directory, 'proof.json'), JSON.stringify(proof, null, 2), { flag: 'wx' });
  return proof;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      publication: { type: 'string' },
      output: { type: 'string' },
      kind: { type: 'string' },
      kubectl: { type: 'string' },
      mirror: { type: 'string' },
    },
  });
  await verifyStagingActorRecovery({
    publicationFile: values.publication,
    output: values.output,
    kind: values.kind,
    kubectl: values.kubectl,
    mirror: values.mirror,
  });
}
