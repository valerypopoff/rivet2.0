import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { getRuntimeLibrariesBackend } from '../runtime-libraries/backend.js';
import { execFileSync, spawn } from 'node:child_process';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import express, { type ErrorRequestHandler } from 'express';
import { Pool } from 'pg';
import {
  CodeNewNodeImpl,
  QueryWorkflowEventsNodeImpl,
  GraphInputNodeImpl,
  GraphOutputNodeImpl,
  RecordWorkflowEventNodeImpl,
  GraphProcessor,
  GptTokenizerTokenizer,
  resolveProcessSettings,
  createBuiltInRegistry,
  InMemoryDatasetProvider,
  ExecutionRecorder,
  WarningsPort,
  type Project,
  type GraphId,
  type ProjectId,
  type PortId,
  type WorkflowEventMetadata,
  type WorkflowEventSender,
} from '@valerypopoff/rivet2-node';
import { readWorkflowEventPage } from '../workflow-events/node-reader.js';
import { WorkflowEventStore } from '../workflow-events/store.js';
import { createInternalWorkflowEventsRouter, createWorkflowEventsRouter } from '../workflow-events/routes.js';
import {
  createEditorWorkflowEventSink,
  createEditorWorkflowEventClient,
} from '../../../studio-server-executor/src/workflowEvents.mjs';
import { getExpectedExecutorAuthToken, getExpectedProxyAuthToken } from '../auth.js';
import {
  migrateManagedWorkflowSchema,
  verifyManagedWorkflowSchema,
} from '../routes/workflows/managed/schema-migrations.js';
import { createWorkflowEventRetention } from '../workflow-events/retention.js';
import { workflowEventReaderConfig } from '../workflow-events/config.js';
import { allocateDistinctTestPorts, listenTestServer } from './helpers/http-server-harness.js';
import { RunServices, type HostedRunServices } from '../hosted-execution/run-services.js';
import { childRuntimeServices } from '../hosted-execution/child-services.js';
import { HostedExecutionSupervisor } from '../hosted-execution/supervisor.js';
import { runIsolatedSession } from '../hosted-execution/session.js';
import { recordingMemory } from '../routes/workflows/recording-memory.js';
import { qualifyWorkflowEvents } from './helpers/workflow-event-qualification.js';
import { verifyWorkflowEventRunOutcomes, verifyRunOutcomeMigration } from './helpers/workflow-event-run-outcomes.js';
import { initializeMemoryAppSettings } from './helpers/memory-app-settings.js';
import {
  configureAppSettingsBackendForTests,
  initializeAppSettingsRepositories,
} from '../app-settings/settings-repository.js';
import { PostgresAppSettingsBackend, type ManagedSettingsWrite } from '../app-settings/managed-settings-store.js';
import { workflowEventSettingsRepository, writeWorkflowEventSettings } from '../workflow-events/settings.js';
import { createServerWorkflowEventService, disposeWorkflowEvents } from '../workflow-events/runtime.js';
import { verifyCombine } from './helpers/workflow-event-combine.js';
import { verifyAnalytics } from './helpers/workflow-event-analytics.js';
import { appSettingsRouter, createCombineSettingsRouter } from '../routes/app-settings.js';

const docker = (...args: string[]) =>
  execFileSync('docker', [...(process.platform === 'win32' ? ['--context', 'desktop-linux'] : []), ...args], {
    encoding: 'utf8',
    timeout: 120000,
    maxBuffer: 20 * 1024 * 1024,
  }).trim();
const name = `rivet-events-${randomUUID()}`;
const [port] = await allocateDistinctTestPorts(1);
const previousKey = process.env.RIVET_KEY;
const previousRetention = process.env.RIVET_WORKFLOW_EVENTS_RETENTION_DAYS;
let admin: Pool | undefined, writer: Pool | undefined, reader: Pool | undefined;
let http: Awaited<ReturnType<typeof listenTestServer>> | undefined;
const meta: WorkflowEventMetadata = {
  rootRunId: 'root',
  graphRunId: 'graph-run',
  processId: 'process',
  splitIndex: 0,
  projectId: 'deleted-project',
  rootProjectId: 'root-project',
  graphId: 'graph',
  nodeId: 'node',
  projectName: 'Original name',
  graphName: 'Main',
  nodeName: 'Record workflow event',
};
const event = (id: string, data: Record<string, unknown> = {}) => ({
  operationId: JSON.stringify(['root', 'graph-run', id, 0]),
  eventName: 'test',
  payload: JSON.stringify(data),
  metadata: { ...meta, processId: id },
});
const range = () => ({
  from: new Date(Date.now() - 86400000).toISOString(),
  to: new Date(Date.now() + 1000).toISOString(),
  mode: 'events' as const,
});

async function verifySavedQueryConflicts(baseUrl: string, backend: PostgresAppSettingsBackend) {
  const save = async (kind: string, body: unknown) => {
    const url = baseUrl + '/api/app-settings/workflow-event-' + kind;
    const current = await fetch(url);
    const revision = current.headers.get('etag')!;
    await current.arrayBuffer();
    const response = await fetch(url, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'If-Match': revision },
      body: JSON.stringify(body),
    });
    await response.arrayBuffer();
    return response.status;
  };
  // Commit a second replica's edit after validation but just before the first replica's write.
  const write = backend.write.bind(backend);
  async function interleave(kind: string, value: object) {
    const row = (await backend.read('workflow event ' + kind))!;
    mock.method(
      backend,
      'write',
      async (input: ManagedSettingsWrite) => {
        assert.ok(await write({ ...row, value: { ...row.value, ...value }, expectedRevision: row.revision }));
        return write(input);
      },
      { times: 1 },
    );
  }
  async function checkDependency(kind: string, source: object, empty: object, definition: object) {
    const dependent = { queries: [{ id: randomUUID(), name: 'Dependent', definition }] };
    assert.equal(await save(kind, source), 200);
    await interleave(kind, empty);
    assert.equal(await save('queries', dependent), 409, 'A concurrent deletion must prevent a dangling reference');
    assert.equal(await save(kind, source), 200);
    await interleave('queries', dependent);
    assert.equal(await save(kind, empty), 409, 'A concurrent reference must prevent deletion');
    assert.equal(await save(kind, empty), 400, 'A referenced source cannot be deleted');
    assert.equal(await save('queries', { queries: [] }), 200);
  }

  const id = randomUUID();
  const variables = [{ id, name: 'Players', value: ['001'] }];
  const filter = { field: { kind: 'data', path: ['id'] }, operator: 'in', value: { variableId: id, type: 'string' } };
  const definition = { query: { ...range(), filter }, source: '', projectId: '', columns: ['time'], fieldTypes: [] };
  await checkDependency('variables', { variables }, { variables: [] }, definition);
  assert.equal(await save('variables', { variables: [] }), 200);

  // Keep this saved join for the browser test. Its own dates and split must be
  // overridden by the comparison, including when the user chooses no split.
  const queryId = randomUUID();
  const join = {
    ...range(),
    mode: 'combine',
    match: 'fields',
    timeBucket: { unit: 'hour', timeZone: 'UTC' },
    sources: ['preGenerationStart', 'generationStart'].map((eventName, i) => ({
      id: eventName,
      label: i ? 'Gen' : 'Pregen',
      selector: { kind: 'event', eventName },
      pick: 'first',
      required: i === 0,
      keys: [{ kind: 'data', path: ['thread', 'id'] }],
      fields: [],
    })),
    columns: [{ alias: 'preGenerationStart', label: 'Time', field: { kind: 'time' } }],
  };
  await checkDependency(
    'combinations',
    { queries: [{ id: queryId, name: 'Thread activity', definition: join }] },
    { queries: [] },
    {
      ...range(),
      mode: 'compare',
      series: [
        { queryId, rows: 'only' },
        { queryId, rows: 'all' },
      ],
      calculations: [{ label: 'Share', operator: 'percentage', left: 0, right: 1 }],
    },
  );
}

function fixture(eventName?: string) {
  const input = GraphInputNodeImpl.create();
  input.data.id = 'data';
  input.data.dataType = 'object';
  const node = RecordWorkflowEventNodeImpl.create();
  if (eventName) node.data.eventName = eventName;
  const output = GraphOutputNodeImpl.create();
  output.data.id = 'recorded';
  output.data.dataType = 'boolean';
  const id = 'graph' as GraphId;
  const project: Project = {
    metadata: { id: 'unsaved' as ProjectId, title: 'Unsaved', description: '', mainGraphId: id },
    graphs: {
      [id]: {
        metadata: { id, name: 'Main' },
        nodes: [input, node, output],
        connections: [
          { outputNodeId: input.id, outputId: 'data' as PortId, inputNodeId: node.id, inputId: 'data' as PortId },
          { outputNodeId: node.id, outputId: 'recorded' as PortId, inputNodeId: output.id, inputId: 'value' as PortId },
        ],
      },
    },
  };
  return { project, id, node, output };
}
try {
  process.env.RIVET_WORKFLOW_EVENTS_RETENTION_DAYS = '30';
  docker(
    'run',
    '-d',
    '--rm',
    '--name',
    name,
    '--label',
    'rivet.dev/test=workflow-events',
    '--cpus=2',
    '--memory=1g',
    '-p',
    `127.0.0.1:${port}:5432`,
    '-e',
    'POSTGRES_HOST_AUTH_METHOD=trust',
    '-e',
    'POSTGRES_DB=events',
    'postgres:16-alpine',
  );
  const config = { connectionString: `postgresql://postgres@127.0.0.1:${port}/events`, connectionTimeoutMillis: 1000 };
  admin = new Pool({ ...config, max: 2 });
  writer = new Pool({ ...config, max: 4, statement_timeout: 2000, query_timeout: 2500 });
  reader = new Pool(workflowEventReaderConfig({ ...config, max: 1 }));
  for (const pool of [admin, writer, reader]) pool.on('error', () => {});
  const readyBy = Date.now() + 45000;
  for (;;) {
    try {
      await admin.query('SELECT 1');
      break;
    } catch (e) {
      if (Date.now() > readyBy) throw e;
      await delay(100);
    }
  }
  await migrateManagedWorkflowSchema(admin);
  await verifyManagedWorkflowSchema(admin);
  await verifyRunOutcomeMigration(admin);
  assert.deepEqual((await migrateManagedWorkflowSchema(admin)).appliedVersions, []);
  const store = new WorkflowEventStore(writer, reader);
  await verifyCombine(admin, store);
  await verifyAnalytics(admin, store);
  await verifyWorkflowEventRunOutcomes(admin, store);
  const receipts = await Promise.all(
    Array.from({ length: 20 }, () => store.append(event('duplicate', { n: 1 }), 'test')),
  );
  assert.ok(receipts.every((r) => !r.error));
  assert.equal(new Set(receipts.map((r) => r.eventId)).size, 1);
  assert.equal((await store.append(event('duplicate', { n: 2 }), 'test')).error?.code, 'conflict');
  assert.equal((await admin.query('SELECT count(*)::int AS n FROM workflow_events')).rows[0].n, 1);

  // A committed INSERT followed by a lost acknowledgement must remain unknown.
  const lostWriter = {
    connect: async () => {
      const client = await writer!.connect();
      return {
        query: async (text: string, values: unknown[]) => {
          const result = await client.query(text, values);
          if (text.startsWith('INSERT')) throw new Error('Simulated lost acknowledgement');
          return result;
        },
        release: (discard: boolean) => client.release(discard),
      };
    },
  } as unknown as Pool;
  const lost = await new WorkflowEventStore(lostWriter, reader).append(event('lost'), 'test');
  assert.equal(lost.error?.outcome, 'unknown');
  assert.equal((await store.append(event('lost'), 'test')).error, null);

  const payloads = [
    { x: 1 },
    { x: '1' },
    { x: false },
    { x: null },
    {},
    { x: [1] },
    { x: { nested: 1 } },
    { 'a.b': 'literal%_\\' },
  ];
  for (const [i, payload] of payloads.entries())
    assert.equal((await store.append(event(`typed-${i}`, payload), 'test')).error, null);
  const q = {
    ...range(),
    mode: 'summary' as const,
    metric: 'distinct' as const,
    distinctField: { kind: 'data' as const, path: ['x'] },
  };
  const summary = await store.query(q);
  assert.equal(summary.groups[0]!.count, '3');
  assert.equal(summary.excludedCount, '7');
  const grouped = await store.query({ ...q, groupBy: [{ kind: 'data', path: ['x'] }] });
  assert.equal(grouped.groups.length, 5);
  assert.equal(grouped.excludedCount, '7');
  const literal = await store.query({
    ...range(),
    filter: { field: { kind: 'data', path: ['a.b'] }, operator: 'contains', value: '%_\\' },
  });
  assert.equal(literal.rows.length, 1);
  assert.equal(
    (await store.query({ ...range(), filter: { field: { kind: 'data', path: ['x'] }, operator: 'neq', value: 0 } }))
      .rows.length,
    1,
  );

  // The byte cap must return a continuation even below the row limit.
  await admin.query(
    `INSERT INTO workflow_events(event_id,event_name,operation_id,source,project_id,root_project_id,metadata,payload) SELECT gen_random_uuid(),'large','large-'||n,'test','p','p','{}',jsonb_build_object('v',repeat('x',65000)) FROM generate_series(1,80) n`,
  );
  const largeQuery = { ...range(), eventName: 'large', limit: 100 };
  const large = await store.query(largeQuery);
  assert.ok(large.nextCursor);
  assert.ok(large.rows.length < 80);
  const rest = await store.query({ ...largeQuery, cursor: large.nextCursor! });
  assert.equal(rest.nextCursor, null);
  const largeIds = [...large.rows, ...rest.rows].map((row) => row.eventId);
  assert.equal(largeIds.length, 80);
  assert.equal(new Set(largeIds).size, 80);

  // Real read locks establish that aborting a client does not prematurely free capacity.
  const lock = await admin.connect();
  let readingFailure: Promise<void>;
  try {
    await lock.query('BEGIN');
    await lock.query('LOCK workflow_events IN ACCESS EXCLUSIVE MODE');
    const abort = new AbortController();
    readingFailure = assert.rejects(store.query(range(), abort.signal), { name: 'AbortError' });
    // Admission alone does not prove the query made it to PostgreSQL.
    const blocked = "SELECT 1 FROM pg_locks WHERE relation='workflow_events'::regclass AND NOT granted";
    const deadline = Date.now() + 4000;
    while (!(await lock.query(blocked)).rowCount) {
      assert.ok(Date.now() < deadline, 'Expected a reader waiting for the event table lock');
      await delay(10);
    }
    abort.abort();
    assert.equal(store.reads.active, 1);
    await assert.rejects(store.query(range()), /busy/);
  } finally {
    await lock.query('ROLLBACK');
    lock.release();
  }
  await readingFailure;
  assert.equal(store.reads.active, 0);

  process.env.RIVET_KEY = 'workflow-events-integration-only';
  const combineSettingsRouter = createCombineSettingsRouter();
  const bootstrap = await initializeMemoryAppSettings({ databaseConnectionString: config.connectionString });
  const settingsBackend = new PostgresAppSettingsBackend({
    poolConfig: config,
    encryptionSecret: 'event-settings-fixture',
  });
  await configureAppSettingsBackendForTests(settingsBackend);
  for (const record of bootstrap.records.values()) {
    await settingsBackend.write({
      key: record.key,
      schemaVersion: record.schemaVersion,
      expectedRevision: null,
      value: record.value,
    });
  }
  await initializeAppSettingsRepositories();
  const headers = () => ({
    'x-rivet-proxy-auth': getExpectedProxyAuthToken(),
    'x-rivet-executor-auth': getExpectedExecutorAuthToken(),
  });
  const app = express();
  app.use('/internal/workflow-events', createInternalWorkflowEventsRouter());
  app.use(
    '/api/workflow-events',
    createWorkflowEventsRouter(() => store),
  );
  app.use('/api/app-settings', combineSettingsRouter, appSettingsRouter);
  // Match the API's JSON error transport instead of Express's default HTML page.
  const jsonErrors: ErrorRequestHandler = (error, _req, res, _next) => {
    res.status(error.status ?? 500).json({ error: error.message });
  };
  app.use(jsonErrors);
  // Playwright pools connections across scenarios. Let the harness close them at
  // teardown so a new request cannot race the server's idle socket timer.
  http = await listenTestServer(createServer({ keepAliveTimeout: 0 }, app));
  await verifySavedQueryConflicts(http.baseUrl, settingsBackend);
  const { project, id } = fixture();
  const processor = new GraphProcessor(project, id, createBuiltInRegistry());
  const sink = createEditorWorkflowEventSink(new URL(http.baseUrl), headers);
  const context = {
    projectPath: '/projects/Editor.rivet-project',
    llmProfileHealthExecutionCorrelationId: 'editor-event-correlation',
    tokenizer: new GptTokenizerTokenizer(),
    settings: resolveProcessSettings(),
    datasetProvider: new InMemoryDatasetProvider([]),
  };
  const disabled = await processor.processGraph(
    { ...context, workflowEventSink: sink },
    { data: { type: 'object', value: { user_id: 123 } } },
  );
  assert.equal(disabled.recorded!.value, false);
  assert.equal((await store.query({ ...range(), eventName: 'workflow_event' })).rows.length, 0);
  await writeWorkflowEventSettings({ enabled: true }, workflowEventSettingsRepository.readSync().revision);
  const run = await processor.processGraph(
    { ...context, workflowEventSink: sink },
    { data: { type: 'object', value: { user_id: 123 } } },
  );
  assert.equal(run.recorded!.value, true);
  const editorEvents = await store.query({
    ...range(),
    eventName: 'workflow_event',
    filter: {
      field: { kind: 'metadata', name: 'correlationId' },
      operator: 'eq',
      value: context.llmProfileHealthExecutionCorrelationId,
    },
  });
  assert.equal(editorEvents.rows.length, 1);
  assert.equal(editorEvents.rows[0]!.metadata.projectPath, context.projectPath);
  assert.equal(editorEvents.rows[0]!.metadata.correlationId, context.llmProfileHealthExecutionCorrelationId);
  const editorClient = createEditorWorkflowEventClient(new URL(http.baseUrl), headers);
  const editorRun = editorClient.createRunService();
  const editorProject = fixture('editor-completion-fixture');
  const editorProcessor = new GraphProcessor(editorProject.project, editorProject.id, createBuiltInRegistry());
  editorProcessor.on('rootRunCompleted', editorRun.complete);
  await editorProcessor.processGraph(
    { ...context, workflowEventSink: editorRun.sink },
    { data: { type: 'object', value: {} } },
  );
  async function expectCompletion(source: string, eventName: string, durationMs: number | null | undefined) {
    assert.ok(durationMs != null, `Missing ${source} completion duration`);
    const deadline = Date.now() + 5000;
    for (;;) {
      const { rows } = await store.query({
        ...range(),
        eventName,
        includeRunMetadata: true,
        filter: { field: { kind: 'metadata', name: 'source' }, operator: 'eq', value: source },
      });
      if (rows[0]?.metadata.runResult === 'successful') {
        assert.equal(rows[0].metadata.runDurationMs, durationMs);
        return;
      }
      assert.ok(Date.now() < deadline, `${source} completion did not reach PostgreSQL`);
      await delay(20);
    }
  }
  await expectCompletion(
    'editor-server',
    'editor-completion-fixture',
    editorProcessor.getRootRunCompletion()?.durationMs,
  );

  // Give the ten fixture rows consecutive microseconds in UUID order. Both pages
  // must retain the rolling bounds, strict descending order and run snapshot.
  await admin.query(`UPDATE workflow_events e
    SET recorded_at=date_trunc('second',now()) - interval '1 minute' + n * interval '1 microsecond'
    FROM (SELECT event_id, row_number() OVER (ORDER BY event_id) AS n FROM workflow_events WHERE event_name='test') numbered
    WHERE e.event_id=numbered.event_id`);
  const signal = new AbortController().signal;
  const first = await editorRun.read(
    {
      last: { amount: 1, unit: 'hours' },
      eventName: 'test',
      includeRunMetadata: true,
      limit: 5,
    },
    signal,
  );
  assert.ok(first.nextQuery?.from && first.nextQuery.to && !first.nextQuery.last);
  const second = await editorRun.read(first.nextQuery, signal);
  assert.deepEqual([first.rows.length, second.rows.length], [5, 5]);
  assert.equal(second.nextQuery, null);
  const ids = [...first.rows, ...second.rows].map((row) => row.eventId);
  assert.equal(new Set(ids).size, 10);
  assert.deepEqual(ids, [...ids].sort().reverse());
  await assert.rejects(editorRun.read({ ...first.nextQuery, eventName: 'other' }, signal), /run-result view/);

  // Disabling recording and shortening retention must leave the existing row readable.
  const query = {
    last: { amount: 8, unit: 'days' },
    projectId: project.metadata.id,
    source: 'editor-server',
    eventName: 'workflow_event',
    filter: { field: { kind: 'data', path: ['user_id'] }, operator: 'eq', value: 123 },
  };
  await writeWorkflowEventSettings(
    { enabled: false, retentionDays: 7 },
    workflowEventSettingsRepository.readSync().revision,
  );
  const capabilities = (await (await fetch(`${http.baseUrl}/api/workflow-events/capabilities`)).json()) as {
    canRecord: boolean;
    canCombine: boolean;
    canSplitByTime: boolean;
    retentionDays: number;
  };
  assert.equal(capabilities.canRecord, false);
  assert.equal(capabilities.canCombine, true);
  assert.equal(capabilities.canSplitByTime, true);
  assert.equal(capabilities.retentionDays, 7);
  const page = await editorRun.read(query, signal);
  assert.deepEqual(page.rows, editorEvents.rows);
  assert.equal(page.nextQuery, null);
  await editorClient.close();
  const blocked = await createServerWorkflowEventService('test').sink.append(
    'workflow_event',
    {},
    meta,
    new AbortController().signal,
  );
  assert.equal(blocked.error?.code, 'unavailable');
  assert.equal((await store.query({ ...range(), eventName: 'workflow_event' })).rows.length, editorEvents.rows.length);
  await writeWorkflowEventSettings(
    { enabled: true, retentionDays: 30 },
    workflowEventSettingsRepository.readSync().revision,
  );
  const services = new RunServices({
    datasetProvider: new InMemoryDatasetProvider([]),
    appendWorkflowEvent: (e, ms) => store.append(e, 'published-endpoint', {}, ms),
  });
  const child = childRuntimeServices((method, args) => services.invoke(method, args) as never, services.capabilities);
  assert.equal(child.workflowEventReader, undefined);
  await assert.rejects(services.invoke('events.query', [query]), /Unknown execution service/);
  assert.equal(
    (await processor.processGraph({ ...context, ...child }, { data: { type: 'object', value: { user_id: 456 } } }))
      .recorded!.value,
    true,
  );
  services.close();
  await assert.rejects(services.invoke('events.append', [event('late'), 3000]), /closed/);
  await services.settle();
  const supervisor = new HostedExecutionSupervisor({ size: 1 });
  try {
    await supervisor.prepare();
    async function recordedRun(
      { project, node }: ReturnType<typeof fixture>,
      label: string,
      data: Record<string, unknown>,
      runtime: HostedRunServices,
    ) {
      const outcome = await runIsolatedSession({
        reservation: supervisor.reserve(),
        // The same fixture reuses its worker definition across failure scenarios.
        definition: { key: node.id, project, projectPath: '/fixture.rivet-project' },
        request: {
          inputs: { data: { type: 'object', value: data } },
          context: {},
          environment: {},
          recording: true,
          recordingOptions: {},
          correlationId: label,
          requestStartedNs: process.hrtime.bigint(),
        },
        runtime: { datasetProvider: new InMemoryDatasetProvider([]), ...runtime },
        options: { recording: true },
        signal: AbortSignal.timeout(20000),
      });
      const capture = outcome.encodedRecording;
      try {
        assert.equal(outcome.failure, undefined, label);
        assert.equal(outcome.status, 'succeeded', label);
        assert.ok(capture?.serialized, `${label}: the workflow recording must survive.`);
        const replay = ExecutionRecorder.deserializeFromString(capture.serialized);
        const outputs = (nodeId: string) => {
          const event = replay.events.find((e) => e.type === 'nodeFinish' && e.data.nodeId === nodeId);
          assert.ok(event?.type === 'nodeFinish', `${label}: node ${nodeId} did not finish`);
          return event.data.outputs;
        };
        return { outputs, durationMs: outcome.rootRunCompletion?.durationMs };
      } finally {
        if (capture) recordingMemory.discard(capture);
      }
    }
    const isolatedEvents = createServerWorkflowEventService('isolated-completion', {}, true);
    // Exercise both outcomes through the isolated worker's real read capability.
    const analytics = fixture();
    const graph = analytics.project.graphs[analytics.id]!;
    function connectQuery(input: object, port: 'events' | 'error', expression: string) {
      const read = QueryWorkflowEventsNodeImpl.create();
      read.data = { query: JSON.stringify(input), catchQueryFailures: true };
      const code = CodeNewNodeImpl.create();
      code.data.code = expression;
      graph.nodes.push(read, code);
      graph.connections.push({
        outputNodeId: read.id,
        outputId: port as PortId,
        inputNodeId: code.id,
        inputId: new CodeNewNodeImpl(code).getInputDefinitions()[0]!.id,
      });
      return code.id;
    }
    const total = connectQuery(
      query,
      'events',
      'const rows = {{events}}; return rows.reduce((sum, row) => sum + row.data.user_id, 0);',
    );
    const handler = connectQuery({ last: { amount: 0, unit: 'days' } }, 'error', 'return {{failure}};');
    // The disposable events database has no object store for installed libraries.
    const libraries = mock.method(getRuntimeLibrariesBackend(), 'prepareForExecution', async () => null);
    const isolated = await recordedRun(
      analytics,
      'workflow-events-fixture',
      { user_id: 789 },
      {
        workflowEventReader: readWorkflowEventPage,
        onRootRunCompleted: isolatedEvents.complete,
        appendWorkflowEvent: isolatedEvents.append,
      },
    ).finally(() => libraries.mock.restore());
    assert.equal(isolated.outputs(total)['output' as PortId]?.value, 123);
    assert.match(String(isolated.outputs(handler)['output' as PortId]?.value), /query failed.*positive whole number/);
    assert.equal(isolated.outputs(analytics.node.id)['recorded' as PortId]?.value, true);
    await expectCompletion('isolated-completion', 'workflow_event', isolated.durationMs);

    // Logging failures must preserve downstream completion, replay and worker reuse.
    const failing = fixture('workflow_event_failure');
    const checkNonfatalWrite = async (
      label: string,
      appendWorkflowEvent: WorkflowEventSender,
      expectedOutcome: string,
    ) => {
      const { outputs } = await recordedRun(failing, label, { failure: label }, { appendWorkflowEvent });
      const eventOutputs = outputs(failing.node.id);
      assert.equal(eventOutputs['recorded' as PortId]?.value, false, label);
      assert.equal(
        (eventOutputs['result' as PortId]?.value as { error: { outcome: string } }).error.outcome,
        expectedOutcome,
        label,
      );
      assert.match(String(eventOutputs[WarningsPort]?.value), /^Event not confirmed:/);
      assert.equal(
        outputs(failing.output.id)['valueOutput' as PortId]?.value,
        false,
        `${label}: downstream output must complete.`,
      );
    };
    const lock = await admin.connect();
    try {
      await lock.query('BEGIN');
      await lock.query('LOCK workflow_events IN ACCESS EXCLUSIVE MODE');
      await checkNonfatalWrite('database-timeout', (e, ms) => store.append(e, 'failure-test', {}, ms), 'unknown');
    } finally {
      await lock.query('ROLLBACK');
      lock.release();
    }
    const lostStore = new WorkflowEventStore(lostWriter, reader);
    await checkNonfatalWrite('lost-acknowledgement', (e, ms) => lostStore.append(e, 'failure-test', {}, ms), 'unknown');
    await checkNonfatalWrite(
      'unexpected-transport-failure',
      async () => {
        throw new Error('Private service details');
      },
      'unknown',
    );
    // A real statement rejection is distinct from an unconfirmed write.
    await admin.query(`CREATE FUNCTION reject_test_event() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'Test event rejected' USING ERRCODE='23514'; END $$`);
    await admin.query(
      'CREATE TRIGGER reject_test_event BEFORE INSERT ON workflow_events FOR EACH ROW EXECUTE FUNCTION reject_test_event()',
    );
    try {
      await checkNonfatalWrite('database-rejection', (e, ms) => store.append(e, 'failure-test', {}, ms), 'rejected');
    } finally {
      await admin.query('DROP TRIGGER reject_test_event ON workflow_events');
      await admin.query('DROP FUNCTION reject_test_event()');
    }
    assert.equal(store.writes.active, 0);
    assert.equal(store.writes.bytes, 0);
  } finally {
    await supervisor.close();
  }
  const response = await fetch(`${http.baseUrl}/api/workflow-events/query`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...range(), eventName: 'workflow_event' }),
  });
  assert.equal(response.status, 200);
  assert.equal(((await response.json()) as { rows: unknown[] }).rows.length, 3);
  const storedRows = (await store.query({ ...range(), eventName: 'workflow_event_failure' })).rows;
  assert.equal(storedRows.filter((row) => row.data.failure === 'lost-acknowledgement').length, 1);
  // A timeout can commit before disconnect is observed. Its unknown outcome
  // must not imply absence, trigger a retry, or prevent downstream completion.
  assert.ok(storedRows.filter((row) => row.data.failure === 'database-timeout').length <= 1);
  assert.ok(
    storedRows.every((row) => row.data.failure === 'lost-acknowledgement' || row.data.failure === 'database-timeout'),
  );
  if (process.argv.includes('--browser')) {
    await admin.query(`INSERT INTO workflow_events(event_id,recorded_at,event_name,operation_id,source,project_id,root_project_id,metadata,payload)
      SELECT gen_random_uuid(), '2026-12-01 09:00Z'::timestamptz + d*interval '24 hours', 'daily_players',
        gen_random_uuid()::text, 'published-endpoint','game','game','{}',jsonb_build_object('user_id',id)
      FROM (VALUES (0,1),(1,1),(1,2),(1,2),(2,2),(2,3),(2,4)) visits(d,id)`);
    await admin.query(`INSERT INTO workflow_events(event_id,recorded_at,event_name,operation_id,source,project_id,root_project_id,metadata,payload)
      SELECT gen_random_uuid(),statement_timestamp()-interval '5 minutes'+s*interval '1 second','continuation',gen_random_uuid()::text,'published-endpoint','game','game','{}',
        jsonb_build_object('story',jsonb_build_object('id','A'),'thread',jsonb_build_object('id',id,'currentScene',scene))
      FROM (VALUES (1,0,1),(1,10,3),(1,30,2),(2,3,1),(2,63,5)) turns(id,s,scene)`);
    // One player opens several threads. Repeat both kinds of event and include a next-day and an unrelated generation.
    await admin.query(`INSERT INTO workflow_events(event_id,recorded_at,event_name,operation_id,source,project_id,root_project_id,metadata,payload)
      SELECT gen_random_uuid(), '2026-12-01 09:00Z'::timestamptz + d*interval '24 hours', event,
        gen_random_uuid()::text,'published-endpoint','game','game','{}',jsonb_build_object('thread',jsonb_build_object('id',id,'userId','one'))
      FROM (VALUES (0,'a','preGenerationStart'),(0,'a','preGenerationStart'),(0,'b','preGenerationStart'),
        (0,'a','generationStart'),(0,'a','generationStart'),(0,'unrelated','generationStart'),
        (1,'b','generationStart'),(1,'c','preGenerationStart'),(3,'d','preGenerationStart'),(3,'d','generationStart')) events(d,id,event)`);
    // 25,261 candidates across two hours. Leave order 31 unmatched in the newer hour.
    await admin.query(`INSERT INTO workflow_events(event_id,recorded_at,event_name,operation_id,source,project_id,root_project_id,metadata,payload)
      SELECT gen_random_uuid(),date_trunc('minute',statement_timestamp())-interval '5 minutes'+n*interval '1 microsecond'
        - CASE WHEN n<=30 THEN interval '3 hours' ELSE interval '0' END,alias,gen_random_uuid()::text,'browser-combine','browser','browser',
        jsonb_build_object('rootRunId',alias||n),CASE WHEN alias='combine_left'
          THEN jsonb_build_object('order_id',n::text,'flag',CASE WHEN n%2=0 THEN 'false'::jsonb ELSE '"false"'::jsonb END)
          ELSE jsonb_build_object('orderId',n::text) END
      FROM generate_series(1,61)n CROSS JOIN unnest(ARRAY['combine_left','combine_right']) alias
      CROSS JOIN generate_series(1,CASE WHEN alias='combine_right' THEN 420 ELSE 1 END) attempt WHERE alias='combine_left' OR n<>31`);
    await new Promise<void>((resolve, reject) => {
      const root = path.resolve('../..');
      const child = spawn(
        process.execPath,
        [
          path.join(root, '.yarn/releases/yarn-4.17.1.cjs'),
          'studio-server:ui:observe',
          'workflow-events.spec.ts',
          '--grep',
          '@managed-workflow-events',
        ],
        {
          cwd: root,
          stdio: 'inherit',
          windowsHide: true,
          env: {
            ...process.env,
            WORKFLOW_EVENTS_TEST_API: http!.baseUrl,
            PLAYWRIGHT_HEADLESS: '1',
            PLAYWRIGHT_SLOW_MO: '0',
          },
        },
      );
      child.once('error', reject);
      child.once('exit', (code) =>
        code === 0 ? resolve() : reject(new Error(`Workflow events browser exit ${code}`)),
      );
    });
    await admin.query("DELETE FROM workflow_events WHERE event_name='daily_players'");
  }
  assert.equal((await settingsBackend.read('workflow events'))?.value.enabled, true);

  // Existing maintenance lease fences each retention transaction, even with writes disabled.
  await admin.query("DELETE FROM workflow_events WHERE event_name='large'");
  await admin.query(
    `INSERT INTO workflow_events(event_id,event_name,operation_id,source,project_id,root_project_id,metadata,payload,recorded_at) SELECT gen_random_uuid(),'old','old-'||n,'test','p','p','{}','{}',now()-interval '31 days' FROM generate_series(1,10001) n`,
  );
  const retention = createWorkflowEventRetention(admin);
  const lease = {
    assertCurrent: async (client: Pool) => {
      await client.query('SELECT 1');
    },
  } as never;
  await writeWorkflowEventSettings(
    { enabled: false, retentionDays: 60 },
    workflowEventSettingsRepository.readSync().revision,
  );
  await retention(lease);
  assert.equal(
    (await admin.query("SELECT count(*)::int AS n FROM workflow_events WHERE event_name='old'")).rows[0].n,
    10001,
  );
  await admin.query(
    `INSERT INTO workflow_events(event_id,event_name,operation_id,source,project_id,root_project_id,metadata,payload,recorded_at) VALUES (gen_random_uuid(),'retention-20d','retention-20d','test','p','p','{}','{}',now()-interval '20 days'),(gen_random_uuid(),'retention-2d','retention-2d','test','p','p','{}','{}',now()-interval '2 days')`,
  );
  await writeWorkflowEventSettings(
    { enabled: false, retentionDays: 7 },
    workflowEventSettingsRepository.readSync().revision,
  );
  // The installation holding the lease may only clean its own event tables.
  await admin.query(`CREATE SCHEMA isolated;
    CREATE TABLE isolated.workflow_events (LIKE workflow_events INCLUDING ALL);
    CREATE TABLE isolated.workflow_event_run_results (LIKE workflow_event_run_results INCLUDING ALL)`);
  const url = new URL(config.connectionString);
  url.searchParams.set('options', '-c search_path=isolated -c work_mem=8192');
  const isolatedConfig = { ...config, max: 1, connectionString: url.href };
  const isolated = new Pool(isolatedConfig);
  const isolatedReader = new Pool(workflowEventReaderConfig(isolatedConfig));
  try {
    const scoped = new WorkflowEventStore(isolated, isolatedReader);
    const settings = await isolatedReader.query(`SELECT current_schema() AS schema,
      current_setting('transaction_read_only') AS readonly, current_setting('work_mem') AS memory`);
    assert.deepEqual(settings.rows, [{ schema: 'isolated', readonly: 'on', memory: '4MB' }]);
    const receipt = await scoped.append(event('isolated'), 'test');
    assert.equal(receipt.error, null);
    const events = await scoped.query({ ...range(), includeRunMetadata: true });
    assert.deepEqual(
      events.rows.map((row) => row.eventId),
      [receipt.eventId],
    );
    const aged = await isolated.query("UPDATE workflow_events SET recorded_at=now()-interval '31 days'");
    assert.equal(aged.rowCount, 1);
    await createWorkflowEventRetention(isolated)(lease);
    assert.equal((await isolated.query('SELECT 1 FROM workflow_events')).rowCount, 0);
    assert.equal(
      (await admin.query("SELECT count(*)::int AS n FROM workflow_events WHERE event_name='old'")).rows[0].n,
      10001,
    );
  } finally {
    await Promise.all([isolated.end(), isolatedReader.end()]);
  }
  await assert.rejects(
    retention({
      assertCurrent: async () => {
        throw new Error('lease expired');
      },
    } as never),
    /lease expired/,
  );
  assert.equal(
    (await admin.query("SELECT count(*)::int AS n FROM workflow_events WHERE event_name='old'")).rows[0].n,
    10001,
  );
  await retention(lease);
  assert.equal(
    (await admin.query("SELECT count(*)::int AS n FROM workflow_events WHERE event_name='old'")).rows[0].n,
    1,
  );
  await retention(lease);
  assert.equal(
    (await admin.query("SELECT count(*)::int AS n FROM workflow_events WHERE event_name IN ('old','retention-20d')"))
      .rows[0].n,
    0,
  );
  assert.equal(
    (await admin.query("SELECT count(*)::int AS n FROM workflow_events WHERE event_name='retention-2d'")).rows[0].n,
    1,
  );
  await writeWorkflowEventSettings(
    { enabled: true, retentionDays: 30 },
    workflowEventSettingsRepository.readSync().revision,
  );
  // An unresolvable prefix must not starve receipts which become visible later.
  await admin.query(`INSERT INTO workflow_event_run_results(source,root_project_id,root_run_id,result,finalized_at,unresolved_operations)
    SELECT 'rotation-fixture','rotation-fixture','r'||lpad(n::text,2,'0'),'successful','2000-01-01',jsonb_build_array('pending-'||n)
    FROM generate_series(0,16) n`);
  await admin.query(`INSERT INTO workflow_events(event_id,event_name,operation_id,source,project_id,root_project_id,metadata,payload)
    VALUES(gen_random_uuid(),'rotation-fixture','pending-16','rotation-fixture','rotation-fixture','rotation-fixture','{"rootRunId":"r16"}','{}')`);
  // Completion cleanup must keep pace with the same event-deletion row budget.
  await admin.query(`INSERT INTO workflow_event_run_results(source,root_project_id,root_run_id,result,last_recorded_at)
    SELECT 'cleanup-budget','cleanup-budget',n::text,'successful',now()-interval '100 days' FROM generate_series(1,1001) n`);
  const rotating = createWorkflowEventRetention(admin);
  await rotating(lease);
  assert.equal(
    (await admin.query("SELECT count(*)::int AS n FROM workflow_event_run_results WHERE source='cleanup-budget'"))
      .rows[0].n,
    0,
  );
  await rotating(lease);
  assert.deepEqual(
    (
      await admin.query(
        "SELECT unresolved_operations FROM workflow_event_run_results WHERE source='rotation-fixture' AND root_run_id='r16'",
      )
    ).rows[0].unresolved_operations,
    [],
  );
  assert.equal(
    (
      await admin.query(
        "SELECT count(*)::int AS n FROM workflow_event_run_results WHERE source='rotation-fixture' AND jsonb_array_length(unresolved_operations)>0",
      )
    ).rows[0].n,
    16,
  );
  await admin.query("DELETE FROM workflow_events WHERE source='rotation-fixture'");
  await admin.query("DELETE FROM workflow_event_run_results WHERE source='rotation-fixture'");
  const backup = docker(
    'exec',
    name,
    'pg_dump',
    '-U',
    'postgres',
    '-d',
    'events',
    '--data-only',
    '--inserts',
    '--table=workflow_events',
    '--table=workflow_event_run_results',
  );
  const before = (await admin.query('SELECT count(*)::int AS n FROM workflow_events')).rows[0].n;
  const outcomesBefore = (await admin.query('SELECT count(*)::int AS n FROM workflow_event_run_results')).rows[0].n;
  await admin.query('TRUNCATE workflow_events,workflow_event_run_results');
  await admin.query(
    backup
      .split('\n')
      .filter((line) => !line.startsWith('\\'))
      .join('\n'),
  );
  await admin.query('SET search_path=public');
  assert.equal((await admin.query('SELECT count(*)::int AS n FROM workflow_events')).rows[0].n, before);
  assert.equal(
    (await admin.query('SELECT count(*)::int AS n FROM workflow_event_run_results')).rows[0].n,
    outcomesBefore,
  );
  if (process.argv.some((arg) => ['--measure', '--query-study', '--recorded-study'].includes(arg)))
    await qualifyWorkflowEvents(
      admin,
      store,
      process.argv.includes('--recorded-study')
        ? 'recorded'
        : process.argv.includes('--query-study')
          ? 'queries'
          : 'full',
    );
  if (process.argv.includes('--combine-study')) {
    const { measureCombine } = await import('./helpers/workflow-event-combine-study.js');
    await measureCombine(admin, store);
  }
  store.closeAdmission();
  assert.equal((await store.append(event('after-drain'), 'test')).error?.outcome, 'rejected');
  console.log(
    'Workflow events PostgreSQL, HTTP, editor adapter, run capability, pagination, cancellation, retention and backup checks passed.',
  );
} finally {
  await http?.close();
  await disposeWorkflowEvents();
  await configureAppSettingsBackendForTests(null);
  await Promise.all([admin?.end(), writer?.end(), reader?.end()]);
  try {
    docker('rm', '-f', '-v', name);
  } catch {
    /* An unsuccessful start may not create a container. */
  }
  if (previousKey === undefined) delete process.env.RIVET_KEY;
  else process.env.RIVET_KEY = previousKey;
  if (previousRetention === undefined) delete process.env.RIVET_WORKFLOW_EVENTS_RETENTION_DAYS;
  else process.env.RIVET_WORKFLOW_EVENTS_RETENTION_DAYS = previousRetention;
}
