import { ExecutionRecorder, getGraphBoundary, serializeProject, SubGraphNodeImpl } from '@valerypopoff/rivet2-node';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { abortActiveHttpExecutions, getActiveHttpExecutionCount } from '../../active-http-executions.js';
import { writeEnvironmentVariableSettings } from '../../environment-variable-settings.js';
import { createIsolatedEndpointSession } from '../../hosted-execution/endpoint-session.js';
import { HostedExecutionSupervisor } from '../../hosted-execution/supervisor.js';
import { getStudioMetrics } from '../../metrics.js';
import { getPublishedExecutionAdmission } from '../../published-execution-admission.js';
import { recordingMemory } from '../../routes/workflows/recording-memory.js';
import { flushWorkflowExecutionRecordingPersistence } from '../../routes/workflows/recording-persistence.js';
import { createManagedWorkflowSuiteHarness } from '../../tests/helpers/managed-workflow-suite-harness.js';
import { createWorkflowExecutionServerHarness } from '../../tests/helpers/workflow-api-harness.js';
import { writeWorkflowEndpointAuthSettings } from '../../workflow-endpoint-auth-settings.js';
import { createEndpointPilotSession } from './endpoint-session.js';
import { addIsolationTail, IDENTITY_CODE, isolationFixture } from './fixtures.js';
import { percentile } from './latency-budget.js';
import { PrototypeProcess } from './process-pool.js';

// Owned PostgreSQL/MinIO fixtures and loopback HTTP only. This is an early rejection
// gate for process overhead, not the production capacity/release qualification.
const measure = process.argv.includes('--measure');
const productionRuntime = process.argv.includes('--production');
const measureRecordings = process.argv.includes('--recordings');
const reportPath = process.argv.find((value) => value.startsWith('--report='))?.slice('--report='.length);
const rawSamples: Array<Record<string, unknown>> = [];
const samplesPerPair = Number(
  process.argv.find((value) => value.startsWith('--samples-per-pair='))?.split('=')[1] ?? 2000,
);
if (!Number.isSafeInteger(samplesPerPair) || samplesPerPair < 20 || samplesPerPair > 10_000)
  throw new Error('samples-per-pair must be 20..10000.');
process.env.RIVET_PUBLISHED_EXECUTION_ADMISSION_MODE = 'enforce';
process.env.RIVET_PUBLISHED_EXECUTION_MAX_ACTIVE_RUNS = '1';
process.env.RIVET_RECORDINGS_ENABLED = 'true';
process.env.RIVET_KEY = 'isolation-pilot-not-a-secret';
const fixturePath = process.argv
  .find((value) => value.startsWith('--fixture-storage='))
  ?.slice('--fixture-storage='.length);
let fixtureStorage: Parameters<typeof createManagedWorkflowSuiteHarness>[0];
if (fixturePath !== undefined) {
  assert.equal(process.platform, 'linux', 'External pilot fixtures are confined to the local Linux runner');
  assert.equal(fixturePath, '/fixture/storage.json');
  const info = await fs.lstat(fixturePath);
  assert.ok(info.isFile() && !info.isSymbolicLink() && info.size <= 8192);
  const fixture = JSON.parse(await fs.readFile(fixturePath, 'utf8'));
  assert.equal(fixture.protocol, 1);
  assert.match(fixture.owner, /^[a-f0-9-]{36}$/);
  assert.equal(fixture.owner, process.env.RIVET_LOCAL_TRANSITION_OWNER, 'Local pilot fixture belongs to another owner');
  fixtureStorage = fixture.storage;
  assert.equal(fixtureStorage?.databaseConnectionString, 'postgres://postgres@pg:5432/rivet');
  assert.equal(fixtureStorage?.objectStorageEndpoint, 'http://objectstore:9000');
  assert.equal(fixtureStorage?.objectStorageBucket, 'rivet-fixture');
}
const suite = await createManagedWorkflowSuiteHarness(fixtureStorage);
process.env.RIVET_RUNTIME_LIBRARIES_ROOT = suite.runtimeLibrariesRoot;
await suite.initialize();
const storageMode = (await import('../../routes/workflows/storage-config.js')).getWorkflowStorageBackendMode();
assert.equal(storageMode, 'managed', 'The pilot must use its disposable PostgreSQL/S3 fixture.');
const seed = {
  project: isolationFixture(IDENTITY_CODE),
  projectPath: path.join(suite.workflowsRoot, 'pilot.rivet-project'),
  runtimeLibrariesRoot: suite.runtimeLibrariesRoot,
  executionEnvironment: {},
};
const child = productionRuntime
  ? new HostedExecutionSupervisor({ size: 1, semiSpaceSizeMb: 8 })
  : new PrototypeProcess(seed, { semiSpaceSizeMb: 8 });
const sessionFactory =
  child instanceof HostedExecutionSupervisor ? createIsolatedEndpointSession(child) : createEndpointPilotSession(child);
const workflowsRouter = (await import('../../routes/workflows/index.js')).workflowsRouter;
const serverFor = (isolated: boolean) =>
  createWorkflowExecutionServerHarness({
    initializeWorkflowStorage: suite.workflowStorageBackend.initializeWorkflowStorage,
    workflowsRouter,
    ...suite.workflowExecution.createWorkflowExecutionRouters(isolated ? sessionFactory : undefined),
  });
const report: Record<string, unknown> = {
  runtime: process.version,
  platform: process.platform,
  productionRuntime,
  productionQualified: false,
};

async function until(predicate: () => boolean | Promise<boolean>, description: string) {
  const deadline = performance.now() + 10_000;
  while (!(await predicate())) {
    if (performance.now() > deadline) throw new Error(`Timed out waiting for ${description}.`);
    await delay(5);
  }
}
async function settled() {
  await until(() => getActiveHttpExecutionCount() === 0, 'physical HTTP settlement');
  assert.equal(getPublishedExecutionAdmission().getSnapshot().activeRuns, 0);
}
async function publish(name: string, code: string | undefined, tail?: string) {
  const created = await suite.workflowMutations.createWorkflowProjectItem('', name);
  const loaded = await suite.workflowStorageBackend.loadHostedProject(created.absolutePath);
  const original = suite.rivetNode.loadProjectFromString(loaded.contents);
  const project = isolationFixture(code);
  project.metadata.id = original.metadata.id;
  project.metadata.title = name;
  if (tail) addIsolationTail(project, project.metadata.mainGraphId!, tail);
  const contents = serializeProject(project);
  assert.equal(typeof contents, 'string');
  await suite.workflowStorageBackend.saveHostedProject({
    projectPath: created.absolutePath,
    contents: contents as string,
    datasetsContents: loaded.datasetsContents,
  });
  await suite.workflowMutations.publishWorkflowProjectItem(created.relativePath, { endpointName: name });
  return { ...created, project, datasetsContents: loaded.datasetsContents };
}
async function request(url: string, value: unknown, headers: Record<string, string> = {}) {
  const start = performance.now();
  const response = await fetch(url, {
    method: 'POST',
    body: JSON.stringify(value),
    headers: { 'Content-Type': 'application/json', ...headers },
    signal: AbortSignal.timeout(20_000),
  });
  const firstByteMs = performance.now() - start;
  const text = await response.text();
  return {
    status: response.status,
    body: (text ? JSON.parse(text) : undefined) as Record<string, unknown>,
    duration: Number(response.headers.get('x-duration-ms')),
    firstByteMs,
    fullMs: performance.now() - start,
  };
}
function withoutDuration(body: Record<string, unknown>) {
  const { durationMs: _duration, ...rest } = body;
  return rest;
}
const summarize = (values: number[]) => ({
  p50: percentile(values, 0.5),
  p95: percentile(values, 0.95),
  p99: percentile(values, 0.99),
});
function recordingFailures() {
  const metrics = getStudioMetrics().render();
  return ['dropped', 'failures'].map((name) =>
    Number(metrics.match(new RegExp(`^rivet_workflow_recording_persistence_${name}_total (\\d+)$`, 'm'))?.[1] ?? 0),
  );
}

try {
  await writeWorkflowEndpointAuthSettings({ requireBearerAuth: false });
  await child.prepare();
  const valuesProject = await publish(
    'pilot-values',
    `return { result: { type: 'any', value: {
    input: inputs.input.value, date: new Date('2026-01-02T03:04:05.000Z'),
    bytes: require('node:buffer').Buffer.from([1, 2, 3]),
    nested: { toJSON() { return { preserved: true }; } },
    setting: process.env.RIVET_PILOT_SETTING, header: context.headers.value['x-pilot'],
  } } };`,
  );
  await writeEnvironmentVariableSettings({
    variables: [{ name: 'RIVET_PILOT_SETTING', value: 'first', browserAccess: false }],
  });
  let baseline: Record<string, unknown> | undefined;
  for (const isolated of [false, true]) {
    await serverFor(isolated)(async ({ publishedBaseUrl }) => {
      const result = await request(`${publishedBaseUrl}/pilot-values`, { hello: 'world' }, { 'x-pilot': 'kept' });
      assert.equal(result.status, 200);
      if (isolated) assert.deepEqual(withoutDuration(result.body), baseline);
      else baseline = withoutDuration(result.body);
      assert.equal(result.body.setting, 'first');
      assert.equal(result.body.header, 'kept');
      await settled();
    });
  }
  await serverFor(true)(async ({ publishedBaseUrl }) => {
    await writeEnvironmentVariableSettings({
      variables: [{ name: 'RIVET_PILOT_SETTING', value: 'second', browserAccess: false }],
    });
    const refreshed = await request(`${publishedBaseUrl}/pilot-values`, {});
    assert.equal(refreshed.body.setting, 'second', 'A warm child must not freeze execution settings.');
    await settled();
    await writeWorkflowEndpointAuthSettings({ requireBearerAuth: true });
    const denied = await request(`${publishedBaseUrl}/pilot-values`, {});
    assert.equal(denied.status, 401);
    assert.equal(child.stats.active, 0, 'Authentication rejection must precede dispatch.');
    await writeWorkflowEndpointAuthSettings({ requireBearerAuth: false });
    const code = valuesProject.project.graphs[valuesProject.project.metadata.mainGraphId!]!.nodes.find(
      (node) => node.type === 'code',
    )!;
    (code.data as { code: string }).code = `return { result: { type: 'any', value: { revision: 2 } } };`;
    const contents = serializeProject(valuesProject.project);
    assert.equal(typeof contents, 'string');
    await suite.workflowStorageBackend.saveHostedProject({
      projectPath: valuesProject.absolutePath,
      contents: contents as string,
      datasetsContents: valuesProject.datasetsContents,
    });
    await suite.workflowMutations.publishWorkflowProjectItem(valuesProject.relativePath, {
      endpointName: 'pilot-values',
    });
    const replaced = await request(`${publishedBaseUrl}/pilot-values`, {});
    assert.equal(replaced.status, 200);
    assert.equal(replaced.body.revision, 2, 'A warm child must execute the newly published revision.');
    await settled();
  });
  await flushWorkflowExecutionRecordingPersistence();
  const catalog = await suite.workflowRecordings.listWorkflowRecordingWorkflows(suite.workflowsRoot);
  const workflow = catalog.workflows.find((entry) => entry.project.name === 'pilot-values');
  assert.ok(workflow, 'The real recording catalog must contain the endpoint.');
  const recordings = await suite.workflowRecordings.listWorkflowRecordingRunsPage(
    suite.workflowsRoot,
    workflow.workflowId,
    1,
    20,
    'all',
  );
  assert.equal(recordings.totalRuns, 4, 'Both drivers and the settings/revision refresh must persist recordings.');
  for (const run of recordings.runs) {
    const raw = await suite.workflowRecordings.readWorkflowRecordingArtifact(suite.workflowsRoot, run.id, 'recording');
    assert.ok(ExecutionRecorder.deserializeFromString(raw).events.length > 0);
    assert.equal(run.status, 'succeeded');
  }
  assert.equal(recordingMemory.snapshot().captures, 0);
  report.parity = {
    jsonCodec: true,
    freshSettings: true,
    publicationReplacement: true,
    authBeforeDispatch: true,
    durableRecordings: recordings.totalRuns,
  };
  console.log(JSON.stringify({ phase: 'endpoint-parity', ...report }));

  process.env.RIVET_RECORDINGS_ENABLED = 'false';
  if (productionRuntime) {
    process.env.RIVET_RECORDINGS_ENABLED = 'true';
    const called = await publish('pilot-child', IDENTITY_CODE);
    const caller = await publish('pilot-subgraph', IDENTITY_CODE);
    const graph = caller.project.graphs[caller.project.metadata.mainGraphId!]!;
    const index = graph.nodes.findIndex((node) => node.type === 'code');
    const call = SubGraphNodeImpl.create();
    call.id = graph.nodes[index]!.id;
    call.data.targetProjectId = called.project.metadata.id;
    call.data.targetVersion = 'published';
    call.data.graphId = called.project.metadata.mainGraphId!;
    call.data.targetBoundary = getGraphBoundary(called.project, call.data.graphId)!;
    graph.nodes[index] = call;
    for (const connection of graph.connections)
      if (connection.outputNodeId === call.id) connection.outputId = 'output' as typeof connection.outputId;
    await suite.workflowStorageBackend.saveHostedProject({
      projectPath: caller.absolutePath,
      contents: serializeProject(caller.project) as string,
      datasetsContents: caller.datasetsContents,
    });
    await suite.workflowMutations.publishWorkflowProjectItem(caller.relativePath, { endpointName: 'pilot-subgraph' });
    await serverFor(true)(async ({ publishedBaseUrl }) => {
      const result = await request(`${publishedBaseUrl}/pilot-subgraph`, { child: true });
      assert.equal(result.status, 200);
      assert.deepEqual(withoutDuration(result.body), { child: true });
      await settled();
    });
    await flushWorkflowExecutionRecordingPersistence();
    const childRuns = await suite.workflowRecordings.listWorkflowRecordingRunsPage(
      suite.workflowsRoot,
      called.project.metadata.id,
      1,
      20,
      'all',
      null,
      0,
      undefined,
      undefined,
      true,
    );
    assert.equal(childRuns.totalRuns, 1);
    const childRun = childRuns.runs[0]!;
    assert.equal(childRun.executionIdentity?.surface, 'subgraph_project');
    assert.equal(childRun.executionIdentity?.graphName, 'Isolation fixture');
    const childRecording = await suite.workflowRecordings.readWorkflowRecordingArtifact(
      suite.workflowsRoot,
      childRun.id,
      'recording',
    );
    assert.ok(ExecutionRecorder.deserializeFromString(childRecording).events.length > 0);
    assert.equal(recordingMemory.snapshot().captures, 0);
    report.subgraphCaptureTransfer = true;
    process.env.RIVET_RECORDINGS_ENABLED = 'false';
    await publish(
      'pilot-response',
      `
      const kind = inputs.input.value.kind;
      let value;
      if (kind === 'date') value = new Date('2026-01-02T03:04:05Z');
      else if (kind === 'buffer') value = require('node:buffer').Buffer.from([1, 2]);
      else if (kind === 'array') value = [0, false, null, new Date('2026-01-02T03:04:05Z')];
      else if (kind === 'null') value = null;
      else if (kind === 'undefined') value = undefined;
      else if (kind === 'false') value = false;
      else if (kind === 'zero') value = 0;
      else if (kind === 'empty') value = '';
      else if (kind === 'duration') value = { durationMs: 42, value: 'kept' };
      else if (kind === 'toJSON') value = { toJSON() { return { hadDuration: Number.isInteger(this.durationMs) }; } };
      else if (kind === 'emptyJson') value = { toJSON() { return undefined; } };
      else if (kind === 'nonEnumerable') {
        value = { value: 'kept' };
        Object.defineProperty(value, 'durationMs', { value: 42 });
      } else if (kind === 'cycle') { value = {}; value.self = value; }
      else if (kind === 'bigint') value = 1n;
      else if (kind === 'getter') value = { get failure() { throw new Error('getter failed'); } };
      else value = { toJSON() { throw new Error('toJSON failed'); } };
      return { result: { type: 'any', value } };`,
    );
    const failureBodies = new Map<string, Record<string, unknown>>();
    for (const isolated of [false, true])
      await serverFor(isolated)(async ({ publishedBaseUrl }) => {
        for (const kind of [
          'date',
          'buffer',
          'array',
          'null',
          'undefined',
          'false',
          'zero',
          'empty',
          'duration',
          'toJSON',
          'emptyJson',
          'nonEnumerable',
          'cycle',
          'bigint',
          'getter',
          'throwingToJSON',
        ]) {
          const result = await request(`${publishedBaseUrl}/pilot-response`, { kind });
          await settled();
          if (['cycle', 'bigint', 'getter', 'throwingToJSON'].includes(kind)) {
            assert.equal(result.status, 500, `${isolated ? 'isolated' : 'direct'} ${kind}`);
            if (isolated) assert.deepEqual(withoutDuration(result.body), failureBodies.get(kind));
            else failureBodies.set(kind, withoutDuration(result.body));
            continue;
          }
          assert.equal(result.status, 200, `${isolated ? 'isolated' : 'direct'} ${kind}`);
          const expected: Record<string, unknown> = {
            date: { durationMs: result.duration },
            buffer: { 0: 1, 1: 2, durationMs: result.duration },
            array: [0, false, null, '2026-01-02T03:04:05.000Z'],
            null: null,
            undefined: null,
            false: false,
            zero: 0,
            empty: '',
            duration: { durationMs: 42, value: 'kept' },
            toJSON: { hadDuration: true },
            emptyJson: undefined,
            nonEnumerable: { value: 'kept' },
          };
          assert.deepEqual(result.body, expected[kind], `${isolated ? 'isolated' : 'direct'} ${kind}`);
        }
      });
    process.env.RIVET_WORKFLOW_EXECUTION_DEBUG_HEADERS = 'true';
    process.env.RIVET_CODE_RUNNER_TELEMETRY = 'true';
    try {
      await serverFor(true)(async ({ publishedBaseUrl }) => {
        const response = await fetch(`${publishedBaseUrl}/pilot-response`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{"kind":"toJSON"}',
        });
        assert.equal(response.status, 200);
        await response.text();
        assert.equal(response.headers.get('x-code-runner-calls'), '1');
        assert.equal(response.headers.get('x-code-runner-prepare-calls'), '1');
        assert.match(response.headers.get('x-code-runner-cache')!, /^enabled;size=[1-9]\d*$/);
        await settled();
      });
    } finally {
      delete process.env.RIVET_WORKFLOW_EXECUTION_DEBUG_HEADERS;
      delete process.env.RIVET_CODE_RUNNER_TELEMETRY;
    }
    report.responseContracts = 16;
    report.childTelemetry = true;
  }
  const releasePath = path.join(suite.tempRoot, 'release-tail');
  const enteredPath = path.join(suite.tempRoot, 'entered-tail');
  await publish(
    'pilot-tail',
    IDENTITY_CODE,
    `
    const fs = require('node:fs');
    fs.writeFileSync(inputs.input.value.entered, 'entered');
    while (!fs.existsSync(inputs.input.value.release)) await new Promise(resolve => setTimeout(resolve, 5));
    return { result: { type: 'any', value: true } };
  `,
  );
  await serverFor(true)(async ({ publishedBaseUrl, apiBaseUrl }) => {
    try {
      const response = await request(`${publishedBaseUrl}/pilot-tail`, { entered: enteredPath, release: releasePath });
      assert.equal(response.status, 200);
      await until(
        () =>
          fs.stat(enteredPath).then(
            () => true,
            () => false,
          ),
        'actual tail Code entry',
      );
      assert.equal(getActiveHttpExecutionCount(), 1);
      assert.equal(child.stats.active, 1);
      const rejected = await request(`${publishedBaseUrl}/pilot-values`, {});
      assert.equal(rejected.status, 429, 'Foreground response must retain capacity until the graph settles.');
      const live = await fetch(`${apiBaseUrl}/tree`, { signal: AbortSignal.timeout(2000) });
      assert.equal(live.status, 200, 'The real API remains responsive while the child owns tail work.');
    } finally {
      await fs.writeFile(releasePath, 'release');
      await settled();
    }
  });
  report.tailOwnership = true;
  console.log(JSON.stringify({ phase: 'tail-ownership', passed: true }));

  if (measure) {
    process.env.RIVET_RECORDINGS_ENABLED = measureRecordings ? 'true' : 'false';
    report.recordingEnabled = measureRecordings;
    const cases = [
      { name: 'pilot-no-code', code: undefined },
      { name: 'pilot-trivial', code: IDENTITY_CODE },
    ];
    const measured = [];
    for (const fixture of cases) {
      await publish(fixture.name, fixture.code);
      const samples = {
        direct: { firstByte: [] as number[], full: [] as number[] },
        process: { firstByte: [] as number[], full: [] as number[] },
      };
      const pairs: Array<Record<string, unknown>> = [];
      for (let pair = 0; pair < 5; pair++) {
        const blocks: Record<string, unknown> = {};
        for (const isolated of pair % 2 ? [true, false] : [false, true]) {
          const mode = isolated ? 'process' : 'direct';
          await serverFor(isolated)(async ({ publishedBaseUrl }) => {
            const failuresBefore = recordingFailures();
            const endpoint = `${publishedBaseUrl}/${fixture.name}`;
            for (let warm = 0; warm < 50; warm++) {
              assert.equal((await request(endpoint, { value: 42 })).status, 200);
              await settled();
              if (measureRecordings) await flushWorkflowExecutionRecordingPersistence();
            }
            const firstByte: number[] = [];
            const full: number[] = [];
            const blockStart = performance.now();
            for (let index = 0; index < samplesPerPair; index++) {
              const result = await request(endpoint, { value: 42 });
              assert.equal(result.status, 200);
              if (fixture.code) assert.equal(result.body.value, 42);
              await settled();
              if (measureRecordings) await flushWorkflowExecutionRecordingPersistence();
              firstByte.push(result.firstByteMs);
              full.push(result.fullMs);
            }
            const blockMs = performance.now() - blockStart;
            assert.deepEqual(
              recordingFailures(),
              failuresBefore,
              'A measurement cannot hide dropped or failed recording writes.',
            );
            assert.equal(recordingMemory.snapshot().captures, 0);
            samples[mode].firstByte.push(...firstByte);
            samples[mode].full.push(...full);
            blocks[mode] = {
              firstByteMs: summarize(firstByte),
              fullMs: summarize(full),
              rootsPerSecond: (samplesPerPair * 1000) / blockMs,
            };
          });
        }
        pairs.push(blocks);
        console.log(JSON.stringify({ phase: 'measured-pair', fixture: fixture.name, pair: pair + 1, blocks }));
      }
      const direct = { firstByteMs: summarize(samples.direct.firstByte), fullMs: summarize(samples.direct.full) };
      const processResult = {
        firstByteMs: summarize(samples.process.firstByte),
        fullMs: summarize(samples.process.full),
      };
      const latencyIncreased = (['p50', 'p95', 'p99'] as const).some(
        (p) => processResult.firstByteMs[p] > direct.firstByteMs[p] || processResult.fullMs[p] > direct.fullMs[p],
      );
      measured.push({
        fixture: fixture.name,
        samplesPerPath: samples.direct.full.length,
        p99SampleMinimumMet: samples.direct.full.length >= 10_000,
        direct,
        process: processResult,
        latencyIncreased,
        pairs,
      });
      rawSamples.push({ fixture: fixture.name, samples });
    }
    report.measurements = measured;
    report.noSlowdown = measured.every((result) => !result.latencyIncreased) ? 'not-established' : 'failed';
    // Even a favorable point estimate is not the simultaneous-confidence gate.
    // A regression rejects the candidate; no result here authorizes activation.
    if (report.noSlowdown === 'failed') process.exitCode = 2;
  }

  process.env.RIVET_RECORDINGS_ENABLED = 'false';
  const loopPath = path.join(suite.tempRoot, 'entered-loop');
  await publish(
    'pilot-loop',
    `const nativeChild = ${productionRuntime} ? require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(()=>{}, 1000)'], { detached: true, stdio: 'ignore', windowsHide: true }) : null;
    let entered = false;
    while (true) { if (!entered) { require('node:fs').writeFileSync(inputs.input.value.entered, JSON.stringify({ nativePid: nativeChild?.pid })); entered = true; } }`,
  );
  await serverFor(true)(async ({ publishedBaseUrl, apiBaseUrl }) => {
    const pending = request(`${publishedBaseUrl}/pilot-loop`, { entered: loopPath });
    void pending.catch(() => undefined);
    try {
      await until(
        () =>
          fs.stat(loopPath).then(
            () => true,
            () => false,
          ),
        'actual synchronous Code entry',
      );
      assert.equal(getActiveHttpExecutionCount(), 1);
      const live = await fetch(`${apiBaseUrl}/tree`, { signal: AbortSignal.timeout(2000) });
      assert.equal(live.status, 200);
      assert.equal(child.stats.active, 1);
    } finally {
      abortActiveHttpExecutions(new Error('Owned pilot shutdown.'));
      assert.equal((await pending).status, 500);
      await settled();
    }
    assert.equal(child.stats.active, 0, 'The cancelled root must physically settle before releasing its slot.');
    if (child instanceof HostedExecutionSupervisor) {
      const marker = await fs.readFile(loopPath, 'utf8');
      const { nativePid } = JSON.parse(marker) as { nativePid: number };
      assert.ok(Number.isSafeInteger(nativePid) && nativePid > 0);
      assert.throws(() => process.kill(nativePid, 0), { code: 'ESRCH' }, 'Detached native work must have exited.');
      const replacementStarted = performance.now();
      const replacementStates: Array<Record<string, unknown>> = [];
      try {
        await until(() => {
          const stats = child.stats;
          if (
            JSON.stringify(replacementStates.at(-1)?.stats) !== JSON.stringify(stats) &&
            replacementStates.length < 32
          )
            replacementStates.push({ elapsedMs: performance.now() - replacementStarted, stats });
          return stats.ready === 1;
        }, 'a ready replacement after confirmed process exit');
      } finally {
        console.log(
          JSON.stringify({
            phase: 'replacement-readiness',
            elapsedMs: performance.now() - replacementStarted,
            observations: replacementStates,
            final: child.stats,
          }),
        );
      }
      const recovered = await request(`${publishedBaseUrl}/pilot-values`, { afterCancellation: true });
      assert.equal(recovered.status, 200);
      assert.deepEqual(withoutDuration(recovered.body), { revision: 2 });
      await settled();
      assert.equal(await fs.readFile(loopPath, 'utf8'), marker, 'Replacement must not replay the cancelled root.');
      report.replacementWithoutReplay = true;
    } else assert.equal(child.stats.workers, 0, 'The prototype slot is released only after the child exits.');
  });
  report.loopIsolationAndConfirmedExit = true;
  console.log(JSON.stringify({ phase: 'complete', ...report }));
  if (reportPath) await fs.writeFile(reportPath, JSON.stringify({ ...report, rawSamples }) + '\n');
} finally {
  await child.close();
  await settled();
  await flushWorkflowExecutionRecordingPersistence();
  await suite.cleanupWorkflowSuite();
}
