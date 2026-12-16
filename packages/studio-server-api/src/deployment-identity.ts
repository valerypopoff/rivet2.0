import { Client, type Pool, type PoolClient, type PoolConfig } from 'pg';
import { isInstallationIdentity } from './installation-identity.js';

let workspaceEpoch = 'initial';

export function getWorkspaceEpoch(): string {
  return workspaceEpoch;
}

export type InstallationBinding = { deployment: string; epoch: string | null };

export async function readInstallationBinding(db: Pick<PoolClient, 'query'>): Promise<InstallationBinding> {
  const { rows } = await db.query<InstallationBinding>(
    'SELECT deployment, epoch FROM rivet_restore_control.installation WHERE singleton',
  );
  const owner = rows[0];
  if (rows.length !== 1 || !owner || !isInstallationIdentity(owner.deployment))
    throw new Error('Deployment identity is missing or invalid.');
  return owner;
}

// Keep the existing installation binding and bundle generation across upgrades.
// Older releases may have left an unfinished operation in this schema. Never
// adopt a partial catalog or try to modify its journal from this version.
export async function checkDeploymentIdentity(db: Pick<PoolClient, 'query'>, deployment?: string) {
  const { installation, operation, importing } = (
    await db.query(`SELECT to_regclass('rivet_restore_control.installation') AS installation,
      to_regclass('rivet_restore_control.operation') AS operation,
      to_regclass('public.rivet_vm_migration_gate') AS importing`)
  ).rows[0];
  // A failed import can predate installation binding. Check it before accepting an empty catalog.
  if (importing) {
    const result = await db.query('SELECT phase FROM public.rivet_vm_migration_gate WHERE singleton = TRUE');
    if (result.rows[0]?.phase !== 'verified') {
      throw new Error(
        'This PostgreSQL database has an incomplete legacy import. Complete verification with the original importer before starting Rivet Server.',
      );
    }
  }
  if (operation) {
    if (!installation) throw new Error('Deployment identity is missing.');
    const row = (
      await db.query("SELECT journal->>'phase' AS phase FROM rivet_restore_control.operation WHERE singleton")
    ).rows[0];
    if (row && !['completed', 'cancelled'].includes(row.phase))
      throw new Error(
        'Finish or cancel the pending storage operation with the previous Rivet version before upgrading.',
      );
  }
  if (!installation) return null;
  const owner = await readInstallationBinding(db);
  if (deployment !== undefined && owner.deployment !== deployment)
    throw new Error('Managed catalog belongs to a different Rivet deployment.');
  return owner;
}

export async function initializeDeploymentIdentity(pool: Pool, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const owner = await checkDeploymentIdentity(pool, env.RIVET_INSTALLATION_ID);
  if (owner && !env.RIVET_INSTALLATION_ID) throw new Error('This catalog requires RIVET_INSTALLATION_ID for startup.');
  if (env.RIVET_DEPLOYMENT_TOPOLOGY === 'replicated' && !owner)
    throw new Error('Run the managed schema migration to bind this deployment before startup.');
  workspaceEpoch = owner?.epoch ?? 'initial';
}

/** Serialize first-install DDL and ownership binding even with a single-connection migration pool. */
export async function withDeploymentMigration<T>(
  config: PoolConfig,
  deployment: string | undefined,
  migrate: () => Promise<T>,
): Promise<T> {
  if (deployment !== undefined && !isInstallationIdentity(deployment))
    throw new Error('Deployment identity is missing or invalid.');
  const client = new Client(config);
  client.on('error', () => {
    // Losing the session releases the lock while the migration can still be writing.
    console.error('Deployment migration lost its PostgreSQL lock. Stopping the writer.');
    process.exit(1);
  });
  await client.connect();
  try {
    if (!(await client.query('SELECT pg_try_advisory_lock(8072, 24005) AS acquired')).rows[0].acquired)
      throw new Error('Another deployment migration is running.');
    const initialized = await checkDeploymentIdentity(client, deployment);
    // Offline schema tools may operate without a launcher only on an unbound catalog.
    if (initialized && !deployment) throw new Error('This catalog requires RIVET_INSTALLATION_ID for migration.');
    const result = await migrate();
    if (!initialized && deployment) {
      await client.query(`BEGIN;
        CREATE SCHEMA IF NOT EXISTS rivet_restore_control;
        CREATE TABLE rivet_restore_control.installation(
          singleton BOOLEAN PRIMARY KEY CHECK(singleton), deployment TEXT NOT NULL, epoch UUID)`);
      await client.query('INSERT INTO rivet_restore_control.installation(singleton, deployment) VALUES(TRUE, $1)', [
        deployment,
      ]);
      await client.query('COMMIT');
    }
    return result;
  } finally {
    // Closing this dedicated session also rolls back an interrupted binding.
    await client.end();
  }
}
