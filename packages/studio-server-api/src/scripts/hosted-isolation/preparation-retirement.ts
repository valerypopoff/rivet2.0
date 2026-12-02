import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { ExecutionRecorder, InMemoryDatasetProvider } from '@valerypopoff/rivet2-node';
import { ExecutionWorker, HostedExecutionSupervisor } from '../../hosted-execution/supervisor.js';
import { recordingMemory } from '../../routes/workflows/recording-memory.js';
import { isolationFixture } from './fixtures.js';

// Generated data only. This deliberately exceeds the child's 8-MiB definition
// cache, then rejects the start frame before any graph executes. No DB needed.
const pool = new HostedExecutionSupervisor({ size: 1, semiSpaceSizeMb: 8 });
const originalPrepare = ExecutionWorker.prototype.prepare;
const observed: { worker?: ExecutionWorker } = {};
ExecutionWorker.prototype.prepare = function () {
  observed.worker ??= this;
  return originalPrepare.call(this);
};
const report: Record<string, unknown> = { status: 'failed', definitionBytes: 9 * 1024 ** 2 };
async function verifyRecovery(key: string): Promise<void> {
  const recovered = await pool.run(
    { key, project: isolationFixture(), projectPath: '/owned/recovered.rivet-project' },
    {
      inputs: { input: { type: 'string', value: 'recovered' } },
      context: {},
      environment: {},
      recording: true,
      recordingOptions: {},
      correlationId: key,
      requestStartedNs: process.hrtime.bigint(),
    },
    { datasetProvider: new InMemoryDatasetProvider([]) },
    () => {},
    AbortSignal.timeout(30_000),
  );
  try {
    assert.equal(recovered.status, 'succeeded');
    assert.ok(recovered.recordingCapture?.serialized);
    assert.ok(ExecutionRecorder.deserializeFromString(recovered.recordingCapture.serialized).events.length);
    assert.equal(pool.stats.active, 0);
  } finally {
    if (recovered.recordingCapture) recordingMemory.discard(recovered.recordingCapture);
  }
}
try {
  await pool.prepare();
  const project = isolationFixture('return { result: { type: "number", value: 42 } };');
  project.metadata.description = 'x'.repeat(9 * 1024 ** 2);
  await assert.rejects(
    pool.run(
      { key: 'abandoned-large-definition', project, projectPath: '/owned/abandoned-large.rivet-project' },
      {
        inputs: { uncloneable: { type: 'any', value: () => 42 } },
        context: {},
        environment: {},
        recording: false,
        recordingOptions: {},
        correlationId: 'abandoned-large-definition',
        requestStartedNs: process.hrtime.bigint(),
      },
      { datasetProvider: new InMemoryDatasetProvider([]) },
    ),
    /clone/,
  );
  assert.ok(observed.worker);
  report.ownerAliveAfterFailure = observed.worker.alive;
  assert.equal(
    observed.worker.alive,
    false,
    'An uncached prepared project survived in an idle worker after rejection.',
  );
  await verifyRecovery('recovered-after-rejected-start');
  report.recoveryRecordingVerified = true;
  for (let index = 0; index < 4; index++) {
    const ready = AbortSignal.timeout(30_000);
    while (!pool.stats.ready) await delay(10, undefined, { signal: ready });
    const controller = new AbortController();
    const remove = controller.signal.removeEventListener.bind(controller.signal);
    // Begin from a ready worker, so the first removed listener is the
    // definition acknowledgement, not the independent cold-acquisition wait.
    controller.signal.removeEventListener = (...args: Parameters<typeof remove>) => {
      remove(...args);
      if (args[0] === 'abort' && !controller.signal.aborted)
        controller.abort(new Error('Client cancelled prepared work'));
    };
    await assert.rejects(
      pool.run(
        { key: `cancel-${index}`, project: isolationFixture(), projectPath: '/owned/cancelled.rivet-project' },
        {
          inputs: {},
          context: {},
          environment: {},
          recording: false,
          recordingOptions: {},
          correlationId: `cancel-${index}`,
          requestStartedNs: process.hrtime.bigint(),
        },
        { datasetProvider: new InMemoryDatasetProvider([]) },
        () => {},
        controller.signal,
      ),
      /Client cancelled prepared work/,
    );
  }
  await verifyRecovery('recovered-after-cancellations');
  pool.checkHealth();
  report.consecutiveCancellations = 4;
  report.postCancellationRecordingVerified = true;
  report.status = 'passed';
} catch (error) {
  report.error = error instanceof Error ? error.message : String(error);
  process.exitCode = 2;
} finally {
  ExecutionWorker.prototype.prepare = originalPrepare;
  await pool.close();
  assert.equal(pool.stats.workers, 0);
  assert.equal(recordingMemory.snapshot().captures, 0);
  console.log(JSON.stringify(report));
}
