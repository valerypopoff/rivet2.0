export const WORKFLOW_EVENT_READER_LIMIT = 1;
export const WORKFLOW_EVENT_WRITER_LIMIT = 4;

/** Used only when creating or upgrading settings that predate UI retention. */
export function legacyWorkflowEventRetentionDays(env: NodeJS.ProcessEnv = process.env) {
  const days = Number(env.RIVET_WORKFLOW_EVENTS_RETENTION_DAYS?.trim() || 30);
  if (!Number.isInteger(days) || days < 1 || days > 3650) throw new Error('Event retention must be 1–3650 days.');
  return days;
}
