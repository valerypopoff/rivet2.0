import type { Pool } from 'pg';
import type { ManagedWorkflowMaintenanceTask } from '../routes/workflows/managed/maintenance.js';
import { readLiveWorkflowEventSettings } from './settings.js';
import { recordStudioMetrics } from '../metrics.js';

const RETENTION_BATCH_ROWS = 10000;

export function createWorkflowEventRetention(pool: Pool): ManagedWorkflowMaintenanceTask {
  // Round-robin keyset traversal keeps permanently unknown receipts from starving later runs.
  // This cursor is only a scheduling hint; restarting it never changes cleanup safety.
  let unresolvedCursor: [string, string, string, string] | undefined;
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
      // One statement's snapshot proves no retained event can need these facts.
      // Unknown receipts are retained until positively resolved, never aged out by guesswork.
      await client.query(`DELETE FROM public.workflow_event_run_results WHERE (source,root_project_id,root_run_id) IN (
        SELECT source,root_project_id,root_run_id FROM public.workflow_event_run_results
        WHERE NOT unresolved_overflow AND unresolved_operations='[]'::jsonb
        AND last_recorded_at < COALESCE((SELECT recorded_at FROM public.workflow_events ORDER BY recorded_at,event_id LIMIT 1),'infinity'::timestamptz)
        ORDER BY last_recorded_at LIMIT ${RETENTION_BATCH_ROWS})`);
      const pending = await client.query<{
        source: string;
        root_project_id: string;
        root_run_id: string;
        cursor_time: string;
        unresolved_operations: string[];
      }>(
        `SELECT source,root_project_id,root_run_id,finalized_at::text AS cursor_time,unresolved_operations FROM public.workflow_event_run_results
         WHERE jsonb_array_length(unresolved_operations)>0
         ${unresolvedCursor ? 'AND (finalized_at,source,root_project_id,root_run_id)>($1,$2,$3,$4)' : ''}
         ORDER BY finalized_at,source,root_project_id,root_run_id LIMIT 16`,
        unresolvedCursor,
      );
      for (const row of pending.rows) {
        const found = await client.query<{ operation_id: string; recorded_at: string }>(
          `SELECT operation_id,recorded_at FROM public.workflow_events WHERE operation_id=ANY($1::text[])
           AND source=$2 AND root_project_id=$3 AND metadata->>'rootRunId'=$4`,
          [row.unresolved_operations, row.source, row.root_project_id, row.root_run_id],
        );
        if (!found.rows.length) continue;
        await client.query(
          `UPDATE public.workflow_event_run_results SET
          last_recorded_at=GREATEST(last_recorded_at,(SELECT MAX(recorded_at) FROM public.workflow_events WHERE operation_id=ANY($4::text[]))),
          unresolved_operations=(SELECT COALESCE(jsonb_agg(value),'[]'::jsonb) FROM jsonb_array_elements_text(unresolved_operations) WHERE NOT(value=ANY($4::text[])))
          WHERE source=$1 AND root_project_id=$2 AND root_run_id=$3`,
          [row.source, row.root_project_id, row.root_run_id, found.rows.map((value) => value.operation_id)],
        );
      }
      await client.query('COMMIT');
      const last = pending.rows.at(-1);
      unresolvedCursor = last ? [last.cursor_time, last.source, last.root_project_id, last.root_run_id] : undefined;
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
