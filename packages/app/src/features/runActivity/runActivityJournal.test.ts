import assert from 'node:assert/strict';
import test from 'node:test';
import {
  type ChartNode,
  type GraphExecutionMetadata,
  type GraphId,
  type GraphRunId,
  type NodeGraph,
  type NodeId,
  type PortId,
  type ProcessEventMessageMap,
  type ProcessId,
  type Project,
  type ProjectId,
  type RootRunId,
} from '@valerypopoff/rivet2-core';
import {
  createRunActivityJournal,
  createRunActivityNodeKey,
  getRunActivityRootDurationMs,
  reduceRunActivityEvents,
  reduceRunActivityJournal,
  type RunActivityEvent,
} from './runActivityJournal.js';

const rootRunId = 'root-1' as RootRunId;
const graphId = 'graph-1' as GraphId;
const graphRunId = 'graph-run-1' as GraphRunId;
const nodeId = 'node-1' as NodeId;
const processId = 'process-1' as ProcessId;

const execution = {
  rootRunId,
  graphId,
  graphRunId,
} satisfies GraphExecutionMetadata;

const graph: NodeGraph = {
  metadata: { id: graphId, name: 'Main graph' },
  nodes: [],
  connections: [],
};

const node: ChartNode = {
  id: nodeId,
  type: 'llmChatV2',
  title: 'Answer the user',
  description: 'Not retained by the journal',
  visualData: { x: 0, y: 0 },
  data: { secretNodeSetting: 'DO_NOT_COPY_NODE_DATA' },
};

const project: Project = {
  metadata: {
    id: 'project-1' as ProjectId,
    title: 'Activity fixture',
    description: '',
    mainGraphId: graphId,
  },
  graphs: { [graphId]: graph },
};

test('settled root timing updates an aborted run without reopening it or affecting another root', () => {
  const rootExecution = { ...execution, projectId: project.metadata.id };
  let journal = apply(
    createRunActivityJournal(),
    'start',
    { project, startGraph: graph, inputs: {}, contextValues: {}, execution: rootExecution },
    10,
  );
  const active = journal;
  journal = apply(journal, 'rootRunCompleted', { execution: rootExecution, status: 'succeeded', durationMs: 1 }, 15);
  assert.deepEqual(journal, active, 'Timing cannot finalize an active display');
  journal = apply(journal, 'graphAbort', { graph, successful: false, execution: rootExecution }, 20);
  journal = apply(journal, 'rootRunCompleted', { execution: rootExecution, status: 'failed', durationMs: 125 }, 50);
  assert.equal(journal.rootsById[rootRunId]!.status, 'aborted');
  assert.deepEqual(journal.activeRootRunIds, []);
  assert.equal(getRunActivityRootDurationMs(journal.rootsById[rootRunId]!, 999), 125);
  const unchanged = journal;
  journal = apply(
    journal,
    'rootRunCompleted',
    { execution: { ...rootExecution, rootRunId: 'other' as RootRunId }, status: 'succeeded', durationMs: 1 },
    60,
  );
  assert.deepEqual(journal, unchanged);
  for (const invalid of [
    { execution: { ...rootExecution, projectId: 'other' as ProjectId }, durationMs: 1 },
    { execution: { ...rootExecution, graphId: 'other' as GraphId }, durationMs: 1 },
    { execution: { ...rootExecution, parentGraphRunId: graphRunId }, durationMs: 1 },
    { execution: rootExecution, durationMs: Number.NaN },
    { execution: rootExecution, durationMs: -1 },
    { execution: rootExecution, durationMs: null },
  ]) {
    journal = apply(journal, 'rootRunCompleted', { ...invalid, status: 'succeeded' }, 61);
    assert.deepEqual(journal, unchanged);
  }
  journal = {
    ...journal,
    rootsById: {
      ...journal.rootsById,
      [rootRunId]: {
        ...journal.rootsById[rootRunId]!,
        recordedTiming: { startedAt: 10, latestAt: 30, finishedAt: 30 },
      },
    },
  };
  journal = apply(journal, 'rootRunCompleted', { execution: rootExecution, status: 'succeeded', durationMs: 999 }, 62);
  assert.equal(getRunActivityRootDurationMs(journal.rootsById[rootRunId]!, 999), 20);
});

test('fresh but unchanged executor metadata preserves graph ancestry references across node events', () => {
  const child: GraphExecutionMetadata = {
    ...execution,
    parentGraphRunId: 'parent-run' as GraphRunId,
    executor: {
      nodeId: 'caller' as NodeId,
      parentGraphId: 'parent' as GraphId,
      processId: 'caller-process' as ProcessId,
    },
  };
  let journal = apply(createRunActivityJournal(), 'graphStart', { graph, inputs: {}, execution: child }, 10);
  const initial = journal.rootsById[rootRunId]!.graphRunsById;
  journal = apply(journal, 'nodeStart', { node, processId, inputs: {}, execution: structuredClone(child) }, 11);
  assert.strictEqual(journal.rootsById[rootRunId]!.graphRunsById, initial);
  journal = apply(journal, 'nodeFinish', { node, processId, outputs: {}, execution: structuredClone(child) }, 12);
  assert.strictEqual(journal.rootsById[rootRunId]!.graphRunsById, initial);
  for (const patch of [
    { nodeId: 'other-caller' as NodeId },
    { parentGraphId: 'other-parent' as GraphId },
    { processId: 'other-process' as ProcessId },
    { splitIndex: 2 },
  ]) {
    const changed = { ...child, executor: { ...child.executor!, ...patch } };
    const enriched = apply(journal, 'graphStart', { graph, inputs: {}, execution: changed }, 13);
    assert.notStrictEqual(enriched.rootsById[rootRunId]!.graphRunsById, initial);
    assert.deepEqual(enriched.rootsById[rootRunId]!.graphRunsById[graphRunId]!.executor, changed.executor);
    assert.deepEqual(initial[graphRunId]!.executor, child.executor, 'Earlier journal snapshots remain immutable');
  }
});

test('projects a complete lifecycle without retaining DataValues or node data', () => {
  let journal = createRunActivityJournal();
  journal = apply(journal, 'start', { project, startGraph: graph, inputs: {}, contextValues: {}, execution }, 10);
  journal = apply(journal, 'graphStart', { graph, inputs: {}, execution }, 11);
  journal = apply(
    journal,
    'nodeStart',
    {
      node,
      processId,
      execution,
      inputs: { ['prompt' as PortId]: { type: 'string', value: 'DO_NOT_COPY_INPUT_VALUE' } },
    },
    12,
  );
  journal = apply(
    journal,
    'partialOutput',
    {
      node,
      processId,
      execution,
      index: 0,
      outputs: { ['response' as PortId]: { type: 'string', value: 'DO_NOT_COPY_PARTIAL_VALUE' } },
    },
    15,
  );
  journal = apply(
    journal,
    'partialOutput',
    {
      node,
      processId,
      execution,
      index: 0,
      outputs: { ['usage' as PortId]: { type: 'number', value: 7 } },
    },
    16,
  );
  journal = apply(
    journal,
    'graphOutputsReady',
    {
      graph,
      execution,
      outputs: { final: { type: 'string', value: 'DO_NOT_COPY_GRAPH_OUTPUT' } },
    },
    17,
  );

  const outputsReadyRoot = journal.rootsById[rootRunId]!;
  assert.equal(outputsReadyRoot.status, 'outputs-ready');
  assert.equal(outputsReadyRoot.graphOutputsReadyAt, 17);
  assert.equal(outputsReadyRoot.finishedAt, undefined);

  journal = apply(
    journal,
    'nodeFinish',
    {
      node,
      processId,
      execution,
      durationMs: 6,
      outputs: { ['response' as PortId]: { type: 'string', value: 'DO_NOT_COPY_FINAL_VALUE' } },
    },
    18,
  );
  journal = apply(
    journal,
    'graphFinish',
    { graph, execution, outputs: { final: { type: 'string', value: 'DO_NOT_COPY_FINISH_VALUE' } } },
    20,
  );

  const root = journal.rootsById[rootRunId]!;
  const key = createRunActivityNodeKey({ rootRunId, graphRunId, nodeId, processId });
  const invocation = root.nodeInvocationsByKey[key]!;

  assert.equal(root.projectTitle, 'Activity fixture');
  assert.equal(root.rootGraphName, 'Main graph');
  assert.equal(root.status, 'completed');
  assert.equal(root.finishedAt, 20);
  assert.equal(invocation.nodeTitle, 'Answer the user');
  assert.equal(invocation.nodeType, 'llmChatV2');
  assert.equal(invocation.status, 'completed');
  assert.equal(invocation.durationMs, 6);
  assert.equal(invocation.partialOutputCount, 2);
  assert.equal(invocation.outputRevision, 3);
  assert.deepEqual(invocation.inputPortIds, ['prompt']);
  assert.deepEqual(invocation.outputPortIds, ['response', 'usage']);
  assert.equal(invocation.firstOutputAt, 15);
  assert.equal(invocation.latestOutputAt, 18);

  const serialized = JSON.stringify(journal);
  for (const forbidden of [
    'DO_NOT_COPY_NODE_DATA',
    'DO_NOT_COPY_INPUT_VALUE',
    'DO_NOT_COPY_PARTIAL_VALUE',
    'DO_NOT_COPY_GRAPH_OUTPUT',
    'DO_NOT_COPY_FINAL_VALUE',
    'DO_NOT_COPY_FINISH_VALUE',
  ]) {
    assert.equal(serialized.includes(forbidden), false, forbidden);
  }
});

test('retains complete multiline node errors for Run Activity diagnostics', () => {
  const error = `LLM provider request failed (401 Unauthorized).
Provider: OpenAI
Provider message: ${'x'.repeat(700)}`;
  let journal = createRunActivityJournal();
  journal = apply(journal, 'graphStart', { graph, inputs: {}, execution }, 1);
  journal = apply(journal, 'nodeStart', { node, processId, inputs: {}, execution }, 2);
  journal = apply(journal, 'nodeError', { node, processId, execution, error }, 3);

  const key = createRunActivityNodeKey({ rootRunId, graphRunId, nodeId, processId });
  assert.equal(journal.rootsById[rootRunId]!.nodeInvocationsByKey[key]!.errorSummary, error);
});

test('marks terminal error evidence as available without retaining its DataValues', () => {
  const splitNode = { ...node, id: 'split-node' as NodeId, isSplitRun: true } as ChartNode;
  const directProcessId = 'direct-process' as ProcessId;
  const splitProcessId = 'split-process' as ProcessId;
  let journal = createRunActivityJournal();
  journal = apply(journal, 'graphStart', { graph, inputs: {}, execution }, 1);
  journal = apply(journal, 'nodeStart', { node, processId: directProcessId, inputs: {}, execution }, 2);
  journal = apply(
    journal,
    'nodeError',
    {
      node,
      processId: directProcessId,
      execution,
      error: 'provider failed',
      outputs: { ['requestBody' as PortId]: { type: 'string', value: 'DO_NOT_COPY_REQUEST' } },
    },
    3,
  );
  journal = apply(journal, 'nodeStart', { node: splitNode, processId: splitProcessId, inputs: {}, execution }, 2);
  journal = apply(
    journal,
    'nodeError',
    {
      node: splitNode,
      processId: splitProcessId,
      execution,
      error: 'provider failed',
      splitOutputs: { 2: { ['llmAttempts' as PortId]: { type: 'object[]', value: [] } } },
    },
    4,
  );

  const directKey = createRunActivityNodeKey({ rootRunId, graphRunId, nodeId: node.id, processId: directProcessId });
  const directInvocation = journal.rootsById[rootRunId]!.nodeInvocationsByKey[directKey]!;
  assert.equal(directInvocation.status, 'error');
  assert.equal(directInvocation.outputsAvailable, true);
  assert.equal(directInvocation.outputRevision, 1);
  assert.deepEqual(directInvocation.outputPortIds, ['requestBody']);

  const splitKey = createRunActivityNodeKey({ rootRunId, graphRunId, nodeId: splitNode.id, processId: splitProcessId });
  const splitInvocation = journal.rootsById[rootRunId]!.nodeInvocationsByKey[splitKey]!;
  assert.equal(splitInvocation.status, 'error');
  assert.equal(splitInvocation.outputsAvailable, true);
  assert.equal(splitInvocation.outputRevision, 1);
  assert.deepEqual(splitInvocation.splitOutputIndices, [2]);
  assert.deepEqual(splitInvocation.splitOutputPortIds[2], ['llmAttempts']);
  assert.equal(JSON.stringify(journal).includes('DO_NOT_COPY_REQUEST'), false);
});

test('keeps replay receipt timestamps separate from the recorded run duration', () => {
  let journal = createRunActivityJournal();
  journal = apply(
    journal,
    'start',
    { project, startGraph: graph, inputs: {}, contextValues: {}, execution, replayRecordedAt: 10_000 },
    1_000_000,
  );
  journal = apply(
    journal,
    'nodeStart',
    { node, processId, inputs: {}, execution, replayRecordedAt: 10_200 },
    1_000_001,
  );
  journal = apply(
    journal,
    'nodeFinish',
    { node, processId, execution, outputs: {}, durationMs: 18_000, replayRecordedAt: 28_200 },
    1_000_002,
  );
  journal = apply(journal, 'graphFinish', { graph, execution, outputs: {}, replayRecordedAt: 28_500 }, 1_000_003);

  const root = journal.rootsById[rootRunId]!;
  assert.equal(root.startedAt, 1_000_000);
  assert.deepEqual(root.recordedTiming, {
    startedAt: 10_000,
    latestAt: 28_500,
    finishedAt: 28_500,
  });
  const key = createRunActivityNodeKey({ rootRunId, graphRunId, nodeId, processId });
  assert.equal(root.nodeInvocationsByKey[key]?.startedAt, 1_000_001);
  assert.deepEqual(root.nodeInvocationsByKey[key]?.recordedTiming, {
    startedAt: 10_200,
    finishedAt: 28_200,
  });
  assert.equal(getRunActivityRootDurationMs(root, 9_999_999), 18_500);
});

test('keeps delayed Watch node evidence out of the live root replay timeline', () => {
  let journal = createRunActivityJournal();
  journal = apply(journal, 'start', { project, startGraph: graph, inputs: {}, contextValues: {}, execution }, 10_000);
  journal = apply(journal, 'graphStart', { graph, inputs: {}, execution }, 10_001);
  journal = apply(journal, 'nodeStart', { node, processId, inputs: {}, execution, eventOccurredAt: 10_050 }, 10_200);
  journal = apply(journal, 'nodeFinish', { node, processId, execution, outputs: {}, eventOccurredAt: 10_060 }, 10_201);
  journal = apply(journal, 'graphFinish', { graph, execution, outputs: {} }, 10_100);

  const root = journal.rootsById[rootRunId]!;
  const key = createRunActivityNodeKey({ rootRunId, graphRunId, nodeId, processId });
  assert.equal(root.recordedTiming, undefined);
  assert.equal(getRunActivityRootDurationMs(root, 99_999), 100);
  assert.deepEqual(root.nodeInvocationsByKey[key]?.recordedTiming, {
    startedAt: 10_050,
    finishedAt: 10_060,
  });
});

test('does not invent a zero duration from terminal-only replay evidence', () => {
  let journal = createRunActivityJournal();
  journal = apply(journal, 'graphFinish', { graph, execution, outputs: {}, replayRecordedAt: 28_500 }, 1_000_003);

  const root = journal.rootsById[rootRunId]!;
  assert.deepEqual(root.recordedTiming, {
    latestAt: 28_500,
    finishedAt: 28_500,
  });
  assert.equal(getRunActivityRootDurationMs(root, 9_999_999), undefined);
});

test('retains circuit-breaker decisions on failed LLM invocations and deduplicates replayed events', () => {
  let journal = createRunActivityJournal();
  journal = apply(journal, 'graphStart', { graph, inputs: {}, execution }, 1);
  journal = apply(journal, 'nodeStart', { node, processId, inputs: {}, execution }, 2);

  const profileAttempt = {
    eventId: 'profile-gate-1',
    roundIndex: 0,
    profileIndex: 0,
    nodeId,
    processId,
    provider: 'custom',
    model: 'slow-provider',
    customProviderApi: 'responses',
    stage: 'health-gate',
    outcome: 'skipped',
    profileHealthKey: 'opaque-health-key',
    healthState: 'open',
    healthDisposition: 'deny',
    retryAt: 10_000,
    execution,
  } satisfies ProcessEventMessageMap['llmProfileAttempt'];

  journal = apply(journal, 'llmProfileAttempt', profileAttempt, 3);
  journal = apply(journal, 'llmProfileAttempt', { ...profileAttempt, retryAt: 12_000 }, 4);
  journal = apply(journal, 'nodeError', { node, processId, execution, error: 'Every profile failed' }, 5);

  const key = createRunActivityNodeKey({ rootRunId, graphRunId, nodeId, processId });
  const invocation = journal.rootsById[rootRunId]!.nodeInvocationsByKey[key]!;
  assert.equal(invocation.status, 'error');
  assert.equal(invocation.profileAttempts?.length, 1);
  assert.equal(invocation.profileAttempts?.[0]?.retryAt, 12_000);
  assert.equal(invocation.profileAttempts?.[0]?.sequence, 3);
  assert.equal(invocation.omittedProfileAttemptCount, 0);
});

test('LLM legacy redelivery preserves detached receipts and sequence without incrementing counts', () => {
  let journal = createRunActivityJournal();
  const call: ProcessEventMessageMap['llmCallFinished'] = {
    execution,
    nodeId,
    processId,
    callId: 'call' as never,
    attemptIndex: 0,
    provider: 'openai',
    model: 'gpt-test',
    profileName: 'Primary route',
    durationMs: 250,
    outcome: 'success',
    normalizedUsage: { promptTokens: 20, completionTokens: 2 },
    pricing: { status: 'known', costUsd: 0.01 },
  };
  journal = apply(journal, 'llmCallFinished', call, 1);
  const key = createRunActivityNodeKey({ rootRunId, graphRunId, nodeId, processId });
  const first = journal.rootsById[rootRunId]!.nodeInvocationsByKey[key]!.modelCalls[0]!;
  assert.deepEqual(first.pricing, { status: 'known', costUsd: 0.01 });
  // The metadata journal must not keep mutable provider receipt objects.
  call.normalizedUsage!.promptTokens = 99;
  call.pricing.costUsd = 0.9;
  journal = apply(
    journal,
    'llmCallFinished',
    {
      execution,
      nodeId,
      processId,
      callId: call.callId,
      attemptIndex: 0,
      provider: 'openai',
      model: 'gpt-test',
      outcome: 'success',
      pricing: { status: 'known', costUsd: 0.01 },
    },
    2,
  );
  const invocation = journal.rootsById[rootRunId]!.nodeInvocationsByKey[key]!;
  assert.equal(invocation.modelCallCount, 1);
  assert.equal(invocation.modelCalls.length, 1);
  assert.equal(invocation.omittedModelCallCount, 0);
  const retained = invocation.modelCalls[0]!;
  assert.equal(retained.sequence, first.sequence);
  assert.equal(retained.profileName, 'Primary route');
  assert.equal(retained.durationMs, 250);
  assert.deepEqual(retained.usage, { promptTokens: 20, completionTokens: 2 });
  assert.deepEqual(retained.pricing, { status: 'known', costUsd: 0.01 });
});

test('preserves classifier family and response timeout through replay', () => {
  let journal = createRunActivityJournal();
  journal = apply(journal, 'graphStart', { graph, inputs: {}, execution }, 1);
  journal = apply(journal, 'nodeStart', { node, processId, inputs: {}, execution }, 2);
  journal = apply(
    journal,
    'llmProfileAttempt',
    {
      eventId: 'classifier-timeout',
      durationMs: 500,
      family: 'classifier',
      roundIndex: 0,
      profileIndex: 0,
      profileName: 'Fast classifier',
      attemptIndex: 0,
      nodeId,
      processId,
      provider: 'liquid',
      model: 'd1',
      stage: 'request',
      outcome: 'failure',
      timeoutKind: 'response',
      failureKind: 'timeout',
      classifierUsage: { inputTokens: 1000, outputTokens: 0, estimatedCostUsd: 0.00004 },
      execution,
    },
    3,
  );
  journal = apply(
    journal,
    'llmProfileAttempt',
    {
      eventId: 'classifier-timeout',
      roundIndex: 0,
      nodeId,
      processId,
      provider: 'liquid',
      model: 'd1',
      stage: 'request',
      outcome: 'failure',
      execution,
    },
    4,
  );
  const key = createRunActivityNodeKey({ rootRunId, graphRunId, nodeId, processId });
  const attempts = journal.rootsById[rootRunId]!.nodeInvocationsByKey[key]!.profileAttempts!;
  assert.equal(attempts.length, 1);
  const [attempt] = attempts;
  assert.equal(attempt?.profileName, 'Fast classifier');
  assert.equal(attempt?.attemptIndex, 0);
  assert.equal(attempt?.sequence, 3);
  assert.equal(attempt?.family, 'classifier');
  assert.equal(attempt?.durationMs, 500);
  assert.equal(attempt?.failureKind, 'timeout');
  assert.deepEqual(attempt?.classifierUsage, { inputTokens: 1000, outputTokens: 0, estimatedCostUsd: 0.00004 });
  assert.equal(attempt?.timeoutKind, 'response');
  assert.equal(attempt?.provider, 'liquid');
});

test('keeps first-seen invocation order while parallel nodes finish out of order', () => {
  const firstNode = node;
  const secondNode = { ...node, id: 'node-2' as NodeId, title: 'Second node' };
  const firstProcess = processId;
  const secondProcess = 'process-2' as ProcessId;

  const journal = reduceRunActivityEvents(createRunActivityJournal(), [
    event('start', { project, startGraph: graph, inputs: {}, contextValues: {}, execution }, 1),
    event('nodeStart', { node: firstNode, processId: firstProcess, inputs: {}, execution }, 2),
    event('nodeStart', { node: secondNode, processId: secondProcess, inputs: {}, execution }, 3),
    event('nodeFinish', { node: secondNode, processId: secondProcess, outputs: {}, execution }, 4),
    event('nodeFinish', { node: firstNode, processId: firstProcess, outputs: {}, execution }, 5),
  ]);

  const root = journal.rootsById[rootRunId]!;
  assert.deepEqual(root.nodeInvocationOrder, [
    createRunActivityNodeKey({ rootRunId, graphRunId, nodeId: firstNode.id, processId: firstProcess }),
    createRunActivityNodeKey({ rootRunId, graphRunId, nodeId: secondNode.id, processId: secondProcess }),
  ]);
  assert.ok(
    root.nodeInvocationsByKey[root.nodeInvocationOrder[0]!]!.sequence <
      root.nodeInvocationsByKey[root.nodeInvocationOrder[1]!]!.sequence,
  );
});

test('retains waiting and progress metadata without retaining the user-input callback', () => {
  let journal = reduceRunActivityEvents(createRunActivityJournal(), [
    event('start', { project, startGraph: graph, inputs: {}, contextValues: {}, execution }, 1),
    event(
      'userInput',
      {
        node,
        processId,
        execution,
        inputs: {},
        inputStrings: ['Choose one'],
        renderingType: 'markdown',
        callback: () => {},
      },
      2,
    ),
    event('progress', { node, processId, execution, progress: { percent: 35, message: 'Preparing choices' } }, 3),
  ]);

  const key = createRunActivityNodeKey({ rootRunId, graphRunId, nodeId, processId });
  const invocation = journal.rootsById[rootRunId]!.nodeInvocationsByKey[key]!;
  assert.equal(invocation.status, 'waiting');
  assert.deepEqual(invocation.waitingForUserInput, { questionCount: 1, renderingType: 'markdown' });
  assert.deepEqual(invocation.progress, { percent: 35, message: 'Preparing choices' });
  assert.equal(JSON.stringify(journal).includes('Choose one'), false);

  journal = apply(journal, 'nodeFinish', { node, processId, execution, outputs: {} }, 4);
  assert.equal(journal.rootsById[rootRunId]!.nodeInvocationsByKey[key]!.waitingForUserInput, undefined);
});

test('does not resurrect a terminal invocation from delayed start or user-input events', () => {
  let journal = reduceRunActivityEvents(createRunActivityJournal(), [
    event('start', { project, startGraph: graph, inputs: {}, contextValues: {}, execution }, 1),
    event('nodeStart', { node, processId, execution, inputs: {} }, 2),
    event('nodeFinish', { node, processId, execution, outputs: {} }, 3),
  ]);
  journal = apply(journal, 'nodeStart', { node, processId, execution, inputs: {} }, 4);
  journal = apply(
    journal,
    'userInput',
    {
      node,
      processId,
      execution,
      inputs: {},
      inputStrings: ['Late question'],
      renderingType: 'text',
      callback: () => {},
    },
    5,
  );

  const key = createRunActivityNodeKey({ rootRunId, graphRunId, nodeId, processId });
  const invocation = journal.rootsById[rootRunId]!.nodeInvocationsByKey[key]!;
  assert.equal(invocation.status, 'completed');
  assert.equal(invocation.waitingForUserInput, undefined);
});

test('keys identical node and process IDs independently for each exact graph invocation', () => {
  const secondGraphRunId = 'graph-run-2' as GraphRunId;
  const secondExecution = { ...execution, graphRunId: secondGraphRunId };
  const journal = reduceRunActivityEvents(createRunActivityJournal(), [
    event('nodeStart', { node, processId, inputs: {}, execution }, 1),
    event('nodeStart', { node, processId, inputs: {}, execution: secondExecution }, 2),
  ]);
  const root = journal.rootsById[rootRunId]!;

  assert.equal(root.nodeInvocationOrder.length, 2);
  assert.notEqual(root.nodeInvocationOrder[0], root.nodeInvocationOrder[1]);
  assert.equal(root.nodeInvocationsByKey[root.nodeInvocationOrder[0]!]!.graphRunId, graphRunId);
  assert.equal(root.nodeInvocationsByKey[root.nodeInvocationOrder[1]!]!.graphRunId, secondGraphRunId);
});

test('coalesces split partial outputs into one invocation and tracks output availability', () => {
  const splitNode = { ...node, isSplitRun: true };
  let journal = reduceRunActivityEvents(createRunActivityJournal(), [
    event('nodeStart', { node: splitNode, processId, inputs: {}, execution }, 1),
    event(
      'partialOutput',
      {
        node: splitNode,
        processId,
        index: 4,
        outputs: { ['response' as PortId]: { type: 'string', value: 'four' } },
        execution,
      },
      2,
    ),
    event(
      'partialOutput',
      {
        node: splitNode,
        processId,
        index: 1,
        outputs: { ['response' as PortId]: { type: 'string', value: 'one' } },
        execution,
      },
      3,
    ),
    event(
      'partialOutput',
      {
        node: splitNode,
        processId,
        index: 4,
        outputs: { ['usage' as PortId]: { type: 'number', value: 3 } },
        execution,
      },
      4,
    ),
  ]);

  const key = createRunActivityNodeKey({ rootRunId, graphRunId, nodeId, processId });
  let invocation = journal.rootsById[rootRunId]!.nodeInvocationsByKey[key]!;
  assert.equal(journal.rootsById[rootRunId]!.nodeInvocationOrder.length, 1);
  assert.equal(invocation.partialOutputCount, 3);
  assert.deepEqual(invocation.splitOutputIndices, [1, 4]);
  assert.deepEqual(invocation.splitOutputPortIds[4], ['response', 'usage']);
  assert.equal(invocation.outputsAvailable, true);

  journal = apply(journal, 'nodeOutputsCleared', { node: splitNode, processId, execution }, 5);
  invocation = journal.rootsById[rootRunId]!.nodeInvocationsByKey[key]!;
  assert.equal(invocation.outputsAvailable, false);
  assert.equal(invocation.outputsClearedAt, 5);
  assert.equal(invocation.outputRevision, 4);
});

test('attaches bounded model and tool traces without duplicating identified events', () => {
  let journal = createRunActivityJournal({ modelCallsPerInvocation: 1, toolCallsPerInvocation: 2 });
  journal = apply(
    journal,
    'llmCallFinished',
    {
      execution,
      callId: 'call-1' as never,
      nodeId,
      processId,
      provider: 'custom',
      model: 'gpt-test',
      customProviderApi: 'responses',
      outcome: 'success',
      attemptIndex: 0,
      pricing: { status: 'unknown' },
      durationMs: 10,
    },
    1,
  );
  journal = apply(
    journal,
    'llmCallFinished',
    {
      execution,
      callId: 'call-1' as never,
      nodeId,
      processId,
      provider: 'custom',
      model: 'gpt-test',
      customProviderApi: 'responses',
      outcome: 'success',
      attemptIndex: 0,
      pricing: { status: 'unknown' },
      durationMs: 12,
    },
    2,
  );
  journal = apply(
    journal,
    'llmCallFinished',
    {
      execution,
      callId: 'call-2' as never,
      nodeId,
      processId,
      provider: 'openai',
      model: 'gpt-test',
      outcome: 'provider-failure',
      attemptIndex: 1,
      pricing: { status: 'unknown' },
    },
    3,
  );
  journal = apply(
    journal,
    'toolCallFinished',
    {
      execution,
      toolCallId: 'tool-1',
      toolName: 'search',
      sourceNodeId: nodeId,
      sourceProcessId: processId,
      resultOwner: {
        nodeId: 'delegate' as NodeId,
        processId: 'delegate-process' as ProcessId,
        outputPortId: 'output' as PortId,
      },
      handlerKind: 'graph',
      outcome: 'success',
      durationMs: 5,
    },
    4,
  );
  journal = apply(
    journal,
    'toolCallFinished',
    {
      execution,
      toolCallId: 'tool-1',
      toolName: 'search',
      sourceNodeId: nodeId,
      sourceProcessId: processId,
      handlerKind: 'graph',
      outcome: 'success',
      durationMs: 6,
    },
    5,
  );
  journal = apply(
    journal,
    'toolCallFinished',
    {
      execution,
      toolName: 'anonymous',
      sourceNodeId: nodeId,
      sourceProcessId: processId,
      handlerKind: 'external',
      outcome: 'success',
    },
    6,
  );
  journal = apply(
    journal,
    'toolCallFinished',
    {
      execution,
      toolName: 'overflow',
      sourceNodeId: nodeId,
      sourceProcessId: processId,
      handlerKind: 'external',
      outcome: 'failure',
    },
    7,
  );

  const key = createRunActivityNodeKey({ rootRunId, graphRunId, nodeId, processId });
  const invocation = journal.rootsById[rootRunId]!.nodeInvocationsByKey[key]!;
  assert.equal(invocation.modelCallCount, 2);
  assert.equal(invocation.modelCalls.length, 1);
  assert.equal(invocation.modelCalls[0]!.durationMs, 12);
  assert.equal(invocation.modelCalls[0]!.customProviderApi, 'responses');
  assert.equal(invocation.omittedModelCallCount, 1);
  assert.equal(invocation.toolCallCount, 3);
  assert.equal(invocation.toolCalls.length, 2);
  assert.equal(invocation.toolCalls[0]!.durationMs, 6);
  assert.deepEqual(invocation.toolCalls[0]!.resultOwner, {
    nodeId: 'delegate',
    processId: 'delegate-process',
    outputPortId: 'output',
  });
  assert.equal(invocation.omittedToolCallCount, 1);
});

test('does not invent exact node identities for legacy events with missing execution metadata', () => {
  let journal = apply(
    createRunActivityJournal(),
    'start',
    { project, startGraph: graph, inputs: {}, contextValues: {}, execution },
    1,
  );

  journal = apply(journal, 'nodeStart', { node, processId, inputs: {}, execution: undefined }, 2);

  const root = journal.rootsById[rootRunId]!;
  assert.equal(root.nodeInvocationOrder.length, 0);
  assert.equal(root.omittedLegacyEventCount, 1);

  journal = apply(journal, 'done', { results: {} }, 3);
  assert.equal(journal.rootsById[rootRunId]!.status, 'completed');
});

test('keeps all active roots and only the configured number of completed roots', () => {
  const root2 = 'root-2' as RootRunId;
  const run2 = 'graph-run-2' as GraphRunId;
  const execution2 = { ...execution, rootRunId: root2, graphRunId: run2 };
  let journal = createRunActivityJournal({ completedRootCount: 1 });

  journal = apply(journal, 'graphStart', { graph, inputs: {}, execution }, 1);
  journal = apply(journal, 'graphFinish', { graph, outputs: {}, execution }, 2);
  journal = apply(journal, 'graphStart', { graph, inputs: {}, execution: execution2 }, 3);
  journal = apply(journal, 'graphFinish', { graph, outputs: {}, execution: execution2 }, 4);

  assert.equal(journal.rootsById[rootRunId], undefined);
  assert.equal(journal.rootsById[root2]!.status, 'completed');
  assert.deepEqual(journal.rootOrder, [root2]);
  assert.equal(journal.latestCompletedRootRunId, root2);
});

test('treats processor done after an exact root graph finish as an idempotent confirmation', () => {
  let journal = reduceRunActivityEvents(createRunActivityJournal(), [
    event('graphStart', { graph, inputs: {}, execution }, 1),
    event('graphFinish', { graph, outputs: {}, execution }, 2),
  ]);

  journal = apply(journal, 'done', { results: {} }, 3);
  assert.equal(journal.rootsById[rootRunId]!.status, 'completed');
  assert.equal(journal.rootsById[rootRunId]!.finishedAt, 2);
  assert.equal(journal.ignoredLegacyEventCount, 0);
});

test('does not let an exact root terminal confirmation settle another concurrent root', () => {
  const root2 = 'root-2' as RootRunId;
  const run2 = 'graph-run-2' as GraphRunId;
  const execution2 = { ...execution, rootRunId: root2, graphRunId: run2 };
  let journal = reduceRunActivityEvents(createRunActivityJournal(), [
    event('graphStart', { graph, inputs: {}, execution }, 1),
    event('graphStart', { graph, inputs: {}, execution: execution2 }, 2),
    event('graphFinish', { graph, outputs: {}, execution }, 3),
  ]);

  // The processor emits this unscoped confirmation immediately after its
  // exact graphFinish. Root 2 is now the only active run, but does not own it.
  journal = apply(journal, 'done', { results: {} }, 4);

  assert.equal(journal.rootsById[rootRunId]!.status, 'completed');
  assert.equal(journal.rootsById[root2]!.status, 'running');
  assert.deepEqual(journal.activeRootRunIds, [root2]);
  assert.equal(journal.pendingUnscopedTerminalConfirmations, 0);
});

test('an identified late cancellation failure never finishes a neighboring active root', () => {
  const other = { ...execution, rootRunId: 'other' as RootRunId, graphRunId: 'other-run' as GraphRunId };
  let journal = reduceRunActivityEvents(createRunActivityJournal(), [
    event('graphStart', { graph, inputs: {}, execution }, 1),
    event('graphStart', { graph, inputs: {}, execution: other }, 2),
    event('graphAbort', { graph, successful: false, execution }, 3),
  ]);
  journal = apply(journal, 'abort', { successful: false, execution }, 4);
  journal = apply(journal, 'graphError', { graph, error: 'cleanup failed', execution }, 5);
  journal = apply(journal, 'error', { error: 'cleanup failed', execution }, 6);
  assert.equal(journal.rootsById[other.rootRunId]!.status, 'running');
  assert.equal(journal.pendingUnscopedTerminalConfirmations, 0);
});

test('identified duplicate confirmations cannot consume another legacy root confirmation', () => {
  const second = { ...execution, rootRunId: 'second' as RootRunId, graphRunId: 'second-run' as GraphRunId };
  const active = { ...execution, rootRunId: 'active' as RootRunId, graphRunId: 'active-run' as GraphRunId };
  let journal = reduceRunActivityEvents(createRunActivityJournal({ completedRootCount: 3 }), [
    event('graphStart', { graph, inputs: {}, execution }, 1),
    event('graphStart', { graph, inputs: {}, execution: second }, 2),
    event('graphStart', { graph, inputs: {}, execution: active }, 3),
    event('graphFinish', { graph, outputs: {}, execution }, 4),
    event('graphFinish', { graph, outputs: {}, execution: second }, 5),
  ]);
  journal = apply(journal, 'done', { results: {}, execution: second }, 6);
  journal = apply(journal, 'done', { results: {}, execution: second }, 7);
  assert.equal(journal.pendingUnscopedTerminalConfirmations, 1);
  journal = apply(journal, 'done', { results: {} }, 8);
  assert.equal(journal.pendingUnscopedTerminalConfirmations, 0);
  assert.equal(journal.rootsById[active.rootRunId]!.status, 'running');
});

test('identified pause and resume affect only their own root during concurrent execution', () => {
  const other = { ...execution, rootRunId: 'other' as RootRunId, graphRunId: 'other-run' as GraphRunId };
  let journal = reduceRunActivityEvents(createRunActivityJournal(), [
    event('graphStart', { graph, inputs: {}, execution }, 1),
    event('graphStart', { graph, inputs: {}, execution: other }, 2),
  ]);
  journal = apply(journal, 'pause', { execution }, 3);
  assert.equal(journal.rootsById[rootRunId]!.paused, true);
  assert.equal(journal.rootsById[other.rootRunId]!.paused, false);
  journal = apply(journal, 'resume', { execution }, 4);
  assert.equal(journal.rootsById[rootRunId]!.paused, false);
});

test('legacy abort cleanup confirmations remain isolated from concurrent roots', () => {
  const other = { ...execution, rootRunId: 'other' as RootRunId, graphRunId: 'other-run' as GraphRunId };
  let journal = reduceRunActivityEvents(createRunActivityJournal(), [
    event('graphStart', { graph, inputs: {}, execution }, 1),
    event('graphStart', { graph, inputs: {}, execution: other }, 2),
    event('graphAbort', { graph, successful: false, execution }, 3),
    event('abort', { successful: false }, 4),
    event('graphError', { graph, error: 'cleanup failed', execution }, 5),
    event('error', { error: 'cleanup failed' }, 6),
  ]);
  assert.equal(journal.rootsById[other.rootRunId]!.status, 'running');
  assert.equal(journal.pendingUnscopedTerminalConfirmations, 0);
  const legacy = { ...journal, pendingUnscopedTerminalConfirmations: 1 };
  delete legacy.pendingTerminalRootRunIds;
  journal = apply(legacy, 'done', { results: {} }, 7);
  assert.equal(journal.rootsById[other.rootRunId]!.status, 'running');
});

test('pending lifecycle identities stay bounded without letting unknown confirmations finish another root', () => {
  let journal = createRunActivityJournal();
  for (let index = 0; index < 40; index++) {
    const scoped = { ...execution, rootRunId: `root-${index}` as RootRunId, graphRunId: `run-${index}` as GraphRunId };
    journal = apply(journal, 'graphStart', { graph, inputs: {}, execution: scoped }, index * 2);
    journal = apply(journal, 'graphFinish', { graph, outputs: {}, execution: scoped }, index * 2 + 1);
  }
  assert.equal(journal.pendingTerminalRootRunIds!.length, 32);
  assert.equal(journal.pendingUnscopedTerminalConfirmations, 40);
  const other = { ...execution, rootRunId: 'active' as RootRunId, graphRunId: 'active-run' as GraphRunId };
  journal = apply(journal, 'graphStart', { graph, inputs: {}, execution: other }, 90);
  journal = apply(
    journal,
    'error',
    { error: 'old failure', execution: { ...execution, rootRunId: 'unknown' as RootRunId } },
    91,
  );
  assert.equal(journal.rootsById[other.rootRunId]!.status, 'running');
  journal = apply(journal, 'done', { results: {} }, 92);
  assert.equal(journal.pendingUnscopedTerminalConfirmations, 39);
  assert.equal(journal.pendingTerminalRootRunIds!.length, 32);
});

test('marks invocations with missing terminal events truthfully when their root settles', () => {
  let journal = reduceRunActivityEvents(createRunActivityJournal(), [
    event('graphStart', { graph, inputs: {}, execution }, 1),
    event('nodeStart', { node, processId, inputs: {}, execution }, 2),
    event('graphFinish', { graph, outputs: {}, execution }, 6),
  ]);
  const key = createRunActivityNodeKey({ rootRunId, graphRunId, nodeId, processId });
  let invocation = journal.rootsById[rootRunId]!.nodeInvocationsByKey[key]!;
  assert.equal(invocation.status, 'unknown');
  assert.equal(invocation.terminalEventMissing, true);
  assert.equal(invocation.finishedAt, 6);
  assert.equal(invocation.durationMs, undefined);

  const abortedRoot = 'aborted-root' as RootRunId;
  const abortedRun = 'aborted-run' as GraphRunId;
  const abortedExecution = { ...execution, rootRunId: abortedRoot, graphRunId: abortedRun };
  journal = reduceRunActivityEvents(journal, [
    event('graphStart', { graph, inputs: {}, execution: abortedExecution }, 7),
    event('nodeStart', { node, processId, inputs: {}, execution: abortedExecution }, 8),
    event('graphAbort', { graph, successful: false, execution: abortedExecution }, 9),
  ]);
  invocation =
    journal.rootsById[abortedRoot]!.nodeInvocationsByKey[
      createRunActivityNodeKey({ rootRunId: abortedRoot, graphRunId: abortedRun, nodeId, processId })
    ]!;
  assert.equal(invocation.status, 'aborted');
  assert.equal(invocation.terminalEventMissing, true);
  assert.equal(invocation.durationMs, undefined);

  journal = apply(
    journal,
    'nodeFinish',
    { node, processId, outputs: {}, execution: abortedExecution, durationMs: 2 },
    10,
  );
  invocation =
    journal.rootsById[abortedRoot]!.nodeInvocationsByKey[
      createRunActivityNodeKey({ rootRunId: abortedRoot, graphRunId: abortedRun, nodeId, processId })
    ]!;
  assert.equal(invocation.status, 'completed');
  assert.equal(invocation.terminalEventMissing, undefined);
  assert.equal(invocation.durationMs, 2);
});

test('settling a root clears a waiting invocation without inventing its duration', () => {
  const journal = reduceRunActivityEvents(createRunActivityJournal(), [
    event('graphStart', { graph, inputs: {}, execution, replayRecordedAt: 10_000 }, 1_000_000),
    event(
      'userInput',
      {
        node,
        processId,
        execution,
        inputs: {},
        inputStrings: ['Choose one'],
        renderingType: 'text',
        callback: () => {},
        replayRecordedAt: 10_200,
      },
      1_000_001,
    ),
    event('graphAbort', { graph, successful: false, execution, replayRecordedAt: 40_000 }, 1_000_002),
  ]);

  const invocation =
    journal.rootsById[rootRunId]!.nodeInvocationsByKey[
      createRunActivityNodeKey({ rootRunId, graphRunId, nodeId, processId })
    ]!;
  assert.equal(invocation.status, 'aborted');
  assert.equal(invocation.terminalEventMissing, true);
  assert.equal(invocation.waitingForUserInput, undefined);
  assert.equal(invocation.progress, undefined);
  assert.equal(invocation.durationMs, undefined);
});

test('keeps physical model timing out of lifecycle reconstruction when a node start is missing', () => {
  const historicalStart = 10_200;
  const journal = reduceRunActivityEvents(createRunActivityJournal(), [
    event('graphStart', { graph, inputs: {}, execution, replayRecordedAt: 10_000 }, 1_000_000),
    event(
      'llmCallFinished',
      {
        callId: 'model-call' as ProcessEventMessageMap['llmCallFinished']['callId'],
        nodeId,
        processId,
        execution,
        provider: 'openai',
        model: 'mock-model',
        outcome: 'success',
        attemptIndex: 0,
        pricing: { status: 'unknown' },
        startedAt: historicalStart,
        durationMs: 15_000,
        // A physical-call timestamp cannot shift the root/node lifecycle
        // clock, even if a malformed recording places it before graph start.
        replayRecordedAt: 100,
      },
      1_000_001,
    ),
    event('graphAbort', { graph, successful: false, execution, replayRecordedAt: 40_000 }, 1_000_002),
  ]);

  const root = journal.rootsById[rootRunId]!;
  const invocation = root.nodeInvocationsByKey[createRunActivityNodeKey({ rootRunId, graphRunId, nodeId, processId })]!;
  assert.equal(root.graphRunsById[graphRunId]!.startedAt, 1_000_000);
  assert.equal(invocation.startedAt, undefined);
  assert.equal(invocation.durationMs, undefined);
  assert.equal(invocation.modelCalls[0]?.startedAt, historicalStart);
  assert.equal(invocation.modelCalls[0]?.durationMs, 15_000);
  assert.equal(getRunActivityRootDurationMs(root, 9_999_999), 30_000);
});

test('does not reopen a settled root from delayed start, graph, or node lifecycle events', () => {
  const lateNode = { ...node, id: 'late-node' as NodeId };
  let journal = reduceRunActivityEvents(createRunActivityJournal(), [
    event('graphStart', { graph, inputs: {}, execution }, 1),
    event('nodeStart', { node, processId, inputs: {}, execution }, 2),
    event('graphFinish', { graph, outputs: {}, execution }, 3),
  ]);

  journal = apply(journal, 'start', { project, startGraph: graph, inputs: {}, contextValues: {}, execution }, 4);
  journal = apply(journal, 'graphStart', { graph, inputs: {}, execution }, 5);
  journal = apply(journal, 'nodeStart', { node: lateNode, processId, inputs: {}, execution }, 6);
  journal = apply(
    journal,
    'userInput',
    {
      node: lateNode,
      processId,
      execution,
      inputs: {},
      inputStrings: ['Late question'],
      renderingType: 'text',
      callback: () => {},
    },
    7,
  );
  journal = apply(
    journal,
    'progress',
    { node: lateNode, processId, execution, progress: { percent: 50, message: 'Late progress' } },
    8,
  );

  const root = journal.rootsById[rootRunId]!;
  const lateInvocation =
    root.nodeInvocationsByKey[createRunActivityNodeKey({ rootRunId, graphRunId, nodeId: lateNode.id, processId })]!;
  assert.equal(root.status, 'completed');
  assert.equal(root.finishedAt, 3);
  assert.deepEqual(journal.activeRootRunIds, []);
  assert.equal(root.graphRunsById[graphRunId]!.status, 'completed');
  assert.equal(lateInvocation.status, 'unknown');
  assert.equal(lateInvocation.terminalEventMissing, true);
  assert.equal(lateInvocation.waitingForUserInput, undefined);
  assert.equal(lateInvocation.progress, undefined);
});

test('does not let a delayed partial output resurrect a missing-terminal invocation', () => {
  let journal = reduceRunActivityEvents(createRunActivityJournal(), [
    event('graphStart', { graph, inputs: {}, execution }, 1),
    event('nodeStart', { node, processId, inputs: {}, execution }, 2),
    event('graphFinish', { graph, outputs: {}, execution }, 3),
  ]);
  journal = apply(journal, 'partialOutput', { node, processId, execution, index: 0, outputs: {} }, 4);

  const invocation =
    journal.rootsById[rootRunId]!.nodeInvocationsByKey[
      createRunActivityNodeKey({ rootRunId, graphRunId, nodeId, processId })
    ]!;
  assert.equal(invocation.status, 'unknown');
  assert.equal(invocation.terminalEventMissing, true);
  assert.equal(invocation.partialOutputCount, 0);
  assert.equal(invocation.outputsAvailable, false);
});

test('does not mislabel a root graph when the first exact event belongs to a subgraph', () => {
  const subgraphId = 'subgraph' as GraphId;
  const subgraphRunId = 'subgraph-run' as GraphRunId;
  const subgraph: NodeGraph = {
    metadata: { id: subgraphId, name: 'Child graph' },
    nodes: [],
    connections: [],
  };
  const subgraphExecution: GraphExecutionMetadata = {
    rootRunId,
    graphRunId: subgraphRunId,
    graphId: subgraphId,
    parentGraphRunId: graphRunId,
  };
  let journal = apply(
    createRunActivityJournal(),
    'graphStart',
    { graph: subgraph, inputs: {}, execution: subgraphExecution },
    1,
  );
  assert.equal(journal.rootsById[rootRunId]!.rootGraphId, undefined);

  journal = apply(journal, 'graphStart', { graph, inputs: {}, execution }, 2);
  assert.equal(journal.rootsById[rootRunId]!.rootGraphId, graphId);
  assert.equal(journal.rootsById[rootRunId]!.rootGraphName, 'Main graph');
});

test('does not attach an unscoped terminal event when multiple roots are active', () => {
  const root2 = 'root-2' as RootRunId;
  const run2 = 'graph-run-2' as GraphRunId;
  const execution2 = { ...execution, rootRunId: root2, graphRunId: run2 };
  let journal = reduceRunActivityEvents(createRunActivityJournal(), [
    event('graphStart', { graph, inputs: {}, execution }, 1),
    event('graphStart', { graph, inputs: {}, execution: execution2 }, 2),
  ]);

  journal = apply(journal, 'abort', { successful: false, error: 'ambiguous abort' }, 3);
  assert.equal(journal.rootsById[rootRunId]!.status, 'running');
  assert.equal(journal.rootsById[root2]!.status, 'running');
  assert.equal(journal.ignoredLegacyEventCount, 1);
});

function event<TType extends RunActivityEvent['type']>(
  type: TType,
  data: Extract<RunActivityEvent, { type: TType }>['data'],
  occurredAt: number,
): Extract<RunActivityEvent, { type: TType }> {
  return { type, data, occurredAt } as Extract<RunActivityEvent, { type: TType }>;
}

function apply<TType extends RunActivityEvent['type']>(
  journal: ReturnType<typeof createRunActivityJournal>,
  type: TType,
  data: Extract<RunActivityEvent, { type: TType }>['data'],
  occurredAt: number,
) {
  return reduceRunActivityJournal(journal, { type, data, occurredAt } as RunActivityEvent);
}
