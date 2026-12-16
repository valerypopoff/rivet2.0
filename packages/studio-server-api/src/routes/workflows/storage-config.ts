import { normalizePostgresConnectionString } from '@valerypopoff/rivet-studio-server-bootstrap/postgres.mjs';
import type { DeploymentStorageRuntimeSettings } from '../../deployment-storage-settings.js';
import { readDeploymentStorageRuntimeSettingsSync } from '../../deployment-storage-settings.js';
import { badRequest } from '../../utils/httpError.js';

export type WorkflowStorageBackendMode = 'managed';
export type ManagedWorkflowDatabaseMode = 'local-docker' | 'managed';
export type ManagedWorkflowDatabaseSslMode = 'disable' | 'require' | 'verify-full';

export type ManagedWorkflowStorageConfig = {
  databaseMode: ManagedWorkflowDatabaseMode;
  databaseUrl: string;
  databaseSslMode: ManagedWorkflowDatabaseSslMode;
  objectStorageBucket: string;
  objectStorageRegion: string;
  objectStorageEndpoint: string | null;
  objectStorageAccessKeyId: string;
  objectStorageSecretAccessKey: string;
  objectStoragePrefix: string;
  objectStorageForcePathStyle: boolean;
};

const retiredStorageMessage =
  'Local file and SQLite storage are retired. Configure PostgreSQL and S3-compatible object storage before starting Rivet Server. Existing data has not been changed.';

export function getWorkflowStorageBackendMode(): WorkflowStorageBackendMode {
  if (readDeploymentStorageRuntimeSettingsSync().storageMode !== 'managed') throw new Error(retiredStorageMessage);
  return 'managed';
}

export function isManagedWorkflowStorageEnabled(): boolean {
  return getWorkflowStorageBackendMode() === 'managed';
}

export function getManagedWorkflowStorageConfig(): ManagedWorkflowStorageConfig {
  return getManagedWorkflowStorageConfigFromSettings(readDeploymentStorageRuntimeSettingsSync());
}

export function getManagedWorkflowStorageConfigFromSettings(
  deploymentSettings: DeploymentStorageRuntimeSettings,
): ManagedWorkflowStorageConfig {
  if (deploymentSettings.storageMode !== 'managed') {
    throw badRequest(retiredStorageMessage);
  }

  if (
    !deploymentSettings.databaseConnectionString ||
    !deploymentSettings.objectStorageBucket ||
    !deploymentSettings.objectStorageRegion ||
    !deploymentSettings.storageAccessKeyId ||
    !deploymentSettings.storageAccessKey
  ) {
    throw badRequest('PostgreSQL and object storage must be configured before starting Rivet Server.');
  }

  return {
    databaseMode: deploymentSettings.databaseMode,
    databaseUrl: normalizePostgresConnectionString(deploymentSettings.databaseConnectionString),
    databaseSslMode: deploymentSettings.databaseSslMode,
    objectStorageBucket: deploymentSettings.objectStorageBucket,
    objectStorageRegion: deploymentSettings.objectStorageRegion,
    objectStorageEndpoint: deploymentSettings.objectStorageEndpoint || null,
    objectStorageAccessKeyId: deploymentSettings.storageAccessKeyId,
    objectStorageSecretAccessKey: deploymentSettings.storageAccessKey,
    objectStoragePrefix: deploymentSettings.objectStoragePrefix,
    objectStorageForcePathStyle: deploymentSettings.objectStorageForcePathStyle,
  };
}
