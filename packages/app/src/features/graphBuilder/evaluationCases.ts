import type { GraphId, GraphInputNode, GraphOutputNode, NodeGraph, Project } from '@valerypopoff/rivet2-core';
import deepEqual from 'fast-deep-equal';
import { discoverGraphCalls } from './helperGraphs.js';
import {
  getEvaluationDirectOutputId,
  type EvaluationDataset,
  type EvaluationExpectedSource,
  type EvaluationLibrary,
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
  workflow?: string;
  example: GraphBuilderExample;
};

// A case may exercise the active graph, a local helper, or another caller
// of that helper. Following reverse edges never expands the model's edit scope.
export function relatedCaseGraphs(project: Omit<Project, 'data'>, active: GraphId) {
  const calls = discoverGraphCalls(project);
  const related = new Set<GraphId>([active]);
  const parents = new Map<GraphId, GraphId[]>();
  for (const id of calls.ids) {
    for (const target of calls.targets(id)) {
      if (!Object.hasOwn(project.graphs, target)) continue;
      const callers = parents.get(target) ?? [];
      callers.push(id);
      parents.set(target, callers);
    }
  }
  for (const id of related) {
    for (const target of calls.targets(id)) if (Object.hasOwn(project.graphs, target)) related.add(target);
  }
  for (const target of related) for (const parent of parents.get(target) ?? []) related.add(parent);
  return related;
}

// A suite can be retargeted or rebound to a different dataset between clicks.
function caseKey(suite: EvaluationSuite, rowId: string) {
  return JSON.stringify([suite.targetGraphId, suite.id, suite.datasetId, rowId]);
}

export function evaluationCaseGroups(
  project: Omit<Project, 'data'>,
  active: GraphId,
  library: EvaluationLibrary,
  selected?: ReadonlySet<string>,
) {
  if (!library.data.suites.length) return [];
  const allowed = relatedCaseGraphs(project, active);
  const datasets = new Map(library.datasets.map((dataset) => [dataset.id, dataset]));
  return library.data.suites.flatMap((suite) => {
    const id = suite.targetGraphId;
    const target = project.graphs[id];
    if (!target || !allowed.has(id)) return [];
    const group = bindEvaluationCases(target, suite, datasets.get(suite.datasetId), selected);
    const workflow = id === active ? undefined : target.metadata?.name || id;
    return [{ suite, workflow, ...group, cases: group.cases.map((row) => ({ ...row, workflow })) }];
  });
}

// Rebind only selected rows against the live library before any async setup.
// Never replace a reviewed example silently, or run a case that disappeared.
export function captureEvaluationCases(
  project: Omit<Project, 'data'>,
  active: GraphId,
  library: EvaluationLibrary,
  selected: readonly GraphBuilderCase[],
) {
  const keys = new Set(selected.map((row) => row.key));
  if (!keys.size || keys.size !== selected.length || keys.size > MAX_EXAMPLES) return;
  const rows = evaluationCaseGroups(project, active, library, keys).flatMap((group) => group.cases);
  const current = new Map(rows.map((row) => [row.key, row]));
  if (rows.length !== selected.length || selected.some((row) => !deepEqual(current.get(row.key), row))) return;
  return snapshotEvaluationExamples(selected.map((row) => row.example))?.map((example, i) => ({
    ...example,
    graphId: selected[i]!.graphId,
  }));
}

type CaseGroup = {
  cases: GraphBuilderCase[];
  notes: string[];
  protectedOutputs: string[];
};

const typedExamples = exampleSchema.array();

// Project only the bound values. Ignore notes, tags, metadata, runs and recordings.
// The editor never starts a suite or asks an evaluator to produce an expected answer.
export function bindEvaluationCases(
  graph: NodeGraph,
  suite: EvaluationSuite,
  dataset?: EvaluationDataset,
  selected?: ReadonlySet<string>,
): CaseGroup {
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
    const key = caseKey(suite, row.id);
    if (selected && !selected.has(key)) continue;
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
        key,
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
