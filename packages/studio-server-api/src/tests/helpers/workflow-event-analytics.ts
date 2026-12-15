import assert from 'node:assert/strict';
import type { Pool } from 'pg';
import type { WorkflowEventStore } from '../../workflow-events/store.js';
import type { AnalysisQuery } from '@valerypopoff/rivet-studio-server-shared/workflow-events-analytics.js';

const field = (...path: string[]) => ({ kind: 'data' as const, path });

export async function verifyAnalytics(admin: Pool, store: WorkflowEventStore) {
  // Interleave two threads and reuse one thread ID in a different story.
  await admin.query(`INSERT INTO workflow_events(event_id,recorded_at,event_name,operation_id,source,project_id,root_project_id,metadata,payload)
    SELECT gen_random_uuid(),timestamptz '2026-01-01'+s*interval '1 second','turn',gen_random_uuid()::text,'analytics','test','test','{}',
      jsonb_build_object('story',story,'thread',jsonb_build_object('id',id,'scene',scene))
    FROM (VALUES ('a','x',0,1),('a','x',10,3),('a','x',30,2),('a','y',3,1),('a','y',63,5),
      ('b','x',5,1),('b',NULL,8,9)) turns(story,id,s,scene)`);
  const query: AnalysisQuery = {
    mode: 'analytics',
    source: { from: '2025-12-31T00:00:00Z', to: '2026-01-02T00:00:00Z', eventName: 'turn' },
    entity: field('thread', 'id'),
    breakdown: field('story'),
    property: 'max',
    input: { field: field('thread', 'scene'), type: 'number' },
    statistic: 'average',
  };
  const result = await store.analyze(query);
  assert.deepEqual(result.rows, [
    { group: 'a', value: 4, count: '2' },
    { group: 'b', value: 1, count: '1' },
  ]);
  assert.equal(result.invalidKeys, '1');
  const timeBucket = { unit: 'minute', timeZone: 'UTC' } as const;
  const source = { ...query.source, from: '2026-01-01T00:00:00Z', to: '2026-01-01T00:03:00Z' };
  const starts = ['00', '01', '02'].map((minute) => `2026-01-01T00:${minute}:00.000000Z`);
  // One user plays on both sides of a minute boundary. Recompute each history before averaging.
  const split = await store.analyze({ ...query, source, timeBucket });
  assert.deepEqual(split.rows, [
    { bucketStart: starts[0], group: 'a', value: 2, count: '2' },
    { bucketStart: starts[0], group: 'b', value: 1, count: '1' },
    { bucketStart: starts[1], group: 'a', value: 5, count: '1' },
  ]);
  assert.equal(split.invalidKeys, '1');
  const summary = { ...source, timeBucket, mode: 'summary' as const };
  const counts = await store.query(summary);
  assert.deepEqual(
    counts.groups.map((g) => [g.bucketStart, g.count]),
    [
      [starts[0], '6'],
      [starts[1], '1'],
      [starts[2], '0'],
    ],
  );
  const events = await store.analyze({ source, timeBucket, mode: 'analytics', property: 'events', statistic: 'count' });
  assert.deepEqual(
    events.rows.map((r) => [r.bucketStart, r.value]),
    [
      [starts[0], 6],
      [starts[1], 1],
      [starts[2], 0],
    ],
  );
  const distinct = { ...summary, metric: 'distinct' as const, distinctField: query.entity };
  assert.deepEqual(
    (await store.query(distinct)).groups.map((g) => g.count),
    ['2', '1', '0'],
  );
  const grouped = await store.query({ ...distinct, groupBy: [field('story'), field('thread', 'id')] });
  assert.equal(grouped.excludedCount, '1');
  assert.deepEqual(
    grouped.groups.filter((g) => g.keys[1]?.value === 'y').map((g) => g.bucketStart),
    starts.slice(0, 2),
  );
  const firstPage = await store.query({ ...summary, mode: 'events', limit: 1 });
  assert.equal(firstPage.rows[0]?.bucketStart, starts[1]);
  assert.equal(
    (await store.query({ ...summary, mode: 'events', cursor: firstPage.nextCursor })).rows[0]?.bucketStart,
    starts[0],
  );
  // Local calendar days span 23 hours at spring-forward. End is exclusive.
  const spring = await store.query({
    ...summary,
    from: '2026-03-08T06:30:00Z',
    to: '2026-03-10T04:00:00Z',
    timeBucket: { unit: 'day', timeZone: 'America/New_York' },
  });
  assert.deepEqual(
    spring.groups.map((g) => g.bucketStart),
    ['2026-03-08T05:00:00.000000Z', '2026-03-09T04:00:00.000000Z'],
  );
  // Both local 01:00 hours must exist independently and each must receive its own event.
  await admin.query(`INSERT INTO workflow_events(event_id,recorded_at,event_name,operation_id,source,project_id,root_project_id,metadata,payload)
    SELECT gen_random_uuid(),instant,'clock',gen_random_uuid()::text,'analytics','test','test','{}','{}'
    FROM unnest(ARRAY['2026-11-01T05:30:00Z','2026-11-01T06:30:00Z',
      '2026-10-03T15:45:00Z','2026-10-03T16:15:00Z']::timestamptz[]) instant`);
  const fall = await store.query({
    ...summary,
    eventName: 'clock',
    from: '2026-11-01T05:10:00Z',
    to: '2026-11-01T06:50:00Z',
    timeBucket: { unit: 'hour', timeZone: 'America/New_York' },
  });
  assert.deepEqual(
    fall.groups.map((g) => [g.bucketStart, g.count]),
    [
      ['2026-11-01T05:00:00.000000Z', '1'],
      ['2026-11-01T06:00:00.000000Z', '1'],
    ],
  );
  // Lord Howe jumps from 01:59 to 02:30. Subsequent hours start on the
  // hour again. Include a partial empty hour at each end of the selection.
  const shortHour = await store.query({
    ...summary,
    eventName: 'clock',
    from: '2026-10-03T15:10:00Z',
    to: '2026-10-03T17:10:00Z',
    timeBucket: { unit: 'hour', timeZone: 'Australia/Lord_Howe' },
  });
  assert.deepEqual(
    shortHour.groups.map((g) => [g.bucketStart, g.count]),
    [
      ['2026-10-03T14:30:00.000000Z', '0'],
      ['2026-10-03T15:30:00.000000Z', '1'],
      ['2026-10-03T16:00:00.000000Z', '1'],
      ['2026-10-03T17:00:00.000000Z', '0'],
    ],
  );
  // A selection ending during the first occurrence of midnight still touches that day.
  const repeatedMidnight = await store.query({
    ...summary,
    from: '2026-11-01T03:30:00Z',
    to: '2026-11-01T04:30:00Z',
    timeBucket: { unit: 'day', timeZone: 'America/Havana' },
  });
  assert.deepEqual(
    repeatedMidnight.groups.map((g) => g.count),
    ['0', '0'],
  );
  const midnight = await store.query({
    ...summary,
    from: '2018-11-04T03:30:00Z',
    to: '2018-11-05T02:30:00Z',
    timeBucket: { unit: 'day', timeZone: 'America/Sao_Paulo' },
  });
  assert.deepEqual(
    midnight.groups.map((g) => g.bucketStart),
    ['2018-11-04T03:00:00.000000Z', '2018-11-05T02:00:00.000000Z'],
  );
  const wide = await store.query({ ...summary, from: '1900-01-01T00:00:00Z' });
  assert.equal(wide.truncated, true);
  assert.equal(wide.groups.length, 500);
  const skippedDay = await store.query({
    ...summary,
    from: '2011-01-01T12:00:00Z',
    to: '2012-06-01T12:00:00Z',
    timeBucket: { unit: 'day', timeZone: 'Pacific/Apia' },
  });
  assert.equal(skippedDay.truncated, true);
  const measure = async (patch: Partial<AnalysisQuery>) => (await store.analyze({ ...query, ...patch })).rows[0]?.value;
  assert.equal(await measure({ property: 'last' }), 3.5);
  assert.equal(await measure({ property: 'first' }), 1);
  assert.equal(await measure({ property: 'change' }), 2.5);
  assert.equal(await measure({ property: 'distinct' }), 2.5);
  assert.equal(await measure({ property: 'frequent', statistic: 'min' }), 1);
  assert.equal(await measure({ property: 'median', statistic: 'median' }), 2.5);
  assert.equal(await measure({ property: 'difference' }), 5 / 3);
  assert.equal(await measure({ property: 'previous' }), 5 / 3);
  assert.equal(await measure({ property: 'current' }), 10 / 3);
  assert.deepEqual(
    (
      await store.analyze({
        ...query,
        property: 'first',
        input: { field: field('thread', 'id'), type: 'string' },
        statistic: 'distribution',
      })
    ).rows,
    [
      { group: 'a', value: 'x', count: '1' },
      { group: 'a', value: 'y', count: '1' },
      { group: 'b', value: 'x', count: '1' },
    ],
  );
  assert.equal(await measure({ property: 'changed', statistic: 'distribution' }), true);
  const gaps = { ...query, input: undefined, property: 'elapsed' as const };
  assert.deepEqual((await store.analyze({ ...gaps, source, timeBucket })).rows, [
    { bucketStart: starts[0], group: 'a', value: 15, count: '2' },
  ]);
  assert.deepEqual((await store.analyze(gaps)).rows, [{ group: 'a', value: 30, count: '3' }]);
  assert.equal(await measure({ ...gaps, property: 'avgGap' }), 37.5);
  assert.equal(await measure({ ...gaps, property: 'medianGap', gapLimitSeconds: 60 }), 15);
  assert.equal(await measure({ ...gaps, gapLimitSeconds: 20 }), 10);
  assert.equal(await measure({ ...gaps, property: 'duration' }), 45);
  assert.equal(await measure({ ...gaps, property: 'count' }), 2.5);
  assert.equal(await measure({ ...gaps, property: 'events', entity: undefined, statistic: 'count' }), 5);
  assert.equal(await measure({ property: 'value', entity: undefined, breakdown: undefined, statistic: 'sum' }), 22);
  assert.equal(await measure({ ...gaps, source: { ...gaps.source, from: '2026-01-01T00:00:10Z' } }), 20);
  const typed = await store.analyze({
    ...query,
    input: { field: field('thread', 'scene'), type: 'string' },
    property: 'previous',
    statistic: 'distribution',
  });
  assert.equal(typed.excluded, '3');
  assert.deepEqual(typed.rows, []);
  // Numeric 0, text "0" and false are separate histories. An unusable reading must not bridge two pairs.
  await admin.query(`INSERT INTO workflow_events(event_id,recorded_at,event_name,operation_id,source,project_id,root_project_id,metadata,payload)
    SELECT gen_random_uuid(),timestamptz '2026-01-01'+n*interval '1 second','mixed',gen_random_uuid()::text,'analytics','test','test','{}',data::jsonb
    FROM (VALUES (1,'{"id":0,"v":1}'),(2,'{"id":"0","v":3}'),(3,'{"id":0,"v":"2"}'),(4,'{"id":0,"v":9}'),
      (5,'{"id":false,"v":0}'),(6,'{"id":"0","v":5}'),(7,'{"id":false}'),(8,'{"id":""}'),(9,'{"id":{}}'),(10,'{}')) t(n,data)`);
  const mixed = {
    ...query,
    source: { ...query.source, eventName: 'mixed' },
    entity: field('id'),
    breakdown: undefined,
    input: { field: field('v'), type: 'number' as const },
  };
  const endpoints = await store.analyze({ ...mixed, property: 'last' });
  assert.equal(endpoints.invalidKeys, '3');
  assert.equal(endpoints.excluded, '1');
  assert.deepEqual(endpoints.rows, [{ group: null, value: 7, count: '2' }]);
  const differences = await store.analyze({ ...mixed, property: 'difference' });
  assert.equal(differences.excluded, '3');
  assert.deepEqual(differences.rows, [{ group: null, value: 2, count: '1' }]);
  assert.deepEqual((await store.analyze(mixed)).rows, [{ group: null, value: 14 / 3, count: '3' }]);

  // A report spans every matched event. A high-cardinality distribution must fail as a whole.
  await admin.query(`INSERT INTO workflow_events(event_id,recorded_at,event_name,operation_id,source,project_id,root_project_id,metadata,payload)
    SELECT gen_random_uuid(),timestamptz '2026-01-01'+n*interval '1 microsecond','large',gen_random_uuid()::text,'analytics','test','test','{}',
      jsonb_build_object('id','root','n',n) FROM generate_series(0,500) n`);
  const large = { ...gaps, entity: field('id'), source: { ...query.source, eventName: 'large' }, breakdown: undefined };
  assert.deepEqual((await store.analyze(large)).rows, [{ group: null, value: 0.000001, count: '500' }]);
  assert.equal(
    (await store.analyze({ ...large, property: 'lastTime', statistic: 'max' })).rows[0]?.value,
    '2026-01-01T00:00:00.000500Z',
  );
  assert.deepEqual((await store.analyze({ ...large, gapLimitSeconds: 1.0000000000000002e-6 })).rows, []);
  const dist = {
    ...large,
    entity: undefined,
    property: 'value',
    input: { field: field('n'), type: 'number' },
    statistic: 'distribution',
  };
  await assert.rejects(store.analyze(dist), /exceeds 500/);
  const filtered = await store.analyze({
    ...dist,
    source: { ...dist.source, filter: { field: field('n'), operator: 'lt', value: 2 } },
  });
  assert.deepEqual(filtered.rows, [
    { group: null, value: 0, count: '1' },
    { group: null, value: 1, count: '1' },
  ]);
  await admin.query("DELETE FROM workflow_events WHERE source='analytics'");
}
