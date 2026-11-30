import type { Pool, PoolClient } from 'pg';
import { publicationPreparationBudget } from '../publication-inspector.js';

/** Short metadata leases only; never retain a lease across object IO or worker work. */
export async function readPublicationMetadata<T>(pool: Pool, read: (client: PoolClient) => Promise<T>): Promise<T> {
  const { signal } = publicationPreparationBudget();
  const client = await pool.connect();
  let failed: Error | undefined;
  let began = false;
  try {
    signal.throwIfAborted();
    await client.query('BEGIN');
    began = true;
    const result = await read(budgetedPublicationClient(client));
    signal.throwIfAborted();
    await client.query('COMMIT');
    began = false;
    return result;
  } catch (error) {
    if (began) {
      try {
        await client.query('ROLLBACK');
      } catch {
        failed = new Error('Publication metadata transaction did not settle.');
      }
    }
    throw error;
  } finally {
    client.release(failed);
  }
}

function budgetedPublicationClient(client: PoolClient): PoolClient {
  return new Proxy(client, {
    get(target, property) {
      if (property === 'query') return async (text: string, values?: unknown[]) => {
        const { remainingMs } = publicationPreparationBudget();
        await target.query("SELECT set_config('statement_timeout', $1, true), set_config('lock_timeout', $2, true)", [
          `${remainingMs}ms`,
          `${Math.min(5_000, remainingMs)}ms`,
        ]);
        return target.query(text, values);
      };
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
