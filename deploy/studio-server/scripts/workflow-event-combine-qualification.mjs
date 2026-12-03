/** Disposable, internal-Docker-network qualification. Never accepts deployment settings or target URLs. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createServer } from 'node:http';
import { randomUUID, createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
const role = process.argv[2],
  root = fileURLToPath(new URL('../../../', import.meta.url));
const withRunOutcomes = process.argv.includes('--with-run-outcomes') || process.env.COMBINE_STUDY_RUN_OUTCOMES === '1';
const compiled = '/app/packages/studio-server-api/dist/studio-server-api/src';
const mod = (name) => import(compiled + '/' + name + '.js');
const database = 'postgresql://postgres@pg/combine_qualification',
  key = 'local-combine-qualification-only';
const storage = {
  storageMode: 'managed',
  databaseMode: 'managed',
  databaseSslMode: 'disable',
  databaseConnectionString: database,
  storageUrl: 'http://objectstore:9000/rivet-fixture',
  objectStorageBucket: 'rivet-fixture',
  objectStorageEndpoint: 'http://objectstore:9000',
  objectStorageRegion: 'us-east-1',
  objectStoragePrefix: 'workflows/',
  objectStorageForcePathStyle: true,
  storageAccessKeyId: 'rivet-history',
  storageAccessKey: 'local-verification-only',
  artifactsHostPath: '',
  updatedAt: null,
  source: 'app-settings',
};
const hash = (s) => createHash('sha256').update(s).digest('hex');
const auth = { 'x-rivet-proxy-auth': hash(key + ':proxy-auth'), cookie: 'rivet_ui_token=' + hash(key + ':ui-session') };
const headers = { 'content-type': 'application/json', ...auth };
const arg = (k) =>
  process.argv
    .find((a) => a.startsWith('--' + k + '='))
    ?.split('=')
    .slice(1)
    .join('=');
const pg = async () => {
  const { Pool } = await import('pg');
  return new Pool({ connectionString: database, max: 2, connectionTimeoutMillis: 1500, statement_timeout: 8000 });
};
async function seed() {
  const { createManagedWorkflowSuiteHarness } = await mod('tests/helpers/managed-workflow-suite-harness');
  const suite = await createManagedWorkflowSuiteHarness(storage);
  await suite.initialize();
  const settings = await mod('workflow-events/settings');
  await settings.writeWorkflowEventSettings(
    { enabled: true },
    settings.workflowEventSettingsRepository.readSync().revision,
  );
  const { graph } = await mod('tests/helpers/workflow-event-qualification');
  for (const n of [0, 1]) {
    const name = 'combine-test-' + n,
      created = await suite.workflowMutations.createWorkflowProjectItem('', name);
    const prev = await suite.workflowStorageBackend.loadHostedProject(created.absolutePath),
      project = graph(n, false);
    const g = project.graphs.main,
      input = g.nodes.find((n) => n.type === 'graphInput');
    input.data.id = 'input';
    input.data.dataType = 'any';
    g.nodes.find((n) => n.type === 'graphOutput').data.dataType = 'any';
    project.metadata.id = suite.rivetNode.loadProjectFromString(prev.contents).metadata.id;
    project.metadata.title = name;
    await suite.workflowStorageBackend.saveHostedProject({
      projectPath: created.absolutePath,
      contents: suite.rivetNode.serializeProject(project),
      datasetsContents: prev.datasetsContents,
    });
    await suite.workflowMutations.publishWorkflowProjectItem(created.relativePath, { endpointName: name });
  }
  const db = await pg();
  try {
    for (let first = 1; first <= 100000; first += 5000)
      await db.query(
        `INSERT INTO workflow_events(event_id,event_name,operation_id,source,project_id,root_project_id,metadata,payload)
  SELECT gen_random_uuid(),CASE WHEN n<=2000 THEN 'combine-a' WHEN n<=5000 THEN 'combine-b' ELSE 'history' END,'sample-'||n,'fixture','history','history',
  jsonb_build_object('rootRunId',n%2000),jsonb_build_object('id',n%2000,'value',CASE WHEN n<=5000 THEN repeat(md5(n::text),24) ELSE 'history' END)
  FROM generate_series($1::int,$2::int)n`,
        [first, first + 4999],
      );
    await db.query('ANALYZE workflow_events');
    if (withRunOutcomes) {
      await db.query(`INSERT INTO workflow_event_run_results(source,root_project_id,root_run_id,result,duration_ms)
       SELECT 'fixture','history',n::text,'successful',12 FROM generate_series(0,99999)n`);
      await db.query('ANALYZE workflow_event_run_results');
    }
  } finally {
    await db.end();
    await suite.cleanupWorkflowSuite();
  }
}
async function serve() {
  const profile = arg('profile');
  assert.ok(['execution', 'control', 'combined'].includes(profile));
  process.env.RIVET_API_PROFILE = profile;
  const { createApiApp } = await mod('app');
  const { HostedExecutionRuntime } = await mod('hosted-execution/runtime');
  const { PostgresAppSettingsBackend } = await mod('app-settings/managed-settings-store');
  const settings = await mod('app-settings/settings-repository');
  const runtime = new HostedExecutionRuntime(profile, 16);
  // Only the controlled admission probe uses this bounded delay after real endpoint admission.
  if (process.argv.includes('--admission-study') && profile === 'execution') {
    const createSession = runtime.sessionFactory;
    runtime.sessionFactory = async (input, options) => {
      const hold = input.inputs?.input?.value?.qualificationHold;
      if (Number.isInteger(hold) && hold >= 0 && hold < 16) {
        await sleep(1800 + hold * 55, undefined, { signal: input.abortSignal });
      }
      return createSession(input, options);
    };
  }
  const app = createApiApp(profile, { executionRuntime: runtime });
  await settings.configureAppSettingsBackendForTests(
    new PostgresAppSettingsBackend({
      poolConfig: { connectionString: database, connectionTimeoutMillis: 1500 },
      encryptionSecret: 'isolated-workflow-fixture',
    }),
  );
  await settings.initializeAppSettingsRepositories();
  await (await mod('routes/workflows/storage-backend')).initializeWorkflowStorage();
  await runtime.prepare();
  const { WorkflowEventStore } = await mod('workflow-events/store');
  const { getPublishedExecutionAdmission } = await mod('published-execution-admission');
  const proto = WorkflowEventStore.prototype,
    append = proto.append;
  let appends = [],
    reads = 0,
    readPeak = 0,
    writePeak = 0,
    settingsPayloadReads = 0,
    sqlCalls = 0,
    analyticsSql = 0,
    analyticsConnections = 0,
    dbConnections = 0;
  const stores = new Set();
  const { Client } = await import('pg'),
    originalQuery = Client.prototype.query,
    originalConnect = Client.prototype.connect;
  Client.prototype.connect = function (...args) {
    dbConnections++;
    if (this.connectionParameters.application_name === 'rivet-workflow-events-read') analyticsConnections++;
    return originalConnect.apply(this, args);
  };
  Client.prototype.query = function (...args) {
    sqlCalls++;
    if (this.connectionParameters.application_name === 'rivet-workflow-events-read') analyticsSql++;
    for (const store of stores) {
      readPeak = Math.max(readPeak, store.reads.active);
      writePeak = Math.max(writePeak, store.writes.active);
    }
    const params = args[1] ?? args[0]?.values;
    if (Array.isArray(params) && params.includes('workflow event combinations')) settingsPayloadReads++;
    return originalQuery.apply(this, args);
  };
  proto.append = async function (...args) {
    stores.add(this);
    const start = performance.now();
    const work = append.apply(this, args);
    writePeak = Math.max(writePeak, this.writes.active);
    try {
      return await work;
    } finally {
      if (appends.length < 5000) appends.push(performance.now() - start);
    }
  };
  for (const method of ['query', 'combine'])
    if (proto[method]) {
      const read = proto[method];
      proto[method] = async function (...args) {
        stores.add(this);
        reads++;
        const running = read.apply(this, args);
        readPeak = Math.max(readPeak, this.reads.active);
        return running;
      };
    }
  const counters = await (
    await mod('resource-monitoring/counters')
  ).createResourceCounterReader({ containerized: true });
  assert.ok(['cgroup-v1', 'cgroup-v2'].includes(counters.source));
  createServer(async (req, res) => {
    const snapshot = {
      rss: process.memoryUsage.rss(),
      pools: runtime.snapshot(),
      admission: getPublishedExecutionAdmission().getSnapshot(),
      cgroup: await counters.read(),
      appends: appends.length ? percentiles(appends) : null,
      reads,
      readPeak,
      writePeak,
      settingsPayloadReads,
      analyticsSql,
      analyticsConnections,
      sqlCalls,
      dbConnections,
    };
    if (req.url === '/reset') {
      appends = [];
      reads = 0;
      readPeak = 0;
      writePeak = 0;
      settingsPayloadReads = 0;
      analyticsSql = 0;
      analyticsConnections = 0;
      sqlCalls = 0;
      dbConnections = 0;
    }
    res.end(JSON.stringify(snapshot));
  }).listen(8081, '0.0.0.0');
  app.listen(8080, '0.0.0.0', () => console.log('Combine qualification profile ready.'));
}
const limits = { p50: 1, p95: 3, p99: 3 };
const percentiles = (a) => {
  const v = [...a].sort((x, y) => x - y);
  const q = (n) => v[Math.ceil((v.length * n) / 100) - 1];
  return { p50: q(50), p95: q(95), p99: q(99) };
};
function largestReport() {
  const from = new Date(Date.now() - 3600000).toISOString(),
    to = new Date(Date.now() + 3600000).toISOString();
  const sources = ['combine-a', 'combine-b'].map((id, i) => ({
    id: 's' + i,
    label: id,
    selector: { kind: 'event', eventName: id },
    keys: [{ kind: 'data', path: ['id'] }],
    fields: [],
    required: i === 0,
    pick: 'latest',
  }));
  const columns = sources.map((s) => ({ alias: s.id, label: s.label, field: { kind: 'data', path: ['value'] } }));
  const outcome = { kind: 'metadata', name: 'runResult' };
  if (withRunOutcomes) {
    sources[0].filter = { field: outcome, operator: 'eq', value: 'successful' };
    columns.push({ alias: 's1', label: 'Duration', field: { kind: 'metadata', name: 'runDurationMs' } });
  }
  return {
    mode: 'combine',
    from,
    to,
    sources,
    match: 'fields',
    columns,
    ...(withRunOutcomes
      ? { filter: { field: { alias: 's1', field: outcome }, operator: 'eq', value: 'successful' } }
      : {}),
  };
}
async function inspect() {
  const pool = await pg(),
    c = await pool.connect(),
    { readCombine } = await mod('workflow-events/combine-read');
  try {
    const observed = {
      query: async (sql, values) => {
        if (/^(SELECT COALESCE|WITH k0|SELECT coalesce\(sum|SELECT 0 AS idx)/i.test(sql)) {
          const explain = (await c.query('EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) ' + sql, values)).rows[0][
            'QUERY PLAN'
          ][0];
          const ops = [];
          function visit(n) {
            ops.push([
              n['Node Type'],
              n['Relation Name'] ?? '',
              n['Actual Rows'],
              n['Actual Loops'],
              n['Temp Written Blocks'],
              n['Rows Removed by Join Filter'] ?? 0,
            ]);
            (n.Plans ?? []).forEach(visit);
          }
          visit(explain.Plan);
          console.log('COMBINE_PLAN', sql.slice(0, 38), JSON.stringify({ ms: explain['Execution Time'], ops }));
          assert.ok(
            !ops.some(
              ([node, table]) =>
                node === 'Seq Scan' && ['workflow_events', 'workflow_event_run_results'].includes(table),
            ),
            'Admitted lookup scanned retained history',
          );
          assert.equal(explain.Plan['Temp Written Blocks'] ?? 0, 0, 'Representative admitted lookups spilled to disk');
        }
        return c.query(sql, values);
      },
    };
    const r = await readCombine(observed, largestReport(), performance.now() + 5000, () => {});
    assert.equal(r.rows.length, 2000);
    if (withRunOutcomes) assert.ok(r.rows.every((row) => row.cells[2]?.[0] === 12));
    for (const [name, random] of [
      ['wide-text', false],
      ['wide-random', true],
    ]) {
      await c.query(
        `INSERT INTO workflow_events(event_id,event_name,operation_id,source,project_id,root_project_id,metadata,payload)
        SELECT gen_random_uuid(),$1,$1||n,'width-fixture','width','width','{}',
        jsonb_build_object('value',CASE WHEN $2::boolean THEN (SELECT string_agg(md5(n::text||'-'||i::text),'') FROM generate_series(1,1920)i) ELSE repeat('x',61440) END) FROM generate_series(1,140)n`,
        [name, random],
      );
      const q = largestReport();
      q.sources[0].selector.eventName = name;
      await assert.rejects(
        readCombine(observed, q, performance.now() + 5000, () => {}),
        /8 MiB/,
      );
      await c.query('ROLLBACK');
    }
    await c.query("DELETE FROM workflow_events WHERE source='width-fixture'");
    console.log('Qualified scope and byte rejection. Inspector process peak RSS KiB', process.resourceUsage().maxRSS);
  } finally {
    c.release(true);
    await pool.end();
  }
}
// Operators receive and parse the full reports on a different client from endpoint timing.
async function analyticsLoad() {
  const target = arg('host');
  assert.ok(['reader', 'overlap'].includes(target));
  let active;
  createServer(async (req, res) => {
    try {
      if (['/start', '/ordinary'].includes(req.url) && !active) {
        const ordinary = req.url === '/ordinary';
        const state = { stop: false, n: 0, ms: 0, error: null, finished: null };
        const q = largestReport(),
          payload = JSON.stringify(
            ordinary ? { mode: 'events', from: q.from, to: q.to, eventName: 'combine-a', limit: 50 } : q,
          );
        active = state;
        state.finished = (async () => {
          try {
            while (!state.stop) {
              const start = performance.now();
              const r = await fetch('http://' + target + ':8080/api/workflow-events/query', {
                method: 'POST',
                headers,
                body: payload,
                signal: AbortSignal.timeout(8000),
              });
              assert.equal(r.status, 200);
              assert.equal((await r.json()).rows.length, ordinary ? 50 : 2000);
              state.n++;
              state.ms += performance.now() - start;
            }
          } catch (e) {
            state.error = String(e);
          }
        })();
        res.end('{}');
      } else if (req.url === '/stop' && active) {
        const state = active;
        state.stop = true;
        await state.finished;
        active = null;
        if (state.error) throw new Error(state.error);
        res.end(JSON.stringify({ n: state.n, ms: state.ms }));
      } else {
        res.writeHead(409);
        res.end('{}');
      }
    } catch (e) {
      res.writeHead(500);
      res.end(JSON.stringify({ error: String(e) }));
    }
  }).listen(8090, '0.0.0.0', () => console.log('Analytics client ready.'));
}
async function drive() {
  const small = process.argv.includes('--screen'),
    samples = small ? 60 : 500,
    rate = 15;
  const db = await pg(),
    report = { samples, rate, screen: small, blocks: [], gates: [], problems: [] };
  const post = (url, q, operator = false) =>
    fetch(url, {
      method: 'POST',
      headers: operator ? headers : { 'content-type': 'application/json', authorization: 'Bearer ' + key },
      body: JSON.stringify(q),
      signal: AbortSignal.timeout(8000),
    });
  const combine = largestReport(),
    { from, to } = combine;
  const stats = async () => {
    const row = (
      await db.query(
        `SELECT (SELECT count(*)::int FROM workflow_events WHERE event_name='qualification-event') AS events,(SELECT count(*)::int FROM workflow_event_run_results WHERE source='published-endpoint') AS completions`,
      )
    ).rows[0];
    return row;
  };
  async function call(target, n) {
    const began = performance.now();
    const r = await post('http://' + target + ':8080/workflows/combine-test-' + n, { v: 42 });
    const v = await r.json();
    assert.equal(r.status, 200, JSON.stringify(v));
    if (n)
      assert.deepEqual(
        v.output,
        { type: 'boolean', value: true },
        'Record event did not acknowledge the write: ' + JSON.stringify(v),
      );
    else assert.equal(v.v, 42, JSON.stringify(v));
    return performance.now() - began;
  }
  async function analytic(host, query, expected) {
    const r = await post('http://' + host + ':8080/api/workflow-events/query', query, true);
    const body = await r.json();
    assert.equal(r.status, expected, JSON.stringify(body).slice(0, 300));
    return body;
  }
  const observations = async (route) =>
    Object.fromEntries(
      await Promise.all(
        ['base', 'twin', 'candidate', 'reader', 'overlap'].map(async (name) => [
          name,
          await (await fetch('http://' + name + ':8081/' + route, { signal: AbortSignal.timeout(2000) })).json(),
        ]),
      ),
    );
  const dbStats = async () =>
    (
      await db.query(`SELECT temp_bytes::text,blks_read::text,blks_hit::text,
 COALESCE(pg_read_file('/sys/fs/cgroup/cpu.stat',0,2048,true),pg_read_file('/sys/fs/cgroup/cpuacct/cpuacct.usage',0,256,true)) AS cpu,
 COALESCE(pg_read_file('/sys/fs/cgroup/memory.peak',0,256,true),pg_read_file('/sys/fs/cgroup/memory/memory.max_usage_in_bytes',0,256,true)) AS peak_memory
 FROM pg_stat_database WHERE datname=current_database()`)
    ).rows[0];
  const conditions = ['baseline', 'control', 'candidate', 'pressure'];
  const study = process.argv.includes('--admission-study');
  const operators = async (action) =>
    Promise.all(
      ['reader', 'overlap'].map(async (host) => {
        const r = await fetch('http://load-' + host + ':8090/' + action, {
          method: 'POST',
          signal: AbortSignal.timeout(10000),
        });
        assert.equal(r.status, 200, host + ' ' + action);
        return r.json();
      }),
    );
  async function admissionProbe(target, withReports) {
    const state = async () =>
      (
        await (
          await fetch('http://' + target + ':8081/read', {
            signal: AbortSignal.timeout(2000),
          })
        ).json()
      ).admission;
    const waitFor = async (n) => {
      const until = performance.now() + 1400;
      do {
        const s = await state();
        assert.equal(s.maxActiveRuns, 16);
        if (s.activeRuns === n) return;
        await sleep(10);
      } while (performance.now() < until);
      throw Error('Did not observe ' + n + ' admitted runs on ' + target);
    };
    const pending = [];
    let heldError;
    const hold = (i) =>
      pending.push(
        post('http://' + target + ':8080/workflows/combine-test-0', { qualificationHold: i })
          .then(async (r) => {
            assert.equal(r.status, 200);
            assert.equal((await r.json()).qualificationHold, i);
          })
          .catch((error) => {
            heldError ??= error;
          }),
      );
    let reads = [];
    if (withReports) await operators('start');
    try {
      for (let i = 0; i < 15; i++) hold(i);
      await waitFor(15);
      await call(target, 1); // A real acknowledged event write still takes the last free slot.
      hold(15);
      await waitFor(16);
      const r = await post('http://' + target + ':8080/workflows/combine-test-1', { v: 42 });
      assert.equal(r.status, 429);
      assert.equal((await r.json()).error.code, 'execution_capacity_exceeded');
      assert.ok(Number(r.headers.get('retry-after')) > 0);
      await Promise.all(pending);
      if (heldError) throw heldError;
      await waitFor(0);
      await call(target, 1); // Fresh request. The rejected invocation is never replayed.
    } finally {
      await Promise.allSettled(pending);
      if (withReports) reads = await operators('stop');
    }
    if (withReports) assert.ok(reads.every((r) => r.n > 0));
    return { target, withReports, admitted: 16, rejectedAt: 17, settled: true, reads };
  }
  async function block(kind, n, count) {
    const snapshots = [];
    async function observe(stamp) {
      const dbWait = (
        await db.query(
          "SELECT application_name,state,wait_event_type,wait_event,count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND state<>'idle' GROUP BY 1,2,3,4",
        )
      ).rows;
      const data = await (await fetch('http://' + target + ':8081/read', { signal: AbortSignal.timeout(2000) })).json();
      return { stamp, dbWait, admission: data.admission, pools: data.pools, db: await dbStats() };
    }
    let active = 0,
      peak = 0,
      firstError,
      onRejection,
      failures = 0,
      sampling;

    const target =
      kind === 'baseline' || kind === 'baselinePressure' ? 'base' : kind === 'control' ? 'twin' : 'candidate';
    // Each target was idle while the previous target ran. Rewarm symmetrically at the study rate.
    for (let i = 0; i < 30; i++) {
      await call(target, n);
      await sleep(1000 / rate);
    }
    await sleep(300);
    await observations('reset');
    const dbBefore = await dbStats(),
      before = await stats(),
      pressure = ['pressure', 'baselinePressure', 'ordinary'].includes(kind);
    let reads = [],
      problem;
    if (pressure) await operators(kind === 'ordinary' ? 'ordinary' : 'start');
    let checkpoint, checkpointMs, checkpointError;
    const latencies = [],
      pending = [],
      began = performance.now();
    let elapsed;
    try {
      for (let i = 0; i < count; i++) {
        const delay = began + (i * 1000) / rate - performance.now();
        if (delay > 0) await sleep(delay);
        if (problem) throw problem;
        if (i > 0 && -delay > (2 * 1000) / rate)
          throw new Error('Load-generator missed its schedule; refusing a catch-up burst.');
        if (study && i === Math.floor(count / 2)) {
          // Exercise the checkpoint observed near the original rejection in every comparison arm.
          const start = performance.now();
          checkpoint = db
            .query('CHECKPOINT')
            .then(() => {
              checkpointMs = performance.now() - start;
            })
            .catch((error) => {
              checkpointError = error;
            });
        }
        peak = Math.max(peak, ++active);
        if (active >= 3 && snapshots.length < 2 && !sampling) {
          sampling = observe('concurrent requests ' + active)
            .then((s) => snapshots.push(s))
            .catch((e) => snapshots.push({ samplingError: String(e) }))
            .finally(() => {
              sampling = null;
            });
        }
        pending.push(
          call(target, n)
            .then((ms) => latencies.push(ms))
            .catch((e) => {
              if (e.actual !== 429 || e.expected !== 200) {
                problem = e;
                return;
              }
              if (!failures)
                onRejection = observe('HTTP 429')
                  .then((s) => snapshots.push(s))
                  .catch((e) => snapshots.push({ samplingError: String(e) }));
              failures++;
              firstError ??= String(e);
              if (failures > count / 20) problem = e;
            })
            .finally(() => {
              active--;
            }),
        );
      }
      await Promise.all(pending);
      elapsed = performance.now() - began;
    } finally {
      await Promise.allSettled(pending);
      if (pressure) reads = await operators('stop');
      await Promise.all([sampling, onRejection, checkpoint]);
    }
    if (problem) throw problem;
    if (study) {
      if (checkpointError) throw checkpointError;
      assert.ok(checkpointMs > 0, 'Checkpoint did not complete.');
    }
    assert.equal(latencies.length + failures, count);
    if (pressure)
      assert.ok(
        reads.every((r) => r.n > 0 && r.ms >= elapsed * 0.8),
        'Insufficient successful Combine load',
      );
    const end = Date.now() + 8000;
    let after;
    do {
      after = await stats();
      if (after.completions - before.completions === n * latencies.length) break;
      await sleep(50);
    } while (Date.now() < end);
    assert.equal(after.events - before.events, n * latencies.length);
    assert.equal(after.completions - before.completions, n * latencies.length);
    const resources = await observations('read');
    assert.equal(resources[target].reads, 0);
    assert.equal(resources[target].settingsPayloadReads, 0);
    assert.equal(resources[target].analyticsSql, 0);
    assert.equal(resources[target].analyticsConnections, 0);
    assert.ok((count * 1000) / elapsed >= rate * 0.97, 'Offered throughput was not sustained.');
    return {
      kind,
      eventsPerRun: n,
      resources,
      failures,
      firstError,
      peak,
      snapshots,
      dbBefore,
      dbAfter: await dbStats(),
      elapsed,
      throughput: (count * 1000) / elapsed,
      latency: percentiles(latencies),
      reads,
      checkpointMs,
      receipts: n * latencies.length,
      ...after,
    };
  }
  try {
    assert.equal((await fetch('http://reader:8080/api/workflow-events/capabilities')).status, 403);
    if (process.argv.includes('--combined-smoke')) {
      const smoke = await analytic('joint', combine, 200);
      assert.equal(smoke.rows.length, 2000);
      await call('joint', 0);
      await call('joint', 1);
      console.error('Combined-profile endpoint, receipt and explorer smoke passed.');
      return;
    }
    const cap = await (await fetch('http://reader:8080/api/workflow-events/capabilities', { headers: auth })).json();
    assert.equal(cap.canCombine, true);
    for (const host of ['base', 'twin', 'candidate']) {
      for (const n of [0, 1]) for (let i = 0; i < 10; i++) await call(host, n);
    }
    await sleep(300);
    const rejected = structuredClone(combine);
    rejected.sources[0].selector.eventName = 'history';
    const invalid = await analytic('reader', rejected, 400);
    assert.match(JSON.stringify(invalid), /candidate/);
    await analytic('reader', { mode: 'events', from, to, eventName: 'combine-a', limit: 50 }, 200);
    const defs = 'http://reader:8080/api/app-settings/workflow-event-combinations';
    const previous = await fetch(defs, { headers: auth });
    assert.equal(previous.status, 200);
    const saved = await fetch(defs, {
      method: 'PUT',
      headers: { ...headers, 'if-match': previous.headers.get('etag') },
      body: JSON.stringify({ queries: [{ id: randomUUID(), name: 'Local qualification', definition: combine }] }),
    });
    assert.equal(saved.status, 200);
    for (const [host, r] of Object.entries(await observations('read')))
      if (['base', 'twin', 'candidate'].includes(host))
        assert.equal(r.settingsPayloadReads, 0, 'Execution loaded saved definitions');
    const smoke = await analytic('reader', combine, 200);
    assert.equal(smoke.rows.length, 2000);
    if (study) {
      report.study = 'endpoint admission during reporting';
      // Flush the bulk fixture before comparison. Each measured arm then checkpoints its own traffic.
      const flushing = performance.now();
      await db.query('CHECKPOINT');
      report.setupCheckpointMs = performance.now() - flushing;
      // Same writer and rate in all four arms. Checkpoint pressure is paired, never run on a deployment.
      for (const kind of ['baseline', 'pressure', 'candidate', 'baselinePressure']) {
        const b = await block(kind, 1, 1000);
        report.blocks.push(b);
        console.error('Admission study', kind, 'errors', b.failures, 'peak', b.peak, 'checkpoint ms', b.checkpointMs);
      }
      report.admissionProbes = [await admissionProbe('base', false), await admissionProbe('candidate', true)];
      report.passed = report.blocks.every((b) => b.failures === 0);
      return;
    }
    // Ordinary reads provide a load reference and never qualify the new read path.
    report.ordinary = await block('ordinary', 1, small ? 60 : 150);
    report.baselineUnderPressure = await block('baselinePressure', 1, small ? 60 : 500);
    for (let pair = 1; pair <= (small ? 1 : 3); pair++) {
      for (const n of [0, 1]) {
        const batch = {};
        for (const kind of pair % 2 ? conditions : [...conditions].reverse()) {
          const result = await block(kind, n, samples);
          report.blocks.push({ ...result, pair });
          batch[kind] = result;
          console.error('Block', pair, n, kind, JSON.stringify(result.latency));
        }
        const gate = { pair, n, pass: Object.values(batch).every((b) => b.failures === 0), deltas: {} };
        for (const kind of ['control', 'candidate', 'pressure']) {
          const diff = Object.fromEntries(
            Object.keys(limits).map((k) => [k, batch[kind].latency[k] - batch.baseline.latency[k]]),
          );
          gate.deltas[kind] = diff;
          if (Object.keys(limits).some((k) => (kind === 'control' ? Math.abs(diff[k]) : diff[k]) > limits[k]))
            gate.pass = false;
        }
        gate.pressureVersusNewIdle = Object.fromEntries(
          Object.keys(limits).map((k) => [k, batch.pressure.latency[k] - batch.candidate.latency[k]]),
        );
        report.gates.push(gate);
      }
    }
    report.passed =
      !small &&
      !report.ordinary.failures &&
      !report.baselineUnderPressure.failures &&
      report.gates.every((g) => g.pass);
  } catch (e) {
    report.problems.push(String(e));
    report.passed = false;
    throw e;
  } finally {
    await db.end();
    console.log('COMBINE_REPORT ' + JSON.stringify(report));
  }
}
async function orchestrate() {
  const small = process.argv.includes('--screen'),
    study = process.argv.includes('--admission-study'),
    baseline = arg('baseline'),
    candidate = arg('candidate');
  assert.ok(baseline && candidate && baseline !== candidate, 'Pass two local API image IDs or tags.');
  const dir = path.join(root, 'artifacts', 'combine-qualification');
  fs.mkdirSync(dir, { recursive: true });
  const id = 'rivet-combine-' + randomUUID().slice(0, 12),
    owned = [],
    script = fileURLToPath(import.meta.url),
    helpers = path.join(root, 'packages', 'studio-server-api', 'dist', 'studio-server-api', 'src', 'tests');
  assert.ok(
    fs.existsSync(path.join(helpers, 'helpers', 'managed-workflow-suite-harness.js')),
    'Build local API fixtures first.',
  );
  const docker = (...args) =>
    execFileSync('docker', args, { timeout: 120000, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }).trim();
  const images = {
    baseline: docker('image', 'inspect', '--format', '{{.Id}}', baseline),
    candidate: docker('image', 'inspect', '--format', '{{.Id}}', candidate),
  };
  const start = (name, args) => {
    owned.push(id + '-' + name);
    return docker(
      'run',
      '-d',
      '--name',
      id + '-' + name,
      '--label',
      'rivet.dev/test=combine',
      '--network',
      id,
      '--network-alias',
      name,
      ...args,
    );
  };
  const mounts = [
    '-e',
    'COMBINE_STUDY_RUN_OUTCOMES=' + (withRunOutcomes ? '1' : '0'),
    '-v',
    script + ':/app/packages/studio-server-api/qualify-combine.mjs:ro',
    '--entrypoint',
    'node',
  ];
  const baseEnv = [
    '-e',
    'RIVET_KEY=' + key,
    '-e',
    'RIVET_SERVER_UI_AUTH_MODE=key',
    '-e',
    'RIVET_RUNTIME_LIBRARIES_ROOT=/data/runtime-libraries',
    '-e',
    'RIVET_PUBLISHED_EXECUTION_ADMISSION_MODE=enforce',
    '-e',
    'RIVET_PUBLISHED_EXECUTION_MAX_ACTIVE_RUNS=16',
    '-e',
    'RIVET_MANAGED_MAINTENANCE_ENABLED=false',
  ];
  const run = ['/app/packages/studio-server-api/qualify-combine.mjs'];
  const measure = async (name, limit) => {
    const until = Date.now() + limit;
    while (Date.now() < until) {
      const state = docker('inspect', '--format', '{{.State.Status}} {{.State.ExitCode}}', id + '-' + name);
      if (state.startsWith('exited ')) {
        const log = docker('logs', id + '-' + name);
        if (state !== 'exited 0' && !(name === 'driver' && log.includes('COMBINE_REPORT ')))
          throw Error(name + ' failed: ' + log.slice(-1800));
        return log;
      }
      await sleep(1000);
    }
    throw Error(name + ' deadline expired');
  };
  assert.ok(!(study && small), 'Choose one qualification mode.');
  const reportFile = path.join(
    dir,
    'linux-' +
      (study ? 'admission-study' : small ? 'screen' : 'qualification') +
      (withRunOutcomes ? '-run-outcomes' : '') +
      '.json',
  );
  try {
    docker('network', 'create', '--internal', id);
    start('pg', [
      '--cpus=2',
      '--memory=1g',
      '--memory-swap=1g',
      '-e',
      'POSTGRES_DB=combine_qualification',
      '-e',
      'POSTGRES_HOST_AUTH_METHOD=trust',
      'postgres:16-alpine',
    ]);
    start('objectstore', [
      '--cpus=1',
      '--memory=512m',
      '-e',
      'MINIO_ROOT_USER=rivet-history',
      '-e',
      'MINIO_ROOT_PASSWORD=local-verification-only',
      'alpine/minio:RELEASE.2025-10-15T17-29-55Z@sha256:cf23643a6cf9ce159c57643ceb88279e431262282428c9e0bf3a7ef1a97e84b4',
      'server',
      '/tmp/minio',
    ]);
    start('seed', [
      ...mounts,
      ...baseEnv,
      '-v',
      helpers + ':' + compiled + '/tests:ro',
      images.baseline,
      ...run,
      'seed',
    ]);
    await measure('seed', 90000);
    start('plan', [...mounts, images.candidate, ...run, 'inspect']);
    console.log(await measure('plan', 30000));
    if (process.argv.includes('--diagnose')) return;
    for (const [alias, profile, img] of [
      ['joint', 'combined', images.candidate],
      ['base', 'execution', images.baseline],
      ['twin', 'execution', images.baseline],
      ['candidate', 'execution', images.candidate],
      ['reader', 'control', images.candidate],
      ['overlap', 'control', images.candidate],
    ]) {
      start(alias, [
        profile === 'control' ? '--cpus=0.5' : '--cpus=2',
        profile === 'control' ? '--memory=1g' : '--memory=4g',
        profile === 'control' ? '--memory-swap=1g' : '--memory-swap=4g',
        '--pids-limit=512',
        ...mounts,
        ...baseEnv,
        '-e',
        'RIVET_API_PROFILE=' + profile,
        img,
        ...run,
        'serve',
        '--profile=' + profile,
        ...(study ? ['--admission-study'] : []),
      ]);
    }
    for (const name of ['joint', 'base', 'twin', 'candidate', 'reader', 'overlap']) {
      const until = Date.now() + 90000;
      while (!docker('logs', id + '-' + name).includes('profile ready.')) {
        if (docker('inspect', '--format', '{{.State.Running}}', id + '-' + name) !== 'true' || Date.now() > until)
          throw Error(name + ' did not become ready.');
        await sleep(1000);
      }
    }
    start('jointcheck', [...mounts, images.candidate, ...run, 'drive', '--combined-smoke']);
    await measure('jointcheck', 30000);
    docker('stop', '-t', '3', id + '-joint');
    for (const host of ['reader', 'overlap'])
      start('load-' + host, [
        '--cpus=1',
        '--memory=512m',
        ...mounts,
        images.candidate,
        ...run,
        'analytics',
        '--host=' + host,
      ]);
    start('driver', [
      '--cpus=2',
      '--memory=2g',
      ...mounts,
      images.candidate,
      ...run,
      'drive',
      ...(small ? ['--screen'] : []),
      ...(study ? ['--admission-study'] : []),
    ]);
    const log = await measure('driver', small ? 180000 : 1500000);
    const report = JSON.parse(
      log
        .split('\n')
        .find((x) => x.startsWith('COMBINE_REPORT '))
        .slice(15),
    );
    if (fs.existsSync(reportFile)) fs.copyFileSync(reportFile, path.join(dir, id + '-previous-report.json'));
    fs.writeFileSync(
      reportFile,
      JSON.stringify(
        {
          images,
          envelope: {
            execution: '2 CPU / 4 GiB',
            control: '0.5 CPU / 1 GiB',
            postgres: '2 CPU / 1 GiB',
            overlappingReaders: 2,
          },
          ...report,
        },
        null,
        2,
      ) + '\n',
    );
    console.log(reportFile, report.passed);
    if ((!small && !report.passed) || report.problems.length) process.exitCode = 1;
  } finally {
    for (const name of owned) {
      try {
        fs.writeFileSync(path.join(dir, name + '.log'), docker('logs', name));
      } catch {}
    }
    for (const name of owned.reverse()) docker('rm', '-f', '-v', name);
    docker('network', 'rm', id);
  }
}
if (role === 'seed') await seed();
else if (role === 'inspect') await inspect();
else if (role === 'analytics') await analyticsLoad();
else if (role === 'serve') await serve();
else if (role === 'drive') await drive();
else await orchestrate();
