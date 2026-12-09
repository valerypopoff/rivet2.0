import assert from 'node:assert/strict';
import { stagingRecoveryAdmission, stagingWriterStopped } from './staging-recovery-contract.mjs';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { namespaceAccessBindings, sharedStaging } from './shared-staging-access.mjs';
import { checkedRetainedDataHistory } from './retained-data-history.mjs';
import {
  retainedStagingReuseEvidence,
  retainedReuseCompletion,
  assertRetainedPreparationOrigin,
} from './retained-staging-reuse.mjs';
import {
  assertStudioServerReleaseManifest,
  getStudioServerReleaseManifestDigest,
} from './studio-server-release-manifest.mjs';

/** Pure observation of the original finish PUT, shared by acquisition and
 * independent recovery. It grants no ownership and never repeats that PUT. */
export function completedRetainedReceipt(current, record, operation) {
  if (
    !record.retainedApplication ||
    !['idle', 'quarantined'].includes(current?.record.phase) ||
    current.record.lastOperationId !== operation.operationId ||
    current.record.owner
  )
    return null;
  assert.equal(current.object.metadata.uid, record.retainedApplication.uid);
  assert.equal(current.record.nonce, record.creationNonce);
  assert.equal(current.record.namespaceUid, record.namespaceUid);
  assert.ok(record.closed && record.acceptedWorkSettled);
  const receipt = current.record.lastReceipt;
  assert.equal(receipt?.operationId, operation.operationId);
  assert.equal(typeof receipt.healthy, 'boolean');
  assert.equal(typeof receipt.dataCleaned, 'boolean');
  const healthy = receipt.healthy && receipt.dataCleaned;
  const completion = retainedReuseCompletion(current, record);
  assert.equal(current.record.phase, healthy || completion ? 'idle' : 'quarantined');
  let recovered = false;
  if (record.recovery) {
    const admission = stagingRecoveryAdmission(operation);
    assert.ok(
      admission && record.recovery.contract === admission.contract && stagingWriterStopped(record),
      'Recovered finish lacks the original writer-exit proof',
    );
    recovered = true;
  }
  const manifests = [healthy ? operation.candidateManifestDigest : operation.predecessorManifestDigest];
  if (healthy && recovered) manifests.push(operation.predecessorManifestDigest);
  assert.ok(manifests.includes(receipt.manifestDigest), 'Completed retained receipt manifest is not admitted');
  if (healthy)
    assert.equal(current.record.manifestDigest, receipt.manifestDigest, 'Completed application manifest changed');
  return { ...receipt, namespaceUid: current.record.namespaceUid, phase: healthy ? 'idle' : 'quarantined' };
}

const applicationIdentity = (manifest) => {
  const { state: _state, evidence, ...application } = assertStudioServerReleaseManifest(manifest);
  return { ...application, candidate: evidence.candidate };
};

function inheritRetainedHistory(record, predecessor) {
  if (!predecessor.retainedDataHistory) return;
  record.retainedDataHistory = predecessor.retainedDataHistory;
  record.retainedDataHistorySeal = predecessor.retainedDataHistorySeal;
  checkedRetainedDataHistory(record);
}

export function retainedApplicationSettings(input) {
  assert.ok([1, 2].includes(input.protocol), 'Unsupported retained staging application protocol');
  for (const key of ['namespace', 'recordName']) assert.match(input[key], /^rivet-staging-[a-z0-9][a-z0-9-]{0,38}$/);
  return { protocol: input.protocol, namespace: input.namespace, recordName: input.recordName };
}

/** The application has a durable owner separate from per-test cleanup. Time or
 * a process heartbeat never permits another test to adopt a dirty installation. */
export class RetainedStagingApplication {
  constructor(state) {
    this.state = state;
    this.settings = retainedApplicationSettings(state.operation.retainedApplication);
    assert.deepEqual(this.settings, state.settings.retainedApplication);
    this.path = `/api/v1/namespaces/${state.settings.controlNamespace}/configmaps/${this.settings.recordName}`;
  }
  async read() {
    const object = await this.state.api.json('GET', this.path);
    if (!object) return null;
    assert.ok(object.metadata.uid && !object.metadata.deletionTimestamp);
    const record = JSON.parse(object.data.record);
    assert.ok([1, 2].includes(record.protocol), 'Unsupported retained staging record protocol');
    assert.equal(record.protocol === 2, !!record.reuseCompletion, 'Versioned reuse completion is missing or ambiguous');
    assert.equal(record.clusterUid, this.state.settings.clusterUid);
    assert.equal(record.projectNumber, this.state.settings.projectNumber);
    assert.equal(record.namespace, this.settings.namespace);
    assert.ok(record.nonce);
    if (record.reuseCompletion) assert.match(record.reuseCompletion.journalName, /^rivet-maintenance-[a-f0-9]{24}$/);
    const completion = record.reuseCompletion
      ? await this.state.api.json(
          'GET',
          `/api/v1/namespaces/${this.state.settings.controlNamespace}/configmaps/${record.reuseCompletion.journalName}`,
        )
      : undefined;
    return { object, record, completion };
  }
  async change(transform, expected) {
    const { object, record } = await this.read();
    if (expected) {
      assert.equal(object.metadata.uid, expected.metadata.uid);
      assert.equal(
        object.metadata.resourceVersion,
        expected.metadata.resourceVersion,
        'Retained application changed during admission; inspect rather than retry',
      );
    }
    const next = structuredClone(record);
    await transform(next);
    const result = await this.state.api.json('PUT', this.path, { ...object, data: { record: JSON.stringify(next) } });
    assert.equal(result.metadata.uid, object.metadata.uid);
    return next;
  }
  async verifyReuseContract() {
    const current = await this.read();
    if (!current) return { bootstrap: true };
    assert.ok(
      current.record.phase === 'idle' && !current.record.owner,
      'Retained staging must complete recovery before preparation',
    );
    const previous = await this.state.api.json(
      'GET',
      `/api/v1/namespaces/${this.state.settings.controlNamespace}/configmaps/${current.record.lastOperationId}`,
    );
    return { bootstrap: false, ...retainedStagingReuseEvidence(previous, current, { requireProvenance: true }) };
  }
  async acquire(registryUid) {
    const state = this.state,
      operation = state.operation;
    let current = await this.read();
    const binding = { operationId: operation.operationId, inputHash: operation.inputHash, registryUid };
    let predecessor = {};
    if (current) {
      assert.equal(
        current.record.phase,
        'idle',
        'Retained staging is busy or quarantined; recover it before another attempt',
      );
      assert.ok(current.record.namespaceUid);
      predecessor = await this.matchingPredecessor(current);
      await this.change((record) => {
        assert.equal(record.phase, 'idle');
        record.phase = 'owned';
        record.owner = binding;
      }, current.object);
    } else {
      await state.change((record) => {
        assert.ok(!record.applicationCreateIssued, 'Retained application creation is uncertain');
        record.applicationCreateIssued = true;
      });
      const object = await state.api.json('POST', this.path.slice(0, this.path.lastIndexOf('/')), {
        apiVersion: 'v1',
        kind: 'ConfigMap',
        metadata: {
          name: this.settings.recordName,
          namespace: state.settings.controlNamespace,
          labels: { 'rivet.dev/retained-staging': 'true' },
        },
        data: {
          record: JSON.stringify({
            protocol: 1,
            phase: 'owned',
            owner: binding,
            nonce: randomUUID(),
            namespace: this.settings.namespace,
            namespaceUid: null,
            projectNumber: state.settings.projectNumber,
            clusterUid: state.settings.clusterUid,
            manifestDigest: null,
          }),
        },
      });
      assert.ok(object.metadata.uid);
    }
    current = await this.read();
    assert.deepEqual(current.record.owner, binding);
    const identity = {
      name: this.settings.recordName,
      uid: current.object.metadata.uid,
      nonce: current.record.nonce,
      bootstrap: !current.record.namespaceUid,
      ...(predecessor.manifest ? { predecessorManifest: predecessor.manifest } : {}),
    };
    await state.change((record) => {
      record.namespace = this.settings.namespace;
      record.namespaceUid = current.record.namespaceUid;
      record.creationNonce = current.record.nonce;
      record.retainedApplication = identity;
      if (predecessor.namespaceAccess) record.namespaceAccess = predecessor.namespaceAccess;
      if (predecessor.dataProvenanceOrigin) record.dataProvenanceOrigin = predecessor.dataProvenanceOrigin;
      if (predecessor.dataProvenanceOriginProof)
        record.dataProvenanceOriginProof = predecessor.dataProvenanceOriginProof;
      if (predecessor.namespaceReceiptIds) record.inheritedNamespaceReceiptIds = predecessor.namespaceReceiptIds;
      inheritRetainedHistory(record, predecessor);
    });
    return identity;
  }
  async matchingPredecessor(current) {
    const { operation, settings, api } = this.state;
    const previous = await api.json(
      'GET',
      `/api/v1/namespaces/${settings.controlNamespace}/configmaps/${current.record.lastOperationId}`,
    );
    const receipt = previous && JSON.parse(previous.data.record);
    const message = 'Retained staging differs from installed production; explicit recovery/reseed is required';
    const result = retainedStagingReuseEvidence(previous, current, { requireProvenance: !!operation.recovery });
    if (sharedStaging(settings)) {
      // The namespace and its bindings outlive an attempt. Inherit only the
      // exact CREATE acknowledgements of the verified previous owner. namespace()
      // still checks each live UID, role and subject before admitting any work.
      result.namespaceAccess = {};
      for (const desired of namespaceAccessBindings(settings, current.record.namespace, current.record.namespaceUid)) {
        const intent = receipt.namespaceAccess?.[desired.metadata.name];
        assert.ok(
          intent?.issued && intent.uid && intent.namespaceUid === current.record.namespaceUid,
          'Previous retained namespace access is not confirmed',
        );
        result.namespaceAccess[desired.metadata.name] = structuredClone(intent);
      }
    }
    if (current.record.manifestDigest === operation.predecessorManifestDigest) return result;
    // Staging tested the build candidate. Publication adds promotion/GKE
    // evidence, changing the semantic digest without changing application bits.
    // Bind that transition to the exact prior owner and original build; preserve
    // the actual staging manifest for Helm and the completed rollout journal.
    assert.equal(receipt.operation?.candidateManifestDigest, current.record.manifestDigest, message);
    const tested = receipt.operation.candidate;
    assert.ok(tested && operation.previous, message);
    assert.equal(getStudioServerReleaseManifestDigest(tested), current.record.manifestDigest, message);
    assert.equal(
      getStudioServerReleaseManifestDigest(operation.previous, { requirePromoted: true }),
      operation.predecessorManifestDigest,
      message,
    );
    assert.deepEqual(applicationIdentity(tested), applicationIdentity(operation.previous), message);
    return { ...result, manifest: tested };
  }
  async owned() {
    const current = await this.read(),
      { object, record } = await this.state.read();
    assert.equal(current?.object.metadata.uid, record.retainedApplication?.uid);
    assert.equal(current.record.nonce, record.creationNonce);
    if (current.record.namespaceUid) assert.equal(current.record.namespaceUid, record.namespaceUid);
    assert.deepEqual(current.record.owner, {
      operationId: this.state.operation.operationId,
      inputHash: this.state.operation.inputHash,
      registryUid: object.metadata.uid,
    });
    assert.equal(current.record.phase, 'owned');
    return current;
  }
  async reconcileAcquisition() {
    const current = await this.read(),
      { object, record } = await this.state.read();
    if (record.retainedApplication) {
      const receipt = completedRetainedReceipt(current, record, this.state.operation);
      if (receipt) {
        if (current.record.reuseCompletion) return true; // Preserve the sealed original failure after later maintenance.
        // A finish PUT can commit before its reply or per-attempt receipt is
        // saved. Observe that exact completion; never acquire or finish again.
        await this.state.change((value) => {
          value.retainedCleanup = receipt;
        });
        return true;
      }
      await this.owned();
      return true;
    }
    const binding = {
      operationId: this.state.operation.operationId,
      inputHash: this.state.operation.inputHash,
      registryUid: object.metadata.uid,
    };
    if (!isDeepStrictEqual(current?.record.owner, binding)) {
      assert.ok(
        !record.namespaceCreateIssued && !record.fixtureFolder,
        'An unbound retained attempt has unexpected application writes',
      );
      return false;
    }
    // Observe an acknowledged/uncertain acquisition; never send another PUT.
    const predecessor = current.record.namespaceUid ? await this.matchingPredecessor(current) : {};
    await this.state.change((value) => {
      value.namespace = this.settings.namespace;
      value.namespaceUid = current.record.namespaceUid;
      value.creationNonce = current.record.nonce;
      value.retainedApplication = {
        name: this.settings.recordName,
        uid: current.object.metadata.uid,
        nonce: current.record.nonce,
        bootstrap: !current.record.namespaceUid,
        ...(predecessor.manifest ? { predecessorManifest: predecessor.manifest } : {}),
      };
      if (predecessor.namespaceAccess) value.namespaceAccess = predecessor.namespaceAccess;
      if (predecessor.dataProvenanceOrigin) value.dataProvenanceOrigin = predecessor.dataProvenanceOrigin;
      if (predecessor.dataProvenanceOriginProof)
        value.dataProvenanceOriginProof = predecessor.dataProvenanceOriginProof;
      if (predecessor.namespaceReceiptIds) value.inheritedNamespaceReceiptIds = predecessor.namespaceReceiptIds;
      inheritRetainedHistory(value, predecessor);
    });
    await this.owned();
    return true;
  }
  async namespaceCreated(uid) {
    const current = await this.owned();
    await this.change((record) => {
      assert.ok(!record.namespaceUid || record.namespaceUid === uid);
      record.namespaceUid = uid;
    }, current.object);
  }
  async finish({ healthy, dataCleaned, manifestDigest }) {
    const current = await this.owned();
    const { object, record: operationRecord } = await this.state.read();
    if (healthy && dataCleaned && this.state.operation.recovery)
      assertRetainedPreparationOrigin(object, operationRecord);
    const result = await this.change((record) => {
      record.phase = healthy && dataCleaned ? 'idle' : 'quarantined';
      record.lastOperationId = this.state.operation.operationId;
      record.lastReceipt = { healthy, dataCleaned, manifestDigest, operationId: this.state.operation.operationId };
      record.protocol = 1;
      delete record.reuseCompletion;
      if (operationRecord.dataProvenanceOriginProof)
        record.dataProvenanceOriginProof = structuredClone(operationRecord.dataProvenanceOriginProof);
      if (healthy && dataCleaned) record.manifestDigest = manifestDigest;
      delete record.owner;
    }, current.object);
    return { ...result.lastReceipt, namespaceUid: result.namespaceUid, phase: result.phase };
  }
}
