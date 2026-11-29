import assert from 'node:assert/strict';
import test from 'node:test';
import { ManagedRuntimeLibrariesBackend } from '../runtime-libraries/managed/backend.js';
import { seedDeploymentStorageSettings } from './helpers/seed-deployment-storage.js';
test('managed retirement rejects new installs/removals without opening storage or stopping an accepted worker', async () => {
  await seedDeploymentStorageSettings({
    storageMode: 'managed',
    databaseMode: 'managed',
    databaseConnectionString: 'postgresql://fixture@unused.example.test/rivet',
    storageUrl: 'https://fixture.sfo3.digitaloceanspaces.com',
    storageAccessKeyId: 'fixture',
    storageAccessKey: 'fixture',
  });
  let opened = 0;
  const backend = new ManagedRuntimeLibrariesBackend({
    async initialize() {
      opened++;
    },
    async getBuffer() {
      assert.fail('must not read');
    },
    async putBuffer() {
      assert.fail('must not write');
    },
  });
  try {
    backend.beginDrain();
    await backend.drainAcceptedWork();
    await assert.rejects(backend.enqueueInstall([{ name: 'fixture', version: '1' }]), { status: 503 });
    await assert.rejects(backend.enqueueRemove(['fixture']), { status: 503 });
    assert.equal(opened, 0);
  } finally {
    await backend.dispose();
  }
});

test('managed shutdown keeps failed object-store cleanup retryable without reopening admission', async () => {
  await seedDeploymentStorageSettings({
    storageMode: 'managed',
    databaseMode: 'managed',
    databaseConnectionString: 'postgresql://fixture@unused.example.test/rivet',
    storageUrl: 'https://fixture.sfo3.digitaloceanspaces.com',
    storageAccessKeyId: 'fixture',
    storageAccessKey: 'fixture',
  });
  let closes = 0;
  const backend = new ManagedRuntimeLibrariesBackend({
    async getBuffer() {
      assert.fail('must not read');
    },
    async putBuffer() {
      assert.fail('must not write');
    },
    dispose() {
      if (++closes === 1) throw new Error('object-store close incomplete');
    },
  });
  try {
    const first = backend.dispose();
    assert.equal(backend.dispose(), first);
    await assert.rejects(first, /close incomplete/);
    await assert.rejects(backend.enqueueInstall([{ name: 'fixture', version: '1' }]), /shutting down/);
    await backend.dispose();
    await backend.dispose();
    assert.equal(closes, 2);
  } finally {
    await backend.dispose();
  }
});
