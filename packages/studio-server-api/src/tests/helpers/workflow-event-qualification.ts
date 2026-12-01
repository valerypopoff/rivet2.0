import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Pool } from 'pg';
import {
  GraphInputNodeImpl,
  GraphOutputNodeImpl,
  RecordWorkflowEventNodeImpl,
  SubGraphNodeImpl,
  ExecutionRecorder,
  InMemoryDatasetProvider,
  type Project,
  type GraphId,
  type ProjectId,
  type PortId,
  type NodeConnection,
  type ChartNode,
} from '@valerypopoff/rivet2-node';
import { HostedExecutionSupervisor } from '../../hosted-execution/supervisor.js';
import { runIsolatedSession } from '../../hosted-execution/session.js';
import type { WorkflowEventStore } from '../../workflow-events/store.js';
import { listenTestServer } from './http-server-harness.js';
import { recordingMemory } from '../../routes/workflows/recording-memory.js';

export function graph(events: number, nested: boolean): Project {
  const input = GraphInputNodeImpl.create();
  input.data.id = 'data';
  input.data.dataType = 'object';
  const output = GraphOutputNodeImpl.create();
  output.data.id = 'output';
  output.data.dataType = events ? 'boolean' : 'object';
  const nodes: ChartNode[] = [input, output];
  const connections: NodeConnection[] = [];
  let previous = input.id,
    port = 'data';
  for (let i = 0; i < events; i++) {
    const event = RecordWorkflowEventNodeImpl.create();
    event.data.eventName = 'qualification-event';
    nodes.push(event);
    connections.push({
      outputNodeId: previous,
      outputId: port as PortId,
      inputNodeId: event.id,
      inputId: 'data' as PortId,
    });
    previous = event.id;
    port = i === events - 1 ? 'recorded' : 'result';
  }
  connections.push({
    outputNodeId: previous,
    outputId: port as PortId,
    inputNodeId: output.id,
    inputId: 'value' as PortId,
  });
  const id = 'main' as GraphId;
  const project: Project = {
    metadata: { id: 'qualification' as ProjectId, title: 'Qualification', description: '', mainGraphId: id },
    graphs: { [id]: { metadata: { id, name: 'Main' }, nodes, connections } },
  };
  if (nested) {
    const parentId = 'parent' as GraphId;
    const parentInput = GraphInputNodeImpl.create();
    parentInput.data = { ...parentInput.data, id: 'data', dataType: 'object' };
    const call = SubGraphNodeImpl.create();
    call.data.graphId = id;
    const parentOutput = GraphOutputNodeImpl.create();
    parentOutput.data = { ...parentOutput.data, id: 'output', dataType: events ? 'boolean' : 'object' };
    project.metadata.mainGraphId = parentId;
    project.graphs[parentId] = {
      metadata: { id: parentId, name: 'Parent' },
      nodes: [parentInput, call, parentOutput],
      connections: [
        { outputNodeId: parentInput.id, outputId: 'data' as PortId, inputNodeId: call.id, inputId: 'data' as PortId },
        {
          outputNodeId: call.id,
          outputId: 'output' as PortId,
          inputNodeId: parentOutput.id,
          inputId: 'value' as PortId,
        },
      ],
    };
  }
  return project;
}
const quantiles = (samples: number[]) => {
  const sorted = [...samples].sort((a, b) => a - b);
  return Object.fromEntries(
    [50, 95, 99].map((p) => [`p${p}`, sorted[Math.min(sorted.length - 1, Math.ceil((sorted.length * p) / 100) - 1)]]),
  );
};

/** Bounded local study. No production service, external provider or ambient data. */
export async function qualifyWorkflowEvents(
  admin: Pool,
  store: WorkflowEventStore,
  mode: 'full' | 'queries' | 'recorded' = 'full',
) {
  const queriesOnly = mode === 'queries';
  const recorded = mode === 'recorded';
  const supervisor = new HostedExecutionSupervisor({ size: 4 });
  const projects = new Map([0, 1, 10, 100].map((count) => [count, graph(count, recorded)]));
  const report: Record<string, unknown> = {
    topology: 'local HTTP + 4 actual isolated workers + PostgreSQL (2 CPU, 1 GiB)',
    requestsPerMember: queriesOnly ? 5000 : 1000,
    concurrency: 4,
    pairs: [],
    startedAt: new Date().toISOString(),
    queriesOnly,
    recording: recorded,
  };
  let errors = 0,
    writes = 0,
    writeFailures = 0,
    sequence = 0,
    peakRss = process.memoryUsage().rss;
  let recordings = 0;
  const append = async (...args: Parameters<WorkflowEventStore['append']>) => {
    const result = await store.append(...args);
    if (result.error) writeFailures++;
    else writes++;
    return result;
  };
  await supervisor.prepare();
  const server = await listenTestServer(
    createServer((req, res) => {
      void (async () => {
        const url = new URL(req.url!, 'http://localhost'),
          count = Number(url.searchParams.get('events') ?? 0);
        const enabled = url.searchParams.get('enabled') === '1';
        const outcome = await runIsolatedSession({
          reservation: supervisor.reserve(),
          definition: {
            key: `events-${count}`,
            project: projects.get(count)!,
            projectPath: '/qualification.rivet-project',
          },
          request: {
            inputs: { data: { type: 'object', value: { user_id: 123, workflow_type: 'normal' } } },
            context: {},
            environment: {},
            recording: recorded,
            recordingOptions: {},
            correlationId: `qualification-${++sequence}`,
            requestStartedNs: process.hrtime.bigint(),
          },
          runtime: {
            datasetProvider: new InMemoryDatasetProvider([]),
            ...(enabled ? { appendWorkflowEvent: (event, ms) => append(event, 'qualification', {}, ms) } : {}),
          },
          options: { recording: recorded },
          signal: AbortSignal.timeout(20000),
        });
        if (outcome.failure) throw outcome.failure.error;
        if (recorded) {
          const capture = outcome.encodedRecording;
          assert.ok(capture?.serialized, 'Every recorded run must retain its replay until explicitly released.');
          try {
            if (recordings === 0) {
              const replay = ExecutionRecorder.deserializeFromString(capture.serialized);
              const graphs = replay.events
                .filter((event) => event.type === 'graphStart')
                .map((event) => event.data.graphId);
              assert.deepEqual(new Set(graphs), new Set(['parent', 'main']));
            }
            recordings++;
          } finally {
            recordingMemory.discard(capture);
          }
        }
        res.end('ok');
      })().catch(() => {
        errors++;
        res.statusCode = 500;
        res.end('failed');
      });
    }),
  );
  const sampler = setInterval(() => {
    peakRss = Math.max(peakRss, process.memoryUsage().rss);
  }, 100);
  const load = async (events: number, enabled: boolean, count = queriesOnly ? 5000 : 1000) => {
    const samples: number[] = [];
    let next = 0;
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        while (next++ < count) {
          const start = performance.now();
          const response = await fetch(`${server.baseUrl}/?events=${events}&enabled=${enabled ? 1 : 0}`);
          assert.equal(await response.text(), 'ok');
          samples.push(performance.now() - start);
        }
      }),
    );
    return quantiles(samples);
  };
  const seed = async (from: number, to: number) => {
    for (let start = from; start <= to; start += 10000)
      await admin.query(
        `INSERT INTO workflow_events(event_id,event_name,operation_id,source,project_id,root_project_id,metadata,payload) SELECT gen_random_uuid(),'perf-data','perf-'||n,'qualification','p','p','{}',jsonb_build_object('user_id',n%10000,'workflow_type',CASE WHEN n%2=0 THEN 'normal' ELSE 'other' END,'text',repeat('x',100)) FROM generate_series($1::int,$2::int) n`,
        [start, Math.min(to, start + 9999)],
      );
    await admin.query('ANALYZE workflow_events');
  };
  const query = {
    from: new Date(Date.now() - 86400000).toISOString(),
    to: new Date(Date.now() + 1000).toISOString(),
    eventName: 'perf-data',
    mode: 'summary' as const,
    metric: 'distinct' as const,
    distinctField: { kind: 'data' as const, path: ['user_id'] },
    groupBy: [{ kind: 'data' as const, path: ['workflow_type'] }],
  };
  const concurrentQueries = async <T>(work: () => Promise<T>) => {
    let stopped = false;
    const durations: number[] = [];
    let failures = 0;
    const running = Promise.all(
      Array.from({ length: store.reads.maximum }, async () => {
        while (!stopped) {
          const start = performance.now();
          try {
            await store.query(query);
          } catch {
            failures++;
          }
          durations.push(performance.now() - start);
        }
      }),
    );
    try {
      return {
        traffic: await work(),
        queryDurations: durations,
        get queryFailures() {
          return failures;
        },
      };
    } finally {
      stopped = true;
      await running;
    }
  };
  const within = (a: Record<string, number | undefined>, b: Record<string, number | undefined>, budgets: number[]) =>
    [50, 95, 99].every((p, i) => a[`p${p}`]! - b[`p${p}`]! <= budgets[i]!);
  const verifyReceipts = async () => {
    const stored = (
      await admin.query(
        "SELECT count(*)::int AS n, count(DISTINCT operation_id)::int AS unique FROM workflow_events WHERE event_name='qualification-event'",
      )
    ).rows[0];
    assert.equal(stored.n, writes);
    assert.equal(stored.unique, writes);
    assert.equal(errors, 0);
    assert.equal(writeFailures, 0);
    report.receipts = { writes, stored: stored.n, writeFailures, endpointFailures: errors };
    report.peakApiRssMiB = peakRss / 1024 ** 2;
    report.pools = {
      write: store.writePool.totalCount,
      read: store.readPool.totalCount,
      configuredWriteMax: store.writePool.options.max,
      configuredReadMax: store.readPool.options.max,
    };
  };
  try {
    if (recorded) {
      await load(0, false, 200);
      await load(0, true, 200);
      await load(1, true, 100);
      const pairs = [];
      for (let i = 0; i < 3; i++) {
        const baseline = await load(0, false);
        const candidate = await load(0, true);
        const single = await load(1, true);
        pairs.push({ baseline, candidate, single });
      }
      report.pairs = pairs;
      report.logging = { ten: await load(10, true, 100), hundred: await load(100, true, 10) };
      await verifyReceipts();
      assert.equal(recordings, sequence);
      assert.equal(recordingMemory.snapshot().captures, 0);
      report.recordings = recordings;
      report.gates = {
        noEvent: pairs.every((pair) => within(pair.candidate, pair.baseline, [1, 3, 3])),
        append: pairs.every((pair) => within(pair.single, pair.candidate, [10, 25, 50])),
        receipts: true,
        recording: true,
      };
      assert.ok(Object.values(report.gates as object).every(Boolean), 'Recorded Subgraph qualification failed.');
      console.log('Workflow event recorded Subgraph qualification:', JSON.stringify(report));
      return;
    }
    await seed(1, 100000);
    query.to = new Date(Date.now() + 1000).toISOString();
    await load(0, false, 200);
    await load(0, true, 200);
    if (!queriesOnly) await load(1, true, 100);
    const pairs = [];
    for (let i = 0; i < 3; i++) {
      const baseline = await load(0, false);
      const candidate = await load(0, true);
      const pressure = await concurrentQueries(() => load(0, true));
      pairs.push({
        baseline,
        candidate,
        duringQueries: pressure.traffic,
        queries: quantiles(pressure.queryDurations),
        queryFailures: pressure.queryFailures,
      });
    }
    report.pairs = pairs;
    let appendPassed: boolean | undefined;
    if (!queriesOnly) {
      const plain = await load(0, true);
      const single = await load(1, true);
      report.logging = { plain, single, ten: await load(10, true, 100), hundred: await load(100, true, 10) };
      appendPassed = [50, 95, 99].every((p, i) => single[`p${p}`]! - plain[`p${p}`]! <= [10, 25, 50][i]!);
    }
    await seed(100001, 1000000);
    query.to = new Date(Date.now() + 1000).toISOString();
    const scale = await concurrentQueries(() => load(0, true));
    report.million = {
      traffic: scale.traffic,
      queries: quantiles(scale.queryDurations),
      queryFailures: scale.queryFailures,
    };
    await verifyReceipts();
    report.tableBytes = (
      await admin.query("SELECT pg_total_relation_size('workflow_events')::text AS bytes")
    ).rows[0].bytes;
    report.queryPlan = (
      await admin.query(
        "EXPLAIN SELECT event_id FROM workflow_events WHERE event_name='perf-data' AND recorded_at >= now()-interval '1 day' ORDER BY recorded_at DESC,event_id DESC LIMIT 51",
      )
    ).rows;
    report.gates = {
      noEvent: pairs.every((pair) => within(pair.candidate, pair.baseline, [1, 3, 3])),
      analyticsPressure: pairs.every((pair) => within(pair.duringQueries, pair.baseline, [1, 3, 3])),
      ...(appendPassed === undefined ? {} : { append: appendPassed }),
      queries: pairs.every((pair) => pair.queryFailures === 0) && scale.queryFailures === 0,
      millionTraffic: within(scale.traffic, pairs.at(-1)!.baseline, [1, 3, 3]),
      receipts: true,
    };
    console.log('Workflow event qualification:', JSON.stringify(report));
  } finally {
    clearInterval(sampler);
    await server.close();
    await supervisor.close();
    const dir = path.resolve('../../artifacts/workflow-events');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(
      path.join(dir, recorded ? 'recorded-study.json' : queriesOnly ? 'query-study.json' : 'qualification.json'),
      JSON.stringify(report, null, 2),
    );
  }
  assert.ok(
    Object.values(report.gates as object).every(Boolean),
    'Workflow event qualification gate failed; inspect artifacts/workflow-events/qualification.json.',
  );
}
