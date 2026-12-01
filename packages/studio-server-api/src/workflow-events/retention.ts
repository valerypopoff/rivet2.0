import type { Pool } from 'pg';
import type { ManagedWorkflowMaintenanceTask } from '../routes/workflows/managed/maintenance.js';
import { readLiveWorkflowEventSettings } from './settings.js';
import { recordStudioMetrics } from '../metrics.js';

const RETENTION_BATCH_ROWS = 10000;

export function createWorkflowEventRetention(pool: Pool): ManagedWorkflowMaintenanceTask {
  return async (lease) => {
    const { retentionDays } = readLiveWorkflowEventSettings();
    const client = await pool.connect();
    let discard = false;
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL statement_timeout = '5s'");
      await lease.assertCurrent(client);
      const deleted = await client.query(
        `DELETE FROM public.workflow_events WHERE event_id IN (SELECT event_id FROM public.workflow_events WHERE recorded_at < NOW() - ($1::int * INTERVAL '1 day') ORDER BY recorded_at,event_id LIMIT $2)`,
        [retentionDays, RETENTION_BATCH_ROWS],
      );
      const lag = await client.query<{ seconds: string }>(
        `SELECT GREATEST(0,EXTRACT(EPOCH FROM (NOW() - ($1::int * INTERVAL '1 day')) - recorded_at))::text AS seconds FROM public.workflow_events WHERE recorded_at < NOW() - ($1::int * INTERVAL '1 day') ORDER BY recorded_at,event_id LIMIT 1`,
        [retentionDays],
      );
      await client.query('COMMIT');
      recordStudioMetrics((metrics) =>
        metrics.recordWorkflowEventRetention(deleted.rowCount ?? 0, Number(lag.rows[0]?.seconds ?? 0)),
      );
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        discard = true;
      }
      throw error;
    } finally {
      client.release(discard);
    }
  };
}
