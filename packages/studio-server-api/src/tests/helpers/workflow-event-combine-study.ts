import assert from 'node:assert/strict';
import type { Pool } from 'pg';
import type { CombineQuery } from '@valerypopoff/rivet-studio-server-shared/workflow-events-combine.js';
import { combineCandidateLimit } from '../../workflow-events/combine-read.js';
import type { WorkflowEventStore } from '../../workflow-events/store.js';
import { rowCountInputs } from './workflow-event-store.js';
import { inspectCombineRead } from './workflow-event-combine-plans.js';

const tooWide = /8 MiB/;
const tooMany = /Too many candidate/;

export async function measureCombine(admin: Pool, store: WorkflowEventStore) {
  const start = Date.UTC(2026, 0, 1);
  const opens = 300;
  const instant = (n: number) => new Date(start + n * 40_000).toISOString();
  const midnight = (day: number) => new Date(start + day * 86_400_000).toISOString();
  const seed = async (name: string, count: number, groups: number, width = 0) => {
    await admin.query(
      `INSERT INTO workflow_events
      (event_id,recorded_at,event_name,operation_id,source,project_id,root_project_id,metadata,payload)
      SELECT gen_random_uuid(),$1::timestamptz + (n-1)*interval '40 seconds',$2,$2||n,'study',$2,'study',
        jsonb_build_object('graphId','game','nodeId',CASE WHEN n%1000=0 THEN 'rare' ELSE 'busy' END),
        jsonb_build_object('story',jsonb_build_object('id','story','title','Example'||repeat('a',$5),'scenesAmount',24),
        'thread',jsonb_build_object('id',md5((n%$4::int)::text),'userId',n%50,'currentScene',n%24))
      FROM generate_series(1,$3::int)n`,
      [instant(0), name, count, groups, width],
    );
  };
  async function sample<T>(name: string, run: (db: WorkflowEventStore) => Promise<T>, rejection?: RegExp) {
    const elapsed = [];
    for (let i = 0; i < 2; i++) {
      const t = performance.now();
      const read = run(store);
      if (rejection) await assert.rejects(read, rejection);
      else await read;
      elapsed.push(Math.round(performance.now() - t));
    }
    const { result, elapsed: last, plans } = await inspectCombineRead(store.readPool, run, rejection);
    elapsed.push(last);

    const phases = plans.map(({ nodes, root, ms, columns }) => {
      for (const node of nodes) {
        assert.notEqual(node['Node Type'], 'Seq Scan', name);
        assert.notEqual(node['Index Name'], 'workflow_events_time_idx', name);
        // EXPLAIN reports the average number of rejected pairs per loop.
        const pairs = (node['Rows Removed by Join Filter'] ?? 0) * node['Actual Loops'];
        assert.ok(pairs <= combineCandidateLimit, name + ' excessive join comparisons: ' + pairs);
      }
      assert.equal(root['Temp Written Blocks'], 0, name);
      if (columns.includes('through'))
        assert.ok(
          nodes.some((node) => node['Node Type'] === 'Merge Append'),
          name,
        );
      // The oversize fixtures must stop before the first join.
      if (rejection === tooMany || rejection === tooWide) assert.ok(!columns.includes('matches'), name);
      return { ms, hits: root['Shared Hit Blocks'], reads: root['Shared Read Blocks'] };
    });
    console.log('COMBINE_STUDY', JSON.stringify({ name, elapsed, phases, rss: process.memoryUsage().rss }));
    return { result, batches: plans.filter((p) => p.columns.includes('matches')).length };
  }
  async function measure(name: string, q: CombineQuery, rejection?: RegExp) {
    const { result } = await sample(name, (db) => db.combine(q), rejection);
    if (result) assert.equal(result.rows.length, opens, name);
    return result?.rows ?? [];
  }

  async function measureDaily(name: string, q: CombineQuery, days: number, unmatched: number, actions?: number) {
    const full = await sample(name, (db) => db.combine(q));
    const inputs = rowCountInputs(q);
    const counts = await sample('compare-' + days, (db) => db.compare(inputs, new AbortController().signal, () => {}));
    assert.ok(full.batches > 0);
    assert.equal(counts.batches, full.batches, 'All three counts must share one join per batch');
    const rows = full.result!.rows;
    assert.equal(rows.length, opens);
    assert.equal(counts.result!.rows.length, days);
    const perDay = opens / days;
    for (let day = 0; day < days; day++) {
      const bucketStart = midnight(day).replace('.000Z', '.000000Z');
      // The joined table is newest first, the comparison is chronological.
      const end = opens - day * perDay;
      const slice = rows.slice(end - perDay, end);
      assert.ok(slice.every((row) => row.bucketStart === bucketStart));
      assert.equal(slice.filter((row) => !row.counts[1]).length, unmatched);
      if (actions !== undefined)
        assert.equal(
          slice.reduce((n, row) => n + row.counts[1]!, 0),
          actions,
        );
      assert.deepEqual(counts.result!.rows[day], {
        bucketStart,
        counts: [unmatched, perDay, perDay - unmatched].map(String),
      });
    }
    return rows;
  }

  const source = (id: string): CombineQuery['sources'][number] => ({
    id,
    label: id,
    selector: { kind: 'event', eventName: id },
    keys: [{ kind: 'data', path: ['thread', 'id'] }],
    fields: [],
    required: id === 'pregen',
    pick: 'first',
  });
  const pregen = source('pregen'),
    gen = source('gen');
  // Every range includes all opens. Each 40-second step admits one more action.
  const query = (candidates: number, other = gen): CombineQuery => ({
    mode: 'combine',
    from: instant(0),
    to: instant(candidates - opens),
    match: 'fields',
    sources: [pregen, other],
    columns: [pregen, other].map(({ id }) => ({ alias: id, label: id, field: { kind: 'time' } })),
  });
  // Check the planner while a single source dominates the table, then
  // repeat with other high-volume sources competing in the same range.
  await seed('pregen', opens, opens);
  await seed('gen', 100_000, 240);
  await admin.query('ANALYZE workflow_events');
  await measure('hour-hot', { ...query(combineCandidateLimit), timeBucket: { unit: 'hour', timeZone: 'UTC' } });
  await seed('distinct', combineCandidateLimit, combineCandidateLimit);
  await seed('wide', opens, 100, 60_000);
  await admin.query('ANALYZE workflow_events');
  for (const n of [5000, combineCandidateLimit]) {
    await measure('repeat-' + n, query(n));
    await measure('distinct-' + n, query(n, { ...source('distinct'), pick: 'latest' }));
  }
  const dayBucket = { unit: 'day' as const, timeZone: 'UTC' };
  await measure('day-5000', { ...query(5000), timeBucket: dayBucket });
  await measure('rejected-100000', query(100_000), tooMany);
  await measure('expanded', query(combineCandidateLimit, { ...gen, pick: 'all' }), /2,000 combined rows/);
  await measure('four', {
    ...query(combineCandidateLimit / 2),
    sources: [pregen, gen, { ...gen, id: 'third', label: 'third' }, { ...pregen, id: 'fourth', label: 'fourth' }],
  });
  await measure(
    'rare',
    query(combineCandidateLimit, {
      ...gen,
      selector: { kind: 'node', projectId: 'gen', graphId: 'game', nodeId: 'rare' },
    }),
  );
  await measure('wide', query(2 * opens, source('wide')), tooWide);

  // Distribute 300 opens from 50 users across 12 UTC days. The same 240
  // threads have generation events each day, including repeated clicks.
  await admin.query(
    `UPDATE workflow_events SET recorded_at=$1::timestamptz +
    ((substring(operation_id from '[0-9]+$')::int-1)%12)*interval '1 day'
    WHERE event_name='pregen'`,
    [instant(0)],
  );
  const byDay = { ...query(combineCandidateLimit), timeBucket: dayBucket };
  const daily = await measureDaily('day-' + combineCandidateLimit, byDay, 12, 5);

  // A full-range sort on long composite keys can spill despite fitting the
  // input budget. Every event has the same title, so results must be identical.
  await admin.query(
    `UPDATE workflow_events SET payload=jsonb_set(payload,'{story,title}',to_jsonb(repeat('a',96)))
     WHERE event_name IN ('pregen','gen') AND recorded_at < $1`,
    [byDay.to],
  );
  const composite: CombineQuery = {
    ...byDay,
    sources: byDay.sources.map((s) => ({
      ...s,
      keys: [...s.keys, { kind: 'data', path: ['story', 'title'] }, { kind: 'data', path: ['story', 'id'] }],
    })),
  };
  assert.deepEqual(await measure('daily-composite', composite), daily);
  await measure('month-composite', { ...composite, timeBucket: { unit: 'month', timeZone: 'UTC' } });

  // 30 days of 10 opens and 3,990 actions each. Reuse the same thread IDs
  // across days, including ties at the candidate page boundary.
  await admin.query(
    `INSERT INTO workflow_events
      (event_id,recorded_at,event_name,operation_id,source,project_id,root_project_id,metadata,payload)
     SELECT gen_random_uuid(), $1::timestamptz + d*interval '1 day' + (n/2)*interval '40 seconds',
       CASE WHEN n<10 THEN 'open' ELSE 'action' END,'daily-'||d||'-'||n,'study','daily','daily','{}',
       jsonb_build_object('story',jsonb_build_object('title','Story','scenesAmount',24),
         'thread',jsonb_build_object('id',md5((CASE WHEN n<10 THEN n ELSE n%8 END)::text),'currentScene',n%24))
     FROM generate_series(0,29)d CROSS JOIN generate_series(0,3999)n`,
    [instant(0)],
  );
  await admin.query('ANALYZE workflow_events');
  const month: CombineQuery = {
    ...byDay,
    to: midnight(30),
    sources: byDay.sources.map((s, i) => ({ ...s, selector: { kind: 'event', eventName: i ? 'action' : 'open' } })),
  };
  await measureDaily('month-daily', month, 30, 2, 3990);
  const minutes = await measure('month-minutes', { ...month, timeBucket: { unit: 'minute', timeZone: 'UTC' } });
  // The first action is at 00:03:20, one minute bucket after the last open.
  assert.ok(minutes.every((r) => r.counts[1] === 0));
  await measure('month-overflow', { ...month, timeBucket: { unit: 'month', timeZone: 'UTC' } }, tooMany);
}
