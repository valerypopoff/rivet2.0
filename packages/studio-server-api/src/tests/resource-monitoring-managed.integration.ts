import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { Pool } from 'pg';
import { allocateDistinctTestPorts } from './helpers/http-server-harness.js';
import {
  migrateManagedWorkflowSchema,
  verifyManagedWorkflowSchema,
} from '../routes/workflows/managed/schema-migrations.js';
import { ResourceMonitoringStore } from '../resource-monitoring/store.js';
import { validateResourceReport } from '../resource-monitoring/service.js';
import { summarizeResourceSamples } from '../resource-monitoring/history.js';
import type { ResourceReport } from '@valerypopoff/rivet-studio-server-shared/resource-monitoring-types.js';

const docker = (...args: string[]) =>
  execFileSync('docker', [...(process.platform === 'win32' ? ['--context', 'desktop-linux'] : []), ...args], {
    encoding: 'utf8',
    timeout: 120000,
  }).trim();
const name = `rivet-resource-${randomUUID()}`;
const [port] = await allocateDistinctTestPorts(1);
const measure = process.argv.includes('--measure');
const measuredWorkers = Number(
  process.argv.find((arg) => arg.startsWith('--workers='))?.slice('--workers='.length) ?? 2,
);
let pool: Pool | undefined;
try {
  docker(
    'run',
    '-d',
    '--name',
    name,
    '--label',
    'rivet.dev/test=resource-monitoring',
    ...(measure ? ['--cpus=2', '--memory=1g'] : []),
    '-p',
    `127.0.0.1:${port}:5432`,
    '-e',
    'POSTGRES_HOST_AUTH_METHOD=trust',
    '-e',
    'POSTGRES_DB=rivet_resources',
    'postgres:16-alpine',
  );
  pool = new Pool({
    connectionString: `postgresql://postgres@127.0.0.1:${port}/rivet_resources`,
    connectionTimeoutMillis: 1000,
    max: 2,
  });
  pool.on('error', () => {});
  const readinessDeadline = Date.now() + 45000;
  for (;;) {
    try {
      await pool.query('SELECT 1');
      break;
    } catch (error) {
      if (Date.now() >= readinessDeadline) throw error;
      await delay(100);
    }
  }
  await migrateManagedWorkflowSchema(pool);
  await verifyManagedWorkflowSchema(pool);
  // Put observations on both sides of a long-history chunk boundary.
  const minute = Math.floor(Date.now() / (6 * 3600000)) * 6 * 3600000,
    now = minute + 25000;
  const make = (id: string, values: number[]): ResourceReport => ({
    identity: { installation: 'test/rivet', incarnation: id, name: id, source: 'cgroup-v2', role: 'execution' },
    allocation: {
      cpuRequestMillicores: 2000,
      memoryRequestBytes: 4 * 1024 ** 3,
      cpuLimitMillicores: null,
      memoryLimitBytes: null,
    },
    droppedSamples: 0,
    buckets: [
      {
        at: minute,
        revision: 3,
        samples: values.map((cpu, i) => ({
          at: minute + 1000 + i * 5000,
          durationMs: 5000,
          cpuMillicores: cpu,
          memoryBytes: cpu * 1024,
          workingSetBytes: cpu * 512,
          lifetimeMemoryPeakBytes: 3000 * 1024,
          activeRuns: 1,
          runLimit: 32,
        })),
      },
    ],
  });
  const a = make('a', [100, 1000, 100]),
    b = make('b', [1000, 100, 100]);
  validateResourceReport(a, 'test/rivet', now);
  const store = new ResourceMonitoringStore(pool, 'test/rivet');
  await store.write([a, b]);
  await store.write([a, b]);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM resource_monitoring_minutes')).rows[0].n, 2);
  const history = await store.history('1h', now);
  assert.equal(history.instances.length, 2);
  assert.equal(history.instances[0]!.cpu.average, 400);
  assert.equal(history.pools[0]!.cpu.peak, 1100, 'Independent maxima must not be summed');
  assert.equal(history.instances[0]!.cpu.peak, 1000);
  const restored = await new ResourceMonitoringStore(pool, 'test/rivet').history('1h', now);
  assert.deepEqual(restored, history);
  assert.equal((await new ResourceMonitoringStore(pool, 'foreign/rivet').history('7d', now)).instances.length, 0);
  const newer = make('a', [50, 50, 50]);
  newer.buckets[0]!.revision = 4;
  await store.write([newer]);
  await store.write([a]);
  assert.equal((await store.history('1h', now)).instances.find((i) => i.identity.incarnation === 'a')!.cpu.average, 50);
  const archived = make('archived', [100, 300, 200]);
  archived.identity.role = 'control';
  archived.buckets[0]!.at -= 120000;
  for (const sample of archived.buckets[0]!.samples) sample.at -= 120000;
  archived.buckets[0]!.samples[0]!.durationMs = 0;
  archived.buckets[0]!.samples[0]!.cpuMillicores = null;
  archived.buckets[0]!.samples[0]!.memoryBytes = 10_000_000;
  await store.write([archived]);
  const prior = make('a', [200, 200, 200]);
  prior.buckets[0]!.at -= 120000;
  for (const sample of prior.buckets[0]!.samples) sample.at -= 120000;
  await store.write([prior]);
  const archivedHistory = await store.history('1h', now);
  const summarized = archivedHistory.instances.find((i) => i.identity.incarnation === 'archived')!;
  assert.equal(summarized.memory.peak, 10_000_000, 'An initial gauge can be a peak without known time coverage');
  const controlTotal = archivedHistory.pools.find((p) => p.role === 'control' && p.scope === 'container')!;
  const mixedInterval = controlTotal.points.find((p) => p.at === minute - 120000)!;
  assert.equal(mixedInterval.complete, false, 'The interval includes an incomplete initial observation');
  assert.equal(mixedInterval.cpuMillicores, 250, 'Valid complete-slot averages must survive partial coverage');
  assert.equal(mixedInterval.memoryBytes, 250 * 1024);
  assert.equal(controlTotal.cpu.average, summarized.cpu.average, 'One-session totals can match individual statistics');
  assert.equal(controlTotal.memory.average, summarized.memory.average);
  const weekly = await store.history('7d', now);
  for (const instance of archivedHistory.instances) {
    const weeklyInstance = weekly.instances.find(
      (item) => item.identity.incarnation === instance.identity.incarnation,
    )!;
    for (const field of ['cpu', 'memory', 'workingSet'] as const)
      assert.deepEqual(weeklyInstance[field], instance[field]);
    assert.deepEqual(weeklyInstance.latest, instance.latest);
    assert.deepEqual(
      weeklyInstance.points.filter((point) => point.memoryBytes !== null).map((point) => point.memoryBytes),
      instance.points.filter((point) => point.memoryBytes !== null).map((point) => point.memoryBytes),
    );
  }
  for (const total of archivedHistory.pools) {
    const weeklyTotal = weekly.pools.find((item) => item.scope === total.scope && item.role === total.role)!;
    assert.deepEqual(weeklyTotal.cpu, total.cpu);
    assert.deepEqual(weeklyTotal.memory, total.memory);
    assert.deepEqual(weeklyTotal.latest, total.latest);
    assert.deepEqual(
      weeklyTotal.points.filter((point) => point.memoryBytes !== null).map((point) => point.memoryBytes),
      total.points.filter((point) => point.memoryBytes !== null).map((point) => point.memoryBytes),
    );
  }
  const invalidOnly = make('invalid-only', [999]);
  invalidOnly.identity.installation = 'test/invalid-only';
  invalidOnly.buckets[0]!.samples[0]!.durationMs = 0;
  invalidOnly.buckets[0]!.samples[0]!.cpuMillicores = null;
  const invalidStore = new ResourceMonitoringStore(pool, invalidOnly.identity.installation);
  await invalidStore.write([invalidOnly]);
  const invalidHistory = await invalidStore.history('1h', now);
  assert.ok(invalidHistory.pools[0]!.points.every((p) => p.cpuMillicores === null && p.memoryBytes === null));
  await pool.query("UPDATE resource_monitoring_minutes SET summary='{}' WHERE incarnation='archived'");
  const fromSamples = (await store.history('1h', now)).instances.find((i) => i.identity.incarnation === 'archived')!;
  for (const field of ['cpu', 'memory', 'workingSet'] as const) {
    assert.equal(summarized[field].average, fromSamples[field].average);
    assert.equal(summarized[field].coverageMs, fromSamples[field].coverageMs);
    assert.equal(summarized[field].peak, fromSamples[field].peak);
    assert.ok(Math.abs(summarized[field].p95! - fromSamples[field].p95!) < 0.000001);
  }
  const outdated = now - 8 * 86400000;
  await pool.query(
    `INSERT INTO resource_monitoring_minutes(installation,incarnation,bucket_at,revision,samples)
    SELECT 'test/rivet','expired', $1::bigint-n*60000,1,'[]' FROM generate_series(1,600) n`,
    [outdated],
  );
  await store.cleanup(now);
  assert.equal(
    (await pool.query("SELECT count(*)::int AS n FROM resource_monitoring_minutes WHERE incarnation='expired'")).rows[0]
      .n,
    100,
  );
  await store.cleanup(now);
  assert.equal(
    (await pool.query("SELECT count(*)::int AS n FROM resource_monitoring_minutes WHERE incarnation='expired'")).rows[0]
      .n,
    0,
  );
  const blocker = await pool.connect();
  let blockedWrite: Promise<unknown> | undefined;
  try {
    await blocker.query('BEGIN; LOCK resource_monitoring_instances IN ACCESS EXCLUSIVE MODE');
    blockedWrite = store.write([newer]).then(
      () => null,
      (error: { code?: string }) => error,
    );
    const result = await Promise.race([blockedWrite, delay(4500).then(() => null)]);
    assert.ok(
      result && ['55P03', '57014'].includes((result as { code?: string }).code ?? ''),
      'Contended telemetry writes must hit their server-side deadline',
    );
    assert.equal((await pool.query('SELECT 1 AS ready')).rows[0].ready, 1);
  } finally {
    await blocker.query('ROLLBACK');
    blocker.release();
    await blockedWrite;
  }
  await store.write([newer]);
  const snapshotPool = new Pool({
    connectionString: `postgresql://postgres@127.0.0.1:${port}/rivet_resources`,
    connectionTimeoutMillis: 1000,
    max: 1,
  });
  let changedDuringRead = false;
  snapshotPool.on('connect', (client) => {
    const query = client.query;
    client.query = function (this: typeof client, ...args: unknown[]) {
      const result = Reflect.apply(query, this, args);
      const text = (args[0] as { text?: string })?.text;
      if (!changedDuringRead && text?.startsWith('WITH selected AS MATERIALIZED')) {
        changedDuringRead = true;
        return (result as Promise<unknown>).then(async (rows) => {
          const changed = make('b', [900, 900, 900]);
          changed.buckets[0]!.revision = 5;
          await store.write([changed]);
          return rows;
        });
      }
      return result;
    } as typeof query;
  });
  try {
    const snapshot = await new ResourceMonitoringStore(snapshotPool, 'test/rivet').history('7d', now);
    assert.equal(changedDuringRead, true, 'The concurrent write must commit between history batches');
    assert.equal(snapshot.instances.find((item) => item.identity.incarnation === 'b')!.cpu.average, 400);
    assert.equal(
      (await store.history('1h', now)).instances.find((item) => item.identity.incarnation === 'b')!.cpu.average,
      900,
    );
  } finally {
    await snapshotPool.end();
  }
  const capacityStore = new ResourceMonitoringStore(pool, 'test/capacity');
  const capacityReports = Array.from({ length: 65 }, (_, index) => {
    const value = make(`capacity-${String(index).padStart(3, '0')}`, [index + 1, index + 1]);
    value.identity.installation = 'test/capacity';
    value.identity.role = index % 2 === 0 ? 'control' : 'execution';
    value.identity.source = index % 4 < 2 ? 'cgroup-v2' : 'node-process';
    return value;
  });
  for (let index = 0; index < capacityReports.length; index += 32)
    await capacityStore.write(capacityReports.slice(index, index + 32));
  const capacityHistory = await capacityStore.history('7d', now);
  assert.equal(capacityHistory.instances.length, 64, 'The session limit is global across batches and pools');
  assert.equal(capacityHistory.omittedInstances, 1, 'Repeated batch omission counts must not be summed');
  assert.equal(capacityHistory.pools.length, 4, 'Both roles and both measurement scopes remain separate');
  assert.ok(!capacityHistory.instances.some((item) => item.identity.incarnation === 'capacity-064'));
  const transitionStore = new ResourceMonitoringStore(pool, 'test/transitions');
  const ending = make('ending', [100, 200, 900]);
  ending.identity.installation = 'test/transitions';
  ending.buckets[0]!.at -= 60000;
  ending.buckets[0]!.samples.forEach((sample, index) => {
    sample.at = minute - 11000 + index * 5000;
  });
  const starting = make('starting', [400, 500, 600]);
  starting.identity.installation = 'test/transitions';
  starting.buckets[0]!.samples.forEach((sample, index) => {
    sample.at = minute + index * 5000;
  });
  starting.buckets[0]!.samples[0]!.durationMs = 0;
  await transitionStore.write([ending, starting]);
  const transitionHour = await transitionStore.history('1h', now);
  const transitionWeek = await transitionStore.history('7d', now);
  assert.deepEqual(transitionWeek.pools[0]!.cpu, transitionHour.pools[0]!.cpu);
  assert.equal(transitionWeek.pools[0]!.cpu.average, 350);
  assert.equal(
    transitionWeek.pools[0]!.cpu.peak,
    600,
    'A session starting exactly at the next batch boundary still makes the previous raw slot incomplete',
  );
  assert.equal(transitionWeek.pools[0]!.cpu.coverageMs, 20000);
  const terminal = make('terminal', [777]);
  terminal.identity.installation = 'test/terminal';
  terminal.buckets[0]!.samples[0]!.at = minute;
  const terminalStore = new ResourceMonitoringStore(pool, 'test/terminal');
  await terminalStore.write([terminal]);
  const terminalWeek = await terminalStore.history('7d', now);
  assert.equal(
    terminalWeek.pools[0]!.cpu.peak,
    777,
    'A session ending exactly at the batch start remains a member of that raw slot',
  );
  assert.equal(terminalWeek.pools[0]!.latest!.complete, true);
  const times: Record<string, number> = {};
  if (measure) {
    const workers = measuredWorkers;
    assert.ok(Number.isInteger(workers) && workers >= 2 && workers <= 16, 'Use --workers=2..16 for the local fixture');
    await pool.query(
      `INSERT INTO resource_monitoring_instances
      SELECT installation,'worker-'||n,role,'worker-'||n,source,allocation,first_at,last_at,latest,dropped_samples
      FROM resource_monitoring_instances CROSS JOIN generate_series(3,$1::int) n
      WHERE installation='test/rivet' AND incarnation='a'`,
      [workers],
    );
    // Seven days, twelve observations per minute. Never use an
    // operator URL or an existing database for this workload.
    await pool.query(
      `INSERT INTO resource_monitoring_minutes(installation,incarnation,bucket_at,revision,samples,summary)
      SELECT 'test/rivet',owner,$1::bigint-n*60000,100,
        (SELECT jsonb_agg(jsonb_build_object('at',$1::bigint-n*60000+k*5000,
          'durationMs',5000,'cpuMillicores',CASE WHEN owner='a' THEN 200+k*10 ELSE 300+k*20 END,
          'memoryBytes',536870912+k*1048576,'workingSetBytes',400000000,'lifetimeMemoryPeakBytes',1073741824,
          'activeRuns',k%8,'runLimit',32)) FROM generate_series(0,11) k),
        CASE WHEN owner='a' THEN $3::jsonb ELSE $4::jsonb END
      FROM generate_series(1,10080) n CROSS JOIN
        (SELECT CASE WHEN x=1 THEN 'a' WHEN x=2 THEN 'b' ELSE 'worker-'||x END AS owner FROM generate_series(1,$2::int) x) v
      ON CONFLICT(installation,incarnation,bucket_at) DO UPDATE SET samples=EXCLUDED.samples,revision=EXCLUDED.revision,summary=EXCLUDED.summary`,
      [
        minute,
        workers,
        ...[true, false].map((first) =>
          JSON.stringify(
            summarizeResourceSamples(
              Array.from({ length: 12 }, (_, k) => ({
                durationMs: 5000,
                cpuMillicores: first ? 200 + k * 10 : 300 + k * 20,
                memoryBytes: 536870912 + k * 1048576,
                workingSetBytes: 400000000,
              })),
            ),
          ),
        ),
      ],
    );
    await pool.query(
      "UPDATE resource_monitoring_instances SET role='control' WHERE installation='test/rivet' AND incarnation='a'",
    );
    // Keep the same concurrent reporters but rotate their process identities.
    // Real histories contain restarts; a single lifetime per worker hides the
    // cost of repeatedly scanning unrelated historical sessions.
    const owners = Array.from({ length: workers }, (_, index) =>
      index === 0 ? 'a' : index === 1 ? 'b' : `worker-${index + 1}`,
    );
    const epochMs = 60 * 3600000;
    await pool.query(
      `WITH epochs AS (
      SELECT installation,incarnation AS old_id,
        incarnation||'-epoch-'||floor(($1::bigint-bucket_at)/$2::numeric)::text AS incarnation,
        min(bucket_at) AS first_bucket,max(bucket_at) AS last_bucket
      FROM resource_monitoring_minutes WHERE installation='test/rivet' AND incarnation=ANY($3::text[])
      GROUP BY 1,2,3
    ) INSERT INTO resource_monitoring_instances
      SELECT e.installation,e.incarnation,i.role,i.name,i.source,i.allocation,
        (first_b.samples->0->>'at')::bigint,
        (last_b.samples->(jsonb_array_length(last_b.samples)-1)->>'at')::bigint,
        last_b.samples->(jsonb_array_length(last_b.samples)-1),i.dropped_samples
      FROM epochs e JOIN resource_monitoring_instances i ON i.installation=e.installation AND i.incarnation=e.old_id
      JOIN resource_monitoring_minutes first_b ON first_b.installation=e.installation AND first_b.incarnation=e.old_id AND first_b.bucket_at=e.first_bucket
      JOIN resource_monitoring_minutes last_b ON last_b.installation=e.installation AND last_b.incarnation=e.old_id AND last_b.bucket_at=e.last_bucket`,
      [minute, epochMs, owners],
    );
    await pool.query(
      `UPDATE resource_monitoring_minutes
      SET incarnation=incarnation||'-epoch-'||floor(($1::bigint-bucket_at)/$2::numeric)::text
      WHERE installation='test/rivet' AND incarnation=ANY($3::text[])`,
      [minute, epochMs, owners],
    );
    await pool.query(
      "DELETE FROM resource_monitoring_instances WHERE installation='test/rivet' AND incarnation=ANY($1::text[])",
      [owners],
    );
  }
  for (const period of ['1h', '24h', '7d'] as const) {
    const start = performance.now();
    const view = await store.history(period, now);
    times[period] = performance.now() - start;
    assert.ok(view.instances.every((i) => i.points.length <= 338));
    assert.ok(JSON.stringify(view).length < 5 * 1024 * 1024, 'Historical response exceeded its bounded budget');
    if (measure && period === '7d') {
      assert.equal(
        view.instances.length,
        measuredWorkers * 3 + 1,
        'The full-week fixture retains all restarted sessions',
      );
      assert.equal(view.pools.length, 2);
      for (const total of view.pools) {
        assert.ok(total.cpu.coverageMs > 6 * 86400000, `${total.role} CPU totals must cover the week`);
        assert.ok(total.memory.coverageMs > 6 * 86400000, `${total.role} RAM totals must cover the week`);
      }
    }
  }
  console.log(
    JSON.stringify({
      success: true,
      idempotent: true,
      restartHistory: true,
      scope: true,
      alignedPoolPeak: true,
      boundedRetention: true,
      queryMilliseconds: times,
    }),
  );
} catch (error) {
  try {
    console.error(docker('logs', '--tail', '40', name));
  } catch {
    /* Preserve the original failure. */
  }
  throw error;
} finally {
  await pool?.end();
  try {
    docker('rm', '-f', '-v', name);
  } catch (error) {
    if (!/No such (container|object)/i.test(String((error as { stderr?: unknown }).stderr))) throw error;
  }
}
