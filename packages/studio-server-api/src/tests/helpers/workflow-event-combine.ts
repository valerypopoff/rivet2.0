import assert from 'node:assert/strict';
import type { Pool, PoolClient } from 'pg';
import type { CombineQuery, CombineSource } from '@valerypopoff/rivet-studio-server-shared/workflow-events-combine.js';
import type { WorkflowEventStore } from '../../workflow-events/store.js';
import { candidateProbe, readCombine } from '../../workflow-events/combine-read.js';
import { compileEventQuery } from '../../workflow-events/query.js';
const data = (...path: string[]) => ({ kind: 'data' as const, path });
export async function verifyCombine(admin: Pool, store: WorkflowEventStore) {
  const now = Date.now(),
    from = new Date(now - 86400000).toISOString(),
    to = new Date(now + 60000).toISOString();
  const source = (id: string): CombineSource => ({
    id,
    label: id,
    selector: { kind: 'event', eventName: id },
    keys: [data('id')],
    fields: [],
    pick: 'latest',
    required: id === 'orders',
  });
  const order = source('orders'),
    payment = source('payments');
  const q: CombineQuery = {
    mode: 'combine',
    from,
    to,
    match: 'fields',
    sources: [order, payment],
    columns: [
      { alias: 'orders', label: 'ID', field: data('id') },
      { alias: 'payments', label: 'Status', field: data('status') },
      { alias: 'payments', label: 'Matches', field: { kind: 'matchCount' } },
    ],
  };
  const query = (over: Partial<CombineQuery> = {}) => store.combine({ ...q, ...over });
  const seed = (name: string, payload: unknown, micro: number, run = 'root') =>
    admin.query(
      `INSERT INTO workflow_events(event_id,recorded_at,event_name,operation_id,source,project_id,root_project_id,metadata,payload)
 VALUES(gen_random_uuid(),$1,$2,gen_random_uuid()::text,'combine-fixture','parent','parent',jsonb_build_object('rootRunId',$3::text,'graphId','g','nodeId','rec','correlationId','shared'),$4::jsonb)`,
      [new Date(now - 2000).toISOString().slice(0, 19) + '.00000' + micro + 'Z', name, run, JSON.stringify(payload)],
    );
  try {
    await seed('orders', { id: 0 }, 1);
    await seed('orders', { id: '0' }, 2);
    await seed('payments', { id: 0, status: 'failed' }, 3);
    await seed('payments', { id: 0, status: null }, 4);
    await seed('payments', { id: false }, 5);
    await seed('payments', { id: null }, 6);
    const base = await query();
    assert.deepEqual(base.invalidKeys, [0, 1]);
    assert.deepEqual(
      base.rows.map((r) => r.cells),
      [
        [['0'], [], [0]],
        [[0], [null], [2]],
      ],
    );
    assert.deepEqual(
      (await query({ sources: [order, { ...payment, pick: 'first', required: true }] })).rows[0]!.cells[1],
      ['failed'],
    );
    assert.equal((await query({ sources: [order, { ...payment, pick: 'all' }] })).rows.length, 3);
    // A valid payment in another hour must not match or affect the match count.
    await admin.query(
      "UPDATE workflow_events SET recorded_at=recorded_at-interval '1 hour' WHERE source='combine-fixture' AND event_name='payments'",
    );
    const split = await query({ timeBucket: { unit: 'hour', timeZone: 'UTC' } });
    assert.deepEqual(
      split.rows.map((row) => row.counts),
      [
        [1, 0],
        [1, 0],
      ],
    );
    assert.equal(split.rows[0]?.bucketStart, new Date(now - 2000).toISOString().slice(0, 13) + ':00:00.000000Z');
    await admin.query(
      "UPDATE workflow_events SET recorded_at=recorded_at+interval '1 hour' WHERE source='combine-fixture' AND event_name='payments'",
    );
    assert.equal(
      (
        await query({
          filter: { field: { alias: 'payments', field: data('status') }, operator: 'eq', value: 'failed' },
        })
      ).rows.length,
      0,
    );
    assert.deepEqual(
      (
        await query({
          sources: [
            order,
            { ...payment, required: true, filter: { field: data('status'), operator: 'eq', value: 'failed' } },
          ],
        })
      ).rows[0]!.cells[1],
      ['failed'],
    );
    assert.deepEqual(
      (
        await query({
          filter: { field: { alias: 'payments', field: { kind: 'matchCount' } }, operator: 'eq', value: 0 },
        })
      ).rows[0]!.cells[0],
      ['0'],
    );
    // Expanding payments must not multiply the selected shipment or drop the optional fourth source.
    const shipment = source('shipments'),
      refund = source('refunds');
    await seed('shipments', { id: 0, status: 'packed' }, 1);
    await seed('shipments', { id: 0, status: 'sent' }, 2);
    const four = await query({
      sources: [order, { ...payment, pick: 'all' }, { ...shipment, required: true }, refund],
      columns: [
        { alias: payment.id, label: 'Payment', field: data('status') },
        { alias: shipment.id, label: 'Shipment', field: data('status') },
        { alias: refund.id, label: 'Refund', field: data('status') },
      ],
    });
    assert.deepEqual(four.rows, [
      { counts: [1, 2, 2, 0], cells: [[null], ['sent'], []] },
      { counts: [1, 2, 2, 0], cells: [['failed'], ['sent'], []] },
    ]);
    await seed('orders', { 'a.b': false, n: 0 }, 7, 'other');
    await seed('payments', { 'a.b': false, n: 0 }, 8, 'other');
    const composite = await query({
      sources: [order, payment].map((s) => ({ ...s, keys: [data('a.b'), data('n')], required: true })),
    });
    assert.deepEqual(composite.rows, [{ counts: [1, 1], cells: [[], [], [1]] }]);
    await admin.query(
      "UPDATE workflow_events SET project_id='child' WHERE source='combine-fixture' AND event_name='payments'",
    );
    assert.equal(
      (await query({ match: 'run', sources: [order, payment].map((s) => ({ ...s, keys: [], required: true })) })).rows
        .length,
      2,
    );
    const node = { kind: 'node' as const, projectId: 'child', graphId: 'g', nodeId: 'rec' };
    assert.equal((await query({ sources: [order, { ...payment, selector: node, required: true }] })).rows.length, 1);
    assert.ok((await store.combineFields({ mode: 'combine', selector: node, from, to })).fields.length);
    // Root-only outcomes resolve through emitting children. Existing null and an absent alias stay distinguishable.
    const runField = { kind: 'metadata' as const, name: 'runDurationMs' as const };
    const withTime = { columns: [{ alias: payment.id, label: 'Duration', field: runField }] };
    assert.deepEqual(
      (await query(withTime)).rows.map((r) => r.cells[0]),
      [[], [null]],
    );
    await admin.query(
      "INSERT INTO workflow_event_run_results(source,root_project_id,root_run_id,result,duration_ms,last_recorded_at) VALUES('combine-fixture','parent','root','successful',0,clock_timestamp())",
    );
    assert.deepEqual(
      (
        await query({
          ...withTime,
          filter: { field: { alias: payment.id, field: runField }, operator: 'eq', value: 0 },
        })
      ).rows.map((r) => r.cells[0]),
      [[0]],
    );
    const baseExpanded = await query({
      sources: [
        { ...payment, pick: 'all', required: true },
        { ...order, required: false },
      ],
      columns: [{ alias: payment.id, label: 'Payment ID', field: data('id') }],
    });
    assert.ok(baseExpanded.rows.some((r) => r.counts[0] === 2));
    // Two invocations of the same node can supply different parts of one business report.
    await seed('parts', { A: 42 }, 1, 'parts');
    await seed('parts', { B: 'done' }, 2, 'parts');
    const parts = [order, payment].map((s, i) => ({
      ...s,
      keys: [],
      required: true,
      selector: { kind: 'node' as const, projectId: 'parent', graphId: 'g', nodeId: 'rec' },
      filter: { field: data(i ? 'B' : 'A'), operator: 'exists' as const },
    }));
    assert.deepEqual(
      (
        await query({
          match: 'run',
          sources: parts,
          columns: [
            { alias: order.id, label: 'A', field: data('A') },
            { alias: payment.id, label: 'B', field: data('B') },
          ],
        })
      ).rows,
      [{ counts: [1, 1], cells: [[42], ['done']] }],
    );
    // UUID breaks exact timestamp ties in the same direction as first/latest.
    await admin.query(`INSERT INTO workflow_events(event_id,recorded_at,event_name,operation_id,source,project_id,root_project_id,metadata,payload)
    SELECT ('00000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,statement_timestamp(),'ties','tie-'||i,'combine-fixture','p','p','{}',jsonb_build_object('id',0,'v',i) FROM generate_series(1,2)i`);
    for (const pick of ['first', 'latest'] as const) {
      const row = await query({
        sources: [{ ...order, selector: { kind: 'event', eventName: 'ties' }, pick }, payment],
        columns: [{ alias: order.id, label: 'Tie winner', field: data('v') }],
      });
      assert.deepEqual(row.rows[0]?.cells, [[pick === 'latest' ? 2 : 1]]);
    }
    const client = await admin.connect();
    let inserted = false;
    try {
      const wrapped = {
        query: async (text: string, values?: unknown[]) => {
          const r = await client.query(text, values);
          if (!inserted && text.startsWith('SELECT event_id FROM')) {
            inserted = true;
            await seed('payments', { id: '0', status: 'late' }, 9);
          }
          return r;
        },
      };
      const frozen = await readCombine(wrapped as PoolClient, q, performance.now() + 5000, () => {});
      assert.deepEqual(frozen.rows.find((r) => r.cells[0]?.[0] === '0')!.cells[1], []);
    } finally {
      client.release(true);
    }
    assert.deepEqual((await query()).rows.find((r) => r.cells[0]?.[0] === '0')!.cells[1], ['late']);
    await admin.query(`INSERT INTO workflow_events(event_id,event_name,operation_id,source,project_id,root_project_id,metadata,payload)
 SELECT gen_random_uuid(),'busy',gen_random_uuid()::text,'combine-fixture','busy','root','{}',jsonb_build_object('id',n) FROM generate_series(1,5001) n`);
    await admin.query('ANALYZE workflow_events');
    const probe = candidateProbe({ kind: 'node', projectId: 'child', graphId: 'rare', nodeId: 'rare' }, from, to, 42);
    const explain = await admin.query('EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) ' + probe.text, probe.values);
    assert.match(JSON.stringify(explain.rows), /workflow_events_project_time_idx/);
    await assert.rejects(
      query({
        sources: [
          order,
          { ...payment, selector: { kind: 'node', projectId: 'busy', graphId: 'rare', nodeId: 'rare' } },
        ],
      }),
      /Too many candidate/,
    );
    const bulk = async (name: string, count: number, bytes: number, random = false) =>
      admin.query(
        `INSERT INTO workflow_events(event_id,event_name,operation_id,source,project_id,root_project_id,metadata,payload)
   SELECT gen_random_uuid(),$1,gen_random_uuid()::text,'combine-fixture','limits','limits','{}',jsonb_build_object('id',1,'v',CASE WHEN $4 THEN (SELECT string_agg(md5(n::text||'-'||i::text),'') FROM generate_series(1,$3::int/32)i) ELSE repeat('a',$3) END) FROM generate_series(1,$2::int)n`,
        [name, count, bytes, random],
      );
    const named = (s: CombineSource, eventName: string) => ({ ...s, selector: { kind: 'event' as const, eventName } });
    await bulk('limit-base', 1, 64000);
    await bulk('limit-children', 2000, 0);
    const pair = [named(order, 'limit-base'), { ...named(payment, 'limit-children'), pick: 'all' as const }];
    await assert.rejects(
      query({ sources: pair, columns: [{ alias: order.id, field: data('v'), label: 'Repeated' }] }),
      /4 MiB/,
    );
    // Inspect a populated completion ledger as well as the event table. Only the admitted roots matter.
    await admin.query(`UPDATE workflow_events SET metadata=jsonb_build_object('rootRunId',event_id::text)
      WHERE event_name='limit-children'`);
    await admin.query(`INSERT INTO workflow_event_run_results(source,root_project_id,root_run_id,result,duration_ms)
      SELECT 'combine-fixture','limits',event_id::text,'successful',1 FROM workflow_events WHERE event_name='limit-children'
      UNION ALL SELECT 'combine-fixture','limits',n::text,'successful',1 FROM generate_series(1,18000)n`);
    await admin.query('ANALYZE workflow_event_run_results');
    const page = compileEventQuery(
      { mode: 'events', from, to, eventName: 'limit-children', includeRunMetadata: true, limit: 100 },
      (await admin.query('SELECT pg_current_snapshot()::text AS snapshot, pg_postmaster_start_time()::text AS epoch'))
        .rows[0],
    );
    const plan = (await admin.query('EXPLAIN (ANALYZE,FORMAT JSON) ' + page.text, page.values)).rows[0]['QUERY PLAN'][0]
      .Plan;
    // EXPLAIN ANALYZE reports rows per loop. Count probes as well so repeated
    // misses cannot disguise an unbounded number of completion lookups.
    function checkCompletionPlan(root: Record<string, unknown>, limit: number) {
      let observed = false;
      function visit(node: Record<string, unknown>) {
        if (node['Relation Name'] === 'workflow_event_run_results' && Number(node['Actual Loops']) > 0) {
          observed = true;
          const loops = Number(node['Actual Loops']);
          const rows = Number(node['Actual Rows']) + Number(node['Rows Removed by Filter'] ?? 0);
          assert.ok(
            loops * Math.max(1, rows) <= limit,
            `Completion scan exceeded ${limit}: ${loops} loops, ${rows} rows per loop`,
          );
        }
        for (const child of (node.Plans ?? []) as Record<string, unknown>[]) visit(child);
      }
      visit(root);
      assert.ok(observed, 'Expected an executed completion lookup');
    }
    checkCompletionPlan(plan, 101);
    const observed = await admin.connect();
    const completionQueries: { sql: string; params?: unknown[] }[] = [];
    try {
      const wrapped = {
        query: async (sql: string, params?: unknown[]) => {
          if (/\bFROM workflow_event_run_results\b/.test(sql)) completionQueries.push({ sql, params });
          return observed.query(sql, params);
        },
      } as PoolClient;
      const full = await readCombine(
        wrapped,
        {
          ...q,
          sources: [pair[0]!, { ...pair[1]!, filter: { field: runField, operator: 'exists' } }],
          ...withTime,
          filter: { field: { alias: payment.id, field: runField }, operator: 'eq', value: 1 },
        },
        performance.now() + 5000,
        () => {},
      );
      assert.equal(full.rows.length, 2000);
      // Reproduce the planner setting after the timed read so EXPLAIN overhead
      // cannot consume the report's own deadline. The fixture is unchanged.
      assert.ok(completionQueries.length, 'Expected Combine to consult stored completions');
      await observed.query('BEGIN READ ONLY');
      await observed.query('SET LOCAL max_parallel_workers_per_gather=0');
      for (const { sql, params } of completionQueries) {
        const plan = await observed.query('EXPLAIN (ANALYZE, FORMAT JSON) ' + sql, params);
        checkCompletionPlan(plan.rows[0]['QUERY PLAN'][0].Plan, 2000);
      }
      await observed.query('ROLLBACK');
    } finally {
      observed.release(true);
    }
    await bulk('limit-children', 1, 0);
    await assert.rejects(query({ sources: pair }), /2,000/);
    for (const random of [false, true]) {
      await bulk('width' + random, 140, 62000, random);
      await assert.rejects(query({ sources: [order, named(payment, 'width' + random)] }), /8 MiB/);
    }
    // Very wide payloads cost no payload budget in a metadata-only report.
    const meta = { kind: 'metadata' as const, name: 'projectId' as const };
    const lean = [named(order, 'widthtrue'), named(payment, 'widthfalse')].map((s) => ({ ...s, keys: [meta] }));
    assert.deepEqual(
      (await query({ sources: lean, columns: [{ alias: order.id, field: meta, label: 'Project' }] })).rows[0]!.counts,
      [140, 140],
    );
    // Build byte-exact fixtures with legal event sizes. One ASCII character adds one logical byte.
    const pad = async (name: string, extra: number, n: number) =>
      admin.query(
        `WITH sized AS (SELECT event_id,row_number() OVER(ORDER BY event_id) AS i FROM workflow_events WHERE event_name=$1)
      UPDATE workflow_events e SET payload=jsonb_set(payload,'{v}',to_jsonb(repeat('x',($2::int/$3::int+CASE WHEN sized.i<=($2::int%$3::int) THEN 1 ELSE 0 END)::int))) FROM sized WHERE sized.event_id=e.event_id`,
        [name, extra, n],
      );
    const addOne = async (name: string) =>
      admin.query(
        `UPDATE workflow_events SET payload=jsonb_set(payload,'{v}',to_jsonb((payload->>'v')||'x'))
      WHERE event_id=(SELECT event_id FROM workflow_events WHERE event_name=$1 LIMIT 1)`,
        [name],
      );
    const oneSource = (name: string): Partial<CombineQuery> => ({
      sources: [{ ...named(order, name), pick: 'all' }, named(payment, 'no-matching-fixture')],
      columns: [{ alias: order.id, label: 'Value', field: data('v') }],
    });
    await bulk('exact-input', 160, 0);
    const initial = await admin.query(
      "SELECT sum(octet_length(event_name)+octet_length(payload::text))::int AS n FROM workflow_events WHERE event_name='exact-input'",
    );
    await pad('exact-input', 8 * 1024 * 1024 - initial.rows[0].n, 160);
    const inputCase = {
      ...oneSource('exact-input'),
      columns: [{ alias: order.id, label: 'Count', field: { kind: 'matchCount' as const } }],
    };
    assert.equal((await query(inputCase)).rows.length, 160);
    await addOne('exact-input');
    await assert.rejects(query(inputCase), /8 MiB/);
    await bulk('exact-response', 80, 0);
    const outputCase = oneSource('exact-response');
    await pad('exact-response', 4 * 1024 * 1024 - Buffer.byteLength(JSON.stringify(await query(outputCase))), 80);
    assert.equal(Buffer.byteLength(JSON.stringify(await query(outputCase))), 4 * 1024 * 1024);
    await addOne('exact-response');
    await assert.rejects(query(outputCase), /4 MiB/);
    await bulk('same-scope', 2500, 0);
    const shared = [order, payment].map((s) => named(s, 'same-scope'));
    assert.deepEqual((await query({ sources: shared })).rows[0]!.counts, [2500, 2500]);
    await bulk('same-scope', 1, 0);
    await assert.rejects(query({ sources: shared }), /Too many candidate/);
    console.log('Combine PostgreSQL checks passed, including indexed discovery and snapshot consistency.');
  } finally {
    await admin.query("DELETE FROM workflow_event_run_results WHERE source='combine-fixture'");
    await admin.query("DELETE FROM workflow_events WHERE source='combine-fixture'");
  }
}
