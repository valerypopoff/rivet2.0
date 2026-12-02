import {
  configureAppSettingsBackendForTests,
  initializeAppSettingsRepositories,
} from '../../app-settings/settings-repository.js';
import type { DeploymentStorageRuntimeSettings } from '../../deployment-storage-settings.js';
import { InMemoryAppSettingsBackend } from './memory-settings-backend.js';

/** Unit fixtures use the PostgreSQL settings contract, with no persistent files or network. */
export async function initializeMemoryAppSettings(
  storage?: Partial<DeploymentStorageRuntimeSettings>,
): Promise<InMemoryAppSettingsBackend> {
  // Register the required deployment domain before initializing all imported settings.
  await import('../../deployment-storage-settings.js');
  const backend = new InMemoryAppSettingsBackend();
  await configureAppSettingsBackendForTests(backend);
  try {
    await backend.write({
      key: 'deployment storage',
      expectedRevision: null,
      schemaVersion: 1,
      value: {
        version: 1,
        storageMode: 'managed',
        databaseMode: 'managed',
        databaseSslMode: 'disable',
        databaseConnectionString: 'postgres://fixture@127.0.0.1:1/fixture',
        storageUrl: 'http://127.0.0.1:1/fixture',
        objectStorageBucket: 'fixture',
        objectStorageEndpoint: 'http://127.0.0.1:1',
        objectStorageRegion: 'us-east-1',
        objectStoragePrefix: 'workflows/',
        objectStorageForcePathStyle: true,
        storageAccessKeyId: 'fixture',
        storageAccessKey: 'fixture-only',
        ...storage,
      },
    });
    await initializeAppSettingsRepositories();
    return backend;
  } catch (error) {
    await configureAppSettingsBackendForTests(null);
    throw error;
  }
}

export async function withMemoryAppSettings<T>(
  run: (backend: InMemoryAppSettingsBackend) => Promise<T>,
  storage?: Partial<DeploymentStorageRuntimeSettings>,
): Promise<T> {
  const backend = await initializeMemoryAppSettings(storage);
  try {
    return await run(backend);
  } finally {
    await configureAppSettingsBackendForTests(null);
  }
}
