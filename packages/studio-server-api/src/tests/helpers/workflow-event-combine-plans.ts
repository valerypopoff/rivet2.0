import assert from 'node:assert/strict';
import type { Pool, PoolClient } from 'pg';
import type { CombineQuery } from '@valerypopoff/rivet-studio-server-shared/workflow-events-combine.js';
import { combinePlannerSql } from '../../workflow-events/combine-read.js';
import { testEventStore } from './workflow-event-store.js';

export type PlanNode = {
  'Node Type': string;
  'Relation Name'?: string;
  'Index Name'?: string;
  'Actual Loops': number;
  'Actual Rows': number;
  'Rows Removed by Filter'?: number;
  'Rows Removed by Join Filter'?: number;
  'Temp Written Blocks': number;
  'Shared Hit Blocks': number;
  'Shared Read Blocks': number;
  Plans?: PlanNode[];
};

export async function explainEventRead(db: Pool | PoolClient, text: string, values?: unknown[]) {
  const result = await db.query<{ 'QUERY PLAN': [{ Plan: PlanNode; 'Execution Time': number }] }>(
    'EXPLAIN (ANALYZE, BUFFERS, TIMING OFF, FORMAT JSON) ' + text,
    values,
  );
  const { Plan: root, 'Execution Time': ms } = result.rows[0]!['QUERY PLAN'][0];
  const nodes = [root];
  for (const node of nodes) nodes.push(...(node.Plans ?? []));
  return { nodes, root, ms };
}

// Record the actual read once. Replaying its statements after it settles
// keeps EXPLAIN overhead out of the five-second deadline and sample time.
export async function inspectCombine(pool: Pool, query: CombineQuery, rejection?: RegExp) {
  const statements: { text: string; values?: unknown[]; columns: string[] }[] = [];
  const start = performance.now();
  const client = await pool.connect();
  try {
    const store = testEventStore(async (text, values) => {
      const result = await client.query(text, values);
      if (result.command === 'SELECT' && result.fields[0]?.name !== 'set_config')
        statements.push({ text, values, columns: result.fields.map((f) => f.name) });
      return result;
    });
    const read = store.combine(query);
    const result = rejection ? await assert.rejects(read, rejection) : await read;
    const elapsed = Math.round(performance.now() - start);
    if (rejection) await client.query('ROLLBACK');
    assert.ok(statements.length, 'Expected Combine to read events');
    await client.query('BEGIN READ ONLY');
    await client.query(combinePlannerSql);
    const plans = [];
    for (const { text, values, columns } of statements)
      plans.push({ columns, ...(await explainEventRead(client, text, values)) });
    await client.query('ROLLBACK');
    return { result, elapsed, plans };
  } finally {
    client.release(true);
  }
}
