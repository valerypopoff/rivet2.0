import type { PoolConfig } from 'pg';

export const WORKFLOW_EVENT_READER_LIMIT = 1;
export const WORKFLOW_EVENT_WRITER_LIMIT = 4;

export function workflowEventReaderConfig(config: PoolConfig): PoolConfig {
  // pg gives URL options precedence over client options, then falls back to
  // PGOPTIONS. Keep the installation's search path and apply reader limits last.
  const url = config.connectionString ? new URL(config.connectionString) : undefined;
  const options = url?.searchParams.getAll('options').at(-1) || config.options || process.env.PGOPTIONS;
  url?.searchParams.delete('options');
  return {
    ...config,
    connectionString: url?.href,
    application_name: 'rivet-workflow-events-read',
    connectionTimeoutMillis: 1000,
    statement_timeout: 5000,
    query_timeout: 6000,
    options: [options, '-c default_transaction_read_only=on -c work_mem=4096'].filter(Boolean).join(' '),
  };
}

/** Used only when creating or upgrading settings that predate UI retention. */
export function legacyWorkflowEventRetentionDays(env: NodeJS.ProcessEnv = process.env) {
  const days = Number(env.RIVET_WORKFLOW_EVENTS_RETENTION_DAYS?.trim() || 30);
  if (!Number.isInteger(days) || days < 1 || days > 3650) throw new Error('Event retention must be 1–3650 days.');
  return days;
}
