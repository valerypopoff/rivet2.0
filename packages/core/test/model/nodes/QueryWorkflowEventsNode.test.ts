import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  QueryWorkflowEventsNodeImpl,
  WarningsPort,
  type InternalProcessContext,
  type PortId,
  type WorkflowEventReader,
} from '../../../src/index.js';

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
  return new QueryWorkflowEventsNodeImpl(node).process({ ['query' as PortId]: { type: 'object', value: query } }, {
    executor: 'nodejs',
    workflowEventReader: reader,
    signal: new AbortController().signal,
    ...options,
  } as InternalProcessContext);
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
    assert.deepEqual(query, { ...fixed, cursor: 'third', limit: 3 });
    return { rows: events.slice(3), nextQuery: null };
  };
  const first = await run(rolling, reader);
  assert.deepEqual(first.events, { type: 'object[]', value: events.slice(0, 3) });
  assert.equal(first.hasMore!.value, true);
  assert.ok(first[WarningsPort]);
  assert.equal(first.error, undefined);
  const final = await run(first.nextQuery!.value as Record<string, unknown>, reader);
  assert.deepEqual(final.events!.value, events.slice(3));
  assert.equal(final.hasMore!.value, false);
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

test('a second-page failure or cancellation never returns a partial batch', async () => {
  const first = { rows: [{}], nextQuery: { cursor: 'next' } };
  const failing: WorkflowEventReader = async ({ cursor }) => {
    if (cursor) throw new Error('Busy');
    return first;
  };
  await assert.rejects(run({}, failing), /Busy/);
  const caught = await run({}, failing, { catchQueryFailures: true });
  assert.equal(caught.error?.type, 'string');
  assert.match(String(caught.error?.value), /page 2.*Busy.*discarded/);
  for (const port of ['events', 'hasMore', 'nextQuery'])
    assert.deepEqual(caught[port as PortId], { type: 'control-flow-excluded', value: undefined });
  assert.equal(caught[WarningsPort], undefined);

  const controller = new AbortController();
  const cancelled: WorkflowEventReader = async ({ cursor }) => {
    if (!cursor) return first;
    controller.abort();
    return { rows: [{}], nextQuery: null };
  };
  await assert.rejects(run({}, cancelled, { signal: controller.signal, catchQueryFailures: true }), {
    name: 'AbortError',
  });
});

test('thrown and caught template errors identify invalid JSON without echoing interpolated data', async () => {
  const node = QueryWorkflowEventsNodeImpl.create();
  node.data.query = '{"eventName": {{name}}, }';
  const processQuery = () =>
    new QueryWorkflowEventsNodeImpl(node).process({ ['name' as PortId]: { type: 'string', value: 'private' } }, {
      signal: new AbortController().signal,
      workflowEventReader: async () => assert.fail(),
    } as InternalProcessContext);
  node.data.catchQueryFailures = true;
  const message = String((await processQuery()).error?.value);
  assert.match(message, /Invalid query JSON/);
  assert.doesNotMatch(message, /private|\n\s*at /);
  node.data.catchQueryFailures = false;
  await assert.rejects(processQuery(), { message });
});

test('a broken reader cannot silently truncate or duplicate an event batch', async () => {
  for (const page of [
    { rows: [{}] },
    { rows: [null], nextQuery: null },
    { rows: [{}, {}, {}], nextQuery: null },
    { rows: [{}], nextQuery: { cursor: 1 } },
    { rows: [{}], nextQuery: { cursor: 'stuck' } },
  ]) {
    await assert.rejects(
      run({ limit: 2 }, async () => page as Awaited<ReturnType<WorkflowEventReader>>),
      /Invalid workflow event page/,
    );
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
    {
      signal: new AbortController().signal,
      workflowEventReader: async (query) => {
        sent = query;
        return { rows: [], nextQuery: null };
      },
    } as InternalProcessContext,
  );
  assert.equal(empty.error?.type, 'control-flow-excluded');
  assert.deepEqual(empty.events, { type: 'object[]', value: [] });
  assert.deepEqual(sent, { last: { amount: 7, unit: 'days' }, eventName: name, limit: 7 });
});
