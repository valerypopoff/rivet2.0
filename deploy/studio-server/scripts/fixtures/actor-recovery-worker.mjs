import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { parseAllDocuments } from 'yaml';
import { createKubernetesTransport } from '../lib/execution-autoscaler-kubernetes.mjs';
import { ReusableStagingState } from '../lib/reusable-staging-state.mjs';
import { qualificationHash } from '../lib/runtime-qualification-execution.mjs';
import { objectDigest } from '../lib/guarded-kubernetes-patch.mjs';
import { captureStagingBootstrapOrigin } from '../lib/staging-bootstrap-origin.mjs';
import { renderDependencies, renderSecrets } from '../kubernetes-managed-release-gate.mjs';
import { runManagedGateCommand } from '../lib/managed-gate-command.mjs';
import { verifyActorSource } from '../../images/qualification/verify-source.mjs';
import { registerProviderWorker } from '../qualification/provider-entry.mjs';
import { CiRetainedKindGate } from '../ci-retained-lifecycle.mjs';
import { submittedHaReleaseValues } from '../lib/ha-release-values.mjs';
import { processStartTicks } from '../qualification/provider-proxy-hpa.mjs';
import { prepareActorRecoveryStores } from './actor-recovery-store-readiness.mjs';
import { actorRecoveryApplicationValues } from './actor-recovery-values.mjs';

const require = createRequire('/app/packages/studio-server-api/package.json');
const packet = JSON.parse(await fs.readFile('/fixture/packet.json', 'utf8'));
const api = createKubernetesTransport({ origin: packet.settings.clusterServer, WebSocketClass: require('ws') });
const operation = { ...packet.operation, inputHash: qualificationHash(packet.operation) };
const state = new ReusableStagingState(api, packet.settings, operation);
const actor = { namespace: packet.settings.runnerNamespace, name: process.env.POD_NAME, uid: process.env.POD_UID };
const pgUrl = `postgres://rivet:fixture-postgres@release-gate-postgres.${operation.retainedApplication.namespace}.svc.cluster.local:5432/rivet`;
const s3 = () => {
  const { S3Client } = require('@aws-sdk/client-s3');
  return new S3Client({
    endpoint: `http://release-gate-minio.${operation.retainedApplication.namespace}.svc.cluster.local:9000`,
    region: 'us-east-1',
    forcePathStyle: true,
    maxAttempts: 1,
    credentials: { accessKeyId: 'fixture-access', secretAccessKey: 'fixture-secret-password' },
  });
};
const stores = async (seed) => {
  const { Client } = require('pg'),
    client = new Client({ connectionString: pgUrl, connectionTimeoutMillis: 10000, query_timeout: 10000 });
  const { CreateBucketCommand, PutObjectCommand, GetObjectCommand } = require('@aws-sdk/client-s3');
  await client.connect();
  const storage = s3();
  try {
    if (seed) {
      await client.query('CREATE TABLE original_recording (id text PRIMARY KEY, status text NOT NULL)');
      await client.query("INSERT INTO original_recording VALUES ('original-execution','succeeded')");
      await storage.send(new CreateBucketCommand({ Bucket: 'fixture-recordings' }));
      await storage.send(
        new PutObjectCommand({
          Bucket: 'fixture-recordings',
          Key: 'original-execution',
          Body: 'complete original recording',
        }),
      );
    }
    assert.deepEqual((await client.query('SELECT id,status FROM original_recording')).rows, [
      { id: 'original-execution', status: 'succeeded' },
    ]);
    const object = await storage.send(
      new GetObjectCommand({ Bucket: 'fixture-recordings', Key: 'original-execution' }),
    );
    assert.equal(await object.Body.transformToString(), 'complete original recording');
    return { rows: 1, objects: 1, sha256: qualificationHash('complete original recording') };
  } finally {
    await client.end();
    storage.destroy();
  }
};
const k = (args, options = {}) =>
  runManagedGateCommand('kubectl', ['--kubeconfig', '/fixture/kubeconfig.json', ...args], {
    capture: true,
    maxOutputBytes: 1024 * 1024,
    timeoutMs: 180000,
    ...options,
  });
if (process.argv[2] === 'orphan-parent') {
  const { parent, child } = JSON.parse(await fs.readFile('/qualification/private/fixture-processes.json', 'utf8'));
  assert.equal(processStartTicks(await fs.readFile(`/proc/${parent.pid}/stat`, 'utf8')), parent.startTicks);
  process.kill(parent.pid, 'SIGKILL');
  assert.equal(processStartTicks(await fs.readFile(`/proc/${child.pid}/stat`, 'utf8')), child.startTicks);
  console.log(JSON.stringify({ parentKilled: true, detachedChildAlive: true }));
} else if (process.argv[2] === 'check') {
  console.log(JSON.stringify(await stores(false)));
} else if (process.argv[2] === 'setup') {
  await verifyActorSource('/app', packet.sourceSha);
  await state.arm(actor);
  const ns = await state.namespace({ create: true });
  if (packet.settings.registrySecret) {
    const secret = await api.json(
      'GET',
      `/api/v1/namespaces/${packet.settings.runnerNamespace}/secrets/${packet.settings.registrySecret.name}`,
    );
    assert.equal(secret.metadata.uid, packet.settings.registrySecret.uid);
    await api.json('POST', `/api/v1/namespaces/${ns.metadata.name}/secrets`, {
      apiVersion: 'v1',
      kind: 'Secret',
      metadata: { name: secret.metadata.name, namespace: ns.metadata.name },
      type: secret.type,
      data: secret.data,
    });
  }
  const secrets = {
    postgresPassword: 'fixture-postgres',
    objectStorageAccessKey: 'fixture-access',
    objectStorageSecretKey: 'fixture-secret-password',
    settingsEncryptionKey: Buffer.alloc(36, 7).toString('base64url'),
    rivetKey: 'fixture-auth-key',
  };
  await k(['-n', ns.metadata.name, 'create', '-f', '-'], { input: renderSecrets(ns.metadata.name, secrets) });
  const registry = packet.settings.registrySecret
    ? await api.json(
        'GET',
        `/api/v1/namespaces/${packet.settings.runnerNamespace}/secrets/${packet.settings.registrySecret.name}`,
      )
    : null;
  await api.json('POST', `/api/v1/namespaces/${ns.metadata.name}/secrets`, {
    apiVersion: 'v1',
    kind: 'Secret',
    metadata: { name: 'rivet-release-gate-registry', namespace: ns.metadata.name },
    type: 'kubernetes.io/dockerconfigjson',
    data: registry?.data ?? { '.dockerconfigjson': Buffer.from('{"auths":{}}').toString('base64') },
  });
  const objects = parseAllDocuments(renderDependencies(ns.metadata.name)).map((d) => d.toJS());
  for (const object of objects.filter((o) => o.kind === 'Deployment')) {
    const pod = object.spec.template.spec;
    delete pod.nodeSelector;
    delete pod.tolerations;
    pod.priorityClassName = 'actor-proof-stores';
    if (packet.settings.registrySecret) pod.imagePullSecrets = [{ name: packet.settings.registrySecret.name }];
    const pg = object.metadata.name === 'release-gate-postgres';
    pod.containers[0].image = pg ? packet.settings.postgresImage : packet.settings.objectStorageImage;
    pod.containers[0].resources = { requests: { cpu: '100m', memory: '128Mi' } };
    pod.volumes = [{ name: 'data', persistentVolumeClaim: { claimName: object.metadata.name } }];
    await k(['-n', ns.metadata.name, 'create', '-f', '-'], {
      input: JSON.stringify({
        apiVersion: 'v1',
        kind: 'PersistentVolumeClaim',
        metadata: { name: object.metadata.name, namespace: ns.metadata.name },
        spec: {
          accessModes: ['ReadWriteOnce'],
          storageClassName: 'standard',
          resources: { requests: { storage: '1Gi' } },
        },
      }),
    });
  }
  await k(['create', '-f', '-'], { input: JSON.stringify({ apiVersion: 'v1', kind: 'List', items: objects }) });
  for (const name of ['postgres', 'minio'])
    await k(['-n', ns.metadata.name, 'rollout', 'status', `deployment/release-gate-${name}`, '--timeout=120s']);
  await prepareActorRecoveryStores({
    state,
    postgresUrl: pgUrl,
    minioUrl: `http://release-gate-minio.${ns.metadata.name}.svc.cluster.local:9000`,
  });
  const identities = {};
  for (const suffix of ['postgres', 'object-storage', 'settings', 'auth']) {
    const name = `rivet-release-gate-${suffix}`;
    identities[name] = (await api.json('GET', `/api/v1/namespaces/${ns.metadata.name}/secrets/${name}`)).metadata.uid;
  }
  identities['rivet-release-gate-registry'] = (
    await api.json('GET', `/api/v1/namespaces/${ns.metadata.name}/secrets/rivet-release-gate-registry`)
  ).metadata.uid;
  await state.application.change((r) => {
    r.secrets = identities;
  });
  await captureStagingBootstrapOrigin(
    { state },
    {
      assertVolume: (pv) => {
        assert.equal(pv.metadata.annotations?.['pv.kubernetes.io/provisioned-by'], 'rancher.io/local-path');
        assert.ok(pv.spec.hostPath?.path.startsWith('/var/local-path-provisioner/'));
      },
    },
  );
  console.log(JSON.stringify({ namespace: ns.metadata.name, originalData: await stores(true) }));
} else if (process.argv[2] === 'install') {
  const startTicks = processStartTicks(await fs.readFile('/proc/self/stat', 'utf8'));
  await registerProviderWorker(state, actor, {
    id: 'original-held-install',
    pid: process.pid,
    startTicks,
    phase: 'prepare',
    closed: false,
  });
  const helper = spawn(process.execPath, ['-e', 'process.on("SIGTERM",()=>{});setInterval(()=>{},1000)'], {
    detached: true,
    stdio: 'ignore',
  });
  helper.unref();
  await fs.writeFile(
    '/qualification/private/fixture-processes.json',
    JSON.stringify({
      parent: { pid: process.pid, startTicks },
      child: { pid: helper.pid, startTicks: processStartTicks(await fs.readFile(`/proc/${helper.pid}/stat`, 'utf8')) },
    }),
  );
  await fs.mkdir('/qualification/private/fixture-chart/templates', { recursive: true });
  await fs.writeFile(
    '/qualification/private/fixture-chart/Chart.yaml',
    'apiVersion: v2\nname: controller-boundary\nversion: 0.0.1\n',
  );
  if (packet.workload)
    await fs.writeFile('/qualification/private/fixture-chart/templates/workload.json', JSON.stringify(packet.workload));
  let values = packet.values,
    chart = '/qualification/private/fixture-chart';
  const overlays = [];
  if (packet.case === 'idle') {
    const gate = new CiRetainedKindGate(
      {
        context: packet.settings.context,
        namespace: operation.retainedApplication.namespace,
        release: 'rivet-qualification',
        artifactsDir: '/qualification/private/install',
        images: operation.previous.images,
        previousManifest: operation.previous,
        candidateManifest: operation.candidate,
        managedWorkflowSchema: operation.previous.database.managedWorkflowSchema,
        runtimeQualificationPurpose: 'ordinary-upgrade',
        runtimeEdgeProfile: 'compact',
        runtimeAutoscalerPolicy: operation.policy,
        registry: { secretName: 'rivet-release-gate-registry' },
        imagePullPolicy: 'IfNotPresent',
        keepNamespace: true,
        deploymentTimeoutSeconds: 180,
      },
      'kubectl',
      'helm',
    );
    gate.namespaceUid = (await state.read()).record.namespaceUid;
    values = actorRecoveryApplicationValues(gate, operation.previous.images);
    chart = '/app/deploy/studio-server/helm';
    overlays.push('-f', `${chart}/overlays/managed-release-gate.yaml`);
  }
  await fs.writeFile('/qualification/private/fixture-values.json', JSON.stringify(values));
  const submitted = overlays.length ? await submittedHaReleaseValues(values, overlays[1]) : values;
  await state.change((r) => {
    r.testPhases = { prepare: { state: 'intent' } };
    r.helmWrites = [
      {
        label: 'original-install',
        manifestDigest: values.release.production.manifestDigest,
        valuesDigest: objectDigest(submitted),
        state: 'intent',
      },
    ];
  });
  await runManagedGateCommand(
    'helm',
    [
      '--kubeconfig',
      '/fixture/kubeconfig.json',
      '--kube-context',
      packet.settings.context,
      'install',
      'rivet-qualification',
      chart,
      '-n',
      operation.retainedApplication.namespace,
      ...overlays,
      '-f',
      '/qualification/private/fixture-values.json',
      '--wait',
      '--wait-for-jobs',
      '--timeout',
      '5m',
    ],
    { capture: true, maxOutputBytes: 1048576, timeoutMs: 300000 },
  );
  // Simulate the original reply being unavailable, without a second install.
  if (packet.case === 'idle') {
    console.error('Original install deployed; keeping the unacknowledged worker alive');
    await new Promise(() => {
      setInterval(() => {}, 1000);
    });
  }
} else throw Error('Unsupported fixture phase');
