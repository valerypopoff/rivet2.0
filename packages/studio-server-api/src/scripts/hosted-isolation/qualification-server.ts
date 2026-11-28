import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { ExecutionRecorder, SubGraphNodeImpl, getGraphBoundary, serializeProject } from '@valerypopoff/rivet2-node';
import { HostedExecutionRuntime } from '../../hosted-execution/runtime.js';
import { createFilesystemWorkflowSuiteHarness } from '../../tests/helpers/workflow-filesystem-suite-harness.js';
import { createWorkflowExecutionServerHarness } from '../../tests/helpers/workflow-api-harness.js';
import { getActiveHttpExecutionCount } from '../../active-http-executions.js';
import { configureStudioMetrics, getStudioMetrics } from '../../metrics.js';
import { recordingMemory } from '../../routes/workflows/recording-memory.js';
import { flushEvidenceWork } from '../../routes/workflows/recording-evidence-work.js';
import { getWorkflowExecutionRecordingPersistenceMetrics } from '../../routes/workflows/recordings.js';
import { createResourceCounterReader, resolveCgroupPaths } from '../../resource-monitoring/counters.js';
import { disposeRuntimeLibrariesBackend } from '../../runtime-libraries/backend.js';
import { getManagedPostgresPoolMetrics } from '../../managed-postgres-pool.js';
import {
  disposeAppSettingsRepositories,
  invalidateAppSettingsRepositories,
} from '../../app-settings/settings-repository.js';
import type { DeploymentStorageRuntimeSettings } from '../../deployment-storage-settings.js';
import path from 'node:path';
import { addIsolationStoredValue, addIsolationTail, isolationFixture, IDENTITY_CODE } from './fixtures.js';
import { readQualificationMemoryMiB } from './qualification-profile.js';

// The generator runs in a different cgroup, sharing only this container's
// network namespace. No production settings, providers or storage are used.
const arg = (name: string) => process.argv.find((value) => value.startsWith(`--${name}=`))?.slice(name.length + 3);
assert.equal(process.platform, 'linux', 'Use the immutable Linux runtime image.');
const mode = arg('mode');
assert.ok(mode === 'direct' || mode === 'process');
const workers = Number(arg('workers') ?? 32);
const memoryMiB = readQualificationMemoryMiB(arg('memory-mib'));
const expectedCapacityUnavailable = Number(arg('recording-capacity') ?? 0);
assert.ok([0, 1, 2, 4].includes(expectedCapacityUnavailable));
if (expectedCapacityUnavailable) assert.ok(arg('managed-settings'), 'Capacity evidence requires managed storage.');
assert.ok(Number.isInteger(workers) && workers >= 1 && workers <= 32);
assert.ok(arg('ready') && arg('report'));
process.env.RIVET_KEY = 'owned-isolation-qualification';
process.env.RIVET_METRICS_ENABLED = 'true';
process.env.RIVET_RECORDINGS_ENABLED = 'false';
process.env.RIVET_PUBLISHED_EXECUTION_ADMISSION_MODE = 'enforce';
process.env.RIVET_PUBLISHED_EXECUTION_MAX_ACTIVE_RUNS = String(workers);
process.env.RIVET_API_PROFILE = arg('managed-settings') ? 'execution' : 'combined';
configureStudioMetrics(arg('managed-settings') ? 'execution' : 'combined');
const suite = await createFilesystemWorkflowSuiteHarness();
process.env.RIVET_RUNTIME_LIBRARIES_ROOT = suite.runtimeLibrariesRoot;
const runtime = new HostedExecutionRuntime('execution', workers);
const report: Record<string, unknown> = {
  mode,
  workers,
  runtime: process.version,
  storage: arg('managed-settings') ? 'managed' : 'filesystem',
  productionQualified: false,
  expectedCapacityUnavailable,
};
const counterReader = await createResourceCounterReader({ containerized: true });
assert.ok(
  ['cgroup-v1', 'cgroup-v2'].includes(counterReader.source),
  'Measure the whole target cgroup, not just API RSS.',
);
const initialCounters = await counterReader.read();
const locations = resolveCgroupPaths(
  await fs.readFile('/proc/self/cgroup', 'utf8'),
  await fs.readFile('/proc/self/mountinfo', 'utf8'),
);
const location = locations.find((entry) => counterReader.source === `cgroup-v${entry.version}`)!;
assert.ok(location);
async function readPids(name: string) {
  return fs.readFile(`/sys/fs/cgroup/pids.${name}`, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return fs.readFile(`/sys/fs/cgroup/pids/pids.${name}`, 'utf8');
  });
}
assert.equal(initialCounters.cpuLimitMillicores, 2000);
assert.equal(initialCounters.memoryLimitBytes, memoryMiB * 1024 ** 2);
assert.equal(Number(await readPids('max')), 512);
const swapLimit = Number(
  await fs.readFile(
    `${location.memory}/${location.version === 2 ? 'memory.swap.max' : 'memory.memsw.limit_in_bytes'}`,
    'utf8',
  ),
);
assert.equal(
  swapLimit,
  location.version === 2 ? 0 : initialCounters.memoryLimitBytes,
  'Disable swap for qualification.',
);
report.limits = {
  cpuMillicores: initialCounters.cpuLimitMillicores,
  memoryBytes: initialCounters.memoryLimitBytes,
  pids: 512,
  source: counterReader.source,
  swapBytes: 0,
};
let stopped!: () => void;
const stopping = new Promise<void>((resolve) => {
  stopped = resolve;
});
const watchdog = setTimeout(() => {
  report.watchdogExpired = true;
  stopped();
}, 20 * 60_000);
process.once('SIGTERM', stopped);
let settled = false;
const cpuStart = initialCounters.cpuMicros;
const samples: Record<string, unknown>[] = [];
let sampling = false;
async function sample() {
  if (sampling) return;
  sampling = true;
  try {
    const [counters, pids] = await Promise.all([counterReader.read(), readPids('current')]);
    samples.push({
      at: Date.now(),
      ...counters,
      pids: Number(pids),
      pools: runtime.snapshot(),
      capture: recordingMemory.snapshot(),
      persistence: getWorkflowExecutionRecordingPersistenceMetrics(),
    });
  } finally {
    sampling = false;
  }
}
const sampler = setInterval(() => {
  void sample().catch((error) => {
    report.samplingError = String(error);
    stopped();
  });
}, 1000);
async function catalog(verify: boolean) {
  const result: Record<string, number> = {};
  let unavailable = 0;
  const entries = await suite.workflowStorageBackend.listWorkflowRecordingWorkflowsWithBackend(
    expectedCapacityUnavailable > 0,
  );
  for (const entry of entries.workflows) {
    result[entry.project.name] = entry.totalRuns;
    if (verify || expectedCapacityUnavailable) {
      for (let page = 1; ; page++) {
        const runs = await suite.workflowStorageBackend.listWorkflowRecordingRunsPageWithBackend({
          workflowId: entry.workflowId,
          page,
          pageSize: 100,
          statusFilter: 'all',
          includeSubgraphRuns: false,
          runScope: 'all',
          includeEvidence: expectedCapacityUnavailable > 0,
        });
        for (const run of runs.runs) {
          if (run.evidence?.availability === 'unavailable') {
            assert.ok(expectedCapacityUnavailable, 'Normal-load recording is unavailable.');
            assert.equal(run.evidence.reason, 'capacity');
            assert.equal(run.status, 'succeeded');
            unavailable++;
            continue;
          }
          if (!verify) continue;
          const raw = await suite.workflowStorageBackend.readWorkflowRecordingArtifactWithBackend(run.id, 'recording');
          assert.ok(ExecutionRecorder.deserializeFromString(raw).events.length, 'Empty recording');
        }
        if (page * 100 >= runs.totalRuns) break;
      }
    }
  }
  if (expectedCapacityUnavailable) {
    assert.ok(unavailable <= expectedCapacityUnavailable);
    if (verify) assert.equal(unavailable, expectedCapacityUnavailable);
    report.capacityUnavailable = unavailable;
  }
  return result;
}
async function settle() {
  const deadline = performance.now() + 20_000;
  while (getActiveHttpExecutionCount() || runtime.snapshot().some(({ stats }) => stats.active)) {
    assert.ok(performance.now() < deadline, 'Accepted execution did not settle.');
    await delay(5);
  }
  await flushEvidenceWork();
  await suite.workflowRecordings.flushWorkflowExecutionRecordingPersistence();
  const capture = recordingMemory.snapshot();
  assert.equal(capture.captures, 0);
  if (expectedCapacityUnavailable) assert.ok(capture.rejections <= expectedCapacityUnavailable);
  else assert.equal(capture.rejections, 0);
  assert.equal(getStudioMetrics().enabled, true);
  const metrics = getStudioMetrics().render();
  for (const line of metrics.split('\n'))
    if (/^rivet_workflow_recording_persistence_(?:dropped|failures)_total(?:\{| )/.test(line))
      assert.equal(Number(line.split(' ').at(-1)), 0, line);
  return {
    recordings: await catalog(false),
    pools: runtime.snapshot(),
    capture,
    capacityUnavailable: report.capacityUnavailable ?? 0,
  };
}
const control = http.createServer((req, res) => {
  void (async () => {
    const url = new URL(req.url!, 'http://localhost');
    if (url.pathname === '/settle') res.end(JSON.stringify(await settle()));
    else if (url.pathname === '/recording') {
      await settle();
      assert.ok(['true', 'false'].includes(url.searchParams.get('enabled')!));
      process.env.RIVET_RECORDINGS_ENABLED = url.searchParams.get('enabled')!;
      res.end('ok');
    } else if (url.pathname === '/stop') {
      res.end('ok');
      stopped();
    } else {
      res.statusCode = 404;
      res.end();
    }
  })().catch((error) => {
    res.statusCode = 500;
    res.end(String(error));
  });
});
try {
  await suite.resetAndEnsureWorkflowsRoot();
  if (arg('managed-settings')) {
    const settings = JSON.parse(
      await fs.readFile(arg('managed-settings')!, 'utf8'),
    ) as DeploymentStorageRuntimeSettings;
    // The orchestrator creates these private-network services. Never accept a
    // deployment or Internet address in this destructive qualification fixture.
    assert.equal(new URL(settings.databaseConnectionString).hostname, 'pg');
    assert.equal(new URL(settings.objectStorageEndpoint).hostname, 'objectstore');
    const { Pool } = await import('pg');
    const { S3Client, CreateBucketCommand } = await import('@aws-sdk/client-s3');
    const { migrateManagedWorkflowSchema } = await import('../../routes/workflows/managed/schema-migrations.js');
    const pool = new Pool({ connectionString: settings.databaseConnectionString, connectionTimeoutMillis: 1000 });
    const deadline = performance.now() + 30_000;
    try {
      for (;;) {
        try {
          await pool.query('SELECT 1');
          assert.ok(
            (await fetch(`${settings.objectStorageEndpoint}/minio/health/ready`, { signal: AbortSignal.timeout(1000) }))
              .ok,
          );
          break;
        } catch (error) {
          if (performance.now() > deadline) throw error;
          await delay(100);
        }
      }
      await migrateManagedWorkflowSchema(pool);
    } finally {
      await pool.end();
    }
    const s3 = new S3Client({
      endpoint: settings.objectStorageEndpoint,
      region: settings.objectStorageRegion,
      forcePathStyle: true,
      credentials: { accessKeyId: settings.storageAccessKeyId, secretAccessKey: settings.storageAccessKey },
    });
    try {
      await s3.send(new CreateBucketCommand({ Bucket: settings.objectStorageBucket }));
    } finally {
      s3.destroy();
    }
    await suite.workflowStorageBackend.disposeWorkflowStorage();
    await fs.mkdir(path.join(suite.appDataRoot, 'settings'), { recursive: true });
    await fs.writeFile(path.join(suite.appDataRoot, 'settings', 'deployment-storage.json'), JSON.stringify(settings));
    invalidateAppSettingsRepositories();
    await suite.workflowStorageBackend.initializeWorkflowStorage();
  }
  const { writeRunRecordingsSettings } = await import('../../routes/workflows/recordings-config.js');
  await writeRunRecordingsSettings({ maxRunsPerEndpoint: 100000, retentionDays: 1 });
  async function publish(name: string, code: string | undefined, nodes = 1) {
    const created = await suite.workflowStorageBackend.createWorkflowProjectItemWithBackend('', name);
    const loaded = await suite.workflowStorageBackend.loadHostedProject(created.absolutePath);
    const project = isolationFixture(code, nodes);
    project.metadata.id = suite.rivetNode.loadProjectFromString(loaded.contents).metadata.id;
    project.metadata.title = name;
    const save = async () => {
      await suite.workflowStorageBackend.saveHostedProject({
        projectPath: created.absolutePath,
        contents: serializeProject(project) as string,
        datasetsContents: loaded.datasetsContents,
      });
      await suite.workflowStorageBackend.publishWorkflowProjectItemWithBackend(created.relativePath, {
        endpointName: name,
      });
    };
    await save();
    return { project, save };
  }
  await publish('plain', undefined);
  await publish('code', IDENTITY_CODE);
  await publish('sequential', IDENTITY_CODE, 8);
  const child = await publish('reference-child', IDENTITY_CODE);
  const reference = await publish('reference', IDENTITY_CODE);
  const graph = reference.project.graphs[reference.project.metadata.mainGraphId!]!;
  const index = graph.nodes.findIndex((node) => node.type === 'code');
  const call = SubGraphNodeImpl.create();
  call.id = graph.nodes[index]!.id;
  call.data.targetProjectId = child.project.metadata.id;
  call.data.targetVersion = 'published';
  call.data.graphId = child.project.metadata.mainGraphId!;
  call.data.targetBoundary = getGraphBoundary(child.project, call.data.graphId)!;
  graph.nodes[index] = call;
  for (const connection of graph.connections)
    if (connection.outputNodeId === call.id) connection.outputId = 'output' as typeof connection.outputId;
  await reference.save();
  const service = await publish('service', IDENTITY_CODE);
  addIsolationStoredValue(service.project, service.project.metadata.mainGraphId!);
  await service.save();
  const tail = await publish('tail', IDENTITY_CODE);
  addIsolationTail(
    tail.project,
    tail.project.metadata.mainGraphId!,
    'await new Promise(resolve => setTimeout(resolve, 25)); return { result: inputs.input };',
  );
  await tail.save();
  await publish(
    'payload',
    'return { result: { type: "any", value: { value: inputs.input.value.value, payload: "x".repeat(4096) } } };',
  );
  if (mode === 'process') await runtime.prepare();
  const { workflowsRouter } = await import('../../routes/workflows/index.js');
  const server = createWorkflowExecutionServerHarness({
    initializeWorkflowStorage: suite.workflowStorageBackend.initializeWorkflowStorage,
    workflowsRouter,
    ...suite.workflowExecution.createWorkflowExecutionRouters(mode === 'process' ? runtime.sessionFactory : undefined),
  });
  await new Promise<void>((resolve) => control.listen(0, '127.0.0.1', resolve));
  await server(async ({ publishedBaseUrl }) => {
    await fs.writeFile(
      arg('ready')!,
      JSON.stringify({
        mode,
        storage: report.storage,
        workers,
        memoryMiB,
        publishedBaseUrl,
        controlUrl: `http://127.0.0.1:${(control.address() as import('node:net').AddressInfo).port}`,
      }),
    );
    await stopping;
    report.final = await settle();
    report.recordings = await catalog(true);
    settled = true;
  });
} catch (error) {
  report.error = String(error);
  process.exitCode = 1;
} finally {
  clearTimeout(watchdog);
  clearInterval(sampler);
  while (sampling) await delay(1);
  await new Promise<void>((resolve) => control.close(() => resolve()));
  try {
    await runtime.close();
    await suite.workflowRecordings.flushWorkflowExecutionRecordingPersistence();
    await suite.cleanupWorkflowSuite();
    await disposeRuntimeLibrariesBackend();
  } catch (error) {
    report.cleanupError = String(error);
  } finally {
    try {
      await disposeAppSettingsRepositories();
    } catch (error) {
      report.cleanupError = [report.cleanupError, String(error)].filter(Boolean).join('; ');
    }
  }
  const finalCounters = await counterReader.read();
  report.remainingDatabasePools = getManagedPostgresPoolMetrics();
  if (getManagedPostgresPoolMetrics().pools !== 0) report.cleanupError ??= 'Database owners remain after cleanup.';
  report.resources = {
    samples,
    cpuStart,
    cpuEnd: finalCounters.cpuMicros,
    memoryPeak: finalCounters.lifetimeMemoryPeakBytes,
    memoryEvents: await fs.readFile(
      `${location.memory}/${location.version === 2 ? 'memory.events' : 'memory.failcnt'}`,
      'utf8',
    ),
    oomEvents: await fs.readFile(
      `${location.memory}/${location.version === 2 ? 'memory.events' : 'memory.oom_control'}`,
      'utf8',
    ),
  };
  if (
    String((report.resources as { oomEvents: string }).oomEvents)
      .split('\n')
      .some((line) => {
        const [name, value] = line.trim().split(/\s+/);
        return ['oom', 'oom_kill', 'oom_group_kill'].includes(name!) && Number(value) > 0;
      })
  )
    report.cleanupError ??= 'The target reported an out-of-memory event.';
  report.passed = settled && !report.error && !report.cleanupError && !report.watchdogExpired && !report.samplingError;
  if (!report.passed) process.exitCode = 1;
  await fs.writeFile(arg('report')!, JSON.stringify(report));
}
