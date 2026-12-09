import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createKubernetesTransport, KubernetesExecOutcomeUnknown } from './execution-autoscaler-kubernetes.mjs';
import { deploymentGoogleToken } from './private-cloud-evidence.mjs';
import { qualificationTimeouts, verifyQualificationDriver } from './runtime-qualification-driver.mjs';
import { verifyTemporaryActorExport } from './temporary-staging-actor.mjs';
import { assertStagingRecord, stagingRecordPath, ReusableStagingState } from './reusable-staging-state.mjs';
import { describeProviderPhaseReceipt } from './provider-phase-receipt.mjs';
import { observeProviderProgress, providerFailureObservation } from './provider-progress.mjs';
import { operationToolingSource } from './release-tooling.mjs';
import { pollStagingReadiness } from './staging-readiness-poll.mjs';
import { inspectQuarantineResources } from './staging-recovery-report.mjs';
import { preserveStagingProvenance } from './staging-data-provenance.mjs';
import { sealStagingRecoveryCheckpoint } from './staging-recovery-checkpoint.mjs';
import { classifyStagingActor, stagingActorLost } from './staging-actor-observation.mjs';
import { stagingCleanupStatus, stagingRecoveryDeadline } from './staging-recovery-contract.mjs';
import { finalizeStagingGlobalAdmission } from './staging-global-finalization.mjs';

const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
class ProviderPhaseFailed extends Error {
  constructor(phase) {
    super(`Provider ${phase} failed; inspect private diagnostics`);
    this.name = 'ProviderPhaseFailed';
  }
}
const ready = (pod) =>
  !pod.metadata.deletionTimestamp && pod.status?.conditions?.some((c) => c.type === 'Ready' && c.status === 'True');
export async function waitForStagingActor(label, check, timeoutMs = 600000) {
  return pollStagingReadiness(check, { timeoutMs, intervalMs: 2000, timeoutMessage: `Timed out waiting for ${label}` });
}

/** The coordinator uses refreshable, main-workflow-only Google credentials.
 * Its source/configuration stay outside the actor. The actor receives only its
 * in-cluster service-account paths, reviewed bundle and sanitized operation. */
export function coordinatorKubernetes(
  settings,
  { kubeconfig = process.env.KUBECONFIG, token = deploymentGoogleToken, WebSocketClass, configTimeoutMs = 30000 } = {},
) {
  assert.ok(Number.isSafeInteger(configTimeoutMs) && configTimeoutMs > 0 && configTimeoutMs <= 30000);
  const config = JSON.parse(
    execFileSync(
      process.env.RIVET_K8S_KUBECTL_BIN || 'kubectl',
      ['--kubeconfig', kubeconfig, '--context', settings.context, 'config', 'view', '--minify', '--raw', '-o', 'json'],
      { encoding: 'utf8', stdio: 'pipe', windowsHide: true, timeout: configTimeoutMs },
    ),
  );
  assert.equal(new URL(config.clusters[0].cluster.server).origin, new URL(settings.clusterServer).origin);
  const ca = config.clusters[0].cluster['certificate-authority-data'];
  WebSocketClass ??= createRequire(new URL('../../../../packages/studio-server-api/package.json', import.meta.url))(
    'ws',
  );
  const make = (timeoutMs, { signal } = {}) => {
    const client = createKubernetesTransport({
      origin: settings.clusterServer,
      token,
      ca: () => (ca ? Buffer.from(ca, 'base64') : undefined),
      WebSocketClass,
      timeoutMs,
      signal,
    });
    client.withTimeout = make;
    return client;
  };
  return make(30000);
}

export function stagingActorRole(name) {
  const crud = ['get', 'list', 'watch', 'create', 'update', 'patch', 'delete'];
  return {
    apiVersion: 'rbac.authorization.k8s.io/v1',
    kind: 'ClusterRole',
    metadata: { name },
    rules: [
      {
        apiGroups: [''],
        resources: [
          'namespaces',
          'pods',
          'pods/exec',
          'pods/log',
          'services',
          'endpoints',
          'secrets',
          'configmaps',
          'persistentvolumeclaims',
          'events',
          'serviceaccounts',
        ],
        verbs: crud,
      },
      { apiGroups: [''], resources: ['persistentvolumes'], verbs: ['get', 'list', 'watch'] },
      { apiGroups: [''], resources: ['pods/eviction'], verbs: ['create'] },
      { apiGroups: [''], resources: ['nodes'], verbs: ['get', 'list', 'watch'] },
      { apiGroups: ['networking.k8s.io'], resources: ['ingresses'], verbs: ['get', 'list'] },
      { apiGroups: ['networking.k8s.io'], resources: ['networkpolicies'], verbs: crud },
      {
        apiGroups: ['apps'],
        resources: ['statefulsets', 'statefulsets/scale', 'deployments', 'deployments/scale', 'replicasets'],
        verbs: crud,
      },
      { apiGroups: ['batch'], resources: ['jobs'], verbs: crud },
      { apiGroups: ['rbac.authorization.k8s.io'], resources: ['roles', 'rolebindings'], verbs: crud },
      { apiGroups: ['gateway.networking.k8s.io'], resources: ['gateways', 'httproutes'], verbs: crud },
      { apiGroups: ['networking.gke.io'], resources: ['healthcheckpolicies', 'gcpbackendpolicies'], verbs: crud },
      { apiGroups: ['autoscaling'], resources: ['horizontalpodautoscalers'], verbs: crud },
      { apiGroups: ['policy'], resources: ['poddisruptionbudgets'], verbs: crud },
      {
        apiGroups: ['storage.k8s.io'],
        resources: ['storageclasses', 'volumeattachments'],
        verbs: ['get', 'list', 'watch'],
      },
      { apiGroups: ['discovery.k8s.io'], resources: ['endpointslices'], verbs: ['get', 'list', 'watch'] },
      { apiGroups: ['metrics.k8s.io'], resources: ['nodes', 'pods'], verbs: ['get', 'list'] },
    ],
  };
}

export function stagingActorJob(operation, settings) {
  assert.match(operation.operationId, /^rivet-q-[1-9][0-9]*-[1-9][0-9]*$/);
  assert.match(settings.actorImage, /^[^\s@]+@sha256:[a-f0-9]{64}$/);
  const directory = `/qualification/private/${operation.operationId}`;
  return {
    apiVersion: 'batch/v1',
    kind: 'Job',
    metadata: { name: operation.operationId, namespace: settings.runnerNamespace },
    spec: {
      backoffLimit: 0,
      podReplacementPolicy: 'Failed',
      activeDeadlineSeconds:
        Math.ceil((Date.parse(operation.expiresAt) - Date.parse(operation.startedAt)) / 1000) + 3600,
      ttlSecondsAfterFinished: 300,
      template: {
        metadata: {
          labels: { 'rivet.dev/qualification-runner': 'true' },
          // This non-retrying Job must survive voluntary Autopilot scale-down.
          // Its existing active deadline still bounds test plus cleanup time.
          annotations: { 'cluster-autoscaler.kubernetes.io/safe-to-evict': 'false' },
        },
        spec: {
          serviceAccountName: 'rivet-qualification-actor',
          ...(settings.actorPlacement
            ? {
                nodeSelector: { [settings.actorPlacement.key]: settings.actorPlacement.value },
                tolerations: [
                  {
                    key: settings.actorPlacement.key,
                    operator: 'Equal',
                    value: settings.actorPlacement.value,
                    effect: 'NoSchedule',
                  },
                ],
              }
            : {}),
          restartPolicy: 'Never',
          terminationGracePeriodSeconds: 120,
          securityContext: { runAsUser: 10001, runAsGroup: 10001, fsGroup: 10001 },
          containers: [
            {
              name: 'actor',
              image: settings.actorImage,
              command: ['node', '-e', 'setInterval(()=>{},1000)'],
              workingDir: '/app',
              env: [
                { name: 'RIVET_QUALIFICATION_SOURCE_ROOT', value: '/app' },
                { name: 'KUBECONFIG', value: `${directory}/kubeconfig.json` },
                ...['NAME', 'UID'].map((key) => ({
                  name: `POD_${key}`,
                  valueFrom: { fieldRef: { fieldPath: `metadata.${key.toLowerCase()}` } },
                })),
              ],
              resources: {
                requests: { cpu: '1', memory: '2Gi', 'ephemeral-storage': '2Gi' },
                limits: { memory: '4Gi', 'ephemeral-storage': '4Gi' },
              },
              securityContext: { allowPrivilegeEscalation: false, capabilities: { drop: ['ALL'] } },
              volumeMounts: [
                { name: 'private', mountPath: '/qualification/private' },
                { name: 'tmp', mountPath: '/tmp' },
              ],
            },
          ],
          volumes: [
            { name: 'private', emptyDir: {} },
            { name: 'tmp', emptyDir: {} },
          ],
        },
      },
    },
  };
}

export async function prepareStagingActor(
  operation,
  {
    api,
    settings,
    bundle,
    digest,
    privateDirectory,
    predecessorChart,
    wait = waitForStagingActor,
    persist = async () => {},
    publishCheckpoint,
    actorWatchIntervalMs = 5000,
    progressIntervalMs = 30000,
    stallAfterMs = 120000,
    onProgress = (status) => console.log(`[qualification] ${JSON.stringify(status)}`),
  },
) {
  assert.ok(Number.isSafeInteger(actorWatchIntervalMs) && actorWatchIntervalMs > 0 && actorWatchIntervalMs <= 30000);
  assert.ok([progressIntervalMs, stallAfterMs].every((ms) => Number.isSafeInteger(ms) && ms > 0));
  const timeoutFor = qualificationTimeouts();
  await verifyQualificationDriver(bundle, digest);
  const system = await api.json('GET', '/api/v1/namespaces/kube-system');
  assert.equal(system.metadata.uid, settings.clusterUid);
  const collection = `/apis/batch/v1/namespaces/${settings.runnerNamespace}/jobs`;
  assert.equal(
    await api.json('GET', `${collection}/${operation.operationId}`),
    null,
    'An actor attempt is never replayed',
  );
  await fs.writeFile(
    path.join(privateDirectory, 'actor-create-intent.json'),
    JSON.stringify(stagingActorJob(operation, settings)),
    { flag: 'wx', mode: 0o600 },
  );
  await persist();
  const job = await api.json('POST', collection, stagingActorJob(operation, settings));
  await fs.writeFile(path.join(privateDirectory, 'actor-job.json'), JSON.stringify(job.metadata), {
    flag: 'wx',
    mode: 0o600,
  });
  await persist();
  const observationApi = (remaining) =>
    remaining && api.withTimeout ? api.withTimeout(Math.min(30000, remaining())) : api;
  const pod = await wait('exact staging actor Ready', async (remaining) => {
    const pods = await observationApi(remaining).json(
      'GET',
      `/api/v1/namespaces/${settings.runnerNamespace}/pods?labelSelector=${encodeURIComponent(`job-name=${operation.operationId}`)}`,
    );
    assert.ok(pods.items.length <= 1, 'The actor Job must not retry');
    const p = pods.items[0];
    if (!p) return false;
    assert.ok(p.metadata.ownerReferences?.some((r) => r.uid === job.metadata.uid));
    assert.ok(!['Failed', 'Succeeded'].includes(p.status?.phase), 'Actor ended before qualification');
    return ready(p) && p;
  });
  const actorPath = `/api/v1/namespaces/${settings.runnerNamespace}/pods/${pod.metadata.name}`;
  await fs.writeFile(
    path.join(privateDirectory, 'actor-identity.json'),
    JSON.stringify({ job: job.metadata, pod: pod.metadata }),
    { flag: 'wx', mode: 0o600 },
  );
  await persist();
  let actorLossEvidence;
  async function rpc(command, payload, timeoutMs = 600000, observeCompletion, finishDiagnostics) {
    const deadline = performance.now() + timeoutMs;
    const identityApi = api.withTimeout ? api.withTimeout(Math.min(30000, timeoutMs)) : api;
    assert.equal((await identityApi.json('GET', actorPath))?.metadata.uid, pod.metadata.uid, 'Actor was replaced');
    if (performance.now() >= deadline) throw Error('Provider exec deadline exceeded before dispatch');
    const remaining = () => Math.max(1, Math.ceil(deadline - performance.now()));
    const stderr = [];
    const signal = new AbortController();
    let size = 0,
      finished = false,
      checking,
      actorLoss,
      failure;
    const completion = observeCompletion && Promise.withResolvers();
    const timer =
      completion &&
      setTimeout(() => {
        completion.reject(
          new KubernetesExecOutcomeUnknown('Provider receipt deadline exceeded; command outcome is unknown.'),
        );
        signal.abort();
      }, remaining());
    const monitor = setInterval(() => {
      if (checking || finished) return;
      checking = api
        .json('GET', actorPath)
        .then(async (current) => {
          const observation = classifyStagingActor(current, { uid: pod.metadata.uid });
          if (!finished && stagingActorLost(observation)) {
            actorLoss = observation.state;
            completion?.reject(
              new KubernetesExecOutcomeUnknown(`Actor observation aborted: ${actorLoss}; command outcome is unknown.`),
            );
            signal.abort();
            return;
          }
          if (!finished && observation.state === 'running' && observeCompletion) {
            const outcome = await observeCompletion(deadline);
            if (!finished && outcome?.state === 'succeeded') {
              completion.resolve(outcome.result);
              // Abort only the transport. No process signal or phase replay.
              signal.abort();
            }
          }
        })
        .catch((error) => {
          if (!finished) {
            if (!(error instanceof ProviderPhaseFailed))
              actorLoss = 'Actor liveness or phase receipt could not be confirmed';
            completion?.reject(error);
            signal.abort();
          }
        })
        .finally(() => {
          checking = undefined;
        });
    }, actorWatchIntervalMs);
    monitor.unref();
    try {
      const client = api.withTimeout ? api.withTimeout(remaining()) : api;
      const executing = client
        .exec(`${actorPath}/exec`, command, {
          container: 'actor',
          stdin: Buffer.from(JSON.stringify(payload)),
          signal: signal.signal,
          maxOutputBytes: 32 * 1024 * 1024,
          onStderr: (part) => {
            if ((size += part.length) <= 1024 * 1024) stderr.push(part);
          },
        })
        .then(JSON.parse)
        .catch(async (error) => {
          if (!observeCompletion || signal.signal.aborted) throw error;
          const current = await api.json('GET', actorPath);
          assert.ok(
            current?.metadata.uid === pod.metadata.uid &&
              !stagingActorLost(classifyStagingActor(current, { uid: pod.metadata.uid })),
            'Original actor is unavailable',
          );
          if (!ready(current) && error instanceof KubernetesExecOutcomeUnknown) return completion.promise;
          const outcome = await observeCompletion(deadline);
          if (outcome?.state === 'succeeded') return outcome.result;
          // A disconnected exec is not evidence that its registered worker
          // stopped. Observe its durable outcome within the original deadline.
          if (outcome?.state === 'pending' && error instanceof KubernetesExecOutcomeUnknown) return completion.promise;
          throw error;
        });
      const result = await (completion ? Promise.race([executing, completion.promise]) : executing);
      if (observeCompletion) onProgress({ phase: command.at(-1), state: 'command-completed' });
      return result;
    } catch (error) {
      failure = error;
      if (observeCompletion)
        onProgress({ phase: command.at(-1), state: 'failed', diagnostic: 'private-state-snapshot' });
      throw error;
    } finally {
      finished = true;
      clearTimeout(timer);
      clearInterval(monitor);
      try {
        await checking;
        await finishDiagnostics?.();
        if (actorLoss) {
          let observation = { state: actorLoss, actorUid: pod.metadata.uid, eventsIncomplete: true };
          try {
            const client = api.withTimeout ? api.withTimeout(5000) : api;
            const current = await client.json('GET', actorPath);
            const events = await client.json(
              'GET',
              `/api/v1/namespaces/${settings.runnerNamespace}/events?fieldSelector=${encodeURIComponent('involvedObject.uid=' + pod.metadata.uid)}&limit=64`,
            );
            observation = {
              ...classifyStagingActor(current, { uid: pod.metadata.uid }, events.items),
              eventsIncomplete: !!events.metadata?.continue,
              requestedResources: current?.spec?.containers?.map((c) => ({ name: c.name, resources: c.resources })),
              node: current?.spec?.nodeName,
            };
          } catch {
            /* Preserve the first failure even if Events have expired. */
          }
          actorLossEvidence = observation;
          await fs.writeFile(
            path.join(privateDirectory, `actor-loss-${Date.now()}-${randomUUID()}.json`),
            JSON.stringify({
              expectedPodUid: pod.metadata.uid,
              reason: actorLoss,
              observation,
              outcome: 'unknown-no-replay',
            }),
            { flag: 'wx', mode: 0o600 },
          );
        }
        await fs.writeFile(
          path.join(privateDirectory, `actor-${Date.now()}-${randomUUID()}.log`),
          Buffer.concat(stderr),
          { flag: 'wx', mode: 0o600 },
        );
        await persist();
      } catch (error) {
        if (failure) throw new AggregateError([failure, error], 'Remote command and private evidence handling failed');
        throw error;
      }
    }
  }
  const actorFile = '/app/deploy/studio-server/scripts/qualification/temporary-actor.mjs';
  const version = await api.json('GET', '/version');
  const preflight = await rpc(['node', actorFile, 'preflight'], {
    sourceRoot: '/app',
    sourceSha: operationToolingSource(operation),
    kubernetesVersion: version.gitVersion,
  });
  assert.equal(preflight.sourceSha, operationToolingSource(operation));
  assert.equal(preflight.offlineFixturePassed, true);
  const files = {};
  for (const name of await fs.readdir(bundle)) {
    const bytes = await fs.readFile(path.join(bundle, name));
    files[name] = { bytes: bytes.toString('base64'), hash: hash(bytes) };
  }
  if (predecessorChart) {
    const bytes = Buffer.from(JSON.stringify(predecessorChart));
    assert.ok(bytes.length <= 1024 * 1024, 'Predecessor chart packet exceeds transfer bounds');
    files['predecessor-chart.json'] = { bytes: bytes.toString('base64'), hash: hash(bytes) };
  }
  const kubeconfig = {
    apiVersion: 'v1',
    kind: 'Config',
    clusters: [
      {
        name: 'staging',
        cluster: {
          server: settings.inClusterServer,
          'certificate-authority': '/var/run/secrets/kubernetes.io/serviceaccount/ca.crt',
        },
      },
    ],
    users: [{ name: 'actor', user: { tokenFile: '/var/run/secrets/kubernetes.io/serviceaccount/token' } }],
    contexts: [{ name: settings.context, context: { cluster: 'staging', user: 'actor' } }],
    'current-context': settings.context,
  };
  const bytes = Buffer.from(JSON.stringify(kubeconfig));
  files['kubeconfig.json'] = { bytes: bytes.toString('base64'), hash: hash(bytes) };
  const installed = await rpc(['node', actorFile, 'install'], { operationId: operation.operationId, files });
  assert.equal(installed.installed, true);
  assert.deepEqual(
    installed.files,
    Object.fromEntries(Object.entries(files).map(([name, value]) => [name, value.hash])),
  );
  const issued = new Set();
  let registryUid;
  async function snapshot(phase, { status, record, worker }) {
    const client = api.withTimeout ? api.withTimeout(10000) : api;
    const diagnostic = {
      protocol: 1,
      phase,
      observedAt: new Date().toISOString(),
      status,
      actorUid: pod.metadata.uid,
      registryUid,
      registry: record && { phase: record.phase, closed: record.closed, testPhase: record.testPhases?.[phase] },
      worker,
      namespaceUid: record?.namespaceUid,
    };
    // Re-read both sides when capturing a failure; the last successful monitor
    // observation alone may predate a lost actor or replaced operation record.
    const reads = await Promise.allSettled([
      client.json('GET', actorPath),
      registryUid ? client.json('GET', stagingRecordPath(settings, operation.operationId)) : Promise.resolve(null),
    ]);
    diagnostic.actor =
      reads[0].status === 'fulfilled'
        ? { actualUid: reads[0].value?.metadata.uid, ready: !!reads[0].value && ready(reads[0].value) }
        : { read: 'unconfirmed' };
    let snapshotFailure;
    if (registryUid) {
      try {
        assert.equal(reads[1].status, 'fulfilled');
        assert.equal(reads[1].value?.metadata.uid, registryUid);
        record = assertStagingRecord(reads[1].value, operation, settings);
        assert.deepEqual(record.actor, {
          namespace: settings.runnerNamespace,
          name: pod.metadata.name,
          uid: pod.metadata.uid,
        });
        diagnostic.registry = { phase: record.phase, closed: record.closed, testPhase: record.testPhases?.[phase] };
        const workers = record.workers.filter((w) => w.phase === phase);
        diagnostic.worker = workers.length === 1 ? workers[0] : undefined;
        diagnostic.namespaceUid = record.namespaceUid;
        // The command or progress read may have failed before reporting this worker.
        // Reuse this verified snapshot; no additional reads or phase replay.
        if (
          status.diagnostic === 'phase-failed' &&
          diagnostic.actor.actualUid === pod.metadata.uid &&
          diagnostic.worker?.id &&
          (!worker || worker.id === diagnostic.worker.id) &&
          !providerFailureObservation(worker)
        ) {
          snapshotFailure = providerFailureObservation(diagnostic.worker);
        }
      } catch {
        diagnostic.registryRead = 'unconfirmed';
        record = undefined;
      }
    }
    if (snapshotFailure) onProgress({ phase, state: 'failed', firstFailure: snapshotFailure });
    if (record?.namespaceUid) {
      // The namespace UID must still match before inspecting fixture workloads.
      // Never read Secrets or Pod environment/command contents for diagnostics.
      const namespacePath = `/api/v1/namespaces/${record.namespace}`;
      try {
        const current = await client.json('GET', namespacePath);
        assert.equal(current?.metadata.uid, record.namespaceUid, 'Diagnostic namespace identity changed');
        const pods = await client.json('GET', `${namespacePath}/pods`);
        diagnostic.pods = pods.items.map((p) => ({
          name: p.metadata.name,
          uid: p.metadata.uid,
          deleting: !!p.metadata.deletionTimestamp,
          phase: p.status?.phase,
          conditions: p.status?.conditions,
          containers: p.status?.containerStatuses,
        }));
      } catch {
        diagnostic.workloadRead = 'unconfirmed';
      }
    }
    await fs.writeFile(
      path.join(privateDirectory, `phase-${phase}-diagnostic-${randomUUID()}.json`),
      JSON.stringify(diagnostic),
      {
        flag: 'wx',
        mode: 0o600,
      },
    );
    // Existing RPC-finally persistence uploads the private snapshot. Diagnostic
    // collection does not add an upload wait to a running command's monitor.
  }
  const phaseCompletion = async (phase, deadline, report) => {
    if (!registryUid) return;
    const object = await api.json('GET', stagingRecordPath(settings, operation.operationId));
    assert.equal(object?.metadata.uid, registryUid, 'Operation registry was replaced');
    const record = assertStagingRecord(object, operation, settings);
    assert.deepEqual(record.actor, {
      namespace: settings.runnerNamespace,
      name: pod.metadata.name,
      uid: pod.metadata.uid,
    });
    const workers = record.workers.filter((w) => w.phase === phase);
    assert.ok(workers.length <= 1, 'Ambiguous phase worker');
    const worker = workers[0];
    const checkpoint = record.recoveryCheckpoints?.['staging-data-baseline.json'];
    if (checkpoint && !checkpoint.generation) {
      assert.equal(typeof publishCheckpoint, 'function', 'Recovery checkpoint publisher is unavailable');
      const payload = { operationId: operation.operationId, operation, actorUid: pod.metadata.uid, checkpoint };
      await sealStagingRecoveryCheckpoint(checkpoint, {
        operation,
        registryUid,
        actorUid: pod.metadata.uid,
        read: async () =>
          Buffer.from(
            (
              await rpc(
                ['node', actorFile, 'checkpoint'],
                payload,
                Math.max(1, Math.min(15000, deadline - performance.now())),
              )
            ).bytes,
            'base64',
          ),
        publish: publishCheckpoint,
        acknowledge: (_value, generation) =>
          rpc(
            ['node', actorFile, 'checkpoint-ack'],
            { ...payload, generation },
            Math.max(1, Math.min(15000, deadline - performance.now())),
          ),
      });
    }
    await report({ record, worker });
    if (worker?.failed) throw new ProviderPhaseFailed(phase);
    if (phase !== 'verifyCleanup') {
      if (!worker?.closed) return worker && { state: 'pending' };
      assert.ok(worker.receipt, 'Closed phase has no successful receipt; command outcome is unknown');
      if (!['settle', 'cleanup'].includes(phase)) assert.ok(!record.closed, 'Qualification admission closed');
      let result;
      for (let attempt = 0; ; attempt++) {
        try {
          result = await rpc(
            ['node', actorFile, 'receipt'],
            {
              operationId: operation.operationId,
              actorUid: pod.metadata.uid,
              phase,
              workerId: worker.id,
              receipt: worker.receipt,
            },
            Math.max(1, Math.min(15000, deadline - performance.now())),
          );
          break;
        } catch (error) {
          // Only this immutable read can retry, once, within the same deadline.
          if (!(error instanceof KubernetesExecOutcomeUnknown) || attempt > 0 || performance.now() >= deadline)
            throw error;
        }
      }
      assert.deepEqual(
        describeProviderPhaseReceipt(Buffer.from(JSON.stringify(result))),
        worker.receipt,
        'Recovered phase receipt changed',
      );
      for (const key of ['operationId', 'inputHash', 'projectId', 'projectNumber'])
        assert.equal(result[key], operation[key]);
      assert.equal(result.protocol, 1);
      return { state: 'succeeded', result };
    }
    if (!record.cleanupReceipt) {
      assert.ok(!worker?.closed, 'Closed cleanup worker has no successful receipt; command outcome is unknown');
      return worker && { state: 'pending' };
    }
    const { workerId, result } = record.cleanupReceipt;
    assert.ok(record.closed && record.phase === 'cleaned' && record.cleanupVerified);
    assert.ok(record.workers.length > 0 && record.workers.every((w) => w.closed), 'Cleanup still has active writers');
    assert.ok(
      record.workers.some((w) => w.id === workerId && w.phase === 'verifyCleanup'),
      'Cleanup worker changed',
    );
    for (const key of ['operationId', 'inputHash', 'projectId', 'projectNumber'])
      assert.equal(result[key], operation[key]);
    assert.equal(result.protocol, 1);
    return { state: 'succeeded', result };
  };
  let recovered;
  const recoveryPhaseResult = (phase, result) => ({
    ...result,
    independentRecovery: true,
    ...(phase === 'settle'
      ? { writersStopped: true, acceptedWorkSettled: true, inventoryComplete: true, inventory: [] }
      : phase === 'cleanup'
        ? { deletionDispatched: false }
        : {}),
  });
  async function independentRecovery() {
    if (recovered) return recovered;
    if (!operation.recovery || !registryUid) return;
    const observation = classifyStagingActor(await api.json('GET', actorPath), { uid: pod.metadata.uid });
    if (!stagingActorLost(observation)) return;
    const end = Math.min(Date.now() + operation.recovery.maxRecoveryMs, Date.parse(operation.recovery.cleanupDeadline));
    recovered = await wait(
      'independent actor-loss recovery',
      async (remaining) => {
        const client = observationApi(remaining);
        const object = await client.json('GET', stagingRecordPath(settings, operation.operationId));
        assert.equal(object?.metadata.uid, registryUid);
        const record = assertStagingRecord(object, operation, settings);
        if (record.recovery)
          assert.ok(
            Date.now() < stagingRecoveryDeadline(operation, record.recovery),
            'Independent recovery deadline expired',
          );
        assert.ok(!record.recovery?.hold, 'Independent recovery is held; inspect the original registry');
        const status = stagingCleanupStatus(record);
        if (!status.handoffComplete) return false;
        assert.ok(record.recoveryReceipt && record.writerStopped, 'Independent handoff has no bound receipt');
        return record.recoveryReceipt.result;
      },
      Math.max(1, end - Date.now()),
    );
    return recovered;
  }
  const driver = Object.fromEntries(
    ['armExpiry', 'prepare', 'upgrade', 'autoscaling', 'settle', 'cleanup', 'verifyCleanup'].map((phase) => [
      phase,
      async (_operation, { qualificationPassed } = {}) => {
        assert.ok(!issued.has(phase), 'Never replay a remote phase');
        issued.add(phase);
        if (['settle', 'cleanup', 'verifyCleanup'].includes(phase)) {
          const recovery = await independentRecovery();
          if (recovery) return recoveryPhaseResult(phase, recovery);
        }
        await fs.writeFile(
          path.join(privateDirectory, `actor-${phase}-intent.json`),
          JSON.stringify({ phase, uid: pod.metadata.uid }),
          { flag: 'wx', mode: 0o600 },
        );
        await persist();
        const timeoutMs = timeoutFor(operation, phase);
        let lastObservation;
        const report = observeProviderProgress({
          phase,
          deadlineAt: Date.now() + timeoutMs,
          log: onProgress,
          intervalMs: progressIntervalMs,
          stallAfterMs,
          snapshot: (observation) => snapshot(phase, observation),
        });
        await report();
        try {
          const result = await rpc(
            ['node', `/qualification/private/${operation.operationId}/provider.mjs`, phase],
            {
              operation,
              privateDirectory: `/qualification/private/${operation.operationId}/results`,
              ...(phase === 'cleanup' ? { qualificationPassed } : {}),
            },
            timeoutMs,
            phase === 'armExpiry'
              ? undefined
              : (deadline) =>
                  phaseCompletion(phase, deadline, async (observation) => {
                    lastObservation = observation;
                    await report(observation);
                  }),
            report.flush,
          );
          if (phase === 'armExpiry') {
            assert.ok(typeof result.identity === 'string' && result.identity);
            registryUid = result.identity;
            onProgress({ phase, state: 'command-completed' });
          }
          await fs.writeFile(path.join(privateDirectory, `${phase}-receipt.json`), JSON.stringify(result), {
            flag: 'wx',
            mode: 0o600,
          });
          await persist();
          return result;
        } catch (error) {
          if (['settle', 'cleanup', 'verifyCleanup'].includes(phase)) {
            const recovery = await independentRecovery();
            if (recovery) return recoveryPhaseResult(phase, recovery);
          }
          onProgress({ phase, state: 'failed', diagnostic: 'private-state-snapshot' });
          try {
            await snapshot(phase, { ...lastObservation, status: { phase, diagnostic: 'phase-failed' } });
            await persist();
          } catch {
            onProgress({ phase, state: 'failed', diagnostic: 'snapshot-incomplete' });
          }
          throw error;
        }
      },
    ]),
  );
  let closing;
  return {
    driver,
    async finalizeAdmission(cloud, ownerBytes) {
      if (!operation.recovery) return false;
      const state = new ReusableStagingState(api, settings, operation);
      await finalizeStagingGlobalAdmission(state, cloud, ownerBytes);
      return true;
    },
    async observeRecovery() {
      if (!registryUid) return {};
      const deadline = performance.now() + 5000;
      const get = (resource) => {
        const remaining = Math.floor(deadline - performance.now());
        assert.ok(remaining > 0, 'Recovery observation expired');
        return api.withTimeout(remaining).json('GET', resource);
      };
      const object = await get(stagingRecordPath(settings, operation.operationId));
      assert.equal(object?.metadata.uid, registryUid);
      const record = assertStagingRecord(object, operation, settings);
      assert.deepEqual(record.actor, {
        namespace: settings.runnerNamespace,
        name: pod.metadata.name,
        uid: pod.metadata.uid,
      });
      if (!record.namespaceUid) return { record, actorObservation: actorLossEvidence };
      const exactNamespace = async () => {
        const ns = await get('/api/v1/namespaces/' + record.namespace);
        assert.equal(ns?.metadata.uid, record.namespaceUid);
        assert.ok(!ns.metadata.deletionTimestamp);
      };
      try {
        await exactNamespace();
        const resources = await inspectQuarantineResources(get, record.namespace);
        await exactNamespace();
        return { record, resources, actorObservation: actorLossEvidence };
      } catch {
        // The operation journal is still useful. Never substitute a partial or foreign inventory.
        return { record, actorObservation: actorLossEvidence };
      }
    },
    close({ cleanupVerified }) {
      if (!cleanupVerified) return; // Independent expiry cleanup owns an uncertain writer.
      return (closing ??= (async () => {
        if (recovered) {
          const record = assertStagingRecord(
            await api.json('GET', stagingRecordPath(settings, operation.operationId)),
            operation,
            settings,
          );
          assert.ok(
            stagingCleanupStatus(record).handoffComplete && (record.actorJobStopIntent || record.actorJobAbsent),
          );
          assert.equal(
            await api.json('GET', `${collection}/${operation.operationId}`),
            null,
            'Original actor Job still exists',
          );
          await fs.writeFile(
            path.join(privateDirectory, 'actor-export-unavailable.json'),
            JSON.stringify({
              reason: 'original-actor-retired',
              recoveryReceiptHash: hash(Buffer.from(JSON.stringify(record.recoveryReceipt))),
            }),
            { flag: 'wx', mode: 0o600 },
          );
          await persist();
          return;
        }
        let failure;
        try {
          const exported = verifyTemporaryActorExport(
            await rpc(
              ['node', actorFile, 'export'],
              { operationId: operation.operationId },
              Math.min(600000, timeoutFor(operation, 'export')),
            ),
          );
          await fs.writeFile(path.join(privateDirectory, 'actor-export.json'), JSON.stringify(exported), {
            flag: 'wx',
            mode: 0o600,
          });
          if (registryUid) {
            const object = await api.json('GET', stagingRecordPath(settings, operation.operationId));
            assert.equal(object?.metadata.uid, registryUid);
            await preserveStagingProvenance(
              exported,
              assertStagingRecord(object, operation, settings),
              privateDirectory,
            );
          }
          await persist();
        } catch (error) {
          failure = error;
        }
        // Cleanup already proved writer absence. Failed diagnostics must not
        // retain the paid actor, but still prevent qualification publication.
        try {
          const current = await api.json('GET', `${collection}/${operation.operationId}`);
          assert.equal(current?.metadata.uid, job.metadata.uid);
          await api.json('DELETE', `${collection}/${operation.operationId}`, {
            apiVersion: 'v1',
            kind: 'DeleteOptions',
            propagationPolicy: 'Foreground',
            preconditions: { uid: job.metadata.uid },
          });
          await wait('actor removal', async (remaining) => !(await observationApi(remaining).json('GET', actorPath)));
        } catch (error) {
          if (failure) throw new AggregateError([failure, error], 'Actor diagnostics and removal both failed');
          throw error;
        }
        if (failure) throw failure;
      })());
    },
  };
}
