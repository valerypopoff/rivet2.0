import assert from 'node:assert/strict';
import type { Pool } from 'pg';
import type { CombineQuery, CombineSource } from '@valerypopoff/rivet-studio-server-shared/workflow-events-combine.js';
import type { WorkflowEventStore } from '../../workflow-events/store.js';
import { candidateProbe, combineCandidateLimit } from '../../workflow-events/combine-read.js';
import { compileEventQuery } from '../../workflow-events/query.js';
import { rowCountInputs, testEventStore } from './workflow-event-store.js';
import { explainEventRead, inspectCombineRead, type PlanNode } from './workflow-event-combine-plans.js';

const data = (...path: string[]) => ({ kind: 'data' as const, path });
export async function verifyCombine(admin: Pool, store: WorkflowEventStore) {
  const from = '2026-11-01T00:00:00Z',
    to = '2026-11-02T00:00:00Z';
  const hour = '2026-11-01T05:00:00.000000Z';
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
       VALUES(gen_random_uuid(),$1::timestamptz + $2::int*interval '1 microsecond',$3,gen_random_uuid()::text,
         'combine-fixture','parent','parent',jsonb_build_object('rootRunId',$4::text,'graphId','g','nodeId','rec','correlationId','shared'),$5::jsonb)`,
      [hour, micro, name, run, JSON.stringify(payload)],
    );
  try {
    await seed('orders', { id: 0 }, 1);
    await seed('orders', { id: '0' }, 2);
    await seed('payments', { id: 0, status: 'failed' }, -2);
    await seed('payments', { id: 0, status: null }, -1);
    await seed('payments', { id: false }, 5);
    await seed('payments', { id: null }, 6);
    const compare = (definition: CombineQuery) =>
      store.compare(rowCountInputs(definition), new AbortController().signal, () => {});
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
      (await query({ sources: [order, { ...payment, pick: 'first', required: true }] })).rows.map((r) => r.cells),
      [[[0], ['failed'], [2]]],
    );
    // Interleave sources. A summary provides the calendar, even when it comes second.
    const timeBucket = { unit: 'day' as const, timeZone: 'UTC' };
    const sources = rowCountInputs({ ...q, timeBucket });
    const summary = {
      label: 'Payments',
      query: { mode: 'summary' as const, eventName: 'payments', from, to, timeBucket },
    };
    const mixed = await store.compare(
      [sources[0]!, summary, ...sources.slice(1)],
      new AbortController().signal,
      () => {},
    );
    assert.deepEqual(mixed.rows, [{ bucketStart: '2026-11-01T00:00:00.000000Z', counts: ['1', '4', '2', '1'] }]);
    // A result condition still needs the first/last event, even when no cells are returned.
    const failed = { field: { alias: payment.id, field: data('status') }, operator: 'eq' as const, value: 'failed' };
    const first = await compare({ ...q, sources: [order, { ...payment, pick: 'first' }], filter: failed });
    assert.equal(first.excluded, true);
    assert.deepEqual(first.rows[0]?.counts, ['0', '1', '1']);
    assert.deepEqual((await compare({ ...q, filter: failed })).rows[0]?.counts, ['0', '0', '0']);
    assert.deepEqual((await compare({ ...q, sources: [order, { ...payment, pick: 'all' }] })).rows[0]?.counts, [
      '1',
      '3',
      '2',
    ]);
    // Both numeric payments arrived just before the hour. Neither matches an order in the next hour.
    const split = await query({ timeBucket: { unit: 'hour', timeZone: 'UTC' } });
    assert.deepEqual(
      split.rows.map((row) => row.counts),
      [
        [1, 0],
        [1, 0],
      ],
    );
    assert.equal(split.rows[0]?.bucketStart, hour);
    assert.equal((await query({ filter: failed })).rows.length, 0);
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
      sources: [order, { ...payment, pick: 'all' }, shipment, refund],
      columns: [
        { alias: payment.id, label: 'Payment', field: data('status') },
        { alias: shipment.id, label: 'Shipment', field: data('status') },
        { alias: refund.id, label: 'Refund', field: data('status') },
      ],
    });
    assert.deepEqual(four.rows, [
      { counts: [1, 0, 0, 0], cells: [[], [], []] },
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
    assert.deepEqual(baseExpanded.invalidKeys, [2, 1]);
    assert.deepEqual(
      baseExpanded.rows.map((r) => [r.cells[0]![0], ...r.counts]),
      [
        [false, 1, 0],
        [0, 2, 1],
        [0, 2, 1],
      ],
    );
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
    await admin.query(
      `INSERT INTO workflow_events(event_id,recorded_at,event_name,operation_id,source,project_id,root_project_id,metadata,payload)
    SELECT ('00000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,$1,'ties','tie-'||i,'combine-fixture','p','p','{}',jsonb_build_object('id',0,'v',i) FROM generate_series(1,2)i`,
      [hour],
    );
    for (const pick of ['first', 'latest'] as const) {
      const row = await query({
        sources: [{ ...order, selector: { kind: 'event', eventName: 'ties' }, pick }, payment],
        columns: [{ alias: order.id, label: 'Tie winner', field: data('v') }],
      });
      assert.deepEqual(row.rows[0]?.cells, [[pick === 'latest' ? 2 : 1]]);
    }
    const named = (s: CombineSource, eventName: string) => ({ ...s, selector: { kind: 'event' as const, eventName } });
    const rollback = {
      from: '2009-11-01T00:00:00Z',
      to: '2009-11-02T00:00:00Z',
      timeBucket: { unit: 'day' as const, timeZone: 'America/St_Johns' },
    };
    const nov = '2009-11-01T03:30:00.000000Z',
      oct = '2009-10-31T02:30:00.000000Z';
    // The first occurrence of Nov 1 falls just beyond the first candidate
    // page. It still belongs to the same group and consumes the same limit.
    await admin.query(
      `INSERT INTO workflow_events(event_id,recorded_at,event_name,operation_id,source,project_id,root_project_id,metadata,payload)
       SELECT gen_random_uuid(),CASE i WHEN 1 THEN timestamptz '2009-11-01 02:30:20Z'
         WHEN 2 THEN timestamptz '2009-11-01 03:10:00Z'
         WHEN $1::int THEN timestamptz '2009-11-01 05:00:00Z'
         ELSE timestamptz '2009-11-01 04:00:00Z' END,
         'midnight',gen_random_uuid()::text,'combine-fixture','busy','p','{}','{"id":1}'
       FROM generate_series(1,$1::int) i`,
      [combineCandidateLimit + 2],
    );
    const midnight = { ...rollback, sources: [{ ...named(order, 'midnight'), pick: 'first' as const }, payment] };
    const exact = await query({ ...midnight, to: '2009-11-01T05:00:00Z' });
    assert.deepEqual(
      exact.rows.map((r) => [r.bucketStart, r.counts[0]]),
      [
        [oct, 1],
        [nov, combineCandidateLimit],
      ],
    );
    await assert.rejects(query(midnight), /day.*25,000/);
    // Reuse the same high-volume project to test node admission before its graph/node filter.
    await admin.query('ANALYZE workflow_events');
    const probe = candidateProbe({ kind: 'node', projectId: 'child', graphId: 'rare', nodeId: 'rare' }, from, to, 42);
    const probePlan = await explainEventRead(admin, probe.text, probe.values);
    assert.ok(probePlan.nodes.some((node) => node['Index Name'] === 'workflow_events_project_time_idx'));
    await assert.rejects(
      query({
        from: rollback.from,
        to: rollback.to,
        sources: [
          order,
          { ...payment, selector: { kind: 'node', projectId: 'busy', graphId: 'rare', nodeId: 'rare' } },
        ],
      }),
      /across all sources.*payments/,
    );
    const bulk = (name: string, count: number, bytes: number, incompressible = false) =>
      admin.query(
        `INSERT INTO workflow_events(event_id,recorded_at,event_name,operation_id,source,project_id,root_project_id,metadata,payload)
         SELECT gen_random_uuid(),$5,$1,gen_random_uuid()::text,'combine-fixture','limits','limits','{}',
           jsonb_build_object('id',1,'v',CASE WHEN $4 THEN
             (SELECT string_agg(md5(n::text||'-'||i::text),'') FROM generate_series(1,$3::int/32)i)
             ELSE repeat('a',$3) END)
         FROM generate_series(1,$2::int)n`,
        [name, count, bytes, incompressible, hour],
      );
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
    // Include missed probes as well as matched rows. EXPLAIN reports rows per loop.
    function checkCompletionPlan(nodes: PlanNode[], limit: number) {
      const lookups = nodes.filter((n) => n['Relation Name'] === 'workflow_event_run_results' && n['Actual Loops'] > 0);
      assert.ok(lookups.length, 'Expected an executed completion lookup');
      for (const node of lookups) {
        const loops = node['Actual Loops'];
        const rows = node['Actual Rows'] + (node['Rows Removed by Filter'] ?? 0);
        assert.ok(
          loops * Math.max(1, rows) <= limit,
          `Completion scan exceeded ${limit}: ${loops} loops, ${rows} rows per loop`,
        );
      }
    }
    checkCompletionPlan((await explainEventRead(admin, page.text, page.values)).nodes, 101);
    const { result: full, plans } = await inspectCombineRead(store.readPool, (db) =>
      db.combine({
        ...q,
        sources: [pair[0]!, { ...pair[1]!, filter: { field: runField, operator: 'exists' } }],
        ...withTime,
        filter: { field: { alias: payment.id, field: runField }, operator: 'eq', value: 1 },
      }),
    );
    assert.equal(full?.rows.length, 2000);
    checkCompletionPlan(
      plans.flatMap((p) => p.nodes),
      2000,
    );

    await bulk('incompressible', 140, 62000, true);
    await assert.rejects(query({ sources: [order, named(payment, 'incompressible')] }), /8 MiB/);
    // Very wide payloads cost no payload budget in a metadata-only report.
    const meta = { kind: 'metadata' as const, name: 'projectId' as const };
    const lean = [order, payment].map((s) => ({ ...named(s, 'incompressible'), keys: [meta] }));
    assert.deepEqual(
      (await query({ sources: lean, columns: [{ alias: order.id, field: meta, label: 'Project' }] })).rows[0]!.counts,
      [140, 140],
    );
    // An unused display column must not force decoding 8+ MiB of unrelated payloads.
    assert.deepEqual((await compare({ ...q, sources: lean })).rows[0]?.counts, ['0', '1', '1']);
    // Build byte-exact fixtures with legal event sizes. One ASCII character adds one logical byte.
    const pad = (name: string, extra: number, n: number) =>
      admin.query(
        `WITH sized AS (
           SELECT event_id,row_number() OVER(ORDER BY event_id) AS i FROM workflow_events WHERE event_name=$1
         )
         UPDATE workflow_events e SET payload=jsonb_set(payload,'{v}',to_jsonb(
           repeat('x',$2::int/$3::int + CASE WHEN sized.i<=($2::int%$3::int) THEN 1 ELSE 0 END)
         )) FROM sized WHERE sized.event_id=e.event_id`,
        [name, extra, n],
      );
    const addOne = (name: string) =>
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
    await assert.rejects(query({ ...inputCase, timeBucket: { unit: 'day', timeZone: 'UTC' } }), /8 MiB/);
    // St. John's rolled back from Nov 1 at 00:01 to Oct 31 at 23:01.
    // These two days exceed the byte budget together and overlap in UTC.
    await admin.query(`WITH numbered AS (
      SELECT event_id,row_number() OVER (ORDER BY event_id) AS i FROM workflow_events WHERE event_name='exact-input'
    ) UPDATE workflow_events e SET recorded_at=CASE
      WHEN i <= 40 THEN timestamptz '2009-11-01 02:30:20Z'
      WHEN i <= 120 THEN timestamptz '2009-11-01 03:10:00Z'
      ELSE timestamptz '2009-11-01 04:00:00Z' END FROM numbered WHERE e.event_id=numbered.event_id`);
    // Three disjoint UTC hours fit separately but exceed the budget together.
    const hours = await query({ ...inputCase, ...rollback, timeBucket: { unit: 'hour', timeZone: 'UTC' } });
    assert.deepEqual(
      hours.rows.map((r) => r.counts[0]),
      Array.from({ length: 160 }, (_, i) => (i < 40 || i >= 120 ? 40 : 80)),
    );
    const folded = await query({ ...inputCase, ...rollback });
    assert.deepEqual(
      folded.rows.map((r) => r.bucketStart),
      Array.from({ length: 160 }, (_, i) => (i < 40 || i >= 120 ? nov : oct)),
    );
    assert.ok(folded.rows.every((r) => r.counts[0] === 80));
    await bulk('exact-response', 80, 0);
    const outputCase = oneSource('exact-response');
    await pad('exact-response', 4 * 1024 * 1024 - Buffer.byteLength(JSON.stringify(await query(outputCase))), 80);
    assert.equal(Buffer.byteLength(JSON.stringify(await query(outputCase))), 4 * 1024 * 1024);
    await addOne('exact-response');
    await assert.rejects(query(outputCase), /4 MiB/);
    // Overlapping aliases consume the shared allowance. Each of the five hours
    // starts a microsecond past the hour and contains one invalid key. The first
    // two hours are both 01:00 in New York when the clocks go back.
    const range = { from: '2026-11-01T05:00:00.000001Z', to: '2026-11-01T10:00:00Z' };
    const perHour = combineCandidateLimit / 10;
    await admin.query(
      `INSERT INTO workflow_events(event_id,recorded_at,event_name,operation_id,source,project_id,root_project_id,metadata,payload)
       SELECT gen_random_uuid(),$1::timestamptz + d*interval '24 hours' + h*interval '1 hour' + n*interval '1 microsecond',
         'same-scope',gen_random_uuid()::text,'combine-fixture','p','p','{}',
         jsonb_build_object('id',CASE WHEN n>1 THEN 1 END,'v',n)
       FROM generate_series(0,1) d CROSS JOIN generate_series(0,4) h CROSS JOIN generate_series(1,$2::int) n`,
      [hour, perHour],
    );
    const shared = [order, payment].map((s) => named(s, 'same-scope'));
    const extra = [...shared, named(shipment, 'one-more')];
    const total = 5 * (perHour - 1);
    assert.deepEqual((await query({ ...range, sources: shared })).rows[0]!.counts, [total, total]);
    const hourly = { ...range, timeBucket: { unit: 'hour' as const, timeZone: 'America/New_York' } };
    const result = await query({ ...hourly, sources: shared });
    assert.deepEqual(result.invalidKeys, [5, 5]);
    assert.deepEqual(
      result.rows.map((r) => [r.bucketStart, ...r.counts]),
      ['09', '08', '07', '06', '05'].map((h) => [`2026-11-01T${h}:00:00.000000Z`, perHour - 1, perHour - 1]),
    );
    // Fill each page exactly. Commit one extra event at the inclusive lower bound
    // after the newer page has joined. Only a fresh read may see the overflow.
    const twoDays: CombineQuery = {
      ...q,
      from: range.from,
      to: '2026-11-03T00:00:00Z',
      timeBucket: { unit: 'day', timeZone: 'UTC' },
      sources: extra,
    };
    const client = await store.readPool.connect();
    let inserted = false;
    try {
      const concurrent = testEventStore(async (text, values) => {
        const result = await client.query(text, values);
        if (!inserted && result.rows[0]?.matches) {
          inserted = true;
          await seed('one-more', { id: 1 }, 1);
        }
        return result;
      });
      const both = await concurrent.combine(twoDays);
      assert.ok(inserted, 'Expected a concurrent insert after the first join');
      assert.deepEqual(
        both.rows.map((r) => [r.bucketStart, ...r.counts]),
        [
          ['2026-11-02T00:00:00.000000Z', total, total, 0],
          ['2026-11-01T00:00:00.000000Z', total, total, 0],
        ],
      );
      assert.deepEqual(both.invalidKeys, [10, 10, 0]);
    } finally {
      client.release(true);
    }
    await assert.rejects(query({ ...range, sources: extra }), /Too many candidate/);
    await assert.rejects(query(twoDays), /day.*25,000/);
    // 201 valid keys per hour expand to 1,005 rows per day. The output budget spans pages.
    await assert.rejects(
      query({
        ...twoDays,
        sources: [{ ...shared[0]!, pick: 'all', filter: { field: data('v'), operator: 'lt', value: 203 } }, shared[1]!],
      }),
      /2,000/,
    );
    console.log('Combine PostgreSQL checks passed, including indexed discovery and snapshot consistency.');
  } finally {
    await admin.query("DELETE FROM workflow_event_run_results WHERE source='combine-fixture'");
    await admin.query("DELETE FROM workflow_events WHERE source='combine-fixture'");
  }
}
