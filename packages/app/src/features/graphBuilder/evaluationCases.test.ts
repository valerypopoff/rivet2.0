import assert from 'node:assert/strict';
import test from 'node:test';
import { createBuiltInRegistry, type NodeGraph, type NodeId, type PortId } from '@valerypopoff/rivet2-core';
import type { EvaluationSuite, EvaluationDataset } from '@valerypopoff/rivet2-evaluations';
import { parseGraphDiagnostic } from './graphBuilderDomain.js';
import { checkedGraphBuilderEditingFixtures } from './evaluation/assets.js';
import { referenceEdit } from './evaluation/editingReplay.js';
import { materializeGraphBuilderEvaluationFixture } from './evaluation/syntheticProjects.js';
import { bindEvaluationCases, snapshotEvaluationExamples } from './evaluationCases.js';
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

test('each version is preflighted in full, and neither missing evidence nor new ports can earn a pass', async (t) => {
  const { original, project, draft, candidate, id, suite, dataset } = shipping();
  const row = bindEvaluationCases(original, suite, dataset).cases[0]!;
  const registry = createBuiltInRegistry();
  const fetch = t.mock.method(globalThis, 'fetch', () => {
    throw new Error('No external calls');
  });
  const signal = new AbortController().signal;
  const verify = createEvaluationVerifier(project.graphs, id, [row.example]);
  for (const type of ['graphInput', 'graphOutput']) {
    const node = registry.createDynamic(type);
    node.data = { id: 'extra', dataType: 'number' };
    candidate.nodes.push(node);
    const result = await verify(draft, signal);
    assert.equal(result.status, 'failed');
    assert.equal(result.comparisons?.[0]?.draft, 'boundary-mismatch');
    candidate.nodes.pop();
  }
  function addUnsafe(graph: NodeGraph) {
    const http = registry.createDynamic('httpCall');
    http.data = { url: 'https://no-fetch.invalid', method: 'GET' };
    graph.nodes.push(http);
  }
  addUnsafe(original);
  const compare = createEvaluationVerifier(project.graphs, id, [row.example]);
  const missing = await compare(draft, signal);
  assert.equal(missing.status, 'unsupported');
  assert.equal(missing.comparisons?.[0]?.protectedUnavailable, true);
  const allBound = { ...row.example, outputs: { ...row.example.outputs, audit: row.example.inputs.amount! } };
  const safe = await createEvaluationVerifier(project.graphs, id, [allBound])(draft, signal);
  assert.equal(safe.status, 'passed');
  assert.equal(safe.comparisons?.[0]?.original, 'unsupported-graph');
  addUnsafe(candidate);
  const unsafe = await verify(draft, signal);
  assert.equal(unsafe.status, 'unsupported');
  assert.equal(unsafe.comparisons?.[0]?.original, 'passed');
  assert.equal(unsafe.comparisons?.[0]?.draft, 'unsupported-graph');
  assert.equal(fetch.mock.callCount(), 0);
});
