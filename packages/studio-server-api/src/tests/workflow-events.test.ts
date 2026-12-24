import { parseCombine } from '../workflow-events/combine-definition.js';
import { parseAnalysis, compileAnalysis } from '../workflow-events/analytics.js';
import { parseAnalysisLibrary } from '../workflow-events/analytics-settings.js';
import { getSavedCombineRepository, parseSavedCombine } from '../workflow-events/combine-settings.js';
import type { CombineQuery } from '../../../studio-server-shared/workflow-events-combine.js';
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { compileEventQuery } from '../workflow-events/query.js';
import { nodeQuery, parseEventQueryDefinition } from '../workflow-events/query-definition.js';
import {
  bindEventVariables,
  eventVariablesRepository,
  parseEventVariables,
  savedVariableDependencies,
} from '../workflow-events/variables.js';
import { cursorOutcomeView, decodeOutcomeView, encodeOutcomeView } from '../workflow-events/outcome-view.js';
import { legacyWorkflowEventRetentionDays } from '../workflow-events/config.js';
import type { WorkflowEventQuery } from '@valerypopoff/rivet-studio-server-shared/workflow-events-types.js';
import type { RootRunCompletion } from '@valerypopoff/rivet2-node';
import { testEventStore } from './helpers/workflow-event-store.js';
import { EventBusyError, type WorkflowEventStore } from '../workflow-events/store.js';
import { readWorkflowEventPage } from '../workflow-events/node-reader.js';
import {
  isWorkflowEventRecordingEnabled,
  readWorkflowEventSettings,
  readLiveWorkflowEventSettings,
  writeWorkflowEventSettings,
  workflowEventSettingsRepository,
} from '../workflow-events/settings.js';
import { runOutsideAppSettingsSnapshot, runWithAppSettingsSnapshot } from '../app-settings/settings-repository.js';
import { createDeferred } from './helpers/managed-backend-harness.js';
import { withMemoryAppSettings } from './helpers/memory-app-settings.js';
import {
  savedWorkflowEventQueriesRepository,
  comparisonSources,
  parseComparison,
  readSavedWorkflowEventQueries,
  writeSavedWorkflowEventQueries,
} from '../workflow-events/saved-queries.js';
import {
  createServerWorkflowEventService,
  disposeWorkflowEvents,
  getWorkflowEventStore,
  drainWorkflowEvents,
  drainWorkflowEventAcceptedWork,
} from '../workflow-events/runtime.js';
after(disposeWorkflowEvents);

const now = Date.now();
const base: WorkflowEventQuery = {
  from: new Date(now - 3600000).toISOString(),
  to: new Date(now).toISOString(),
  mode: 'events',
};
test('node queries require raw events, one time range and nonempty scope values', () => {
  for (const change of [{ projectId: '' }, { source: '  ' }])
    assert.throws(() => nodeQuery({ ...base, ...change }), /source|projectId/);
  for (const change of [
    { mode: 'summary' },
    { groupBy: [] },
    { metric: 'count' },
    { distinctHistory: { kind: 'first' } },
    { outcomeView: 'snapshot' },
  ])
    assert.throws(() => nodeQuery({ ...base, ...change }), /raw Events/);
  assert.throws(() => nodeQuery({}), /from and to.*ISO/);
  assert.throws(() => nodeQuery({ ...base, cursor: '' }), /Invalid cursor.*Next query/);
  assert.throws(() => nodeQuery({ ...base, filter: { field: 'secret-value' } }), /Invalid filter.*operator/);
  assert.throws(() => nodeQuery({ ...base, timeBucket: { unit: 'day' } }), /timeBucket.*timeZone/);
  const last = { amount: 1, unit: 'hours' };
  for (const change of [{ from: base.from }, { to: base.to }, { cursor: 'next' }])
    assert.throws(() => nodeQuery({ last, ...change }), /either last/);
});

test('project and source restrict every alternative of an OR filter', () => {
  const eq = (name: string, value: string) => ({ field: { kind: 'metadata', name }, operator: 'eq', value });
  const alternative = { combinator: 'or', rules: [eq('eventName', 'visit'), eq('eventName', 'purchase')] };
  const { filter } = nodeQuery({ ...base, projectId: 'demo', source: 'editor-server', filter: alternative });
  assert.ok(filter && 'rules' in filter);
  assert.equal(filter.combinator, 'and');
  assert.deepEqual(
    new Set(filter.rules),
    new Set([alternative, eq('projectId', 'demo'), eq('source', 'editor-server')]),
  );
});

test('node pagination leaves space for the server cursor without enlarging the query budget', () => {
  const query = {
    ...base,
    filter: { field: { kind: 'metadata', name: 'eventName' }, operator: 'in', value: Array(8).fill('a'.repeat(8000)) },
  };
  const page = nodeQuery(query);
  const cursor = 'a'.repeat(4096);
  assert.deepEqual(nodeQuery({ ...page, cursor }), { ...page, cursor });
  assert.throws(() => nodeQuery({ ...query, projectId: 'x'.repeat(2000) }), /64 KiB/);
});

test('analytics limits the source, field types, interval and statistic before execution or save', () => {
  const field = { kind: 'data', path: ['a.b', 'field with spaces'] };
  const query = {
    mode: 'analytics',
    source: { from: base.from, to: base.to, eventName: 'a turn' },
    timeBucket: { unit: 'week', timeZone: 'Asia/Tbilisi' },
    entity: field,
    property: 'max',
    input: { field, type: 'number' },
    statistic: 'average',
  };
  const library = {
    entities: [{ name: 'Player', field }],
    reports: [{ name: 'Depth', id: 'ca264d56-60a4-4db2-bde2-98cf1d7e7c66', query, fields: [query.input] }],
  };
  assert.deepEqual(parseAnalysisLibrary(library), library);
  const withColumns = (columns: string[]) => ({ ...library, reports: [{ ...library.reports[0], columns }] });
  const reordered = withColumns(['count', 'value']);
  assert.deepEqual(parseAnalysisLibrary(reordered), reordered);
  for (const columns of [['group'], ['value', 'value'], ['input']]) {
    assert.throws(() => parseAnalysisLibrary(withColumns(columns)), { status: 400 });
  }
  const breakdown = { kind: 'data', path: ['story'] };
  const byStory = { ...library.reports[0], query: { ...query, breakdown } };
  assert.throws(() => parseAnalysisLibrary({ ...library, reports: [byStory] }), /breakdown field/);
  const compiled = compileAnalysis(parseAnalysis(query));
  assert.ok(!compiled.text.includes('field with spaces') && !compiled.text.includes('a turn'));
  assert.ok(compiled.values.includes('a turn'));
  assert.ok(compiled.values.includes('Asia/Tbilisi'));
  for (const invalid of [
    { entity: undefined },
    { input: { field, type: 'string' } },
    { property: 'changed' },
    { statistic: 'unknown' },
    { timeBucket: { unit: 'hour', timeZone: 'Unknown/City' } },
    { timeBucket: { unit: 'second', timeZone: 'UTC' } },
    { gapLimitSeconds: 5 },
    { property: 'elapsed', input: undefined, gapLimitSeconds: 0 },
    { source: { ...query.source, limit: 1 } },
    { source: { ...query.source, to: base.from } },
    { source: { ...query.source, filter: { field, operator: 'gt', value: '3' } } },
  ]) {
    assert.throws(() => compileAnalysis(parseAnalysis({ ...query, ...invalid })), { status: 400 });
    assert.throws(
      () => parseAnalysisLibrary({ ...library, reports: [{ ...library.reports[0], query: { ...query, ...invalid } }] }),
      { status: 400 },
    );
  }
  assert.throws(() => parseAnalysisLibrary({ ...library, entities: [] }), /saved report needs/);
  assert.throws(
    () => parseAnalysisLibrary({ ...library, entities: [...library.entities, { name: 'Other', field }] }),
    /Duplicate/,
  );
});

const event = {
  eventName: 'event',
  operationId: JSON.stringify(['root', 'graph', 'node', 0]),
  payload: '{}',
  metadata: {
    rootRunId: 'root',
    graphRunId: 'graph',
    processId: 'node',
    splitIndex: 0,
    projectId: 'p',
    rootProjectId: 'p',
    graphId: 'g',
    nodeId: 'n',
    projectName: 'Project',
    graphName: 'Main',
    nodeName: 'Event',
  },
};
test('event and value conditions each allow four group levels and 32 rules across the tree', () => {
  const distinctField = { kind: 'data', path: ['id'] };
  const query = { ...base, mode: 'summary', metric: 'distinct', distinctField };
  const filter = { field: distinctField, operator: 'eq', value: 1 };
  const distinctHistory = { kind: 'first' };
  const group = (...rules: unknown[]) => ({ combinator: 'and', rules });
  const full = (rule: unknown) => group(...Array(32).fill(rule));
  parseEventQueryDefinition({ ...query, filter: full(filter), distinctHistory: full(distinctHistory) });
  for (const [key, rule] of Object.entries({ filter, distinctHistory })) {
    const parse = (tree: unknown) => parseEventQueryDefinition({ ...query, [key]: tree });
    const deepest = group(group(group(group(rule))));
    parse(deepest);
    assert.throws(() => parse(group(deepest)), /too complex/, key);
    assert.throws(() => parse(group(full(rule), rule)), /32 (filter|value) conditions/, key);
  }
});

test('event query rejects invalid ranges, filters and malformed cursors', () => {
  const rule = { field: { kind: 'data', path: ['a'] }, operator: 'eq', value: 1 };
  assert.throws(() => parseEventQueryDefinition({ ...base, filter: { ...rule, operator: 'in' } }), /nonempty list/);
  for (const input of [
    null,
    { ...base, from: 'not-a-date' },
    { ...base, to: '2026-12-01T00:00:00+25:00' },
    { ...base, sql: 'DROP TABLE workflow_events' },
    { ...base, mode: 'summary', metric: 'distinct' },
    ...['\0', '\ud800'].map((value) => ({ ...base, filter: { ...rule, value } })),
  ]) {
    assert.throws(() => parseEventQueryDefinition(input), { status: 400 });
  }
  for (const cursor of [
    'garbage',
    Buffer.from('null').toString('base64url'),
    Buffer.from('{}').toString('base64url'),
  ]) {
    assert.throws(() => compileEventQuery({ ...base, cursor }), /cursor/i);
  }
});
test('event values and paths remain SQL parameters; literal text wildcard escaping is explicit', () => {
  const value = "%' OR 1=1 --\\_";
  const path = ["a.b'", '__proto__'];
  const compiled = compileEventQuery(
    parseEventQueryDefinition({ ...base, filter: { field: { kind: 'data', path }, operator: 'contains', value } }),
  );
  assert.ok(!compiled.text.includes(value));
  assert.ok(!compiled.text.includes(path[0]!));
  assert.deepEqual(compiled.values.find(Array.isArray), path);
  assert.ok(compiled.values.includes(String.raw`%\%' OR 1=1 --\\\_%`));
});

test('value conditions require a distinct summary, valid windows and typed inputs', () => {
  const query = { ...base, mode: 'summary', metric: 'distinct', distinctField: { kind: 'data', path: ['id'] } };
  const distinctHistory = { kind: 'first' };
  for (const history of [
    { kind: 'active', days: 1 },
    { kind: 'inactive', days: 3650 },
  ]) {
    assert.deepEqual(parseEventQueryDefinition({ ...query, distinctHistory: history }).distinctHistory, history);
  }
  const parse = (history: unknown) => parseEventQueryDefinition({ ...query, distinctHistory: history });
  const simple = compileEventQuery(parse({ operator: 'startsWith', value: 'premium_' }));
  assert.doesNotMatch(simple.text, /\bOVER\s*\(/i, 'A comparison alone needs no history window');
  assert.ok(simple.values.includes(String.raw`premium\_%`));
  assert.throws(() => parse({ operator: 'notIn', value: [1, '1'] }), /one value type/);
  assert.throws(() => parse({ operator: 'gt', value: '123' }), /number/);
  assert.throws(() => parse({ operator: 'endsWith', value: false }), /string/);
  assert.throws(
    () =>
      parseEventQueryDefinition({
        ...query,
        distinctField: { kind: 'metadata', name: 'runResult' },
        distinctHistory: { operator: 'contains', value: 'successful' },
      }),
    /valid run result/,
  );
  assert.throws(() => parseEventQueryDefinition({ ...base, distinctHistory }), /distinct count/);
  assert.throws(() => parseEventQueryDefinition({ ...query, metric: 'count', distinctHistory }), /distinct count/);
  for (const invalid of [
    { kind: 'unknown' },
    { kind: 'previous', days: 1 },
    { kind: 'first', field: query.distinctField },
    { operator: 'eq', value: 'alice', field: query.distinctField },
    { operator: 'isNull', value: true },
    { operator: 'in', value: [] },
    { operator: 'neq' },
    { combinator: 'and', rules: [] },
    { combinator: 'xor', rules: [distinctHistory] },
    { combinator: 'or', rules: [distinctHistory, { kind: 'active', days: 0 }] },
    ...[undefined, 0, 0.5, 3651].map((days) => ({ kind: 'inactive', days })),
  ])
    assert.throws(() => parse(invalid), /distinct condition/);
});

test('run conditions reject invalid results and preserve zero durations', () => {
  const parse = (name: string, value: unknown) =>
    parseEventQueryDefinition({ ...base, filter: { field: { kind: 'metadata', name }, operator: 'eq', value } });
  for (const value of ['succeeded', 1]) assert.throws(() => parse('runResult', value), /valid run result/);
  assert.throws(() => parse('runDurationMs', '100'), /numeric milliseconds/);
  assert.throws(() => parse('runDurationMs', Infinity), /Invalid filter/);
  for (const [name, value] of [
    ['runResult', 'successful'],
    ['runDurationMs', 0],
  ] as const)
    assert.deepEqual(parse(name, value).filter, { field: { kind: 'metadata', name }, operator: 'eq', value });
});

test('outcome views preserve pagination identity and reject expired, mismatched or unsafe snapshots', (t) => {
  let clock = now;
  t.mock.method(Date, 'now', () => clock);
  const query = { ...base, includeRunMetadata: true };
  const snapshot = { snapshot: '5:10:6,8', epoch: '2026-12-01T00:00:00Z' };
  const token = encodeOutcomeView(query, snapshot);
  assert.deepEqual(decodeOutcomeView(token, { ...query, limit: 1, cursor: 'next' }), snapshot);
  assert.throws(() => decodeOutcomeView(token, { ...query, eventName: 'different' }), /mismatched/);
  assert.throws(() => decodeOutcomeView(Buffer.from('{}').toString('base64url'), query));
  assert.throws(() => decodeOutcomeView('x'.repeat(3073), query), /Invalid outcome view/);
  for (const unsafe of ['9:5:', '5:10:6,6', '5:10:8,6', '5:10:11', '0:18446744073709551616:'])
    assert.throws(() => encodeOutcomeView(query, { ...snapshot, snapshot: unsafe }), unsafe);
  assert.equal(
    cursorOutcomeView({ ...query, cursor: Buffer.from(JSON.stringify({ outcomeView: token })).toString('base64url') }),
    token,
  );
  assert.throws(
    () =>
      cursorOutcomeView({
        ...query,
        outcomeView: token,
        cursor: Buffer.from(JSON.stringify({ outcomeView: 'different' })).toString('base64url'),
      }),
    /Mismatched/,
  );
  clock += 300001;
  assert.throws(() => decodeOutcomeView(token, query), /Expired/);
});
test('legacy retention bootstrap retains the finite policy and rejects misspellings', () => {
  assert.equal(legacyWorkflowEventRetentionDays({}), 30);
  assert.equal(legacyWorkflowEventRetentionDays({ RIVET_WORKFLOW_EVENTS_RETENTION_DAYS: '90' }), 90);
  assert.throws(() => legacyWorkflowEventRetentionDays({ RIVET_WORKFLOW_EVENTS_RETENTION_DAYS: '0' }));
  assert.throws(() => legacyWorkflowEventRetentionDays({ RIVET_WORKFLOW_EVENTS_RETENTION_DAYS: 'many' }));
});

test('legacy event settings preserve retention on upgrade and saved retention ignores the old environment', async () => {
  const previous = process.env.RIVET_WORKFLOW_EVENTS_RETENTION_DAYS;
  process.env.RIVET_WORKFLOW_EVENTS_RETENTION_DAYS = '90';
  try {
    await withMemoryAppSettings(async (backend) => {
      const current = await backend.read('workflow events');
      await backend.write({
        key: 'workflow events',
        expectedRevision: current!.revision,
        schemaVersion: 1,
        value: { version: 1, enabled: true, updatedAt: null },
      });
      workflowEventSettingsRepository.invalidate();
      assert.equal((await readWorkflowEventSettings()).retentionDays, 90);
      await writeWorkflowEventSettings(
        { enabled: true, retentionDays: 45 },
        workflowEventSettingsRepository.readSync().revision,
      );
      process.env.RIVET_WORKFLOW_EVENTS_RETENTION_DAYS = 'invalid';
      workflowEventSettingsRepository.invalidate();
      assert.equal((await readWorkflowEventSettings()).retentionDays, 45);
      await writeWorkflowEventSettings({ enabled: false }, workflowEventSettingsRepository.readSync().revision);
      assert.equal(readLiveWorkflowEventSettings().retentionDays, 45);
      assert.equal((await backend.read('workflow events'))!.schemaVersion, 2);
      process.env.RIVET_WORKFLOW_EVENTS_RETENTION_DAYS = '90';
    });
  } finally {
    if (previous === undefined) delete process.env.RIVET_WORKFLOW_EVENTS_RETENTION_DAYS;
    else process.env.RIVET_WORKFLOW_EVENTS_RETENTION_DAYS = previous;
  }
});

test('saved retention changes do not reject date filters before or after SQL', async () => {
  await withMemoryAppSettings(async () => {
    let released = 0;
    let duringQuery: (() => Promise<unknown>) | undefined;
    const store = testEventStore(
      async () => {
        await duringQuery?.();
        return { rows: [] };
      },
      () => {
        released++;
      },
    );
    await writeWorkflowEventSettings(
      { enabled: false, retentionDays: 30 },
      workflowEventSettingsRepository.readSync().revision,
    );
    const query = { ...base, from: new Date(now - 8 * 86400000).toISOString() };
    await store.query(query);
    duringQuery = () =>
      writeWorkflowEventSettings(
        { enabled: false, retentionDays: 7 },
        workflowEventSettingsRepository.readSync().revision,
      );
    await store.query(query);
    duringQuery = undefined;
    assert.equal(readLiveWorkflowEventSettings().retentionDays, 7);
    await store.query(query);
    assert.equal(released, 3);
  });
});

const savedId = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');

// Each collection violates only one invariant, so duplicate IDs cannot mask a missing count limit.
function invalidSavedCollections<T extends { id: string; name: string }>(item: T) {
  const another = (i: number) => ({ ...item, id: savedId(i), name: 'Report ' + i });
  return [
    [item, { ...item, name: 'Different report' }],
    [item, { ...another(1), name: item.name.toUpperCase() }],
    Array.from({ length: 51 }, (_, i) => another(i)),
  ];
}

test('Combine queries validates source counts, operands and visible series before reading', () => {
  const series = Array.from({ length: 7 }, (_, i) => ({ queryId: savedId(i) }));
  const comparison = { ...base, mode: 'compare', series: series.slice(0, 6) };
  assert.deepEqual(parseComparison(comparison), comparison);
  const share = { label: 'Share', operator: 'percentage', left: 0, right: 1 };
  assert.throws(
    () => parseComparison({ ...comparison, calculations: [{ ...share, operator: 'eval' }] }),
    /valid calculations/,
  );
  assert.throws(() => parseComparison({ ...comparison, calculations: [{ ...share, right: 6 }] }), /both inputs/);
  assert.throws(() => parseComparison({ ...comparison, calculations: [share], includeSources: true }), /six series/);
  for (const change of [
    { series: series.slice(0, 1) },
    { series },
    { filter: {} },
    { series: [series[0], { ...series[1], rows: 'invalid' }] },
  ]) {
    assert.throws(() => parseComparison({ ...comparison, ...change }), /saved summaries/);
  }
});

test('comparisons follow saved summaries by ID and reject broken or ambiguous dependencies atomically', async () => {
  await withMemoryAppSettings(async () => {
    const weekly: WorkflowEventQuery = { ...base, mode: 'summary', timeBucket: { unit: 'week', timeZone: 'UTC' } };
    const source = (n: number, name: string, query = weekly) => ({
      id: savedId(n),
      name,
      definition: { query, source: '', projectId: '', fieldTypes: [], columns: [] },
    });
    const a = source(1, 'A');
    const b = source(2, 'B');
    const pair = (queryId: string) => ({
      id: savedId(0),
      name: 'Players',
      definition: parseComparison({ ...base, mode: 'compare', series: [{ queryId: a.id, label: 'All' }, { queryId }] }),
    });
    const combined = pair(b.id);
    const save = (queries: unknown[]) =>
      writeSavedWorkflowEventQueries({ queries }, savedWorkflowEventQueriesRepository.readSync().revision);
    await save([combined, a, b]);
    const renamed = source(2, 'New', { ...weekly, eventName: 'play' });
    const saved = await save([combined, a, renamed]);
    const sources = await comparisonSources(combined.definition, saved.queries);
    assert.deepEqual(
      sources.map((s) => s.label),
      ['All', 'New'],
    );
    assert.ok('eventName' in sources[1]!.query && sources[1]!.query.eventName === 'play');
    assert.equal(sources[1]!.query.timeBucket, undefined);
    const reject = (queries: unknown[], message: RegExp) => assert.rejects(save(queries), { status: 400, message });
    await reject([combined, a], /missing summary/);
    await reject([combined, a, { ...b, name: 'ALL' }], /unique series names/);
    await reject([combined, a, source(2, 'B', base)], /Summary without grouping/);
    const grouped = source(2, 'B', { ...weekly, groupBy: [{ kind: 'metadata', name: 'projectId' }] });
    await reject([combined, a, grouped], /Summary without grouping/);
    await reject([pair(a.id), a], /different saved summary/);
    await reject([pair(combined.id), a], /Summary without grouping/);
    assert.deepEqual(await readSavedWorkflowEventQueries(), saved);
  });
});

const dailySummaries = ['A', 'B'].map((label) => ({
  label,
  query: {
    from: '2026-12-01T00:00:00Z',
    to: '2026-12-03T00:00:00Z',
    mode: 'summary' as const,
    timeBucket: { unit: 'day' as const, timeZone: 'UTC' },
    eventName: label,
  },
}));

test('a failed or misaligned second summary discards the entire comparison and releases the reader', async () => {
  const first = { bucketStart: '2026-12-01T00:00:00Z', count: '1', excluded: '0' };
  const next = { ...first, bucketStart: '2026-12-02T00:00:00Z' };
  for (const failure of ['timeout', 'short', 'misaligned']) {
    let discarded = false;
    const reads: string[] = [];
    const store = testEventStore(
      async (_, values) => {
        const source = dailySummaries.find(({ label }) => values?.includes(label));
        if (!source) return { rows: [] };
        reads.push(source.label);
        if (source.label === 'A') return { rows: [first, next] };
        if (failure === 'timeout') throw Object.assign(new Error('private SQL'), { code: '57014' });
        return { rows: failure === 'short' ? [first] : [first, first] };
      },
      (discard) => {
        discarded = discard;
      },
    );
    await assert.rejects(
      store.compare(dailySummaries, new AbortController().signal, () => {}),
      {
        status: 400,
        message: failure === 'timeout' ? /shorter time range/ : /different time periods/,
      },
    );
    assert.deepEqual(reads, ['A', 'B']);
    assert.equal(discarded, true);
    assert.equal(store.reads.active, 0);
  }
});

test('saved queries survive reload and old dates; invalid and stale writes preserve the collection', async () => {
  await withMemoryAppSettings(async () => {
    const revision = savedWorkflowEventQueriesRepository.readSync().revision;
    const item = {
      id: '12345678-1234-4234-8234-123456789abc',
      name: 'Distinct users',
      definition: {
        query: { ...base, from: '2020-01-01T00:00:00Z', to: '2020-02-01T00:00:00Z' },
        source: '',
        projectId: '',
        columns: ['time', 'event', 'project'],
        fieldTypes: [
          { field: { kind: 'data', path: ['unused_count'] }, type: 'number' },
          { field: { kind: 'data', path: ['literal.dot'] }, type: 'boolean' },
        ],
      },
    };
    await assert.rejects(writeSavedWorkflowEventQueries({ queries: [item] }), { status: 428 });
    await writeSavedWorkflowEventQueries({ queries: [item] }, revision);
    savedWorkflowEventQueriesRepository.invalidate();
    assert.deepEqual(await readSavedWorkflowEventQueries(), { queries: [item] });
    await assert.rejects(writeSavedWorkflowEventQueries({ queries: [] }, revision), { status: 409 });
    const current = savedWorkflowEventQueriesRepository.readSync().revision;
    const withQuery = (query: unknown) => [{ ...item, definition: { ...item.definition, query } }];
    const mismatched = withQuery({
      ...base,
      mode: 'summary',
      metric: 'distinct',
      distinctField: item.definition.fieldTypes[0]!.field,
      distinctHistory: { combinator: 'and', rules: [{ kind: 'first' }, { operator: 'eq', value: '1' }] },
    });
    await assert.rejects(writeSavedWorkflowEventQueries({ queries: mismatched }, current), {
      status: 400,
      message: /Saved comparison types/,
    });
    const field = { kind: 'data', path: ['x'] };
    for (const queries of [
      ...invalidSavedCollections(item),
      [{ ...item, name: ' ' }],
      [{ ...item, last: { amount: 1, unit: 'fortnights' } }],
      ...[0, -1, 1.5, Number.MAX_SAFE_INTEGER].map((amount) => [{ ...item, last: { amount, unit: 'hours' } }]),
      [{ ...item, definition: { ...item.definition, columns: ['time', 'time'] } }],
      withQuery({ ...base, filter: { field, operator: 'in', value: Array(100).fill('x'.repeat(800)) } }),
      withQuery({ ...base, cursor: 'next' }),
      withQuery({ ...base, filter: { field, operator: 'contains', value: 1 } }),
    ])
      await assert.rejects(writeSavedWorkflowEventQueries({ queries }, current), { status: 400 });
    assert.deepEqual((await readSavedWorkflowEventQueries()).queries, [item]);
    await writeSavedWorkflowEventQueries({ queries: [] }, current);
    assert.deepEqual((await readSavedWorkflowEventQueries()).queries, []);
  });
});

test('version-one saved queries retain their default columns and optional extra column', async () => {
  await withMemoryAppSettings(async (backend) => {
    const old = {
      id: '12345678-1234-4234-8234-123456789abc',
      name: 'Older query',
      definition: {
        query: base,
        source: '',
        projectId: '',
        column: { kind: 'data', path: ['user_id'] },
        fieldTypes: [],
      },
    };
    const record = await backend.read('workflow event queries');
    await backend.write({
      key: 'workflow event queries',
      expectedRevision: record!.revision,
      schemaVersion: 1,
      value: {
        version: 1,
        queries: [
          old,
          {
            ...old,
            id: '12345678-1234-4234-8234-123456789def',
            name: 'Older query without extras',
            definition: { ...old.definition, column: null },
          },
        ],
      },
    });
    savedWorkflowEventQueriesRepository.invalidate();
    const loaded = await readSavedWorkflowEventQueries();
    assert.deepEqual(
      loaded.queries.map(({ definition }) => 'query' in definition && definition.columns),
      [
        ['time', 'event', 'project', old.definition.column],
        ['time', 'event', 'project'],
      ],
    );
    assert.equal(Object.hasOwn(loaded.queries[0]!.definition, 'column'), false);
    await writeSavedWorkflowEventQueries(loaded, savedWorkflowEventQueriesRepository.readSync().revision);
    assert.equal((await backend.read('workflow event queries'))!.schemaVersion, 2);
  });
});

test('event settings persist, reject stale writes, and apply outside an opening request snapshot without SQL reads', async (t) => {
  await withMemoryAppSettings(async (backend) => {
    assert.equal(isWorkflowEventRecordingEnabled(), false);
    const initial = workflowEventSettingsRepository.readSync().revision;
    await assert.rejects(writeWorkflowEventSettings({ enabled: true }), { status: 428 });
    for (const value of [
      { enabled: 'true' },
      { enabled: true, extra: 1 },
      {},
      ...[0, -1, 3651, 1.5, '7', null].map((retentionDays) => ({ enabled: true, retentionDays })),
    ])
      await assert.rejects(writeWorkflowEventSettings(value, initial), { status: 400 });
    await runWithAppSettingsSnapshot(async () => {
      assert.equal(workflowEventSettingsRepository.readSync().value.enabled, false);
      await runOutsideAppSettingsSnapshot(() =>
        writeWorkflowEventSettings({ enabled: true, retentionDays: 60 }, initial),
      );
      assert.equal(isWorkflowEventRecordingEnabled(), true);
      assert.equal(readLiveWorkflowEventSettings().retentionDays, 60);
    });
    const reads = t.mock.method(backend, 'read');
    for (let i = 0; i < 100; i++) {
      assert.equal(isWorkflowEventRecordingEnabled(), true);
      assert.equal(readLiveWorkflowEventSettings().retentionDays, 60);
    }
    assert.equal(reads.mock.callCount(), 0);
    await assert.rejects(writeWorkflowEventSettings({ enabled: false }, initial), { status: 409 });
    workflowEventSettingsRepository.invalidate();
    assert.equal(
      (await readWorkflowEventSettings()).enabled,
      true,
      'Clearing the local cache must not lose the saved setting.',
    );
  });
});

test('ambiguous completion and failed duplicate lookup cannot report a definite rejection', async () => {
  for (const scenario of [
    'duplicate-timeout',
    'duplicate-missing',
    'completion-unknown',
    'statement-rejected',
  ] as const) {
    const store = testEventStore(async (sql) => {
      if (sql.startsWith('INSERT') && !scenario.startsWith('duplicate-'))
        throw Object.assign(new Error('private'), { code: scenario === 'completion-unknown' ? '40003' : '23514' });
      if (sql.startsWith('SELECT event_id') && scenario === 'duplicate-timeout')
        throw Object.assign(new Error('private'), { code: '57014' });
      return { rows: [] };
    });
    const result = await store.append(event, 'test');
    assert.equal(result.error?.outcome, scenario === 'statement-rejected' ? 'rejected' : 'unknown', scenario);
    assert.ok(!JSON.stringify(result).includes('private'));
  }
});

test('cancelling during database setup cannot start a new event write', async () => {
  const controller = new AbortController();
  const statements: string[] = [];
  const store = testEventStore(async (sql) => {
    statements.push(sql);
    controller.abort(new Error('Run cancelled during setup'));
    return { rows: [] };
  });
  const result = await store.append(event, 'test', {}, 3000, controller.signal);
  assert.equal(statements.length, 1, 'Cancellation before INSERT must leave event storage untouched.');
  assert.ok(statements[0]!.startsWith('SELECT set_config'));
  assert.equal(result.error?.outcome, 'rejected');
  assert.equal(store.writes.active, 0);
  assert.equal(store.writes.bytes, 0);
});

test('node readers distinguish busy, timed out and unavailable storage without exposing database errors', async (t) => {
  await withMemoryAppSettings(async () => {
    const read = t.mock.method(getWorkflowEventStore(), 'query');
    const signal = new AbortController().signal;
    for (const [failure, status, guidance] of [
      [new EventBusyError('private admission details'), 429, /try again/i],
      [Object.assign(new Error('private SQL'), { code: '57014' }), 504, /shorter time range/],
      [new Error('private database address'), 503, /administrator/],
    ] as const) {
      read.mock.mockImplementation(async () => {
        throw failure;
      });
      await assert.rejects(readWorkflowEventPage(base, signal), (error) => {
        assert.ok(error instanceof Error && 'status' in error);
        assert.equal(error.status, status);
        assert.match(error.message, guidance);
        assert.doesNotMatch(error.message, /private/);
        return true;
      });
    }
  });
});

test('runtime policy failures stay nonfatal and unexpected store failures remain unconfirmed', async (t) => {
  await withMemoryAppSettings(async () => {
    await writeWorkflowEventSettings({ enabled: true }, workflowEventSettingsRepository.readSync().revision);
    const service = createServerWorkflowEventService('test');
    const policy = t.mock.method(workflowEventSettingsRepository, 'readSync', () => {
      throw new Error('Private settings details');
    });
    const unavailable = await service.append(event, 3000);
    assert.equal(unavailable.error?.outcome, 'rejected');
    assert.ok(!JSON.stringify(unavailable).includes('Private'));
    policy.mock.restore();

    t.mock.method(getWorkflowEventStore(), 'append', async () => {
      throw new Error('Private transport details after dispatch');
    });
    const unconfirmed = await service.append(event, 3000);
    assert.equal(unconfirmed.error?.outcome, 'unknown');
    assert.ok(!JSON.stringify(unconfirmed).includes('Private'));
  });
});

const combination: CombineQuery = {
  mode: 'combine',
  from: base.from,
  to: base.to,
  match: 'run',
  sources: ['a', 'b'].map((id, i) => ({
    id,
    label: id,
    selector: { kind: 'event' as const, eventName: id },
    required: !i,
    pick: 'latest',
    keys: [],
    fields: [],
  })),
  columns: [{ alias: 'a', label: 'Time', field: { kind: 'time' } }],
};
test('variable references bind typed values across nested filters, reports and Combine without copying them into saved queries', async () => {
  await withMemoryAppSettings(async () => {
    const ids = { variableId: 'ea585096-eb83-4524-8562-415fef2ec1de', type: 'string' };
    const flag = { variableId: '4bd1abd7-21ce-428f-b303-13792eb200ed', type: 'boolean' };
    const min = { variableId: '1991970e-a81f-4163-8722-079a4febf77f', type: 'number' };
    const values = ['001', 'a,b'];
    const library = parseEventVariables({
      variables: [
        { id: ids.variableId, name: 'Players', value: values },
        { id: flag.variableId, name: 'Test', value: false },
        { id: min.variableId, name: 'Minimum', value: 0 },
      ],
    });
    await eventVariablesRepository.update(() => library, eventVariablesRepository.readSync().revision);
    const field = { kind: 'data', path: ['id'] };
    const filter = { field: { kind: 'data', path: ['test'] }, operator: 'eq', value: flag };
    const distinctHistory = { combinator: 'or', rules: [{ kind: 'first' }, { operator: 'in', value: ids }] };
    const summary = parseEventQueryDefinition({
      ...base,
      mode: 'summary',
      metric: 'distinct',
      distinctField: field,
      distinctHistory,
      filter,
    });
    const report = parseAnalysis({
      mode: 'analytics',
      source: { from: base.from, to: base.to, filter },
      property: 'events',
      statistic: 'count',
    });
    const combined = parseCombine({
      ...combination,
      sources: combination.sources.map((s) => ({ ...s, filter: { field, operator: 'in', value: ids } })),
      filter: { field: { alias: 'a', field: { kind: 'matchCount' } }, operator: 'gt', value: min },
    });
    const queries = [summary, report, combined];
    const original = structuredClone(queries);
    await savedVariableDependencies(queries);
    assert.deepEqual(queries, original);
    for (const query of queries) await bindEventVariables(query);
    assert.deepEqual(summary.distinctHistory, {
      combinator: 'or',
      rules: [{ kind: 'first' }, { operator: 'in', value: values }],
    });
    for (const source of [summary, report.source]) assert.deepEqual(source.filter, { ...filter, value: false });
    for (const source of combined.sources) assert.deepEqual(source.filter, { field, operator: 'in', value: values });
    assert.deepEqual(combined.filter, {
      field: { alias: 'a', field: { kind: 'matchCount' } },
      operator: 'gt',
      value: 0,
    });
    assert.deepEqual(filter.value, flag);
  });
});

test('invalid, incompatible and unavailable variables fail before dispatch and never become node filters', async () => {
  const id = '649d8ec1-4319-401d-b5b0-16754cfc3a46';
  const item = { name: 'Players', id, value: ['007'] };
  for (const value of [[], [1, '1'], Array(101).fill('1'), Number.MAX_SAFE_INTEGER + 1, { variableId: id }])
    assert.throws(() => parseEventVariables({ variables: [{ ...item, value }] }), { status: 400 });
  const ref = { type: 'string', variableId: id };
  const filter = { field: { kind: 'data', path: ['id'] }, operator: 'in', value: ref };
  const project = { field: { kind: 'metadata', name: 'projectId' }, operator: 'eq', value: { ...ref, type: 'number' } };
  assert.throws(() => parseEventQueryDefinition({ ...base, filter: project }), /field type/);
  assert.throws(() => nodeQuery({ ...base, filter }), /literal/);
  assert.throws(() => compileEventQuery(parseEventQueryDefinition({ ...base, filter })), /Unresolved/);
  const store = testEventStore(async () => assert.fail('No SQL should run'));
  await withMemoryAppSettings(async () => {
    await assert.rejects(store.query({ ...base, filter }), /missing or incompatible/);
    await eventVariablesRepository.update(() => ({ variables: [item] }), eventVariablesRepository.readSync().revision);
    for (const patch of [
      { operator: 'eq' },
      { value: { ...ref, type: 'number' } },
      { operator: 'exists' },
      { operator: 'gt' },
    ])
      await assert.rejects(store.query({ ...base, filter: { ...filter, ...patch } }), { status: 400 });
  });
});

test('event and Combine ranges compare fractional seconds and offsets without millisecond truncation', () => {
  for (const [from, to, valid] of [
    ['2026-12-01T00:00:00.123456Z', '2026-12-01T00:00:00.123457Z', true],
    ['2026-12-01T04:00:00.123456+04:00', '2026-12-01T00:00:00.123457Z', true],
    ['2026-12-01T00:00:00Z', '2026-12-01T00:00:00.000001Z', true],
    ['2026-12-01T00:00:00.999999Z', '2026-12-01T00:00:01Z', true],
    ['2026-12-01T00:00:00.123457Z', '2026-12-01T00:00:00.123456Z', false],
    ['2026-12-01T00:00:00.123456Z', '2026-12-01T00:00:00.1234560Z', false],
    ['2026-12-01T04:00:00.123456+04:00', '2026-12-01T00:00:00.123456Z', false],
  ] as const) {
    const range = { from, to };
    for (const parse of [
      () => parseEventQueryDefinition({ ...base, ...range }),
      () => parseCombine({ ...combination, ...range }),
    ]) {
      if (valid) {
        const query = parse();
        assert.deepEqual([query.from, query.to], [from, to]);
      } else assert.throws(parse, /valid date range/);
    }
  }
});
test('Combine infers types by source before defaulting fields used in presence checks', () => {
  const field = { kind: 'data', path: ['score'] };
  const query = {
    ...combination,
    sources: combination.sources.map((source) => ({ ...source, filter: { field, operator: 'exists' } })),
    filter: { field: { alias: 'a', field }, operator: 'gte', value: 2 },
  };
  const parsed = parseCombine(query);
  assert.deepEqual(
    parsed.sources.map((s) => s.fields),
    [[{ field, type: 'number' }], [{ field, type: 'string' }]],
  );
  assert.deepEqual(parseCombine(parsed), parsed);
  assert.throws(
    () => parseCombine({ ...parsed, filter: { ...query.filter, operator: 'eq', value: '2' } }),
    /incompatible value type/,
  );
});

test('Combine enforces one condition limit across sources and results on both run and save', () => {
  const field = { kind: 'data', path: ['literal.key'] };
  const source = { combinator: 'and', rules: Array(16).fill({ field, operator: 'exists' }) };
  const atLimit = { ...combination, sources: combination.sources.map((s) => ({ ...s, filter: source })) };
  const overLimit = { ...atLimit, filter: { field: { alias: 'b', field }, operator: 'missing' } };
  const save = (definition: unknown) =>
    parseSavedCombine({ queries: [{ id: '308aa8e0-07e5-40a3-ac1c-5a4a7904ad91', name: 'Example', definition }] });
  assert.deepEqual(save(atLimit).queries[0]!.definition, parseCombine(atLimit));
  for (const parse of [parseCombine, save]) assert.throws(() => parse(overLimit), /32 conditions across/);
});

test('Combine rejects invalid joins and operands before reading events', () => {
  const ref = { alias: 'b', field: { kind: 'data', path: ['score'] } };
  for (const [changes, reason] of [
    [{ cursor: 'no' }, /Complete the sources/],
    [{ sources: combination.sources.map((s) => ({ ...s, pick: 'all' })) }, /Expand at most one/],
    [{ match: 'fields' }, /distinct fields/],
    [{ columns: [{ ...ref, alias: 'removed', label: 'x' }] }, /existing source/],
    [{ filter: { field: ref, operator: 'in', value: [1, '2'] } }, /one value type/],
    [{ filter: { field: ref, operator: 'gt', value: '2' } }, /require a number/],
    [{ filter: { field: ref, operator: 'exists', value: 0 } }, /has no value/],
  ] as const)
    assert.throws(() => parseCombine({ ...combination, ...changes }), reason);
});

test(
  'Combine holds the only reader through dispatched SQL and checks cancellation, timeout and drain before any following query',
  { timeout: 5000 },
  async (t) => {
    let now = performance.now();
    t.mock.method(performance, 'now', () => now);
    for (const stop of ['abort', 'drain', 'deadline'] as const) {
      const dispatched = createDeferred<void>();
      const blocked = createDeferred<void>();
      let discarded = false;
      let reading = false;
      const owner = new AbortController();
      const store = testEventStore(
        async (_, values) => {
          assert.ok(!reading, 'Unexpected follow-up SQL');
          if (values?.includes(combination.from)) {
            reading = true;
            dispatched.resolve();
            await blocked.promise;
          }
          return { rows: [] };
        },
        (discard) => {
          discarded = discard;
        },
      );
      const task = store.combine({ ...combination, timeBucket: { unit: 'day', timeZone: 'UTC' } }, owner.signal);
      try {
        await Promise.race([dispatched.promise, task.then(() => assert.fail('Expected a dispatched candidate read'))]);
        assert.equal(store.reads.active, 1);
        await assert.rejects(store.combine(combination), /busy/);
        if (stop === 'deadline') now += 5001;
        if (stop === 'abort') owner.abort();
        if (stop === 'drain') store.closeAdmission();
        assert.equal(store.reads.active, 1);
      } finally {
        blocked.resolve();
      }
      await assert.rejects(task, { abort: /abort/i, drain: /draining/, deadline: /timed out/ }[stop]);
      assert.equal(store.reads.active, 0);
      assert.ok(discarded);
    }
  },
);
test('Combine settings validate collections, reject stale edits and respect server availability', async () => {
  const repo = getSavedCombineRepository();
  await withMemoryAppSettings(async () => {
    assert.equal(repo.descriptor.capturePerRequest, false);
    const draft = {
      queries: [{ id: '308aa8e0-07e5-40a3-ac1c-5a4a7904ad91', name: 'Combine', definition: combination }],
    };
    for (const queries of invalidSavedCollections(draft.queries[0]!))
      assert.throws(() => parseSavedCombine({ queries }));
    const previous = repo.readSync().revision;
    await repo.update(() => parseSavedCombine(draft), previous);
    await assert.rejects(
      repo.update(() => ({ queries: [] }), previous),
      { status: 409 },
    );
    const queryId = draft.queries[0]!.id;
    const comparison = parseComparison({
      ...base,
      mode: 'compare',
      series: [
        { queryId, rows: 'only' },
        { queryId, rows: 'all' },
      ],
    });
    await assert.rejects(comparisonSources(comparison, [], false), /unavailable/);
  });
});

test('inferred field definitions cannot enlarge a saved collection past its storage limit', () => {
  const definition = {
    ...combination,
    columns: Array.from({ length: 16 }, (_, i) => ({
      alias: 'a',
      field: { kind: 'data', path: ['x'.repeat(180) + i] },
      label: 'Column ' + i,
    })),
  };
  const queries = Array.from({ length: 40 }, (_, n) => ({
    id: '00000000-0000-4000-8000-' + String(n).padStart(12, '0'),
    name: 'Report ' + n,
    definition,
  }));
  const raw = { queries };
  assert.ok(Buffer.byteLength(JSON.stringify(raw)) < 256 * 1024);
  const normalized = parseCombine(definition);
  assert.ok(
    Buffer.byteLength(JSON.stringify({ queries: queries.map((q) => ({ ...q, definition: normalized })) })) > 256 * 1024,
  );
  assert.throws(() => parseSavedCombine(raw), /256 KiB/);
});

test('discovery counts only queryable paths and keeps checking their types after reaching the limit', async () => {
  const longest = 'x'.repeat(256);
  const turn = (data: Record<string, unknown>) => ({ eventName: 'turn', data });
  const rows = [
    turn({ '': { bad: true }, [longest + 'x']: true, [longest]: true, story: { id: 1 } }),
    turn(Object.fromEntries(Array.from({ length: 254 }, (_, i) => ['field' + i, i]))),
  ];
  const store = testEventStore(async () => ({ rows }));
  const range = { from: base.from, to: base.to };
  assert.equal((await store.fields(range)).truncated, false);

  rows.push(turn({ overflow: true, story: { id: '007' } }));
  const sample = await store.fields(range);
  assert.equal(sample.fields.length, 256);
  assert.equal(sample.truncated, true);
  assert.deepEqual(sample.fields[0]?.field, { kind: 'data', path: [longest] });
  assert.deepEqual(sample.fields[1], { field: { kind: 'data', path: ['story', 'id'] }, types: ['number', 'string'] });
  assert.deepEqual(sample.fields.at(-1)?.field, { kind: 'data', path: ['field253'] });
});

test('readers discard results when their store is replaced during SQL', async () => {
  const range = { from: base.from, to: base.to };
  const report = { mode: 'analytics', source: range, property: 'events', statistic: 'count' };
  const sample = { mode: 'combine', ...range, selector: combination.sources[0]!.selector };
  const reads: Record<string, (store: WorkflowEventStore, check: () => void) => Promise<unknown>> = {
    events: (store, check) => store.query(base, undefined, check),
    summary: (store, check) => store.query({ ...range, mode: 'summary' }, undefined, check),
    fields: (store, check) => store.fields(range, undefined, check),
    combine: (store, check) => store.combine(combination, undefined, check),
    compare: (store, check) => store.compare(dailySummaries, new AbortController().signal, check),
    combineFields: (store, check) => store.combineFields(sample, undefined, check),
    analytics: (store, check) => store.analyze(report, undefined, check),
  };
  for (const [name, read] of Object.entries(reads)) {
    let replaced = false,
      discarded = false;
    const store = testEventStore(
      async () => {
        replaced = true;
        return { rows: [] };
      },
      (discard) => {
        discarded = discard;
      },
    );
    const check = () => {
      if (replaced) throw new Error('Storage changed');
    };
    await assert.rejects(read(store, check), /storage changed/i, name);
    assert.ok(discarded, name);
    assert.equal(store.reads.active, 0, name);
  }
});

test(
  'an outcome read holds its permit until rollback settles and rechecks access before returning',
  { timeout: 5000 },
  async () => {
    const owner = new AbortController();
    const rollback = createDeferred<void>();
    const started = createDeferred<void>();
    let released = false;
    const store = testEventStore(
      async (sql) => {
        if (sql.includes('pg_current_snapshot')) return { rows: [{ snapshot: '1:2:', epoch: base.to }] };
        if (sql === 'ROLLBACK') {
          started.resolve();
          await rollback.promise;
        }
        return { rows: [] };
      },
      () => {
        released = true;
      },
    );
    const read = store.query({ ...base, includeRunMetadata: true }, owner.signal);
    try {
      await Promise.race([started.promise, read.then(() => assert.fail('Expected a pending rollback'))]);
      owner.abort();
      assert.equal(store.reads.active, 1);
      assert.equal(released, false);
    } finally {
      rollback.resolve();
    }
    await assert.rejects(read, { name: 'AbortError' });
    assert.equal(store.reads.active, 0);
    assert.equal(released, true);
  },
);

test(
  'retirement joins event completions, retains stores and cannot restart a late completion queue',
  { timeout: 5000 },
  async (t) => {
    await withMemoryAppSettings(async () => {
      await writeWorkflowEventSettings({ enabled: true }, workflowEventSettingsRepository.readSync().revision);
      const owner = getWorkflowEventStore();
      const entered = createDeferred<void>();
      const held = createDeferred<void>();
      t.after(() => held.resolve());
      let writes = 0,
        closes = 0;
      t.mock.method(owner, 'append', async () => ({
        operationId: event.operationId,
        eventId: '12345678-1234-1234-1234-123456789abc',
        recordedAt: new Date().toISOString(),
        error: null,
      }));
      t.mock.method(owner, 'completeRuns', async () => {
        entered.resolve();
        await held.promise;
        writes++;
      });
      t.mock.method(owner, 'closeAdmission', () => {
        closes++;
      });
      const active = createServerWorkflowEventService('retirement', {}, true);
      const late = createServerWorkflowEventService('retirement', {}, true);
      await active.append(event, 3000);
      await late.append(event, 3000);
      const completion = {
        execution: { rootRunId: 'root', projectId: 'p', graphRunId: 'graph', graphId: 'g' },
        status: 'succeeded',
        durationMs: 1,
      } as RootRunCompletion;
      t.mock.timers.enable({ apis: ['setTimeout'] });
      active.complete?.(completion);
      t.mock.timers.runAll();
      await entered.promise;
      drainWorkflowEvents();
      const drain = drainWorkflowEventAcceptedWork();
      assert.equal(drainWorkflowEventAcceptedWork(), drain, 'Concurrent drains join the same queue');
      let finished = false;
      void drain.then(() => {
        finished = true;
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(finished, false);
      assert.equal(writes, 0);
      assert.equal(closes, 0, 'Writer settlement must retain the read dependency');
      held.resolve();
      await drain;
      assert.equal(writes, 1);
      late.complete?.(completion);
      t.mock.timers.runAll();
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(writes, 1, 'A late completion cannot restart a stopped queue');
      assert.equal((await createServerWorkflowEventService('new').append(event, 3000)).error?.outcome, 'rejected');
      assert.equal(closes, 0);
    });
  },
);
