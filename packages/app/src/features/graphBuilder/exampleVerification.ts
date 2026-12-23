import {
  coreRunGraph,
  parseInterpolationTemplate,
  createBuiltInRegistry,
  type DataValue,
  type GraphOutputNode,
  type GraphId,
  type NodeId,
  type NodeGraph,
  type Project,
} from '@valerypopoff/rivet2-core';
import { isEqual } from 'lodash-es';
import {
  GRAPH_BUILDER_LIMITS,
  toBoundedGraphBuilderIdentifier,
  type GraphDiagnostic,
} from '../../domain/graphBuilder/index.js';
import { createGraphBuilderAuthoringCatalog } from './authoringCatalog.js';
import { createAppGraphBuilderAuthoringSemantics } from './authoringSemantics.js';
import {
  MAX_FIXTURE_GRAPH_VISITS,
  safeExampleId as safeId,
  supportsExamplePort,
  type GraphBuilderExample as Example,
  type GraphBuilderExampleResult,
} from './exampleContracts.js';

// Only direct interpolation of ordinary ports is admitted. Processing chains,
// JSONPath and ambient context are outside the example runner's contract.
function supportedNode(node: NodeGraph['nodes'][number], types: ReadonlySet<string>): boolean {
  if (!types.has(node?.type) || node.isSplitRun || node.isConditional || !safeId(node.id)) return false;
  if (node.type === 'graphInput' || node.type === 'graphOutput') {
    const data = node.data as { id: string; dataType: string };
    return supportsExamplePort(data);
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

// Describe only the workflow's declared interface. A missing port may have a
// private name supplied solely in a local example, so never echo its key.
type Mismatch = { nodeId?: NodeId; message: string };

function boundaryIssue(
  graph: NodeGraph,
  kind: 'graphInput' | 'graphOutput',
  values: Record<string, { type: string }>,
): Mismatch | undefined {
  const remaining = new Set(Object.keys(values));
  const label = kind === 'graphInput' ? 'input' : 'output';
  for (const node of graph.nodes.filter((node) => node.type === kind)) {
    const { id, dataType } = node.data as { id: string; dataType: string };
    const port = label + ' ' + JSON.stringify(id.slice(0, 80));
    if (node.disabled) return { nodeId: node.id, message: 'Enable ' + port + '.' };
    if (!remaining.delete(id))
      return { nodeId: node.id, message: 'No unique binding for ' + port + '. Keep the declared example interface.' };
    const expected = values[id]!.type;
    if (expected !== dataType)
      return {
        nodeId: node.id,
        message: 'The ' + port + ' declares ' + dataType + ' but the example requires ' + expected + '.',
      };
  }
  if (remaining.size)
    return {
      message: 'The graph is missing ' + remaining.size + ' required ' + label + '(s). Check the requested IDs.',
    };
}

// Walk only the failing output's upstream connections. Do not attribute a
// failure to one particular branch or share intermediate values.
function outputIssue(graph: NodeGraph, key: string, type: string, actualType: string | undefined): Mismatch {
  const output = graph.nodes.find((n) => n.type === 'graphOutput' && (n.data as { id: string }).id === key)!;
  const trace = [output.id];
  for (let i = 0; i < trace.length && trace.length < 6; i++) {
    for (const wire of graph.connections) {
      if (trace.length === 6) break;
      if (wire.inputNodeId === trace[i] && !trace.includes(wire.outputNodeId)) trace.push(wire.outputNodeId);
    }
  }
  const reason = !actualType
    ? 'was missing (expected ' + type + ')'
    : actualType === type
      ? 'returned the wrong ' + type + ' value'
      : 'returned ' + actualType + ' instead of ' + type;
  return {
    nodeId: output.id,
    message:
      'Output ' +
      JSON.stringify(key.slice(0, 80)) +
      ' ' +
      reason +
      '.' +
      (trace.length > 1
        ? ' Inspect upstream nodes ' +
          trace
            .slice(1)
            .map((id) => JSON.stringify(id.slice(0, 80)))
            .join(', ') +
          '.'
        : ''),
  };
}

type ExampleScope = {
  graphs: Project['graphs'];
  requireFullTree: boolean;
  // In the editor, unasserted original outputs must also be present and keep their types.
  originalOutputs?: Record<string, { type: string }>;
};
type ExampleResult = { status: GraphBuilderExampleResult; issue?: Mismatch; actual?: Record<string, DataValue> };

export async function checkExamples(
  graph: NodeGraph | null,
  examples: readonly Example[],
  signal: AbortSignal,
  scope?: ExampleScope,
): Promise<GraphBuilderExampleResult[]> {
  const results = await runExamples(graph, examples, signal, scope);
  return results.map((result) => result.status);
}

async function runExamples(
  graph: NodeGraph | null,
  examples: readonly Example[],
  signal: AbortSignal,
  scope?: ExampleScope,
): Promise<ExampleResult[]> {
  if (!examples.length) return [];
  const all = (status: GraphBuilderExampleResult) => examples.map(() => ({ status }));
  if (!graph) return all('not-run');

  const id = graph.metadata?.id;
  signal.throwIfAborted();
  if (!id || !Array.isArray(graph.nodes) || !Array.isArray(graph.connections)) return all('invalid-graph');
  let tree: ReturnType<typeof executionTree>;
  try {
    tree = executionTree(graph, scope?.graphs ?? {}, scope?.requireFullTree ?? false);
  } catch {
    return all('invalid-graph');
  }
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
      changedGraphIds: Object.keys(project.graphs) as GraphId[],
    });
    if (validation.completeness !== 'complete' || validation.blockingDiagnosticKeys.length) return all('invalid-graph');
  } catch {
    return all('invalid-graph');
  }

  const results: ExampleResult[] = [];
  for (const { inputs, outputs } of examples) {
    signal.throwIfAborted();
    const boundary =
      boundaryIssue(graph, 'graphInput', inputs) ??
      boundaryIssue(graph, 'graphOutput', scope?.originalOutputs ? { ...scope.originalOutputs, ...outputs } : outputs);
    if (boundary || !Object.keys(outputs).length) {
      results.push({ status: 'boundary-mismatch', issue: boundary });
      continue;
    }
    let errorNode: NodeId | undefined;
    try {
      const abortSignal = AbortSignal.any([signal, AbortSignal.timeout(2000)]);
      const visits: GraphId[] = [];
      const actual = await coreRunGraph(structuredClone(project), {
        registry,
        graph: id,
        onGraphStart: ({ graph }) => {
          visits.push(graph.metadata!.id!);
        },
        onNodeError: ({ node }) => {
          errorNode ??= node.id;
        },
        inputs: structuredClone(inputs),
        abortSignal,
      });
      abortSignal.throwIfAborted();
      const mismatch = Object.entries(outputs).find(
        ([key, expected]) =>
          !Object.hasOwn(actual, key) ||
          actual[key]?.type !== expected.type ||
          !isEqual(actual[key]?.value, expected.value),
      );
      const local = scope?.originalOutputs ? { actual } : {};
      if (mismatch) {
        const [key, expected] = mismatch;
        results.push({
          ...local,
          status: 'output-mismatch',
          issue: outputIssue(graph, key, expected.type, actual[key]?.type),
        });
      } else {
        results.push({ ...local, status: !calls || isEqual(visits.sort(), calls) ? 'passed' : 'output-mismatch' });
      }
    } catch {
      signal.throwIfAborted();
      const issue =
        errorNode && graph.nodes.some((n) => n.id === errorNode)
          ? { nodeId: errorNode, message: 'Execution failed at node ' + JSON.stringify(errorNode.slice(0, 80)) + '.' }
          : undefined;
      results.push({ status: 'execution-error', issue });
    }
  }
  return results;
}

export type EvaluationComparison = {
  original: GraphBuilderExampleResult;
  draft: GraphBuilderExampleResult;
  changedOutputs?: string[];
  protectedUnavailable: boolean;
};

export type GraphBuilderExampleCheck = (
  | { status: 'no-examples' | 'unsupported' }
  | { status: 'passed'; count: number }
  | { status: 'failed'; diagnostics: GraphDiagnostic[] }
) & { comparisons?: EvaluationComparison[] };

const failureMessages = {
  'boundary-mismatch': 'Check that all graph input and output IDs and types match the example.',
  'output-mismatch': 'Returned a different output value or type. Check the transformation and output wiring.',
  'invalid-graph': 'The graph failed validation in the isolated built-in registry. Check the ports and wiring.',
  'execution-error': 'Local execution failed. Check input types, node settings and output wiring.',
  'not-run': 'No graph was available to run.',
};

// Only statuses, graph identifiers and types cross the session boundary. Never send example data or actual
// output values to the model, logs or preview.
export async function verifyExamples(
  graph: NodeGraph,
  examples: readonly Example[],
  signal: AbortSignal,
  graphs?: Project['graphs'],
): Promise<GraphBuilderExampleCheck> {
  const results = await runExamples(graph, examples, signal, graphs ? { graphs, requireFullTree: false } : undefined);
  return summarize(graph, results);
}

function summarize(graph: NodeGraph, results: ExampleResult[]): GraphBuilderExampleCheck {
  if (!results.length) return { status: 'no-examples' };
  const diagnostics: GraphDiagnostic[] = [];
  for (const [index, { status: result, issue }] of results.entries()) {
    if (result === 'unsupported-graph' || result === 'passed') continue;
    diagnostics.push({
      // Replacing a node with a new ID does not resolve a failing example.
      diagnosticKey: ['example', index, result].join(':'),
      ...(issue?.nodeId ? { nodeId: toBoundedGraphBuilderIdentifier(issue.nodeId) } : {}),
      ruleId: 'example-' + result,
      rulesVersion: 'graph-examples-v1',
      severity: 'error',
      verification: 'verified',
      ...(graph.metadata?.id ? { graphId: graph.metadata.id } : {}),
      message: ('Example ' + (index + 1) + '. ' + (issue?.message ?? failureMessages[result])).slice(
        0,
        GRAPH_BUILDER_LIMITS.maxDiagnosticMessageLength,
      ),
    });
  }
  if (diagnostics.length) return { status: 'failed', diagnostics };
  if (results.some((r) => r.status === 'unsupported-graph')) return { status: 'unsupported' };
  return { status: 'passed', count: results.length };
}

// Cache only the fixed original. Every proposed revision gets an independent
// preflight and execution. The two sets of raw outputs stay inside this closure.
export function createEvaluationVerifier(
  original: Project['graphs'],
  activeGraphId: GraphId,
  examples: readonly Example[],
) {
  const graph = original[activeGraphId]!;
  const originalOutputs = Object.fromEntries(
    graph.nodes
      .filter((node): node is GraphOutputNode => node.type === 'graphOutput')
      .map(({ data }) => [data.id, { type: data.dataType }]),
  );
  const run = (graphs: Project['graphs'], signal: AbortSignal) =>
    runExamples(graphs[activeGraphId]!, examples, signal, { graphs, originalOutputs, requireFullTree: false });
  let baseline: ExampleResult[] | undefined;
  return async (draft: Pick<Project, 'graphs'>, signal: AbortSignal): Promise<GraphBuilderExampleCheck> => {
    if (!baseline) {
      const checked = await run(original, signal);
      signal.throwIfAborted();
      baseline = checked;
    }
    const results = await run(draft.graphs, signal);
    signal.throwIfAborted();
    const candidate = draft.graphs[activeGraphId]!;
    const comparisons = results.map((result, index): EvaluationComparison => {
      const before = baseline![index]!;
      const expected = examples[index]!.outputs;
      const changedOutputs: string[] | undefined = before.actual && result.actual ? [] : undefined;
      let protectedUnavailable = false;
      for (const id of Object.keys(originalOutputs)) {
        const prior = before.actual?.[id];
        const next = result.actual?.[id];
        const changed = prior?.type !== next?.type || !isEqual(prior?.value, next?.value);
        if (changed) changedOutputs?.push(id);
        // Explicit expectations take precedence, even if the original failed.
        if (Object.hasOwn(expected, id) || !result.actual) continue;
        // An excluded branch is observable behavior. Activating it changes the output.
        if (!prior) protectedUnavailable = true;
        else if (changed && result.status === 'passed') {
          result.status = 'output-mismatch';
          result.issue = outputIssue(candidate, id, prior.type, next?.type);
          result.issue.message = 'Preserve the original behavior. ' + result.issue.message;
        }
      }
      return { original: before.status, draft: result.status, changedOutputs, protectedUnavailable };
    });
    const check = summarize(candidate, results);
    if (check.status === 'passed' && comparisons.some((c) => c.protectedUnavailable))
      return { status: 'unsupported', comparisons };
    return { ...check, comparisons };
  };
}
