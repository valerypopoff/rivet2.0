import type { Pool } from 'pg';
import type { CombineQuery } from '@valerypopoff/rivet-studio-server-shared/workflow-events-combine.js';
import { WorkflowEventStore } from '../../workflow-events/store.js';

// Exercise real admission, validation and cleanup. Tests control only SQL replies and client release.
export function testEventStore(
  query: (sql: string, values?: unknown[]) => Promise<{ rows: unknown[]; rowCount?: number | null }>,
  release: (discard: boolean) => void = () => {},
) {
  const pool = { connect: async () => ({ query, release }) } as unknown as Pool;
  return new WorkflowEventStore(pool, pool);
}

// Reuse one saved join for the numerator, denominator and complementary count.
export function rowCountInputs(query: CombineQuery) {
  return (['only', 'all', 'matched'] as const).map((rows) => ({ queryId: 'join', label: rows, rows, query }));
}
