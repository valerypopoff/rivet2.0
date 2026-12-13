import type { Pool, PoolClient, QueryResultRow } from 'pg';
import { createHttpError } from '../../../utils/httpError.js';

const admitted = new WeakMap<Pool, number>();
export const REFERENCE_QUERY_TIMEOUT_MS = 5_000;

// Promise continuations can run before an overdue timeout callback.
export function remainingReferenceTime(deadline: number): number {
  const remaining = Math.ceil(deadline - performance.now());
  if (remaining <= 0) throw createHttpError(503, 'Reference checking timed out. Try again shortly.');
  return remaining;
}

/** The caller may stop waiting. The owner still settles the underlying work. */
export function waitForReferenceWork<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    if (signal.aborted) abort();
  });
}

/** No unbounded admission queue, abandoned query, or leaked transaction-local settings. */
export async function queryReferences<Row extends QueryResultRow>(
  pool: Pool,
  sql: string,
  values: unknown[],
  signal: AbortSignal,
  options: { timeoutMs?: number; write?: boolean } = {},
): Promise<Row[]> {
  const timeoutMs = options.timeoutMs ?? REFERENCE_QUERY_TIMEOUT_MS;
  signal.throwIfAborted();
  if ((admitted.get(pool) ?? 0) >= 2) throw createHttpError(503, 'Reference checks are busy. Try again shortly.');
  const deadline = performance.now() + timeoutMs;
  const timeout = AbortSignal.timeout(timeoutMs);
  const bounded = AbortSignal.any([signal, timeout]);
  let acquisition: Promise<PoolClient> | undefined;
  let client: PoolClient | undefined;
  let completed = false;
  const freeSlot = () => admitted.set(pool, (admitted.get(pool) ?? 1) - 1);
  admitted.set(pool, (admitted.get(pool) ?? 0) + 1);
  try {
    acquisition = pool.connect();
    const lease = await waitForReferenceWork(acquisition, bounded);
    client = lease;
    const query = <T extends QueryResultRow>(text: string, params?: unknown[]) => {
      // A result can arrive just before cancellation, including immediately before COMMIT.
      bounded.throwIfAborted();
      remainingReferenceTime(deadline);
      return waitForReferenceWork(lease.query<T>(text, params), bounded);
    };
    await query(options.write ? 'BEGIN' : 'BEGIN READ ONLY');
    await query("SELECT set_config('statement_timeout', $1, true)", [String(remainingReferenceTime(deadline))]);
    const result = await query<Row>(sql, values);
    await query(options.write ? 'COMMIT' : 'ROLLBACK');
    bounded.throwIfAborted();
    remainingReferenceTime(deadline);
    completed = true;
    return result.rows;
  } catch (error) {
    signal.throwIfAborted();
    if (timeout.aborted || (error as { code?: string })?.code === '57014')
      throw createHttpError(503, 'Reference checking timed out. Try again shortly.');
    throw error;
  } finally {
    if (acquisition && !client) {
      // Cancellation can win even when connect() has already resolved. Keep the
      // slot until the original promise fails or its unclaimed lease is destroyed.
      void acquisition.then((lease) => {
        lease.release(true);
        freeSlot();
      }, freeSlot);
    } else {
      client?.release(completed ? undefined : true);
      freeSlot();
    }
  }
}
