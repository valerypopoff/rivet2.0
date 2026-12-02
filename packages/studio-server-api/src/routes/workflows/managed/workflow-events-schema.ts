export const WORKFLOW_EVENTS_SCHEMA_SQL = `
CREATE TABLE workflow_events (
  event_id UUID PRIMARY KEY,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  event_name TEXT NOT NULL CHECK (length(event_name) BETWEEN 1 AND 128),
  operation_id TEXT NOT NULL UNIQUE,
  source TEXT NOT NULL,
  project_id TEXT NOT NULL,
  root_project_id TEXT NOT NULL,
  metadata JSONB NOT NULL CHECK (jsonb_typeof(metadata) = 'object'),
  payload JSONB NOT NULL CHECK (jsonb_typeof(payload) = 'object')
);
CREATE INDEX workflow_events_time_idx ON workflow_events(recorded_at DESC, event_id DESC);
CREATE INDEX workflow_events_name_time_idx ON workflow_events(event_name, recorded_at DESC, event_id DESC);
CREATE INDEX workflow_events_project_time_idx ON workflow_events(project_id, recorded_at DESC, event_id DESC);
`;
