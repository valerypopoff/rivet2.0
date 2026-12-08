import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { qualificationHash } from './runtime-qualification-execution.mjs';
import { overlapQualificationProfile } from './qualification-overlap-profile.mjs';
import { assertRequestContinuityProfile } from './request-continuity.mjs';
import { observeStagingJanitor } from './staging-janitor-health.mjs';
import { sizingRequests } from './resource-sizing.mjs';
import { executionProfile } from './execution-profile.mjs';
import { retainedApplicationSettings, RetainedStagingApplication } from './retained-staging-application.mjs';
import { assertStagingTarget } from './staging-target-identity.mjs';
import { sharedStaging, namespaceAccessBindings } from './shared-staging-access.mjs';
import { verifyStagingIsolation } from './staging-isolation-policy.mjs';
import { stagingWriterNode, proveStagingWriterExit, stagingWriterPath } from './staging-actor-observation.mjs';
import {
  stagingRecoveryAdmission,
  stagingRecoveryDeadline,
  stagingWriterStopped,
  STAGING_RECOVERY_CONTRACT,
} from './staging-recovery-contract.mjs';

export const stagingOwner = 'rivet.dev/qualification-operation';
export const stagingRegistry = 'rivet.dev/qualification-registry';
export const stagingInput = 'rivet.dev/qualification-input';
const dns = (value) => {
  assert.match(value, /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/);
  return value;
};
export function reusableStagingSettings(value) {
  const settings = stagingSettingsShape(value);
  assertStagingTarget(settings);
  return settings;
}

/** Pure shape validation before credential reads; this does not authorize a target. */
export function stagingSettingsShape(value) {
  if (value.actorPlacement !== undefined) {
    assert.deepEqual(Object.keys(value.actorPlacement).sort(), ['key', 'value']);
    assert.equal(value.actorPlacement.key, 'rivet.dev/qualification-control');
    dns(value.actorPlacement.value);
  }
  if (value.recoveryContract !== undefined) {
    assert.ok(
      value.retainedApplication && !value.sizingRequests && !value.developerOverlapProfile,
      'Unsupported independent recovery scope',
    );
    assert.equal(value.recoveryContract, STAGING_RECOVERY_CONTRACT, 'Unsupported staging recovery installation');
    assert.match(value.evidenceBucket, /^[a-z0-9][a-z0-9._-]{1,220}[a-z0-9]$/);
  }
  if (value.executionProfile) {
    value = { ...value, executionProfile: executionProfile(value.executionProfile, { staging: true }) };
    assert.ok(
      value.retainedApplication && !value.sizingRequests && !value.developerOverlapProfile,
      'Separate execution profiles require the retained focused rollout',
    );
  }
  if (value.executionPoolsEnabled !== undefined) assert.equal(typeof value.executionPoolsEnabled, 'boolean');
  if (value.executionPoolsEnabled) {
    assert.equal(value.qualificationSuite, 'focused', 'Paired execution supports the ordinary focused suite');
    assert.ok(!value.sizingRequests && !value.developerOverlapProfile);
  }
  if (value.retainedApplication) {
    value = { ...value, retainedApplication: retainedApplicationSettings(value.retainedApplication) };
    assert.equal(value.qualificationSuite, 'focused', 'Retained application supports the ordinary focused suite');
    assert.ok(value.hostname && !value.sizingRequests && !value.developerOverlapProfile);
  }
  if (value.sizingRequests) {
    sizingRequests(value.sizingRequests);
    assert.ok(
      !value.requestContinuityProfile && !value.developerOverlapProfile,
      'Sizing cannot adopt shutdown or topology profiles',
    );
  }
  assert.ok(
    value.qualificationSuite === undefined || ['focused', 'full'].includes(value.qualificationSuite),
    'Unknown qualification suite',
  );
  assert.match(value.region, /^[a-z]+-[a-z]+[0-9]+$/, 'Staging requires the actual regional Compute scope');
  if (value.requestContinuityProfile) {
    assertRequestContinuityProfile(value.requestContinuityProfile);
  }
  if (value.developerOverlapProfile) overlapQualificationProfile(value.developerOverlapProfile);
  assert.equal(value.protocol, 1);
  assert.equal(value.mode, 'reusable-cluster');
  assert.match(value.projectId, /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/);
  assert.match(value.projectNumber, /^[1-9][0-9]+$/);
  for (const key of ['clusterUid', 'gatewayUid']) assert.ok(typeof value[key] === 'string' && value[key]);
  assert.ok(typeof value.context === 'string' && value.context && !/[\r\n\0]/.test(value.context));
  for (const key of ['controlNamespace', 'gatewayNamespace', 'gatewayName', 'runnerNamespace', 'storageClassName'])
    dns(value[key]);
  assert.ok(!['default', 'kube-system', value.controlNamespace].includes(value.runnerNamespace));
  const origin = new URL(value.clusterServer);
  assert.equal(origin.protocol, 'https:');
  assert.equal(origin.origin + '/', origin.href);
  if (value.inClusterServer) {
    const internal = new URL(value.inClusterServer);
    assert.equal(internal.protocol, 'https:');
    assert.equal(isIP(internal.hostname), 4);
    assert.equal(internal.href, internal.origin + '/');
    assert.ok(value.kubernetesServiceUid);
  }
  assert.match(value.domain, /^[a-z0-9][a-z0-9.-]+\.[a-z]{2,}$/);
  assert.ok(!value.domain.includes('litnet.com'), 'Production DNS is excluded');
  if (value.hostname) {
    assert.match(value.hostname, /^[a-z0-9][a-z0-9.-]+\.[a-z]{2,}$/);
    assert.ok(value.hostname.endsWith(`.${value.domain}`), 'Fixed staging hostname must remain under its domain');
  }
  for (const image of [value.postgresImage, value.objectStorageImage])
    assert.match(image, /^[^\s@]+@sha256:[a-f0-9]{64}$/);
  for (const secret of [value.registrySecret, value.janitorRegistrySecret].filter(Boolean)) {
    dns(secret.name);
    assert.ok(typeof secret.uid === 'string' && secret.uid);
  }
  for (const field of ['trustedClients', 'trustedForwardingProxies']) {
    const minimum = field === 'trustedForwardingProxies' ? 2 : 1;
    assert.ok(
      Array.isArray(value[field]) && value[field].length >= minimum && value[field].length <= 100,
      `Staging ${field} must be explicit`,
    );
    assert.equal(new Set(value[field]).size, value[field].length, `Duplicate staging ${field}`);
    for (const client of value[field]) {
      assert.equal(typeof client, 'string', `Invalid staging ${field} address`);
      const [ip, bits, extra] = client.split('/');
      const family = isIP(ip);
      assert.ok(family && !extra, `Invalid staging ${field} address`);
      if (bits !== undefined)
        assert.ok(
          /^\d+$/.test(bits) && Number(bits) > 0 && Number(bits) <= (family === 4 ? 32 : 128),
          `Invalid staging ${field} prefix`,
        );
    }
  }
  return Object.freeze(structuredClone(value));
}
export const stagingHostname = (settings, operation) =>
  settings.hostname ?? `${operation.operationId}.${settings.domain}`;
const namespacePath = (name) => `/api/v1/namespaces/${encodeURIComponent(name)}`;
export const stagingRecordPath = (settings, id) => `${namespacePath(settings.controlNamespace)}/configmaps/${id}`;
export function assertStagingRecord(object, operation, settings) {
  assert.ok(object?.metadata.uid && object.metadata.resourceVersion);
  assert.equal(object.metadata.namespace, settings.controlNamespace);
  assert.equal(object.metadata.labels?.[stagingOwner], operation.operationId);
  const record = JSON.parse(object.data.record);
  const { inputHash, ...input } = record.operation;
  assert.equal(qualificationHash(input), inputHash);
  assert.equal(
    record.namespace,
    record.retainedApplication ? operation.retainedApplication.namespace : `rivet-staging-${operation.operationId}`,
  );
  assert.equal(record.release, 'rivet-qualification');
  assert.equal(record.protocol, 1);
  assert.equal(record.operation.inputHash, operation.inputHash);
  assert.equal(record.operation.operationId, operation.operationId);
  assert.equal(record.operation.projectId, settings.projectId);
  assert.equal(record.operation.projectNumber, settings.projectNumber);
  assert.equal(record.operation.staging.clusterUid, settings.clusterUid);
  return record;
}

/** Durable records live in the pre-existing control namespace. No expiry,
 * heartbeat or process number alone grants cleanup ownership. */
export class ReusableStagingState {
  constructor(api, settings, operation) {
    assert.match(operation.operationId, /^rivet-q-[1-9][0-9]*-[1-9][0-9]*$/);
    dns(`rivet-staging-${operation.operationId}`);
    this.api = api;
    this.settings = settings;
    this.operation = operation;
    if (operation.retainedApplication) this.application = new RetainedStagingApplication(this);
  }
  async cluster() {
    assertStagingTarget(this.settings);
    assert.deepEqual(
      this.operation.staging.productionExclusion,
      this.settings.productionExclusion,
      'Operation production exclusion differs from its checked settings',
    );
    assert.equal(this.operation.projectId, this.settings.projectId);
    assert.equal(this.operation.projectNumber, this.settings.projectNumber);
    assert.equal(this.operation.staging.clusterUid, this.settings.clusterUid);
    assert.equal(this.operation.staging.gatewayUid, this.settings.gatewayUid);
    assert.equal(this.operation.staging.clusterServer, this.settings.clusterServer);
    const system = await this.api.json('GET', namespacePath('kube-system'));
    assert.equal(system?.metadata.uid, this.settings.clusterUid, 'Staging cluster identity changed');
    if (this.settings.inClusterServer) {
      const service = await this.api.json('GET', '/api/v1/namespaces/default/services/kubernetes');
      assert.equal(service?.metadata.uid, this.settings.kubernetesServiceUid);
      assert.equal(new URL(this.settings.inClusterServer).hostname, service.spec.clusterIP);
    }
    const gateway = await this.api.json(
      'GET',
      `/apis/gateway.networking.k8s.io/v1/namespaces/${this.settings.gatewayNamespace}/gateways/${this.settings.gatewayName}`,
    );
    assert.equal(gateway?.metadata.uid, this.settings.gatewayUid, 'Shared staging Gateway changed');
    assert.ok(!gateway.metadata.deletionTimestamp);
    if (sharedStaging(this.settings) && !this.isolationVerified) {
      await verifyStagingIsolation(this.settings, (path) => this.api.json('GET', path));
      this.isolationVerified = true;
    }
  }
  async read() {
    await this.cluster();
    const object = await this.api.json('GET', stagingRecordPath(this.settings, this.operation.operationId));
    assert.ok(object, 'Operation registry is missing; never recreate an uncertain operation');
    return { object, record: assertStagingRecord(object, this.operation, this.settings) };
  }
  change(transform) {
    const next = (this.pendingChange ?? Promise.resolve()).then(() => this.writeChange(transform));
    this.pendingChange = next;
    next.catch(() => {}); // A failed CAS fences this writer, including queued work.
    return next;
  }
  async writeChange(transform) {
    const { object, record } = await this.read();
    const next = structuredClone(record);
    await transform(next);
    assert.equal(next.operation.inputHash, record.operation.inputHash);
    assert.equal(qualificationHash(next.operation), qualificationHash(record.operation));
    assert.ok(
      Buffer.byteLength(JSON.stringify(next)) < 800000,
      'Bounded operation registry exhausted; stop and inspect',
    );
    const result = await this.api.json('PUT', stagingRecordPath(this.settings, this.operation.operationId), {
      ...object,
      data: { record: JSON.stringify(next) },
    });
    assert.equal(result.metadata.uid, object.metadata.uid);
    return next;
  }
  async arm(actor) {
    const recovery = stagingRecoveryAdmission(this.operation);
    assert.equal(
      recovery?.contract,
      this.settings.recoveryContract,
      'Operation and installed recovery capabilities differ',
    );
    if (recovery) assert.equal(recovery.evidenceBucket, this.settings.evidenceBucket);
    await this.cluster();
    assert.equal(actor.namespace, this.settings.runnerNamespace);
    const pod = await this.api.json('GET', `${namespacePath(actor.namespace)}/pods/${dns(actor.name)}`);
    assert.equal(pod?.metadata.uid, actor.uid);
    assert.ok(!pod.metadata.deletionTimestamp);
    assert.equal(pod.metadata.labels?.['rivet.dev/qualification-runner'], 'true');
    const node = await this.api.json('GET', `/api/v1/nodes/${dns(pod.spec.nodeName)}`);
    assert.ok(node?.metadata.uid && node.status?.conditions?.some((c) => c.type === 'Ready' && c.status === 'True'));
    // An existing record is never a successful create acknowledgement.
    assert.equal(await this.api.json('GET', stagingRecordPath(this.settings, this.operation.operationId)), null);
    // Validate the independent cleanup worker before recording an admitted
    // operation. A startup failure must not strand an unacknowledged registry.
    assert.ok(
      await observeStagingJanitor(
        (resource, name) =>
          this.api.json('GET', `${namespacePath(this.settings.controlNamespace)}/${resource}/${name}`),
        this.settings,
        this.operation.driverBundleSha256,
      ),
      'Independent janitor is not freshly healthy for this exact driver',
    );
    const object = {
      apiVersion: 'v1',
      kind: 'ConfigMap',
      metadata: {
        name: this.operation.operationId,
        namespace: this.settings.controlNamespace,
        labels: { [stagingOwner]: this.operation.operationId },
      },
      data: {
        record: JSON.stringify({
          protocol: 1,
          operation: this.operation,
          actor,
          namespace: `rivet-staging-${this.operation.operationId}`,
          release: 'rivet-qualification',
          actorNode: { name: node.metadata.name, uid: node.metadata.uid },
          ...(pod.metadata.ownerReferences?.some((ref) => ref.controller && ref.kind === 'Job')
            ? {
                actorJob: pod.metadata.ownerReferences
                  .filter((ref) => ref.controller && ref.kind === 'Job')
                  .map(({ name, uid }) => ({ name, uid }))[0],
              }
            : {}),
          creationNonce: randomUUID(),
          namespaceUid: null,
          closed: false,
          workers: [],
          inventory: [],
          processes: [],
          phase: 'armed',
          cleanupOwner: null,
        }),
      },
    };
    const created = await this.api.json('POST', `${namespacePath(this.settings.controlNamespace)}/configmaps`, object);
    if (this.application) await this.application.acquire(created.metadata.uid);
    return {
      identity: created.metadata.uid,
      expiresAt: this.operation.expiresAt,
      maxUsd: this.operation.maxUsd,
      stagingClusterUid: this.settings.clusterUid,
      armed: true,
      independent: true,
      billableActivation: false,
      ...(this.operation.temporaryEnvironment
        ? {
            activationScope: 'fixture-only',
            foundationInputHash: this.operation.temporaryEnvironment.inputHash,
            foundationBillableActivation: true,
          }
        : {}),
    };
  }
  async namespace({ create = false } = {}) {
    const { object, record } = await this.read();
    const url = namespacePath(record.namespace);
    const retained = record.retainedApplication;
    const expectedOwner = retained?.name ?? this.operation.operationId;
    const registryUid = retained?.uid ?? object.metadata.uid;
    const inputIdentity = retained?.uid ?? this.operation.inputHash;
    let current = await this.api.json('GET', url);
    if (!current && create) {
      assert.ok(!record.namespaceUid && !record.namespaceCreateIssued && !record.closed);
      assert.ok(Date.now() < Date.parse(this.operation.expiresAt));
      await this.change((r) => {
        r.namespaceCreateIssued = true;
      });
      current = await this.api.json('POST', '/api/v1/namespaces', {
        apiVersion: 'v1',
        kind: 'Namespace',
        metadata: {
          name: record.namespace,
          labels: {
            [stagingOwner]: expectedOwner,
            'rivet.release-gate/owned': 'true',
            'rivet.dev/qualification-route': 'true',
          },
          annotations: {
            [stagingRegistry]: registryUid,
            [stagingInput]: inputIdentity,
            'rivet.dev/qualification-nonce': record.creationNonce,
          },
        },
      });
    }
    if (!current) {
      assert.ok(
        !record.namespaceCreateIssued || record.namespaceUid,
        'Namespace CREATE remains uncertain; inspect without replay or absence claims',
      );
      assert.ok(!record.namespaceUid || !create);
      return null;
    }
    assert.ok(current.metadata?.uid, 'Namespace identity is unavailable');
    assert.equal(current.metadata.labels?.[stagingOwner], expectedOwner);
    assert.equal(current.metadata.annotations?.[stagingRegistry], registryUid);
    assert.equal(current.metadata.annotations?.[stagingInput], inputIdentity);
    assert.equal(current.metadata.annotations?.['rivet.dev/qualification-nonce'], record.creationNonce);
    if (record.namespaceUid) assert.equal(current.metadata.uid, record.namespaceUid);
    else {
      // Reconcile an uncertain CREATE using its unique persisted intent/nonce,
      // never another POST or a namespace name alone.
      assert.ok(record.namespaceCreateIssued || create);
      await this.change((r) => {
        assert.ok(!r.namespaceUid);
        r.namespaceUid = current.metadata.uid;
      });
      if (this.application) await this.application.namespaceCreated(current.metadata.uid);
    }
    if (current.metadata.deletionTimestamp) {
      assert.ok(record.closed && record.namespaceDeleteIssued && !create, 'Namespace deletion is not owned cleanup');
      return current;
    }
    if (sharedStaging(this.settings)) await this.ensureNamespaceAccess(current);
    return current;
  }
  async ensureNamespaceAccess(namespace) {
    const uid = namespace.metadata.uid;
    if (this.namespaceAccessVerified === uid) return;
    for (const desired of namespaceAccessBindings(this.settings, namespace.metadata.name, uid)) {
      const name = desired.metadata.name;
      const collection = `/apis/rbac.authorization.k8s.io/v1/namespaces/${namespace.metadata.name}/rolebindings`;
      let binding = await this.api.json('GET', `${collection}/${name}`);
      const { record } = await this.read();
      const intent = record.namespaceAccess?.[name];
      if (!binding) {
        assert.ok(!intent, 'Namespace access CREATE is uncertain; inspect without replay');
        await this.change((next) => {
          next.namespaceAccess ??= {};
          next.namespaceAccess[name] = { namespaceUid: uid, issued: true };
        });
        binding = await this.api.json('POST', collection, desired);
      } else {
        assert.ok(intent?.issued && intent.namespaceUid === uid, 'Pre-existing namespace access is not owned');
      }
      assert.ok(binding.metadata.uid && !binding.metadata.deletionTimestamp);
      assert.equal(binding.metadata.name, name);
      assert.equal(binding.metadata.namespace, namespace.metadata.name);
      assert.equal(binding.metadata.annotations?.['rivet.dev/namespace-uid'], uid);
      assert.deepEqual(binding.roleRef, desired.roleRef);
      assert.deepEqual(binding.subjects, desired.subjects);
      if (intent?.uid) assert.equal(binding.metadata.uid, intent.uid, 'Namespace access was replaced');
      else
        await this.change((next) => {
          next.namespaceAccess[name].uid = binding.metadata.uid;
        });
    }
    this.namespaceAccessVerified = uid;
  }
  async admission() {
    const { record } = await this.read();
    assert.ok(!record.closed && Date.now() < Date.parse(this.operation.expiresAt), 'Staging test admission is closed');
    await this.namespace();
    if (this.application) await this.application.owned();
  }
  async assertCleanupOwner(owner) {
    const { record } = await this.read();
    assert.ok(record.closed && record.cleanupOwner?.uid === owner.uid, 'Cleanup owner changed');
    assert.deepEqual(record.cleanupOwner, owner, 'Cleanup owner identity changed');
    const pod = await this.api.json('GET', stagingWriterPath(owner));
    assert.equal(pod?.metadata.uid, owner.uid, 'Cleanup owner Pod changed');
    assert.ok(!pod.metadata.deletionTimestamp, 'Cleanup owner is terminating');
    if (this.operation.recovery) {
      assert.ok(
        this.cleanupIncarnation && this.cleanupIncarnation === record.cleanupOwnerIncarnation,
        'Cleanup process incarnation changed',
      );
      assert.ok(
        pod.status?.containerStatuses?.some((c) => c.state?.running && c.containerID === this.cleanupIncarnation),
        'Cleanup container is no longer running',
      );
    }
    if (record.recovery)
      assert.ok(
        Date.now() < stagingRecoveryDeadline(this.operation, record.recovery),
        'Original recovery deadline expired',
      );
    else {
      const admission = stagingRecoveryAdmission(this.operation);
      if (admission) assert.ok(Date.now() < Date.parse(admission.cleanupDeadline), 'Original cleanup deadline expired');
    }
    return record;
  }
  fenceCleanup(owner) {
    if (this.cleanupFence) {
      assert.deepEqual(this.cleanupFence, owner);
      return;
    }
    const raw = this.api;
    this.cleanupFence = structuredClone(owner);
    const wrap = (client) => ({
      ...client,
      ...(client.withTimeout ? { withTimeout: (...args) => wrap(client.withTimeout(...args)) } : {}),
      json: async (method, ...args) => {
        if (!['GET', 'HEAD'].includes(method)) await this.assertCleanupOwner(owner);
        return client.json(method, ...args);
      },
      exec: async (...args) => {
        await this.assertCleanupOwner(owner);
        return client.exec(...args);
      },
    });
    this.api = wrap(raw);
  }
  async claimCleanup(owner, { expired = false, recovering = false } = {}) {
    assert.ok([this.settings.runnerNamespace, this.settings.controlNamespace].includes(owner.namespace));
    const pod = await this.api.json('GET', `${namespacePath(owner.namespace)}/pods/${dns(owner.name)}`);
    assert.equal(pod?.metadata.uid, owner.uid);
    assert.ok(!pod.metadata.deletionTimestamp);
    const { record } = await this.read();
    if (expired) assert.ok(Date.now() >= Date.parse(this.operation.expiresAt));
    const previous = record.cleanupOwner;
    if (this.operation.recovery && owner.uid !== record.actor.uid)
      assert.ok(stagingWriterStopped(record), 'Independent cleanup requires the original actor exit proof');
    let exit;
    if (previous && previous.uid !== owner.uid) {
      let cached = record.cleanupOwnerExit?.writer?.uid === previous.uid ? record.cleanupOwnerExit : undefined;
      if (
        !cached &&
        previous.uid === record.actor.uid &&
        stagingWriterStopped(record) &&
        record.writerStopped.protocol === 1
      )
        cached = {
          protocol: 1,
          kind: record.writerStopped.kind,
          writer: record.actor,
          node: record.actorNode,
          observedAt: record.writerStopped.observedAt,
        };
      exit = await proveStagingWriterExit(this.api, previous, record.cleanupOwnerNode, cached);
    }
    const ownerNode = await stagingWriterNode(this.api, owner);
    const admission = stagingRecoveryAdmission(this.operation);
    const incarnation = admission
      ? pod.status?.containerStatuses?.find((c) => c.state?.running && c.containerID)
      : undefined;
    if (admission) assert.ok(incarnation, 'Cleanup container incarnation is unconfirmed');
    if (admission && previous?.uid === owner.uid && record.cleanupOwnerIncarnation !== incarnation.containerID) {
      assert.deepEqual(ownerNode, record.cleanupOwnerNode, 'Cleanup Pod node changed');
      assert.equal(
        incarnation.lastState?.terminated?.containerID,
        record.cleanupOwnerIncarnation,
        'Previous cleanup container exit is unconfirmed',
      );
      assert.ok(Number.isFinite(Date.parse(incarnation.lastState.terminated.finishedAt)));
    }
    if (record.recovery)
      assert.ok(
        Date.now() < stagingRecoveryDeadline(this.operation, record.recovery),
        'Original recovery deadline expired',
      );
    if (admission) assert.ok(Date.now() < Date.parse(admission.cleanupDeadline), 'Original cleanup deadline expired');
    await this.change((r) => {
      assert.equal(r.cleanupOwner?.uid ?? null, previous?.uid ?? null);
      r.closed = true;
      r.cleanupOwner = owner;
      r.cleanupOwnerNode = ownerNode;
      if (incarnation) r.cleanupOwnerIncarnation = incarnation.containerID;
      if (exit) r.cleanupOwnerExit = exit;
      else if (previous?.uid !== owner.uid) delete r.cleanupOwnerExit;
      if (recovering && admission && !r.recovery) {
        const now = Date.now();
        r.recovery = {
          contract: admission.contract,
          startedAt: new Date(now).toISOString(),
          deadline: new Date(
            Math.min(now + admission.maxRecoveryMs, Date.parse(admission.cleanupDeadline)),
          ).toISOString(),
        };
      }
    });
    if (incarnation) this.cleanupIncarnation = incarnation.containerID;
  }
}
