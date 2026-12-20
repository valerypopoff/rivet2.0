import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  GraphProcessor,
  GraphInputNodeImpl,
  GraphOutputNodeImpl,
  SubGraphNodeImpl,
  ExecutionRecorder,
  WarningsPort,
  RecordWorkflowEventNodeImpl,
  createBuiltInRegistry,
  createWorkflowEventSink,
  coreCreateProcessor,
  encodeWorkflowEventPayload,
  workflowEventFailure,
  type Project,
  type GraphId,
  type NodeConnection,
  type PortId,
  type ProjectId,
  type WorkflowEventMetadata,
  type NodePrefabId,
  type ChartNode,
} from '../../../src/index.js';
import { testProcessContext } from '../../testUtils.js';

const metadata: WorkflowEventMetadata = {
  rootRunId: 'root',
  graphRunId: 'graph-run',
  processId: 'process',
  splitIndex: 0,
  projectId: 'project',
  rootProjectId: 'root-project',
  graphId: 'graph',
  nodeId: 'node',
  projectName: 'Project',
  graphName: 'Graph',
  nodeName: 'Record workflow event',
};

test('event JSON preserves values, arbitrary keys and repeated references without mutation', () => {
  const shared = { value: 'привет🙂' };
  const value = JSON.parse('{"__proto__":{"x":1},"a.b":null}');
  Object.assign(value, { first: shared, second: shared, list: [false, 0, ''], id: '9007199254740999' });
  assert.deepEqual(JSON.parse(encodeWorkflowEventPayload(value)), value);
  assert.equal(value.first, shared);
});

test('event JSON rejects nonportable or oversized data without invoking accessors', () => {
  const cycle: Record<string, unknown> = {};
  cycle.self = cycle;
  const accessor = {
    get value() {
      throw new Error('must not run');
    },
  };
  for (const value of [
    null,
    [],
    { value: undefined },
    { value: NaN },
    { value: Infinity },
    { value: 9007199254740992 },
    { value: 1n },
    { value: new Date() },
    { value: '\0' },
    { value: '\ud800' },
    { '\udc00': 1 },
    cycle,
    accessor,
    { value: 'x'.repeat(65537) },
    { list: Array(4097).fill(0) },
  ]) {
    assert.throws(() => encodeWorkflowEventPayload(value));
  }
});

function makeGraph() {
  const input = GraphInputNodeImpl.create();
  input.data = { ...input.data, id: 'data', dataType: 'object' };
  const event = RecordWorkflowEventNodeImpl.create();
  const result = GraphOutputNodeImpl.create();
  result.data = { ...result.data, id: 'result', dataType: 'object' };
  const recorded = GraphOutputNodeImpl.create();
  recorded.data = { ...recorded.data, id: 'recorded', dataType: 'boolean' };
  const link = (from: typeof input | typeof event, out: string, to: typeof event | typeof result) => ({
    outputNodeId: from.id,
    outputId: out as PortId,
    inputNodeId: to.id,
    inputId: 'value' as PortId,
  });
  const connections: NodeConnection[] = [
    { ...link(input, 'data', event), inputId: 'data' as PortId },
    link(event, 'result', result),
    link(event, 'recorded', recorded),
  ];
  const id = 'main' as GraphId;
  const project: Project = {
    metadata: { id: 'project' as ProjectId, title: 'Unsaved project', description: '', mainGraphId: id },
    graphs: { [id]: { metadata: { id, name: 'Main' }, nodes: [input, event, result, recorded], connections } },
  };
  return { project, id };
}

test('real processor continues downstream on unsupported and rejected logging outcomes', async () => {
  const { project, id } = makeGraph();
  const processor = new GraphProcessor(project, id, createBuiltInRegistry());
  for (const sink of [
    undefined,
    createWorkflowEventSink(async (event) => workflowEventFailure(event.operationId, 'busy', 'Events are busy.')),
  ]) {
    const recorder = new ExecutionRecorder();
    const finish = recorder.record(processor);
    const outputs = await processor.processGraph(
      { ...testProcessContext(), workflowEventSink: sink },
      { data: { type: 'object', value: { user_id: 123 } } },
    );
    assert.equal(outputs.recorded!.value, false);
    assert.equal(outputs.result!.type, 'object');
    assert.ok((outputs.result!.value as { error: unknown }).error);
    finish();
    const replay = ExecutionRecorder.deserializeFromString(recorder.serialize());
    const warning = replay.events
      .filter((event) => event.type === 'nodeFinish')
      .flatMap((event) => event.data.outputs[WarningsPort]?.value ?? []);
    assert.ok(warning.some((value) => typeof value === 'string' && value.startsWith('Event not confirmed:')));
  }
});

test('reused processors bind fresh run identities and return confirmed receipts', async () => {
  const { project, id } = makeGraph();
  const seen: WorkflowEventMetadata[] = [];
  const sink = createWorkflowEventSink(async (event) => {
    seen.push(event.metadata);
    return {
      operationId: event.operationId,
      eventId: '12345678-1234-1234-1234-123456789abc',
      recordedAt: '2026-12-01T00:00:00.000000Z',
      error: null,
    };
  });
  const processor = new GraphProcessor(project, id, createBuiltInRegistry());
  for (let i = 0; i < 2; i++) {
    const outputs = await processor.processGraph(
      { ...testProcessContext(), workflowEventSink: sink },
      { data: { type: 'object', value: { user_id: i } } },
    );
    assert.equal(outputs.recorded!.value, true);
  }
  assert.equal(seen.length, 2);
  assert.notEqual(seen[0]!.rootRunId, seen[1]!.rootRunId);
  assert.equal(seen[0]!.projectName, 'Unsaved project');
  assert.equal(seen[0]!.rootProjectId, 'project');
});

test('invalid event data completes downstream without sending a write', async () => {
  const { project, id } = makeGraph();
  const sink = createWorkflowEventSink(async () => {
    assert.fail('Invalid data must not be dispatched.');
  });
  const processor = new GraphProcessor(project, id, createBuiltInRegistry());
  for (const value of [{ invalid: undefined }, { large: 'x'.repeat(65537) }]) {
    const outputs = await processor.processGraph(
      { ...testProcessContext(), workflowEventSink: sink },
      { data: { type: 'object', value } },
    );
    assert.equal(outputs.recorded!.value, false);
    assert.equal((outputs.result!.value as { error: { code: string } }).error.code, 'invalid-event');
  }
});

test('an unexpected sink failure stays nonfatal and does not expose private error text', async () => {
  const { project, id } = makeGraph();
  const processor = new GraphProcessor(project, id, createBuiltInRegistry());
  for (const append of [
    async () => {
      throw new Error('private transport details');
    },
    async () => undefined as never,
  ]) {
    const outputs = await processor.processGraph(
      { ...testProcessContext(), workflowEventSink: { append } },
      { data: { type: 'object', value: {} } },
    );
    assert.equal(outputs.recorded!.value, false);
    const result = outputs.result!.value as { operationId: string | null; error: { outcome: string } };
    assert.ok(result.operationId);
    assert.equal(result.error.outcome, 'unknown');
    assert.ok(!JSON.stringify(outputs).includes('private transport details'));
  }
});

test('the node failure boundary preserves explicit workflow cancellation', async () => {
  const { project, id } = makeGraph();
  const controller = new AbortController();
  let started!: () => void;
  const entered = new Promise<void>((resolve) => {
    started = resolve;
  });
  const processor = coreCreateProcessor(project, {
    graph: id,
    abortSignal: controller.signal,
    inputs: { data: { type: 'object', value: {} } },
    workflowEventSink: {
      append: (_name, _data, _metadata, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          started();
        }),
    },
  });
  const failed = assert.rejects(processor.run());
  await entered;
  controller.abort(new Error('Stopped by user'));
  await failed;
  processor.dispose();
});

test('the exact payload byte limit is accepted and malformed receipts never report success', async () => {
  assert.equal(new TextEncoder().encode(encodeWorkflowEventPayload({ x: 'a'.repeat(65528) })).length, 65536);
  assert.throws(() => encodeWorkflowEventPayload({ x: 'a'.repeat(65529) }));
  const array = [1];
  Object.defineProperty(array, '0', {
    get() {
      throw new Error('getter must not run');
    },
  });
  assert.throws(() => encodeWorkflowEventPayload({ array }), /accessors/);
  assert.throws(() => encodeWorkflowEventPayload({ array: Array(1) }), /holes/);
  for (const receipt of [
    null,
    {},
    { operationId: 'different', error: null },
    {
      operationId: JSON.stringify(['root', 'graph-run', 'process', 0]),
      eventId: 'bad',
      recordedAt: 'bad',
      error: null,
    },
  ]) {
    const result = await createWorkflowEventSink(async () => receipt as never).append(
      'event',
      {},
      metadata,
      new AbortController().signal,
    );
    assert.equal(result.error?.outcome, 'unknown');
    assert.equal(result.error?.code, 'invalid-acknowledgement');
  }
});

test('producer bounds dispatch before encoding and cancellation keeps its meaning', async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let calls = 0;
  const controller = new AbortController();
  const sink = createWorkflowEventSink(async (event) => {
    calls++;
    await gate;
    return workflowEventFailure(event.operationId, 'test', 'Rejected.');
  });
  const pending = Array.from({ length: 11 }, (_, i) =>
    sink.append('event', { i }, { ...metadata, processId: String(i) }, controller.signal),
  );
  const all = Promise.allSettled(pending);
  assert.equal((await pending[10]!).error?.code, 'busy');
  assert.equal(calls, 2);
  controller.abort(new Error('Stopped'));
  release();
  const result = await all;
  assert.equal(result.filter((item) => item.status === 'rejected').length, 10);
});

test('preloaded and frozen event outputs do not emit again, while an unconnected event still runs', async () => {
  let writes = 0;
  const sink = createWorkflowEventSink(async (event) => {
    writes++;
    return workflowEventFailure(event.operationId, 'test', 'Rejected.');
  });
  const { project, id } = makeGraph();
  const node = project.graphs[id]!.nodes.find((node) => node.type === 'recordWorkflowEvent')!;
  const outputs = {
    recorded: { type: 'boolean' as const, value: true },
    result: { type: 'object' as const, value: {} },
  };
  for (const frozen of [false, true]) {
    const processor = new GraphProcessor(project, id, createBuiltInRegistry());
    if (frozen) processor.setFrozenNodeOutputResolver((request) => (request.node.id === node.id ? outputs : undefined));
    else processor.preloadNodeData(node.id, outputs);
    await processor.processGraph(
      { ...testProcessContext(), workflowEventSink: sink },
      { data: { type: 'object', value: {} } },
    );
  }
  assert.equal(writes, 0);
  project.graphs[id]!.connections = project.graphs[id]!.connections.filter(
    (connection) => connection.outputNodeId !== node.id,
  );
  await new GraphProcessor(project, id, createBuiltInRegistry()).processGraph(
    { ...testProcessContext(), workflowEventSink: sink },
    { data: { type: 'object', value: {} } },
  );
  assert.equal(writes, 1);
});

test('called projects retain their own names and their root execution identity', async () => {
  const root = makeGraph(),
    child = makeGraph();
  root.project.metadata.id = 'root-project' as ProjectId;
  child.project.metadata.title = 'Called project';
  const previous = root.project.graphs[root.id]!.nodes.find((node) => node.type === 'recordWorkflowEvent')!;
  const call = SubGraphNodeImpl.create();
  call.id = previous.id;
  call.data.graphId = child.id;
  call.data.targetProjectId = child.project.metadata.id;
  root.project.graphs[root.id]!.nodes = root.project.graphs[root.id]!.nodes.map((node) =>
    node === previous ? call : node,
  );
  const seen: WorkflowEventMetadata[] = [];
  await Promise.all(
    Array.from({ length: 2 }, async (_, index) => {
      const processor = new GraphProcessor(root.project, root.id, createBuiltInRegistry());
      await processor.processGraph(
        {
          ...testProcessContext(),
          projectPath: '/projects/Root.rivet-project',
          llmProfileHealthExecutionCorrelationId: `correlation-${index}`,
          subgraphProjectLoader: {
            loadTarget: async () => ({
              project: child.project,
              ...(index === 0 ? { sourceProjectPath: '/projects/Child.rivet-project', revisionKey: 'child-r1' } : {}),
            }),
          },
          workflowEventSink: createWorkflowEventSink(async (event) => {
            seen.push(event.metadata);
            return workflowEventFailure(event.operationId, 'test', 'Rejected.');
          }),
        },
        { data: { type: 'object', value: {} } },
      );
    }),
  );
  assert.equal(seen.length, 2);
  assert.notEqual(seen[0]!.rootRunId, seen[1]!.rootRunId);
  assert.ok(
    seen.every(
      (item) =>
        item.rootProjectId === 'root-project' && item.projectId === 'project' && item.projectName === 'Called project',
    ),
  );
  const known = seen.find((item) => item.correlationId === 'correlation-0')!;
  assert.equal(known.projectPath, '/projects/Child.rivet-project');
  assert.equal(known.projectRevision, 'child-r1');
  const unknown = seen.find((item) => item.correlationId === 'correlation-1')!;
  assert.equal(unknown.projectPath, null, 'An unknown child path must not borrow the root path.');
  assert.equal(unknown.projectRevision, null);
});

test('library instances in a same-project subgraph keep separate split operation identities', async () => {
  const { project, id } = makeGraph();
  const child = makeGraph().project.graphs.main!;
  const childId = 'child' as GraphId;
  child.metadata!.id = childId;
  const source = child.nodes.find((node) => node.type === 'recordWorkflowEvent')!;
  source.isSplitRun = true;
  const prefabId = 'event-library-node' as NodePrefabId;
  project.nodePrefabs = { [prefabId]: { id: prefabId, sourceNode: source } };
  const instance: ChartNode<'nodePrefabInstance'> = { ...source, type: 'nodePrefabInstance', data: { prefabId } };
  const second: ChartNode<'nodePrefabInstance'> = {
    ...instance,
    id: 'second-instance' as typeof instance.id,
    title: 'Second event',
  };
  child.nodes = child.nodes.map((node) => (node === source ? instance : node));
  child.nodes.push(second);
  const input = child.nodes.find((node) => node.type === 'graphInput')!;
  child.connections.push({
    outputNodeId: input.id,
    outputId: 'data' as PortId,
    inputNodeId: second.id,
    inputId: 'data' as PortId,
  });
  for (const graph of [project.graphs[id]!, child]) {
    for (const node of graph.nodes) {
      if (node.type === 'graphInput') (node.data as { dataType: string }).dataType = 'object[]';
      if (node.type === 'graphOutput') {
        const data = node.data as { id: string; dataType: string };
        data.dataType = data.id === 'result' ? 'object[]' : 'boolean[]';
      }
    }
  }
  project.graphs[childId] = child;
  const previous = project.graphs[id]!.nodes.find((node) => node.type === 'recordWorkflowEvent')!;
  const call = SubGraphNodeImpl.create();
  call.id = previous.id;
  call.data.graphId = childId;
  project.graphs[id]!.nodes = project.graphs[id]!.nodes.map((node) => (node === previous ? call : node));
  const seen: Array<{ operationId: string; metadata: WorkflowEventMetadata }> = [];
  await new GraphProcessor(project, id, createBuiltInRegistry()).processGraph(
    {
      ...testProcessContext(),
      projectPath: '/projects/Root.rivet-project',
      workflowEventSink: createWorkflowEventSink(async (event) => {
        seen.push(event);
        return workflowEventFailure(event.operationId, 'test', 'Rejected.');
      }),
    },
    { data: { type: 'object[]', value: [{ user_id: 1 }, { user_id: 2 }] } },
  );
  assert.equal(seen.length, 4);
  assert.equal(new Set(seen.map((event) => event.operationId)).size, 4);
  for (const nodeId of [instance.id, second.id]) {
    assert.deepEqual(
      seen
        .filter((event) => event.metadata.nodeId === nodeId)
        .map((event) => event.metadata.splitIndex)
        .sort(),
      [0, 1],
    );
  }
  assert.ok(
    seen.every(
      (event) => event.metadata.graphId === childId && event.metadata.projectPath === '/projects/Root.rivet-project',
    ),
  );
});

test('Browser mode never calls a supplied server sink', async () => {
  const { project, id } = makeGraph();
  const processor = new GraphProcessor(project, id, createBuiltInRegistry());
  processor.executor = 'browser';
  const outputs = await processor.processGraph(
    {
      ...testProcessContext(),
      workflowEventSink: {
        append: async () => {
          throw new Error('Browser must not send events');
        },
      },
    },
    { data: { type: 'object', value: {} } },
  );
  assert.equal(outputs.recorded!.value, false);
  assert.equal((outputs.result!.value as { error: { code: string } }).error.code, 'unsupported-executor');
});
