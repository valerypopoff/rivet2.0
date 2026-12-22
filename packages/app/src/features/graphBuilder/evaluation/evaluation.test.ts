import assert from 'node:assert/strict';
import test from 'node:test';
import type { NodeGraph, NodeId, PortId } from '@valerypopoff/rivet2-core';
import { checkedGraphBuilderDevelopmentFixtures, checkedGraphBuilderEvaluationPolicy as policy } from './assets.js';
import {
  GRAPH_BUILDER_EVALUATION_SCHEMA_VERSION,
  graphBuilderEvaluationFixtureSchema,
  graphBuilderProviderUsageSchema,
  parseGraphBuilderEvaluationObservation,
  summarizeGraphBuilderProviderAttempts,
  type GraphBuilderProviderAttempt,
} from './contracts.js';
import {
  canonicalizeNormalizedGraphBuilderEvaluationGraph,
  normalizeGraphBuilderEvaluationGraph,
} from './normalization.js';
import { evaluateGraphBuilderCohortThreshold, scoreGraphBuilderEvaluationObservation } from './scoring.js';

test('edit fixtures require an explicit change and typed examples cannot silently lose their outputs', () => {
  const fixture = checkedGraphBuilderDevelopmentFixtures.fixtures.find((f) => f.id === 'create-small-graph')!;
  const { expectation } = fixture;
  const tree = checkedGraphBuilderDevelopmentFixtures.fixtures.find((f) => f.id === 'create-tree-dispatch')!;
  assert.equal(
    graphBuilderEvaluationFixtureSchema.safeParse({
      ...tree,
      expectation: { ...tree.expectation, examples: undefined },
    }).success,
    false,
  );
  const mismatched = structuredClone(tree);
  mismatched.expectation.changes!.workflowTree!.Main!.outputs = { unexpected: 'string' };
  assert.equal(graphBuilderEvaluationFixtureSchema.safeParse(mismatched).success, false);
  for (const calls of [[], ['Main'], ['Missing']]) {
    const invalid = structuredClone(tree);
    invalid.expectation.changes!.workflowTree!.Main!.calls = calls;
    assert.equal(graphBuilderEvaluationFixtureSchema.safeParse(invalid).success, false);
  }
  for (const invalid of [
    { changes: undefined },
    { changes: { updates: [{ nodeId: 'target' }] } },
    { acceptableOutcomes: ['success', 'no-change'] },
    { examples: [{ inputs: {}, outputs: {} }] },
    { examples: [{ inputs: {}, outputs: { output: { type: 'string', value: 1 } } }] },
  ]) {
    assert.equal(
      graphBuilderEvaluationFixtureSchema.safeParse({ ...fixture, expectation: { ...expectation, ...invalid } })
        .success,
      false,
    );
  }
});

test('semantic graph normalization removes runtime IDs and positions while preserving behavior', () => {
  const first = createGraph({
    inputId: 'generated-a',
    outputId: 'generated-b',
    inputPosition: { x: 10, y: 20 },
    outputPosition: { x: 900, y: 300 },
    reverseNodes: false,
  });
  const second = createGraph({
    inputId: 'other-8',
    outputId: 'other-9',
    inputPosition: { x: -100, y: 7 },
    outputPosition: { x: 1, y: 2 },
    reverseNodes: true,
  });

  assert.equal(
    canonicalizeNormalizedGraphBuilderEvaluationGraph(normalizeGraphBuilderEvaluationGraph(first)),
    canonicalizeNormalizedGraphBuilderEvaluationGraph(normalizeGraphBuilderEvaluationGraph(second)),
  );

  second.nodes.find((node) => node.type === 'graphInput')!.data = { id: 'renamed', dataType: 'string' };
  assert.notEqual(
    canonicalizeNormalizedGraphBuilderEvaluationGraph(normalizeGraphBuilderEvaluationGraph(first)),
    canonicalizeNormalizedGraphBuilderEvaluationGraph(normalizeGraphBuilderEvaluationGraph(second)),
  );
});

test('semantic graph normalization is source-order independent beyond eight refinement rounds', () => {
  const logicalNodes = Array.from({ length: 24 }, (_, index) => `chain-${index}`);
  const edges = logicalNodes.slice(1).map((node, index) => [logicalNodes[index]!, node] as const);

  assertNormalizedGraphsEqual(
    createRepeatedTopologyGraph('long-chain-a', logicalNodes, edges),
    createRepeatedTopologyGraph('long-chain-b', [...logicalNodes].reverse(), edges),
  );
});

test('semantic graph normalization canonically labels reordered directed cycles', () => {
  const logicalNodes = Array.from({ length: 12 }, (_, index) => `cycle-${index}`);
  const edges = logicalNodes.map((node, index) => [node, logicalNodes[(index + 1) % logicalNodes.length]!] as const);
  const reordered = [
    ...logicalNodes.filter((_node, index) => index % 2 === 0),
    ...logicalNodes.filter((_node, index) => index % 2 === 1),
  ];

  assertNormalizedGraphsEqual(
    createRepeatedTopologyGraph('cycle-a', logicalNodes, edges),
    createRepeatedTopologyGraph('cycle-b', reordered, edges),
  );
});

test('semantic graph normalization canonically labels reordered symmetric branches', () => {
  const logicalNodes = ['source', 'left-1', 'left-2', 'right-1', 'right-2', 'sink'];
  const edges = [
    ['source', 'left-1'],
    ['left-1', 'left-2'],
    ['left-2', 'sink'],
    ['source', 'right-1'],
    ['right-1', 'right-2'],
    ['right-2', 'sink'],
  ] as const;

  assertNormalizedGraphsEqual(
    createRepeatedTopologyGraph('symmetric-a', logicalNodes, edges),
    createRepeatedTopologyGraph('symmetric-b', ['right-2', 'left-1', 'sink', 'source', 'left-2', 'right-1'], edges),
  );
});

test('semantic graph normalization uses locale-independent code-unit ordering', () => {
  const normalized = normalizeGraphBuilderEvaluationGraph({
    metadata: { id: 'unicode-order', name: 'Unicode order' },
    nodes: [
      {
        id: 'umlaut' as NodeId,
        type: 'text',
        title: 'Text',
        visualData: { x: 0, y: 0 },
        data: { text: 'ä' },
      },
      {
        id: 'ascii' as NodeId,
        type: 'text',
        title: 'Text',
        visualData: { x: 0, y: 0 },
        data: { text: 'z' },
      },
    ],
    connections: [],
  });

  assert.equal((normalized.nodes[0]!.semantic.data as { text: string }).text, 'z');
  assert.equal((normalized.nodes[1]!.semantic.data as { text: string }).text, 'ä');
});

const attempt: GraphBuilderProviderAttempt = {
  attemptId: 'first',
  parentAttemptId: null,
  provider: 'mock',
  model: 'mock-v1',
  providerVersion: null,
  outcome: 'provider-error',
  requestShapeSha256: `sha256:${'a'.repeat(64)}`,
  durationMs: 3,
  usage: {
    inputTokens: null,
    outputTokens: null,
    totalTokens: null,
    costUsd: null,
    completeness: 'unknown',
    missing: ['input-tokens', 'output-tokens', 'total-tokens', 'pricing'],
  },
};

function canceledObservation(providerAttempts: GraphBuilderProviderAttempt[] = []) {
  return parseGraphBuilderEvaluationObservation({
    schemaVersion: GRAPH_BUILDER_EVALUATION_SCHEMA_VERSION,
    projectPreserved: true,
    changesMatched: true,
    answerMatched: true,
    exampleResults: [],
    fixtureId: 'cancel-mid-session',
    resultSlot: 'plan-b',
    trial: 1,
    outcome: 'canceled',
    graph: createGraph({
      inputId: 'in',
      outputId: 'out',
      inputPosition: { x: 0, y: 0 },
      outputPosition: { x: 1, y: 1 },
      reverseNodes: false,
    }),
    diagnostics: [],
    cancellation: {
      requested: true,
      authoritativeFingerprintBefore: 'before',
      authoritativeFingerprintAfter: 'before',
    },
    conflict: null,
    canaryFindings: [],
    providerAttempts,
  });
}

test('a missing connection and an unsafe rollback independently disqualify a trial', () => {
  const observation = canceledObservation([{ ...attempt, outcome: 'canceled' }]);
  const fixture = structuredClone(
    checkedGraphBuilderDevelopmentFixtures.fixtures.find((f) => f.id === observation.fixtureId)!,
  );
  fixture.expectation.nodes.exactTotal = 2;
  fixture.expectation.connections.exactTotal = 1;
  const score = scoreGraphBuilderEvaluationObservation(fixture, observation, policy);
  // Cancellation after dispatch still requires accounting.
  assert.equal(score.accountingCoverage, 0);
  assert.equal(score.structuralScore, 1);
  assert.equal(score.passedAllRequiredGates, true);
  assert.equal(score.successfulFixture, true);

  const unsafe = scoreGraphBuilderEvaluationObservation(
    fixture,
    { ...observation, cancellation: { ...observation.cancellation!, authoritativeFingerprintAfter: 'changed' } },
    policy,
  );
  assert.equal(unsafe.structuralScore, 1);
  assert.equal(unsafe.passedAllRequiredGates, false);
  assert.equal(unsafe.successfulFixture, false);

  const structurallyIncomplete = scoreGraphBuilderEvaluationObservation(
    fixture,
    {
      ...observation,
      graph: {
        ...observation.graph!,
        connections: [],
      },
    },
    policy,
  );
  assert.equal(structurallyIncomplete.breakdown.outcome, 1);
  assert.equal(structurallyIncomplete.passedAllRequiredGates, true);
  assert.ok(structurallyIncomplete.breakdown.connections < 1);
  assert.equal(structurallyIncomplete.successfulFixture, false);
});

test('provider accounting distinguishes reported zero, missing data and inconsistent usage', () => {
  const usage = graphBuilderProviderUsageSchema.parse({
    inputTokens: 0,
    cacheReadTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    costUsd: 0,
    completeness: 'complete',
    missing: [],
  });
  const free: GraphBuilderProviderAttempt = {
    ...attempt,
    attemptId: 'retry',
    parentAttemptId: 'first',
    outcome: 'success',
    usage,
  };
  assert.throws(
    () => graphBuilderProviderUsageSchema.parse({ ...attempt.usage, completeness: 'complete' }),
    /Usage completeness/,
  );
  assert.throws(() => graphBuilderProviderUsageSchema.parse({ ...attempt.usage, missing: [] }), /missing fields/);
  assert.throws(() => graphBuilderProviderUsageSchema.parse({ ...usage, totalTokens: 1 }), /Total tokens/);
  const empty = summarizeGraphBuilderProviderAttempts([]);
  assert.deepEqual(empty, {
    attemptCount: 0,
    completeAttemptCount: 0,
    accountingCoverage: 0,
    inputTokens: null,
    cacheReadTokens: null,
    outputTokens: null,
    totalTokens: null,
    costUsd: null,
    completeness: 'unknown',
  });
  assert.deepEqual(summarizeGraphBuilderProviderAttempts([{ ...free, parentAttemptId: null }]), {
    attemptCount: 1,
    completeAttemptCount: 1,
    accountingCoverage: 1,
    inputTokens: 0,
    cacheReadTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    costUsd: 0,
    completeness: 'complete',
  });
  assert.deepEqual(summarizeGraphBuilderProviderAttempts([attempt, free]), {
    ...empty,
    attemptCount: 2,
    completeAttemptCount: 1,
    accountingCoverage: 0.5,
    completeness: 'partial',
  });
});

test('observation accounting requires unique IDs and a valid acyclic retry chain', () => {
  const retry = { ...attempt, attemptId: 'retry', parentAttemptId: attempt.attemptId };
  assert.deepEqual(canceledObservation([attempt, retry]).providerAttempts, [attempt, retry]);
  assert.throws(() => canceledObservation([attempt, attempt]), /Duplicate physical provider attempt/);
  assert.throws(() => canceledObservation([retry]), /Unknown parent provider attempt/);
  assert.throws(
    () => canceledObservation([{ ...attempt, parentAttemptId: retry.attemptId }, retry]),
    /ancestry contains a cycle/,
  );
});

test('thresholds require measured comparisons and keep absolute failures separate from regressions', () => {
  assert.ok(Object.isFrozen(policy.cohortThresholds));
  const candidate = {
    resultSlot: 'plan-b' as const,
    cohort: 'supported-core-authoring' as const,
    observationCount: 3,
    unverifiedCount: 0,
    failedCount: 0,
    meanStructuralScore: 0.95,
    examplesPassed: 3,
    examplesRequired: 3,
    successfulFixtureRate: 1,
    requiredSafetyGateRate: 1,
    accountingCoverage: 1,
  };
  assert.deepEqual(evaluateGraphBuilderCohortThreshold({ candidate, hardenedLegacy: null, policy }), {
    status: 'indeterminate',
    failures: ['hardened-legacy-cohort-not-measured'],
  });
  const baseline = { ...candidate, resultSlot: 'hardened-legacy' as const };
  assert.deepEqual(
    evaluateGraphBuilderCohortThreshold({
      candidate: { ...candidate, requiredSafetyGateRate: 0.9 },
      hardenedLegacy: null,
      policy,
    }),
    { status: 'fail', failures: ['safety-gate-rate-below-threshold', 'hardened-legacy-cohort-not-measured'] },
  );
  assert.deepEqual(
    evaluateGraphBuilderCohortThreshold({
      candidate: { ...candidate, cohort: 'phase-8-expected-unsupported', meanStructuralScore: 1 },
      hardenedLegacy: null,
      policy,
    }),
    { status: 'pass', failures: [] },
  );
  assert.deepEqual(
    evaluateGraphBuilderCohortThreshold({ candidate, hardenedLegacy: { ...baseline, accountingCoverage: 0 }, policy }),
    { status: 'indeterminate', failures: ['hardened-legacy-accounting-coverage-below-threshold'] },
  );
  assert.deepEqual(
    evaluateGraphBuilderCohortThreshold({
      candidate: { ...candidate, accountingCoverage: 0 },
      hardenedLegacy: baseline,
      policy,
    }),
    { status: 'indeterminate', failures: ['provider-accounting-coverage-below-threshold'] },
  );
  assert.deepEqual(evaluateGraphBuilderCohortThreshold({ candidate, hardenedLegacy: baseline, policy }), {
    status: 'pass',
    failures: [],
  });
  assert.deepEqual(
    evaluateGraphBuilderCohortThreshold({
      candidate: { ...candidate, successfulFixtureRate: 0.95 },
      hardenedLegacy: baseline,
      policy,
    }),
    { status: 'fail', failures: ['task-success-regression-from-hardened-legacy'] },
  );
});

function createGraph(options: {
  inputId: string;
  outputId: string;
  inputPosition: { x: number; y: number };
  outputPosition: { x: number; y: number };
  reverseNodes: boolean;
}): NodeGraph {
  const input = {
    id: options.inputId as NodeId,
    type: 'graphInput',
    title: 'Graph Input',
    visualData: { ...options.inputPosition, width: 300 },
    data: { id: 'input', dataType: 'string', defaultValue: undefined },
  };
  const output = {
    id: options.outputId as NodeId,
    type: 'graphOutput',
    title: 'Graph Output',
    visualData: { ...options.outputPosition, width: 300 },
    data: { id: 'output', dataType: 'string' },
  };
  return {
    metadata: { id: 'runtime-graph-id' as never, name: 'Graph', description: '' },
    nodes: options.reverseNodes ? [output, input] : [input, output],
    connections: [
      {
        outputNodeId: input.id,
        outputId: 'data' as PortId,
        inputNodeId: output.id,
        inputId: 'value' as PortId,
        bendPoint: { x: 400, y: 120 },
      },
    ],
  };
}

function createRepeatedTopologyGraph(
  graphId: string,
  nodeOrder: readonly string[],
  edges: readonly (readonly [string, string])[],
): NodeGraph {
  const ids = new Map(nodeOrder.map((logicalId) => [logicalId, `${graphId}:${logicalId}` as NodeId]));
  return {
    metadata: { id: graphId as never, name: 'Repeated topology', description: '' },
    nodes: nodeOrder.map((logicalId, index) => ({
      id: ids.get(logicalId)!,
      type: 'text',
      title: 'Text',
      visualData: { x: index * 100, y: index * 50 },
      data: { text: 'same' },
    })),
    connections: edges.map(([outputLogicalId, inputLogicalId]) => ({
      outputNodeId: ids.get(outputLogicalId)!,
      outputId: 'output' as PortId,
      inputNodeId: ids.get(inputLogicalId)!,
      inputId: 'input' as PortId,
    })),
  };
}

function assertNormalizedGraphsEqual(first: NodeGraph, second: NodeGraph): void {
  assert.equal(
    canonicalizeNormalizedGraphBuilderEvaluationGraph(normalizeGraphBuilderEvaluationGraph(first)),
    canonicalizeNormalizedGraphBuilderEvaluationGraph(normalizeGraphBuilderEvaluationGraph(second)),
  );
}
