import { ExecutionRecorder, serializeProject } from '@valerypopoff/rivet2-node';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { abortActiveHttpExecutions, getActiveHttpExecutionCount } from '../../active-http-executions.js';
import { getExpectedProxyAuthToken } from '../../auth.js';
import { HostedExecutionRuntime } from '../../hosted-execution/runtime.js';
import { recordingMemory } from '../../routes/workflows/recording-memory.js';
import { createManagedWorkflowSuiteHarness } from '../../tests/helpers/managed-workflow-suite-harness.js';
import { createWorkflowExecutionServerHarness } from '../../tests/helpers/workflow-api-harness.js';
import { isolationFixture } from './fixtures.js';

// A bounded real-endpoint capacity screen; never a release qualification by itself.
const arg = (name: string) => process.argv.find((value) => value.startsWith(`--${name}=`))?.slice(name.length + 3);
const workers = Number(arg('workers'));
const budgetMiB = Number(arg('budget-mib'));
const payloadKiB = Number(arg('payload-kib') ?? 256);
const scope = arg('scope') ?? 'published';
const busy = process.argv.includes('--busy');
const direct = process.argv.includes('--direct');
assert.ok(!direct || scope === 'published', 'The unbounded direct control runtime is not a four-worker baseline.');
assert.ok(!(direct && busy), 'A non-yielding direct baseline would block its own release gate.');
assert.ok(
  scope === 'published' || (scope === 'control' && workers === 4),
  'Control capacity is fixed at four workers.',
);
assert.ok(Number.isSafeInteger(workers) && workers >= 1 && workers <= 32, 'Supply --workers=1..32.');
assert.ok(Number.isSafeInteger(budgetMiB) && budgetMiB >= 1024, 'Supply --budget-mib>=1024.');
assert.ok(Number.isSafeInteger(payloadKiB) && payloadKiB >= 0 && payloadKiB <= 8192);
assert.equal(process.platform, 'linux', 'Run the bounded memory screen in the Linux image.');
process.env.RIVET_PUBLISHED_EXECUTION_ADMISSION_MODE = 'enforce';
process.env.RIVET_PUBLISHED_EXECUTION_MAX_ACTIVE_RUNS = String(workers);
process.env.RIVET_RECORDINGS_ENABLED = 'true';
process.env.RIVET_KEY = 'owned-capacity-screen';
const suite = await createManagedWorkflowSuiteHarness();
process.env.RIVET_RUNTIME_LIBRARIES_ROOT = suite.runtimeLibrariesRoot;
const supervisor = new HostedExecutionRuntime(scope === 'published' ? 'execution' : 'control', workers);
const release = path.join(suite.tempRoot, 'release');
let peakBytes = 0;
let headroomFailure = false;
let sampling = false;
async function memoryPeak(): Promise<number> {
  let peakPath = '/sys/fs/cgroup/memory.peak';
  const current = await fs.readFile('/sys/fs/cgroup/memory.current', 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    peakPath = '/sys/fs/cgroup/memory/memory.max_usage_in_bytes';
    return fs.readFile('/sys/fs/cgroup/memory/memory.usage_in_bytes', 'utf8');
  });
  const peak = await fs.readFile(peakPath, 'utf8');
  const values = [Number(current.trim()), Number(peak.trim())];
  assert.ok(
    values.every((value) => Number.isSafeInteger(value) && value >= 0),
    'Invalid kernel memory counters.',
  );
  return Math.max(...values);
}
const sample = async () => {
  if (sampling || process.platform !== 'linux') return;
  sampling = true;
  try {
    peakBytes = Math.max(peakBytes, await memoryPeak());
    if (!headroomFailure && peakBytes > (budgetMiB - 256) * 1024 ** 2) {
      headroomFailure = true;
      supervisor.beginDrain();
      abortActiveHttpExecutions(new Error('Capacity screen reached its memory reserve.'));
      await fs.writeFile(release, 'release');
    }
  } finally {
    sampling = false;
  }
};
const timer = setInterval(() => {
  void sample().catch(() => {
    headroomFailure = true;
    supervisor.beginDrain();
  });
}, 50);
const report: Record<string, unknown> = {
  workers,
  budgetMiB,
  payloadKiB,
  scope,
  busy,
  direct,
  runtime: process.version,
  productionQualified: false,
};
const until = async (predicate: () => Promise<boolean> | boolean, draining = false) => {
  const deadline = performance.now() + 20_000;
  while (!(await predicate())) {
    if (headroomFailure && !draining) throw new Error('Memory reserve exhausted.');
    assert.ok(performance.now() < deadline, 'Capacity fixture did not reach its checkpoint.');
    await delay(10);
  }
};
try {
  await suite.initialize();
  const created = await suite.workflowMutations.createWorkflowProjectItem('', 'capacity');
  const loaded = await suite.workflowStorageBackend.loadHostedProject(created.absolutePath);
  const project = isolationFixture(
    `return { result: { type: 'any', value: { ...inputs.input.value, payload: 'x'.repeat(${payloadKiB * 1024}) } } };`,
    2,
  );
  project.metadata.id = suite.rivetNode.loadProjectFromString(loaded.contents).metadata.id;
  const nodes = project.graphs[project.metadata.mainGraphId!]!.nodes.filter((node) => node.type === 'code');
  (nodes[1]!.data as { code: string }).code = `
    const fs = require('node:fs');
    fs.writeFileSync(inputs.input.value.marker, 'entered');
    while (!fs.existsSync(inputs.input.value.release)) ${busy ? '{}' : 'await new Promise(resolve => setTimeout(resolve, 25));'}
    return { result: { type: 'number', value: inputs.input.value.payload.length } };`;
  await suite.workflowStorageBackend.saveHostedProject({
    projectPath: created.absolutePath,
    contents: serializeProject(project) as string,
    datasetsContents: loaded.datasetsContents,
  });
  await suite.workflowMutations.publishWorkflowProjectItem(created.relativePath, { endpointName: 'capacity' });
  if (!direct) await supervisor.prepare();
  await sample();
  const routers = suite.workflowExecution.createWorkflowExecutionRouters(
    direct ? undefined : supervisor.sessionFactory,
  );
  const { workflowsRouter } = await import('../../routes/workflows/index.js');
  const server = createWorkflowExecutionServerHarness({
    initializeWorkflowStorage: suite.workflowStorageBackend.initializeWorkflowStorage,
    workflowsRouter,
    ...routers,
  });
  await server(async ({ publishedBaseUrl, latestBaseUrl, apiBaseUrl }) => {
    const baseUrl = scope === 'published' ? publishedBaseUrl : latestBaseUrl;
    const markers = Array.from({ length: workers }, (_, index) => path.join(suite.tempRoot, `entered-${index}`));
    const request = (marker: string) =>
      fetch(`${baseUrl}/capacity`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer owned-capacity-screen',
          ...(scope === 'control' ? { 'x-rivet-proxy-auth': getExpectedProxyAuthToken() } : {}),
        },
        body: JSON.stringify({ marker, release }),
        signal: AbortSignal.timeout(30_000),
      });
    const runs = markers.map(request);
    void Promise.all(runs).catch(() => undefined);
    try {
      await until(async () =>
        (
          await Promise.all(
            markers.map((marker) =>
              fs.stat(marker).then(
                () => true,
                () => false,
              ),
            ),
          )
        ).every(Boolean),
      );
      assert.equal(getActiveHttpExecutionCount(), workers);
      const rejected = await request(path.join(suite.tempRoot, 'rejected'));
      assert.equal(rejected.status, scope === 'published' ? 429 : 503);
      assert.equal(rejected.headers.get('retry-after'), '1');
      const controlStarted = performance.now();
      assert.equal((await fetch(`${apiBaseUrl}/tree`, { signal: AbortSignal.timeout(2000) })).status, 200);
      report.controlResponseMs = performance.now() - controlStarted;
      report.accepted = workers;
      report.admissionPreserved = true;
      report.controlResponsive = true;
    } finally {
      await fs.writeFile(release, 'release');
      const settled = await Promise.all(runs);
      for (const response of settled) {
        assert.equal(response.status, 200, await response.clone().text());
        const body = (await response.json()) as { output: { value: number } };
        assert.equal(body.output.value, payloadKiB * 1024);
      }
    }
    await until(() => getActiveHttpExecutionCount() === 0);
    await suite.workflowRecordings.flushWorkflowExecutionRecordingPersistence();
    const catalog = await suite.workflowRecordings.listWorkflowRecordingWorkflows(suite.workflowsRoot);
    const workflow = catalog.workflows.find((entry) => entry.project.name === 'capacity');
    assert.ok(workflow);
    const page = await suite.workflowRecordings.listWorkflowRecordingRunsPage(
      suite.workflowsRoot,
      workflow.workflowId,
      1,
      100,
      'all',
    );
    assert.equal(page.totalRuns, workers);
    for (const run of page.runs) {
      const raw = await suite.workflowRecordings.readWorkflowRecordingArtifact(
        suite.workflowsRoot,
        run.id,
        'recording',
      );
      assert.ok(ExecutionRecorder.deserializeFromString(raw).events.length > 0);
    }
    assert.equal(recordingMemory.snapshot().captures, 0);
    report.recordings = page.totalRuns;
  });
  assert.equal(headroomFailure, false, 'Capacity exceeded the reserved memory headroom.');
  report.status = 'passed';
} catch (error) {
  report.status = 'failed';
  report.error = error instanceof Error ? error.message : String(error);
  process.exitCode = 2;
} finally {
  clearInterval(timer);
  while (sampling) await delay(1);
  await fs.writeFile(release, 'release');
  try {
    await until(() => getActiveHttpExecutionCount() === 0, true);
  } finally {
    await supervisor.close();
    await suite.workflowRecordings.flushWorkflowExecutionRecordingPersistence();
    await suite.cleanupWorkflowSuite();
  }
  peakBytes = Math.max(peakBytes, await memoryPeak());
  if (peakBytes > (budgetMiB - 256) * 1024 ** 2) {
    report.status = 'failed';
    report.error ??= 'Capacity exceeded the reserved memory headroom.';
    process.exitCode = 2;
  }
  report.peakBytes = peakBytes;
  console.log(JSON.stringify(report));
  if (arg('report')) await fs.writeFile(arg('report')!, JSON.stringify(report) + '\n');
}
