import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { ExecutionRecorder } from '@valerypopoff/rivet2-node';
import { ExecutionWorker, HostedExecutionSupervisor } from '../../hosted-execution/supervisor.js';
import { ExecutionStartupBudget } from '../../hosted-execution/startup-budget.js';
import { HostedExecutionCapacityError } from '../../hosted-execution/capacity-error.js';
import { createIsolatedEndpointSession } from '../../hosted-execution/endpoint-session.js';
import { getExpectedProxyAuthToken } from '../../auth.js';
import { recordingMemory } from '../../routes/workflows/recording-memory.js';
import { createManagedWorkflowSuiteHarness } from '../../tests/helpers/managed-workflow-suite-harness.js';
import { createWorkflowExecutionServerHarness } from '../../tests/helpers/workflow-api-harness.js';
import { isolationFixture } from './fixtures.js';

// The driver bundles fixture helpers only, keeping these runtime imports bound
// to the tested image. Never run this against an existing deployment/database.
const arg = (name: string) => process.argv.find((value) => value.startsWith(`--${name}=`))?.slice(name.length + 3);
const workers = Number(arg('workers') ?? 16);
const startups = Number(arg('startups') ?? 2);
const budgetMiB = Number(arg('budget-mib') ?? 4096);
const policy = arg('policy') ?? 'adaptive';
const scope = arg('scope') ?? 'published';
const short = process.argv.includes('--short');
const transitions = process.argv.includes('--transitions');
assert.equal(process.platform, 'linux');
assert.ok(Number.isInteger(workers) && workers >= 1 && workers <= 32);
assert.ok([2, 4].includes(startups));
assert.ok(['adaptive', 'warm'].includes(policy));
assert.ok(scope === 'published' || (scope === 'control' && workers === 4));
assert.ok(Number.isInteger(budgetMiB) && budgetMiB >= 1024);
const storage = JSON.parse(await fs.readFile('/qualification/storage.json', 'utf8'));
process.env.RIVET_PUBLISHED_EXECUTION_ADMISSION_MODE = 'enforce';
process.env.RIVET_PUBLISHED_EXECUTION_MAX_ACTIVE_RUNS = String(workers);
process.env.RIVET_RECORDINGS_ENABLED = 'true';
process.env.RIVET_KEY = 'owned-adaptive-pool-study';
const suite = await createManagedWorkflowSuiteHarness(storage);
process.env.RIVET_RUNTIME_LIBRARIES_ROOT = suite.runtimeLibrariesRoot;
const pool = new HostedExecutionSupervisor({
  size: workers,
  semiSpaceSizeMb: 8,
  startups: new ExecutionStartupBudget(startups),
});
const starts: number[] = [],
  waits: number[] = [];
const observed = new WeakSet<ExecutionWorker>(),
  retired = new WeakSet<ExecutionWorker>();
let started = 0,
  exits = 0,
  peakBytes = 0,
  maxWarming = 0,
  maxPhysical = 0;
let failed: Error | undefined;
const originalPrepare = ExecutionWorker.prototype.prepare;
const originalRun = ExecutionWorker.prototype.run;
const originalRetire = ExecutionWorker.prototype.retire;
ExecutionWorker.prototype.prepare = function () {
  const prepared = originalPrepare.call(this);
  if (!observed.has(this)) {
    observed.add(this);
    started++;
    const began = performance.now();
    void prepared.then(
      () => starts.push(performance.now() - began),
      () => {},
    );
  }
  return prepared;
};
ExecutionWorker.prototype.run = function (...args) {
  waits.push(Number(process.hrtime.bigint() - args[1].requestStartedNs) / 1e6);
  return originalRun.apply(this, args);
};
ExecutionWorker.prototype.retire = function (...args) {
  const done = originalRetire.apply(this, args);
  void done.then(
    () => {
      if (!retired.has(this)) {
        retired.add(this);
        exits++;
      }
    },
    () => {},
  );
  return done;
};
const quantiles = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    count: sorted.length,
    p50: sorted[Math.floor((sorted.length - 1) * 0.5)] ?? 0,
    p95: sorted[Math.floor((sorted.length - 1) * 0.95)] ?? 0,
    max: sorted.at(-1) ?? 0,
  };
};
const snapshots: Record<string, unknown>[] = [],
  phases: Record<string, unknown>[] = [];
async function sample(label?: string) {
  const current = Number(
    await fs.readFile('/sys/fs/cgroup/memory.current', 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return fs.readFile('/sys/fs/cgroup/memory/memory.usage_in_bytes', 'utf8');
    }),
  );
  const stat = await fs.readFile('/sys/fs/cgroup/memory.stat', 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return fs.readFile('/sys/fs/cgroup/memory/memory.stat', 'utf8');
  });
  const anon = Number(stat.match(/^(?:anon|total_rss) (\d+)$/m)?.[1]);
  peakBytes = Math.max(peakBytes, current);
  maxWarming = Math.max(maxWarming, pool.stats.warming);
  maxPhysical = Math.max(maxPhysical, pool.stats.workers);
  if (current > (budgetMiB - 128) * 1024 ** 2) failed ??= new Error('Memory safety reserve reached.');
  if (label)
    snapshots.push({ label, memoryBytes: current, anonymousBytes: anon, stats: pool.stats, starts: started, exits });
}
async function until(ready: () => Promise<boolean> | boolean, timeoutMs = 30_000) {
  const deadline = performance.now() + timeoutMs;
  while (!(await ready())) {
    if (failed) throw failed;
    assert.ok(performance.now() < deadline, 'Qualification checkpoint deadline exceeded.');
    await delay(10);
  }
}
async function quiet(label: string, milliseconds: number) {
  const deadline = performance.now() + milliseconds;
  while (performance.now() < deadline) {
    // Same admission-before-empty-claim lifecycle as durable consumers. No
    // process work is submitted, and the live HTTP owner remains installed.
    try {
      pool.reserveLease().dispose();
    } catch (error) {
      if (!(error instanceof HostedExecutionCapacityError)) throw error;
    }
    await sample();
    await delay(100);
  }
  await sample(label);
  console.log(JSON.stringify({ checkpoint: label, stats: pool.stats }));
}
const report: Record<string, unknown> = {
  policy,
  workers,
  startups,
  budgetMiB,
  scope,
  short,
  node: process.version,
  snapshots,
  phases,
};
let sampled = false;
const timer = setInterval(() => {
  if (sampled) return;
  sampled = true;
  void sample()
    .catch((error: Error) => {
      failed ??= error;
    })
    .finally(() => {
      sampled = false;
    });
}, 50);
try {
  await suite.initialize();
  const created = await suite.workflowMutations.createWorkflowProjectItem('', 'adaptive-pool-study');
  const loaded = await suite.workflowStorageBackend.loadHostedProject(created.absolutePath);
  const project = isolationFixture(`const fs = require('node:fs');
    fs.writeFileSync(inputs.input.value.marker, 'entered');
    while (!fs.existsSync(inputs.input.value.release)) await new Promise(resolve => setTimeout(resolve, 20));
    return { result: { type: 'number', value: 42 } };`);
  project.metadata.id = suite.rivetNode.loadProjectFromString(loaded.contents).metadata.id;
  await suite.workflowStorageBackend.saveHostedProject({
    projectPath: created.absolutePath,
    contents: suite.rivetNode.serializeProject(project) as string,
    datasetsContents: loaded.datasetsContents,
  });
  await suite.workflowMutations.publishWorkflowProjectItem(created.relativePath, { endpointName: 'adaptive-study' });
  const prepareBegan = performance.now();
  await pool.prepare();
  report.prepareMs = performance.now() - prepareBegan;
  assert.equal(pool.stats.ready, policy === 'warm' ? workers : 1);
  await quiet('initial-idle', short ? 5_000 : 31_000);
  const routers = suite.workflowExecution.createWorkflowExecutionRouters(createIsolatedEndpointSession(pool));
  const { workflowsRouter } = await import('../../routes/workflows/index.js');
  const server = createWorkflowExecutionServerHarness({
    initializeWorkflowStorage: suite.workflowStorageBackend.initializeWorkflowStorage,
    workflowsRouter,
    ...routers,
  });
  let successful = 0;
  await server(async ({ publishedBaseUrl, latestBaseUrl, apiBaseUrl }) => {
    const baseUrl = scope === 'published' ? publishedBaseUrl : latestBaseUrl;
    let sequence = 0;
    async function burst(count: number, name: string, checkCeiling = false) {
      const id = ++sequence;
      const release = path.join(suite.tempRoot, `release-${id}`);
      const markers = Array.from({ length: count }, (_, index) => path.join(suite.tempRoot, `entered-${id}-${index}`));
      const began = performance.now(),
        waitStart = waits.length,
        startCount = started,
        exitCount = exits;
      const request = (marker: string, signal?: AbortSignal) =>
        fetch(`${baseUrl}/adaptive-study`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: 'Bearer owned-adaptive-pool-study',
            ...(scope === 'control' ? { 'x-rivet-proxy-auth': getExpectedProxyAuthToken() } : {}),
          },
          body: JSON.stringify({ marker, release }),
          signal: signal ?? AbortSignal.timeout(60_000),
        });
      const requests = markers.map((marker) => request(marker));
      void Promise.all(requests).catch(() => {});
      let rejected: Error | undefined;
      for (const request of requests)
        void request.then(
          async (response) => {
            if (!response.ok)
              rejected ??= new Error(`Fixture request rejected: ${response.status} ${await response.clone().text()}`);
          },
          (error: Error) => {
            rejected ??= error;
          },
        );
      let reached = 0;
      try {
        await until(async () => {
          if (rejected) throw rejected;
          return (
            await Promise.all(
              markers.map((marker) =>
                fs.stat(marker).then(
                  () => true,
                  () => false,
                ),
              ),
            )
          ).every(Boolean);
        });
        reached = performance.now() - began;
        if (checkCeiling) {
          const overload = await request(path.join(suite.tempRoot, `overload-${id}`));
          assert.equal(overload.status, scope === 'published' ? 429 : 503);
          assert.equal(overload.headers.get('retry-after'), '1');
        }
        assert.equal((await fetch(`${apiBaseUrl}/tree`, { signal: AbortSignal.timeout(2000) })).status, 200);
        pool.checkHealth();
        await sample(`${name}-active`);
      } finally {
        await fs.writeFile(release, 'release');
        const settled = await Promise.all(requests);
        for (const response of settled) {
          assert.equal(response.status, 200, await response.clone().text());
          assert.equal(((await response.json()) as { output: { value: number } }).output.value, 42);
          successful++;
        }
      }
      // Foreground HTTP delivery precedes required recording handoff. Wait for
      // the real lease release before starting an idle observation window.
      await until(() => pool.stats.active === 0);
      phases.push({
        name,
        count,
        allEnteredMs: reached,
        completeMs: performance.now() - began,
        dispatchMs: quantiles(waits.slice(waitStart)),
        starts: started - startCount,
        exits: exits - exitCount,
      });
      console.log(JSON.stringify({ checkpoint: name, allEnteredMs: reached, stats: pool.stats }));
    }
    await burst(1, 'single');
    await burst(workers, 'cold-ceiling', true);
    if (!short) {
      await quiet('before-grace-expiry', 29_000);
      await burst(workers, 'nearby-ceiling');
    }
    await quiet('after-grace-expiry', 31_000);
    assert.equal(pool.stats.ready, policy === 'warm' ? workers : 1);
    if (!short) await burst(workers, 'after-retirement-ceiling');
    await suite.workflowRecordings.flushWorkflowExecutionRecordingPersistence();
    const catalog = await suite.workflowRecordings.listWorkflowRecordingWorkflows(suite.workflowsRoot);
    const workflow = catalog.workflows.find((entry) => entry.project.name === 'adaptive-pool-study');
    assert.ok(workflow);
    const page = await suite.workflowRecordings.listWorkflowRecordingRunsPage(
      suite.workflowsRoot,
      workflow.workflowId,
      1,
      100,
      'all',
    );
    assert.equal(page.totalRuns, successful);
    for (const entry of page.runs) {
      const raw = await suite.workflowRecordings.readWorkflowRecordingArtifact(
        suite.workflowsRoot,
        entry.id,
        'recording',
      );
      assert.ok(ExecutionRecorder.deserializeFromString(raw).events.length);
    }
    assert.equal(recordingMemory.snapshot().captures, 0);
    report.recordings = successful;
    if (transitions) {
      assert.equal(policy, 'adaptive');
      await quiet('before-startup-shutdown', 31_000);
      const definition = { key: 'startup-shutdown', project, projectPath: created.absolutePath };
      const request = {
        inputs: {
          input: {
            type: 'any' as const,
            value: {
              marker: path.join(suite.tempRoot, 'shutdown-marker'),
              release: path.join(suite.tempRoot, 'never-released'),
            },
          },
        },
        context: {},
        environment: {},
        recording: false,
        recordingOptions: {},
        correlationId: 'startup-shutdown',
        requestStartedNs: process.hrtime.bigint(),
      };
      const services = { datasetProvider: new suite.rivetNode.InMemoryDatasetProvider([]) };
      const warm = pool.run(definition, request, services);
      void warm.catch(() => {});
      const cancel = new AbortController();
      const cold = pool.run(
        definition,
        { ...request, correlationId: 'cancelled-cold' },
        services,
        undefined,
        cancel.signal,
      );
      assert.ok(pool.stats.warming > 0, 'The real Linux startup transition must be exercised.');
      cancel.abort(new Error('Qualification cancelled cold work'));
      assert.equal((await cold).invoked, false);
      pool.beginDrain();
      await pool.close();
      await warm.catch(() => {});
      assert.equal(pool.stats.workers, 0);
      assert.equal(pool.stats.active, 0);
      report.startupCancellationAndShutdown = true;

      const draining = new HostedExecutionSupervisor({ size: 3, semiSpaceSizeMb: 8 });
      try {
        await draining.prepare();
        const lateClaim = draining.reserveLease();
        const accepted = [draining.run(definition, request, services), draining.run(definition, request, services)];
        draining.beginDrain();
        assert.throws(() => draining.reserve(), /draining/);
        accepted.push(lateClaim.run(definition, request, services));
        const settlement = Promise.all(accepted);
        assert.ok(draining.stats.waiting > 0, 'Graceful drain must cover real cold waits.');
        await fs.writeFile(request.inputs.input.value.release, 'release');
        for (const value of await settlement) {
          assert.equal(value.invoked, true);
          assert.equal(value.status, 'succeeded');
        }
        lateClaim.dispose();
        assert.equal(draining.stats.active, 0);
        assert.equal(draining.stats.workers, 3, 'Draining must not launch an additional spare.');
        report.gracefulDrainKeepsAdmittedColdWork = true;
      } finally {
        await draining.close();
      }

      const resizing = new HostedExecutionSupervisor({ size: 2, semiSpaceSizeMb: 8 });
      const leases: ReturnType<HostedExecutionSupervisor['reserveLease']>[] = [];
      const measuredRun = ExecutionWorker.prototype.run;
      const retained: { worker?: ExecutionWorker } = {};
      try {
        await resizing.prepare();
        await resizing.run(definition, { ...request, requestStartedNs: process.hrtime.bigint() }, services);
        await until(() => resizing.stats.ready === 2);
        leases.push(resizing.reserveLease(), resizing.reserveLease());
        await resizing.resize(1);
        assert.equal(resizing.stats.workers, 1, 'Empty claims must not retain physical capacity after reduction.');
        ExecutionWorker.prototype.run = function (...args) {
          retained.worker = this;
          return measuredRun.apply(this, args);
        };
        const root = () =>
          leases[0]!.run(definition, { ...request, requestStartedNs: process.hrtime.bigint() }, services);
        assert.equal((await root()).status, 'succeeded');
        assert.equal(resizing.stats.workers, 1, 'An unused old claim must not allow an extra spare.');
        await resizing.resize(2);
        assert.equal((await root()).status, 'succeeded');
        await until(() => resizing.stats.ready === 1);
        assert.ok(retained.worker);
        await retained.worker.retire(new Error('Qualification: retained worker loss before reduction.'));
        await resizing.resize(1);
        assert.ok(resizing.stats.workers <= 1, 'An idle process cannot overlap a retained replacement at capacity.');
        assert.equal((await root()).status, 'succeeded');
        assert.equal(resizing.stats.workers, 1);
        report.resizeAndRetainedRecovery = true;
      } finally {
        ExecutionWorker.prototype.run = measuredRun;
        leases.forEach((lease) => lease.dispose());
        await resizing.close();
      }
    }
  });
  if (failed) throw failed;
  assert.ok(maxPhysical <= workers);
  if (policy === 'adaptive') assert.ok(maxWarming <= startups);
  report.status = 'passed';
} catch (error) {
  report.status = 'failed';
  report.error = error instanceof Error ? error.stack : String(error);
  process.exitCode = 2;
} finally {
  clearInterval(timer);
  await pool.close();
  assert.equal(pool.stats.workers, 0);
  await suite.cleanupWorkflowSuite();
  ExecutionWorker.prototype.prepare = originalPrepare;
  ExecutionWorker.prototype.run = originalRun;
  ExecutionWorker.prototype.retire = originalRetire;
  Object.assign(report, { peakBytes, maxPhysical, maxWarming, startupsMs: quantiles(starts), started, exits });
  console.log(JSON.stringify(report));
  if (arg('report')) await fs.writeFile(arg('report')!, JSON.stringify(report, null, 2) + '\n');
}
