import {
  coreRunGraph,
  parseInterpolationTemplate,
  createBuiltInRegistry,
  type GraphId,
  type NodeId,
  type NodeGraph,
  type Project,
} from '@valerypopoff/rivet2-core';
import { isEqual } from 'lodash-es';
import type { GraphDiagnostic } from '../../domain/graphBuilder/index.js';
import { createGraphBuilderAuthoringCatalog } from './authoringCatalog.js';
import { createAppGraphBuilderAuthoringSemantics } from './authoringSemantics.js';
import {
  MAX_FIXTURE_GRAPH_VISITS,
  type GraphBuilderExample as Example,
  type GraphBuilderExampleResult,
} from './exampleContracts.js';

function safeId(id: string) {
  return typeof id === 'string' && id.length > 0 && !Object.hasOwn(Object.prototype, id) && id !== 'prototype';
}

// Only direct interpolation of ordinary ports is admitted. Processing chains,
// JSONPath and ambient context are outside the example runner's contract.
function supportedNode(node: NodeGraph['nodes'][number], types: ReadonlySet<string>): boolean {
  if (!types.has(node?.type) || node.isSplitRun || node.isConditional || !safeId(node.id)) return false;
  if (node.type === 'graphInput' || node.type === 'graphOutput') {
    const data = node.data as { id: string; dataType: string };
    return safeId(data?.id) && ['string', 'number', 'boolean', 'object'].includes(data.dataType);
  }
  if (node.disabled) return false;
  if (node.type !== 'text') return true;
  const text = (node.data as { text?: string })?.text;
  return (
    typeof text === 'string' &&
    parseInterpolationTemplate(text).tokens.every(
      ({ reference, processingChain }) =>
        !processingChain && reference?.source === 'variable' && !reference.jsonPath && safeId(reference.baseName),
    )
  );
}

function hasCycle(graph: NodeGraph): boolean {
  const visiting = new Set<NodeId>();
  const done = new Set<NodeId>();
  function visit(id: NodeId): boolean {
    if (done.has(id)) return false;
    if (visiting.has(id)) return true;
    visiting.add(id);
    if (graph.connections.some((w) => w.outputNodeId === id && visit(w.inputNodeId))) return true;
    visiting.delete(id);
    done.add(id);
    return false;
  }
  return graph.nodes.some((node) => visit(node.id));
}

// Only built-in, synchronous data transformations and static local calls.
// Count visits, characters and potential output amplification with multiplicity.
// Never pass the rest of a developer's project to the isolated processor.
const treeTypes = new Set([
  'graphInput',
  'graphOutput',
  'text',
  'passthrough',
  'comment',
  'boolean',
  'number',
  'compare',
  'ifElse',
  'if',
  'subGraph',
]);
const localTypes = new Set([...treeTypes, 'toJson']);

function executionTree(root: NodeGraph, available: Project['graphs'], fixture: boolean) {
  const graphs: Project['graphs'] = {};
  const visits: GraphId[] = [];
  const stack = new Set<GraphId>();
  let nodes = 0,
    wires = 0,
    characters = 0,
    substitutions = 0,
    jsonNodes = 0,
    expansion = 1;
  function visit(graph: NodeGraph): boolean {
    const id = graph.metadata?.id;
    if (!id || !safeId(id) || stack.has(id) || visits.length >= MAX_FIXTURE_GRAPH_VISITS) return false;
    nodes += graph.nodes.length;
    wires += graph.connections.length;
    if (nodes > 192 || wires > 256 || graph.nodes.length > 96 || graph.connections.length > 128) return false;
    characters += JSON.stringify(graph).length;
    if (
      characters > 131072 ||
      graph.connections.some((w) => !safeId(w.inputId) || !safeId(w.outputId)) ||
      hasCycle(graph)
    )
      return false;
    stack.add(id);
    visits.push(id);
    graphs[id] = graph;
    for (const node of graph.nodes) {
      if ((node.disabled && (fixture || graph !== root)) || !supportedNode(node, fixture ? treeTypes : localTypes))
        return false;
      if (node.type === 'text') {
        const count = parseInterpolationTemplate((node.data as { text: string }).text).tokens.length;
        substitutions += count;
        expansion *= Math.max(1, count);
      } else if (node.type === 'toJson') {
        jsonNodes++;
        expansion *= 6;
      } else if (node.type === 'subGraph') {
        const data = node.data as { graphId: GraphId; targetProjectId?: string; targetScope?: string };
        if (
          !data ||
          data.targetProjectId ||
          data.targetScope ||
          !safeId(data.graphId) ||
          !Object.hasOwn(available, data.graphId)
        )
          return false;
        const child = available[data.graphId];
        if (!child || child.metadata?.id !== data.graphId || !visit(child)) return false;
      }
      if (substitutions > 12 || jsonNodes > 2 || expansion > 64) return false;
    }
    stack.delete(id);
    return true;
  }
  if (!visit(root)) return;
  if (fixture && Object.keys(graphs).length !== Object.keys(available).length) return;
  return { graphs, calls: fixture ? visits.sort() : undefined };
}

function matchesBoundary(graph: NodeGraph, kind: 'graphInput' | 'graphOutput', values: Example['inputs']): boolean {
  const nodes = graph.nodes.filter((node) => node.type === kind);
  const remaining = new Set(Object.keys(values));
  for (const node of nodes) {
    const data = node.data as { id?: string; dataType?: string };
    if (node.disabled || !data?.id || !remaining.delete(data.id) || values[data.id]?.type !== data.dataType)
      return false;
  }
  return remaining.size === 0;
}

export async function checkExamples(
  graph: NodeGraph | null,
  examples: readonly Example[],
  signal: AbortSignal,
  scope?: { graphs: Project['graphs']; requireFullTree: boolean },
): Promise<GraphBuilderExampleResult[]> {
  if (!examples.length) return [];
  const all = (status: GraphBuilderExampleResult) => examples.map(() => status);
  if (!graph) return all('not-run');

  const id = graph.metadata?.id;
  signal.throwIfAborted();
  if (!id || !Array.isArray(graph.nodes) || !Array.isArray(graph.connections)) return all('invalid-graph');
  const tree = executionTree(graph, scope?.graphs ?? {}, scope?.requireFullTree ?? false);
  if (!tree) return all('unsupported-graph');
  const { graphs, calls } = tree;
  const registry = createBuiltInRegistry();
  const project: Project = {
    metadata: {
      id: 'example-project' as Project['metadata']['id'],
      mainGraphId: id,
      title: 'Example',
      description: '',
    },
    graphs,
    plugins: [],
  };
  try {
    const catalog = createGraphBuilderAuthoringCatalog({ registry, project, referencedProjects: {} });
    const validation = createAppGraphBuilderAuthoringSemantics({
      registry,
      catalog,
      referencedProjects: {},
    }).validateCandidate({
      base: project,
      candidate: project,
      touchedScope: {
        graphIds: Object.keys(project.graphs) as GraphId[],
        nodeIds: [],
        connectionKeys: [],
        operationIndices: [],
      },
    });
    if (validation.completeness !== 'complete' || validation.blockingDiagnosticKeys.length) return all('invalid-graph');
  } catch {
    return all('invalid-graph');
  }

  const results: GraphBuilderExampleResult[] = [];
  for (const { inputs, outputs } of examples) {
    signal.throwIfAborted();
    if (
      !Object.keys(outputs).length ||
      !matchesBoundary(graph, 'graphInput', inputs) ||
      !matchesBoundary(graph, 'graphOutput', outputs)
    ) {
      results.push('boundary-mismatch');
      continue;
    }
    try {
      const abortSignal = AbortSignal.any([signal, AbortSignal.timeout(2000)]);
      const visits: GraphId[] = [];
      const actual = await coreRunGraph(structuredClone(project), {
        registry,
        graph: id,
        onGraphStart: ({ graph }) => {
          visits.push(graph.metadata!.id!);
        },
        inputs: structuredClone(inputs),
        abortSignal,
      });
      abortSignal.throwIfAborted();
      const passed =
        (!calls || isEqual(visits.sort(), calls)) &&
        Object.entries(outputs).every(
          ([key, expected]) =>
            Object.hasOwn(actual, key) &&
            actual[key]?.type === expected.type &&
            isEqual(actual[key]?.value, expected.value),
        );
      results.push(passed ? 'passed' : 'output-mismatch');
    } catch {
      signal.throwIfAborted();
      results.push('execution-error');
    }
  }
  return results;
}

export type GraphBuilderExampleCheck =
  | { status: 'no-examples' | 'unsupported' }
  | { status: 'passed'; count: number }
  | { status: 'failed'; diagnostics: GraphDiagnostic[] };

const failureMessages = {
  'boundary-mismatch': 'Check that all graph input and output IDs and types match the example.',
  'output-mismatch': 'Returned a different output value or type. Check the transformation and output wiring.',
  'invalid-graph': 'The graph failed validation in the isolated built-in registry. Check the ports and wiring.',
  'execution-error': 'Local execution failed. Check input types, node settings and output wiring.',
  'not-run': 'No graph was available to run.',
};

// Only statuses cross the session boundary. Never send example data or actual
// output values to the model, logs or preview.
export async function verifyExamples(
  graph: NodeGraph,
  examples: readonly Example[],
  signal: AbortSignal,
  graphs?: Project['graphs'],
): Promise<GraphBuilderExampleCheck> {
  if (!examples.length) return { status: 'no-examples' };
  const results = await checkExamples(graph, examples, signal, graphs ? { graphs, requireFullTree: false } : undefined);
  const diagnostics: GraphDiagnostic[] = [];
  for (const [index, result] of results.entries()) {
    if (result === 'unsupported-graph') return { status: 'unsupported' };
    if (result === 'passed') continue;
    diagnostics.push({
      diagnosticKey: 'example:' + index + ':' + result,
      ruleId: 'example-' + result,
      rulesVersion: 'graph-examples-v1',
      severity: 'error',
      verification: 'verified',
      ...(graph.metadata?.id ? { graphId: graph.metadata.id } : {}),
      message: 'Example ' + (index + 1) + '. ' + failureMessages[result],
    });
  }
  return diagnostics.length ? { status: 'failed', diagnostics } : { status: 'passed', count: results.length };
}
