import { test } from 'node:test';
import { sortEventRows } from '../dashboard/workflowEventSort';
import { buildNodeQuery, restoreNodeQuery } from '../dashboard/workflowEventNodeQuery';
import {
  analysisFields,
  analysisSummary,
  visibleAnalysisColumns,
  buildAnalysis,
  newAnalysisDraft,
  retainAnalysisFields,
  reportFields,
  restoreAnalysis,
} from '../dashboard/entityAnalytics';
import {
  analysisTable,
  comparisonTable,
  eventTimeView,
  eventViewQuery,
  summaryTable,
  workflowEventColumnValue,
} from '../../studio-server-shared/workflow-events-presentation';
import {
  workflowEventColumns,
  decodeEventField,
  encodeEventField,
  sampledEventType,
  workflowEventFields,
} from '../dashboard/workflowEventFields';
import {
  buildWorkflowEventQuery,
  captureWorkflowEventQuery,
  restoreWorkflowEventQuery,
  removeWorkflowEventField,
  workflowEventQueryIdentity,
  type WorkflowEventQueryDraft,
} from '../dashboard/workflowEventsQuery';
import {
  eventFieldSource,
  exactEventPeriod,
  initialWorkflowEventRange,
  parseWorkflowEventRange,
  resolveEventPeriod,
  localTime,
  withEventRunRange,
} from '../dashboard/workflowEventRanges';
import {
  eventFilterListText,
  parseEventFilterList,
  restoreDistinctHistory,
  toDistinctHistory,
  toEventFilter,
} from '../dashboard/workflowEventConditions';
import {
  analysisChart,
  contributorChart,
  chartTimeline,
  comparisonChart,
  combineChart,
  eventChartQuery,
  summaryChart,
} from '../../studio-server-shared/workflow-events-charts';
import assert from 'node:assert/strict';
import { comparisonValues } from '../../studio-server-shared/workflow-events-comparison';
import { parse as parseCsv } from 'csv-parse/browser/esm/sync';
import type {
  ComparisonCalculation,
  DistinctHistory,
  WorkflowEventQuery,
  WorkflowEventRow,
} from '../../studio-server-shared/workflow-events-types';
import {
  combineColumns,
  type CombineCell,
  type CombineResult,
} from '../../studio-server-shared/workflow-events-combine';
import type { AnalysisQuery } from '../../studio-server-shared/workflow-events-analytics';
import { prepareCombinedEventsCsv, prepareWorkflowEventsCsv } from '../dashboard/workflowEventsCsv';
import {
  addCombineSource,
  captureCombine,
  newCombineDraft,
  refId,
  restoreCombine,
} from '../dashboard/workflowEventsCombineDraft';
import {
  requestAnalysis,
  requestCombinedEvents,
  requestEventComparison,
  workflowEventsRequest,
} from '../dashboard/workflowEventsApi';

const csvQuery = { from: '2026-12-01T00:00:00Z', to: '2026-12-02T00:00:00Z', mode: 'events' as const };
const csvRow = {
  eventId: 'event-1',
  recordedAt: '2026-12-01T10:00:00.123456Z',
  eventName: 'first',
  source: 'editor-server',
  projectId: 'p',
  operationId: 'op',
  metadata: { projectName: 'Project' },
  data: { text: 'Comma, "quote"\nline', number: -42, boolean: false, nothing: null, nested: { value: 'λ' } },
};
const csvPage = (rows: WorkflowEventRow[] = [csvRow], nextCursor: string | null = null) => ({
  queriedAt: '2026-12-01T10:00:01Z',
  rows,
  nextCursor,
  groups: [],
  truncated: false,
});

const eventDraft: WorkflowEventQueryDraft = {
  ...csvQuery,
  eventName: '',
  source: '',
  projectId: '',
  groups: ['', ''],
  metric: 'count',
  distinct: '',
  filters: { combinator: 'and', rules: [] },
};

test('editing a node query preserves typed conditions, scope and sub-millisecond dates', () => {
  const query = {
    mode: 'events',
    source: 'editor-server',
    projectId: 'demo',
    eventName: 'checkout',
    from: '2026-10-11T09:00:00.001234Z',
    to: '2026-11-12T09:00:00Z',
    timeBucket: { unit: 'day', timeZone: 'Asia/Tbilisi' },
    includeRunMetadata: true,
    limit: 150,
    filter: {
      combinator: 'or',
      rules: [
        { field: { kind: 'data', path: ['price'] }, operator: 'gte', value: 25 },
        {
          combinator: 'and',
          rules: [
            { field: { kind: 'data', path: ['sale'] }, operator: 'eq', value: false },
            { field: { kind: 'metadata', name: 'runDurationMs' }, operator: 'gte', value: 50 },
          ],
        },
      ],
    },
  };
  const { draft, fields } = restoreNodeQuery(JSON.stringify(query));
  const options = workflowEventFields(fields);
  assert.deepEqual(buildNodeQuery({ ...draft, limit: 500 }, options), { ...query, limit: 500 });
});

test('the builder refuses unsupported JSON instead of silently dropping restrictions', () => {
  const last = { amount: 1, unit: 'days' };
  for (const change of [
    { mode: 'summary' },
    { cursor: 'page' },
    { projectId: '' },
    { limit: 0 },
    { from: csvQuery.from },
    { unknown: true },
  ])
    assert.throws(() => restoreNodeQuery(JSON.stringify({ last, ...change })), /JSON editor|limit/);
});

test('discovery skips unqueryable paths and infers types only from unambiguous non-null samples', async (t) => {
  const sample = (path: string[], ...types: string[]) => ({ field: { kind: 'data', path }, types });
  const valid = [
    sample(['📚', 'story.id'], 'null', 'boolean'),
    sample(['count'], 'number', 'null'),
    sample(['empty'], 'null'),
    sample(['mixed'], 'boolean', 'number'),
  ];
  const invalid = [['', 'id'], ['x'.repeat(257)], ['bad\0key'], ['\ud800']].map((path) => sample(path, 'string'));
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ sampled: true, truncated: false, eventNames: [], fields: [...invalid, ...valid] }),
  );
  const { fields } = await workflowEventsRequest('fields', csvQuery, new AbortController().signal);
  assert.deepEqual(fields, valid);
  assert.deepEqual(
    fields.map((f) => sampledEventType(f.types)),
    ['boolean', 'number', 'string', 'string'],
  );
});

test('field discovery uses only the event name and exact absolute range', () => {
  const source = { ...eventDraft, from: '2026-12-01T04:00:00.1234560+04:00', eventName: 'turn' };
  assert.deepEqual(eventFieldSource(source), {
    from: '2026-12-01T00:00:00.123456Z',
    to: csvQuery.to,
    eventName: 'turn',
  });
  assert.deepEqual(eventFieldSource({ ...eventDraft, from: localTime(csvQuery.from) }), {
    from: csvQuery.from,
    to: csvQuery.to,
  });
});

test('analytics preserves selected numeric fields across discovery and saves only relevant and declared fields', () => {
  const scene = { kind: 'data' as const, path: ['thread', 'currentScene'] };
  const player = { kind: 'data' as const, path: ['thread', 'userId'] };
  const sceneName = encodeEventField(scene);
  const library = { entities: [{ name: 'Player', field: player }], reports: [] };
  const base = newAnalysisDraft(
    {
      ...eventDraft,
      eventName: 'continuation',
      source: 'editor-server',
      filters: { combinator: 'or', rules: [{ field: sceneName, operator: '>', value: '0' }] },
    },
    workflowEventFields([{ field: scene, type: 'number' }]),
    [{ field: { kind: 'data', path: ['legacy.key'] }, type: 'boolean' }],
  );
  const draft = retainAnalysisFields(
    { ...base, entity: encodeEventField(player), property: 'max', input: sceneName, statistic: 'average' },
    analysisFields(base, library),
  );
  const fields = analysisFields(draft, library, [
    { field: scene, type: 'string' },
    { field: { kind: 'data', path: ['other'] }, type: 'string' },
  ]);
  const query = buildAnalysis(draft, fields);
  assert.equal(query.input?.type, 'number');
  assert.deepEqual(query.source.filter, {
    combinator: 'and',
    rules: [
      { combinator: 'or', rules: [{ field: scene, operator: 'gt', value: 0 }] },
      { field: { kind: 'metadata', name: 'source' }, operator: 'eq', value: 'editor-server' },
    ],
  });
  const saved = reportFields(draft, fields);
  assert.deepEqual(saved, [{ field: scene, type: 'number' }, ...base.custom]);
  const restored = restoreAnalysis({ id: 'id', name: 'Depth', fields: saved, query });
  assert.deepEqual(buildAnalysis(restored, analysisFields(restored, library)), query);
  assert.throws(() => restoreAnalysis({ ...restored.original!, columns: ['group'] }), /report columns/);
  const hiddenCount = restoreAnalysis({ ...restored.original!, columns: ['value'] });
  assert.deepEqual(visibleAnalysisColumns(hiddenCount), ['value']);
  for (const property of ['elapsed', 'value'] as const)
    assert.equal(visibleAnalysisColumns({ ...hiddenCount, property }), undefined);
});

test('inactive history and pause settings stay out of the submitted report', () => {
  const base = newAnalysisDraft(eventDraft, [], []);
  const fields = analysisFields(base, { entities: [], reports: [] });
  assert.throws(() => buildAnalysis(base, fields), /Choose an entity/);
  const draft = {
    ...base,
    entity: encodeEventField({ kind: 'metadata', name: 'projectId' }),
    gapMinutes: '30',
    previousGap: 'medianGap' as const,
  };
  const events = buildAnalysis({ ...draft, property: 'events', statistic: 'count' }, fields);
  assert.deepEqual(events, {
    mode: 'analytics',
    source: { from: csvQuery.from, to: csvQuery.to },
    property: 'events',
    statistic: 'count',
  });
  const intervals = { ...draft, property: 'elapsed' as const, gapMinutes: null };
  for (const gapMinutes of ['', '0', '-5']) {
    assert.throws(() => buildAnalysis({ ...intervals, gapMinutes }, fields), /positive/);
  }
  assert.equal(buildAnalysis(intervals, fields).gapLimitSeconds, undefined);
});

test('explicit string IDs override nullable number samples and project scope stays flat', () => {
  const id = { kind: 'data' as const, path: ['id'] };
  const base = newAnalysisDraft(
    {
      ...eventDraft,
      projectId: 'project',
      filters: { combinator: 'and', rules: [{ field: encodeEventField(id), operator: '=', value: '007' }] },
    },
    workflowEventFields([{ field: id, type: sampledEventType(['null', 'number']) }]),
    [{ field: id, type: 'string' }],
  );
  const fields = analysisFields(base, { entities: [], reports: [] });
  assert.deepEqual(buildAnalysis({ ...base, entity: encodeEventField(id) }, fields).source.filter, {
    combinator: 'and',
    rules: [
      { field: id, operator: 'eq', value: '007' },
      { field: { kind: 'metadata', name: 'projectId' }, operator: 'eq', value: 'project' },
    ],
  });
});

test('Last month clamps to the final local calendar day and preserves wall time', () => {
  for (const [year, day] of [
    [2024, 29],
    [2025, 28],
  ] as const) {
    const end = new Date(year, 2, 31, 14, 30);
    const period = { ...csvQuery, last: { amount: 1, unit: 'months' as const } };
    assert.deepEqual(resolveEventPeriod(period, end.getTime()), {
      from: new Date(year, 1, day, 14, 30).toISOString(),
      to: end.toISOString(),
    });
  }
});

test('switching an edited Last period to exact dates uses the switch time and ignores an older replay', () => {
  const last = { amount: 1, unit: 'days' } as const;
  const ran = withEventRunRange({ ...eventDraft, last }, last, csvQuery);
  const edited = { ...ran, last: { amount: 2, unit: 'weeks' } as const };
  const now = Date.parse('2026-12-16T18:27:43.987Z');
  const replay = withEventRunRange(edited, last, resolveEventPeriod(ran, now));
  assert.deepEqual(replay, edited);
  const exact = { ...replay, ...exactEventPeriod(replay, now) };
  assert.deepEqual(resolveEventPeriod(exact), {
    from: '2026-12-02T18:27:43.987Z',
    to: '2026-12-16T18:27:43.987Z',
  });
  assert.deepEqual(exact.previousLast, edited.last);
  const incomplete = { ...edited, last: { ...edited.last, amount: NaN } };
  assert.deepEqual(resolveEventPeriod({ ...incomplete, ...exactEventPeriod(incomplete, now) }), {
    from: csvQuery.from,
    to: csvQuery.to,
  });
});

test('loading a saved rolling report discards the previous run even for the same lookback', () => {
  const last = { amount: 1, unit: 'days' } as const;
  const draft = newAnalysisDraft({ ...eventDraft, last }, [], []);
  const ran = withEventRunRange(draft, last, csvQuery);
  const saved = restoreAnalysis({
    id: 'saved',
    name: 'Daily',
    fields: [],
    last,
    query: { mode: 'analytics', source: csvQuery, property: 'events', statistic: 'count' },
  });
  // The report picker patches an existing draft.
  const loaded = { ...ran, ...saved };
  const now = Date.parse('2026-12-16T18:27:43.987Z');
  assert.equal(exactEventPeriod(ran, now).to, csvQuery.to);
  assert.equal(exactEventPeriod(loaded, now).to, new Date(now).toISOString());
});

test('a selected zone rejects clock gaps, resolves repeated minutes and supports fractional offsets', () => {
  const { input: zone } = eventTimeView('America/New_York');
  assert.equal(zone.instant('2026-03-08T02:30'), '');
  assert.equal(zone.instant('2026-11-01T01:30'), '2026-11-01T05:30:00.000Z');
  assert.equal(zone.display('2026-11-01T06:30:00Z'), '2026-11-01T01:30');
  assert.equal(eventTimeView('Asia/Kathmandu').input.instant('2026-12-01T00:05'), '2026-11-30T18:20:00.000Z');
});

test('a view override applies only to split reads and leaves the saved bucket intact', () => {
  const saved = { ...csvQuery, timeBucket: Object.freeze({ unit: 'week', timeZone: 'Asia/Tbilisi' } as const) };
  assert.deepEqual(eventViewQuery(saved, 'UTC'), { ...csvQuery, timeBucket: { unit: 'week', timeZone: 'UTC' } });
  assert.equal(eventViewQuery(saved, '').timeBucket.timeZone, 'Asia/Tbilisi');
  assert.deepEqual(eventViewQuery<WorkflowEventQuery>(csvQuery, 'UTC'), csvQuery);
});

function timestampResult(...rows: { group: string | null; value: string }[]) {
  return {
    mode: 'analytics' as const,
    queriedAt: csvPage().queriedAt,
    matched: String(rows.length),
    invalidKeys: '0',
    excluded: '0',
    rows: rows.map((row) => ({ ...row, count: '1' })),
  };
}

test('formatting timestamps to minutes preserves exact ordering and exports', () => {
  const query: AnalysisQuery = {
    mode: 'analytics',
    source: csvQuery,
    property: 'time',
    statistic: 'min',
    breakdown: { kind: 'data', path: ['story'] },
  };
  const earlier = '2026-12-01T10:00:00.123455Z';
  const result = timestampResult({ group: 'A', value: csvRow.recordedAt }, { group: 'B', value: earlier });
  const display = analysisTable(query, result, { display: true, columns: ['count', 'value'] });
  assert.deepEqual(display.cells, [
    ['1', '2026-12-01 10:00 UTC'],
    ['1', '2026-12-01 10:00 UTC'],
  ]);
  assert.deepEqual(display.sortKeys[1], [1, 0]);
  const { formatTime } = eventTimeView('Asia/Tbilisi');
  const local = analysisTable(query, result, { display: true, columns: ['value'], formatTime });
  assert.equal(local.cells[0]![0], '2026-12-01 14:00 GMT+4');
  assert.deepEqual(local.sortKeys[0], display.sortKeys[1]);
  assert.deepEqual(analysisTable(query, result, { columns: ['value'] }).cells, [[csvRow.recordedAt], [earlier]]);
  assert.deepEqual(analysisTable(query, result, { display: true, columns: ['count'] }).sortKeys, {});
});

test('timestamp distributions distinguish repeated hours by offset and collisions by microsecond', () => {
  const query: AnalysisQuery = {
    mode: 'analytics',
    source: { from: '2026-11-01T05:00:00Z', to: '2026-11-01T07:00:00Z' },
    property: 'time',
    statistic: 'distribution',
  };
  const { formatTime } = eventTimeView('America/New_York');
  const first = '2026-11-01T05:30:01.123456Z';
  function checkLabels(other: string, labels: string[]) {
    const result = timestampResult({ group: null, value: first }, { group: null, value: other });
    const table = analysisTable(query, result, { display: true, formatTime, columns: ['value'] });
    const chart = analysisChart({ query, result }, formatTime);
    assert.deepEqual(table.cells.flat(), labels);
    assert.deepEqual(
      chart.points.map((point) => point.label),
      labels,
    );
  }
  checkLabels('2026-11-01T06:30:01.123456Z', ['2026-11-01 01:30 GMT-4', '2026-11-01 01:30 GMT-5']);
  checkLabels('2026-11-01T05:30:01.123457Z', ['2026-11-01 01:30:01.123456 GMT-4', '2026-11-01 01:30:01.123457 GMT-4']);
});

test('sorting treats numeric strings as measurements, keeps ties stable and leaves missing cells last', () => {
  const values = ['10', null, 'Story 12', '-1.2', undefined, 10, 'Story 2', -1.25];
  const original = [...values];
  assert.deepEqual(
    sortEventRows(values, (v) => v, 'ascending'),
    [-1.25, '-1.2', '10', 10, 'Story 2', 'Story 12', null, undefined],
  );
  assert.deepEqual(
    sortEventRows(values, (v) => v, 'descending'),
    ['Story 12', 'Story 2', '10', 10, '-1.2', -1.25, null, undefined],
  );
  assert.deepEqual(values, original);
});

test('numeric sorting keeps fractional IDs distinct and treats equivalent exponents as ties', () => {
  const values = ['9007199254740993.1', '1.250e2', 125, '1e-400', '-0', '9007199254740993.09', '-2.1e30'];
  assert.deepEqual(
    sortEventRows(values, (v) => v, 'ascending'),
    ['-2.1e30', '-0', '1e-400', '1.250e2', 125, '9007199254740993.09', '9007199254740993.1'],
  );
});

test('ISO field values sort by instant across offsets and different fractional precision', () => {
  const early = '2026-08-02T15:30:00.150001+02:00';
  const late = '2026-08-02T13:30:00.5Z';
  const between = '2026-08-02T13:30:00.150002Z';
  assert.deepEqual(
    sortEventRows([late, between, early], (v) => v, 'ascending'),
    [early, between, late],
  );
});

test('summary tables and charts order numeric group parts before formatting labels', () => {
  const groups = [1.5, -2, -11, 1.25].map((value) => ({
    keys: [
      { type: 'string', value: 'A / B' },
      { type: 'number', value },
    ],
    count: '1',
  }));
  const query = {
    ...csvQuery,
    mode: 'summary' as const,
    groupBy: [
      { kind: 'data' as const, path: ['a'] },
      { kind: 'data' as const, path: ['b'] },
    ],
  };
  const ranks = summaryTable(query, groups, true).sortKeys[0];
  assert.deepEqual(ranks, [3, 1, 0, 2]);
  const chart = summaryChart(query, { ...csvPage([]), groups });
  assert.deepEqual(
    chart.points.map((p) => p.labelRank),
    ranks,
  );
});

test('event charts count the applied scope afresh and refuse partial summaries', () => {
  const field = { kind: 'metadata', name: 'runResult' } as const;
  const scope = {
    from: csvQuery.from,
    to: csvQuery.to,
    eventName: 'turn',
    filter: { field, operator: 'eq', value: 'successful' } as const,
    timeBucket: { unit: 'day', timeZone: 'Asia/Tbilisi' } as const,
  };
  const query = eventChartQuery(
    { ...scope, mode: 'events', limit: 1, cursor: 'next', outcomeView: 'old', includeRunMetadata: true },
    field,
  );
  assert.deepEqual(query, { ...scope, mode: 'summary', metric: 'count', groupBy: [field] });
  const partial = summaryChart(query, { ...csvPage([]), truncated: true, groups: [{ keys: [], count: '2' }] });
  assert.deepEqual(partial.points, []);
  assert.match(partial.note!, /incomplete/);
});

test('time charts distinguish repeated hours, preserve explicit zeros and leave gaps between observations', () => {
  const timeBucket = { unit: 'hour', timeZone: 'America/New_York' } as const;
  const group = (n: string | number, at: number, count: string) => ({
    bucketStart: new Date(Date.UTC(2026, 10, 1, at)).toISOString(),
    keys: [{ type: typeof n, value: n }],
    count,
  });
  const chart = summaryChart(
    { ...csvQuery, mode: 'summary', timeBucket, groupBy: [{ kind: 'data', path: ['id'] }] },
    {
      ...csvPage([]),
      groups: [
        group(1, 8, '2'),
        group(1, 5, '0'),
        { ...group('1', 5, '3'), bucketStart: '2026-11-01T05:00:00.000000Z' },
        group(1, 6, '1'),
      ],
    },
  );
  const { rows, series } = chartTimeline(chart.points, timeBucket);
  assert.equal(series.length, 2);
  assert.equal(rows[0]!.values.size, 2);
  assert.deepEqual(
    rows.map((r) => r.label.replace('−', '-')),
    ['2026-11-01 01:00 GMT-4', '2026-11-01 01:00 GMT-5', '…', '2026-11-01 03:00 GMT-5'],
  );
  assert.deepEqual(
    rows.map((r) => r.values.get(series[1]!.value)?.value),
    [0, 1, undefined, 2],
  );
  assert.equal(rows[1]!.values.has(series[0]!.value), false);
  assert.equal(rows[2]!.values.size, 0);
});

test('adjacent Monday buckets never acquire a gap from fractional week arithmetic', () => {
  const points = ['1970-01-12', '1970-01-19', '1970-02-02'].map((day) => ({
    key: 'all',
    label: '',
    period: day + 'T00:00:00Z',
    value: 1,
  }));
  const { rows } = chartTimeline(points, { unit: 'week', timeZone: 'UTC' });
  assert.deepEqual(
    rows.map((r) => r.label),
    ['1970-01-12', '1970-01-19', '…', '1970-02-02'],
  );
});

test('summary chart labels distinguish composite keys and preserve the returned distinct counts', () => {
  const groups = [
    ['A / B', 'C'],
    ['A', 'B / C'],
    ['1', 'B'],
    ['1 (text)', 'B'],
  ].map((pair, i) => ({ keys: pair.map((value) => ({ type: 'string', value })), count: String(i + 1) }));
  const chart = summaryChart(
    {
      ...csvQuery,
      mode: 'summary',
      metric: 'distinct',
      distinctField: { kind: 'data', path: ['user'] },
      groupBy: [
        { kind: 'metadata', name: 'eventName' },
        { kind: 'metadata', name: 'source' },
      ],
    },
    { ...csvPage([]), groups },
  );
  assert.equal(new Set(chart.points.map((p) => p.label)).size, groups.length);
  assert.deepEqual(
    chart.points.map((p) => p.value),
    [1, 2, 3, 4],
  );
});

test('analytics charts keep signed measurements, sample sizes and grouped distribution frequencies separate', () => {
  const query: AnalysisQuery = {
    mode: 'analytics',
    source: csvQuery,
    property: 'change',
    statistic: 'average',
    entity: { kind: 'data', path: ['user'] },
    input: { field: { kind: 'data', path: ['scene'] }, type: 'number' },
    breakdown: { kind: 'data', path: ['story'] },
  };
  const result = {
    mode: 'analytics' as const,
    queriedAt: csvPage().queriedAt,
    matched: '25',
    invalidKeys: '0',
    excluded: '0',
    rows: [
      { group: 'A', value: -2, count: '7' },
      { group: 'B', value: -2, count: '5' },
    ],
  };
  const chart = analysisChart({ query, result, entityName: 'User' });
  const contributors = contributorChart(chart);
  assert.deepEqual(
    contributors.points.map(({ value, resultValue }) => [value, resultValue]),
    [
      [7, -2],
      [5, -2],
    ],
  );
  assert.deepEqual(
    chart.points.map(({ value }) => value),
    [-2, -2],
  );
  const distribution = analysisChart({
    query: { ...query, statistic: 'distribution' },
    result: { ...result, rows: [...result.rows, { group: 'B', value: 0, count: '4' }] },
    entityName: 'Story',
  });
  assert.equal(distribution.metric, 'Storys');
  const intervals = contributorChart(
    analysisChart({ query: { ...query, property: 'difference' }, result, entityName: 'Story' }),
  );
  assert.equal(intervals.metric, 'Intervals');
  assert.deepEqual(
    distribution.points.map((p) => [p.label, p.value]),
    [
      ['A / -2', 7],
      ['B / -2', 5],
      ['B / 0', 4],
    ],
  );
});

function priceQuery() {
  const draft = newCombineDraft();
  for (const s of draft.sources) s.selector = { kind: 'event', eventName: 'order' };
  const query = captureCombine(draft);
  const alias = query.sources[1]!.id;
  query.columns = [
    { alias, label: '=Price', field: { kind: 'data', path: ['price'] } },
    { alias, label: 'Attempts', field: { kind: 'matchCount' } },
  ];
  return query;
}

test('Matched sources counts rows once and distinguishes a literal plus sign from two sources', () => {
  const query = priceQuery();
  query.sources[0]!.label = 'Pregen';
  query.sources[1]!.label = 'Gen';
  query.sources.push(
    { ...query.sources[1]!, id: 'third', label: 'Bonus' },
    { ...query.sources[1]!, id: 'fourth', label: 'Gen + Bonus' },
  );
  const chart = combineChart(query, {
    mode: 'combine',
    queriedAt: csvPage().queriedAt,
    invalidKeys: [0, 0, 0, 0],
    rows: [
      { counts: [2, 0, 0, 0], cells: [[], [0]] },
      { counts: [1, 3, 0, 0], cells: [[10], [3]] },
      { counts: [1, 1, 2, 0], cells: [[12], [1]] },
      { counts: [1, 0, 0, 1], cells: [[], [0]] },
      { counts: [1, 1, 0, 0], cells: [[10], [1]] },
    ],
  });
  assert.deepEqual(
    chart.points.map((p) => [p.label, p.value]),
    [
      ['Pregen only', 1],
      ['Pregen + Gen', 2],
      ['Pregen + Gen + Bonus', 1],
      ['Pregen + "Gen + Bonus"', 1],
    ],
  );
});

test('Combine charts and CSV distinguish unmatched, missing, null and non-numeric values', async (t) => {
  const query = priceQuery();
  const prices: CombineCell[] = [[], [], [null], [0], [6], ['9'], [{ price: 3 }]];
  const result: CombineResult = {
    mode: 'combine',
    queriedAt: csvPage().queriedAt,
    invalidKeys: [0, 0],
    rows: prices.map((cell, i) => {
      const matches = i ? 2 : 0;
      return { counts: [1, matches], cells: [cell, [matches]] };
    }),
  };
  const groups = combineChart(query, result, '0', '');
  assert.deepEqual(
    groups.points.map((p) => p.label),
    ['No match', 'Missing', 'Null', '0', '6', '9 (text)'],
  );
  assert.equal(groups.note, '1 row omitted (group is an object or array).');
  assert.equal(combineChart(query, result, '', '').points[0]!.value, 7);
  const mean = combineChart(query, result, '', '0');
  assert.equal(mean.points[0]!.value, 3);
  assert.equal(mean.note, '5 rows omitted (no numeric value).');
  const headers = ["'=Price", 'Attempts'];
  t.mock.method(globalThis, 'fetch', async () => Response.json(result));
  const run = async () =>
    parseCsv(await (await prepareCombinedEventsCsv(query, new AbortController().signal)).text(), { bom: true });
  assert.deepEqual(await run(), [
    headers,
    ['No match', '0'],
    ['Missing', '2'],
    ['null', '2'],
    ['0', '2'],
    ['6', '2'],
    ['9', '2'],
    ['{"price":3}', '2'],
  ]);
  result.rows = [];
  assert.deepEqual(await run(), [headers]);
});

test('analytics omits zero counts independently without leaving extra separators', () => {
  assert.equal(
    analysisSummary({ matched: '3', invalidKeys: '0', excluded: '1' }),
    '3 matching events · 1 unavailable measurement',
  );
  assert.equal(
    analysisSummary({ matched: '3', invalidKeys: '3', excluded: '0' }),
    '3 matching events · 3 missing or invalid IDs or groups',
  );
});

test('event reports validate totals and allow multiple values only for distributions', async (t) => {
  const signal = new AbortController().signal;
  const duration = { kind: 'metadata', name: 'runDurationMs' } as const;
  const query = {
    mode: 'analytics',
    source: { from: csvQuery.from, to: csvQuery.to },
    property: 'value',
    input: { field: duration, type: 'number' },
    statistic: 'average',
  } as const;
  const row = { group: null, value: 1250, count: '2' };
  const result = {
    mode: 'analytics',
    queriedAt: csvPage().queriedAt,
    matched: '3',
    invalidKeys: '0',
    excluded: '1',
    rows: [row],
  };
  t.mock.method(globalThis, 'fetch', async () => Response.json(result));
  const table = analysisTable(query, await requestAnalysis(query, signal));
  assert.deepEqual(table.headers, ['Average · Field value · Run time (ms)', 'Events']);
  for (const statistic of ['count', 'distinct'] as const)
    await assert.rejects(requestAnalysis({ ...query, statistic }, signal), /invalid analytics/);
  const one = { ...row, count: '1' };
  result.rows = [one];
  await assert.rejects(requestAnalysis(query, signal), /invalid analytics/);
  result.rows = [one, { ...one, value: 0 }];
  await assert.rejects(requestAnalysis(query, signal), /invalid analytics/);
  const distribution = { ...query, statistic: 'distribution' as const };
  assert.equal((await requestAnalysis(distribution, signal)).rows.length, 2);
  result.rows = [one, one];
  await assert.rejects(requestAnalysis(distribution, signal), /invalid analytics/);
});

test('hourly analytics validates bucket identity and interval counts across fall-back', async (t) => {
  const signal = new AbortController().signal;
  const query = {
    mode: 'analytics',
    source: { from: '2026-11-01T04:00:00Z', to: '2026-11-01T07:00:00Z' },
    entity: { kind: 'metadata', name: 'projectId' },
    timeBucket: { unit: 'hour', timeZone: 'America/New_York' },
    property: 'elapsed',
    statistic: 'count',
  } satisfies AnalysisQuery;
  const rows = [0, 1, 1].map((value, i) => ({
    group: null,
    bucketStart: `2026-11-01T0${4 + i}:00:00Z`,
    value,
    count: String(value),
  }));
  const response = {
    mode: 'analytics',
    queriedAt: csvPage().queriedAt,
    matched: '4',
    invalidKeys: '0',
    excluded: '0',
    rows,
  };
  t.mock.method(globalThis, 'fetch', async () => Response.json(response));
  assert.deepEqual((await requestAnalysis(query, signal)).rows, rows);
  await assert.rejects(requestAnalysis({ ...query, timeBucket: undefined }, signal), /invalid analytics/);
  response.matched = '3';
  await assert.rejects(requestAnalysis(query, signal), /invalid analytics/);
  response.matched = '4';
  rows[2]!.bucketStart = rows[1]!.bucketStart;
  await assert.rejects(requestAnalysis(query, signal), /invalid analytics/);
});

test('interval counts leave a first event in every reported group and keep typed groups distinct', async (t) => {
  const query = {
    mode: 'analytics',
    source: { from: csvQuery.from, to: csvQuery.to },
    entity: { kind: 'metadata', name: 'projectId' },
    breakdown: { kind: 'data', path: ['story'] },
    property: 'elapsed',
    statistic: 'distribution',
  } satisfies AnalysisQuery;
  const signal = new AbortController().signal;
  const rows = [1, '1'].map((group) => ({ group, value: 10, count: '1' }));
  const result = {
    mode: 'analytics',
    queriedAt: csvPage().queriedAt,
    matched: '4',
    invalidKeys: '0',
    excluded: '0',
    rows,
  };
  let response = result;
  t.mock.method(globalThis, 'fetch', async () => Response.json(response));
  assert.equal((await requestAnalysis(query, signal)).rows.length, 2);
  for (const invalid of [
    { matched: '3' },
    { excluded: '1' },
    { rows: [{ ...rows[0]!, group: '' }, rows[1]!] },
    { rows: [{ ...rows[0]!, group: Number.MAX_SAFE_INTEGER + 1 }, rows[1]!] },
  ]) {
    response = { ...result, ...invalid };
    await assert.rejects(requestAnalysis(query, signal), /invalid analytics/);
  }
});

test('column choices preserve missing selections, literal separators and top-level metadata', () => {
  const id = encodeEventField({ kind: 'metadata', name: 'operationId' });
  const name = encodeEventField({ kind: 'metadata', name: 'projectName' });
  const nested = encodeEventField({ kind: 'data', path: ['nested', 'value'] });
  const literal = encodeEventField({ kind: 'data', path: ['nested › value'] });
  const { columnOptions, columns } = workflowEventColumns([{ name: id }, { name }], [nested, literal, id, name]);
  assert.deepEqual(
    columnOptions.map((option) => option.value),
    ['time', 'event', 'project', id, name, nested, literal],
  );
  assert.deepEqual(
    columns.slice(0, 2).map((c) => c.label),
    ['Data: nested › value', 'Data: "nested › value"'],
  );
  const event = {
    ...csvRow,
    data: { ...csvRow.data, 'nested › value': false },
    metadata: { ...csvRow.metadata, operationId: 'shadowed' },
  };
  assert.deepEqual(
    columns.map(({ field }) => workflowEventColumnValue(event, field)),
    ['λ', false, 'op', 'Project'],
  );
});

const day = { unit: 'day', timeZone: 'Asia/Tbilisi' } as const;
const bucketStart = '2026-11-30T20:00:00Z';

test('event CSV pages keep the same run snapshot, selected columns and original values', async (t) => {
  const requests: WorkflowEventQuery[] = [];
  const query = { ...csvQuery, timeBucket: day };
  const first = { ...csvRow, bucketStart, metadata: { runResult: 'successful', runDurationMs: 1250 } };
  const second = {
    ...first,
    eventId: 'event-2',
    eventName: '=SUM(1,2)',
    data: { ...csvRow.data, text: '  @value' },
    metadata: { runResult: 'failed', runDurationMs: 0 },
  };
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
    const request = JSON.parse(String(init?.body));
    requests.push(request);
    const page = request.cursor ? csvPage([second]) : csvPage([first], 'next');
    return Response.json({ ...page, outcomeView: 'view' });
  });
  const csv = await prepareWorkflowEventsCsv(
    query,
    [
      'time',
      'event',
      ...['text', 'number', 'boolean', 'nothing', 'nested', 'missing'].map((key) => ({
        kind: 'data' as const,
        path: [key],
      })),
      { kind: 'metadata', name: 'runResult' },
      { kind: 'metadata', name: 'runDurationMs' },
    ],
    new AbortController().signal,
  );
  const initial = { ...query, limit: 100, includeRunMetadata: true };
  assert.deepEqual(requests, [initial, { ...initial, cursor: 'next', outcomeView: 'view' }]);
  const data = ['-42', 'false', 'null', '{"value":"λ"}', 'Missing'];
  assert.deepEqual(parseCsv(await csv.text(), { bom: true }), [
    [
      'Day (Asia/Tbilisi)',
      'Time (UTC)',
      'Event',
      'Data: text',
      'Data: number',
      'Data: boolean',
      'Data: nothing',
      'Data: nested',
      'Data: missing',
      'Run result',
      'Run time (ms)',
    ],
    ['2026-12-01', csvRow.recordedAt, 'first', csvRow.data.text, ...data, 'successful', '1250'],
    ['2026-12-01', csvRow.recordedAt, "'=SUM(1,2)", "'  @value", ...data, 'failed', '0'],
  ]);
});

test('summary display and CSV preserve calendar dates, quoted groups and exact distinct counts', async (t) => {
  const query: WorkflowEventQuery = {
    ...csvQuery,
    mode: 'summary',
    metric: 'distinct',
    timeBucket: day,
    distinctField: { kind: 'data', path: ['userID'] },
    distinctHistory: { kind: 'first' },
    groupBy: [{ kind: 'data', path: ['story'] }],
  };
  const value = 'Story "A"';
  const count = '12345678901234567890';
  const groups = [{ bucketStart, keys: [{ type: 'string', value }], count }];
  const response = { ...csvPage([]), groups };
  t.mock.method(globalThis, 'fetch', async () => Response.json(response));
  const table = summaryTable(query, groups, true);
  assert.equal(summaryChart(query, response).metric, 'Distinct · Data: userID');
  assert.deepEqual(table.headers, ['Day (Asia/Tbilisi)', 'Group', 'Count']);
  assert.deepEqual(table.cells, [['2026-12-01', 'string: Story "A"', count]]);
  const run = () => prepareWorkflowEventsCsv(query, [], new AbortController().signal);
  const csv = await run();
  assert.deepEqual(parseCsv(await csv.text(), { bom: true }), [
    table.headers,
    ['2026-12-01', `string: ${JSON.stringify(value)}`, count],
  ]);
  response.truncated = true;
  await assert.rejects(run(), /more summary groups/);
});

test('event CSV rejects stalled pagination and a lost or changed run snapshot', async (t) => {
  const row = { ...csvRow, metadata: { runResult: 'successful', runDurationMs: 0 } };
  const first = { ...csvPage([row], 'next'), outcomeView: 'view' };
  const pages: unknown[] = [];
  t.mock.method(globalThis, 'fetch', async () => {
    assert.ok(pages.length, 'No request should follow the invalid page');
    return Response.json(pages.shift());
  });
  for (const [page, reason] of [
    [first, /pagination did not advance/],
    [{ ...first, rows: [], nextCursor: 'new' }, /pagination did not advance/],
    [csvPage([row]), /outcome view/i],
    [{ ...csvPage([row]), outcomeView: 'other' }, /outcome view/i],
  ] as const) {
    pages.push(first, page);
    await assert.rejects(
      prepareWorkflowEventsCsv(csvQuery, [{ kind: 'metadata', name: 'runDurationMs' }], new AbortController().signal),
      reason,
    );
    assert.equal(pages.length, 0);
  }
});

test('CSV cancellation after a page prevents further reads and produces no completed file', async (t) => {
  const owner = new AbortController();
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    owner.abort();
    return Response.json(csvPage([csvRow], 'next'));
  });
  await assert.rejects(prepareWorkflowEventsCsv(csvQuery, ['event'], owner.signal), { name: 'AbortError' });
  assert.equal(fetch.mock.callCount(), 1);
});

test('a failed later CSV page or expired export deadline cannot produce a partial file', async (t) => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    if (++calls === 1) return Response.json(csvPage([csvRow], 'next'));
    throw new Error('Connection failed.');
  });
  const signal = new AbortController().signal;
  await assert.rejects(prepareWorkflowEventsCsv(csvQuery, ['event'], signal), /Connection failed/);
  assert.equal(calls, 2);
  t.mock.method(AbortSignal, 'timeout', () => AbortSignal.abort(new DOMException('Deadline expired', 'TimeoutError')));
  await assert.rejects(prepareWorkflowEventsCsv(csvQuery, ['event'], signal), /took too long/);
  assert.equal(calls, 2);
});

test('the initial range rounds up to the minute and spans exactly 24 hours', () => {
  const boundary = Date.parse('2026-11-01T06:30:00Z');
  for (const now of [boundary - 1, boundary]) {
    const { from, to } = initialWorkflowEventRange(now);
    assert.equal(Date.parse(to), boundary);
    assert.equal(Date.parse(from), boundary - 86400000);
  }
});

const filterField = { kind: 'data' as const, path: ['a.b', 'user_id'] };
const fieldName = encodeEventField(filterField);
function condition(operator: string, value: unknown, type = 'string', field = fieldName) {
  return toEventFilter({ combinator: 'and', rules: [{ field, operator, value }] }, new Map([[fieldName, type]]));
}

test('the query builder submits typed values and drops stale values for presence checks', () => {
  const saved = ['one,two', 'three\r\nfour', '"quoted"', '   ', '', ' padded ', 'plain'];
  const text = eventFilterListText(saved);
  assert.deepEqual(parseEventFilterList('001, 002\n' + text, true), ['001', '002', ...saved]);
  assert.equal(text.split('\n').length, saved.length);
  const full = Array.from({ length: 100 }, (_, i) => String(i));
  for (const [operator, type, value, expected] of [
    ['=', 'number', '123', { operator: 'eq', value: 123 }],
    ['in', 'number', parseEventFilterList('10,20,\r\n30\n\n40\n'), { operator: 'in', value: [10, 20, 30, 40] }],
    ['notIn', 'boolean', parseEventFilterList('true, false\ntrue'), { operator: 'notIn', value: [true, false, true] }],
    ['in', 'string', full, { operator: 'in', value: full }],
    ['in', 'string', parseEventFilterList(text + '\nadded'), { operator: 'in', value: [...saved, 'added'] }],
    ['in', 'string', 'one,two', { operator: 'in', value: ['one,two'] }],
    ['null', 'string', 'stale', { operator: 'isNull' }],
    ['missing', 'number', 123, { operator: 'missing' }],
    ['notNull', 'boolean', true, { operator: 'notNull' }],
    ['exists', 'string', ['stale'], { operator: 'exists' }],
  ] as const) {
    assert.deepEqual(
      condition(operator, value, type),
      { combinator: 'and', rules: [{ field: filterField, ...expected }] },
      operator,
    );
  }
});

test('value conditions preserve legacy rules and explicit OR, and an empty root means no restriction', () => {
  for (const history of [
    { kind: 'first' },
    { kind: 'returning' },
    { kind: 'previous' },
    { kind: 'notPrevious' },
    { kind: 'active', days: 1 },
    { kind: 'inactive', days: 3650 },
    { combinator: 'or', rules: [{ kind: 'first' }] },
  ] satisfies DistinctHistory[]) {
    assert.deepEqual(toDistinctHistory(restoreDistinctHistory(history), filterField), history);
  }
  assert.equal(toDistinctHistory({ combinator: 'and', rules: [] }, filterField), undefined);
  for (const operator of ['missing', 'exists', 'null', 'notNull']) {
    const draft = { combinator: 'and', rules: [{ field: 'distinct', operator, value: 'stale' }] };
    assert.throws(() => toDistinctHistory(draft, filterField), /compatible/, operator);
  }
});

test('unfinished or incompatible conditions cannot silently broaden a query', () => {
  assert.throws(() => condition('sql', '1'), /unfinished/);
  assert.throws(() => condition('=', '1', 'number', 'null'), /valid field/);
  assert.throws(() => decodeEventField('{"kind":"metadata","name":"sql"}'), /valid field/);
  assert.throws(
    () => toEventFilter({ combinator: 'and', rules: [{ combinator: 'or', rules: [] }] }, new Map()),
    /empty filter/,
  );
  assert.throws(
    () =>
      toEventFilter(
        { combinator: 'and', rules: [{ field: fieldName, operator: '=', value: 'x', valueSource: 'field' }] },
        new Map(),
      ),
    /unfinished/,
  );
  assert.throws(() => condition('contains', '1', 'number'), /compatible/);
  assert.throws(() => condition('>', 1, 'boolean'), /compatible/);
  for (const value of [true, 'not a number', '9007199254740993'])
    assert.throws(() => condition('=', value, 'number'), /valid number/);
  for (const value of [null, undefined]) {
    assert.throws(() => condition('=', value), /filter value/);
    assert.throws(() => condition('notIn', [value]), /filter value/);
  }
  for (const value of [null, undefined, '', parseEventFilterList('\n ,'), Array(101).fill('id')])
    assert.throws(() => condition('in', value), /1–100 values/);
  assert.throws(() => condition('in', ['true', 'maybe'], 'boolean'), /true or false/);
});

test('local date edits reject skipped clock times without rewriting the displayed draft', (t) => {
  const previous = process.env.TZ;
  process.env.TZ = 'America/New_York';
  t.after(() => {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  });
  const skipped = '2026-03-08T02:30';
  assert.equal(localTime(skipped), skipped);
  for (const from of [skipped, '2026-02-30T01:00', ''])
    assert.throws(() => parseWorkflowEventRange(from, '2026-03-09T02:30'), /valid.*date/);
  for (const [from, to, expected] of [
    ['2026-03-08T01:30:00.123', '2026-03-08T03:30:00.456', ['2026-03-08T06:30:00.123Z', '2026-03-08T07:30:00.456Z']],
    ['1800-01-01T01:30:00.123', '1800-01-01T03:30:00.456', ['1800-01-01T06:26:02.123Z', '1800-01-01T08:26:02.456Z']],
  ] as const) {
    assert.deepEqual(parseWorkflowEventRange(from, to), { from: expected[0], to: expected[1] });
    assert.equal(localTime(expected[0]), from);
  }
  assert.equal(localTime('not-a-dateZ'), '');
});

test('saved queries round-trip filters, value types, date range, grouping and display columns', () => {
  const user = fieldName;
  const active = encodeEventField({ kind: 'data', path: ['active'] });
  const unused = [
    { field: { kind: 'data' as const, path: ['planned_count'] }, type: 'number' },
    { field: { kind: 'data' as const, path: ['planned_flag'] }, type: 'boolean' },
    { field: { kind: 'data' as const, path: ['literal.dot'] }, type: 'string' },
  ];
  const draft = {
    from: '2026-12-01T04:00:00.123456+04:00',
    to: '2026-12-01T00:00:00.123457Z',
    eventName: 'event',
    source: 'editor-server',
    projectId: 'project',
    mode: 'summary' as const,
    metric: 'distinct' as const,
    distinct: user,
    valueConditions: {
      combinator: 'and',
      rules: [
        { field: 'distinct', operator: 'notIn', value: ['0', '2'] },
        {
          combinator: 'or',
          rules: [
            { field: 'distinct', operator: 'first', value: '' },
            { field: 'distinct', operator: 'active', value: { days: '14' } },
          ],
        },
      ],
    },
    groups: [active, ''] as [string, string],
    columns: ['event', user, active],
    filters: {
      combinator: 'and',
      rules: [
        { field: user, operator: 'in', value: [123, 456] },
        {
          combinator: 'or',
          rules: [
            { field: active, operator: '=', value: 'false' },
            { field: user, operator: 'missing', value: '' },
          ],
        },
      ],
    },
  };
  const types = new Map([
    [user, 'number'],
    [active, 'boolean'],
    ...unused.map(({ field, type }) => [encodeEventField(field), type] as const),
    [encodeEventField({ kind: 'data', path: ['suggested_only'] }), 'number'],
  ]);
  const customFields = [decodeEventField(user), ...unused.map(({ field }) => field)];
  const saved = captureWorkflowEventQuery(draft, types, customFields);
  assert.deepEqual([saved.query.from, saved.query.to], [draft.from, draft.to]);
  assert.deepEqual(saved.query.distinctHistory, {
    combinator: 'and',
    rules: [
      { operator: 'notIn', value: [0, 2] },
      { combinator: 'or', rules: [{ kind: 'first' }, { kind: 'active', days: 14 }] },
    ],
  });
  assert.deepEqual(saved.fieldTypes, [
    { field: decodeEventField(user), type: 'number' },
    { field: decodeEventField(active), type: 'boolean' },
    ...unused,
  ]);
  const restored = restoreWorkflowEventQuery(JSON.parse(JSON.stringify(saved)));
  const restoredTypes = new Map(restored.fields.map(({ field, type }) => [encodeEventField(field), type]));
  const restoredFields = restored.fields.map(({ field }) => field);
  assert.deepEqual(captureWorkflowEventQuery(restored.draft, restoredTypes, restoredFields), saved);
  assert.deepEqual(
    captureWorkflowEventQuery(restored.draft, restoredTypes, restoredFields.slice(0, -1)).fieldTypes,
    saved.fieldTypes.slice(0, -1),
    'Removed unused fields must not return just because their types remain available',
  );
  assert.deepEqual(saved.columns, ['event', decodeEventField(user), decodeEventField(active)]);
  assert.deepEqual(restoreWorkflowEventQuery({ ...saved, columns: [] }).draft.columns, []);
  assert.throws(() => restoreWorkflowEventQuery({ ...saved, columns: ['event', 'event'] }), /Duplicate saved column/);
  assert.throws(() => restoreWorkflowEventQuery({ ...saved, columns: [{ kind: 'data', path: [] }] }), /valid field/);
  assert.ok(!('cursor' in saved.query) && !('limit' in saved.query));
  for (const [entry, reason] of [
    [{ field: { kind: 'data', path: 'not-an-array' }, type: 'number' }, /valid field/],
    [{ field: { kind: 'data', path: ['unused'] }, type: 'unsupported' }, /field type/],
    [saved.fieldTypes[0], /Duplicate saved field/],
  ] as const) {
    const invalid = { ...saved, fieldTypes: [...saved.fieldTypes, entry] };
    assert.throws(() => restoreWorkflowEventQuery(JSON.parse(JSON.stringify(invalid))), reason);
  }
});

test('query response validation requires snapshots for outcome predicates and aggregates even without projected run columns', async (t) => {
  let body: unknown = { rows: null, groups: [] };
  const signal = new AbortController().signal;
  t.mock.method(globalThis, 'fetch', async () => Response.json(body));
  await assert.rejects(workflowEventsRequest('query', csvQuery, signal), /invalid.*response/i);
  body = csvPage([]);
  const field = { kind: 'metadata', name: 'runResult' } as const;
  for (const query of [
    { ...csvQuery, filter: { combinator: 'or', rules: [{ field, operator: 'exists' }] } },
    { ...csvQuery, mode: 'summary', groupBy: [field] },
    { ...csvQuery, mode: 'summary', metric: 'distinct', distinctField: field },
  ])
    await assert.rejects(workflowEventsRequest('query', query, signal), /outcome view/i);
});

test('saved conditions without type hints keep numeric run times and literal IDs across discovery', () => {
  const field = { kind: 'metadata', name: 'runDurationMs' } as const;
  const query: WorkflowEventQuery = {
    ...csvQuery,
    mode: 'summary',
    metric: 'distinct',
    distinctField: filterField,
    filter: { combinator: 'and', rules: [{ field, operator: 'gte', value: 0 }] },
    distinctHistory: { operator: 'in', value: ['001', '025'] },
  };
  const { draft, fields } = restoreWorkflowEventQuery({
    query,
    columns: [],
    source: '',
    projectId: '',
    fieldTypes: [],
  });
  const discovered = workflowEventFields([{ field: filterField, type: 'number' }, ...fields]);
  const saved = captureWorkflowEventQuery(draft, new Map(discovered.map((f) => [f.name, f.type])), []);
  assert.deepEqual(saved.query.filter, query.filter);
  assert.deepEqual(saved.query.distinctHistory, query.distinctHistory);
  assert.deepEqual(saved.fieldTypes, [
    { field, type: 'number' },
    { field: filterField, type: 'string' },
  ]);
});

test('submitted query identity includes active types and excludes inactive controls and paging', () => {
  const field = encodeEventField({ kind: 'data', path: ['user_id'] });
  const draft: WorkflowEventQueryDraft = {
    ...eventDraft,
    eventName: 'event',
    source: 'editor-server',
    projectId: 'p',
    filters: { combinator: 'and', rules: [{ field, operator: '=', value: '123' }] },
  };
  const numbers = new Map([[field, 'number']]);
  const identity = (d: WorkflowEventQueryDraft, types = numbers) =>
    workflowEventQueryIdentity(buildWorkflowEventQuery(d, types));
  const numeric = buildWorkflowEventQuery(draft, numbers);
  assert.notEqual(identity(draft), identity(draft, new Map([[field, 'string']])));
  assert.equal(
    identity(draft),
    workflowEventQueryIdentity({ ...numeric, cursor: 'next', limit: 2, includeRunMetadata: true, outcomeView: 'view' }),
  );

  const summary = { ...draft, mode: 'summary' as const, metric: 'distinct' as const, distinct: field };
  const conditions = (days: number) => restoreDistinctHistory({ kind: 'inactive', days });
  const inactive = { ...summary, valueConditions: conditions(7) };
  assert.notEqual(identity(summary), identity(inactive));
  assert.notEqual(identity(inactive), identity({ ...inactive, valueConditions: conditions(8) }));
  // Inactive controls must neither affect the request nor prevent it from running.
  const invalid = { ...inactive, valueConditions: conditions(0) };
  assert.throws(() => identity(invalid), /whole number of days/);
  assert.equal(identity(draft), identity({ ...invalid, mode: 'events', groups: [field, ''] }));
  assert.equal(identity({ ...summary, metric: 'count' }), identity({ ...invalid, metric: 'count' }));
});

test('removing a custom field preserves other controls and cannot silently broaden a condition', () => {
  const field = encodeEventField({ kind: 'data', path: ['count'] });
  const other = encodeEventField({ kind: 'data', path: ['category'] });
  const draft: WorkflowEventQueryDraft & { columns: string[] } = {
    ...eventDraft,
    eventName: 'event',
    source: 'editor-server',
    projectId: 'p',
    mode: 'summary',
    metric: 'distinct',
    distinct: field,
    groups: [field, other],
    columns: ['event', field, other],
    filters: {
      combinator: 'and',
      rules: [
        { field: other, operator: '=', value: 'normal' },
        { combinator: 'or', rules: [{ field, operator: '>', value: '5' }] },
      ],
    },
  };
  const original = structuredClone(draft);
  const next = removeWorkflowEventField(draft, field);
  assert.deepEqual(draft, original);
  assert.deepEqual(next, {
    ...original,
    distinct: '',
    groups: ['', other],
    columns: ['event', other],
    filters: {
      combinator: 'and',
      rules: [original.filters.rules[0], { combinator: 'or', rules: [{ field: '~', operator: '>', value: '5' }] }],
    },
  });
  assert.throws(() => buildWorkflowEventQuery(next, new Map()), /unfinished filter/);
  assert.deepEqual(removeWorkflowEventField(draft, 'absent'), draft);
});

test('successful event validation preserves arbitrary JSON keys without projecting data', async (t) => {
  const data = JSON.parse('{"__proto__":{"value":1},"a.b":null}');
  const body = csvPage([{ ...csvRow, data }]);
  t.mock.method(globalThis, 'fetch', async () => Response.json(body));
  const response = await workflowEventsRequest('query', csvQuery, new AbortController().signal);
  assert.deepEqual(response.rows[0]?.data, data);
  assert.equal(Object.hasOwn(response.rows[0]!.data, '__proto__'), true);
});

test('Combine keeps alias identity, typed paths and headers across save and editing; dangling selections cannot run', () => {
  const d = newCombineDraft(),
    f = { kind: 'data' as const, path: ['id.with.dot'] },
    key = JSON.stringify(f);
  d.from = '2026-12-01T04:00:00.123456+04:00';
  d.to = '2026-12-01T00:00:00.123457Z';
  for (const [i, s] of d.sources.entries()) {
    s.selector = { kind: 'event', eventName: 'business-' + i };
    s.fields = [{ field: f, type: 'number' }];
    s.keys = [key];
  }
  d.match = 'fields';
  d.columns[0]!.label = 'Source 1 · Time (UTC)';
  d.columns[1]!.label = 'Checkout time';
  d.columns.push({ alias: d.sources[0]!.id, key, label: 'Business ID' });
  d.conditions = { combinator: 'and', rules: [{ field: refId(d.sources[0]!.id, f), operator: '=', value: '0' }] };
  const saved = captureCombine(d),
    reopened = restoreCombine(saved);
  const headers = (zone: string) => combineColumns(saved, zone).map((column) => column.label);
  assert.deepEqual(headers('Asia/Tbilisi'), ['Source 1 · Time', 'Checkout time', 'Business ID']);
  assert.deepEqual(
    headers('UTC'),
    d.columns.map((column) => column.label),
  );
  assert.deepEqual(captureCombine(reopened), saved);
  reopened.sources[0]!.label = 'Renamed source';
  assert.deepEqual(captureCombine(reopened).filter, saved.filter);
  const three = addCombineSource(reopened);
  const replacement = addCombineSource({ ...three, sources: [three.sources[0]!, three.sources[2]!] });
  assert.equal(new Set(replacement.sources.map((s) => s.label)).size, 3);
  assert.notEqual(replacement.sources[2]!.id, three.sources[1]!.id);
  reopened.sources[0]!.fields = [];
  assert.throws(() => captureCombine(reopened), /current field|current source/);
});

test('comparison arithmetic rounds ties half up, keeps large counts exact and leaves undefined ratios blank', () => {
  const calculate = (left: string, right: string, ...operators: ComparisonCalculation['operator'][]) =>
    comparisonValues(
      { labels: ['A', 'B'], excluded: false, rows: [{ counts: [left, right] }] },
      {
        series: [{ queryId: 'a' }, { queryId: 'b' }],
        calculations: operators.map((operator) => ({ operator, left: 0, right: 1, label: operator })),
      },
    ).rows[0]!.counts;
  assert.deepEqual(calculate('1', '32', 'percentage', 'subtract'), ['3.13', '-31']);
  assert.deepEqual(calculate('1', '64', 'divide', 'percentage'), ['0.01563', '1.56']);
  assert.deepEqual(calculate('0', '3', 'percentage'), ['0']);
  assert.deepEqual(calculate('1', '0', 'percentage', 'divide'), [null, null]);
  assert.deepEqual(calculate('9007199254740993', '2', 'add', 'multiply', 'divide'), [
    '9007199254740995',
    '18014398509481986',
    '4503599627370496.5',
  ]);
});

test('comparison gaps preserve the calendar, series colors and missing sort keys', () => {
  const values = {
    labels: ['Share', 'Never defined', 'Delta'],
    rows: [
      { bucketStart, counts: [null, null, '0'] },
      { bucketStart: '2026-12-01T20:00:00Z', counts: ['25', null, '-1'] },
      { bucketStart: '2026-12-02T20:00:00Z', counts: [null, null, null] },
    ],
  };
  const table = comparisonTable(values, day);
  assert.deepEqual(table.sortKeys?.[1], { 0: null, 2: null });
  assert.deepEqual(table.sortKeys?.[3], { 2: null });
  const chart = comparisonChart(values, day);
  const { series, rows } = chartTimeline(chart.points, day, chart.orderedSeries, chart.emptyPeriods);
  assert.deepEqual(
    series.map((s) => [s.label, 'colorIndex' in s && s.colorIndex]),
    [
      ['Share', 0],
      ['Delta', 2],
    ],
  );
  assert.deepEqual(
    rows.map((r) => r.values.size),
    [1, 2, 0],
  );
});

test('Combine queries rejects incomplete series and ambiguous periods before display or export', async (t) => {
  const query = { ...csvQuery, mode: 'compare' as const, series: [{ queryId: 'a' }, { queryId: 'b' }] };
  const first = { bucketStart, counts: ['1', '2'] };
  const second = { bucketStart: '2026-12-01T20:00:00Z', counts: ['0', '3'] };
  const valid = { labels: ['New', 'All'], rows: [first, second], excluded: false };
  let response: unknown = valid;
  t.mock.method(globalThis, 'fetch', async () => Response.json(response));
  const { signal } = new AbortController();
  const read = () => requestEventComparison({ ...query, timeBucket: day }, signal);
  assert.deepEqual(await read(), valid);
  for (const invalid of [
    { labels: ['New'] },
    { rows: [first, { ...second, counts: ['0'] }] },
    { rows: [first, first] },
    { rows: [second, first] },
  ]) {
    response = { ...valid, ...invalid };
    await assert.rejects(read(), /invalid query comparison/);
  }
  response = { ...valid, rows: [{ counts: first.counts }, { counts: second.counts }] };
  await assert.rejects(requestEventComparison(query, signal), /invalid query comparison/);
});

test('Combine events rejects ordinary results, wrong source arity and wrong column arity without replay', async (t) => {
  const q = priceQuery();
  const base = { mode: 'combine', queriedAt: csvPage().queriedAt, invalidKeys: [0, 0] };
  let response: Response;
  const fetch = t.mock.method(globalThis, 'fetch', async () => response.clone());
  for (const invalid of [
    csvPage(),
    { ...base, invalidKeys: [0], rows: [] },
    { ...base, rows: [{ counts: [1], cells: [[], []] }] },
    { ...base, rows: [{ counts: [1, 1], cells: [[]] }] },
  ]) {
    response = Response.json(invalid);
    const before = fetch.mock.callCount();
    await assert.rejects(requestCombinedEvents(q, new AbortController().signal), /valid Combine/);
    assert.equal(fetch.mock.callCount(), before + 1);
  }
  response = Response.json({ error: 'Invalid event query. Check its fields, operators and values.' }, { status: 400 });
  const before = fetch.mock.callCount();
  await assert.rejects(requestCombinedEvents(q, new AbortController().signal), /older version/);
  assert.equal(fetch.mock.callCount(), before + 1);
});
