#!/usr/bin/env node
// Local disposable qualification only. Never reads deployment settings or a production database.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { createServer } from 'node:http';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const argument = (name, fallback) =>
  process.argv.find((value) => value.startsWith(`${name}=`))?.slice(name.length + 1) ?? fallback;
const withinLatencyBudget = (baseline, candidate, budget, control) =>
  (control ? Math.abs(candidate - baseline) : candidate - baseline) <= budget;
const dockerCommandTimeoutMs = 240000;
const validMeasurement = (count, rates) =>
  Number.isInteger(count) &&
  count >= 1000 &&
  count <= 4000 &&
  rates.every(
    (rate) => Number.isFinite(rate) && rate > 0 && ((count + 100) / rate) * 1000 + 35000 <= dockerCommandTimeoutMs,
  );
const runtime = '/app/packages/studio-server-api/dist/studio-server-api/src';
const loadModule = (name) => import(pathToFileURL(`${runtime}/${name}.js`).href);
const percentiles = (samples) => {
  const values = [...samples].sort((a, b) => a - b);
  const at = (q) => (values.length ? values[Math.min(values.length - 1, Math.ceil(values.length * q) - 1)] : null);
  return { count: values.length, p50: at(0.5), p95: at(0.95), p99: at(0.99) };
};

async function serve() {
  const { Pool } = await import('pg');
  const sdk = await import('@valerypopoff/rivet2-node');
  const { graph } = await loadModule('tests/helpers/workflow-event-qualification');
  const { initializeMemoryAppSettings } = await loadModule('tests/helpers/memory-app-settings');
  const events = await loadModule('workflow-events/runtime');
  const settings = await loadModule('workflow-events/settings');
  const { HostedExecutionSupervisor } = await loadModule('hosted-execution/supervisor');
  const { runIsolatedSession } = await loadModule('hosted-execution/session');
  const { recordingMemory } = await loadModule('routes/workflows/recording-memory');
  const name = process.env.QUALIFICATION_ROLE;
  assert.ok(['baseline', 'candidate'].includes(name));
  const pool = new Pool({
    connectionString: process.env.QUALIFICATION_DATABASE,
    max: 2,
    connectionTimeoutMillis: 3000,
    statement_timeout: 5000,
    query_timeout: 6000,
  });
  let fixtureIdleDisconnects = 0;
  // The fixture's administrative pool is not the application's managed pool.
  // Keep its expected idle disconnects from terminating the outage exercise.
  pool.on('error', () => fixtureIdleDisconnects++);
  if (name === 'candidate') {
    await (await loadModule('routes/workflows/managed/schema-migrations')).migrateManagedWorkflowSchema(pool);
    for (let first = 1; first <= 100000; first += 10000) {
      await pool.query(
        `INSERT INTO workflow_events(event_id,event_name,operation_id,source,project_id,root_project_id,metadata,payload)
        SELECT gen_random_uuid(),'seed','seed-'||n,'seed','seed','seed',jsonb_build_object('rootRunId','seed-'||(n%10000)),
        jsonb_build_object('user_id',n%10000,'workflow_type',CASE WHEN n%2=0 THEN 'normal' ELSE 'other' END)
        FROM generate_series($1::integer,$2::integer) n ON CONFLICT(operation_id) DO NOTHING`,
        [first, first + 9999],
      );
    }
    for (let first = 0; first < 10000; first += 1000) {
      await pool.query(
        `INSERT INTO workflow_event_run_results(source,root_project_id,root_run_id,result,duration_ms,last_recorded_at)
        SELECT 'seed','seed','seed-'||n,CASE WHEN n%2=0 THEN 'successful' ELSE 'failed' END,n,clock_timestamp()
        FROM generate_series($1::integer,$2::integer) n ON CONFLICT DO NOTHING`,
        [first, first + 999],
      );
    }
  }
  if (name === 'baseline') {
    await (
      await loadModule('routes/workflows/managed/schema-migrations')
    ).verifyManagedWorkflowSchema(pool, {
      compatibilityWindow: { minimumVersion: 24, maximumVersion: 25 },
    });
  }
  await initializeMemoryAppSettings({ databaseConnectionString: process.env.QUALIFICATION_DATABASE });
  await settings.writeWorkflowEventSettings(
    { enabled: true },
    settings.workflowEventSettingsRepository.readSync().revision,
  );
  const store = events.getWorkflowEventStore();
  const supervisor = new HostedExecutionSupervisor({ size: 16 });
  const projects = new Map([0, 1, 10, 100].map((n) => [n, graph(n, n > 0)]));
  const outageProject = graph(2, true);
  const outageGraph = outageProject.graphs.main;
  const outageEvents = outageGraph.nodes.filter((node) => node.type === 'recordWorkflowEvent');
  const outageEdge = outageGraph.connections.find((edge) => edge.inputNodeId === outageEvents[1].id);
  const outagePause = sdk.DelayNodeImpl.create();
  outagePause.data.delay = 5000;
  outageGraph.nodes.push(outagePause);
  outageGraph.connections = outageGraph.connections.flatMap((edge) =>
    edge === outageEdge
      ? [
          { ...edge, inputNodeId: outagePause.id, inputId: 'input1' },
          { ...edge, outputNodeId: outagePause.id, outputId: 'output1' },
        ]
      : [edge],
  );
  projects.set(2, outageProject);
  const warmProject = graph(0, false);
  const warmGraph = warmProject.graphs[warmProject.metadata.mainGraphId];
  const original = warmGraph.connections[0];
  const pause = sdk.DelayNodeImpl.create();
  pause.data.delay = 5000;
  warmGraph.nodes.push(pause);
  warmGraph.connections = [
    { ...original, inputNodeId: pause.id, inputId: 'input1' },
    { outputNodeId: pause.id, outputId: 'output1', inputNodeId: original.inputNodeId, inputId: original.inputId },
  ];
  projects.set(-1, warmProject);
  const active = new Set();
  const outageRuns = [];
  let sequence = 0,
    errors = 0,
    expectedEvents = 0,
    expectedRoots = 0,
    queryErrors = 0;
  let analytics = false,
    analyticsTask;
  const memoryPath = fs.existsSync('/sys/fs/cgroup/memory.current')
    ? '/sys/fs/cgroup/memory.current'
    : '/sys/fs/cgroup/memory/memory.usage_in_bytes';
  const memory = () => Number(fs.readFileSync(memoryPath, 'utf8'));
  let peakMemory = memory(),
    writerPeak = 0,
    readerPeak = 0,
    completionPeak = 0;
  const appendTimes = [],
    releaseTimes = [],
    completions = new Map();
  let completionLock;
  let releaseCompletionLock;
  let lockTimer;
  const sampler = setInterval(() => {
    peakMemory = Math.max(peakMemory, memory());
    writerPeak = Math.max(writerPeak, store.writes.active);
    readerPeak = Math.max(readerPeak, store.reads.active);
    completionPeak = Math.max(completionPeak, store.completions?.active ?? 0);
  }, 200);
  await supervisor.prepare();
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://fixture');
    const send = (value) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(value));
    };
    if (url.pathname === '/ready') return send({ ready: true, role: name });
    if (url.pathname === '/runtime')
      return send({ active: active.size, pool: supervisor.stats, completions: store.completions?.active ?? 0 });
    if (url.pathname === '/outage-state')
      return send({
        runs: outageRuns,
        active: active.size,
        pool: supervisor.stats,
        writes: { active: store.writes.active, waiting: store.writes.waiting.length, bytes: store.writes.bytes },
        completions: store.completions?.active ?? 0,
        fixtureIdleDisconnects,
      });
    if (url.pathname === '/hold-completions')
      return void (async () => {
        assert.equal(name, 'candidate');
        assert.equal(completionLock, undefined);
        const client = await pool.connect();
        await client.query('BEGIN');
        await client.query('LOCK TABLE workflow_event_run_results IN ACCESS EXCLUSIVE MODE');
        const held = new Promise((resolve) => {
          releaseCompletionLock = resolve;
        });
        completionLock = held.finally(async () => {
          try {
            await client.query('ROLLBACK');
          } finally {
            client.release();
            completionLock = undefined;
          }
        });
        lockTimer = setTimeout(() => releaseCompletionLock(), 5000);
        send({ held: true });
      })().catch((error) => {
        res.statusCode = 500;
        send({ error: String(error) });
      });
    if (url.pathname === '/release-completions') {
      clearTimeout(lockTimer);
      releaseCompletionLock?.();
      return void Promise.resolve(completionLock).then(() => send({ released: true }));
    }
    if (url.pathname === '/analytics/start') {
      analytics = true;
      analyticsTask = (async () => {
        while (analytics) {
          try {
            await store.query({
              from: new Date(Date.now() - 3600000).toISOString(),
              to: new Date(Date.now() + 1000).toISOString(),
              mode: 'summary',
              metric: 'distinct',
              distinctField: { kind: 'data', path: ['user_id'] },
              filter: {
                combinator: 'and',
                rules: [
                  { field: { kind: 'metadata', name: 'source' }, operator: 'eq', value: 'seed' },
                  { field: { kind: 'metadata', name: 'runResult' }, operator: 'eq', value: 'successful' },
                ],
              },
              groupBy: [{ kind: 'metadata', name: 'runResult' }],
            });
          } catch {
            queryErrors++;
          }
          await delay(10);
        }
      })();
      return send({ started: true });
    }
    if (url.pathname === '/analytics/stop') {
      analytics = false;
      return void Promise.resolve(analyticsTask).then(() => send({ stopped: true }));
    }
    if (url.pathname === '/stats') {
      return void (async () => {
        await Promise.allSettled([...active]);
        const counts = await pool.query(
          `SELECT (SELECT count(*)::int FROM workflow_events WHERE source=$1) AS events,
          (SELECT count(*)::int FROM workflow_event_run_results WHERE source=$1) AS roots`,
          [`qualification-${name}`],
        );
        const availability = await pool.query(
          'SELECT root_run_id,extract(epoch FROM finalized_at)*1000 AS at FROM workflow_event_run_results WHERE source=$1',
          [`qualification-${name}`],
        );
        const lags = availability.rows
          .filter((row) => completions.has(row.root_run_id))
          .map((row) => Math.max(0, Number(row.at) - completions.get(row.root_run_id)));
        send({
          ...counts.rows[0],
          appendMs: percentiles(appendTimes),
          foregroundToReleaseMs: percentiles(releaseTimes),
          completionLagMs: percentiles(lags),
          writerPeak,
          readerPeak,
          completionPeak,
          pool: supervisor.stats,
          expectedEvents,
          expectedRoots,
          active: active.size,
          errors,
          queryErrors,
          memory: memory(),
          memoryPath,
          peakMemory,
        });
      })().catch(() => {
        res.statusCode = 500;
        res.end();
      });
    }
    if (url.pathname !== '/run') {
      res.statusCode = 404;
      return res.end();
    }
    const n = Number(url.searchParams.get('events') ?? 0);
    if (!projects.has(n)) {
      res.statusCode = 400;
      return res.end();
    }
    const observation = url.searchParams.get('outage') === '1' ? { acknowledgements: [], settled: false } : undefined;
    if (observation) {
      assert.ok(outageRuns.length < 8);
      outageRuns.push(observation);
    }
    const service = events.createServerWorkflowEventService(`qualification-${name}`, {}, true);
    let reservation;
    try {
      reservation = supervisor.reserve();
    } catch {
      res.statusCode = 429;
      return res.end();
    }
    if (n > 0) {
      expectedEvents += n;
      expectedRoots++;
    }
    let foregroundAt;
    const work = (async () => {
      const outcome = await runIsolatedSession({
        reservation,
        definition: {
          key: `qualification-${n}`,
          project: projects.get(n),
          projectPath: '/qualification.rivet-project',
        },
        request: {
          inputs: { data: { type: 'object', value: { user_id: 7, workflow_type: 'normal' } } },
          context: {},
          environment: {},
          recording: n > 0,
          recordingOptions: {},
          correlationId: `${name}-${++sequence}`,
          requestStartedNs: process.hrtime.bigint(),
        },
        runtime: {
          datasetProvider: new sdk.InMemoryDatasetProvider([]),
          workflowEventSink: service.sink,
          appendWorkflowEvent: async (...args) => {
            const start = performance.now();
            try {
              const result = await service.append(...args);
              observation?.acknowledgements.push({ recorded: result.error === null, error: result.error?.code });
              return result;
            } finally {
              appendTimes.push(performance.now() - start);
            }
          },
          onRootRunCompleted: (completion) => {
            if (observation) observation.completion = completion;
            if (n > 0) completions.set(completion.execution.rootRunId, Date.now());
            service.complete?.(completion);
          },
        },
        options: { recording: n > 0 },
        signal: AbortSignal.timeout(20000),
        foreground: (message) => {
          foregroundAt = performance.now();
          res.setHeader('content-type', 'application/json');
          res.end(message.json ?? '{}');
        },
      });
      if (observation) observation.recordingCaptured = Boolean(outcome.encodedRecording?.serialized);
      if (outcome.encodedRecording) recordingMemory.discard(outcome.encodedRecording);
      if (outcome.failure) throw outcome.failure.error;
      if (!res.writableEnded) res.end('{}');
    })()
      .catch(() => {
        errors++;
        if (!res.writableEnded) {
          res.statusCode = 500;
          res.end();
        }
      })
      .finally(() => {
        reservation.dispose();
        if (foregroundAt !== undefined) releaseTimes.push(performance.now() - foregroundAt);
        active.delete(work);
        if (observation) observation.settled = true;
      });
    active.add(work);
  });
  server.listen(8088, '0.0.0.0', () => console.log('QUALIFICATION_READY'));
  process.once('SIGTERM', () => {
    clearInterval(sampler);
    analytics = false;
    server.close();
    void supervisor.close().finally(async () => {
      try {
        await events.disposeWorkflowEvents();
      } finally {
        clearTimeout(lockTimer);
        releaseCompletionLock?.();
        await completionLock;
        await pool.end();
      }
    });
  });
}

async function load() {
  const base = argument('--url');
  const count = Number(argument('--count', '1000'));
  const parallel = Number(argument('--parallel', '4'));
  const events = Number(argument('--events', '0'));
  const rate = Number(argument('--rate', '0'));
  const warmup = rate ? 100 : 0;
  if (rate) {
    // Confirmed short work warms the comparison capacity without changing the pool policy.
    // Cold growth is measured separately by the ceiling burst.
    await Promise.all(
      Array.from({ length: parallel }, async () => {
        const response = await fetch(`${base}/run?events=-1`, { signal: AbortSignal.timeout(25000) });
        await response.arrayBuffer();
        assert.equal(response.status, 200);
      }),
    );
    const deadline = Date.now() + 25000;
    for (;;) {
      const state = await (await fetch(`${base}/runtime`, { headers: { connection: 'close' } })).json();
      if (!state.active && state.pool.ready >= parallel) break;
      assert.ok(Date.now() < deadline, 'Warm comparison workers did not become ready: ' + JSON.stringify(state));
      await delay(10);
    }
  }
  const lateness = [];
  let next = 0,
    failures = 0,
    overloaded = 0;
  const durations = [],
    started = performance.now();
  await Promise.all(
    Array.from({ length: parallel }, async () => {
      for (;;) {
        const index = next++;
        if (index >= count + warmup) break;
        if (rate) {
          const target = started + (index * 1000) / rate;
          const remaining = target - performance.now();
          if (remaining > 0) await delay(remaining);
          if (index >= warmup) lateness.push(Math.max(0, performance.now() - target));
        }
        const began = performance.now();
        const response = await fetch(`${base}/run?events=${events}`, { signal: AbortSignal.timeout(25000) });
        await response.arrayBuffer();
        if (!response.ok) {
          failures++;
          if (response.status === 429) overloaded++;
        }
        if (index >= warmup) durations.push(performance.now() - began);
      }
    }),
  );
  durations.sort((a, b) => a - b);
  const quantile = (p) => durations[Math.min(durations.length - 1, Math.ceil(durations.length * p) - 1)];
  console.log(
    JSON.stringify({
      count,
      rate,
      warmup,
      schedulingLagMs: percentiles(lateness),
      parallel,
      events,
      failures,
      overloaded,
      p50: quantile(0.5),
      p95: quantile(0.95),
      p99: quantile(0.99),
      elapsedMs: performance.now() - started - (rate ? (warmup * 1000) / rate : 0),
    }),
  );
}

async function run() {
  const baseline = argument('--baseline', 'rivet-run-outcomes-baseline:e27de8993');
  const candidate = argument('--candidate', 'rivet-run-outcomes-candidate:working');
  const normalRate = Number(argument('--normal-rate', '50'));
  const heavyRate = Number(argument('--heavy-rate', '20'));
  const cases = argument('--cases', '0,1,10').split(',').map(Number);
  const pairCount = Number(argument('--pairs', '3'));
  const measurementCount = Number(argument('--count', '1000'));
  const pressurePairs = Number(argument('--pressure', '3'));
  const includeBursts = argument('--bursts', '1') !== '0';
  const includeOutage = argument('--outage', '0') === '1';
  const sameTargetControl = argument('--same-target-control', '0') === '1';
  assert.ok(cases.length && cases.every((n) => [0, 1, 10].includes(n)));
  assert.ok(Number.isInteger(pairCount) && pairCount >= 1 && pairCount <= 3);
  assert.ok(
    validMeasurement(measurementCount, [normalRate, heavyRate]),
    'Measurement does not fit the existing Docker-command deadline.',
  );
  assert.ok(Number.isInteger(pressurePairs) && pressurePairs >= 0 && pressurePairs <= 3);
  assert.ok(
    !includeOutage || (!includeBursts && !sameTargetControl),
    'Outage requires --bursts=0 and a candidate comparison.',
  );
  const reportPath = argument(
    '--report',
    path.join(root, 'artifacts/workflow-event-run-outcomes/linux-qualification.json'),
  );
  const script = fileURLToPath(import.meta.url);
  const helpers = path.join(root, 'packages/studio-server-api/dist/studio-server-api/src/tests/helpers');
  assert.ok(fs.existsSync(path.join(helpers, 'memory-app-settings.js')), 'Build API test helpers first');
  const prefix = `rivet-outcomes-${randomUUID().slice(0, 8)}`,
    network = `${prefix}-net`,
    db = `${prefix}-db`;
  const containers = [];
  const docker = (...args) =>
    execFileSync('docker', [...(process.platform === 'win32' ? ['--context', 'desktop-linux'] : []), ...args], {
      encoding: 'utf8',
      timeout: dockerCommandTimeoutMs,
      maxBuffer: 32 * 1024 * 1024,
    }).trim();
  const containerLogs = (name) => {
    const log = spawnSync(
      'docker',
      [...(process.platform === 'win32' ? ['--context', 'desktop-linux'] : []), 'logs', '--tail', '80', name],
      { encoding: 'utf8', timeout: 30000, windowsHide: true },
    );
    return String(log.stdout ?? '') + String(log.stderr ?? '');
  };
  const freePort = () =>
    new Promise((resolve, reject) => {
      const server = net.createServer();
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        const port = server.address().port;
        server.close(() => resolve(port));
      });
    });
  const report = {
    startedAt: new Date().toISOString(),
    baseline,
    candidate,
    normalRate,
    heavyRate,
    cases,
    pairCount,
    measurementCount,
    pressurePairs,
    includeBursts,
    includeOutage,
    sameTargetControl,
    images: {},
    envelope:
      'Linux API+workers: 2 CPU / 4 GiB; PostgreSQL: 2 CPU / 1 GiB; separate 1 CPU / 1 GiB Linux load generator',
    pairs: [],
    pressure: [],
    bursts: [],
    stats: {},
  };
  const write = () => {
    fs.mkdirSync(path.dirname(reportPath), { recursive: true });
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');
  };
  const get = (url) => fetch(url, { headers: { connection: 'close' }, signal: AbortSignal.timeout(30000) });
  try {
    write();
    docker('network', 'create', network);
    docker(
      'run',
      '-d',
      '--name',
      db,
      '--network',
      network,
      '--cpus=2',
      '--memory=1g',
      '-e',
      'POSTGRES_HOST_AUTH_METHOD=trust',
      '-e',
      'POSTGRES_DB=outcomes',
      'postgres:16-alpine',
    );
    containers.push(db);
    for (let i = 0; ; i++) {
      try {
        docker('exec', db, 'pg_isready', '-U', 'postgres');
        break;
      } catch {
        assert.ok(i < 60);
        await delay(500);
      }
    }
    const servers = {};
    for (const [role, image] of [
      ['candidate', candidate],
      ['baseline', baseline],
    ]) {
      const name = `${prefix}-${role}`,
        port = await freePort();
      report.images[role] = docker('image', 'inspect', '--format', '{{.Id}}', image);
      docker(
        'run',
        '-d',
        '--name',
        name,
        '--network',
        network,
        '--cpus=2',
        '--memory=4g',
        '-p',
        `127.0.0.1:${port}:8088`,
        '--mount',
        `type=bind,src=${script},target=/app/packages/studio-server-api/qualification.mjs,readonly`,
        '--mount',
        `type=bind,src=${helpers},target=${runtime}/tests/helpers,readonly`,
        '-e',
        `QUALIFICATION_ROLE=${role}`,
        '-e',
        `QUALIFICATION_DATABASE=postgresql://postgres@${db}/outcomes`,
        '--entrypoint',
        'node',
        image,
        '/app/packages/studio-server-api/qualification.mjs',
        'serve',
      );
      containers.push(name);
      const host = `http://127.0.0.1:${port}`;
      for (let i = 0; ; i++) {
        try {
          if ((await get(`${host}/ready`)).ok) break;
        } catch {}
        if (docker('inspect', '--format', '{{.State.Running}}', name) !== 'true' || i >= 120)
          throw new Error(containerLogs(name));
        await delay(500);
      }
      servers[role] = { name, host };
    }
    const request = (
      role,
      events,
      count = measurementCount,
      parallel = 4,
      rate = events >= 10 ? heavyRate : normalRate,
    ) =>
      JSON.parse(
        docker(
          'run',
          '--rm',
          '--network',
          network,
          '--cpus=1',
          '--memory=1g',
          '--mount',
          `type=bind,src=${script},target=/app/packages/studio-server-api/qualification.mjs,readonly`,
          '--entrypoint',
          'node',
          baseline,
          '/app/packages/studio-server-api/qualification.mjs',
          'load',
          `--url=http://${servers[sameTargetControl ? 'baseline' : role].name}:8088`,
          `--events=${events}`,
          `--count=${count}`,
          `--parallel=${parallel}`,
          `--rate=${rate}`,
        ),
      );
    for (let pair = 0; pair < pairCount; pair++)
      for (const events of cases) {
        const row = { pair, events };
        for (const role of pair % 2 ? ['candidate', 'baseline'] : ['baseline', 'candidate'])
          row[role] = request(role, events);
        report.pairs.push(row);
        write();
      }
    for (let pair = 0; pair < pressurePairs; pair++) {
      const before = request('baseline', 0);
      await get(`${servers.candidate.host}/analytics/start`);
      const pressured = request('candidate', 0);
      await get(`${servers.candidate.host}/analytics/stop`);
      report.pressure.push({ pair, baseline: before, candidate: pressured });
      write();
    }
    if (includeBursts) {
      for (const role of ['baseline', 'candidate'])
        report.bursts.push({ role, hundredEvents: request(role, 100, 32, 4, 0), ceiling: request(role, 1, 64, 16, 0) });
      await get(`${servers.candidate.host}/hold-completions`);
      try {
        report.slowCompletions = request('candidate', 1, 32, 4, 0);
        const deadline = Date.now() + 2000;
        for (;;) {
          report.runtimeWhileCompletionBlocked = await (await get(`${servers.candidate.host}/runtime`)).json();
          if (!report.runtimeWhileCompletionBlocked.active) break;
          assert.ok(Date.now() < deadline, 'Workflow release waited for blocked completion SQL');
          await delay(10);
        }
        assert.equal(report.slowCompletions.failures, 0);
      } finally {
        await get(`${servers.candidate.host}/release-completions`);
      }
    }
    for (const role of ['baseline', 'candidate']) {
      const deadline = Date.now() + 30000;
      for (;;) {
        const stats = await (await get(`${servers[role].host}/stats`)).json();
        report.stats[role] = stats;
        if (role === 'baseline' || stats.roots === stats.expectedRoots) break;
        assert.ok(Date.now() < deadline, 'Completion backlog did not drain');
        await delay(100);
      }
    }
    await delay(35000); // Preserve the configured surplus-worker retirement observation window.
    for (const role of ['baseline', 'candidate'])
      report.stats[`${role}Settled`] = await (await get(`${servers[role].host}/stats`)).json();
    if (includeBursts) {
      await get(`${servers.candidate.host}/hold-completions`);
      const finalRequest = request('candidate', 1, 1, 1, 0);
      assert.equal(finalRequest.failures, 0);
      const waitingUntil = Date.now() + 2000;
      for (;;) {
        const state = await (await get(`${servers.candidate.host}/runtime`)).json();
        if (!state.active && state.completions === 1) break;
        assert.ok(Date.now() < waitingUntil, 'The shutdown check did not reach a blocked completion write');
        await delay(10);
      }
      const began = performance.now();
      docker('stop', '--time', '30', servers.candidate.name);
      report.shutdown = {
        elapsedMs: performance.now() - began,
        state: JSON.parse(docker('inspect', '--format', '{{json .State}}', servers.candidate.name)),
      };
      assert.equal(report.shutdown.state.ExitCode, 0);
      assert.equal(report.shutdown.state.OOMKilled, false);
      assert.ok(report.shutdown.elapsedMs < 30000, 'Shutdown exceeded the existing container grace');
      const recorded = Number(
        docker(
          'exec',
          db,
          'psql',
          '-U',
          'postgres',
          '-d',
          'outcomes',
          '-Atc',
          "SELECT count(*) FROM workflow_events WHERE source='qualification-candidate'",
        ),
      );
      assert.equal(recorded, report.stats.candidate.events + 1, 'Shutdown must preserve the acknowledged event');
    }
    if (includeOutage) {
      const host = servers.candidate.host;
      const state = async () => (await get(`${host}/outage-state`)).json();
      const waitFor = async (predicate, message, timeout = 10000) => {
        const deadline = Date.now() + timeout;
        for (;;) {
          const current = await state();
          if (predicate(current)) return current;
          assert.ok(Date.now() < deadline, message);
          await delay(50);
        }
      };
      const invoke = (events) =>
        get(`${host}/run?events=${events}&outage=1`).then(async (response) => ({
          status: response.status,
          body: await response.text(),
        }));
      const begin = () => {
        const pending = invoke(2);
        // The handler is attached immediately even while Docker blocks this driver.
        pending.catch(() => {});
        return pending;
      };
      const restartDatabase = async () => {
        docker('start', db);
        const deadline = Date.now() + 30000;
        for (;;) {
          try {
            docker('exec', db, 'pg_isready', '-U', 'postgres');
            return;
          } catch {
            assert.ok(Date.now() < deadline, 'Test database did not recover.');
            await delay(100);
          }
        }
      };
      const assertRun = (run, recorded) => {
        assert.equal(run.settled, true);
        assert.equal(run.completion.status, 'succeeded');
        assert.deepEqual(
          run.acknowledgements.map((ack) => ack.recorded),
          recorded,
        );
        if (recorded.length) assert.equal(run.recordingCaptured, true);
      };
      const outage = (report.outage = { before: report.stats.candidate });
      write();
      const interrupted = begin();
      await waitFor((s) => s.runs[0]?.acknowledgements[0]?.recorded, 'First outage event was not acknowledged.');
      docker('stop', '--time', '5', db);
      assert.equal(JSON.parse(docker('inspect', '--format', '{{json .State}}', db)).Running, false);
      outage.interrupted = await interrupted;
      assert.equal(outage.interrupted.status, 200);
      await waitFor((s) => s.runs[0]?.settled, 'Interrupted workflow did not release.');
      outage.whileUnavailable = await invoke(1);
      outage.withoutEvents = await invoke(0);
      assert.equal(outage.whileUnavailable.status, 200);
      assert.equal(outage.withoutEvents.status, 200);
      // Keep the real completion retry lifetime and surplus-worker grace unchanged.
      await delay(35000);
      outage.unavailableState = await state();
      assertRun(outage.unavailableState.runs[0], [true, false]);
      assertRun(outage.unavailableState.runs[1], [false]);
      assertRun(outage.unavailableState.runs[2], []);
      assert.equal(outage.unavailableState.active, 0);
      assert.equal(outage.unavailableState.pool.leased, 0);
      assert.equal(outage.unavailableState.pool.acceptedOperations, 0);
      assert.equal(outage.unavailableState.pool.workers, 1);
      assert.equal(outage.unavailableState.writes.active, 0);
      assert.equal(outage.unavailableState.writes.waiting, 0);
      assert.equal(outage.unavailableState.writes.bytes, 0);
      assert.equal(outage.unavailableState.completions, 0);
      write();
      await restartDatabase();
      outage.recovered = await invoke(1);
      assert.equal(outage.recovered.status, 200);
      await waitFor((s) => s.runs[3]?.settled, 'Recovery workflow did not settle.');
      const recoveredDeadline = Date.now() + 30000;
      for (;;) {
        outage.recoveredStats = await (await get(`${host}/stats`)).json();
        if (outage.recoveredStats.roots === outage.before.roots + 1) break;
        assert.ok(Date.now() < recoveredDeadline, 'Recovery completion was not persisted.');
        await delay(100);
      }
      assert.equal(outage.recoveredStats.events, outage.before.events + 2, 'Failed event writes were replayed.');
      assertRun((await state()).runs[3], [true]);
      const atShutdown = begin();
      await waitFor((s) => s.runs[4]?.acknowledgements[0]?.recorded, 'Shutdown event was not acknowledged.');
      docker('stop', '--time', '5', db);
      assert.equal((await atShutdown).status, 200);
      outage.beforeShutdown = await waitFor((s) => s.runs[4]?.settled, 'Shutdown workflow did not settle.');
      assertRun(outage.beforeShutdown.runs[4], [true, false]);
      const shutdownStarted = performance.now();
      docker('stop', '--time', '30', servers.candidate.name);
      outage.shutdown = {
        elapsedMs: performance.now() - shutdownStarted,
        state: JSON.parse(docker('inspect', '--format', '{{json .State}}', servers.candidate.name)),
      };
      assert.equal(outage.shutdown.state.ExitCode, 0);
      assert.equal(outage.shutdown.state.OOMKilled, false);
      assert.ok(outage.shutdown.elapsedMs < 30000);
      await restartDatabase();
      outage.finalEvents = Number(
        docker(
          'exec',
          db,
          'psql',
          '-U',
          'postgres',
          '-d',
          'outcomes',
          '-Atc',
          "SELECT count(*) FROM workflow_events WHERE source='qualification-candidate'",
        ),
      );
      assert.equal(outage.finalEvents, outage.before.events + 3, 'Acknowledged outage events were not retained.');
      outage.passed = true;
      write();
    }
    report.finishedAt = new Date().toISOString();
    report.latencyBreaches = [];
    for (const [kind, rows] of [
      ['normal', report.pairs],
      ['pressure', report.pressure],
    ])
      for (const row of rows)
        for (const [metric, budget] of [
          ['p50', 1],
          ['p95', 3],
          ['p99', 3],
        ]) {
          const delta = row.candidate[metric] - row.baseline[metric];
          if (!withinLatencyBudget(row.baseline[metric], row.candidate[metric], budget, sameTargetControl))
            report.latencyBreaches.push({ kind, pair: row.pair, events: row.events ?? 0, metric, delta, budget });
        }
    report.offeredRateSustained = [...report.pairs, ...report.pressure].every((row) =>
      [row.baseline, row.candidate].every((sample) => sample.schedulingLagMs.p99 <= 1000 / sample.rate),
    );
    report.passed =
      report.offeredRateSustained &&
      !report.latencyBreaches.length &&
      report.pairs.every(({ baseline: b, candidate: c }) => !b.failures && !c.failures) &&
      report.pressure.every(({ baseline: b, candidate: c }) => !b.failures && !c.failures) &&
      (!includeOutage || report.outage?.passed === true) &&
      Object.values(report.stats).every((s) => !s.errors && !s.queryErrors && s.events === s.expectedEvents) &&
      report.bursts.every((s) => !s.hundredEvents.failures && s.ceiling.failures === s.ceiling.overloaded) &&
      report.stats.candidate.roots === report.stats.candidate.expectedRoots;
    write();
    assert.equal(report.passed, true, `Qualification failed; inspect ${reportPath}`);
    console.log(JSON.stringify({ report: reportPath, passed: report.passed }));
  } catch (error) {
    report.failure = error instanceof Error ? error.message : String(error);
    report.containers = {};
    for (const name of containers) {
      try {
        report.containers[name] = JSON.parse(docker('inspect', '--format', '{{json .State}}', name));
        fs.writeFileSync(path.join(path.dirname(reportPath), name + '.log'), containerLogs(name));
      } catch {}
    }
    write();
    throw error;
  } finally {
    for (const name of containers.reverse()) {
      try {
        docker('rm', '-fv', name);
      } catch {}
    }
    try {
      docker('network', 'rm', network);
    } catch {}
  }
}

if (process.argv.includes('--self-test')) {
  assert.equal(validMeasurement(4000, [50, 20]), true);
  assert.equal(validMeasurement(5000, [50, 20]), false);
  assert.equal(validMeasurement(4000, [50, 10]), false);
  assert.equal(withinLatencyBudget(10, 13, 3, false), true);
  assert.equal(withinLatencyBudget(10, 13.001, 3, false), false);
  assert.equal(withinLatencyBudget(10, 6, 3, false), true);
  assert.equal(withinLatencyBudget(10, 6, 3, true), false);
  assert.equal(withinLatencyBudget(10, 14, 3, true), false);
  assert.equal(withinLatencyBudget(10, 7, 3, true), true);
  for (const args of [[], ['--bursts=0', '--same-target-control=1']]) {
    const result = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--outage=1', ...args], {
      encoding: 'utf8',
      timeout: 10000,
      windowsHide: true,
    });
    assert.ifError(result.error);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Outage requires --bursts=0 and a candidate comparison/);
  }
  console.log('Qualification latency-budget and preflight checks passed.');
} else if (process.argv[2] === 'serve') await serve();
else if (process.argv[2] === 'load') await load();
else await run();
