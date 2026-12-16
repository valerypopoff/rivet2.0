import type { DeploymentStorageRuntimeSettings } from '../../deployment-storage-settings.js';
import { withMemoryAppSettings } from './memory-app-settings.js';

/** Seed the explicitly configured backend, including a newly migrated PostgreSQL instance. */
export async function seedDeploymentStorageSettings(settings: unknown) {
  const { deploymentStorageSettingsRepository, readDeploymentStorageSettings } = await import(
    '../../deployment-storage-settings.js'
  );
  const { toSettingsRecord } = await import('../../app-settings/schema.js');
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

export async function withDeploymentStorageSettings(
  settings: Partial<DeploymentStorageRuntimeSettings>,
  run: () => Promise<void> | void,
) {
  const { deploymentStorageSettingsRepository } = await import('../../deployment-storage-settings.js');
  const saved = deploymentStorageSettingsRepository.descriptor.parseStored(settings);
  await withMemoryAppSettings(async () => run(), saved);
}
