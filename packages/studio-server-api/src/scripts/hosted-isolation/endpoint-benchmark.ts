import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import type { HostedExecutionSupervisor } from '../../hosted-execution/supervisor.js';
import type { WorkflowEndpointSessionFactory } from '../../routes/workflows/execution.js';
import { percentile } from './latency-budget.js';

// Separate API and load-generator processes. A direct block never starts a
// candidate pool. This is a sequential endpoint screen, not capacity approval.
const arg = (name: string) => process.argv.find((value) => value.startsWith(`--${name}=`))?.slice(name.length + 3);
const role = arg('role');
type Samples = { firstByte: number[]; full: number[]; decode: number[]; profiles?: Record<string, number>[] };
type ServerReady = { endpoints: Record<string, string>; settleUrl: string };
const count = Number(arg('samples') ?? 2000);
if (!Number.isSafeInteger(count) || count < 20 || count > 10000) throw new Error('samples must be 20..10000.');
const maxAddedMs = Number(arg('max-added-ms') ?? 0);
if (!Number.isFinite(maxAddedMs) || maxAddedMs < 0) throw new Error('max-added-ms must be finite and nonnegative.');

async function serve(): Promise<void> {
  process.env.RIVET_PUBLISHED_EXECUTION_ADMISSION_MODE = 'enforce';
  process.env.RIVET_PUBLISHED_EXECUTION_MAX_ACTIVE_RUNS = '1';
  process.env.RIVET_RECORDINGS_ENABLED = process.argv.includes('--recordings') ? 'true' : 'false';
  process.env.RIVET_METRICS_ENABLED = 'true';
  process.env.RIVET_KEY = 'owned-isolation-benchmark';
  const { createFilesystemWorkflowSuiteHarness } = await import(
    '../../tests/helpers/workflow-filesystem-suite-harness.js'
  );
  const { createWorkflowExecutionServerHarness } = await import('../../tests/helpers/workflow-api-harness.js');
  const { getActiveHttpExecutionCount } = await import('../../active-http-executions.js');
  const { flushWorkflowExecutionRecordingPersistence } = await import('../../routes/workflows/recordings.js');
  const { recordingMemory } = await import('../../routes/workflows/recording-memory.js');
  const { getStudioMetrics } = await import('../../metrics.js');
  const { isolationFixture, IDENTITY_CODE } = await import('./fixtures.js');
  const { serializeProject } = await import('@valerypopoff/rivet2-node');
  const suite = await createFilesystemWorkflowSuiteHarness();
  process.env.RIVET_RUNTIME_LIBRARIES_ROOT = suite.runtimeLibrariesRoot;
  await suite.resetAndEnsureWorkflowsRoot();
  if (process.argv.includes('--recordings')) {
    const { writeRunRecordingsSettings } = await import('../../routes/workflows/recordings-config.js');
    await writeRunRecordingsSettings({ maxRunsPerEndpoint: count + 100, retentionDays: 1 });
  }
  const storage = await import('../../routes/workflows/storage-config.js');
  assert.equal(storage.getWorkflowStorageBackendMode(), 'filesystem');
  let supervisor: HostedExecutionSupervisor | undefined;
  let session: WorkflowEndpointSessionFactory | undefined;
  let profile: Record<string, number> | undefined;
  let settledRequests = 0;
  const control = http.createServer((_req, res) => {
    void (async () => {
      const deadline = performance.now() + 10_000;
      while (getActiveHttpExecutionCount()) {
        if (performance.now() > deadline) throw new Error('Endpoint settlement exceeded the measurement bound.');
        await delay(1);
      }
      await flushWorkflowExecutionRecordingPersistence();
      assert.equal(recordingMemory.snapshot().captures, 0);
      assert.equal(recordingMemory.snapshot().rejections, 0, 'Rejected captures invalidate the measurement.');
      assert.equal(getStudioMetrics().enabled, true);
      const metrics = getStudioMetrics().render();
      for (const name of ['dropped', 'failures']) {
        const metric = metrics.match(
          new RegExp(`^rivet_workflow_recording_persistence_${name}_total(?:\\{[^}\\n]*\\})? (\\d+)$`, 'm'),
        );
        assert.equal(Number(metric?.[1] ?? 0), 0, 'Recording loss invalidates the measurement.');
      }
      settledRequests++;
      res.end(process.argv.includes('--profile') ? JSON.stringify(profile) : 'settled');
    })().catch((error) => {
      res.statusCode = 500;
      res.end(String(error));
    });
  });
  let stop!: () => void;
  const stopping = new Promise<void>((resolve) => {
    stop = resolve;
  });
  process.on('message', (message) => {
    if (message === 'stop') stop();
  });
  process.once('disconnect', stop);
  try {
    if (arg('mode') === 'process') {
      const { HostedExecutionSupervisor } = await import('../../hosted-execution/supervisor.js');
      const { createIsolatedEndpointSession } = await import('../../hosted-execution/endpoint-session.js');
      supervisor = new HostedExecutionSupervisor({ size: 1, semiSpaceSizeMb: 8 });
      await supervisor.prepare();
      session = createIsolatedEndpointSession(
        supervisor,
        process.argv.includes('--profile')
          ? (record) => {
              profile = {
                parentRuntimeMs: record.runtimeMs,
                foregroundRoundTripMs: record.foregroundRoundTripMs,
                supervisorMs: record.supervisorMs,
                boundaryAndParentMs: record.foregroundRoundTripMs - record.child.foregroundMs,
                childSetupMs: record.child.setupMs,
                childForegroundMs: record.child.foregroundMs,
                childExecutionMs: record.child.executionMs,
                childResponseEncodingMs: record.child.responseEncodingMs,
                childCaptureMs: record.child.captureMs,
                ...Object.fromEntries(
                  Object.entries(record.child.calls).map(([name, value]) => [`rpc.${name}Ms`, value.durationMs]),
                ),
              };
            }
          : undefined,
      );
    } else if (process.argv.includes('--profile')) {
      const { createHostedProcessor } = await import('../../routes/workflows/hosted-processor.js');
      const { ExecutionSession } = await import('../../routes/workflows/execution-session.js');
      session = async (input, readOptions) => {
        const began = performance.now();
        const processor = await createHostedProcessor(input);
        const parentRuntimeMs = performance.now() - began;
        const direct = new ExecutionSession(processor, readOptions());
        return {
          async run(onForeground) {
            const started = performance.now();
            let foregroundMs = 0;
            let responseMs = 0;
            const result = await direct.run((outputs) => {
              foregroundMs = performance.now() - started;
              const responseBegan = performance.now();
              void onForeground?.(outputs);
              responseMs = performance.now() - responseBegan;
            });
            profile = { parentRuntimeMs, foregroundMs, responseMs, sessionMs: performance.now() - started };
            return result;
          },
        };
      };
    }
    for (const [name, code] of [
      ['no-code', undefined],
      ['trivial', IDENTITY_CODE],
    ] as const) {
      const created = await suite.workflowMutations.createWorkflowProjectItem('', name);
      const loaded = await suite.workflowStorageBackend.loadHostedProject(created.absolutePath);
      const project = isolationFixture(code);
      project.metadata.id = suite.rivetNode.loadProjectFromString(loaded.contents).metadata.id;
      project.metadata.title = name;
      await suite.workflowStorageBackend.saveHostedProject({
        projectPath: created.absolutePath,
        contents: serializeProject(project) as string,
        datasetsContents: loaded.datasetsContents,
      });
      await suite.workflowMutations.publishWorkflowProjectItem(created.relativePath, { endpointName: name });
    }
    await new Promise<void>((resolve) => control.listen(0, '127.0.0.1', resolve));
    const settleUrl = `http://127.0.0.1:${(control.address() as AddressInfo).port}`;
    const { workflowsRouter } = await import('../../routes/workflows/index.js');
    const server = createWorkflowExecutionServerHarness({
      initializeWorkflowStorage: suite.workflowStorageBackend.initializeWorkflowStorage,
      workflowsRouter,
      ...suite.workflowExecution.createWorkflowExecutionRouters(session),
    });
    await server(async ({ publishedBaseUrl }) => {
      process.send!({
        endpoints: { 'no-code': `${publishedBaseUrl}/no-code`, trivial: `${publishedBaseUrl}/trivial` },
        settleUrl,
      } satisfies ServerReady);
      await stopping;
    });
    if (process.argv.includes('--recordings')) {
      const catalog = await suite.workflowRecordings.listWorkflowRecordingWorkflows(suite.workflowsRoot);
      assert.equal(
        catalog.workflows.reduce((sum, workflow) => sum + workflow.totalRuns, 0),
        settledRequests,
        'Every measured and warmup request must retain a recording.',
      );
    }
  } finally {
    await new Promise<void>((resolve) => control.close(() => resolve()));
    await supervisor?.close();
    await flushWorkflowExecutionRecordingPersistence();
    await suite.cleanupWorkflowSuite();
  }
}

async function load(): Promise<void> {
  const ready = JSON.parse(arg('server')!) as ServerReady;
  const endpoint = ready.endpoints[arg('fixture')!]!;
  assert.equal(new URL(endpoint).hostname, '127.0.0.1');
  assert.equal(new URL(ready.settleUrl).hostname, '127.0.0.1');
  const samples: Samples = {
    firstByte: [],
    full: [],
    decode: [],
    ...(process.argv.includes('--profile') ? { profiles: [] } : {}),
  };
  for (let index = -100; index < count; index++) {
    const began = performance.now();
    const response = await fetch(endpoint, {
      method: 'POST',
      body: '{"value":42}',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(20_000),
    });
    const firstByte = performance.now() - began;
    const text = await response.text();
    const full = performance.now() - began;
    const decodeStarted = performance.now();
    const body = JSON.parse(text) as { value?: number };
    const decode = performance.now() - decodeStarted;
    assert.equal(response.status, 200);
    if (arg('fixture') === 'trivial') assert.equal(body.value, 42);
    // Outside the latency interval; both drivers must finish the accepted work
    // and drain recordings before another root can distort queue pressure.
    const settled = await fetch(ready.settleUrl, { signal: AbortSignal.timeout(15_000) });
    const settlementBody = await settled.text();
    assert.equal(settled.status, 200, settlementBody);
    if (index >= 0) {
      samples.firstByte.push(firstByte);
      samples.full.push(full);
      samples.decode.push(decode);
      if (samples.profiles) samples.profiles.push(JSON.parse(settlementBody) as Record<string, number>);
    }
  }
  process.send!(samples);
  process.disconnect();
}

function start(args: string[]): ChildProcess {
  return spawn(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url), ...args], {
    serialization: 'advanced',
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    windowsHide: true,
  });
}
function receive<T>(child: ChildProcess): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error('Benchmark process did not return evidence.')), 180_000);
    const message = (value: T) => finish(undefined, value);
    const exited = (code: number | null) => finish(new Error(`Benchmark process exited before evidence (${code}).`));
    const finish = (error?: Error, value?: T) => {
      clearTimeout(timer);
      child.off('message', message);
      child.off('exit', exited);
      child.off('error', finish);
      if (error) reject(error);
      else resolve(value!);
    };
    child.once('message', message);
    child.once('exit', exited);
    child.once('error', finish);
  });
}
async function finish(child: ChildProcess, stop = false): Promise<void> {
  if (child.exitCode !== null) {
    assert.equal(child.exitCode, 0);
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('Benchmark process did not settle.'));
    }, 20_000);
    child.once('exit', (code) => {
      clearTimeout(timer);
      code === 0 ? resolve() : reject(new Error(`Benchmark exit ${code}.`));
    });
    if (stop) child.send('stop');
  });
}
const summary = (sample: Samples) =>
  Object.fromEntries(
    (['firstByte', 'full', 'decode'] as const).map((kind) => [
      kind,
      Object.fromEntries([0.5, 0.95, 0.99].map((p) => [`p${p * 100}`, percentile(sample[kind], p)])),
    ]),
  );

async function compare(): Promise<void> {
  const calibration = process.argv.includes('--calibration');
  const recordings = process.argv.includes('--recordings');
  const profiled = process.argv.includes('--profile');
  const blocks: Array<{
    fixture: string;
    pair: number;
    label: string;
    samples: Samples;
    summary: ReturnType<typeof summary>;
  }> = [];
  for (const fixture of ['no-code', 'trivial'])
    for (let pair = 0; pair < 5; pair++) {
      for (const candidate of pair % 2 ? [true, false] : [false, true]) {
        const label = candidate ? 'candidate' : 'direct';
        const server = start([
          '--role=server',
          `--mode=${candidate && !calibration ? 'process' : 'direct'}`,
          ...(recordings ? ['--recordings'] : []),
          ...(profiled ? ['--profile'] : []),
        ]);
        try {
          const ready = await receive<ServerReady>(server);
          const generator = start([
            '--role=load',
            `--samples=${count}`,
            `--fixture=${fixture}`,
            `--server=${JSON.stringify(ready)}`,
            ...(profiled ? ['--profile'] : []),
          ]);
          const samples = await receive<Samples>(generator);
          await finish(generator);
          const block = { fixture, pair, label, samples, summary: summary(samples) };
          blocks.push(block);
          console.log(JSON.stringify({ fixture, pair, label, summary: block.summary }));
        } finally {
          await finish(server, true);
        }
      }
    }
  const results = ['no-code', 'trivial'].map((fixture) => {
    const collect = (label: string): Samples => {
      const selected = blocks.filter((block) => block.fixture === fixture && block.label === label);
      return {
        firstByte: selected.flatMap((block) => block.samples.firstByte),
        full: selected.flatMap((block) => block.samples.full),
        decode: selected.flatMap((block) => block.samples.decode),
        ...(profiled ? { profiles: selected.flatMap((block) => block.samples.profiles ?? []) } : {}),
      };
    };
    const direct = summary(collect('direct'));
    const candidate = summary(collect('candidate'));
    const increased = (['firstByte', 'full'] as const).some((kind) =>
      [50, 95, 99].some((p) => candidate[kind]![`p${p}`]! > direct[kind]![`p${p}`]!),
    );
    const addedMs = Object.fromEntries(
      (['firstByte', 'full'] as const).map((kind) => [
        kind,
        Object.fromEntries([50, 95, 99].map((p) => [`p${p}`, candidate[kind]![`p${p}`]! - direct[kind]![`p${p}`]!])),
      ]),
    );
    const exceedsBudget = Object.values(addedMs).some((values) =>
      Object.values(values).some((value) => value > maxAddedMs),
    );
    const profileSummary = (label: string) => {
      const records = collect(label).profiles ?? [];
      const fields = new Set(records.flatMap((record) => Object.keys(record)));
      return Object.fromEntries(
        [...fields].map((field) => {
          const values = records.map((record) => record[field]).filter((value): value is number => value !== undefined);
          return [field, { p50: percentile(values, 0.5), p95: percentile(values, 0.95) }];
        }),
      );
    };
    return {
      fixture,
      direct,
      candidate,
      increased,
      addedMs,
      exceedsBudget,
      ...(profiled ? { stages: { direct: profileSummary('direct'), candidate: profileSummary('candidate') } } : {}),
    };
  });
  const sourceHashes: Record<string, string> = {};
  const sources = [
    '../../routes/workflows/execution.js',
    '../../routes/workflows/workflow-response.js',
    '../../routes/workflows/recording-memory.js',
    '../../routes/workflows/web-app-execution.js',
    '../../runtime-libraries/managed-code-runner.js',
    '../../runtime-libraries/managed-code-runtime.js',
    './endpoint-benchmark.js',
    ...(await fs.readdir(new URL('../../hosted-execution/', import.meta.url)))
      .filter((name) => name.endsWith('.js'))
      .map((name) => `../../hosted-execution/${name}`),
  ];
  for (const source of sources)
    sourceHashes[source] = createHash('sha256')
      .update(await fs.readFile(new URL(source, import.meta.url)))
      .digest('hex');
  const report = {
    runtime: process.version,
    platform: process.platform,
    calibration,
    recordings,
    profiled,
    maxAddedMs,
    independentProcesses: true,
    samplesPerPath: count * 5,
    p99SampleMinimumMet: count * 5 >= 10_000,
    productionQualified: false,
    sourceHashes,
    results,
    blocks,
  };
  console.log(JSON.stringify({ ...report, blocks: undefined }));
  if (arg('report')) await fs.writeFile(arg('report')!, JSON.stringify(report) + '\n');
  // Point estimates can reject a candidate; they cannot establish the required
  // simultaneous confidence bounds or qualify capacity/production behavior.
  if (!calibration && !profiled && results.some((result) => result.exceedsBudget)) process.exitCode = 2;
}

if (role === 'server') {
  await serve();
  process.disconnect();
} else if (role === 'load') await load();
else await compare();
