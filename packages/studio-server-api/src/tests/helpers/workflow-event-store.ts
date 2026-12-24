import type { Pool } from 'pg';
import { WorkflowEventStore } from '../../workflow-events/store.js';

// Exercise real admission, validation and cleanup. Tests control only SQL replies and client release.
export function testEventStore(
  query: (sql: string, values?: unknown[]) => Promise<{ rows: unknown[]; rowCount?: number | null }>,
  release: (discard: boolean) => void = () => {},
) {
  const pool = { connect: async () => ({ query, release }) } as unknown as Pool;
  return new WorkflowEventStore(pool, pool);
}
