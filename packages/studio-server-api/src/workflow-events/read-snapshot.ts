import type { PoolClient, QueryResultRow } from 'pg';
import { EventQueryError } from './query-definition.js';

export function isEventReadTimeout(error: unknown) {
  return (
    error instanceof Error && (('code' in error && error.code === '57014') || error.message === 'Query read timeout')
  );
}

// Multi-statement analytics share one reader, one database snapshot and one timeout.
// The read owner destroys the connection (and rolls back) on every error.
export async function beginEventRead(client: PoolClient, deadline: number, check: () => void) {
  const timeout = () => new EventQueryError('The query timed out. Try a shorter time range or more specific filters.');
  const remaining = () => {
    check();
    const ms = Math.floor(deadline - performance.now());
    if (ms <= 0) throw timeout();
    return ms;
  };
  remaining();
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  return async <T extends QueryResultRow>(text: string, values: unknown[] = []) => {
    try {
      await client.query("SELECT set_config('statement_timeout',$1,true)", [String(remaining())]);
      remaining();
      const result = await client.query<T>(text, values);
      remaining();
      return result.rows;
    } catch (error) {
      // A database timeout can win the race with our local deadline. Both
      // must let the dashboard viewer shorten the range and retry.
      if (!isEventReadTimeout(error)) throw error;
      check();
      throw timeout();
    }
  };
}
