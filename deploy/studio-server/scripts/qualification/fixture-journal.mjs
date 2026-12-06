import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { posix } from 'node:path';
import { removeStagingExact } from '../lib/reusable-staging-cleanup.mjs';

const plurals = {
  ConfigMap: ['v1', 'configmaps'],
  Secret: ['v1', 'secrets'],
  Service: ['v1', 'services'],
  Pod: ['v1', 'pods'],
  ServiceAccount: ['v1', 'serviceaccounts'],
  Role: ['rbac.authorization.k8s.io/v1', 'roles'],
  RoleBinding: ['rbac.authorization.k8s.io/v1', 'rolebindings'],
};

// Keep the server-assigned identities as soon as the write is acknowledged.
// An intent without a receipt remains unknown. This journal never authorizes deletion.
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
async function journalFixtureWrite(state, folder, intent, write, identify) {
  assert.match(intent.requestId, uuid);
  const change = (fn) =>
    state.change((record) => {
      assert.deepEqual(record.fixtureFolder, folder);
      assert.equal(record.operation.operationId, folder.relativePath);
      fn((record.fixtureCreations ??= []));
    });
  await change((items) => {
    assert.ok(!items.some((i) => i.requestId === intent.requestId), 'Cannot replay fixture creation');
    items.push(intent);
  });
  const result = await write();
  const receipt = identify(result);
  await change((items) => {
    const item = items.find((i) => i.requestId === intent.requestId);
    assert.deepEqual(item, intent);
    assert.ok(!items.some((i) => i.kind === item.kind && i.receipt?.id === receipt.id), 'Duplicate fixture identity');
    item.receipt = receipt;
  });
  return result;
}

export function journalFixtureUpload(state, folder, { mutation, fileName }, write) {
  assert.equal(mutation.expectedDestinationId, folder.namespaceId);
  assert.ok(typeof fileName === 'string' && posix.basename(fileName) === fileName && !fileName.includes('\\'));
  return journalFixtureWrite(
    state,
    folder,
    { kind: 'project', requestId: mutation.operationId, fileName },
    write,
    ({ project }) => {
      const { id, relativePath, revisionId } = project;
      assert.match(id, uuid);
      assert.match(revisionId, uuid);
      assert.equal(posix.dirname(relativePath), folder.relativePath, 'Fixture upload returned an unexpected path');
      assert.ok(relativePath.endsWith('.rivet-project') && !relativePath.includes('\\'));
      return { id, relativePath, revisionId };
    },
  );
}
export function journalFixtureExport(state, folder, { relativePath, requestId, version }, write) {
  assert.equal(posix.dirname(relativePath), folder.relativePath);
  assert.ok(['published', 'latest'].includes(version));
  return journalFixtureWrite(state, folder, { kind: 'export', requestId, relativePath, version }, write, ({ id }) => {
    assert.equal(id, requestId, 'Export belongs to another request');
    return { id };
  });
}

export class FixtureJournal {
  constructor(state) {
    this.state = state;
  }
  async create(object) {
    const state = this.state;
    await state.admission();
    const { record } = await state.read();
    assert.equal(object.metadata.namespace, record.namespace);
    const [version, plural] = plurals[object.kind] ?? [];
    assert.equal(object.apiVersion, version);
    const root = `${version === 'v1' ? '/api' : '/apis'}/${version}/namespaces/${record.namespace}/${plural}`;
    const apiPath = `${root}/${object.metadata.name}`,
      nonce = randomUUID();
    assert.equal(await state.api.json('GET', apiPath), null, 'Fixture name is occupied');
    await state.change((r) => {
      r.fixtureIntents ??= [];
      r.fixtureIntents.push({ apiPath, nonce, kind: object.kind });
    });
    const created = await state.api.json('POST', root, {
      ...object,
      metadata: {
        ...object.metadata,
        annotations: { ...object.metadata.annotations, 'rivet.dev/fixture-nonce': nonce },
      },
    });
    assert.ok(created.metadata.uid);
    await state.change((r) => {
      r.fixtureIntents.find((i) => i.nonce === nonce).uid = created.metadata.uid;
    });
    return created;
  }
  async remove(object) {
    const { record } = await this.state.read();
    const intent = record.fixtureIntents.find((i) => i.uid === object.metadata.uid);
    assert.ok(intent);
    await removeStagingExact(this.state, { uid: intent.uid, apiPath: intent.apiPath });
  }
  async processIntent(item) {
    await this.state.admission();
    const id = randomUUID();
    await this.state.change((r) => {
      r.processes.push({ ...item, id, state: 'intent' });
    });
    return id;
  }
  async processIdentity(id, identity) {
    await this.state.change((r) => {
      const item = r.processes.find((i) => i.id === id);
      assert.ok(item && item.state === 'intent');
      assert.equal(item.uid, identity.podUid);
      Object.assign(item, identity, { state: 'running' });
    });
  }
  async processSettled(id) {
    await this.state.change((r) => {
      const item = r.processes.find((i) => i.id === id);
      assert.ok(item);
      item.state = 'settled';
    });
  }
}
