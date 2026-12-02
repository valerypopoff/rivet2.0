import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse as parseCsv } from 'csv-parse/browser/esm/sync';
import { prepareWorkflowEventsCsv } from '../dashboard/workflowEventsCsv';
import {
  buildWorkflowEventQuery,
  captureWorkflowEventQuery,
  restoreWorkflowEventQuery,
  decodeEventField,
  encodeEventField,
  initialWorkflowEventRange,
  removeWorkflowEventField,
  toEventFilter,
  workflowEventQueryIdentity,
  type WorkflowEventQueryDraft,
} from '../dashboard/workflowEventsQuery';
import { workflowEventsRequest } from '../dashboard/workflowEventsApi';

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
const csvPage = (
  rows: Array<Omit<typeof csvRow, 'metadata'> & { metadata: Record<string, unknown> }> = [csvRow],
  nextCursor: string | null = null,
) => ({
  queriedAt: '2026-12-01T10:00:01Z',
  rows,
  nextCursor,
  groups: [],
  truncated: false,
});

test('CSV carries one outcome view across pages and exports numeric run time with enum results', async (t) => {
  const requests: Record<string, unknown>[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
    const request = JSON.parse(String(init?.body));
    requests.push(request);
    return Response.json({
      ...csvPage(
        [
          {
            ...csvRow,
            eventId: request.cursor ? 'event-2' : csvRow.eventId,
            metadata: {
              ...csvRow.metadata,
              runResult: request.cursor ? 'failed' : 'successful',
              runDurationMs: request.cursor ? 0 : 1250,
            },
          },
        ],
        request.cursor ? null : 'next',
      ),
      outcomeView: 'same-view',
    });
  });
  const blob = await prepareWorkflowEventsCsv(
    csvQuery,
    [
      { kind: 'metadata', name: 'runResult' },
      { kind: 'metadata', name: 'runDurationMs' },
    ],
    new AbortController().signal,
  );
  assert.deepEqual(parseCsv(await blob.text(), { bom: true }), [
    ['Run result', 'Run time (ms)'],
    ['successful', '1250'],
    ['failed', '0'],
  ]);
  assert.equal(requests[0]!.includeRunMetadata, true);
  assert.equal(requests[1]!.outcomeView, 'same-view');
});

test('CSV exports every page with selected columns, literal text, JSON and exact timestamps', async (t) => {
  const queries: Record<string, unknown>[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
    const query = JSON.parse(String(init?.body));
    queries.push(query);
    return Response.json(
      query.cursor
        ? csvPage([{ ...csvRow, eventName: '=SUM(1,2)', data: { ...csvRow.data, text: '  @value' } }])
        : csvPage([csvRow], 'next'),
    );
  });
  const blob = await prepareWorkflowEventsCsv(
    csvQuery,
    [
      'time',
      'event',
      ...['text', 'number', 'boolean', 'nothing', 'nested', 'missing'].map((key) => ({
        kind: 'data' as const,
        path: [key],
      })),
    ],
    new AbortController().signal,
  );
  const rows = parseCsv(await blob.text(), { bom: true });
  assert.deepEqual(rows, [
    [
      'Time (UTC)',
      'Event',
      'Data: text',
      'Data: number',
      'Data: boolean',
      'Data: nothing',
      'Data: nested',
      'Data: missing',
    ],
    [csvRow.recordedAt, 'first', csvRow.data.text, '-42', 'false', 'null', '{"value":"λ"}', 'Missing'],
    [csvRow.recordedAt, "'=SUM(1,2)", "'  @value", '-42', 'false', 'null', '{"value":"λ"}', 'Missing'],
  ]);
  assert.deepEqual(queries, [
    { ...csvQuery, limit: 100 },
    { ...csvQuery, cursor: 'next', limit: 100 },
  ]);
});

test('CSV summaries retain typed groups and reject truncated or failed exports', async (t) => {
  let response: unknown = {
    ...csvPage([]),
    groups: [{ keys: [{ type: 'string', value: 'normal' }], count: '12345678901234567890' }],
  };
  t.mock.method(globalThis, 'fetch', async () => Response.json(response));
  const query = { ...csvQuery, mode: 'summary' as const };
  const signal = new AbortController().signal;
  assert.deepEqual(parseCsv(await (await prepareWorkflowEventsCsv(query, [], signal)).text(), { bom: true }), [
    ['Group', 'Count'],
    ['string: "normal"', '12345678901234567890'],
  ]);
  response = { ...csvPage([]), truncated: true };
  await assert.rejects(prepareWorkflowEventsCsv(query, [], signal), /more summary groups/);
  response = csvPage([csvRow], 'same');
  await assert.rejects(prepareWorkflowEventsCsv(csvQuery, ['event'], signal), /pagination did not advance/);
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

test('initial minute-precision range stays inside the minimum one-day retention window', () => {
  for (const now of [Date.UTC(2026, 11, 1, 12), Date.UTC(2026, 11, 1, 12, 0, 59, 999)]) {
    const range = initialWorkflowEventRange(now);
    assert.ok(Date.parse(range.from) >= now - 86400000 + 60000);
    assert.ok(Date.parse(range.from) <= now - 86400000 + 120000);
    assert.ok(Date.parse(range.to) >= now);
  }
});

test('event filters preserve typed values and literal path segments', () => {
  const field = encodeEventField({ kind: 'data', path: ['a.b', 'user_id'] });
  assert.deepEqual(decodeEventField(field), { kind: 'data', path: ['a.b', 'user_id'] });
  const result = toEventFilter(
    { combinator: 'and', rules: [{ field, operator: '=', value: '123' }] },
    new Map([[field, 'number']]),
  );
  assert.deepEqual(result, {
    combinator: 'and',
    rules: [{ field: decodeEventField(field), operator: 'eq', value: 123 }],
  });
  for (const operator of ['missing', 'null', 'notNull', 'exists'])
    assert.ok(toEventFilter({ combinator: 'or', rules: [{ field, operator, value: '' }] }, new Map()));
});

test('saved queries round-trip filters, value types, date range, grouping and display columns', () => {
  const user = encodeEventField({ kind: 'data', path: ['a.b', 'user_id'] });
  const active = encodeEventField({ kind: 'data', path: ['active'] });
  const draft = {
    from: '2026-12-01T00:00',
    to: '2026-12-01T01:00',
    eventName: 'event',
    source: 'editor-server',
    projectId: 'project',
    mode: 'summary' as const,
    metric: 'distinct' as const,
    distinct: user,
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
  ]);
  const saved = captureWorkflowEventQuery(draft, types);
  const restored = restoreWorkflowEventQuery(JSON.parse(JSON.stringify(saved)));
  const restoredTypes = new Map(restored.fields.map(({ field, types }) => [encodeEventField(field), types[0]!]));
  assert.deepEqual(buildWorkflowEventQuery(restored.draft, restoredTypes), buildWorkflowEventQuery(draft, types));
  assert.deepEqual(captureWorkflowEventQuery(restored.draft, restoredTypes), saved);
  assert.deepEqual(restored.draft.columns, ['event', user, active]);
  assert.deepEqual(restoreWorkflowEventQuery({ ...saved, columns: [] }).draft.columns, []);
  assert.ok(!('cursor' in saved.query) && !('limit' in saved.query));
});
test('unfinished rules reject instead of silently broadening a query', () => {
  const field = encodeEventField({ kind: 'data', path: ['x'] });
  for (const rule of [
    { field, operator: 'sql', value: '1' },
    { field: 'null', operator: '=', value: '1' },
    { field, operator: '=', value: 'not a number' },
  ])
    assert.throws(() => toEventFilter({ combinator: 'and', rules: [rule] }, new Map([[field, 'number']])));
  assert.throws(() => decodeEventField('{"kind":"data","path":[]}'));
  assert.throws(() => decodeEventField('{"kind":"metadata","name":"sql"}'));
  assert.throws(() => toEventFilter({ combinator: 'and', rules: [{ combinator: 'or', rules: [] }] }, new Map()));
  for (const value of [true, null, undefined, '9007199254740993'])
    assert.throws(() =>
      toEventFilter({ combinator: 'and', rules: [{ field, operator: '=', value }] }, new Map([[field, 'number']])),
    );
  assert.throws(() =>
    toEventFilter(
      { combinator: 'and', rules: [{ field, operator: '=', value: 'x', valueSource: 'field' }] },
      new Map(),
    ),
  );
  for (const operator of ['in', 'notIn'])
    for (const value of [undefined, null])
      assert.throws(() => toEventFilter({ combinator: 'and', rules: [{ field, operator, value }] }, new Map()));
});

test('malformed successful query responses are rejected before replacing visible results', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ rows: null, groups: [] }));
  await assert.rejects(workflowEventsRequest('query', {}, new AbortController().signal), /invalid.*response/i);
});

test('submitted query identity includes active types and excludes inactive controls and paging', () => {
  const field = encodeEventField({ kind: 'data', path: ['user_id'] });
  const draft: WorkflowEventQueryDraft = {
    from: '2026-12-01T00:00',
    to: '2026-12-01T01:00',
    eventName: 'event',
    source: 'editor-server',
    projectId: 'p',
    mode: 'events',
    metric: 'distinct',
    distinct: '',
    groups: ['', ''],
    filters: { combinator: 'and', rules: [{ field, operator: '=', value: '123' }] },
  };
  const numbers = new Map([[field, 'number']]),
    strings = new Map([[field, 'string']]);
  const numeric = buildWorkflowEventQuery(draft, numbers);
  assert.equal(numeric.eventName, 'event');
  assert.equal(numeric.groupBy, undefined);
  assert.notEqual(
    workflowEventQueryIdentity(numeric),
    workflowEventQueryIdentity(buildWorkflowEventQuery(draft, strings)),
  );
  assert.equal(
    workflowEventQueryIdentity(numeric),
    workflowEventQueryIdentity({ ...numeric, cursor: 'next', limit: 2 }),
  );
  assert.equal(
    workflowEventQueryIdentity(numeric),
    workflowEventQueryIdentity(
      buildWorkflowEventQuery({ ...draft, metric: 'count', distinct: field, groups: [field, ''] }, numbers),
    ),
  );
});

test('removing a custom field preserves other controls and cannot silently broaden a condition', () => {
  const field = encodeEventField({ kind: 'data', path: ['count'] });
  const other = encodeEventField({ kind: 'data', path: ['category'] });
  const draft: WorkflowEventQueryDraft & { columns: string[] } = {
    from: '2026-12-01T00:00',
    to: '2026-12-01T01:00',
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
  const body = {
    queriedAt: '2026-12-01T00:00:00Z',
    rows: [
      {
        eventId: 'id',
        recordedAt: '2026-12-01T00:00:00.000001Z',
        eventName: 'event',
        source: 'test',
        projectId: 'p',
        operationId: 'op',
        metadata: {},
        data,
      },
    ],
    groups: [],
    nextCursor: null,
    truncated: false,
  };
  t.mock.method(globalThis, 'fetch', async () => Response.json(body));
  const response = await workflowEventsRequest('query', {}, new AbortController().signal);
  assert.deepEqual(response.rows[0]?.data, data);
  assert.equal(Object.hasOwn(response.rows[0]!.data, '__proto__'), true);
});
