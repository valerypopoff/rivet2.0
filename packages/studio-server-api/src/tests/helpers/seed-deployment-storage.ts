import {
  configureAppSettingsBackendForTests,
  getAppSettingsBackendKind,
} from '../../app-settings/settings-repository.js';
import { InMemoryAppSettingsBackend } from './memory-settings-backend.js';

/** Explicitly seed the same database contract as a provisioned installation. */
export async function seedDeploymentStorageSettings(settings: unknown) {
  const { deploymentStorageSettingsRepository, readDeploymentStorageSettings } = await import(
    '../../deployment-storage-settings.js'
  );
  const { toSettingsRecord } = await import('../../app-settings/schema.js');
  if (getAppSettingsBackendKind() === 'uninitialized')
    await configureAppSettingsBackendForTests(new InMemoryAppSettingsBackend());
  const next = deploymentStorageSettingsRepository.descriptor.parseStored(toSettingsRecord(settings));
  const descriptor = deploymentStorageSettingsRepository.descriptor;
  const bootstrap = descriptor.getManagedBootstrap;
  descriptor.getManagedBootstrap = () => next;
  try {
    await deploymentStorageSettingsRepository.update(() => next);
  } finally {
    descriptor.getManagedBootstrap = bootstrap;
  }
  return readDeploymentStorageSettings();
}
