import type { GraphId, GraphInputNode, GraphOutputNode, NodeGraph } from '@valerypopoff/rivet2-core';
import {
  getEvaluationDirectOutputId,
  type EvaluationDataset,
  type EvaluationExpectedSource,
  type EvaluationSuite,
} from '@valerypopoff/rivet2-evaluations';
import { parsePortableJson } from '../../domain/graphBuilder/portableJson.js';
import {
  exampleSchema,
  MAX_EXAMPLES,
  MAX_EXAMPLE_BYTES,
  supportsExamplePort,
  type GraphBuilderExample,
} from './exampleContracts.js';

export type GraphBuilderCase = {
  graphId: GraphId;
  key: string;
  name: string;
  suite: string;
  example: GraphBuilderExample;
};

type CaseGroup = {
  cases: GraphBuilderCase[];
  notes: string[];
  protectedOutputs: string[];
};

const typedExamples = exampleSchema.array();

// Project only the bound values. Ignore notes, tags, metadata, runs and recordings.
// The editor never starts a suite or asks an evaluator to produce an expected answer.
export function bindEvaluationCases(graph: NodeGraph, suite: EvaluationSuite, dataset?: EvaluationDataset): CaseGroup {
  const skip = (reason: string): CaseGroup => ({ cases: [], notes: [reason], protectedOutputs: [] });
  if (!graph.metadata?.id || suite.targetGraphId !== graph.metadata.id) return skip('Targets another workflow.');
  if (!dataset || dataset.id !== suite.datasetId) return skip('The dataset is missing.');
  if (suite.evaluationMode === 'scoring' || suite.configuration?.seed !== undefined)
    return skip('Scoring and seeded runs are only available in Evaluations.');

  const inputs = graph.nodes.filter((n): n is GraphInputNode => n.type === 'graphInput');
  const outputs = graph.nodes.filter((n): n is GraphOutputNode => n.type === 'graphOutput');
  const fields = new Map(dataset.fields.map((field) => [field.id, field]));
  const bindings = new Map(suite.inputBindings.map((b) => [b.graphInputId, fields.get(b.datasetFieldId)]));
  const ports = new Map(outputs.map((node) => [node.data?.id, node.data?.dataType]));
  if (
    fields.size !== dataset.fields.length ||
    ports.size !== outputs.length ||
    new Set(inputs.map((n) => n.data?.id)).size !== inputs.length ||
    [...inputs, ...outputs].some((n) => n.disabled || !supportsExamplePort(n.data))
  ) {
    return skip('Use unique fields and enabled string, number, boolean or object ports.');
  }
  if (
    bindings.size !== inputs.length ||
    bindings.size !== suite.inputBindings.length ||
    inputs.some(({ data }) => {
      const field = bindings.get(data.id);
      return field?.role !== 'input' || field.dataType !== data.dataType;
    })
  )
    return skip('Bind every input once to a dataset input of the same type.');

  const expected = new Map<string, EvaluationExpectedSource>();
  const notes: string[] = [];
  for (const assertion of suite.assertions) {
    const id = getEvaluationDirectOutputId(assertion.outputPath);
    if (!id || !ports.has(id) || assertion.required === false || assertion.operator !== 'equals') continue;
    const source = assertion.expected;
    if (source.kind === 'dataset-field') {
      const field = fields.get(source.fieldId);
      if (field?.role !== 'expected' || field.dataType !== ports.get(id)) continue;
    }
    if (expected.has(id)) return skip('Use one exact expectation per output.');
    expected.set(id, source);
  }
  if (!expected.size)
    return skip('Requires an exact, required equality check on a whole output. Inputs alone cannot verify behavior.');
  if (expected.size !== suite.assertions.length || suite.evaluators.length)
    notes.push(
      'Skipped other checks. Only required equalities on whole outputs with matching types run here. Evaluator graphs never run.',
    );

  const cases: GraphBuilderCase[] = [];
  let skipped = 0;
  for (const row of dataset.cases) {
    if (row.enabled === false) continue;
    const bound = {
      inputs: Object.fromEntries(
        inputs.map(({ data }) => [data.id, { type: data.dataType, value: row.values[bindings.get(data.id)!.id] }]),
      ),
      outputs: Object.fromEntries(
        [...expected].map(([id, source]) => [
          id,
          { type: ports.get(id), value: source.kind === 'literal' ? source.value : row.values[source.fieldId] },
        ]),
      ),
    };
    const example = snapshotEvaluationExamples([bound])?.[0];
    if (example)
      cases.push({
        graphId: suite.targetGraphId,
        key: JSON.stringify([suite.id, row.id]),
        name: row.name,
        suite: suite.name,
        example,
      });
    else skipped++;
  }
  if (skipped)
    notes.push(`Skipped ${skipped} case${skipped === 1 ? '' : 's'} with missing, incompatible or oversized values.`);
  if (!cases.length && !skipped) notes.push('No enabled cases.');
  return { cases, notes, protectedOutputs: [...ports.keys()].filter((id) => !expected.has(id)) };
}

// Enforce the combined budget again at the session boundary, before the first await.
export function snapshotEvaluationExamples(values: readonly unknown[]): GraphBuilderExample[] | undefined {
  if (!values.length || values.length > MAX_EXAMPLES) return undefined;
  try {
    const safe = parsePortableJson(values, { maxBytes: MAX_EXAMPLE_BYTES });
    return typedExamples.safeParse(safe).data;
  } catch {
    return undefined;
  }
}
