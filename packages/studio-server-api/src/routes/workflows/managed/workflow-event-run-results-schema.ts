export const WORKFLOW_EVENT_RUN_RESULTS_SCHEMA_SQL = `
CREATE TABLE workflow_event_run_results (
  source TEXT NOT NULL,
  root_project_id TEXT NOT NULL,
  root_run_id TEXT NOT NULL,
  result TEXT NOT NULL CHECK (result IN ('successful', 'failed', 'no-final-result')),
  duration_ms DOUBLE PRECISION NULL CHECK (duration_ms >= 0 AND duration_ms < 'Infinity'::double precision),
  finalized_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  created_xid XID8 NOT NULL DEFAULT pg_current_xact_id(),
  transaction_epoch TIMESTAMPTZ NOT NULL DEFAULT pg_postmaster_start_time(),
  last_recorded_at TIMESTAMPTZ NULL,
  unresolved_operations JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(unresolved_operations) = 'array' AND jsonb_array_length(unresolved_operations) <= 32),
  unresolved_overflow BOOLEAN NOT NULL DEFAULT false,
  PRIMARY KEY (source, root_project_id, root_run_id)
);
CREATE INDEX workflow_event_run_results_retention_idx ON workflow_event_run_results(last_recorded_at);
CREATE INDEX workflow_event_run_results_unresolved_idx ON workflow_event_run_results(finalized_at,source,root_project_id,root_run_id) WHERE jsonb_array_length(unresolved_operations)>0;
`;
