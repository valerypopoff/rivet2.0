import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  QueryWorkflowEventsNodeImpl,
  WarningsPort,
  type InternalProcessContext,
  type PortId,
  type WorkflowEventReader,
} from '../../../src/index.js';

function context(workflowEventReader?: WorkflowEventReader) {
  return { executor: 'nodejs', workflowEventReader, signal: new AbortController().signal } as InternalProcessContext;
}

function run(
  query: Record<string, unknown>,
  reader?: WorkflowEventReader,
  {
    catchQueryFailures,
    ...options
  }: Partial<Pick<InternalProcessContext, 'executor' | 'signal'>> & { catchQueryFailures?: boolean } = {},
) {
  const node = QueryWorkflowEventsNodeImpl.create();
  node.data.useQueryInput = true;
  if (catchQueryFailures !== undefined) node.data.catchQueryFailures = catchQueryFailures;
  return new QueryWorkflowEventsNodeImpl(node).process(
    { ['query' as PortId]: { type: 'object', value: query } },
    { ...context(reader), ...options },
  );
}

test('a dynamic query collects short pages in order and resumes the fixed range at its batch limit', async () => {
  const rolling = { last: { amount: 1, unit: 'days' }, limit: 3 };
  const fixed = { from: '2026-03-01T00:00:00Z', to: '2026-03-02T00:00:00Z' };
  const events = [4, 3, 2, 1].map((id) => ({ data: { id } }));
  const reader: WorkflowEventReader = async (query) => {
    if (!query.cursor) {
      assert.deepEqual(query, rolling);
      return { rows: events.slice(0, 2), nextQuery: { ...fixed, cursor: 'second' } };
    }
    if (query.cursor === 'second') {
      assert.deepEqual(query, { ...fixed, cursor: 'second', limit: 1 });
      return { rows: events.slice(2, 3), nextQuery: { ...fixed, cursor: 'third' } };
    }
    return { rows: events.slice(3), nextQuery: null };
  };
  const first = await run(rolling, reader);
  assert.deepEqual(first.events, { type: 'object[]', value: events.slice(0, 3) });
  assert.equal(first.hasMore!.value, true);
  assert.ok(first[WarningsPort]);
  assert.equal(first.error, undefined);
  assert.deepEqual(first.nextQuery, { type: 'object', value: { ...fixed, cursor: 'third', limit: 3 } });
  const final = await run(first.nextQuery!.value as Record<string, unknown>, reader);
  assert.deepEqual(final.events!.value, events.slice(3));
  assert.equal(final.hasMore!.value, false);
  assert.equal(final[WarningsPort], undefined);
  assert.equal(final.nextQuery!.type, 'control-flow-excluded');
});

test('the default batch stops at the UTF-8 byte budget and returns the next cursor', async () => {
  // Each page is just over 3 MiB in UTF-8. Reuse one row across the four pages.
  const rows = Array(48).fill({ data: { value: 'é'.repeat(32 * 1024) } });
  let pages = 0;
  const batch = await run({}, async ({ limit }) => {
    assert.equal(limit, 100);
    assert.ok(++pages <= 4, 'read past the byte budget');
    return { rows, nextQuery: { cursor: String(pages) } };
  });
  assert.deepEqual(batch.nextQuery!.value, { cursor: '4', limit: 10000 });
});

test('invalid limits and browser execution cannot invoke a server reader', async () => {
  const unexpected = async () => assert.fail('Reader must not be called');
  await assert.rejects(run({}), /Server Node executor/);
  await assert.rejects(run({}, unexpected, { executor: 'browser' }), /Server Node executor/);
  for (const limit of [0, 1.5, 10001]) await assert.rejects(run({ limit }, unexpected), /limit/);
});

test('a late timeout activates only Query error and discards the earlier pages', async () => {
  const caught = await run(
    {},
    async ({ cursor }) => {
      if (cursor) throw new DOMException('deadline', 'TimeoutError');
      return { rows: [{}], nextQuery: { cursor: 'next' } };
    },
    { catchQueryFailures: true },
  );
  assert.equal(caught.error?.type, 'string');
  assert.match(String(caught.error?.value), /page 2.*timed out.*shorter.*discarded/i);
  for (const port of ['events', 'hasMore', 'nextQuery'])
    assert.deepEqual(caught[port as PortId], { type: 'control-flow-excluded', value: undefined });
  assert.equal(caught[WarningsPort], undefined);
});

test('cancellation wins even when the reader returns rows and the graph catches failures', async () => {
  const controller = new AbortController();
  const stopped = new Error('Stopped by user');
  const reader: WorkflowEventReader = async (_, signal) => {
    assert.equal(signal, controller.signal);
    controller.abort(stopped);
    return { rows: [{}], nextQuery: null };
  };
  await assert.rejects(
    run({}, reader, { signal: controller.signal, catchQueryFailures: true }),
    (error) => error === stopped,
  );
});

test('server connection and response errors identify the failed read without echoing the response', async () => {
  for (const [error, guidance] of [
    [new TypeError('fetch failed'), /reach Rivet Server/],
    [new SyntaxError('Unexpected private response'), /Server returned invalid JSON/],
  ] as const) {
    const failure = run({}, () => Promise.reject(error));
    await assert.rejects(failure, (reason) => {
      assert.ok(reason instanceof Error);
      assert.match(reason.message, guidance);
      assert.doesNotMatch(reason.message, /private/);
      return true;
    });
  }
});

test('thrown and caught template errors identify invalid JSON without echoing interpolated data', async () => {
  const node = QueryWorkflowEventsNodeImpl.create();
  node.data.query = '{"eventName": {{name}}, }';
  const processQuery = () =>
    new QueryWorkflowEventsNodeImpl(node).process(
      { ['name' as PortId]: { type: 'string', value: 'private' } },
      context(async () => assert.fail()),
    );
  node.data.catchQueryFailures = true;
  const message = String((await processQuery()).error?.value);
  assert.match(message, /Invalid query JSON/);
  assert.doesNotMatch(message, /private|\n\s*at /);
  node.data.catchQueryFailures = false;
  await assert.rejects(processQuery(), { message });
});

test('malformed pages fail before another read can duplicate or truncate results', async (t) => {
  for (const page of [
    { rows: [{}] },
    { rows: [], nextQuery: { cursor: 'next' } },
    { rows: [{}], nextQuery: { cursor: '' } },
    { rows: [null], nextQuery: null },
    { rows: [{}, {}, {}], nextQuery: null },
    { rows: [{}], nextQuery: { cursor: 1 } },
    { rows: [{}], nextQuery: { cursor: 'stuck' } },
  ]) {
    const read = t.mock.fn(async () => page as Awaited<ReturnType<WorkflowEventReader>>);
    await assert.rejects(run({ limit: 2, cursor: 'stuck' }, read), /Invalid workflow event page/);
    assert.equal(read.mock.callCount(), 1);
  }
});

test('JSON variables deduplicate ports, escape text and preserve numbers', async () => {
  const node = QueryWorkflowEventsNodeImpl.create();
  node.data.query = '{"last":{"amount":{{days}},"unit":"days"},"eventName":"{{name}}","limit":{{days}}}';
  node.data.catchQueryFailures = true;
  const impl = new QueryWorkflowEventsNodeImpl(node);
  assert.deepEqual(
    impl.getInputDefinitions().map((input) => input.id),
    ['days', 'name'],
  );
  const name = 'sign "in" {{literal}}';
  let sent;
  const empty = await impl.process(
    {
      ['days' as PortId]: { type: 'number', value: 7 },
      ['name' as PortId]: { type: 'string', value: name },
    },
    context(async (query) => {
      sent = query;
      return { rows: [], nextQuery: null };
    }),
  );
  assert.equal(empty.error?.type, 'control-flow-excluded');
  assert.deepEqual(empty.events, { type: 'object[]', value: [] });
  assert.deepEqual(sent, { last: { amount: 7, unit: 'days' }, eventName: name, limit: 7 });
});
