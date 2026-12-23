import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createBuiltInRegistry,
  type GraphId,
  type NodeGraph,
  type NodeId,
  type PortId,
} from '@valerypopoff/rivet2-core';
import type { EvaluationSuite, EvaluationDataset } from '@valerypopoff/rivet2-evaluations';
import { parseGraphDiagnostic } from './graphBuilderDomain.js';
import { checkedGraphBuilderEditingFixtures } from './evaluation/assets.js';
import { referenceEdit } from './evaluation/editingReplay.js';
import { materializeGraphBuilderEvaluationFixture } from './evaluation/syntheticProjects.js';
import { createEmptyEvaluationLibrary } from '@valerypopoff/rivet2-evaluations';
import {
  bindEvaluationCases,
  evaluationCaseGroups,
  captureEvaluationCases,
  relatedCaseGraphs,
  snapshotEvaluationExamples,
} from './evaluationCases.js';
import { createEvaluationVerifier } from './exampleVerification.js';

function shipping() {
  const fixture = checkedGraphBuilderEditingFixtures.fixtures.find((f) => f.id === 'edit-premium')!;
  const { project, activeGraphId: id } = materializeGraphBuilderEvaluationFixture(fixture);
  const original = project.graphs[id]!;
  referenceEdit(fixture.id, original, 0);
  const draft = structuredClone(project);
  const candidate = draft.graphs[id]!;
  Object.assign(candidate.nodes.find((node) => node.id === 'threshold')!.data as object, { value: 75 });
  const suite: EvaluationSuite = {
    id: 'suite',
    name: 'Eligibility',
    targetGraphId: id,
    datasetId: 'orders',
    inputBindings: ['amount', 'premium', 'allowed'].map((graphInputId) => ({
      graphInputId,
      datasetFieldId: 'field-' + graphInputId,
    })),
    assertions: [
      {
        id: 'exact',
        name: 'Free shipping',
        operator: 'equals',
        outputPath: '$["free"]',
        expected: { kind: 'dataset-field', fieldId: 'expected' },
      },
    ],
    evaluators: [],
  };
  const dataset: EvaluationDataset = {
    id: 'orders',
    name: 'Orders',
    fields: [
      ...suite.inputBindings.map(({ graphInputId, datasetFieldId }) => ({
        id: datasetFieldId,
        name: graphInputId,
        role: 'input' as const,
        dataType: graphInputId === 'amount' ? 'number' : 'boolean',
      })),
      { id: 'expected', name: 'Expected', role: 'expected', dataType: 'boolean' },
    ],
    cases: [40, 49, 50, 60, 74, 75, 100, 20].map((amount, i) => ({
      id: String(i),
      name: 'Order ' + i,
      values: {
        'field-amount': amount,
        'field-premium': i === 7,
        'field-allowed': true,
        expected: i === 7 || amount >= 75,
      },
    })),
  };
  return { project, original, id, draft, candidate, suite, dataset };
}

test('only enabled cases with explicit typed bindings and whole-output expectations are selectable', () => {
  const { original, suite, dataset } = shipping();
  const bind = () => bindEvaluationCases(original, suite, dataset);
  const exact = suite.assertions[0]!;
  suite.assertions = [
    { ...exact, required: false },
    { ...exact, outputPath: '$.free.value' },
    { ...exact, operator: 'not-equals' },
  ];
  assert.equal(bind().cases.length, 0);
  suite.assertions.push({ ...exact, expected: { kind: 'literal', value: false } });
  dataset.cases[0]!.enabled = false;
  dataset.cases[1]!.values['field-amount'] = '49';
  delete dataset.cases[2]!.values['field-premium'];
  const available = bind();
  assert.deepEqual(
    available.cases.map((c) => c.name),
    dataset.cases.slice(3).map((row) => row.name),
  );
  assert.equal(available.cases[0]!.example.outputs.free!.value, false);
  assert.match(available.notes.join(' '), /Skipped other checks.*Skipped 2/);
  assert.deepEqual(available.protectedOutputs, ['audit']);
  suite.inputBindings.push(suite.inputBindings[0]!);
  assert.equal(bind().cases.length, 0);
  suite.inputBindings.pop();
  dataset.fields[0]!.role = 'metadata';
  assert.equal(bind().cases.length, 0);
  const sample = { inputs: {}, outputs: { x: { type: 'string', value: 'x'.repeat(9000) } } };
  assert.ok(snapshotEvaluationExamples([sample]));
  assert.equal(snapshotEvaluationExamples([sample, sample]), undefined);
  assert.equal(snapshotEvaluationExamples(Array(9).fill(available.cases[0]!.example)), undefined);
});

test('Generate checks the live selection in click order and freezes it for the session', () => {
  const { project, id, suite, dataset } = shipping();
  const library = createEmptyEvaluationLibrary();
  library.data.suites.push(suite);
  library.datasets.push(dataset);
  const rows = evaluationCaseGroups(project, id, library)[0]!.cases;
  const selected = [rows[3]!, rows[1]!];
  const capture = () => captureEvaluationCases(project, id, library, selected);
  const captured = capture()!;
  assert.deepEqual(
    captured.map((row) => [row.graphId, row.inputs.amount!.value]),
    [
      [id, 60],
      [id, 49],
    ],
  );
  dataset.cases[1]!.enabled = false;
  assert.equal(capture(), undefined);
  dataset.cases[1]!.enabled = true;
  dataset.cases[3]!.values.expected = true;
  assert.equal(capture(), undefined);
  assert.equal(captured[0]!.outputs.free!.value, false);
});

test('a shared helper edit checks selected callers in selection order without expanding scope', async () => {
  const fixture = checkedGraphBuilderEditingFixtures.fixtures.find((f) => f.id === 'edit-shared')!;
  const { project, activeGraphId } = materializeGraphBuilderEvaluationFixture(fixture);
  assert.deepEqual([...relatedCaseGraphs(project, 'main' as GraphId)].sort(), [
    'checkout',
    'helper',
    'main',
    'private',
  ]);
  const draft = structuredClone(project);
  referenceEdit(fixture.id, draft.graphs[activeGraphId]!, 0);
  const rows = ['main', 'checkout', 'main'].map((id, i) => ({
    graphId: id as GraphId,
    inputs: { amount: { type: 'number' as const, value: 65 } },
    outputs: { free: { type: 'boolean' as const, value: i === 1 } },
  }));
  const check = await createEvaluationVerifier(
    project.graphs,
    activeGraphId,
    rows,
  )(draft, new AbortController().signal);
  assert.equal(check.status, 'failed');
  assert.deepEqual(
    check.comparisons!.map((r) => r.draft),
    ['passed', 'output-mismatch', 'passed'],
  );
  assert.equal(check.diagnostics[0]!.graphId, 'checkout');
  assert.match(check.diagnostics[0]!.message, /Example 2/);
});

test('selected cases allow the 50 to 75 change, preserve premium behavior and catch an unrelated output regression', async () => {
  const { project, original, id, draft, candidate, suite, dataset } = shipping();
  const rows = bindEvaluationCases(original, suite, dataset).cases;
  const examples = snapshotEvaluationExamples(rows.map((c) => c.example))!;
  const verify = createEvaluationVerifier(project.graphs, id, examples);
  dataset.cases[0]!.values.expected = true;
  suite.inputBindings.length = 0;
  rows[0]!.example.outputs.free!.value = true;
  const signal = new AbortController().signal;
  const repaired = await verify(draft, signal);
  assert.equal(repaired.status, 'passed');
  assert.equal(repaired.count, 8);
  assert.deepEqual(
    repaired.comparisons?.map((c) => [c.original, c.draft, c.changedOutputs]),
    [false, false, true, true, true, false, false, false].map((changed) => [
      changed ? 'output-mismatch' : 'passed',
      'passed',
      changed ? ['free'] : [],
    ]),
  );
  const wire = candidate.connections.find((w) => w.inputNodeId === 'audit')!;
  wire.outputNodeId = 'threshold' as NodeId;
  wire.outputId = 'value' as PortId;
  const failed = await verify(draft, signal);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.diagnostics.length, 7);
  assert.match(failed.diagnostics[0]!.message, /Preserve.*audit/);
  assert.deepEqual(failed.comparisons?.[2]?.changedOutputs, ['free', 'audit']);
  assert.doesNotMatch(JSON.stringify([failed, repaired]), /field-amount|Order |Eligibility|"actual"|"value":/);
});

test('repair diagnostics stay within the protocol limit after quoting upstream identifiers', async () => {
  const { original, project, id, suite, dataset } = shipping();
  const row = bindEvaluationCases(original, suite, dataset).cases[2]!;
  const draft = structuredClone(project);
  const graph = draft.graphs[id]!;
  const escaped = (id: NodeId) => (id + '\u0001'.repeat(80)) as NodeId;
  for (const node of graph.nodes) node.id = escaped(node.id);
  for (const wire of graph.connections) {
    wire.inputNodeId = escaped(wire.inputNodeId);
    wire.outputNodeId = escaped(wire.outputNodeId);
  }
  const result = await createEvaluationVerifier(project.graphs, id, [row.example])(draft, new AbortController().signal);
  assert.equal(result.status, 'failed');
  assert.equal(parseGraphDiagnostic(result.diagnostics[0]).ruleId, 'example-output-mismatch');
});

test('opening a previously excluded protected branch is a regression', async () => {
  const { original, project, id, suite, dataset } = shipping();
  const gate = createBuiltInRegistry().createDynamic('if');
  original.nodes.push(gate);
  const audit = original.connections.find((w) => w.inputNodeId === 'audit')!;
  original.connections.push(
    { ...audit, inputNodeId: gate.id },
    { ...audit, inputNodeId: gate.id, inputId: 'if' as PortId, outputNodeId: 'premium' as NodeId },
  );
  audit.outputNodeId = gate.id;
  audit.outputId = 'output' as PortId;
  const row = bindEvaluationCases(original, suite, dataset).cases[0]!;
  const verify = createEvaluationVerifier(project.graphs, id, [row.example]);
  const signal = new AbortController().signal;
  const draft = structuredClone(project);
  assert.equal((await verify(draft, signal)).status, 'passed');
  draft.graphs[id]!.connections.find((w) => w.inputNodeId === 'audit')!.outputId = 'falseOutput' as PortId;
  const change = await verify(draft, signal);
  assert.equal(change.status, 'failed');
  assert.match(change.diagnostics[0]!.message, /Preserve.*audit/);
});

test('partial checks catch wrong values without executing independent HTTP branches or earning a full pass', async (t) => {
  const { original, project, draft, candidate, id, suite, dataset } = shipping();
  const row = bindEvaluationCases(original, suite, dataset).cases[0]!;
  const registry = createBuiltInRegistry();
  const fetch = t.mock.method(globalThis, 'fetch', () => {
    throw new Error('No external calls');
  });
  const signal = new AbortController().signal;
  const verify = createEvaluationVerifier(project.graphs, id, [row.example]);
  const failures = new Set<string>();
  for (const type of ['graphInput', 'graphOutput']) {
    const node = registry.createDynamic(type);
    node.data = { id: 'extra', dataType: 'number' };
    candidate.nodes.push(node);
    const result = await verify(draft, signal);
    assert.equal(result.status, 'failed');
    assert.equal(result.comparisons?.[0]?.draft, 'boundary-mismatch');
    failures.add(result.diagnostics[0]!.diagnosticKey);
    candidate.nodes.pop();
  }
  assert.equal(failures.size, 2, 'fixing the input and then the output must count as progress');
  function addUnsafe(graph: NodeGraph) {
    const http = registry.createDynamic('httpCall');
    http.data = { url: 'https://no-fetch.invalid', method: 'GET' };
    graph.nodes.push(http);
  }
  const comment = registry.createDynamic('comment');
  for (let i = 0; i < 97; i++) candidate.nodes.push({ ...comment, id: ('comment-' + i) as NodeId });
  assert.equal((await verify(draft, signal)).status, 'passed');
  addUnsafe(candidate);
  const partial = await verify(draft, signal);
  assert.equal(partial.status, 'unsupported');
  assert.equal(partial.comparisons?.[0]?.draft, 'passed');
  assert.match(partial.comparisons![0]!.draftReason!, /httpCall/);
  const incorrect = {
    ...row.example,
    outputs: { free: { type: 'boolean' as const, value: !row.example.outputs.free!.value } },
  };
  // Once the HTTP node feeds the selected branch the component is no longer isolated.
  const http = candidate.nodes.at(-1)!;
  const audit = candidate.connections.find((w) => w.inputNodeId === 'audit')!;
  audit.outputNodeId = http.id;
  const mixed = await createEvaluationVerifier(project.graphs, id, [
    { ...row.example, outputs: { audit: row.example.inputs.amount! } },
    incorrect,
    row.example,
  ])(draft, signal);
  assert.equal(mixed.status, 'failed');
  assert.deepEqual(
    mixed.comparisons?.map((c) => c.draft),
    ['unsupported-graph', 'output-mismatch', 'passed'],
  );
  assert.match(mixed.diagnostics[0]!.message, /Example 2/);
  const missing = await createEvaluationVerifier(draft.graphs, id, [row.example])(project, signal);
  assert.equal(missing.status, 'unsupported');
  assert.equal(missing.comparisons?.[0]?.protectedUnavailable, true);
  assert.equal(fetch.mock.callCount(), 0);
});
