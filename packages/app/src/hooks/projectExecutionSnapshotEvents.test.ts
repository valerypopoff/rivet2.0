import assert from 'node:assert/strict';
import test from 'node:test';
import {
  WarningsPort,
  type AgentTraceEvent,
  type DataValue,
  type GraphId,
  type GraphRunId,
  type NodeId,
  type PortId,
  type ProcessId,
  type ProjectId,
  type RootRunId,
} from '@valerypopoff/rivet2-core';
import type { DataRefStore } from '../providers/ProvidersContext.js';
import { createRunActivityNodeKey, settleObservedRunActivityRoot } from '../features/runActivity/runActivityJournal.js';
import { createEmptyProjectExecutionSnapshot, type ProjectExecutionSnapshot } from '../state/dataFlow.js';
import { MISSING_DEBUGGER_TERMINAL_EVENT_WARNING } from './graphExecutionEventHelpers.js';
import {
  applyProcessEventToProjectExecutionSnapshot,
  resetPassiveProjectExecutionDisplay,
} from './projectExecutionSnapshotEvents.js';

function createDataRefStore(): DataRefStore {
  const values = new Map<string, DataValue>();

  return {
    get: (key) => values.get(key),
    set: (key, value) => {
      values.set(key, value);
    },
    delete: (key) => {
      values.delete(key);
    },
  };
}

test('passive run reset clears every canvas view and selection, releases exact refs once and preserves non-canvas owners', () => {
  const snapshot = createEmptyProjectExecutionSnapshot();
  const nodeId = 'node' as NodeId;
  const oldRoot = 'old' as RootRunId;
  const otherRoot = 'other' as RootRunId;
  const refs = createDataRefStore();
  refs.set('old-ref', { type: 'string', value: 'large data' });
  refs.set('neighbor-ref', { type: 'string', value: 'keep' });
  const removed: string[] = [];
  const refStore = {
    ...refs,
    delete(id: string) {
      removed.push(id);
      refs.delete(id);
    },
  };
  snapshot.lastRecording = 'keep-recording';
  snapshot.completedRootRunIds = [oldRoot, otherRoot];
  snapshot.lastRunDataByNode[nodeId] = [
    {
      processId: 'process' as ProcessId,
      rootRunId: oldRoot,
      data: {
        outputData: Object.fromEntries(
          ['first', 'second'].map((key) => [
            key,
            {
              type: 'string',
              storage: 'ref',
              refId: 'old-ref',
              preview: { kind: 'summary', label: 'large data' },
            },
          ]),
        ) as never,
      },
    },
  ];
  for (const key of ['root:one', 'root:two']) {
    snapshot.graphRunHistoryByView[key as never] = [
      {
        graphId: key as GraphId,
        graphRunId: key as GraphRunId,
        rootRunId: oldRoot,
        status: 'ok',
      },
    ];
    snapshot.selectedGraphRunByView[key as never] = key as GraphRunId;
  }
  snapshot.selectedProcessPageNodes[nodeId] = 3;
  snapshot.selectedLLMChatOutputPageByInvocation = { old: 'old-page' };
  const before = structuredClone(snapshot);
  const next = resetPassiveProjectExecutionDisplay(snapshot, refStore);
  for (const field of [
    'lastRunDataByNode',
    'graphRunHistoryByView',
    'selectedGraphRunByView',
    'selectedProcessPageNodes',
    'selectedLLMChatOutputPageByInvocation',
  ] as const)
    assert.deepEqual(next[field], {});
  assert.deepEqual(next.completedRootRunIds, [otherRoot]);
  assert.deepEqual(removed, ['old-ref']);
  assert.ok(refs.get('neighbor-ref'));
  assert.equal(next.lastRecording, snapshot.lastRecording);
  assert.equal(next.frozenNodeOutputs, snapshot.frozenNodeOutputs);
  assert.equal(next.runActivityJournal, snapshot.runActivityJournal);
  assert.equal(next.graphRunning, false);
  assert.deepEqual(snapshot, before, 'reset does not mutate the old snapshot');
});

test('identified inactive completion reconciles only its own root, matching active-source behavior', () => {
  const snapshot = createEmptyProjectExecutionSnapshot();
  const nodeId = 'node' as NodeId;
  snapshot.lastRunDataByNode[nodeId] = ['root-a', 'root-b'].map((root) => ({
    processId: root as ProcessId,
    rootRunId: root as RootRunId,
    data: { status: { type: 'running' } },
  }));
  const result = applyProcessEventToProjectExecutionSnapshot({
    message: 'done',
    projectId: 'project' as ProjectId,
    refStore: createDataRefStore(),
    snapshot,
    data: {
      results: {},
      execution: {
        projectId: 'project' as ProjectId,
        rootRunId: 'root-b' as RootRunId,
        graphRunId: 'b' as GraphRunId,
        graphId: 'graph' as GraphId,
      },
    },
  }).snapshot;
  assert.equal(result.lastRunDataByNode[nodeId]![0]!.data.status?.type, 'running');
  assert.notEqual(result.lastRunDataByNode[nodeId]![1]!.data.status?.type, 'running');
  assert.equal(snapshot.lastRunDataByNode[nodeId]![1]!.data.status?.type, 'running', 'input snapshot is unchanged');
});

test('duplicate graph starts and abort cleanup terminals cannot consume a sibling running graph', () => {
  const projectId = 'b' as ProjectId;
  const refStore = createDataRefStore();
  let snapshot = createEmptyProjectExecutionSnapshot();
  const graph = { metadata: { id: 'main' as GraphId }, nodes: [], connections: [] };
  const first = { graphId: 'main' as GraphId, graphRunId: 'first' as GraphRunId, rootRunId: 'root' as RootRunId };
  const sibling = { ...first, graphRunId: 'sibling' as GraphRunId };
  const emit = (message: 'graphStart' | 'graphAbort' | 'graphError' | 'graphFinish', execution = first) => {
    snapshot = applyProcessEventToProjectExecutionSnapshot({
      message,
      projectId,
      refStore,
      snapshot,
      data: { graph, execution, inputs: {}, outputs: {}, error: 'cancelled' },
    }).snapshot;
  };
  emit('graphStart');
  emit('graphStart', sibling);
  emit('graphStart');
  assert.deepEqual(snapshot.runningGraphs, ['main', 'main'], 'repeated start must not acquire another running slot');
  emit('graphAbort');
  assert.deepEqual(snapshot.runningGraphs, ['main']);
  emit('graphError');
  emit('graphError');
  emit('graphError', { ...first, graphRunId: 'missing-start' as GraphRunId });
  assert.deepEqual(snapshot.runningGraphs, ['main'], 'cleanup and repeated terminals must not consume the sibling');
  emit('graphStart');
  assert.deepEqual(snapshot.runningGraphs, ['main'], 'late start cannot reopen a terminal invocation');
  emit('graphFinish', sibling);
  assert.deepEqual(snapshot.runningGraphs, []);
});

test('passive canvas rebasing preserves repeated child call ancestry until the real root settles', () => {
  const projectId = 'b' as ProjectId;
  const rootRunId = 'a-root' as RootRunId;
  const refStore = createDataRefStore();
  let snapshot = createEmptyProjectExecutionSnapshot();
  for (const invocation of ['first', 'second']) {
    const execution = {
      projectId,
      rootRunId,
      graphRunId: invocation as GraphRunId,
      graphId: 'main' as GraphId,
      parentGraphRunId: 'a-graph' as GraphRunId,
      projectScope: '\u0000rivet-subgraph:latest:b',
    };
    for (const message of ['graphStart', 'graphFinish'] as const) {
      const activityData = {
        execution,
        graph: { metadata: { id: execution.graphId, name: 'B' }, nodes: [], connections: [] },
        inputs: {},
        outputs: {},
      };
      snapshot = applyProcessEventToProjectExecutionSnapshot({
        message,
        projectId,
        refStore,
        snapshot,
        activityData,
        data: { ...activityData, execution: { ...execution, parentGraphRunId: undefined, projectScope: undefined } },
      }).snapshot;
      assert.equal(snapshot.runActivityJournal.rootsById[rootRunId]!.status, 'running');
    }
  }
  const journal = snapshot.runActivityJournal;
  assert.deepEqual(journal.rootsById[rootRunId]!.graphRunOrder, ['first', 'second']);
  assert.equal(journal.rootsById[rootRunId]!.graphRunsById.first!.projectId, projectId);
  assert.equal(journal.rootsById[rootRunId]!.graphRunsById.first!.parentGraphRunId, 'a-graph');
  assert.equal(journal.pendingUnscopedTerminalConfirmations, 0);
  const completed = settleObservedRunActivityRoot(journal, rootRunId, 'completed', 42);
  assert.equal(completed.rootsById[rootRunId]!.status, 'completed');
  assert.equal(completed.rootsById[rootRunId]!.finishedAt, 42);
  assert.equal(settleObservedRunActivityRoot(completed, rootRunId, 'aborted'), completed);
  assert.equal(journal.rootsById[rootRunId]!.status, 'running');
});

test('disconnect closes only the observed root in Run Activity, including unfinished nodes', () => {
  const refStore = createDataRefStore();
  const projectId = 'b' as ProjectId;
  let snapshot = createEmptyProjectExecutionSnapshot();
  for (const root of ['one', 'two'])
    snapshot = applyProcessEventToProjectExecutionSnapshot({
      message: 'nodeStart',
      projectId,
      snapshot,
      refStore,
      data: {
        execution: { rootRunId: root as RootRunId, graphRunId: root as GraphRunId, graphId: 'main' as GraphId },
        node: { id: 'node' as NodeId },
        processId: root as ProcessId,
        inputs: {},
      } as never,
    }).snapshot;
  const journal = settleObservedRunActivityRoot(snapshot.runActivityJournal, 'one' as RootRunId, 'aborted');
  assert.equal(journal.rootsById.one!.status, 'aborted');
  assert.equal(Object.values(journal.rootsById.one!.nodeInvocationsByKey)[0]!.status, 'aborted');
  assert.equal(journal.rootsById.two!.status, 'running');
  assert.equal(settleObservedRunActivityRoot(journal, 'two' as RootRunId, 'error').rootsById.two!.status, 'error');
});

test('passive user input reaches Run Activity without creating a second interactive prompt', () => {
  const snapshot = applyProcessEventToProjectExecutionSnapshot({
    message: 'userInput',
    activityOnly: true,
    projectId: 'b' as ProjectId,
    refStore: createDataRefStore(),
    snapshot: createEmptyProjectExecutionSnapshot(),
    data: {
      execution: { rootRunId: 'a-root', graphRunId: 'b-run', graphId: 'main' },
      node: { id: 'node' },
      processId: 'process',
      inputs: {},
      inputStrings: ['Question?'],
      renderingType: 'text',
    } as never,
  }).snapshot;
  assert.deepEqual(snapshot.userInputQuestions, {});
  const root = snapshot.runActivityJournal.rootsById['a-root']!;
  assert.equal(Object.values(root.nodeInvocationsByKey)[0]!.waitingForUserInput?.questionCount, 1);
});

test('return-to-source canvas projection leaves lifecycle journaling to the original source dispatcher', () => {
  const before = createEmptyProjectExecutionSnapshot();
  const result = applyProcessEventToProjectExecutionSnapshot({
    message: 'graphFinish',
    activityData: false,
    projectId: 'a' as ProjectId,
    snapshot: before,
    refStore: createDataRefStore(),
    data: {
      graph: { metadata: { id: 'helper' } },
      execution: { graphId: 'helper', graphRunId: 'helper-run', rootRunId: 'root' },
    } as never,
  });
  assert.equal(result.snapshot.runActivityJournal, before.runActivityJournal);
  assert.equal(result.snapshot.runActivityJournal.pendingUnscopedTerminalConfirmations, 0);
});

test('unmatched graph observations tolerate legacy snapshots without a Run Activity journal', () => {
  const journal = settleObservedRunActivityRoot(undefined, 'missing' as RootRunId, 'completed');
  assert.deepEqual(journal.rootOrder, []);
});

test('called-project terminal events tolerate inactive snapshots created before prompt storage was added', () => {
  const snapshot = createEmptyProjectExecutionSnapshot();
  delete (snapshot as Partial<ProjectExecutionSnapshot>).userInputQuestions;
  const execution = {
    graphId: 'called-graph' as GraphId,
    graphRunId: 'called-run' as GraphRunId,
    rootRunId: 'caller-root' as RootRunId,
    projectScope: '\u0000rivet-subgraph:latest:called',
  };
  for (const message of ['nodeFinish', 'nodeError', 'nodeExcluded'] as const) {
    const result = applyProcessEventToProjectExecutionSnapshot({
      message,
      snapshot,
      projectId: 'caller' as ProjectId,
      refStore: createDataRefStore(),
      data: {
        execution,
        node: { id: 'called-node' },
        processId: 'called-process',
        inputs: {},
        outputs: {},
        error: 'failed',
        reason: 'excluded',
      } as never,
    });
    assert.deepEqual(result.snapshot.lastRunDataByNode, {});
    assert.deepEqual(result.snapshot.userInputQuestions, {});
    assert.ok(result.snapshot.runActivityJournal.rootsById[execution.rootRunId]);
  }
  assert.equal(Object.hasOwn(snapshot, 'userInputQuestions'), false);
});

test('omitted node observations survive completion without hiding real values from the other frame', () => {
  const nodeId = 'expr' as NodeId;
  for (const omission of ['inputs', 'outputs', 'none'] as const) {
    const context = { projectId: 'project' as ProjectId, refStore: createDataRefStore() };
    const event = { node: { id: nodeId }, processId: 'process' as ProcessId };
    const inputs = omission === 'inputs' ? {} : { a: { type: 'string', value: '' } };
    const outputs = omission === 'outputs' ? {} : { output: { type: 'string', value: 'string' } };
    const start = applyProcessEventToProjectExecutionSnapshot({
      ...context,
      message: 'nodeStart',
      snapshot: undefined,
      data: { ...event, inputs, diagnosticsIncomplete: omission === 'inputs' } as never,
    });
    const { snapshot } = applyProcessEventToProjectExecutionSnapshot({
      ...context,
      message: 'nodeFinish',
      snapshot: start.snapshot,
      data: { ...event, outputs, diagnosticsIncomplete: omission === 'outputs' } as never,
    });
    const data = snapshot.lastRunDataByNode[nodeId]![0]!.data;
    assert.equal(data.status?.type, 'ok');
    assert.equal(Boolean(data.diagnosticsIncomplete), omission !== 'none');
    assert.equal(Boolean(data.inputDataOmitted), omission === 'inputs');
    assert.deepEqual(
      data.inputData,
      omission === 'inputs' ? {} : { a: { type: 'string', storage: 'inline', value: '' } },
    );
    assert.deepEqual(
      data.outputData,
      omission === 'outputs' ? {} : { output: { type: 'string', storage: 'inline', value: 'string' } },
    );
  }
});

test('inactive non-split partials retain selected history while split partials continue following latest', () => {
  const nodeId = 'selection-node' as NodeId;
  const processId = 'selection-process' as ProcessId;
  const execution = { graphId: 'graph' as GraphId, graphRunId: 'run' as GraphRunId, rootRunId: 'root' as RootRunId };
  const snapshot = createEmptyProjectExecutionSnapshot();
  snapshot.selectedProcessPageNodes[nodeId] = 2;
  snapshot.lastRunDataByNode[nodeId] = [{ processId, data: { status: { type: 'running' } } }];
  for (const isSplitRun of [false, true]) {
    const next = applyProcessEventToProjectExecutionSnapshot({
      message: 'partialOutput',
      snapshot,
      projectId: 'project' as ProjectId,
      refStore: createDataRefStore(),
      data: {
        execution,
        node: { id: nodeId, isSplitRun },
        processId,
        index: 0,
        outputs: { output: { type: 'string', value: 'partial' } },
      } as never,
    }).snapshot;
    assert.equal(next.selectedProcessPageNodes[nodeId], isSplitRun ? 'latest' : 2);
  }
  assert.equal(snapshot.selectedProcessPageNodes[nodeId], 2);
});

test('inactive callers retain child activity but not colliding called-project node or graph state', () => {
  const execution = {
    graphId: 'same-graph' as GraphId,
    graphRunId: 'child-run' as GraphRunId,
    rootRunId: 'caller-root' as RootRunId,
    projectScope: '\u0000rivet-subgraph:latest:called',
  };
  const node = { id: 'same-node' as NodeId };
  let snapshot = createEmptyProjectExecutionSnapshot();
  const refStore = createDataRefStore();
  for (const message of ['graphStart', 'nodeStart', 'nodeOutputsCleared', 'llmChatOutputSnapshot'] as const) {
    snapshot = applyProcessEventToProjectExecutionSnapshot({
      data: {
        execution,
        node,
        graph: { metadata: { id: execution.graphId } },
        inputs: {},
        processId: 'child-process',
      } as never,
      message,
      projectId: 'caller' as ProjectId,
      refStore,
      snapshot,
    }).snapshot;
  }
  assert.deepEqual(snapshot.lastRunDataByNode, {});
  assert.deepEqual(snapshot.graphRunHistoryByView, {});
  assert.deepEqual(snapshot.runningGraphs, []);
  assert.ok(snapshot.runActivityJournal.rootsById[execution.rootRunId]);
  snapshot = { ...snapshot, selectedProcessPageNodes: { ...snapshot.selectedProcessPageNodes, [node.id]: 2 } };
  snapshot = applyProcessEventToProjectExecutionSnapshot({
    data: { execution, node, processId: 'child-process', inputStrings: ['Child?'], inputs: {} } as never,
    message: 'userInput',
    projectId: 'caller' as ProjectId,
    refStore,
    snapshot,
  }).snapshot;
  assert.equal(snapshot.selectedProcessPageNodes[node.id], 2);
  assert.equal(snapshot.userInputQuestions[node.id]?.[0]?.questions[0], 'Child?');
  snapshot = {
    ...snapshot,
    userInputQuestions: {
      [node.id]: [
        { nodeId: node.id, processId: 'child-process' as ProcessId, questions: ['Child?'] },
        { nodeId: node.id, processId: 'caller-process' as ProcessId, questions: ['Caller?'] },
      ],
    },
  };
  snapshot = applyProcessEventToProjectExecutionSnapshot({
    data: { execution, node, processId: 'child-process', error: 'cancelled' } as never,
    message: 'nodeError',
    projectId: 'caller' as ProjectId,
    refStore,
    snapshot,
  }).snapshot;
  assert.deepEqual(
    snapshot.userInputQuestions[node.id]?.map((question) => question.processId),
    ['caller-process'],
  );
  assert.deepEqual(snapshot.lastRunDataByNode, {});
  const replay = applyProcessEventToProjectExecutionSnapshot({
    data: { execution, node, inputs: {}, processId: 'child-process', replayRecordedAt: 1 } as never,
    message: 'nodeStart',
    projectId: 'called' as ProjectId,
    refStore,
    snapshot: undefined,
  }).snapshot;
  assert.equal(replay.lastRunDataByNode[node.id]?.[0]?.data.status?.type, 'running');
});

test('inactive project snapshots retain a Watch child run parent identity', () => {
  const graphId = 'graph-a' as GraphId;
  const snapshot = applyProcessEventToProjectExecutionSnapshot({
    data: {
      execution: {
        graphId,
        graphRunId: 'watch-child-run' as GraphRunId,
        parentGraphRunId: 'root-graph-run' as GraphRunId,
        rootRunId: 'root-run' as RootRunId,
      },
      inputs: {},
      node: { id: 'watch-branch-node' as NodeId },
      processId: 'watch-branch-process' as ProcessId,
    } as never,
    message: 'nodeStart',
    projectId: 'project-a' as ProjectId,
    refStore: createDataRefStore(),
    snapshot: undefined,
  }).snapshot;

  assert.equal(snapshot.lastRunDataByNode['watch-branch-node' as NodeId]?.[0]?.parentGraphRunId, 'root-graph-run');
});

test('inactive project snapshots mark only the settled Watch terminal child run', () => {
  const projectId = 'project-a' as ProjectId;
  const graphId = 'graph-a' as GraphId;
  const rootRunId = 'root-run-a' as RootRunId;
  const selectedGraphRunId = 'watch-selected-run' as GraphRunId;
  const snapshot = {
    ...createEmptyProjectExecutionSnapshot(),
    lastRunDataByNode: {
      ['first-node' as NodeId]: [
        {
          data: { status: { type: 'ok' as const } },
          graphRunId: 'watch-first-run' as GraphRunId,
          processId: 'first-process' as ProcessId,
          rootRunId,
        },
      ],
      ['selected-node' as NodeId]: [
        {
          data: { status: { type: 'ok' as const } },
          graphRunId: selectedGraphRunId,
          processId: 'selected-process' as ProcessId,
          rootRunId,
        },
      ],
      ['late-parallel-node' as NodeId]: [
        {
          data: { status: { type: 'ok' as const } },
          graphRunId: 'watch-late-run' as GraphRunId,
          processId: 'late-process' as ProcessId,
          rootRunId,
        },
      ],
      ['different-root-node' as NodeId]: [
        {
          data: { status: { type: 'ok' as const } },
          graphRunId: selectedGraphRunId,
          processId: 'different-root-process' as ProcessId,
          rootRunId: 'other-root' as RootRunId,
        },
      ],
    },
  };

  const result = applyProcessEventToProjectExecutionSnapshot({
    data: {
      execution: { graphId, graphRunId: 'parent-run' as GraphRunId, rootRunId },
      summary: {
        receivedUpdates: 4,
        coalescedUpdates: 0,
        droppedUpdates: 0,
        maximumQueuedUpdates: 1,
        completedIterations: 4,
        failedIterations: 0,
        cancelledIterations: 0,
        omittedIterations: 0,
        retainedIterationUpdateIndexes: [1, 2, 3, 4],
        selectedIteration: { graphRunId: selectedGraphRunId, updateIndex: 2, reason: 'stop' },
      },
      watchNode: { id: 'watch-node' as NodeId, type: 'watchStreamingOutput' },
    } as never,
    message: 'streamingOutputWatchSummary',
    projectId,
    refStore: createDataRefStore(),
    snapshot,
  }).snapshot;

  assert.equal(result.lastRunDataByNode['first-node' as NodeId]?.[0]?.data.streamingWatchTerminal, undefined);
  assert.equal(result.lastRunDataByNode['selected-node' as NodeId]?.[0]?.data.streamingWatchTerminal, true);
  assert.equal(result.lastRunDataByNode['late-parallel-node' as NodeId]?.[0]?.data.streamingWatchTerminal, undefined);
  assert.equal(result.lastRunDataByNode['different-root-node' as NodeId]?.[0]?.data.streamingWatchTerminal, undefined);
});

test('inactive project snapshot reducer finishes a hidden successful run', () => {
  const projectId = 'project-a' as ProjectId;
  const graphId = 'graph-a' as GraphId;
  const graphRunId = 'graph-run-a' as GraphRunId;
  const rootRunId = 'root-run-a' as RootRunId;
  const nodeId = 'node-a' as NodeId;
  const processId = 'process-a' as ProcessId;
  const refStore = createDataRefStore();
  let snapshot: ProjectExecutionSnapshot | undefined;

  snapshot = applyProcessEventToProjectExecutionSnapshot({
    data: {
      startGraph: {
        metadata: {
          id: graphId,
        },
      },
    } as never,
    message: 'start',
    projectId,
    refStore,
    snapshot,
  }).snapshot;
  snapshot = applyProcessEventToProjectExecutionSnapshot({
    data: {
      execution: {
        executor: 'nodejs',
        graphId,
        graphRunId,
        rootRunId,
      },
      graph: {
        metadata: {
          id: graphId,
        },
      },
    } as never,
    message: 'graphStart',
    projectId,
    refStore,
    snapshot,
  }).snapshot;
  snapshot = applyProcessEventToProjectExecutionSnapshot({
    data: {
      execution: {
        graphId,
        graphRunId,
        rootRunId,
      },
      inputs: {},
      node: {
        id: nodeId,
      },
      processId,
      replayRecordedAt: 10_000,
    } as never,
    message: 'nodeStart',
    projectId,
    refStore,
    snapshot,
  }).snapshot;
  snapshot = applyProcessEventToProjectExecutionSnapshot({
    data: {
      durationMs: 12,
      execution: {
        graphId,
        graphRunId,
        rootRunId,
      },
      node: {
        id: nodeId,
      },
      outputs: {
        output: {
          type: 'string',
          value: 'done',
        },
      },
      processId,
      replayRecordedAt: 22_000,
      streamingWatchTerminal: true,
    } as never,
    message: 'nodeFinish',
    projectId,
    refStore,
    snapshot,
  }).snapshot;
  snapshot = applyProcessEventToProjectExecutionSnapshot({
    data: {
      execution: {
        graphId,
        graphRunId,
        rootRunId,
      },
      graph: {
        metadata: {
          id: graphId,
        },
      },
    } as never,
    message: 'graphFinish',
    projectId,
    refStore,
    snapshot,
  }).snapshot;
  snapshot = applyProcessEventToProjectExecutionSnapshot({
    data: {
      results: {},
    } as never,
    message: 'done',
    projectId,
    refStore,
    snapshot,
  }).snapshot;

  assert.equal(snapshot.graphRunning, false);
  assert.deepEqual(snapshot.runningGraphs, []);
  assert.equal(snapshot.lastRunDataByNode[nodeId]?.[0]?.data.status?.type, 'ok');
  assert.equal(snapshot.lastRunDataByNode[nodeId]?.[0]?.data.durationMs, 12);
  assert.equal(snapshot.lastRunDataByNode[nodeId]?.[0]?.data.streamingWatchTerminal, true);
  assert.deepEqual(snapshot.lastRunDataByNode[nodeId]?.[0]?.data.recordedTiming, {
    startedAt: 10_000,
    finishedAt: 22_000,
  });
  assert.deepEqual(snapshot.lastRunDataByNode[nodeId]?.[0]?.data.outputData?.['output' as PortId], {
    type: 'string',
    storage: 'inline',
    value: 'done',
  });
});

test('inactive project snapshots retain terminal error outputs and ignore a late partial update', () => {
  const nodeId = 'failed-llm' as NodeId;
  const processId = 'failed-llm-process' as ProcessId;
  const projectId = 'project-a' as ProjectId;
  const execution = {
    graphId: 'graph-a' as GraphId,
    graphRunId: 'graph-run-a' as GraphRunId,
    rootRunId: 'root-run-a' as RootRunId,
  };
  const refStore = createDataRefStore();

  const afterError = applyProcessEventToProjectExecutionSnapshot({
    message: 'nodeError',
    data: {
      error: 'provider aborted',
      execution,
      node: { id: nodeId },
      outputs: {
        llmRequestBody: { type: 'string', value: '{"prompt":"preserved"}' },
      },
      processId,
    } as never,
    projectId,
    refStore,
    snapshot: createEmptyProjectExecutionSnapshot(),
  }).snapshot;

  const afterLatePartial = applyProcessEventToProjectExecutionSnapshot({
    message: 'partialOutput',
    data: {
      execution,
      index: 0,
      node: { id: nodeId },
      outputs: { response: { type: 'string', value: 'late response' } },
      processId,
    } as never,
    projectId,
    refStore,
    snapshot: afterError,
  }).snapshot;

  assert.equal(afterLatePartial.lastRunDataByNode[nodeId]?.[0]?.data.status?.type, 'error');
  assert.deepEqual(afterLatePartial.lastRunDataByNode[nodeId]?.[0]?.data.outputData, {
    llmRequestBody: { storage: 'inline', type: 'string', value: '{"prompt":"preserved"}' },
  });
});

test('inactive project snapshots keep an earlier split sibling when terminal error evidence names another index', () => {
  const nodeId = 'failed-split-node' as NodeId;
  const processId = 'failed-split-process' as ProcessId;
  const projectId = 'project-a' as ProjectId;
  const execution = {
    graphId: 'graph-a' as GraphId,
    graphRunId: 'graph-run-a' as GraphRunId,
    rootRunId: 'root-run-a' as RootRunId,
  };
  const refStore = createDataRefStore();

  const afterPartial = applyProcessEventToProjectExecutionSnapshot({
    message: 'partialOutput',
    data: {
      execution,
      index: 0,
      node: { id: nodeId, isSplitRun: true },
      outputs: { output: { type: 'string', value: 'completed sibling' } },
      processId,
    } as never,
    projectId,
    refStore,
    snapshot: createEmptyProjectExecutionSnapshot(),
  }).snapshot;

  const afterError = applyProcessEventToProjectExecutionSnapshot({
    message: 'nodeError',
    data: {
      error: 'second split item failed',
      execution,
      node: { id: nodeId, isSplitRun: true },
      processId,
      splitOutputs: {
        1: { requestBody: { type: 'string', value: 'failed-item evidence' } },
      },
    } as never,
    projectId,
    refStore,
    snapshot: afterPartial,
  }).snapshot;

  assert.deepEqual(afterError.lastRunDataByNode[nodeId]?.[0]?.data.splitOutputData, {
    0: {
      output: { storage: 'inline', type: 'string', value: 'completed sibling' },
    },
    1: {
      requestBody: { storage: 'inline', type: 'string', value: 'failed-item evidence' },
    },
  });
});

test('inactive project snapshots retain the latest large split partial when its stable ref is replaced', () => {
  const nodeId = 'large-split-node' as NodeId;
  const processId = 'large-split-process' as ProcessId;
  const projectId = 'project-a' as ProjectId;
  const execution = {
    graphId: 'graph-a' as GraphId,
    graphRunId: 'graph-run-a' as GraphRunId,
    rootRunId: 'root-run-a' as RootRunId,
  };
  const refStore = createDataRefStore();
  const firstValue = 'first large split output '.repeat(1_000);
  const secondValue = 'second large split output '.repeat(1_000);

  const firstSnapshot = applyProcessEventToProjectExecutionSnapshot({
    message: 'partialOutput',
    data: {
      execution,
      index: 0,
      node: { id: nodeId, isSplitRun: true },
      outputs: { output: { type: 'string', value: firstValue } },
      processId,
    } as never,
    projectId,
    refStore,
    snapshot: createEmptyProjectExecutionSnapshot(),
  }).snapshot;
  const firstStoredOutput =
    firstSnapshot.lastRunDataByNode[nodeId]?.[0]?.data.splitOutputData?.[0]?.['output' as PortId];
  assert.equal(firstStoredOutput?.storage, 'ref');
  const refId = firstStoredOutput?.storage === 'ref' ? firstStoredOutput.refId : assert.fail('expected a stored ref');
  assert.equal(refStore.get(refId)?.value, firstValue);

  const secondSnapshot = applyProcessEventToProjectExecutionSnapshot({
    message: 'partialOutput',
    data: {
      execution,
      index: 0,
      node: { id: nodeId, isSplitRun: true },
      outputs: { output: { type: 'string', value: secondValue } },
      processId,
    } as never,
    projectId,
    refStore,
    snapshot: firstSnapshot,
  }).snapshot;
  const secondStoredOutput =
    secondSnapshot.lastRunDataByNode[nodeId]?.[0]?.data.splitOutputData?.[0]?.['output' as PortId];

  assert.equal(secondStoredOutput?.storage, 'ref');
  assert.equal(secondStoredOutput?.storage === 'ref' ? secondStoredOutput.refId : undefined, refId);
  assert.equal(refStore.get(refId)?.value, secondValue);
});

test('inactive project snapshot reducer clears stale running nodes on successful done', () => {
  const nodeId = 'node-a' as NodeId;
  const processId = 'process-a' as ProcessId;
  const projectId = 'project-a' as ProjectId;
  const graphId = 'graph-a' as GraphId;
  const graphRunId = 'graph-run-a' as GraphRunId;
  const rootRunId = 'root-run-a' as RootRunId;
  const refStore = createDataRefStore();
  const snapshot = createEmptyProjectExecutionSnapshot();
  snapshot.graphRunning = true;
  snapshot.runningGraphs = [graphId];
  snapshot.lastRunDataByNode[nodeId] = [
    {
      graphId,
      graphRunId,
      processId,
      rootRunId,
      data: {
        status: {
          type: 'running',
        },
      },
    },
  ];

  const result = applyProcessEventToProjectExecutionSnapshot({
    data: {
      results: {},
    } as never,
    message: 'done',
    projectId,
    refStore,
    snapshot,
  }).snapshot;

  const process = result.lastRunDataByNode[nodeId]?.[0];
  assert.equal(result.graphRunning, false);
  assert.deepEqual(result.runningGraphs, []);
  assert.equal(process?.data.status?.type, 'ok');
  assert.deepEqual(process?.data.outputData?.[WarningsPort as PortId], {
    type: 'string[]',
    storage: 'inline',
    value: [MISSING_DEBUGGER_TERMINAL_EVENT_WARNING],
  });
});

test('inactive project snapshot reducer stores hidden user input prompts and clears them on terminal events', () => {
  const nodeId = 'node-a' as NodeId;
  const processId = 'process-a' as ProcessId;
  const projectId = 'project-a' as ProjectId;
  const graphId = 'graph-a' as GraphId;
  const graphRunId = 'graph-run-a' as GraphRunId;
  const rootRunId = 'root-run-a' as RootRunId;
  const refStore = createDataRefStore();

  const snapshotWithQuestion = applyProcessEventToProjectExecutionSnapshot({
    data: {
      execution: {
        graphId,
        graphRunId,
        rootRunId,
      },
      inputs: {},
      inputStrings: ['Question?'],
      node: {
        id: nodeId,
      },
      processId,
      renderingType: 'text',
    } as never,
    message: 'userInput',
    projectId,
    refStore,
    snapshot: createEmptyProjectExecutionSnapshot(),
  }).snapshot;

  assert.deepEqual(snapshotWithQuestion.userInputQuestions[nodeId], [
    {
      nodeId,
      processId,
      questions: ['Question?'],
    },
  ]);
  assert.equal(snapshotWithQuestion.selectedProcessPageNodes[nodeId], 'latest');

  const finishedSnapshot = applyProcessEventToProjectExecutionSnapshot({
    data: {
      results: {},
    } as never,
    message: 'done',
    projectId,
    refStore,
    snapshot: snapshotWithQuestion,
  }).snapshot;

  assert.deepEqual(finishedSnapshot.userInputQuestions, {});
});

for (const message of ['nodeFinish', 'nodeExcluded', 'nodeError'] as const) {
  test(`inactive project snapshots remove only the terminal prompt on ${message}`, () => {
    const nodeId = 'prompt-node' as NodeId;
    const processId = 'finished-prompt' as ProcessId;
    const otherProcessId = 'waiting-prompt' as ProcessId;
    const projectId = 'prompt-project' as ProjectId;
    const execution = {
      graphId: 'prompt-graph' as GraphId,
      graphRunId: 'prompt-run' as GraphRunId,
      rootRunId: 'prompt-root' as RootRunId,
    };
    const refStore = createDataRefStore();
    let snapshot = createEmptyProjectExecutionSnapshot();
    snapshot.graphRunning = true;
    for (const pendingProcessId of [processId, otherProcessId]) {
      snapshot = applyProcessEventToProjectExecutionSnapshot({
        message: 'userInput',
        data: {
          node: { id: nodeId },
          execution,
          processId: pendingProcessId,
          inputStrings: [pendingProcessId],
          inputs: {},
          renderingType: 'text',
        } as never,
        projectId,
        refStore,
        snapshot,
      }).snapshot;
    }
    const finished = applyProcessEventToProjectExecutionSnapshot({
      message,
      data: {
        node: { id: nodeId },
        execution,
        processId,
        inputs: {},
        outputs: {},
        reason: 'Race lost',
        error: 'Cancelled',
      } as never,
      projectId,
      refStore,
      snapshot,
    }).snapshot;
    assert.equal(finished.graphRunning, true, 'Another branch is still running');
    assert.deepEqual(finished.userInputQuestions[nodeId], [
      {
        nodeId,
        processId: otherProcessId,
        questions: [otherProcessId],
      },
    ]);
    assert.equal(snapshot.userInputQuestions[nodeId]?.length, 2, 'History snapshots are immutable');
  });
}

test('inactive project snapshots retain replayed user-input activity without restoring a modal question', () => {
  const nodeId = 'node-a' as NodeId;
  const processId = 'replay-process-a' as ProcessId;
  const projectId = 'project-a' as ProjectId;
  const graphId = 'graph-a' as GraphId;
  const graphRunId = 'replay-graph-run-a' as GraphRunId;
  const rootRunId = 'replay-root-run-a' as RootRunId;
  const refStore = createDataRefStore();

  const snapshot = applyProcessEventToProjectExecutionSnapshot({
    data: {
      execution: { graphId, graphRunId, rootRunId },
      inputs: {},
      inputStrings: ['Historical question?'],
      isReplay: true,
      node: { id: nodeId },
      processId,
      renderingType: 'markdown',
    } as never,
    message: 'userInput',
    projectId,
    refStore,
    snapshot: createEmptyProjectExecutionSnapshot(),
  }).snapshot;

  assert.deepEqual(snapshot.userInputQuestions, {});
  assert.equal(snapshot.selectedProcessPageNodes[nodeId], undefined);

  const invocation =
    snapshot.runActivityJournal.rootsById[rootRunId]!.nodeInvocationsByKey[
      createRunActivityNodeKey({ graphRunId, nodeId, processId, rootRunId })
    ]!;
  assert.equal(invocation.status, 'waiting');
  assert.deepEqual(invocation.waitingForUserInput, { questionCount: 1, renderingType: 'markdown' });
});

test('inactive project snapshots retain their live pause state while replaying historical pause lifecycle events', () => {
  const projectId = 'project-a' as ProjectId;
  const refStore = createDataRefStore();
  const snapshot = { ...createEmptyProjectExecutionSnapshot(), graphPaused: true };

  const afterPause = applyProcessEventToProjectExecutionSnapshot({
    data: { isReplay: true },
    message: 'pause',
    projectId,
    refStore,
    snapshot,
  }).snapshot;
  const afterResume = applyProcessEventToProjectExecutionSnapshot({
    data: { isReplay: true },
    message: 'resume',
    projectId,
    refStore,
    snapshot: afterPause,
  }).snapshot;

  assert.equal(afterPause.graphPaused, true);
  assert.equal(afterResume.graphPaused, true);
});

test('inactive project snapshot reducer upserts identified model, profile, and tool trace events', () => {
  const projectId = 'project-a' as ProjectId;
  const graphId = 'graph-a' as GraphId;
  const graphRunId = 'graph-run-a' as GraphRunId;
  const rootRunId = 'root-run-a' as RootRunId;
  const nodeId = 'llm-node' as NodeId;
  const processId = 'llm-process' as ProcessId;
  const refStore = createDataRefStore();
  const execution = { graphId, graphRunId, rootRunId };
  let snapshot = createEmptyProjectExecutionSnapshot();

  for (const durationMs of [10, 12]) {
    snapshot = applyProcessEventToProjectExecutionSnapshot({
      data: {
        attemptIndex: 0,
        callId: 'model-call',
        durationMs,
        ...(durationMs === 10 ? { normalizedUsage: { promptTokens: 20, completionTokens: 2 } } : {}),
        execution,
        model: 'gpt-test',
        nodeId,
        outcome: 'success',
        pricing: { status: 'unknown' },
        processId,
        provider: 'custom',
        customProviderApi: 'responses',
      } as never,
      message: 'llmCallFinished',
      projectId,
      refStore,
      snapshot,
    }).snapshot;
  }

  for (const [index, error] of ['Initial store failure', 'Latest store failure'].entries()) {
    snapshot = applyProcessEventToProjectExecutionSnapshot({
      data: {
        eventId: 'profile-attempt',
        roundIndex: 0,
        profileIndex: 0,
        execution,
        model: 'gpt-test',
        nodeId,
        processId,
        provider: 'custom',
        customProviderApi: 'responses',
        stage: 'health-gate',
        outcome: 'failure',
        healthDisposition: 'fail-open',
        error,
        attemptIndex: index,
      } as never,
      message: 'llmProfileAttempt',
      projectId,
      refStore,
      snapshot,
    }).snapshot;
  }

  for (const [index, durationMs] of [4, 6].entries()) {
    snapshot = applyProcessEventToProjectExecutionSnapshot({
      data: {
        durationMs,
        execution,
        handlerKind: 'graph',
        outcome: 'success',
        sourceNodeId: nodeId,
        sourceProcessId: processId,
        toolCallId: 'tool-call',
        toolName: 'lookup',
        ...(index === 0
          ? {
              resultOwner: {
                nodeId: 'delegate-node' as NodeId,
                processId: 'delegate-process' as ProcessId,
                outputPortId: 'output' as PortId,
              },
            }
          : {}),
      } as never,
      message: 'toolCallFinished',
      projectId,
      refStore,
      snapshot,
    }).snapshot;
  }

  const events = snapshot.lastRunDataByNode[nodeId]?.[0]?.data.agentTraceEvents;
  assert.equal(events?.length, 3);
  assert.equal(events?.[0]?.type, 'llm-call-finished');
  assert.equal(events?.[0]?.durationMs, 12);
  assert.deepEqual(
    (events?.[0] as Extract<AgentTraceEvent, { type: 'llm-call-finished' }> | undefined)?.normalizedUsage,
    { promptTokens: 20, completionTokens: 2 },
  );
  assert.equal(
    (events?.[0] as Extract<AgentTraceEvent, { type: 'llm-call-finished' }> | undefined)?.customProviderApi,
    'responses',
  );
  assert.equal(events?.[1]?.type, 'llm-profile-attempt');
  assert.equal(
    (events?.[1] as Extract<AgentTraceEvent, { type: 'llm-profile-attempt' }> | undefined)?.error,
    'Latest store failure',
  );
  assert.equal(events?.[2]?.type, 'tool-call-finished');
  assert.equal(events?.[2]?.durationMs, 6);
  assert.deepEqual((events?.[2] as Extract<AgentTraceEvent, { type: 'tool-call-finished' }> | undefined)?.resultOwner, {
    nodeId: 'delegate-node',
    processId: 'delegate-process',
    outputPortId: 'output',
  });
});

test('inactive project snapshot reducer keeps anonymous tool trace events distinct', () => {
  const projectId = 'project-a' as ProjectId;
  const graphId = 'graph-a' as GraphId;
  const graphRunId = 'graph-run-a' as GraphRunId;
  const rootRunId = 'root-run-a' as RootRunId;
  const nodeId = 'llm-node' as NodeId;
  const processId = 'llm-process' as ProcessId;
  const refStore = createDataRefStore();
  const execution = { graphId, graphRunId, rootRunId };
  let snapshot = createEmptyProjectExecutionSnapshot();

  for (const durationMs of [4, 6]) {
    snapshot = applyProcessEventToProjectExecutionSnapshot({
      data: {
        durationMs,
        execution,
        handlerKind: 'external',
        outcome: 'success',
        sourceNodeId: nodeId,
        sourceProcessId: processId,
        toolName: 'anonymous',
      } as never,
      message: 'toolCallFinished',
      projectId,
      refStore,
      snapshot,
    }).snapshot;
  }

  const events = snapshot.lastRunDataByNode[nodeId]?.[0]?.data.agentTraceEvents;
  assert.equal(events?.length, 2);
  assert.deepEqual(
    events?.map((event) => ('durationMs' in event ? event.durationMs : undefined)),
    [4, 6],
  );
});
