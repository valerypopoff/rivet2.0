import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  GraphProcessor,
  GraphOutputNodeImpl,
  NodeImpl,
  createBuiltInRegistry,
  nodeDefinition,
  type ChartNode,
  type DataValue,
  type GraphId,
  type InternalProcessContext,
  type NodeId,
  type PortId,
  type Project,
  type ProjectId,
} from '../../src/index.js';
import { testProcessContext } from '../testUtils.js';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function fixture(run: (context: InternalProcessContext) => Promise<DataValue>) {
  type Probe = ChartNode<'completionProbe', Record<string, never>>;
  class ProbeImpl extends NodeImpl<Probe> {
    static create(): Probe {
      return {
        id: 'probe' as NodeId,
        type: 'completionProbe',
        title: 'Probe',
        data: {},
        visualData: { x: 0, y: 0, width: 100 },
      };
    }
    static getUIData() {
      return {};
    }
    getInputDefinitions() {
      return [];
    }
    getOutputDefinitions() {
      return [{ id: 'value' as PortId, title: 'Value', dataType: 'any' as const }];
    }
    async process(_inputs: unknown, context: InternalProcessContext) {
      return { value: await run(context) };
    }
  }
  const probe = ProbeImpl.create();
  const output = GraphOutputNodeImpl.create();
  output.data.id = 'output';
  output.data.dataType = 'any';
  const graphId = 'completion' as GraphId;
  const project: Project = {
    metadata: { id: 'completion-project' as ProjectId, title: 'Completion', description: '', mainGraphId: graphId },
    graphs: {
      [graphId]: {
        metadata: { id: graphId, name: 'Completion' },
        nodes: [probe, output],
        connections: [
          { outputNodeId: probe.id, outputId: 'value' as PortId, inputNodeId: output.id, inputId: 'value' as PortId },
        ],
      },
    },
  };
  return new GraphProcessor(
    project,
    graphId,
    createBuiltInRegistry().register(nodeDefinition(ProbeImpl, 'Completion probe')),
  );
}

test(
  'root completion keeps exact timing through delayed observation and processor reuse',
  { timeout: 5000 },
  async (t) => {
    let now = 100;
    t.mock.method(performance, 'now', () => now);
    const entered = deferred(),
      release = deferred();
    t.after(release.resolve);
    const processor = fixture(async () => {
      entered.resolve();
      await release.promise;
      return { type: 'string', value: '' };
    });
    const roots: string[] = [];
    processor.on('start', ({ execution }) => {
      roots.push(execution.rootRunId);
    });
    const pending = processor.processGraph(testProcessContext());
    await entered.promise;
    assert.equal(processor.isRunning, true);
    assert.equal(processor.getRootRunCompletion(), undefined);
    now = 150;
    release.resolve();
    assert.deepEqual((await pending).output, { type: 'string', value: '' });
    assert.equal(processor.isRunning, false);
    const completed = processor.getRootRunCompletion()!;
    assert.equal(completed.status, 'succeeded');
    assert.equal(completed.execution.rootRunId, roots[0]);
    assert.equal(completed.durationMs, 50);
    assert.ok(Object.isFrozen(completed));
    now = 2000;
    assert.equal(processor.getRootRunCompletion(), completed, 'Reading later cannot extend the finished run');
    let completionAtRestart: unknown = completed;
    processor.on('start', () => {
      completionAtRestart = processor.getRootRunCompletion();
    });
    await processor.processGraph(testProcessContext());
    assert.equal(completionAtRestart, undefined, 'A replacement run must not expose the previous completion');
    assert.equal(roots.length, 2);
    assert.notEqual(roots[0], roots[1]);
    assert.equal(processor.getRootRunCompletion()!.execution.rootRunId, roots[1]);
    assert.equal(processor.getRootRunCompletion()!.durationMs, 0, 'Zero duration is valid, not missing');
    assert.equal(completed.durationMs, 50, 'A replacement run cannot rewrite the earlier snapshot');
  },
);

test('startup failure after processor reuse has no duration from the previous run', async (t) => {
  const processor = fixture(async () => ({ type: 'string', value: 'done' }));
  await processor.processGraph(testProcessContext());
  const previous = processor.getRootRunCompletion()!;
  assert.notEqual(previous.durationMs, null);
  const context = testProcessContext();
  t.mock.method(context.tokenizer, 'on', () => {
    throw new Error('Tokenizer unavailable');
  });
  await assert.rejects(processor.processGraph(context), /Tokenizer unavailable/);
  const failed = processor.getRootRunCompletion()!;
  assert.notEqual(failed.execution.rootRunId, previous.execution.rootRunId);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.durationMs, null, 'A run that never started has no elapsed execution time');
});

test('abort notification precedes physical cleanup', { timeout: 5000 }, async (t) => {
  const entered = deferred(),
    release = deferred(),
    aborted = deferred();
  t.after(release.resolve);
  const processor = fixture(async () => {
    entered.resolve();
    await release.promise;
    return { type: 'string', value: 'late' };
  });
  processor.on('graphAbort', () => {
    aborted.resolve();
  });
  const pending = processor.processGraph(testProcessContext());
  const rejected = assert.rejects(pending);
  await entered.promise;
  const stopping = processor.abort(false, 'Stopped for test');
  await aborted.promise;
  assert.equal(processor.isRunning, true);
  assert.equal(processor.getRootRunCompletion(), undefined);
  release.resolve();
  await Promise.all([stopping, rejected]);
  assert.equal(processor.isRunning, false);
  assert.equal(processor.getRootRunCompletion()!.status, 'failed');
});

test('excluded output is distinct from a falsy successful value', async () => {
  const excluded = fixture(async () => ({ type: 'control-flow-excluded', value: undefined }));
  assert.equal((await excluded.processGraph(testProcessContext())).output?.type, 'control-flow-excluded');
  assert.equal(excluded.getRootRunCompletion()!.status, 'suspicious');
  const zero = fixture(async () => ({ type: 'number', value: 0 }));
  assert.deepEqual((await zero.processGraph(testProcessContext())).output, { type: 'number', value: 0 });
  assert.equal(zero.getRootRunCompletion()!.status, 'succeeded');
});

test('reporting failure after execution does not replace the graph outcome', async () => {
  for (const event of ['graphFinish', 'done', 'finish'] as const) {
    const processor = fixture(async () => ({ type: 'string', value: 'done' }));
    processor.on(event, () => {
      throw new Error('observer failed');
    });
    await assert.rejects(processor.processGraph(testProcessContext()), /observer failed/);
    assert.equal(processor.getRootRunCompletion()!.status, 'succeeded', event);
  }
});
