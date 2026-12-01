import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compileEventQuery, parseEventQuery } from '../workflow-events/query.js';
import { cursorOutcomeView, decodeOutcomeView, encodeOutcomeView } from '../workflow-events/outcome-view.js';
import { legacyWorkflowEventRetentionDays } from '../workflow-events/config.js';
import type { WorkflowEventQuery } from '@valerypopoff/rivet-studio-server-shared/workflow-events-types.js';
import type { Pool } from 'pg';
import { WorkflowEventStore } from '../workflow-events/store.js';
import {
  isWorkflowEventRecordingEnabled,
  readWorkflowEventSettings,
  readLiveWorkflowEventSettings,
  writeWorkflowEventSettings,
  workflowEventSettingsRepository,
} from '../workflow-events/settings.js';
import {
  captureRestoreSettings,
  installRestoreSettings,
  runOutsideAppSettingsSnapshot,
  runWithAppSettingsSnapshot,
} from '../app-settings/settings-repository.js';
import { withMemoryAppSettings } from './helpers/memory-app-settings.js';
import {
  savedWorkflowEventQueriesRepository,
  readSavedWorkflowEventQueries,
  writeSavedWorkflowEventQueries,
} from '../workflow-events/saved-queries.js';
import {
  createServerWorkflowEventService,
  disposeWorkflowEvents,
  getWorkflowEventStore,
} from '../workflow-events/runtime.js';

const now = Date.now();
const base: WorkflowEventQuery = {
  from: new Date(now - 3600000).toISOString(),
  to: new Date(now).toISOString(),
  mode: 'events',
};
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
test('event query rejects invalid ranges, deep or excessive filters and malformed cursors', () => {
  const rule = { field: { kind: 'data', path: ['a'] }, operator: 'eq', value: 1 };
  for (const input of [
    null,
    { ...base, from: base.to },
    { ...base, sql: 'DROP TABLE workflow_events' },
    { ...base, mode: 'summary', metric: 'distinct' },
    { ...base, filter: { combinator: 'and', rules: Array(33).fill(rule) } },
    ...['\0', '\ud800'].map((value) => ({ ...base, filter: { ...rule, value } })),
  ]) {
    assert.throws(() => parseEventQuery(input, 30, now));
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
    parseEventQuery({ ...base, filter: { field: { kind: 'data', path }, operator: 'contains', value } }, 30, now),
  );
  assert.ok(!compiled.text.includes(value));
  assert.ok(!compiled.text.includes(path[0]!));
  assert.ok(
    compiled.values.includes(path) || compiled.values.some((item) => JSON.stringify(item) === JSON.stringify(path)),
  );
  assert.equal(compiled.values.at(-2), `%${value.replace(/[\\%_]/g, '\\$&')}%`);
});

test('run-result conditions enforce their enum and numeric types before reaching SQL', () => {
  for (const [name, invalid] of [
    ['runResult', 'succeeded'],
    ['runResult', 1],
    ['runDurationMs', '100'],
    ['runDurationMs', Infinity],
  ] as const) {
    assert.throws(() =>
      parseEventQuery(
        {
          ...base,
          filter: { field: { kind: 'metadata', name }, operator: 'eq', value: invalid },
        },
        30,
        now,
      ),
    );
  }
  for (const [name, value] of [
    ['runResult', 'successful'],
    ['runDurationMs', 0],
  ] as const) {
    assert.doesNotThrow(() =>
      parseEventQuery(
        {
          ...base,
          filter: { field: { kind: 'metadata', name }, operator: 'eq', value },
        },
        30,
        now,
      ),
    );
  }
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

test('an existing event reader applies changed retention without recreating its pool', async () => {
  await withMemoryAppSettings(async () => {
    let connections = 0;
    const pool = {
      connect: async () => {
        connections++;
        return { query: async () => ({ rows: [] }), release() {} };
      },
    } as unknown as Pool;
    const store = new WorkflowEventStore(pool, pool, () => readLiveWorkflowEventSettings().retentionDays);
    await writeWorkflowEventSettings(
      { enabled: false, retentionDays: 30 },
      workflowEventSettingsRepository.readSync().revision,
    );
    const query = { ...base, from: new Date(now - 8 * 86400000).toISOString() };
    await store.query(query);
    await writeWorkflowEventSettings(
      { enabled: false, retentionDays: 7 },
      workflowEventSettingsRepository.readSync().revision,
    );
    await assert.rejects(store.query(query), /retention/);
    assert.equal(connections, 1);
    await writeWorkflowEventSettings(
      { enabled: false, retentionDays: 30 },
      workflowEventSettingsRepository.readSync().revision,
    );
    await store.query(query);
    assert.equal(connections, 2);
  });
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
        fieldTypes: [],
      },
    };
    await assert.rejects(writeSavedWorkflowEventQueries({ queries: [item] }), { status: 428 });
    await writeSavedWorkflowEventQueries({ queries: [item] }, revision);
    savedWorkflowEventQueriesRepository.invalidate();
    assert.deepEqual(await readSavedWorkflowEventQueries(), { queries: [item] });
    await assert.rejects(writeSavedWorkflowEventQueries({ queries: [] }, revision), { status: 409 });
    const current = savedWorkflowEventQueriesRepository.readSync().revision;
    for (const queries of [
      [item, item],
      [{ ...item, name: ' ' }],
      [{ ...item, definition: { ...item.definition, columns: ['time', 'time'] } }],
      [
        {
          ...item,
          definition: {
            ...item.definition,
            query: {
              ...base,
              filter: { field: { kind: 'data', path: ['x'] }, operator: 'in', value: Array(100).fill('x'.repeat(800)) },
            },
          },
        },
      ],
      Array(51).fill(item),
      [{ ...item, definition: { ...item.definition, query: { ...base, cursor: 'next' } } }],
      [
        {
          ...item,
          definition: {
            ...item.definition,
            query: { ...base, filter: { field: { kind: 'data', path: ['x'] }, operator: 'contains', value: 1 } },
          },
        },
      ],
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
    assert.deepEqual(loaded.queries[0]!.definition.columns, ['time', 'event', 'project', old.definition.column]);
    assert.deepEqual(loaded.queries[1]!.definition.columns, ['time', 'event', 'project']);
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
    const rows = captureRestoreSettings();
    assert.equal(rows.find((row) => row.key === 'workflow events')?.value.enabled, true);
    installRestoreSettings(
      rows.filter((row) => row.key !== 'workflow events'),
      'older-backup',
    );
    assert.equal(
      isWorkflowEventRecordingEnabled(),
      false,
      'An older backup without this optional setting starts disabled.',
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
    const pool = {
      connect: async () => ({
        query: async (sql: string) => {
          if (sql.startsWith('INSERT') && !scenario.startsWith('duplicate-'))
            throw Object.assign(new Error('private'), { code: scenario === 'completion-unknown' ? '40003' : '23514' });
          if (sql.startsWith('SELECT event_id') && scenario === 'duplicate-timeout')
            throw Object.assign(new Error('private'), { code: '57014' });
          return { rows: [] };
        },
        release() {},
      }),
    } as unknown as Pool;
    const result = await new WorkflowEventStore(pool, pool, 30).append(event, 'test');
    assert.equal(result.error?.outcome, scenario === 'statement-rejected' ? 'rejected' : 'unknown', scenario);
    assert.ok(!JSON.stringify(result).includes('private'));
  }
});

test('cancelling during database setup cannot start a new event write', async () => {
  const controller = new AbortController();
  const statements: string[] = [];
  const pool = {
    connect: async () => ({
      query: async (sql: string) => {
        statements.push(sql);
        controller.abort(new Error('Run cancelled during setup'));
        return { rows: [] };
      },
      release() {},
    }),
  } as unknown as Pool;
  const store = new WorkflowEventStore(pool, pool, 30);
  const result = await store.append(event, 'test', {}, 3000, controller.signal);
  assert.equal(statements.length, 1, 'Cancellation before INSERT must leave event storage untouched.');
  assert.ok(statements[0]!.startsWith('SELECT set_config'));
  assert.equal(result.error?.outcome, 'rejected');
  assert.equal(store.writes.active, 0);
  assert.equal(store.writes.bytes, 0);
});

test('runtime policy failures stay nonfatal and unexpected store failures remain unconfirmed', async (t) => {
  t.after(disposeWorkflowEvents);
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
