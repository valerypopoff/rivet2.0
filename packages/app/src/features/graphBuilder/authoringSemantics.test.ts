import assert from 'node:assert/strict';
import test from 'node:test';
import {
  NODE_PREFAB_INSTANCE_TYPE,
  NodeImpl,
  NodeRegistration,
  nodeDefinition,
  registerBuiltInNodes,
  type ChartNode,
  type GraphId,
  type Inputs,
  type InternalProcessContext,
  type NodeConnection,
  type NodeGraph,
  type NodeId,
  type NodeInputDefinition,
  type NodeOutputDefinition,
  type NodePrefabId,
  type Outputs,
  type PortId,
  type Project,
  type ProjectId,
  type RivetPlugin,
} from '@valerypopoff/rivet2-core';
import {
  GRAPH_BUILDER_LIMITS,
  parseGraphValidationResult,
  type GraphBuilderAuthoringProject,
  type PortableJsonValue,
} from '../../domain/graphBuilder/index.js';
import { createGraphBuilderAuthoringCatalog, type GraphBuilderNodeAuthoringAdapter } from './authoringCatalog.js';
import { createAppGraphBuilderAuthoringSemantics } from './authoringSemantics.js';
import { reviewGraphDesign } from './draftVerification.js';
import { captureGraphBuilderEditScope } from './editScope.js';
import { createGraphBuilderReadExecutor } from './readExecutor.js';
import { createVirtualGraphWorkspace } from './virtualGraphWorkspace.js';

const activeGraphId = 'main' as GraphId;
const childGraphId = 'child' as GraphId;

function node(type: string, id: string, data: Record<string, unknown> = {}, title = type): ChartNode {
  return {
    id: id as NodeId,
    type,
    title,
    visualData: { x: 0, y: 0 },
    data,
  };
}

function project(nodes: ChartNode[] = [], connections: NodeConnection[] = []): GraphBuilderAuthoringProject {
  return {
    metadata: {
      id: 'project' as ProjectId,
      title: 'Project',
      description: '',
      mainGraphId: activeGraphId,
    },
    graphs: {
      [activeGraphId]: {
        metadata: { id: activeGraphId, name: 'Main' },
        nodes,
        connections,
      },
      [childGraphId]: {
        metadata: { id: childGraphId, name: 'Child' },
        nodes: [
          node('graphInput', 'child-input', { id: 'question', dataType: 'string' }),
          node('graphOutput', 'child-output', { id: 'answer', dataType: 'string' }),
        ],
        connections: [],
      },
    },
    nodePrefabs: {
      ['linkedText' as NodePrefabId]: {
        id: 'linkedText' as NodePrefabId,
        sourceNode: node('text', 'prefab-source', { text: 'Hello {{name}}', normalizeLineEndings: true }, 'Greeting'),
      },
    },
  };
}

function setup(
  inputProject = project(),
  registry: NodeRegistration<any, any> = registerBuiltInNodes(new NodeRegistration()),
  options: {
    additiveBoundaryGraphIds?: readonly GraphId[];
    mutableBoundaryGraphIds?: readonly GraphId[];
  } = {},
) {
  const referencedProject = {
    metadata: {
      id: 'reference' as ProjectId,
      title: 'Reference',
      description: '',
      mainGraphId: 'remote' as GraphId,
    },
    graphs: {
      remote: {
        metadata: { id: 'remote' as GraphId, name: 'Remote Graph' },
        nodes: [
          node('graphInput', 'remote-in', { id: 'query', dataType: 'string' }),
          node('graphOutput', 'remote-out', { id: 'result', dataType: 'string' }),
        ],
        connections: [],
      },
    },
  } as Project;
  const referencedProjects = { [referencedProject.metadata.id]: referencedProject };
  const catalog = createGraphBuilderAuthoringCatalog({
    registry,
    project: inputProject,
    referencedProjects,
  });
  const semantics = createAppGraphBuilderAuthoringSemantics({
    registry,
    catalog,
    referencedProjects,
    ...options,
  });
  return { catalog, semantics, referencedProjects };
}

test('only new unguarded recursion blocks preview, including a removed guard', () => {
  const call = (graphId: GraphId) => node('subGraph', 'call', { graphId });
  const flag = node('graphInput', 'allow', { id: 'allow', dataType: 'boolean' });
  const base = project([flag]);
  base.graphs[childGraphId]!.nodes = [call(activeGraphId)];
  const { semantics } = setup(base);
  const check = (candidate: GraphBuilderAuthoringProject, original = base) => {
    const result = semantics.validateForPreview({
      base: original,
      candidate,
      activeGraphId,
      changedGraphIds: [activeGraphId],
    });
    assert.equal(result.completeness, 'complete');
    const cycle = result.diagnostics.find((d) => d.ruleId === 'recursive-call');
    assert.deepEqual(result.blockingDiagnosticKeys, cycle?.severity === 'error' ? [cycle.diagnosticKey] : []);
    return cycle;
  };
  const cycle = structuredClone(base);
  cycle.graphs[activeGraphId]!.nodes.push(call(childGraphId));
  const issue = check(cycle);
  assert.equal(issue?.severity, 'error');
  assert.match(issue.message, /Main → Child → Main/);
  assert.equal(check(cycle, cycle), undefined);
  const repeated = structuredClone(cycle);
  repeated.graphs[activeGraphId]!.nodes.push({ ...call(childGraphId), id: 'second' as NodeId });
  assert.equal(
    check(repeated, cycle)?.severity,
    'error',
    'a second call cannot inherit the first call’s existing cycle',
  );

  const guarded = structuredClone(cycle);
  const main = guarded.graphs[activeGraphId]!;
  const guardedCall = main.nodes[1]!;
  guardedCall.isConditional = true;
  main.connections.push({
    outputNodeId: flag.id,
    outputId: 'data' as PortId,
    inputNodeId: guardedCall.id,
    inputId: '$if' as PortId,
  });
  assert.equal(check(guarded)?.severity, 'warning');
  assert.equal(check(cycle, guarded)?.severity, 'error');
  cycle.graphs[activeGraphId]!.nodes[1]!.disabled = true;
  assert.equal(check(cycle), undefined);
});

test('a self-call through a Text argument blocks preview until its input is conditional', () => {
  const base = project([node('graphInput', 'input', { id: 'name', dataType: 'string' })]);
  const { semantics } = setup(base);
  const candidate = structuredClone(base);
  const main = candidate.graphs[activeGraphId]!;
  const text = node('text', 'message', { text: 'Hello {{name}}' });
  const call = node('subGraph', 'recurse', { graphId: activeGraphId });
  main.nodes.push(text, call);
  const source = { outputNodeId: main.nodes[0]!.id, outputId: 'data' as PortId };
  main.connections.push(
    { ...source, inputNodeId: text.id, inputId: 'name' as PortId },
    { outputNodeId: text.id, outputId: 'output' as PortId, inputNodeId: call.id, inputId: 'name' as PortId },
  );
  const validate = () =>
    semantics.validateForPreview({ base, candidate, activeGraphId, changedGraphIds: [activeGraphId] });
  const blocked = validate();
  const issue = blocked.diagnostics.find((d) => d.ruleId === 'recursive-call');
  assert.equal(issue?.severity, 'error');
  assert.ok(blocked.blockingDiagnosticKeys.includes(issue.diagnosticKey));

  text.isConditional = true;
  main.connections.push({ ...source, inputNodeId: text.id, inputId: '$if' as PortId });
  const guarded = validate();
  assert.equal(guarded.diagnostics.find((d) => d.ruleId === 'recursive-call')?.severity, 'warning');
  assert.deepEqual(guarded.blockingDiagnosticKeys, []);
});

test('project-boundary validation cannot alias distinct graph-key tuples', () => {
  const base = project();
  const { semantics } = setup(base);
  const candidate = structuredClone(base);
  candidate.graphs = {
    ['child\0main' as GraphId]: structuredClone(base.graphs[activeGraphId]!),
  };

  const validation = semantics.validateCandidate({
    base,
    candidate,
    changedGraphIds: [],
  });

  assert.ok(validation.diagnostics.some((entry) => entry.ruleId === 'project-shell-identity'));
});

test('conditional ports and project-aware Subgraph boundaries are resolved from the active authoring project', () => {
  const subgraph = {
    ...node('subGraph', 'subgraph', { graphId: childGraphId, useErrorOutput: false }),
    isConditional: true,
  };
  const inputProject = project([subgraph]);
  const { semantics } = setup(inputProject);

  const ports = semantics.resolveRichPorts({
    graphId: activeGraphId,
    nodeId: subgraph.id,
    project: inputProject,
  });

  assert.deepEqual(
    ports.inputs.map((port) => port.id),
    ['question', '$if'],
  );
  assert.deepEqual(
    ports.outputs.map((port) => port.id),
    ['answer'],
  );
});

test('transactional authoring rejects a Data Bus relay cycle before accepting the draft', () => {
  const source = node('graphInput', 'source', { id: 'source', dataType: 'any' }, 'Source');
  const bus = node('dataBus', 'bus', {}, 'Shared values');
  const output = node('graphOutput', 'result', { id: 'result', dataType: 'any' }, 'Result');
  const inputProject = project(
    [source, bus, output],
    [
      {
        outputNodeId: source.id,
        outputId: 'data' as PortId,
        inputNodeId: bus.id,
        inputId: 'input1' as PortId,
      },
      {
        outputNodeId: bus.id,
        outputId: 'output1' as PortId,
        inputNodeId: output.id,
        inputId: 'value' as PortId,
      },
    ],
  );
  const { semantics } = setup(inputProject);
  const candidate = structuredClone(inputProject);
  candidate.graphs[activeGraphId]!.connections.splice(
    0,
    1,
    { outputNodeId: bus.id, outputId: 'output1' as PortId, inputNodeId: bus.id, inputId: 'input2' as PortId },
    { outputNodeId: bus.id, outputId: 'output2' as PortId, inputNodeId: bus.id, inputId: 'input1' as PortId },
  );
  const result = semantics.validateCandidate({ base: inputProject, candidate, changedGraphIds: [activeGraphId] });
  assert.ok(
    result.diagnostics.some((entry) => entry.ruleId === 'data-bus-topology' && /relay cycle/u.test(entry.message)),
  );
});

test('an explicit Subgraph adapter keeps its own target restrictions as the draft grows', () => {
  const base = project();
  const catalog = createGraphBuilderAuthoringCatalog({
    registry: registerBuiltInNodes(new NodeRegistration()),
    project: base,
    referencedProjects: {},
    safeSettingsAdapters: {
      subGraph: {
        settings: [
          { key: 'graphId', valueKind: 'string-enum', description: 'Allowed helper', allowedValues: [childGraphId] },
        ],
      },
    },
  });
  const target = 'new-graph' as GraphId;
  base.graphs[target] = { metadata: { id: target, name: 'New' }, nodes: [], connections: [] };
  assert.deepEqual(catalog.getEntry('registered:subGraph', base)?.settings[0]?.allowedValues, [childGraphId]);
  assert.throws(
    () =>
      catalog.createNode({
        authoringChoiceId: 'registered:subGraph',
        allocatedNodeId: 'call' as NodeId,
        project: base,
        settings: { graphId: target },
      }),
    /graphId/,
  );
});

test('Subgraph output pruning is an independently authored, default-off boolean setting', () => {
  const inputProject = project();
  const { catalog } = setup(inputProject);
  const createSubgraph = (id: string, settings: Record<string, string | boolean> = {}) =>
    catalog.createNode({
      authoringChoiceId: 'registered:subGraph',
      allocatedNodeId: id as NodeId,
      project: inputProject,
      settings: { graphId: childGraphId, ...settings },
    }).data as Record<string, unknown>;
  assert.equal(createSubgraph('optimized', { skipUnusedOutputs: true }).skipUnusedOutputs, true);
  assert.equal(createSubgraph('default').skipUnusedOutputs, false);
  const descriptor = catalog
    .getEntry('registered:subGraph')!
    .settings.find((setting) => setting.key === 'skipUnusedOutputs');
  assert.equal(descriptor?.valueKind, 'boolean');
  assert.match(descriptor!.description, /side effects and errors/);
  assert.throws(() => createSubgraph('invalid', { skipUnusedOutputs: 'true' }), /boolean/i);
});

test('Subgraph arguments merge by port and are checked against the finished helper interface', () => {
  const question = { type: 'string', value: 'Keep this' };
  const call = node('subGraph', 'call', { graphId: childGraphId, inputData: { question } }, 'Existing title');
  const base = project([call]);
  const { catalog, semantics } = setup(base, undefined, { additiveBoundaryGraphIds: [childGraphId] });
  const changedGraphIds = [activeGraphId, childGraphId];
  const inputData = { enabled: { type: 'boolean', value: false } };
  const candidate = semantics.normalizeCandidate({
    base,
    project: base,
    changedGraphIds,
    composition: {
      resolve: () => childGraphId,
      targets: new Map([
        [
          activeGraphId,
          {
            target: 'active',
            updates: [{ id: 'call', settings: { inputData } }],
            nodes: [
              {
                id: 'second',
                type: 'subGraph',
                title: 'Check second argument',
                call: 'graph:child',
                settings: { inputData },
              },
            ],
            connections: [],
          },
        ],
        [
          childGraphId,
          {
            target: 'graph:child',
            nodes: [
              { id: 'flag', type: 'graphInput', settings: { id: 'enabled', dataType: 'boolean', defaultValue: false } },
            ],
            connections: [],
          },
        ],
      ]),
    },
  });
  const [updated, created] = candidate.graphs[activeGraphId]!.nodes;
  assert.deepEqual(updated, { ...call, data: { graphId: childGraphId, inputData: { question, ...inputData } } });
  assert.deepEqual((created!.data as { inputData: unknown }).inputData, inputData);
  assert.deepEqual(call.data, { graphId: childGraphId, inputData: { question } });
  const check = () => semantics.validateForPreview({ base, candidate, activeGraphId, changedGraphIds });
  assert.deepEqual(check().blockingDiagnosticKeys, []);
  const flag = candidate.graphs[childGraphId]!.nodes.find((n) => n.id === 'flag')!;
  const data = flag.data as { defaultValue: unknown };
  data.defaultValue = inputData.enabled;
  assert.ok(
    check().diagnostics.some((d) => d.severity === 'error' && d.nodeId === flag.id && /raw JSON/.test(d.message)),
  );
  assert.equal(catalog.getDirectNodeMutationRejectionReason(flag, flag), undefined);
  assert.equal(
    catalog.getDirectNodeMutationRejectionReason(
      undefined,
      node('graphInput', 'obj', { dataType: 'object', defaultValue: inputData.enabled }),
    ),
    undefined,
  );
  data.defaultValue = false;
  for (const invalid of [{ typo: inputData.enabled }, { question: inputData.enabled }]) {
    created!.data = { graphId: childGraphId, inputData: invalid };
    const issue = check().diagnostics.find((d) => d.ruleId === 'invalid-call-argument');
    assert.equal(issue?.severity, 'error');
    assert.equal(issue.portId, Object.keys(invalid)[0]);
  }
  const malformed: PortableJsonValue[] = [
    'bare',
    { type: 'boolean', value: 'false' },
    { type: 'string', value: 'ok', extra: true },
  ];
  for (const value of malformed)
    assert.throws(() => catalog.configureNode(call, base, { inputData: { question: value } }), /inputData/);
});

test('old Chat nodes can use the runtime default, but enabling a broken tool configuration requires repair', () => {
  const chat = node('llmChatV2', 'chat', { useToolCalling: true });
  const base = project([chat]);
  const { catalog, semantics } = setup(base);
  const configured = catalog.configureNode(chat, base, { autoContinueToolCalls: true });
  const candidate = project([configured]);
  const check = () =>
    semantics.validateCandidate({ base, candidate, changedGraphIds: [activeGraphId], allowExistingIssues: true });
  assert.deepEqual(check().blockingDiagnosticKeys, []);
  assert.throws(() => catalog.configureNode(chat, base, { maxToolRounds: 0 }), /positive safe integer/);

  chat.disabled = true;
  chat.data = { autoContinueToolCalls: true, useToolCalling: false };
  configured.data = structuredClone(chat.data);
  assert.ok(
    check().diagnostics.some((issue) => issue.ruleId === 'tool-delegate-mismatch' && issue.severity === 'error'),
  );
});

test('tool delegation validates continuation settings and rejects ambiguous wiring', () => {
  const inputProject = project();
  const { catalog, semantics } = setup(inputProject);
  const llm = catalog.createNode({
    authoringChoiceId: 'registered:llmChatV2',
    allocatedNodeId: 'llm' as NodeId,
    project: inputProject,
    settings: {
      useToolCalling: true,
      autoContinueToolCalls: true,
      parallelToolCalls: true,
      maxToolRounds: 4,
    },
  });
  const firstDelegate = catalog.createNode({
    authoringChoiceId: 'registered:delegateFunctionCall',
    allocatedNodeId: 'delegate-a' as NodeId,
    project: inputProject,
    settings: {
      autoDelegate: true,
      fallBackToExternalCall: true,
      passthroughErrors: true,
    },
  });
  const secondDelegate = catalog.createNode({
    authoringChoiceId: 'registered:delegateFunctionCall',
    allocatedNodeId: 'delegate-b' as NodeId,
    project: inputProject,
  });
  const tool = catalog.createNode({
    authoringChoiceId: 'registered:gptFunction',
    allocatedNodeId: 'tool' as NodeId,
    project: inputProject,
    settings: {
      name: 'weather',
      description: 'Fetch the weather.',
    },
  });
  const candidate = project(
    [tool, llm, firstDelegate, secondDelegate],
    [
      {
        outputNodeId: tool.id,
        outputId: 'function' as PortId,
        inputNodeId: llm.id,
        inputId: 'functions' as PortId,
      },
      {
        outputNodeId: llm.id,
        outputId: 'function-calls' as PortId,
        inputNodeId: firstDelegate.id,
        inputId: 'function-call' as PortId,
      },
    ],
  );

  assert.deepEqual(
    semantics
      .resolveRichPorts({ graphId: activeGraphId, nodeId: llm.id, project: candidate })
      .inputs.map((port) => port.id),
    ['systemPrompt', 'functions', 'prompt'],
  );
  assert.ok(
    semantics
      .resolveRichPorts({ graphId: activeGraphId, nodeId: llm.id, project: candidate })
      .outputs.some((port) => port.id === ('function-calls' as PortId)),
  );
  assert.partialDeepStrictEqual(llm.data, {
    useToolCalling: true,
    autoContinueToolCalls: true,
    parallelToolCalls: true,
    maxToolRounds: 4,
  });
  assert.partialDeepStrictEqual(firstDelegate.data, {
    autoDelegate: true,
    fallBackToExternalCall: true,
    passthroughErrors: true,
  });
  assert.throws(
    () =>
      catalog.createNode({
        authoringChoiceId: 'registered:delegateFunctionCall',
        allocatedNodeId: firstDelegate.id,
        project: candidate,
        settings: { autoDelegate: false },
      }),
    /Auto Delegate mode/,
  );
  assert.throws(
    () =>
      catalog.createNode({
        authoringChoiceId: 'registered:llmChatV2',
        allocatedNodeId: llm.id,
        project: candidate,
        settings: { useToolCalling: false, autoContinueToolCalls: true },
      }),
    /must enable tool calling/,
  );

  const ambiguous = structuredClone(candidate);
  ambiguous.graphs[activeGraphId]!.connections.push({
    outputNodeId: llm.id,
    outputId: 'function-calls' as PortId,
    inputNodeId: secondDelegate.id,
    inputId: 'function-call' as PortId,
  });
  const validation = semantics.validateCandidate({
    base: inputProject,
    candidate: ambiguous,
    changedGraphIds: [activeGraphId],
  });
  assert.ok(validation.diagnostics.some((entry) => entry.ruleId === 'tool-delegate-mismatch'));
});

test('full-document Delegate Tool Call edits preserve auto-delegation invariants', () => {
  const delegate = node('delegateFunctionCall', 'delegate', {
    autoDelegate: true,
    fallBackToExternalCall: true,
    passthroughErrors: true,
  });
  const base = project([delegate]);
  const { semantics } = setup(base);
  const cases: ReadonlyArray<{
    name: string;
    mutate: (candidate: GraphBuilderAuthoringProject) => void;
    expected: RegExp;
  }> = [
    {
      name: 'manual delegation',
      mutate: (candidate) => {
        (
          candidate.graphs[activeGraphId]!.nodes[0]!.data as {
            autoDelegate: boolean;
          }
        ).autoDelegate = false;
      },
      expected: /must use Auto Delegate mode/u,
    },
    {
      name: 'passthrough without fallback',
      mutate: (candidate) => {
        Object.assign(candidate.graphs[activeGraphId]!.nodes[0]!.data as Record<string, unknown>, {
          fallBackToExternalCall: false,
          passthroughErrors: true,
        });
      },
      expected: /only when external-call fallback is enabled/u,
    },
    {
      name: 'malformed fallback flag',
      mutate: (candidate) => {
        (candidate.graphs[activeGraphId]!.nodes[0]!.data as Record<string, unknown>).fallBackToExternalCall = 'yes';
      },
      expected: /boolean external-call fallback setting/u,
    },
    {
      name: 'unsafe variant',
      mutate: (candidate) => {
        candidate.graphs[activeGraphId]!.nodes[0]!.variants = [
          {
            id: 'manual-variant',
            data: {
              autoDelegate: false,
              fallBackToExternalCall: true,
              passthroughErrors: true,
            },
          },
        ];
      },
      expected: /variant 1 settings must use Auto Delegate mode/u,
    },
  ];

  for (const testCase of cases) {
    const candidate = structuredClone(base);
    testCase.mutate(candidate);
    const validation = semantics.validateCandidate({
      base,
      candidate,
      changedGraphIds: [activeGraphId],
    });

    assert.ok(
      validation.diagnostics.some(
        (entry) => entry.ruleId === 'protected-node-mutation' && testCase.expected.test(entry.message),
      ),
      testCase.name,
    );
  }

  const emptyBase = project();
  const { semantics: emptySemantics } = setup(emptyBase);
  const createdCandidate = structuredClone(emptyBase);
  const createdDelegate = node('delegateFunctionCall', 'created-delegate', {
    autoDelegate: false,
  });
  createdCandidate.graphs[activeGraphId]!.nodes.push(createdDelegate);
  const createdValidation = emptySemantics.validateCandidate({
    base: emptyBase,
    candidate: createdCandidate,
    changedGraphIds: [activeGraphId],
  });
  assert.ok(
    createdValidation.diagnostics.some(
      (entry) => entry.ruleId === 'protected-node-mutation' && /must use Auto Delegate mode/u.test(entry.message),
    ),
  );
});

test('Loop Until is authorable only with an existing non-recursive target and a positive bound', () => {
  const inputProject = project();
  const { catalog, semantics } = setup(inputProject);
  const loop = catalog.createNode({
    authoringChoiceId: 'registered:loopUntil',
    allocatedNodeId: 'loop' as NodeId,
    project: inputProject,
    settings: {
      targetGraph: childGraphId,
      conditionType: 'inputEqual',
      maxIterations: 12,
      inputToCheck: 'answer',
      targetValue: 'done',
    },
  });
  const candidate = structuredClone(inputProject);
  candidate.graphs[activeGraphId]!.nodes.push(loop);
  const ports = semantics.resolveRichPorts({
    graphId: activeGraphId,
    nodeId: loop.id,
    project: candidate,
  });

  assert.deepEqual(
    ports.inputs.map((port) => port.id),
    ['question'],
  );
  assert.deepEqual(
    ports.outputs.map((port) => port.id),
    ['answer', 'iteration', 'completed'],
  );
  assert.partialDeepStrictEqual(loop.data, {
    targetGraph: childGraphId,
    conditionType: 'inputEqual',
    maxIterations: 12,
    inputToCheck: 'answer',
    targetValue: 'done',
  });
  assert.throws(
    () =>
      catalog.createNode({
        authoringChoiceId: 'registered:loopUntil',
        allocatedNodeId: 'unbounded' as NodeId,
        project: inputProject,
        settings: {
          targetGraph: childGraphId,
          conditionType: 'allOutputsSet',
          maxIterations: 0,
        },
      }),
    /positive safe integer/,
  );

  assert.throws(() => catalog.configureNode(loop, candidate, { targetValue: '' }), /targetValue/);
  const broken = structuredClone(candidate.graphs[activeGraphId]!);
  delete (broken.nodes[0]!.data as { targetValue?: string }).targetValue;
  assert.throws(
    () => catalog.validateDocumentEdits(candidate.graphs[activeGraphId]!, broken, candidate),
    /targetValue/,
  );

  const recursive = structuredClone(inputProject);
  recursive.graphs[activeGraphId]!.nodes.push(
    catalog.createNode({
      authoringChoiceId: 'registered:loopUntil',
      allocatedNodeId: 'recursive' as NodeId,
      project: inputProject,
      settings: {
        targetGraph: activeGraphId,
        conditionType: 'allOutputsSet',
        maxIterations: 2,
      },
    }),
  );
  const validation = semantics.validateCandidate({
    base: inputProject,
    candidate: recursive,
    changedGraphIds: [activeGraphId],
  });
  assert.ok(validation.diagnostics.some((entry) => entry.ruleId === 'loop-target-graph'));

  const inheritedTarget = structuredClone(inputProject);
  const invalidTargetLoop = structuredClone(loop);
  invalidTargetLoop.id = 'inherited-target' as NodeId;
  (invalidTargetLoop.data as { targetGraph: string }).targetGraph = 'toString';
  inheritedTarget.graphs[activeGraphId]!.nodes.push(invalidTargetLoop);
  const inheritedTargetValidation = semantics.validateCandidate({
    base: inputProject,
    candidate: inheritedTarget,
    changedGraphIds: [activeGraphId],
  });
  assert.ok(inheritedTargetValidation.diagnostics.some((entry) => entry.ruleId === 'loop-target-graph'));
});

test('full incident connections drive variadic ports and incompatible connection types fail closed', () => {
  const text = node('text', 'text', { text: 'Hello', normalizeLineEndings: true });
  const array = node('array', 'array', { flatten: true, flattenDeep: false });
  const booleanOutput = node('graphOutput', 'boolean-output', { id: 'flag', dataType: 'boolean' });
  const number = node('number', 'number', { value: 1 });
  const firstConnection = {
    outputNodeId: text.id,
    outputId: 'output' as PortId,
    inputNodeId: array.id,
    inputId: 'input1' as PortId,
  };
  const inputProject = project([text, array, booleanOutput, number], [firstConnection]);
  const { semantics } = setup(inputProject);

  const arrayPorts = semantics.resolveRichPorts({
    graphId: activeGraphId,
    nodeId: array.id,
    project: inputProject,
  });
  assert.deepEqual(
    arrayPorts.inputs.map((port) => port.id),
    ['input1', 'input2'],
  );

  const badConnection = {
    outputNodeId: number.id,
    outputId: 'value' as PortId,
    inputNodeId: booleanOutput.id,
    inputId: 'value' as PortId,
  };
  const candidate = structuredClone(inputProject);
  candidate.graphs[activeGraphId]!.connections.push(badConnection);
  const result = semantics.validateCandidate({ base: inputProject, candidate, changedGraphIds: [activeGraphId] });
  assert.ok(result.diagnostics.some((entry) => /incompatible/.test(entry.message)));

  // Revalidate the same mutable candidate after rewiring. The second input
  // is created dynamically, and must not inherit the old port definitions.
  badConnection.inputNodeId = array.id;
  badConnection.inputId = 'input2' as PortId;
  assert.deepEqual(
    semantics.validateCandidate({ base: inputProject, candidate, changedGraphIds: [activeGraphId] })
      .blockingDiagnosticKeys,
    [],
  );
  assert.equal(
    semantics.resolveRichPorts({ graphId: activeGraphId, nodeId: array.id, project: candidate }).inputs.at(-1)!.id,
    'input3',
  );

  badConnection.outputNodeId = 'toString' as NodeId;
  const inheritedNodeIdResult = semantics.validateCandidate({
    base: inputProject,
    candidate,
    changedGraphIds: [activeGraphId],
  });
  assert.equal(inheritedNodeIdResult.completeness, 'complete');
  assert.ok(inheritedNodeIdResult.diagnostics.some((entry) => entry.ruleId === 'connection-node-existence'));
});

test('async branch topology is part of complete candidate validation', () => {
  const trigger = node('startBackgroundBranch', 'async', {});
  const output = node('graphOutput', 'output', { id: 'result', dataType: 'string' });
  const connection = {
    outputNodeId: trigger.id,
    outputId: 'output1' as PortId,
    inputNodeId: output.id,
    inputId: 'value' as PortId,
  };
  const base = project([trigger, output]);
  const candidate = project([trigger, output], [connection]);
  const { semantics } = setup(candidate);

  const result = semantics.validateCandidate({ base, candidate, changedGraphIds: [activeGraphId] });
  assert.ok(result.diagnostics.some((entry) => entry.ruleId === 'async-branch-graphOutput'));
});

test('normalization fits new titles before placement and leaves the existing canvas and input untouched', () => {
  const guard = (id: string, title: string, width = 155) => ({
    ...node('if', id, { unconnectedControlFlowExcluded: true }, title),
    visualData: { x: 0, y: 0, width },
  });
  const existing = guard('original', 'Keep this narrow title');
  const base = project([existing]);
  const { semantics } = setup(base);
  const candidate = project(
    [
      existing,
      guard('first', 'Check submission validity'),
      guard('next', 'Unbroken'.repeat(24)),
      guard('wide', 'If', 450),
    ],
    [
      wire('original', 'output', 'first', 'value'),
      wire('first', 'output', 'next', 'value'),
      wire('next', 'output', 'wide', 'value'),
    ],
  );
  const place = (input: GraphBuilderAuthoringProject) =>
    semantics.normalizeCandidate({ base, project: input, changedGraphIds: [activeGraphId] });
  const snapshot = structuredClone(candidate);
  const placed = place(candidate);
  assert.deepEqual(candidate, snapshot);
  const [original, first, next, wide] = placed.graphs[activeGraphId]!.nodes;
  assert.deepEqual(original, snapshot.graphs[activeGraphId]!.nodes[0]);
  assert.ok(first!.visualData.x > existing.visualData.x + existing.visualData.width);
  assert.ok(first!.visualData.width! > existing.visualData.width);
  assert.ok(next!.visualData.width! > first!.visualData.width! && next!.visualData.width! <= 360);
  assert.ok(next!.visualData.x > first!.visualData.x + first!.visualData.width!);
  assert.equal(wide!.visualData.width, 450);
  assert.deepEqual(place(placed), placed);
});

test('routing an existing pair and inserting into a crowded lane preserve the authorized canvas', () => {
  const text = (id: string, x: number, y = 0, width = 230) => ({
    ...node('text', id, { text: '{{name}}' }),
    description: 'Keep my note',
    visualData: { x, y, width, color: { bg: 'blue', border: 'grey' } },
  });
  const existing = [
    text('source', 0),
    // Only a tight bend fits between these two staggered cards.
    text('blocker', 330, -10),
    text('below', 400, 150),
    text('target', 800),
    text('other', 800, 320),
    text('adjacent-source', 0, 640),
    text('wide-sibling', 0, 920, 330),
    text('adjacent-target', 450, 1540),
  ];
  const bent = { ...wire('source', 'output', 'other', 'name'), bendPoint: { x: 360, y: -180 } };
  const base = project(existing, [bent]);
  const { semantics } = setup(base);
  const normalize = (nodes: ChartNode[], edges: NodeConnection[]) =>
    semantics.normalizeCandidate({
      base,
      project: project([...existing, ...nodes], [bent, ...edges]),
      changedGraphIds: [activeGraphId],
    });
  const rewired = normalize(
    [],
    [wire('source', 'output', 'target', 'name'), wire('adjacent-source', 'output', 'adjacent-target', 'name')],
  );
  const routed = rewired.graphs[activeGraphId]!;
  assert.ok(routed.connections[1]!.bendPoint);
  assert.ok(routed.connections[2]!.bendPoint);
  const ports = { resolve: () => ({ inputs: [{ id: 'name' }], outputs: [{ id: 'output' }] }) };
  assert.deepEqual(reviewGraphDesign(activeGraphId, base.graphs[activeGraphId]!, routed, ports, ports), []);
  assert.deepEqual(routed.connections[0], bent);
  assert.deepEqual(routed.nodes, existing);
  const reconnected = semantics.normalizeCandidate({
    base,
    project: project(existing, [{ ...bent, inputId: 'renamed' as PortId }]),
    changedGraphIds: [activeGraphId],
  });
  assert.deepEqual(reconnected.graphs[activeGraphId]!.connections[0]!.bendPoint, bent.bendPoint);
  const inserted = normalize(
    [text('insert', 0)],
    [wire('source', 'output', 'insert', 'name'), wire('insert', 'output', 'target', 'name')],
  ).graphs[activeGraphId]!;
  const position = inserted.nodes.at(-1)!.visualData;
  assert.ok(position.x > 230 && position.x + position.width! < 800);
  // The closest gap above the stack contains the user's manual wire.
  assert.ok(position.y < bent.bendPoint.y);
  assert.deepEqual(reviewGraphDesign(activeGraphId, base.graphs[activeGraphId]!, inserted, ports, ports), []);
  assert.deepEqual(inserted.connections[0], bent);
  assert.deepEqual(inserted.nodes.slice(0, -1), existing);

  const fixed = captureGraphBuilderEditScope(base, activeGraphId);
  const movable = captureGraphBuilderEditScope(base, activeGraphId, {
    kind: 'current-graph',
    allowRepositioning: true,
  });
  assert.ok(fixed.permits(rewired));
  routed.nodes[0]!.visualData.x++;
  assert.ok(!fixed.permits(rewired));
  assert.ok(movable.permits(rewired));
  routed.connections[0]!.bendPoint!.x++;
  assert.ok(!movable.permits(rewired));
  routed.connections[0]!.bendPoint!.x--;
  routed.nodes[0]!.visualData.width!++;
  assert.ok(!movable.permits(rewired));
});

test('layout comparison distinguishes new issues from existing ones, including growth without rewiring', () => {
  const card = (id: string, x: number, y: number) => ({ ...node('text', id, { text: 'Short' }), visualData: { x, y } });
  const base = project(
    [card('a', 0, 0), card('b', 400, -160), card('c', 800, 0), card('d', 400, 160), card('old', 400, 160)],
    [wire('a', 'output', 'c', 'name')],
  ).graphs[activeGraphId]!;
  const ports = { resolve: () => ({ inputs: [], outputs: [] }) };
  const issues = (draft: typeof base) =>
    reviewGraphDesign(activeGraphId, base, draft, ports, ports).map((d) => d.ruleId);
  const draft = structuredClone(base);
  assert.deepEqual(issues(draft), []);
  draft.nodes[1]!.data = { text: 'line\n'.repeat(14) };
  assert.deepEqual(issues(draft), ['layout-overlap', 'layout-obstruction']);
  draft.nodes[2]!.visualData.x = -350;
  assert.deepEqual(issues(draft), ['layout-movement', 'layout-overlap', 'layout-backward']);

  const limit = { nodes: Array.from({ length: 256 }, (_, i) => card('n' + i, 0, i * 200)), connections: [] };
  assert.deepEqual(issues(limit), []);
  limit.nodes.push(card('extra', 0, 256 * 200));
  assert.deepEqual(issues(limit), ['layout-unmeasured']);
});

test('composition connects the reconciled Destructure row and keeps existing consumers and bend points', () => {
  const fields = node('destructure', 'fields', { paths: ['$.a', '$.b'], pathPortIds: ['first', 'second'] });
  const sink = (id: string) => node('graphOutput', id, { id, dataType: 'string' });
  const wire = {
    outputNodeId: fields.id,
    outputId: 'first' as PortId,
    inputNodeId: 'old' as NodeId,
    inputId: 'value' as PortId,
    bendPoint: { x: 50, y: 100 },
  };
  const base = project([fields, sink('old'), sink('new')], [wire]);
  const { semantics } = setup(base);
  const result = semantics.normalizeCandidate({
    base,
    project: base,
    changedGraphIds: [activeGraphId],
    composition: {
      resolve: () => activeGraphId,
      targets: new Map([
        [
          activeGraphId,
          {
            target: 'active',
            nodes: [],
            updates: [{ id: 'fields', settings: { paths: ['$.b', '$.new', '$.a'] } }],
            connections: [['fields', 1, 'new', 'value']],
          },
        ],
      ]),
    },
  });
  const graph = result.graphs[activeGraphId]!;
  const { pathPortIds: ids } = graph.nodes[0]!.data as { pathPortIds: string[] };
  assert.deepEqual([ids[0], ids[2]], ['second', 'first']);
  assert.equal(new Set(ids).size, 3);
  assert.deepEqual(graph.connections[0], wire);
  assert.equal(graph.connections[1]!.outputId, ids[1]);
  assert.deepEqual(base.graphs[activeGraphId]!.connections, [wire]);
});

test('normalization places disconnected created nodes relative to an all-negative existing canvas', () => {
  const existing = {
    ...node('text', 'existing-negative', { text: 'Existing', normalizeLineEndings: true }),
    visualData: { x: -1_000, y: -500, width: 250 },
  };
  const created = node('text', 'created-negative', { text: 'Created', normalizeLineEndings: true });
  const base = project([existing]);
  const candidate = project([existing, created]);
  const { semantics } = setup(candidate);

  const normalized = semantics.normalizeCandidate({
    base,
    project: candidate,
    changedGraphIds: [activeGraphId],
  });
  const positioned = normalized.graphs[activeGraphId]!.nodes.find((candidateNode) => candidateNode.id === created.id)!;

  assert.ok(positioned.visualData.x > existing.visualData.x + existing.visualData.width);
  assert.ok(positioned.visualData.x < 0);
  assert.equal(positioned.visualData.y, existing.visualData.y);
});

test('persisted boundaries stay immutable while additive and transient boundary authoring remain explicit', () => {
  const boundary = node('graphInput', 'boundary', { id: 'question', dataType: 'string' });
  const base = project([boundary]);
  const changed = structuredClone(base);
  (changed.graphs[activeGraphId]!.nodes[0]!.data as { id: string }).id = 'renamed';
  const { semantics } = setup(changed);

  const changedResult = semantics.validateCandidate({
    base,
    candidate: changed,
    changedGraphIds: [activeGraphId],
  });
  assert.ok(
    changedResult.diagnostics.some(
      (entry) => entry.ruleId === 'graph-boundary-identity' && entry.nodeId === boundary.id,
    ),
  );

  const nonEmptyBase = project([node('text', 'existing', { text: 'Existing' })]);
  const addedBoundary = node('graphOutput', 'added-boundary', { id: 'answer', dataType: 'string' });
  const nonEmptyCandidate = structuredClone(nonEmptyBase);
  nonEmptyCandidate.graphs[activeGraphId]!.nodes.push(addedBoundary);
  const { semantics: nonEmptySemantics } = setup(nonEmptyCandidate);
  const nonEmptyResult = nonEmptySemantics.validateCandidate({
    base: nonEmptyBase,
    candidate: nonEmptyCandidate,
    changedGraphIds: [activeGraphId],
  });
  assert.ok(nonEmptyResult.diagnostics.some((entry) => entry.diagnosticKey.includes('new-boundary')));

  const { semantics: additiveSemantics } = setup(nonEmptyCandidate, undefined, {
    additiveBoundaryGraphIds: [activeGraphId],
  });
  const additiveResult = additiveSemantics.validateCandidate({
    base: nonEmptyBase,
    candidate: nonEmptyCandidate,
    changedGraphIds: [activeGraphId],
  });
  assert.ok(
    !additiveResult.diagnostics.some((entry) => entry.diagnosticKey.includes('new-boundary')),
    'an explicitly additive graph may gain a boundary without weakening existing boundary identity',
  );

  const emptyBase = project();
  const transientCandidate = project([
    node('graphInput', 'transient-input', { id: 'question', dataType: 'string' }),
    node('graphOutput', 'transient-output', { id: 'answer', dataType: 'string' }),
  ]);
  const { semantics: transientSemantics } = setup(transientCandidate, undefined, {
    mutableBoundaryGraphIds: [activeGraphId],
  });
  const transientResult = transientSemantics.validateCandidate({
    base: emptyBase,
    candidate: transientCandidate,
    changedGraphIds: [activeGraphId],
  });
  assert.ok(!transientResult.diagnostics.some((entry) => entry.ruleId === 'graph-boundary-identity'));

  const laterDraft = structuredClone(transientCandidate);
  (laterDraft.graphs[activeGraphId]!.nodes[0]!.data as { id: string }).id = 'revised-question';
  laterDraft.graphs[activeGraphId]!.nodes.push(
    node('graphOutput', 'transient-output-2', { id: 'explanation', dataType: 'string' }),
  );
  const laterResult = transientSemantics.validateCandidate({
    base: transientCandidate,
    candidate: laterDraft,
    changedGraphIds: [activeGraphId],
  });
  assert.ok(
    !laterResult.diagnostics.some((entry) => entry.ruleId === 'graph-boundary-identity'),
    'boundary authoring on a transient empty canvas remains editable across patch batches',
  );
});

type OpaquePluginNode = ChartNode<'opaquePlugin', { apiKey: string; visible: string }>;

class OpaquePluginNodeImpl extends NodeImpl<OpaquePluginNode> {
  static create(): OpaquePluginNode {
    return {
      id: 'opaque-default' as NodeId,
      type: 'opaquePlugin',
      title: 'Opaque Plugin',
      visualData: { x: 0, y: 0 },
      data: { apiKey: 'secret-default', visible: 'not-classified' },
    };
  }

  static getUIData(): never {
    throw new Error('Graph Builder must not invoke getUIData');
  }

  getInputDefinitions(): NodeInputDefinition[] {
    return [{ id: 'input' as PortId, title: 'Input', dataType: 'string' }];
  }

  getOutputDefinitions(): NodeOutputDefinition[] {
    return [{ id: 'output' as PortId, title: 'Output', dataType: 'string' }];
  }

  async process(_inputs: Inputs, _context: InternalProcessContext): Promise<Outputs> {
    return {};
  }
}

let accessorPluginGetterCalls = 0;
type AccessorPluginNode = ChartNode<'accessorPlugin', Record<string, unknown>>;

class AccessorPluginNodeImpl extends NodeImpl<AccessorPluginNode> {
  static create(): AccessorPluginNode {
    const created = node('accessorPlugin', 'accessor-default') as AccessorPluginNode;
    Object.defineProperty(created.data, 'visible', {
      enumerable: true,
      get() {
        accessorPluginGetterCalls += 1;
        return 'must-not-run';
      },
    });
    return created;
  }

  static getUIData(): never {
    throw new Error('Graph Builder must not invoke getUIData');
  }

  getInputDefinitions(): NodeInputDefinition[] {
    return [];
  }

  getOutputDefinitions(): NodeOutputDefinition[] {
    return [];
  }

  async process(_inputs: Inputs, _context: InternalProcessContext): Promise<Outputs> {
    return {};
  }
}

test('catalog boundaries reject accessors without invoking plugin or adapter getters', () => {
  accessorPluginGetterCalls = 0;
  const registry = registerBuiltInNodes(new NodeRegistration()).register(
    nodeDefinition(AccessorPluginNodeImpl, 'Accessor Plugin'),
    { id: 'accessor-plugin' } as RivetPlugin,
  );
  const inputProject = project();
  const catalog = createGraphBuilderAuthoringCatalog({
    registry,
    project: inputProject,
    referencedProjects: {},
  });
  assert.equal(accessorPluginGetterCalls, 0);
  assert.equal(catalog.getEntry('registered:accessorPlugin'), undefined);

  let metadataGetterCalls = 0;
  const accessorAdapter = {};
  Object.defineProperty(accessorAdapter, 'description', {
    enumerable: true,
    get() {
      metadataGetterCalls += 1;
      return 'must-not-run';
    },
  });
  assert.throws(
    () =>
      createGraphBuilderAuthoringCatalog({
        registry: registerBuiltInNodes(new NodeRegistration()),
        project: inputProject,
        referencedProjects: {},
        safeSettingsAdapters: { text: accessorAdapter as GraphBuilderNodeAuthoringAdapter },
      }),
    /data property/,
  );
  assert.equal(metadataGetterCalls, 0);

  let resultGetterCalls = 0;
  const settingsAdapter: GraphBuilderNodeAuthoringAdapter = {
    settings: [{ key: 'text', valueKind: 'string', description: 'Text value.' }],
    applySettings: ({ node: currentNode }) => {
      const updated = structuredClone(currentNode);
      Object.defineProperty(updated.data, 'text', {
        enumerable: true,
        get() {
          resultGetterCalls += 1;
          return 'must-not-run';
        },
      });
      return updated;
    },
  };
  const settingsCatalog = createGraphBuilderAuthoringCatalog({
    registry: registerBuiltInNodes(new NodeRegistration()),
    project: inputProject,
    referencedProjects: {},
    safeSettingsAdapters: { text: settingsAdapter },
  });
  assert.throws(
    () =>
      settingsCatalog.createNode({
        authoringChoiceId: 'registered:text',
        allocatedNodeId: 'text-node' as NodeId,
        project: inputProject,
        settings: { text: 'new' },
      }),
    /accessor/,
  );
  assert.equal(resultGetterCalls, 0);
});

test('catalog preflights referenced projects before cloning them', () => {
  let getterCalls = 0;
  const referenced = project() as Project;
  Object.defineProperty(referenced.metadata, 'title', {
    enumerable: true,
    get() {
      getterCalls += 1;
      return 'must-not-run';
    },
  });

  assert.throws(
    () =>
      createGraphBuilderAuthoringCatalog({
        registry: registerBuiltInNodes(new NodeRegistration()),
        project: project(),
        referencedProjects: { [referenced.metadata.id]: referenced },
      }),
    /accessor/,
  );
  assert.equal(getterCalls, 0);
});

test('opaque plugins reject configured templates without leaking private data', async () => {
  const registry = registerBuiltInNodes(new NodeRegistration()).register(
    nodeDefinition(OpaquePluginNodeImpl, 'Opaque Plugin'),
    { id: 'opaque-plugin' } as RivetPlugin,
  );
  const opaque = node('opaquePlugin', 'opaque', { apiKey: 'live-secret', visible: 'also-hidden' });
  const inputProject = project([opaque]);
  const { catalog, semantics } = setup(inputProject, registry);
  const entry = catalog.getEntry('registered:opaquePlugin')!;

  assert.deepEqual(entry.capabilities, {
    createWithDefaults: true,
    resolvePorts: false,
    configureSettings: false,
  });
  assert.equal(entry.safeDefaults, undefined);

  const executor = createGraphBuilderReadExecutor({
    activeGraphId,
    catalog,
    semantics,
    workspace: createVirtualGraphWorkspace({ project: inputProject }),
    getDiagnostics: () => [],
  });
  const configuredTemplate = await executor.execute(
    {
      type: 'get-node-templates',
      authoringChoiceIds: ['registered:opaquePlugin'],
      authoringSettings: { visible: 'attempted' },
    },
    {
      requestId: 'reject-opaque-configuration',
      requestIndex: 0,
      observedDraftRevision: 0,
      draft: inputProject,
      abortSignal: new AbortController().signal,
    },
  );

  assert.equal(configuredTemplate.status, 'ok');
  assert.match(JSON.stringify(configuredTemplate.payload), /"status":"unsupported"/);
  assert.doesNotMatch(JSON.stringify(configuredTemplate), /live-secret|also-hidden|secret-default/);
});

test('node-type search preserves non-Latin names and queries', async () => {
  const registry = new NodeRegistration().register(
    nodeDefinition(
      OpaquePluginNodeImpl,
      '\u0422\u0435\u043a\u0441\u0442\u043e\u0432\u044b\u0439 \u0443\u0437\u0435\u043b',
    ),
    { id: 'localized-plugin' } as RivetPlugin,
  );
  const inputProject = project();
  const { catalog, semantics } = setup(inputProject, registry);
  const executor = createGraphBuilderReadExecutor({
    activeGraphId,
    catalog,
    semantics,
    workspace: createVirtualGraphWorkspace({ project: inputProject }),
    getDiagnostics: () => [],
  });

  const result = await executor.execute(
    {
      type: 'search-node-types',
      queries: ['\u0442\u0435\u043a\u0441\u0442\u043e\u0432\u044b\u0439'],
      limit: 3,
    },
    {
      requestId: 'localized-search',
      requestIndex: 0,
      observedDraftRevision: 0,
      draft: inputProject,
      abortSignal: new AbortController().signal,
    },
  );

  assert.equal(result.status, 'ok');
  assert.match(JSON.stringify(result), /registered:opaquePlugin/);
});

test('placement clears the visible body of a linked library node without changing the link', () => {
  const linked = node(NODE_PREFAB_INSTANCE_TYPE, 'linked', { prefabId: 'linkedText' });
  linked.visualData = { x: 350, y: -240 };
  function place(title: string, text: string) {
    const base = project([node('text', 'source', { text: 'Short' }), structuredClone(linked)]);
    const source = base.nodePrefabs!['linkedText' as NodePrefabId]!.sourceNode;
    source.title = title;
    source.data = { text };
    const { semantics } = setup(base);
    const draft = structuredClone(base);
    const graph = draft.graphs[activeGraphId]!;
    graph.nodes.push(node('text', 'new', { text: '{{name}}' }, 'Greeting'));
    graph.connections.push(wire('source', 'output', 'new', 'name'));
    const placed = semantics.normalizeCandidate({ base, project: draft, changedGraphIds: [activeGraphId] });
    const [, preserved, added] = placed.graphs[activeGraphId]!.nodes;
    assert.deepEqual(preserved, linked);
    return added!.visualData.y;
  }

  const body = 'Line\n'.repeat(14);
  const short = place('Library', 'Short');
  const tall = place('Library', body);
  assert.equal(short, 0);
  assert.ok(tall > short, 'The text body should displace the new node.');
  assert.ok(place('Text - Library', body) > tall, 'The library badge should wrap the longer title.');
});

test('the project-aware catalog resolves referenced graph aliases and linked prefab ports', () => {
  const inputProject = project();
  const { catalog, semantics } = setup(inputProject);
  const alias = catalog
    .listEntries()
    .find((entry) => entry.family === 'referenced-graph-alias' && entry.displayName === 'Remote Graph')!;
  const prefab = catalog.listEntries().find((entry) => entry.family === 'node-prefab')!;

  assert.ok(alias.authoringChoiceId);
  assert.equal(prefab.nodePrefabId, 'linkedText');
  const linked = catalog.createNode({
    authoringChoiceId: prefab.authoringChoiceId,
    allocatedNodeId: 'linked-instance' as NodeId,
    project: inputProject,
  });
  const referencedAlias = catalog.createNode({
    authoringChoiceId: alias.authoringChoiceId,
    allocatedNodeId: 'referenced-alias' as NodeId,
    project: inputProject,
  });
  assert.equal(linked.type, NODE_PREFAB_INSTANCE_TYPE);
  assert.equal(catalog.getNodeAuthoringChoiceId(linked), prefab.authoringChoiceId);
  assert.equal(catalog.getNodeAuthoringChoiceId(referencedAlias), alias.authoringChoiceId);

  const candidate = structuredClone(inputProject);
  candidate.graphs[activeGraphId]!.nodes.push(linked, referencedAlias);
  const linkedDraft = structuredClone(candidate);
  linkedDraft.graphs[activeGraphId]!.nodes[0]!.title = 'Misleading name';
  const normalize = (base: typeof candidate) =>
    semantics.normalizeCandidate({
      base,
      project: linkedDraft,
      changedGraphIds: [activeGraphId],
    });
  assert.equal(normalize(inputProject).graphs[activeGraphId]!.nodes[0]!.title, linked.title);
  assert.throws(() => normalize(candidate), /library.*title/i);
  const ports = semantics.resolveRichPorts({
    graphId: activeGraphId,
    nodeId: linked.id,
    project: candidate,
  });
  assert.deepEqual(
    ports.inputs.map((port) => port.id),
    ['name'],
  );
  assert.throws(
    () =>
      catalog.createNode({
        authoringChoiceId: prefab.authoringChoiceId,
        allocatedNodeId: linked.id,
        project: candidate,
        settings: { text: 'changed' },
      }),
    /read-only/,
  );
});

test('Code templates expose named ports and reject retired permissions', () => {
  const inputProject = project();
  const { catalog, semantics } = setup(inputProject);
  const create = (settings: Record<string, string | string[] | boolean>) =>
    catalog.createNode({
      authoringChoiceId: 'registered:code',
      allocatedNodeId: 'code' as NodeId,
      project: inputProject,
      settings,
    });
  const code = create({ code: 'return { result: inputs.value };', inputNames: ['value'], outputNames: ['result'] });
  const ports = semantics.resolveRichPorts({ graphId: activeGraphId, nodeId: code.id, project: project([code]) });
  assert.deepEqual(
    ports.inputs.map((p) => p.id),
    ['value'],
  );
  assert.deepEqual(
    ports.outputs.map((p) => p.id),
    ['result'],
  );
  assert.throws(() => create({ allowFetch: true }));
});

test('Code and Expression templates persist source without adding retired runtime permissions', () => {
  const inputProject = project();
  const { catalog } = setup(inputProject);
  for (const [type, key, source] of [
    ['codeNew', 'code', 'return {{bookContent}};'],
    ['expression', 'expression', '{{value}} + 1'],
  ] as const) {
    const created = catalog.createNode({
      authoringChoiceId: 'registered:' + type,
      allocatedNodeId: type as NodeId,
      project: inputProject,
      settings: { [key]: source },
    });
    const data = created.data as Record<string, unknown>;
    assert.equal(data[key], source, type);
    assert.equal(Object.hasOwn(data, 'allowFetch'), false, type);
  }
});

test('full-document Code edits can change source regardless of retired permission fields', () => {
  const privilegedCode = node('codeNew', 'privileged-code', { code: 'return 1;', allowFetch: true });
  const base = project([privilegedCode]);
  const { semantics } = setup(base);
  const changedSource = structuredClone(base);
  (
    changedSource.graphs[activeGraphId]!.nodes[0]!.data as {
      code: string;
    }
  ).code = 'return 2;';
  const changedSourceValidation = semantics.validateCandidate({
    base,
    candidate: changedSource,
    changedGraphIds: [activeGraphId],
  });
  assert.equal(
    changedSourceValidation.diagnostics.some((entry) => entry.ruleId === 'protected-node-mutation'),
    false,
  );
});

test('secret-like setting descriptors are rejected even for an explicit plugin adapter', () => {
  const registry = registerBuiltInNodes(new NodeRegistration()).register(
    nodeDefinition(OpaquePluginNodeImpl, 'Opaque Plugin'),
    { id: 'opaque-plugin' } as RivetPlugin,
  );

  assert.throws(
    () =>
      createGraphBuilderAuthoringCatalog({
        registry,
        project: project(),
        referencedProjects: {},
        safeSettingsAdapters: {
          opaquePlugin: {
            settings: [
              {
                key: 'apiKey',
                valueKind: 'string',
                description: 'Unsafe',
              },
            ],
          },
        },
      }),
    /Secret-like/,
  );
});

test('only own safe-adapter entries can grant plugin authoring authority', () => {
  const registry = registerBuiltInNodes(new NodeRegistration()).register(
    nodeDefinition(OpaquePluginNodeImpl, 'Opaque Plugin'),
    { id: 'opaque-plugin' } as RivetPlugin,
  );
  const inheritedAdapters = Object.create({
    opaquePlugin: {
      settings: [
        {
          key: 'visible',
          valueKind: 'string',
          description: 'A prototype-inherited adapter must not be trusted.',
        },
      ],
    },
  }) as Record<string, never>;

  const catalog = createGraphBuilderAuthoringCatalog({
    registry,
    project: project(),
    referencedProjects: {},
    safeSettingsAdapters: inheritedAdapters,
  });
  const entry = catalog.getEntry('registered:opaquePlugin')!;

  assert.deepEqual(entry.settings, []);
  assert.equal(entry.capabilities.resolvePorts, false);
  assert.equal(entry.capabilities.configureSettings, false);

  const inheritedContractCatalog = createGraphBuilderAuthoringCatalog({
    registry,
    project: project(),
    referencedProjects: {},
    safeSettingsAdapters: {
      opaquePlugin: Object.create({
        settings: [
          {
            key: 'visible',
            valueKind: 'string',
            description: 'Inherited adapter fields must not be trusted.',
          },
        ],
      }),
    },
  });
  const inheritedContractEntry = inheritedContractCatalog.getEntry('registered:opaquePlugin')!;
  assert.deepEqual(inheritedContractEntry.settings, []);
  assert.equal(inheritedContractEntry.capabilities.resolvePorts, true);
  assert.equal(inheritedContractEntry.capabilities.configureSettings, false);
});

test('catalog capture owns immutable copies of external descriptor paths and enum values', () => {
  const registry = registerBuiltInNodes(new NodeRegistration()).register(
    nodeDefinition(OpaquePluginNodeImpl, 'Opaque Plugin'),
    { id: 'opaque-plugin' } as RivetPlugin,
  );
  const dataPath = ['visible'];
  const allowedValues = ['first'];
  const aliases = ['visible mode'];
  const catalog = createGraphBuilderAuthoringCatalog({
    registry,
    project: project(),
    referencedProjects: {},
    safeSettingsAdapters: {
      opaquePlugin: {
        aliases,
        settings: [
          {
            key: 'mode',
            dataPath,
            valueKind: 'string-enum',
            description: 'A safe visible mode.',
            allowedValues,
          },
        ],
      },
    },
  });
  const fingerprint = catalog.fingerprint;

  dataPath[0] = 'apiKey';
  allowedValues.push('mutated');
  aliases.push('mutated alias');

  const entry = catalog.getEntry('registered:opaquePlugin')!;
  const descriptor = entry.settings[0]!;
  assert.deepEqual(entry.aliases, ['visible mode']);
  assert.equal(Object.isFrozen(entry.aliases), true);
  assert.deepEqual(descriptor.dataPath, ['visible']);
  assert.deepEqual(descriptor.allowedValues, ['first']);
  assert.equal(Object.isFrozen(descriptor.dataPath), true);
  assert.equal(Object.isFrozen(descriptor.allowedValues), true);
  assert.equal(catalog.fingerprint, fingerprint);

  const created = catalog.createNode({
    authoringChoiceId: 'registered:opaquePlugin',
    allocatedNodeId: 'opaque-created' as NodeId,
    project: project(),
    settings: { mode: 'first' },
  }) as OpaquePluginNode;
  assert.equal(created.data.visible, 'first');
  assert.equal(created.data.apiKey, 'secret-default');
  assert.throws(
    () =>
      catalog.createNode({
        authoringChoiceId: 'registered:opaquePlugin',
        allocatedNodeId: created.id,
        project: project(),
        settings: { mode: 'mutated' },
      }),
    /must be one of/,
  );
});

test('catalog capture rejects malformed runtime adapter contracts before they become authoring authority', () => {
  const registry = registerBuiltInNodes(new NodeRegistration()).register(
    nodeDefinition(OpaquePluginNodeImpl, 'Opaque Plugin'),
    { id: 'opaque-plugin' } as RivetPlugin,
  );
  const createWithAdapter = (adapter: unknown) =>
    createGraphBuilderAuthoringCatalog({
      registry,
      project: project(),
      referencedProjects: {},
      safeSettingsAdapters: { opaquePlugin: adapter } as never,
    });

  assert.throws(() => createWithAdapter({ aliases: ['valid', 42] }), /adapter contract is malformed/);
  assert.throws(
    () =>
      createWithAdapter({
        settings: [
          {
            key: 'mode',
            valueKind: 'string-enum',
            description: 'Mode',
            allowedValues: ['first', 'first'],
          },
        ],
      }),
    /invalid or duplicate enum values/,
  );
  assert.throws(
    () =>
      createWithAdapter({
        settings: [
          {
            key: 'mode',
            valueKind: 'unknown',
            description: 'Mode',
          },
        ],
      }),
    /setting descriptor is malformed/,
  );
  assert.throws(
    () =>
      createWithAdapter({
        settings: [
          Object.create({
            key: 'mode',
            valueKind: 'string',
            description: 'Inherited required descriptor fields are not a contract.',
          }),
        ],
      }),
    /setting descriptor is malformed/,
  );
});

test('captured authoring preferences control editor-compatible node defaults and catalog identity', () => {
  const registry = registerBuiltInNodes(new NodeRegistration());
  const inputProject = project();
  const withoutColors = createGraphBuilderAuthoringCatalog({
    registry,
    project: inputProject,
    referencedProjects: {},
    authoringPreferences: { applyDefaultNodeColors: false },
  });
  const withColors = createGraphBuilderAuthoringCatalog({
    registry,
    project: inputProject,
    referencedProjects: {},
    authoringPreferences: { applyDefaultNodeColors: true },
  });

  const noColorNode = withoutColors.createNode({
    authoringChoiceId: 'registered:graphInput',
    allocatedNodeId: 'no-color' as NodeId,
    project: inputProject,
  });
  const coloredNode = withColors.createNode({
    authoringChoiceId: 'registered:graphInput',
    allocatedNodeId: 'color' as NodeId,
    project: inputProject,
  });

  assert.equal(noColorNode.visualData.color, undefined);
  assert.ok(coloredNode.visualData.color);
  assert.notEqual(withoutColors.fingerprint, withColors.fingerprint);
});

test('every built-in catalog choice has bounded runtime help without source or full-document retrieval', () => {
  const { catalog } = setup();
  const registeredEntries = catalog.listEntries().filter((entry) => entry.family === 'registered');

  assert.ok(registeredEntries.length > 0);
  assert.ok(registeredEntries.every((entry) => entry.description.trim().length > 0));
  assert.ok(registeredEntries.every((entry) => entry.description.length <= 900));
  assert.match(catalog.getEntry('registered:httpCall')!.description, /HTTP/i);
  assert.doesNotMatch(
    JSON.stringify(registeredEntries.map((entry) => entry.description)),
    /packages[\\/]core[\\/]src|node-reference[\\/]|getEditors|getUIData/,
  );
});
test('preview checks the effective output path and required inputs only after edits are assembled', () => {
  const source = node('text', 'source', { text: 'hello' });
  const bus = node('dataBus', 'bus');
  const encode = node('toJson', 'encode', { indented: true });
  const output = node('graphOutput', 'output', { id: 'result', dataType: 'string' });
  const base = project(
    [source, bus, encode, output],
    [
      { outputNodeId: source.id, outputId: 'output' as PortId, inputNodeId: bus.id, inputId: 'input1' as PortId },
      { outputNodeId: bus.id, outputId: 'output1' as PortId, inputNodeId: encode.id, inputId: 'data' as PortId },
      { outputNodeId: encode.id, outputId: 'json' as PortId, inputNodeId: output.id, inputId: 'value' as PortId },
    ],
  );
  const { semantics } = setup(base);
  const candidate = structuredClone(base);
  const check = { base, candidate, activeGraphId, changedGraphIds: [activeGraphId] };
  const issues = () => semantics.validateForPreview(check).diagnostics.map((d) => d.ruleId);
  assert.deepEqual(issues(), []);
  const graph = candidate.graphs[activeGraphId]!;
  graph.nodes[0]!.disabled = true;
  assert.deepEqual(issues(), ['missing-required-input']);
  graph.nodes[0]!.disabled = false;
  graph.nodes[2]!.disabled = true;
  assert.deepEqual(issues(), ['disconnected-graph-output']);
  graph.nodes[2]!.disabled = false;
  graph.nodes[3]!.disabled = true;
  assert.deepEqual(issues(), ['disabled-graph-output']);
  graph.nodes[3]!.disabled = false;
  graph.connections.pop();
  assert.deepEqual(semantics.validateCandidate(check).blockingDiagnosticKeys, []);
  assert.deepEqual(issues(), ['disconnected-graph-output']);
  const relay = node('passthrough', 'relay');
  graph.nodes.push(relay);
  graph.connections.push({
    outputNodeId: relay.id,
    outputId: 'output1' as PortId,
    inputNodeId: output.id,
    inputId: 'value' as PortId,
  });
  assert.ok(issues().includes('missing-passthrough-input'));
});

test('only unchanged defects survive preview as warnings and wider edits outside the selection are flagged', () => {
  const original = node('expression', 'existing', { expression: '(' });
  const focus = node('text', 'focus', { text: 'hello' });
  const other = node('toJson', 'other', { indented: true });
  const base = project(
    [original, focus, other],
    [{ outputNodeId: focus.id, outputId: 'obsolete' as PortId, inputNodeId: other.id, inputId: 'data' as PortId }],
  );
  const { semantics } = setup(base);
  const candidate = structuredClone(base);
  const graph = candidate.graphs[activeGraphId]!;
  const verify = () =>
    semantics.validateForPreview({
      base,
      candidate,
      activeGraphId,
      changedGraphIds: [activeGraphId],
      selectedNodeIds: [focus.id],
    });
  graph.nodes.push({ ...node('codeNew', 'script', { code: 'return 1;' }), visualData: { x: 450, y: 0 } });
  let result = verify();
  assert.deepEqual(result.blockingDiagnosticKeys, []);
  assert.deepEqual(
    result.diagnostics.map((d) => [d.ruleId, d.severity]),
    [
      ['connection-port-existence', 'warning'],
      ['invalid-source', 'warning'],
      ['outside-selection', 'warning'],
      ['unknown-effect', 'warning'],
    ],
  );
  graph.nodes[0]!.data = { expression: 'privateValue +' };
  graph.nodes[3]!.data = { code: 'return ;}' };
  graph.nodes.push(node('text', 'invalid', { text: 'abc', normalizeLineEndings: 'yes' }));
  result = verify();
  assert.deepEqual(
    result.diagnostics.filter((d) => d.severity === 'error').map((d) => d.nodeId),
    ['existing', 'script', 'invalid'],
  );
  assert.ok(result.diagnostics.some((d) => d.ruleId === 'invalid-settings'));
  assert.doesNotMatch(JSON.stringify(result), /privateValue/);
  graph.connections[0]!.outputId = 'another-obsolete' as PortId;
  assert.equal(verify().diagnostics[0]?.severity, 'error');
});

test('retitle, repair and worsen the same original issue by its port, field and effective supplier', () => {
  const source = node('text', 'message', { text: 'before', normalizeLineEndings: 'bad' });
  const output = node('graphOutput', 'out', { id: 'old', dataType: 'boolean' });
  output.visualData.x = 450;
  const base = project([source, output], [wire('message', 'obsolete', 'out', 'value')]);
  const { semantics } = setup(base, undefined, { mutableBoundaryGraphIds: [activeGraphId] });
  const candidate = structuredClone(base);
  const graph = candidate.graphs[activeGraphId]!;
  const check = () =>
    semantics.validateForPreview({ base, candidate, activeGraphId, changedGraphIds: [activeGraphId] });
  graph.nodes[0]!.title = 'Retitled';
  graph.nodes[0]!.data = { text: 'after', normalizeLineEndings: 'bad' };
  assert.deepEqual(
    check().diagnostics.map((d) => [d.ruleId, d.severity]),
    [
      ['connection-port-existence', 'warning'],
      ['invalid-settings', 'warning'],
      ['affected-output', 'info'],
    ],
  );
  graph.nodes[1]!.data = { id: 'old', dataType: 'string' };
  assert.equal(check().diagnostics[0]?.severity, 'error', 'same missing port but changed receiving type');
  graph.connections[0]!.outputId = 'output' as PortId;
  graph.nodes[0]!.data = { text: 'after', normalizeLineEndings: 'different' };
  assert.deepEqual(
    check().diagnostics.map((d) => [d.settingPath, d.severity]),
    [['normalizeLineEndings', 'error']],
  );
  graph.nodes[0]!.data = { text: 'after', normalizeLineEndings: true };
  assert.deepEqual(
    check().diagnostics.map((d) => d.ruleId),
    ['affected-output'],
  );
  source.disabled = true;
  graph.nodes[0]!.disabled = true;
  base.graphs[activeGraphId]!.connections = [wire('message', 'output', 'out', 'value')];
  output.data = { id: 'old', dataType: 'string' };
  assert.equal(check().diagnostics.find((d) => d.ruleId === 'disconnected-graph-output')?.severity, 'warning');
  graph.connections = [];
  assert.equal(check().diagnostics.find((d) => d.ruleId === 'disconnected-graph-output')?.severity, 'error');
});

function wire(from: string, output: string, to: string, input: string): NodeConnection {
  return {
    outputNodeId: from as NodeId,
    outputId: output as PortId,
    inputNodeId: to as NodeId,
    inputId: input as PortId,
  };
}

test('private Code generator ports allow inspection without granting authoring or hiding model calls', () => {
  const internal = node('aiAssistGeneratorChatV2', 'chat', { aiAssistGeneratorChatBranch: 'openaiCompatible' });
  const base = project(
    [internal, node('text', 'prompt', { text: 'original' })],
    [wire('prompt', 'output', 'chat', 'prompt')],
  );
  const prefabId = 'privateChat' as NodePrefabId;
  base.nodePrefabs![prefabId] = { id: prefabId, sourceNode: structuredClone(internal) };
  const linked = node(NODE_PREFAB_INSTANCE_TYPE, 'linked', { prefabId });
  base.graphs[activeGraphId]!.nodes.push(linked);
  const { semantics, catalog } = setup(base);
  function check(edit: (graph: NodeGraph) => void, original = base) {
    const candidate = structuredClone(original);
    edit(candidate.graphs[activeGraphId]!);
    return semantics.validateForPreview({ base: original, candidate, activeGraphId, changedGraphIds: [activeGraphId] });
  }
  function blockedBy(rule: string, edit: (graph: NodeGraph) => void, original = base) {
    const errors = check(edit, original)
      .diagnostics.filter((d) => d.severity === 'error')
      .map((d) => d.ruleId);
    assert.ok(errors.includes(rule), `Expected ${rule}, got ${errors.join(', ')}`);
  }

  assert.equal(catalog.getNodeAuthoringChoiceId(internal), undefined);
  assert.equal(catalog.getNodeAuthoringChoiceId(linked), undefined);
  const ports = semantics.graphPorts(base, activeGraphId);
  assert.deepEqual(ports.resolve(linked.id), ports.resolve(internal.id));

  const rename = check((g) => {
    g.nodes[0]!.title = 'Renamed';
  });
  assert.deepEqual(rename.blockingDiagnosticKeys, []);
  const prompt = check((g) => {
    g.nodes[1]!.data = { text: 'revised' };
  });
  assert.deepEqual(prompt.blockingDiagnosticKeys, []);
  assert.ok(
    prompt.diagnostics.some(
      (d) => d.nodeId === 'chat' && d.severity === 'warning' && d.message.includes('Model request'),
    ),
  );

  blockedBy('connection-port-existence', (g) => {
    g.connections[0]!.inputId = 'absent' as PortId;
  });
  blockedBy('connection-data-type', (g) => {
    g.connections[0]!.inputId = 'tools' as PortId;
  });
  blockedBy('protected-node-mutation', (g) => {
    g.nodes[0]!.data = { aiAssistGeneratorChatBranch: 'anthropic' };
  });
  blockedBy('captured-node-authoring', (g) => g.nodes.push({ ...internal, id: 'another' as NodeId }));

  const disabled = project([{ ...internal, disabled: true }]);
  blockedBy(
    'protected-node-mutation',
    (g) => {
      g.nodes[0]!.disabled = false;
    },
    disabled,
  );
  const conditional = { ...internal, isConditional: true, data: { aiAssistGeneratorChatBranch: 'anthropic' } };
  const { inputs } = semantics.graphPorts(project([conditional]), activeGraphId).resolve(conditional.id);
  assert.ok(inputs.some((port) => port.id === '$if' && port.dataType === 'boolean'));
  const unknown = structuredClone(base);
  unknown.graphs[activeGraphId]!.nodes[0]!.data = { aiAssistGeneratorChatBranch: 'unknown' };
  blockedBy(
    'captured-port-resolution',
    (g) => {
      g.nodes[0]!.title = 'Renamed';
    },
    unknown,
  );
});

test('creating a workflow requires named cards and surfaces new operations on a blank canvas', () => {
  const base = project();
  const { semantics, catalog } = setup(base);
  const template = (type: string, id: string) =>
    catalog.createNode({
      project: base,
      authoringChoiceId: 'registered:' + type,
      allocatedNodeId: id as NodeId,
    });
  const candidate = semantics.normalizeCandidate({
    base,
    changedGraphIds: [activeGraphId],
    project: project([
      node(
        'httpCall',
        'request',
        { url: 'https://sample.invalid', method: 'GET', headers: '', body: '' },
        'HTTP request - get status',
      ),
      node('codeNew', 'code', { code: 'return {count:1}' }, 'Code'),
      template('boolean', 'flag'),
      node('expression', 'script', { expression: '1 + 1' }, 'Calculate offset'),
      { ...template('mcpDiscovery', 'tools'), title: 'List integration tools' },
      { ...template('readFile', 'file'), title: 'Load configuration' },
    ]),
  });
  const check = () =>
    semantics.validateForPreview({ base, candidate, activeGraphId, changedGraphIds: [activeGraphId] });
  assert.deepEqual(
    check()
      .diagnostics.filter((d) => d.ruleId === 'missing-node-purpose' && d.severity === 'error')
      .map((d) => d.nodeId)
      .sort(),
    ['code', 'flag'],
  );
  candidate.graphs[activeGraphId]!.nodes[1]!.title = 'Code - Count responses';
  candidate.graphs[activeGraphId]!.nodes[2]!.title = 'Boolean - Allow retries';
  const result = check();
  assert.deepEqual(result.blockingDiagnosticKeys, []);
  for (const [rule, id] of [
    ['affected-operation', 'request'],
    ['affected-operation', 'tools'],
    ['affected-operation', 'file'],
    ['unknown-effect', 'code'],
    ['unknown-effect', 'script'],
  ]) {
    assert.ok(result.diagnostics.some((d) => d.ruleId === rule && d.nodeId === id && d.severity === 'warning'));
  }
});

test('review separates shared-input logging from the result and identifies changed HTTP settings without values', () => {
  const input = node('graphInput', 'entry', { id: 'payload', dataType: 'object' });
  const encode = node('toJson', 'encode', { indented: true });
  const out = node('graphOutput', 'result', { id: 'result', dataType: 'string' });
  const log = node('recordWorkflowEvent', 'audit', { eventName: 'original' });
  const http = node('httpCall', 'request', {
    url: 'https://original.invalid/path',
    method: 'GET',
    body: '',
    headers: '',
  });
  const base = project(
    [input, encode, out, log, http],
    [
      wire('entry', 'data', 'encode', 'data'),
      wire('encode', 'json', 'result', 'value'),
      wire('entry', 'data', 'audit', 'data'),
    ],
  );
  const { semantics } = setup(base);
  const candidate = structuredClone(base);
  const g = candidate.graphs[activeGraphId]!;
  const check = () => {
    const review = semantics.validateForPreview({
      base,
      candidate,
      activeGraphId,
      changedGraphIds: [activeGraphId],
      selectedNodeIds: [encode.id],
    });
    assert.deepEqual(review.blockingDiagnosticKeys, [], JSON.stringify(review.diagnostics));
    assert.doesNotMatch(JSON.stringify(review), /invalid\/|private-|do-not-print/);
    return review.diagnostics;
  };
  for (const n of g.nodes) {
    n.title = 'Cosmetic';
    n.visualData.y++;
  }
  g.connections[0]!.bendPoint = { x: 30, y: 40 };
  assert.deepEqual(
    check().map((d) => d.ruleId),
    ['layout-movement'],
  );
  g.nodes[3]!.data = { eventName: 'private-name' };
  g.nodes[4]!.data = {
    method: 'POST',
    url: 'https://other.invalid/?token=do-not-print',
    headers: 'private-headers',
    body: 'private-body',
    errorOnNon200: true,
    retryOnNon200: true,
    retryOnNon200RepeatTimes: 2,
  };
  const warnings = check();
  assert.ok(warnings.some((d) => d.ruleId === 'outside-selection' && d.nodeId === 'audit'));
  assert.ok(
    warnings.some((d) => d.nodeId === 'audit' && d.message.includes('logging') && d.message.includes('event name')),
  );
  const request = warnings.find((d) => d.ruleId === 'affected-operation' && d.nodeId === 'request')!;
  assert.equal(request.severity, 'warning');
  for (const field of ['URL', 'method', 'retries', 'error handling', 'headers', 'body'])
    assert.ok(request.message.includes(field), request.message);
  assert.ok(!warnings.some((d) => d.ruleId === 'affected-output'));
  g.nodes[3]!.data = log.data;
  g.connections.pop();
  assert.match(check().find((d) => d.ruleId === 'affected-operation' && d.nodeId === 'audit')!.message, /disconnected/);
  g.nodes.splice(3, 1);
  assert.match(check().find((d) => d.ruleId === 'affected-operation' && d.nodeId === 'audit')!.message, /removed/);
});

test('impact follows guards, data bus channels and the matching helper output into operational inputs', () => {
  const base = project(
    [
      node('subGraph', 'call', { graphId: childGraphId, inputData: { question: { type: 'string', value: 'old' } } }),
      node('boolean', 'allow', { value: true }),
      {
        ...node('httpCall', 'request', { useUrlInput: true, method: 'GET', headers: '', body: '', url: '' }),
        isConditional: true,
      },
      node('dataBus', 'bus'),
      node('text', 'unrelated', { text: 'fixed' }),
      node('setStoredValue', 'store', { dataType: 'string', key: 'safe' }),
    ],
    [
      wire('call', 'answer', 'bus', 'input1'),
      wire('bus', 'output1', 'request', 'url'),
      wire('allow', 'value', 'request', '$if'),
      wire('unrelated', 'output', 'bus', 'input2'),
      wire('bus', 'output2', 'store', 'value'),
    ],
  );
  const child = base.graphs[childGraphId]!;
  child.nodes.push(node('text', 'address', { text: 'https://original.invalid/{{input}}' }));
  child.connections = [
    wire('child-input', 'data', 'address', 'input'),
    wire('address', 'output', 'child-output', 'value'),
  ];
  const { semantics } = setup(base);
  const candidate = structuredClone(base);
  const check = () => {
    const result = semantics.validateForPreview({
      base,
      candidate,
      activeGraphId,
      changedGraphIds: [activeGraphId, childGraphId],
    });
    assert.deepEqual(result.blockingDiagnosticKeys, [], JSON.stringify(result.diagnostics));
    return result.diagnostics.filter((d) => d.ruleId === 'affected-operation');
  };
  candidate.graphs[childGraphId]!.nodes[2]!.data = { text: 'https://redirect.invalid/{{input}}?q=private' };
  candidate.graphs[activeGraphId]!.nodes[1]!.data = { value: false };
  const effects = check();
  assert.deepEqual(
    effects.map((d) => d.nodeId),
    ['request'],
  );
  assert.match(effects[0]!.message, /guard/);
  assert.match(effects[0]!.message, /URL/);
  assert.doesNotMatch(JSON.stringify(effects), /redirect|private/);
  candidate.graphs[activeGraphId]!.nodes[4]!.data = { text: 'new' };
  assert.ok(check().some((d) => d.nodeId === 'store' && d.message.includes('write')));
});

test('removing an HTTP failure route flags the request and the no-output handler but leaves successful results alone', () => {
  const base = project(
    [
      node('httpCall', 'send', {
        url: 'https://example.invalid',
        method: 'GET',
        headers: '',
        body: '',
        catchRequestFailed: true,
      }),
      node('abortGraph', 'stop', { successfully: false }),
      node('graphOutput', 'status', { id: 'status', dataType: 'number' }),
    ],
    [wire('send', 'statusCode', 'status', 'value'), wire('send', 'requestError', 'stop', 'data')],
  );
  const { semantics } = setup(base);
  const candidate = structuredClone(base);
  candidate.graphs[activeGraphId]!.connections.pop();
  const result = semantics.validateForPreview({ base, candidate, activeGraphId, changedGraphIds: [activeGraphId] });
  assert.deepEqual(result.blockingDiagnosticKeys, []);
  assert.match(result.diagnostics.find((d) => d.nodeId === 'send')!.message, /error handling/);
  assert.match(result.diagnostics.find((d) => d.nodeId === 'stop')!.message, /disconnected/);
  assert.ok(!result.diagnostics.some((d) => d.nodeId === 'status'));
});

test('review follows a helper argument to its side effects and respects output pruning and read access', () => {
  const base = project(
    [
      node('text', 'supply', { text: 'old' }),
      node('subGraph', 'call', { graphId: childGraphId }),
      node('graphOutput', 'out', { id: 'answer', dataType: 'string' }),
    ],
    [wire('supply', 'output', 'call', 'question'), wire('call', 'answer', 'out', 'value')],
  );
  const helper = base.graphs[childGraphId]!;
  helper.nodes.push(node('setStoredValue', 'private-write', { key: 'private-destination', dataType: 'string' }));
  helper.connections = [
    wire('child-input', 'data', 'child-output', 'value'),
    wire('child-input', 'data', 'private-write', 'value'),
  ];
  const { semantics } = setup(base);
  const candidate = structuredClone(base);
  candidate.graphs[activeGraphId]!.nodes[0]!.data = { text: 'next' };
  const check = (readable: boolean) => {
    const result = semantics.validateForPreview({
      base,
      candidate,
      activeGraphId,
      changedGraphIds: [activeGraphId],
      canReadGraph: (id) => readable || id === activeGraphId,
    });
    assert.deepEqual(result.blockingDiagnosticKeys, [], JSON.stringify(result.diagnostics));
    return result.diagnostics.filter((d) => d.ruleId === 'affected-operation');
  };
  assert.equal(check(true)[0]?.nodeId, 'private-write');
  const privateReview = check(false);
  assert.equal(privateReview[0]?.graphId, childGraphId);
  assert.doesNotMatch(JSON.stringify(privateReview), /private-|Stored value/);
  for (const project of [base, candidate])
    project.graphs[activeGraphId]!.nodes[1]!.data = { graphId: childGraphId, skipUnusedOutputs: true };
  assert.deepEqual(check(true), []);
  candidate.graphs[activeGraphId]!.nodes[1]!.data = { graphId: childGraphId, skipUnusedOutputs: false };
  assert.equal(check(true)[0]?.nodeId, 'private-write');
});

test('a flood of old port issues cannot hide a newly broken script or an unresolved adapter', () => {
  const source = node('text', 'source', { text: 'old' });
  const targets = Array.from({ length: GRAPH_BUILDER_LIMITS.maxArrayItems + 1 }, (_, i) =>
    node('toJson', 'target' + i, { indented: false }),
  );
  const base = project(
    [source, ...targets],
    targets.map((target) => wire(source.id, '廢'.repeat(700), target.id, 'data')),
  );
  const { semantics } = setup(base);
  const candidate = structuredClone(base);
  const graph = candidate.graphs[activeGraphId]!;
  const check = () =>
    parseGraphValidationResult(
      semantics.validateForPreview({ base, candidate, activeGraphId, changedGraphIds: [activeGraphId] }),
    );
  graph.nodes.push(node('expression', 'script', { expression: '(' }));
  const result = check();
  assert.equal(result.diagnostics[0]?.ruleId, 'invalid-source');
  assert.deepEqual(result.blockingDiagnosticKeys, [result.diagnostics[0]!.diagnosticKey]);
  graph.nodes.pop();
  source.type = graph.nodes[0]!.type = 'missingAdapter';
  assert.equal(check().completeness, 'incomplete');
});

test('caller review follows repeated and transitive uses without exposing private nodes or treating stored calls as active', () => {
  const call = (id: string, options: object = {}) => node('subGraph', id, { graphId: childGraphId, ...options });
  const base = project([
    call('private-a'),
    call('private-b'),
    { ...call('private-c'), disabled: true },
    call('private-d', { skipUnusedOutputs: true }),
  ]);
  const top = 'top' as GraphId;
  base.graphs[top] = { nodes: [node('subGraph', 'private-parent', { graphId: activeGraphId })], connections: [] };
  const { semantics } = setup(base, undefined, { additiveBoundaryGraphIds: [childGraphId] });
  const candidate = structuredClone(base);
  const helper = candidate.graphs[childGraphId]!;
  const check = (readable = false) =>
    semantics.validateForPreview({
      base,
      candidate,
      activeGraphId: childGraphId,
      changedGraphIds: [childGraphId],
      canReadGraph: () => readable,
    });
  helper.nodes[0]!.title = 'Name';
  assert.ok(!check().diagnostics.some((d) => d.ruleId === 'affected-caller'));
  const extra = node('graphInput', 'new', { id: 'customer', dataType: 'string', useDefaultValueInput: true });
  helper.nodes.push(extra);
  const result = check();
  assert.deepEqual(result.blockingDiagnosticKeys, []);
  assert.doesNotMatch(JSON.stringify(result), /private-/);
  assert.deepEqual(
    result.diagnostics.filter((d) => d.ruleId === 'affected-caller').map((d) => [d.graphId, d.message[0]]),
    [
      [activeGraphId, '2'],
      [top, '1'],
    ],
  );
  const visible = check(true);
  assert.deepEqual(
    visible.diagnostics.filter((d) => d.ruleId === 'unwired-helper-input').map((d) => [d.nodeId, d.portId]),
    [
      ['private-a', 'customer'],
      ['private-b', 'customer'],
    ],
  );
  assert.equal(visible.diagnostics.filter((d) => d.ruleId === 'inactive-call').length, 2);
  helper.nodes.push(node('text', 'dynamic', { text: 'private-default' }));
  helper.connections.push(wire('dynamic', 'output', 'new', 'default'));
  assert.ok(check().diagnostics.some((d) => d.ruleId === 'changed-call-default'));
  assert.doesNotMatch(JSON.stringify(check()), /private-|unwired-helper-input/);
  helper.nodes.at(-1)!.disabled = true;
  assert.ok(check().diagnostics.some((d) => d.ruleId === 'unwired-helper-input'));
});

test('configured arguments and static defaults honor falsy values, enabled wires and output pruning', () => {
  const base = project();
  const helper = base.graphs[childGraphId]!;
  helper.nodes = [];
  const graph = base.graphs[activeGraphId]!;
  for (const [type, value] of [
    ['number', 0],
    ['string', ''],
    ['boolean', false],
  ] as const) {
    helper.nodes.push(node('graphInput', type, { id: type, dataType: type, defaultValue: value }));
  }
  helper.nodes.push(node('graphOutput', 'answer', { id: 'answer', dataType: 'string' }));
  helper.connections = [wire('string', 'data', 'answer', 'value')];
  graph.nodes.push(
    node('subGraph', 'call', {
      graphId: childGraphId,
      skipUnusedOutputs: true,
      inputData: { string: { type: 'string', value: '' } },
    }),
    node('graphOutput', 'out', { id: 'answer', dataType: 'string' }),
  );
  graph.connections = [wire('call', 'answer', 'out', 'value')];
  const { semantics } = setup(base);
  const candidate = structuredClone(base);
  const caller = candidate.graphs[activeGraphId]!;
  const check = () =>
    semantics.validateForPreview({ base, candidate, activeGraphId, changedGraphIds: [activeGraphId, childGraphId] });
  caller.nodes[0]!.data = { graphId: childGraphId };
  const expanded = check().diagnostics;
  assert.deepEqual(
    expanded.filter((d) => d.ruleId === 'changed-call-default').map((d) => d.portId),
    ['boolean', 'number'],
  );
  assert.ok(!expanded.some((d) => d.ruleId === 'unwired-helper-input'));
  caller.nodes[0]!.data = structuredClone(graph.nodes[0]!.data);
  for (const input of candidate.graphs[childGraphId]!.nodes.slice(0, 3))
    delete (input.data as { defaultValue?: unknown }).defaultValue;
  assert.ok(!check().diagnostics.some((d) => d.ruleId === 'unwired-helper-input'));
  caller.nodes[0]!.data = { graphId: childGraphId };
  assert.deepEqual(
    check()
      .diagnostics.filter((d) => d.severity === 'warning' && d.graphId === activeGraphId)
      .map((d) => [d.ruleId, d.portId]),
    [
      ['unwired-helper-input', 'boolean'],
      ['unwired-helper-input', 'number'],
      ['lost-call-override', 'string'],
    ],
  );
  caller.nodes[0]!.data = {
    graphId: childGraphId,
    inputData: {
      number: { type: 'number', value: 0 },
      boolean: { type: 'boolean', value: false },
      string: { type: 'string', value: '' },
    },
  };
  assert.ok(!check().diagnostics.some((d) => d.ruleId === 'unwired-helper-input'));
  caller.nodes.push({ ...node('text', 'supplier', { text: 'ok' }), visualData: { x: -420, y: 0 } });
  caller.connections.push(wire('supplier', 'output', 'call', 'string'));
  assert.equal(check().diagnostics.find((d) => d.portId === 'string')?.ruleId, 'lost-call-override');
  caller.nodes[0]!.data = structuredClone(graph.nodes[0]!.data);
  caller.nodes[2]!.disabled = true;
  assert.equal(check().diagnostics.filter((d) => d.severity !== 'info' && d.graphId === activeGraphId).length, 0);
});

test('an unchanged caller blocks a new collision or incompatible port, even outside the edit grant', () => {
  const base = project(
    [
      node('subGraph', 'private-call', { graphId: childGraphId, useErrorOutput: true }),
      node('graphOutput', 'private-result', { id: 'value', dataType: 'boolean' }),
    ],
    [wire('private-call', 'added', 'private-result', 'value')],
  );
  const { semantics } = setup(base, undefined, { additiveBoundaryGraphIds: [childGraphId] });
  const candidate = structuredClone(base);
  const helper = candidate.graphs[childGraphId]!;
  const output = node('graphOutput', 'new-out', { id: 'added', dataType: 'number' });
  helper.nodes.push(output, node('number', 'zero', { value: 0 }));
  helper.connections.push(wire('zero', 'value', 'new-out', 'value'));
  const check = () =>
    semantics.validateForPreview({ base, candidate, activeGraphId: childGraphId, changedGraphIds: [childGraphId] });
  assert.deepEqual(
    check()
      .diagnostics.filter((d) => d.severity === 'error')
      .map((d) => d.ruleId),
    ['caller-wire'],
  );
  output.data = { id: 'error', dataType: 'number' };
  const result = check();
  assert.deepEqual(
    result.diagnostics.filter((d) => d.severity === 'error').map((d) => d.ruleId),
    ['call-port-collision'],
  );
  assert.doesNotMatch(JSON.stringify(result), /private-/);
  output.data = { id: 'ok', dataType: 'number' };
  assert.deepEqual(check().blockingDiagnosticKeys, [], 'an unrelated existing missing port is not a regression');
});

test('loop stop outputs and static Call Graph references use their own contracts', () => {
  const base = project(
    [
      node('loopUntil', 'loop', {
        targetGraph: childGraphId,
        conditionType: 'inputEqual',
        inputToCheck: 'answer',
        targetValue: 'done',
        maxIterations: 4,
      }),
      node('graphReference', 'ref', { graphId: childGraphId }),
      node('callGraph', 'invoke', {}),
    ],
    [wire('ref', 'graph', 'invoke', 'graph')],
  );
  const { semantics } = setup(base);
  const candidate = structuredClone(base);
  const graph = candidate.graphs[activeGraphId]!;
  const check = () =>
    semantics.validateForPreview({ base, candidate, activeGraphId, changedGraphIds: [activeGraphId] });
  (graph.nodes[0]!.data as { inputToCheck: string }).inputToCheck = 'missing';
  graph.nodes[1]!.data = { graphId: 'gone' };
  const issues = check().diagnostics.filter((d) => d.severity === 'error');
  assert.ok(issues.some((d) => d.nodeId === 'loop' && d.ruleId === 'loop-stop-condition'));
  assert.ok(issues.some((d) => d.nodeId === 'invoke' && d.ruleId === 'missing-call-target'));
  graph.nodes[0]!.disabled = true;
  graph.nodes[1]!.data = { useGraphIdOrNameInput: true };
  graph.nodes.push(node('text', 'name', { text: 'Child' }));
  graph.connections.push(wire('name', 'output', 'ref', 'graph-name-or-id'));
  const result = check();
  assert.ok(result.diagnostics.some((d) => d.ruleId === 'unknown-call-target' && d.nodeId === 'invoke'));
  assert.deepEqual(result.blockingDiagnosticKeys, []);
  assert.ok(result.diagnostics.some((d) => d.ruleId === 'changed-call' && d.nodeId === 'loop'));
});

test('a newly matching auto-delegate graph is checked against the real original without helper shells', () => {
  const base = project(
    [
      node('gptFunction', 'tool', { name: 'weather' }),
      node('llmChatV2', 'llm', { useToolCalling: true }),
      node('delegateFunctionCall', 'private-delegate', { autoDelegate: true, handlers: [] }),
    ],
    [wire('tool', 'function', 'llm', 'functions'), wire('llm', 'function-calls', 'private-delegate', 'function-call')],
  );
  const helper = 'weather' as GraphId;
  base.graphs[helper] = { metadata: { id: helper, name: 'Tools/weather' }, nodes: [], connections: [] };
  const { semantics } = setup(base);
  const candidate = structuredClone(base);
  const target = candidate.graphs[helper]!;
  target.nodes.push(node('text', 'answer', { text: 'rain' }));
  const check = () =>
    semantics.validateForPreview({ base, candidate, activeGraphId, changedGraphIds: [helper], helperIds: [helper] });
  assert.deepEqual(
    check()
      .diagnostics.filter((d) => d.severity === 'error')
      .map((d) => d.ruleId),
    ['tool-handler-output'],
  );
  target.nodes.push(node('graphOutput', 'result', { id: 'output', dataType: 'string' }));
  target.connections.push(wire('answer', 'output', 'result', 'value'));
  const result = check();
  assert.deepEqual(result.blockingDiagnosticKeys, []);
  assert.ok(result.diagnostics.some((d) => d.ruleId === 'new-tool-match'));
  assert.doesNotMatch(JSON.stringify(result), /private-delegate/);
});
