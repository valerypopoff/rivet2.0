import assert from 'node:assert/strict';
import type { Pool } from 'pg';
import type { WorkflowEventStore } from '../../workflow-events/store.js';
import type { AnalysisQuery } from '@valerypopoff/rivet-studio-server-shared/workflow-events-analytics.js';
import type {
  DistinctHistory,
  EventTimeBucket,
  WorkflowEventQuery,
} from '@valerypopoff/rivet-studio-server-shared/workflow-events-types.js';

const field = (...path: string[]) => ({ kind: 'data' as const, path });

async function verifyAppearanceAcrossSplits(admin: Pool, store: WorkflowEventStore) {
  // Monday, January 1 crosses every split boundary. The first minute starts before From.
  await admin.query(`INSERT INTO workflow_events(event_id,recorded_at,event_name,operation_id,source,project_id,root_project_id,metadata,payload)
    SELECT gen_random_uuid(),t::timestamptz,'play',gen_random_uuid()::text,'analytics','p','p','{}',jsonb_build_object('userID',player)
    FROM (VALUES
      ('2023-12-01T00:00:00Z','monthly'),
      ('2023-12-31T23:58:29.999999Z','returning'),
      ('2023-12-31T23:58:30Z','alice'),
      ('2023-12-31T23:58:31Z','returning'),
      ('2023-12-31T23:58:59Z','alice'),
      ('2023-12-31T23:59:00Z','alice'),
      ('2024-01-01T00:00:00Z','monthly'),
      ('2024-01-01T00:00:00Z','alice'),
      ('2024-01-01T00:00:00Z','bob'),
      ('2024-01-01T00:00:30Z','carol'),
      ('2024-01-01T00:01:00Z','bob'),
      ('2024-01-01T00:02:00Z','outside')
    ) visits(t,player)`);
  const query: WorkflowEventQuery = {
    mode: 'summary',
    eventName: 'play',
    metric: 'distinct',
    distinctField: field('userID'),
    from: '2023-12-31T23:58:30Z',
    to: '2024-01-01T00:02:00Z',
  };
  const read = async (kind: 'first' | 'returning' | 'previous', unit?: string) => {
    const timeBucket = unit && { unit, timeZone: 'UTC' };
    const { groups } = await store.query({ ...query, timeBucket, distinctHistory: { kind } });
    return groups.map((g) => [g.bucketStart, g.count]);
  };
  assert.deepEqual(await read('first'), [[undefined, '3']]);
  assert.deepEqual(await read('returning'), [[undefined, '2']]);
  assert.deepEqual(await read('previous'), [[undefined, '1']]);

  const minute = '2023-12-31T23:58:00.000000Z';
  const before = '2023-12-31T23:59:00.000000Z';
  const midnight = '2024-01-01T00:00:00.000000Z';
  const after = '2024-01-01T00:01:00.000000Z';
  const month = '2023-12-01T00:00:00.000000Z';
  const acrossMidnight = (start: string) => [
    [start, '1'],
    [midnight, '2'],
  ];
  const expected: Record<EventTimeBucket['unit'], string[][]> = {
    minute: [
      [minute, '1'],
      [before, '0'],
      [midnight, '2'],
      [after, '0'],
    ],
    hour: acrossMidnight('2023-12-31T23:00:00.000000Z'),
    day: acrossMidnight('2023-12-31T00:00:00.000000Z'),
    week: acrossMidnight('2023-12-25T00:00:00.000000Z'),
    month: acrossMidnight(month),
    year: acrossMidnight('2023-01-01T00:00:00.000000Z'),
  };
  for (const [unit, points] of Object.entries(expected)) assert.deepEqual(await read('first', unit), points, unit);

  // The visit just before From is in the same minute. December 1 is in the
  // previous calendar month for January, beyond a rolling 30-day window.
  assert.deepEqual(await read('previous', 'minute'), [
    [minute, '0'],
    [before, '1'],
    [midnight, '1'],
    [after, '1'],
  ]);
  assert.deepEqual(await read('previous', 'month'), [
    [month, '0'],
    [midnight, '2'],
  ]);
}

async function verifyDistinctHistory(admin: Pool, store: WorkflowEventStore) {
  // New York switches to daylight time on March 8. The displayed range starts
  // at noon. A morning visit makes an afternoon visitor returning, but
  // does not count as activity on the previous day.
  await admin.query(`INSERT INTO workflow_events(event_id,recorded_at,event_name,operation_id,source,project_id,root_project_id,metadata,payload)
    SELECT gen_random_uuid(),t::timestamptz,'visit',gen_random_uuid()::text,'analytics',project,project,'{}',payload::jsonb
    FROM (VALUES
      ('2026-03-05T12:00Z','p','{"id":0}'),
      ('2026-03-07T04:59Z','p','{"id":2}'),
      ('2026-03-07T05:00Z','p','{"id":1,"story":"a"}'),
      ('2026-03-07T08:00Z','other','{"id":"1"}'),
      ('2026-03-07T09:00Z','other','{"id":3}'),
      ('2026-03-08T06:00Z','p','{"id":4}'),
      ('2026-03-08T06:10Z','p','{"id":2}'),
      ('2026-03-08T06:15Z','p','{}'),
      ('2026-03-08T12:00Z','p','{"id":"1"}'),
      ('2026-03-08T16:00Z','p','{"id":1,"story":"a"}'),
      ('2026-03-08T17:00Z','p','{"id":1,"story":"a"}'),
      ('2026-03-08T18:00Z','p','{"id":"1"}'),
      ('2026-03-08T19:00Z','p','{"id":2}'),
      ('2026-03-08T19:59:59.999999Z','p','{"id":0}'),
      ('2026-03-08T20:00Z','p','{}'),
      ('2026-03-09T04:00Z','p','{"id":1,"story":"b"}'),
      ('2026-03-09T12:00Z','p','{"id":4}'),
      ('2026-03-10T12:00Z','p','{"id":"1"}'),
      ('2026-03-10T13:00Z','p','{"id":3}')
    ) visits(t,project,payload)`);
  const query = {
    mode: 'summary',
    eventName: 'visit',
    metric: 'distinct',
    distinctField: field('id'),
    filter: { field: { kind: 'metadata', name: 'projectId' }, operator: 'eq', value: 'p' },
    from: '2026-03-08T16:00:00Z',
    to: '2026-03-11T04:00:00Z',
    timeBucket: { unit: 'day', timeZone: 'America/New_York' },
  };
  // Local midnight advances by 23 hours on March 8. The end is exclusive.
  const days = ['2026-03-08T05:00:00.000000Z', '2026-03-09T04:00:00.000000Z', '2026-03-10T04:00:00.000000Z'];
  for (const [distinctHistory, counts] of [
    [undefined, ['4', '2', '2']],
    // Numeric 1 and string "1" are separate values, including under OR.
    [{ operator: 'in', value: [1, 4] }, ['1', '2', '0']],
    [{ operator: 'gte', value: 2 }, ['1', '1', '1']],
    [
      {
        combinator: 'or',
        rules: [
          { kind: 'first' },
          { combinator: 'and', rules: [{ kind: 'returning' }, { operator: 'startsWith', value: '1' }] },
        ],
      },
      ['1', '0', '2'],
    ],
    [{ kind: 'first' }, ['0', '0', '1']],
    [{ kind: 'returning' }, ['4', '2', '1']],
    [{ kind: 'previous' }, ['1', '2', '0']],
    [{ kind: 'notPrevious' }, ['3', '0', '2']],
    [{ kind: 'active', days: 2 }, ['2', '2', '1']],
    [{ kind: 'inactive', days: 2 }, ['2', '0', '1']],
    // The longer bounded window must include ID 0 from March 5, even across the DST change.
    [
      {
        combinator: 'and',
        rules: [
          { kind: 'inactive', days: 1 },
          { kind: 'active', days: 3 },
        ],
      },
      ['2', '0', '1'],
    ],
    // A nested OR must still include history older than its bounded windows.
    [
      {
        combinator: 'and',
        rules: [
          { kind: 'returning' },
          { combinator: 'or', rules: [{ kind: 'previous' }, { kind: 'inactive', days: 2 }] },
        ],
      },
      ['3', '2', '0'],
    ],
  ] satisfies [DistinctHistory | undefined, string[]][]) {
    const result = await store.query({ ...query, distinctHistory });
    const label = JSON.stringify(distinctHistory) ?? 'Always';
    assert.equal(result.excludedCount, '1', label + ': only the visible missing ID is excluded');
    assert.deepEqual(
      result.groups,
      days.map((bucketStart, i) => ({ bucketStart, keys: [], count: counts[i] })),
      label,
    );
  }
  const grouped = await store.query({ ...query, groupBy: [field('story')], distinctHistory: { kind: 'first' } });
  assert.deepEqual(
    grouped.groups.map((g) => [g.bucketStart, g.keys[0]!.value, g.count]),
    [
      [days[0], null, '0'],
      [days[0], 'a', '0'],
      [days[1], null, '0'],
      [days[1], 'b', '1'],
      [days[2], null, '1'],
    ],
  );

  // "1" visited exactly four hours earlier. ID 2 also visited in the last
  // 24 hours, leaving only 0 and numeric 1 inactive. The missing ID at 20:00 is outside.
  const unsplit = { ...query, timeBucket: undefined, to: '2026-03-08T20:00:00Z' };
  for (const [distinctHistory, count] of [
    [{ kind: 'previous' }, '1'],
    [{ kind: 'inactive', days: 1 }, '2'],
    [{ combinator: 'and', rules: [{ kind: 'active', days: 1 }, { kind: 'notPrevious' }] }, '1'],
  ] satisfies [DistinctHistory, string][]) {
    const result = await store.query({ ...unsplit, distinctHistory });
    assert.deepEqual(result.groups, [{ keys: [], count }], JSON.stringify(distinctHistory));
    assert.equal(result.excludedCount, '0', JSON.stringify(distinctHistory));
  }
}

export async function verifyAnalytics(admin: Pool, store: WorkflowEventStore) {
  await verifyAppearanceAcrossSplits(admin, store);
  await verifyDistinctHistory(admin, store);
  // Thread x repeats a scene and has unequal gaps (10, 20, 6 seconds).
  // Thread y moves in the opposite direction across a minute boundary.
  await admin.query(`INSERT INTO workflow_events(event_id,recorded_at,event_name,operation_id,source,project_id,root_project_id,metadata,payload)
    SELECT gen_random_uuid(),timestamptz '2026-01-01'+s*interval '1 second','turn',gen_random_uuid()::text,'analytics','test','test','{}',
      jsonb_build_object('story',story,'thread',jsonb_build_object('id',id,'scene',scene))
    FROM (VALUES ('a','x',0,12),('a','x',10,8),('a','x',30,8),('a','x',36,6),('a','y',3,10),('a','y',63,20),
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
    { group: 'a', value: 16, count: '2' },
    { group: 'b', value: 1, count: '1' },
  ]);
  assert.equal(result.invalidKeys, '1');
  const timeBucket = { unit: 'minute', timeZone: 'UTC' } as const;
  const source = { ...query.source, from: '2026-01-01T00:00:00Z', to: '2026-01-01T00:03:00Z' };
  const starts = ['00', '01', '02'].map((minute) => `2026-01-01T00:${minute}:00.000000Z`);
  // One user plays on both sides of a minute boundary. Recompute each history before averaging.
  const split = await store.analyze({ ...query, source, timeBucket });
  assert.deepEqual(split.rows, [
    { bucketStart: starts[0], group: 'a', value: 11, count: '2' },
    { bucketStart: starts[0], group: 'b', value: 1, count: '1' },
    { bucketStart: starts[1], group: 'a', value: 20, count: '1' },
  ]);
  assert.equal(split.invalidKeys, '1');
  const summary = { ...source, timeBucket, mode: 'summary' as const };
  const counts = await store.query(summary);
  assert.deepEqual(
    counts.groups.map((g) => [g.bucketStart, g.count]),
    [
      [starts[0], '7'],
      [starts[1], '1'],
      [starts[2], '0'],
    ],
  );
  const events = await store.analyze({ source, timeBucket, mode: 'analytics', property: 'events', statistic: 'count' });
  assert.deepEqual(
    events.rows.map((r) => [r.bucketStart, r.value]),
    [
      [starts[0], 7],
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
  // Both local 01:00 hours must exist independently and each must receive its own event.
  await admin.query(`INSERT INTO workflow_events(event_id,recorded_at,event_name,operation_id,source,project_id,root_project_id,metadata,payload)
    SELECT gen_random_uuid(),instant,'clock',gen_random_uuid()::text,'analytics','test','test','{}','{}'
    FROM unnest(ARRAY['2018-11-03T03:15:00Z','2018-11-04T03:45:00Z',
      '2024-11-03T03:30:00Z','2024-11-03T04:15:00Z','2024-11-03T05:15:00Z',
      '2026-11-01T05:30:00Z','2026-11-01T06:30:00Z',
      '2026-10-03T15:45:00Z','2026-10-03T16:15:00Z']::timestamptz[]) instant`);
  const clock = {
    ...distinct,
    distinctField: { kind: 'metadata', name: 'eventName' },
    eventName: 'clock',
  };
  const repeatedHour = {
    ...clock,
    from: '2026-11-01T05:10:00Z',
    to: '2026-11-01T06:50:00Z',
    timeBucket: { unit: 'hour', timeZone: 'America/New_York' },
  };
  const fall = await store.query(repeatedHour);
  assert.deepEqual(
    fall.groups.map((g) => [g.bucketStart, g.count]),
    [
      ['2026-11-01T05:00:00.000000Z', '1'],
      ['2026-11-01T06:00:00.000000Z', '1'],
    ],
  );
  const returningHour = await store.query({ ...repeatedHour, distinctHistory: { kind: 'previous' } });
  const inactiveHour = await store.query({ ...repeatedHour, distinctHistory: { kind: 'inactive', days: 1 } });
  assert.deepEqual(
    returningHour.groups.map((g) => g.count),
    ['0', '1'],
  );
  assert.deepEqual(
    inactiveHour.groups.map((g) => g.count),
    ['1', '0'],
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
    from: '2024-11-03T03:30:00Z',
    to: '2024-11-03T04:30:00Z',
    timeBucket: { unit: 'day', timeZone: 'America/Havana' },
  });
  assert.deepEqual(
    repeatedMidnight.groups.map((g) => g.count),
    ['0', '0'],
  );
  // Both occurrences of midnight in Havana belong to the same day. The
  // first visible event is in the earlier occurrence (00:15 UTC-4).
  const midnightVisits = {
    ...clock,
    from: '2024-11-03T04:10:00Z',
    to: '2024-11-03T07:00:00Z',
    timeBucket: { unit: 'day', timeZone: 'America/Havana' },
  };
  for (const kind of ['returning', 'previous']) {
    const result = await store.query({ ...midnightVisits, distinctHistory: { kind } });
    assert.deepEqual(result.groups, [{ bucketStart: '2024-11-03T05:00:00.000000Z', keys: [], count: '1' }]);
  }
  // A skipped midnight starts this day at 01:00. The previous day still
  // starts at 00:00 and includes the 00:15 visit.
  const skippedMidnight = {
    ...clock,
    from: '2018-11-04T03:30:00Z',
    to: '2018-11-05T02:30:00Z',
    timeBucket: { unit: 'day', timeZone: 'America/Sao_Paulo' },
  };
  const midnight = await store.query(skippedMidnight);
  assert.deepEqual(
    midnight.groups.map((g) => [g.bucketStart, g.count]),
    [
      ['2018-11-04T03:00:00.000000Z', '1'],
      ['2018-11-05T02:00:00.000000Z', '0'],
    ],
  );
  const inactive = await store.query({ ...skippedMidnight, distinctHistory: { kind: 'inactive', days: 1 } });
  assert.equal(inactive.groups[0]?.count, '0');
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
  assert.equal(await measure({ property: 'last' }), 13);
  assert.equal(await measure({ property: 'first' }), 11);
  assert.equal(await measure({ property: 'change' }), 2);
  assert.equal(await measure({ property: 'distinct' }), 2.5);
  assert.equal(await measure({ property: 'frequent', statistic: 'min' }), 8);
  assert.equal(await measure({ property: 'median', statistic: 'median' }), 11.5);
  assert.equal(await measure({ property: 'difference' }), 1);
  assert.equal(await measure({ property: 'previous' }), 9.5);
  assert.equal(await measure({ property: 'current' }), 10.5);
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
  assert.deepEqual((await store.analyze({ ...query, property: 'changed', statistic: 'distribution' })).rows, [
    { group: 'a', value: false, count: '1' },
    { group: 'a', value: true, count: '3' },
  ]);
  const gaps = { ...query, input: undefined, property: 'elapsed' as const };
  assert.deepEqual((await store.analyze({ ...gaps, source, timeBucket })).rows, [
    { bucketStart: starts[0], group: 'a', value: 12, count: '3' },
  ]);
  assert.deepEqual((await store.analyze(gaps)).rows, [{ group: 'a', value: 24, count: '4' }]);
  assert.equal(await measure({ ...gaps, property: 'avgGap' }), 36);
  assert.equal(await measure({ ...gaps, property: 'medianGap', gapLimitSeconds: 60 }), 10);
  assert.equal(await measure({ ...gaps, gapLimitSeconds: 20 }), 8);
  assert.equal(await measure({ ...gaps, property: 'duration' }), 48);
  assert.equal(await measure({ ...gaps, property: 'count' }), 3);
  assert.equal(await measure({ ...gaps, property: 'events', entity: undefined, statistic: 'count' }), 6);
  assert.equal(await measure({ property: 'value', entity: undefined, breakdown: undefined, statistic: 'sum' }), 74);
  assert.equal(await measure({ ...gaps, source: { ...gaps.source, from: '2026-01-01T00:00:10Z' } }), 13);
  const typed = await store.analyze({
    ...query,
    input: { field: field('thread', 'scene'), type: 'string' },
    property: 'previous',
    statistic: 'distribution',
  });
  assert.equal(typed.excluded, '4');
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
