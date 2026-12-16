import { Client, type Pool, type PoolConfig } from 'pg';
import {
  getPostgresAppSettingsPoolConfigFromEnv,
  isPostgresAppSettingsBackendEnabled,
} from './app-settings/managed-settings-store.js';
import {
  decryptManagedSettingsValue,
  deriveManagedSettingsEncryptionKey,
} from './app-settings/managed-settings-crypto.js';
import { deploymentStorageSettingsRepository } from './deployment-storage-settings.js';
import { checkDeploymentIdentity } from './deployment-identity.js';
import { createPostgresPool } from './managed-postgres-pool.js';
import { getManagedDbPoolConfig } from './routes/workflows/managed/db.js';
import {
  getManagedWorkflowStorageConfigFromSettings,
  type ManagedWorkflowStorageConfig,
} from './routes/workflows/storage-config.js';

/** pg URL options override explicit configuration. Keep operator bounds last,
 * preserving other startup options such as an installation's search path. */
export function operatorConnectionConfig(
  config: PoolConfig,
  readOnly = false,
  env: NodeJS.ProcessEnv = process.env,
): PoolConfig {
  const url = new URL(config.connectionString!);
  const options = url.searchParams.getAll('options').at(-1) || config.options || env.PGOPTIONS || '';
  url.searchParams.delete('options');
  url.searchParams.delete('statement_timeout');
  return {
    ...config,
    connectionString: url.toString(),
    options: `${options} -c statement_timeout=15000${readOnly ? ' -c default_transaction_read_only=on' : ''}`,
    statement_timeout: 15000,
  };
}

/** The installed row can point at a different database than the one that stores settings. */
export async function withReadOnlyWorkflowCatalog<T>(
  config: ManagedWorkflowStorageConfig,
  read: (pool: Pool) => Promise<T>,
): Promise<T> {
  const pool = createPostgresPool(operatorConnectionConfig(getManagedDbPoolConfig(config), true));
  try {
    await checkDeploymentIdentity(pool, process.env.RIVET_INSTALLATION_ID);
    return await read(pool);
  } finally {
    await pool.end();
  }
}

/** Standalone jobs have no API settings cache. Never seed rows or rotate keys on an operator read. */
export async function readInstalledWorkflowStorageConfig(
  env: NodeJS.ProcessEnv = process.env,
): Promise<ManagedWorkflowStorageConfig> {
  if (!isPostgresAppSettingsBackendEnabled(env)) {
    throw new Error('Set RIVET_APP_SETTINGS_BACKEND=postgres and supply the installed app settings connection and key.');
  }
  const client = new Client(operatorConnectionConfig(getPostgresAppSettingsPoolConfigFromEnv(env), true, env));
  try {
    await client.connect();
    await checkDeploymentIdentity(client, env.RIVET_INSTALLATION_ID);
    const { descriptor } = deploymentStorageSettingsRepository;
    const {
      rows: [row],
    } = await client.query(
      'SELECT setting_key,schema_version,ciphertext,iv,auth_tag,key_id FROM app_settings WHERE setting_key=$1',
      [descriptor.key],
    );
    if (!row || row.schema_version !== descriptor.currentVersion)
      throw new Error('Installed storage settings unavailable.');
    const secrets = [
      env.RIVET_APP_SETTINGS_ENCRYPTION_KEY?.trim() || env.RIVET_KEY?.trim(),
      env.RIVET_APP_SETTINGS_ENCRYPTION_KEY_PREVIOUS?.trim(),
    ].filter((v): v is string => Boolean(v));
    const keys = new Map(
      secrets.map((secret) => {
        const key = deriveManagedSettingsEncryptionKey(secret);
        return [key.id, key];
      }),
    );
    const stored = decryptManagedSettingsValue(
      { key: row.setting_key, schemaVersion: row.schema_version },
      { ciphertext: row.ciphertext, iv: row.iv, authTag: row.auth_tag, keyId: row.key_id },
      keys,
    );
    return getManagedWorkflowStorageConfigFromSettings(descriptor.parseStored(stored));
  } finally {
    await client.end();
  }
}
