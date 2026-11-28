import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  InMemoryDatasetProvider,
  ExecutionRecorder,
  UserInputNodeImpl,
  SubGraphNodeImpl,
  getGraphBoundary,
  serializeProject,
} from '@valerypopoff/rivet2-node';
import { HostedExecutionSupervisor, ExecutionWorker } from '../../hosted-execution/supervisor.js';
import { HostedExecutionCapacityError } from '../../hosted-execution/capacity-error.js';
import { runIsolatedSession } from '../../hosted-execution/session.js';
import type { ExecutionInput } from '../../hosted-execution/protocol.js';
import { recordingMemory } from '../../routes/workflows/recording-memory.js';
import { createFilesystemWorkflowSuiteHarness } from '../../tests/helpers/workflow-filesystem-suite-harness.js';
import { isolationFixture } from './fixtures.js';
import { IsolatedDebugger } from '../../hosted-execution/debugger.js';
import type { EncodedSubgraphProjectRun } from '../../routes/workflows/subgraph-recordings.js';

const suite = await createFilesystemWorkflowSuiteHarness();
process.env.RIVET_RUNTIME_LIBRARIES_ROOT = suite.runtimeLibrariesRoot;
const pool = new HostedExecutionSupervisor({ size: 1, semiSpaceSizeMb: 8 });
try {
  await suite.resetAndEnsureWorkflowsRoot();
  await pool.prepare();
  const lease = pool.reserveLease();
  try {
    let id = 0;
    const run = (code: string, purpose: ExecutionInput['purpose'], recording = true) => {
      const project = isolationFixture(code);
      return runIsolatedSession({
        reservation: lease,
        definition: { key: `contract-${++id}`, project, projectPath: '/owned/contract.rivet-project' },
        request: {
          purpose,
          inputs: {},
          context: {},
          environment: {},
          recording,
          recordingOptions: {},
          correlationId: `contract-${id}`,
          requestStartedNs: process.hrtime.bigint(),
          ...(purpose === 'evaluation'
            ? {
                evaluation: {
                  evaluationRunId: 'owned',
                  suiteId: 'suite',
                  caseId: 'case',
                  trialIndex: 0,
                  phase: 'target' as const,
                },
              }
            : {}),
        },
        runtime: { datasetProvider: new InMemoryDatasetProvider([]) },
        options: { recording },
        // These finite fixtures must also fail if a terminal frame is lost.
        // This does not impose a timeout on hosted workflow execution.
        signal: AbortSignal.timeout(20_000),
      });
    };
    const scheduled = await run(
      'const value = { bigint: 1n }; value.self = value; return { result: { type: "any", value } };',
      'scheduled',
      false,
    );
    assert.equal(scheduled.status, 'succeeded', 'Unused schedule outputs must not gain JSON restrictions.');
    assert.equal(scheduled.failure, undefined);
    assert.equal(pool.stats.active, 1, 'A durable job retains capacity between its graphs.');
    assert.throws(() => pool.reserve(), HostedExecutionCapacityError);

    for (const [code, expectedFailure] of [
      ['return { result: { type: "any", value: { answer: 42 } } };', false],
      ['return { result: { type: "any", value: { fn: () => 42 } } };', true],
    ] as const) {
      const outcome = await run(code, 'evaluation');
      assert.equal(!!outcome.failure, expectedFailure);
      assert.equal(outcome.status, expectedFailure ? 'failed' : 'succeeded');
      assert.ok(outcome.evaluation);
      assert.ok(outcome.evaluation.metrics.durationMs >= 0);
      if (!expectedFailure) assert.deepEqual(outcome.evaluation.outputs, { output: { answer: 42 }, cost: 0 });
      if (outcome.encodedRecording) {
        assert.ok(ExecutionRecorder.deserializeFromString(outcome.encodedRecording.serialized!).events.length);
        recordingMemory.discard(outcome.encodedRecording);
      }
      assert.equal(recordingMemory.snapshot().captures, 0);
    }
    const originalDirectory = process.cwd();
    const native = await run(
      String.raw`
      const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), os = require('node:os');
      const previous = process.cwd(), mask = process.umask();
      const root = fs.realpathSync(os.tmpdir()), directory = fs.mkdtempSync(path.join(root, 'rivet-owned-process-'));
      try {
        process.chdir(directory); process.umask(0o027);
        fs.writeFileSync('native.txt', 'preserved');
        assert.equal(fs.readFileSync('native.txt', 'utf8'), 'preserved');
        assert.equal(process.cwd(), fs.realpathSync(directory));
        if (process.platform !== 'win32') assert.equal(fs.statSync('native.txt').mode & 0o777, 0o640);
      } finally {
        process.chdir(previous); process.umask(mask);
        assert.equal(path.dirname(directory), root);
        fs.rmSync(directory, { recursive: true });
      }
      return { result: { type: 'boolean', value: true } };
    `,
      'scheduled',
      false,
    );
    assert.equal(native.failure, undefined);
    assert.equal(native.status, 'succeeded');
    assert.equal(process.cwd(), originalDirectory, 'Authored process effects cannot reach the API.');
    const intermediate = isolationFixture(
      `
      class Counter { constructor() { this.value = 0; } increment() { return ++this.value; } }
      const counter = new Counter();
      return { result: { type: 'any', value: { counter, alias: counter, fn: () => counter.increment() } } };
    `,
      2,
    );
    const codeNodes = intermediate.graphs[intermediate.metadata.mainGraphId!]!.nodes.filter(
      (node) => node.type === 'code',
    );
    (codeNodes[1]!.data as { code: string }).code = `
      const assert = require('node:assert/strict'), value = inputs.input.value;
      assert.equal(value.alias, value.counter);
      assert.equal(value.fn(), 1);
      assert.equal(value.counter.increment(), 2);
      return { result: { type: 'boolean', value: true } };
    `;
    const values = await lease.run(
      { key: 'intermediate-values', project: intermediate, projectPath: '/owned/intermediate.rivet-project' },
      {
        inputs: {},
        context: {},
        environment: {},
        purpose: 'scheduled',
        recording: false,
        recordingOptions: {},
        correlationId: 'intermediate-values',
        requestStartedNs: process.hrtime.bigint(),
      },
      { datasetProvider: new InMemoryDatasetProvider([]) },
    );
    assert.equal(values.failure, undefined);
    assert.equal(values.status, 'succeeded', 'Intermediate engine values remain inside one process.');
  } finally {
    lease.dispose();
  }
  assert.equal(pool.stats.active, 0);
  // A following synchronous Code node can starve all worker timers. Both bytes
  // and child metadata must reach the parent before that node is allowed to run.
  const called = isolationFixture('return { result: inputs.input };');
  called.metadata.id = 'custody-before-code-child' as typeof called.metadata.id;
  const recordingProject = isolationFixture('return { result: inputs.input };', 2);
  const recordingGraph = recordingProject.graphs[recordingProject.metadata.mainGraphId!]!;
  const codeNodes = recordingGraph.nodes.filter((node) => node.type === 'code');
  const call = SubGraphNodeImpl.create();
  call.id = codeNodes[0]!.id;
  call.data.targetProjectId = called.metadata.id;
  call.data.targetVersion = 'latest';
  call.data.graphId = called.metadata.mainGraphId!;
  call.data.targetBoundary = getGraphBoundary(called, call.data.graphId)!;
  recordingGraph.nodes[recordingGraph.nodes.indexOf(codeNodes[0]!)] = call;
  for (const connection of recordingGraph.connections)
    if (connection.outputNodeId === call.id) connection.outputId = 'output' as typeof connection.outputId;
  (codeNodes[1]!.data as { code: string }).code = `
    const fs = require('node:fs');
    fs.writeFileSync(inputs.input.value.entered, 'entered');
    while (!fs.existsSync(inputs.input.value.release)) {}
    return { result: inputs.input };
  `;
  const codeEntered = path.join(suite.tempRoot, 'child-custody-code-entered');
  const codeRelease = path.join(suite.tempRoot, 'child-custody-code-release');
  let childCaptured = false;
  const recordingRun = pool.run(
    { key: 'custody-before-code', project: recordingProject, projectPath: '/owned/caller.rivet-project' },
    {
      inputs: { input: { type: 'any', value: { entered: codeEntered, release: codeRelease } } },
      context: {},
      environment: {},
      recording: true,
      recordingOptions: {},
      correlationId: 'custody-before-code',
      requestStartedNs: process.hrtime.bigint(),
    },
    {
      datasetProvider: new InMemoryDatasetProvider([]),
      subgraphProjectLoader: {
        async loadTarget() {
          return {
            project: called,
            revisionKey: 'child-1',
            projectContents: serializeProject(called) as string,
            sourceProjectPath: '/owned/child.rivet-project',
          };
        },
      },
      onEncodedSubgraphProjectRun(run: EncodedSubgraphProjectRun) {
        assert.ok(ExecutionRecorder.deserializeFromString(recordingMemory.serialize(run.recorder)).events.length);
        childCaptured = true;
        recordingMemory.discard(run.recorder);
      },
    },
    undefined,
    AbortSignal.timeout(20_000),
  );
  void recordingRun.catch(() => {});
  try {
    const deadline = performance.now() + 2000;
    let codeRunning = false;
    while (!childCaptured || !codeRunning) {
      codeRunning = await fs.stat(codeEntered).then(
        () => true,
        () => false,
      );
      assert.ok(
        performance.now() < deadline,
        codeRunning ? 'Child metadata waited for the blocked worker event loop.' : 'Following Code node did not enter.',
      );
      await delay(5);
    }
    assert.equal(childCaptured, true, 'Child metadata must not wait for a worker event-loop turn.');
    assert.equal(pool.stats.active, 1);
  } finally {
    writeFileSync(codeRelease, 'released');
    const outcome = await recordingRun;
    if (outcome.recordingCapture) recordingMemory.discard(outcome.recordingCapture);
    assert.equal(outcome.status, 'succeeded', outcome.failure?.message);
  }
  assert.equal(recordingMemory.snapshot().captures, 0);
  const promptProject = isolationFixture();
  const promptGraph = promptProject.graphs[promptProject.metadata.mainGraphId!]!;
  promptGraph.nodes = [UserInputNodeImpl.create()];
  promptGraph.connections = [];
  const promptRequest: ExecutionInput = {
    inputs: {},
    context: {},
    environment: {},
    recording: false,
    recordingOptions: {},
    correlationId: 'prompt',
    requestStartedNs: process.hrtime.bigint(),
  };
  const provider = { datasetProvider: new InMemoryDatasetProvider([]) };
  let prompts = 0,
    detached = 0;
  const cancel = new AbortController();
  const observer = new IsolatedDebugger(
    {
      attach() {},
      detach() {
        detached++;
      },
      broadcast(_processor, message, data) {
        if (message === 'userInput') {
          prompts++;
          // The direct debugger rejects bad preload values without terminating
          // the active workflow. Exercise that boundary before the valid reply.
          observer.processor.preloadNodeData(promptGraph.nodes[0]!.id, {
            invalid: undefined,
          } as unknown as Parameters<typeof observer.processor.preloadNodeData>[1]);
          (data as { callback(answers: unknown): void }).callback({ type: 'string[]', value: ['Answered'] });
        }
      },
    },
    () => cancel.abort(),
  );
  const promptReservation = pool.reserve();
  try {
    const interactive = await runIsolatedSession({
      reservation: promptReservation,
      definition: { key: 'prompt', project: promptProject, projectPath: '/owned/prompt.rivet-project' },
      request: promptRequest,
      runtime: provider,
      options: { recording: false },
      signal: AbortSignal.any([cancel.signal, AbortSignal.timeout(10000)]),
      debugger: observer,
    });
    assert.equal(interactive.failure, undefined);
    assert.equal(prompts, 1);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(detached, 1);
  } finally {
    promptReservation.dispose();
    observer.settled();
  }
  const scheduledPrompt = await pool.run(
    { key: 'prompt', project: promptProject, projectPath: '/owned/prompt.rivet-project' },
    { ...promptRequest, purpose: 'scheduled' },
    provider,
    undefined,
    AbortSignal.timeout(10000),
  );
  assert.equal(scheduledPrompt.interactiveInput, true);
  assert.equal(scheduledPrompt.status, 'failed');
  const reserved = pool.reserve();
  reserved.dispose();
  await assert.rejects(
    reserved.run(
      { key: 'disposed', project: isolationFixture(), projectPath: '/owned/disposed' },
      {
        inputs: {},
        context: {},
        environment: {},
        recording: false,
        recordingOptions: {},
        correlationId: 'disposed',
        requestStartedNs: process.hrtime.bigint(),
      },
      { datasetProvider: new InMemoryDatasetProvider([]) },
    ),
    /disposed/,
  );
  const addedWorkers = new Set<ExecutionWorker>();
  const prepare = ExecutionWorker.prototype.prepare;
  ExecutionWorker.prototype.prepare = function (this: ExecutionWorker) {
    addedWorkers.add(this);
    return prepare.call(this);
  };
  try {
    await pool.resize(2);
    assert.equal(addedWorkers.size, 1);
    const [removedWorker] = addedWorkers;
    assert.ok(removedWorker);
    await removedWorker.retire(new Error('Fixture failure before capacity reduction.'));
    await pool.resize(1);
    // Observe beyond the first 250-ms replacement backoff. An already scheduled
    // replacement must not recreate capacity removed by the newer policy.
    await delay(350);
    assert.equal(pool.stats.workers, 1, 'A removed slot must not respawn its failed worker.');
    await pool.resize(2);

    const [retiringWorker] = [...addedWorkers].filter((worker) => worker.alive);
    assert.ok(retiringWorker);
    const retire = retiringWorker.retire;
    let retirementEntered = false;
    let releaseRetirement!: () => void;
    const retirementGate = new Promise<void>((resolve) => {
      releaseRetirement = resolve;
    });
    retiringWorker.retire = async function (this: ExecutionWorker, reason) {
      if (reason?.message === 'Execution capacity was reduced.') {
        retirementEntered = true;
        await retirementGate;
      }
      return retire.call(this, reason);
    };
    try {
      const shrinking = pool.resize(1);
      void shrinking.catch(() => {});
      const retirementDeadline = performance.now() + 10000;
      while (!retirementEntered) {
        assert.ok(performance.now() < retirementDeadline, 'Resize did not reach retirement.');
        await delay(5);
      }
      const growing = pool.resize(2);
      releaseRetirement();
      await Promise.all([shrinking, growing]);
      await delay(350);
      assert.equal(
        [...addedWorkers].filter((worker) => worker.alive).length,
        1,
        'Overlapping resizes must not orphan a live replacement outside its slot.',
      );
    } finally {
      releaseRetirement();
      retiringWorker.retire = retire;
    }
  } finally {
    ExecutionWorker.prototype.prepare = prepare;
  }
  const first = pool.reserveLease(),
    second = pool.reserveLease();
  await pool.resize(1);
  const retainedWorker = [...addedWorkers].find((worker) => worker.alive);
  assert.ok(retainedWorker);
  await retainedWorker.retire(new Error('Fixture failure in an accepted reduced slot.'));
  const marker = path.join(suite.tempRoot, 'resize-entered'),
    release = path.join(suite.tempRoot, 'resize-release');
  const project =
    isolationFixture(`const fs = require('node:fs'); fs.writeFileSync(inputs.input.value.marker, 'entered');
    while (!fs.existsSync(inputs.input.value.release)) await new Promise(resolve => setTimeout(resolve, 10)); return { result: { type: 'number', value: 1 } };`);
  const work = second.run(
    { key: 'resize', project, projectPath: '/owned/resize' },
    {
      ...promptRequest,
      inputs: { input: { type: 'any', value: { marker, release } } },
    },
    provider,
  );
  void work.catch(() => {});
  const deadline = performance.now() + 10000;
  while (
    !(await fs.stat(marker).then(
      () => true,
      () => false,
    ))
  ) {
    assert.ok(performance.now() < deadline);
    await delay(5);
  }
  second.dispose();
  assert.throws(() => pool.reserve(), HostedExecutionCapacityError);
  await fs.writeFile(release, 'release');
  assert.equal((await work).status, 'succeeded');
  first.dispose();
  while (pool.stats.workers !== 1) {
    assert.ok(performance.now() < deadline);
    await delay(5);
  }
  const accepted = pool.reserveLease();
  pool.beginDrain();
  assert.throws(() => pool.reserve(), /draining/);
  assert.equal(
    (
      await accepted.run(
        {
          key: 'drain',
          project: isolationFixture('return { result: { type: "number", value: 1 } };'),
          projectPath: '/owned/drain',
        },
        promptRequest,
        provider,
      )
    ).status,
    'succeeded',
  );
  accepted.dispose();
  console.log(
    JSON.stringify({
      scheduledOutputSemantics: true,
      evaluationOutputValidation: true,
      sequentialLease: true,
      capturesReleased: true,
      debuggerPrompt: true,
      invalidDebuggerControlRejected: true,
      nativeProcessOperations: true,
      intermediateFunctionClassAliasValues: true,
      scheduledPromptRejected: true,
      productionQualified: false,
      liveResize: true,
      retiredCapacityStaysRemoved: true,
      acceptedReducedSlotCanRecover: true,
      acceptedLeaseDuringDrain: true,
      childRecordingBeforeFollowingCode: true,
    }),
  );
} finally {
  await pool.close();
  await suite.cleanupWorkflowSuite();
}
