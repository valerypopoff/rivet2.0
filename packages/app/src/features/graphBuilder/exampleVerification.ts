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

class UnsupportedCheck extends Error {}

// Keep complete connected components of the requested outputs. Never cut
// a wire or introduce an input stub. The isolated graph is checked again.
function isolateOutputs(graph: NodeGraph, examples: readonly Example[]): NodeGraph | undefined {
  const outputs = new Set(examples.flatMap((example) => Object.keys(example.outputs)));
  const keep = new Set(
    graph.nodes.filter((n) => n.type === 'graphOutput' && outputs.has((n.data as { id: string }).id)).map((n) => n.id),
  );
  if (!keep.size) return;
  const adjacent = new Map(graph.nodes.map((n) => [n.id, new Set<NodeId>()]));
  if (adjacent.size !== graph.nodes.length) return;
  for (const { inputNodeId, outputNodeId } of graph.connections) {
    if (!adjacent.has(inputNodeId) || !adjacent.has(outputNodeId)) return;
    adjacent.get(inputNodeId)!.add(outputNodeId);
    adjacent.get(outputNodeId)!.add(inputNodeId);
  }
  for (const id of keep) for (const neighbor of adjacent.get(id)!) keep.add(neighbor);
  if (keep.size === graph.nodes.length) return;
  return {
    ...graph,
    nodes: graph.nodes.filter((n) => keep.has(n.id)),
    connections: graph.connections.filter((w) => keep.has(w.inputNodeId)),
  };
}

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
  function visit(source: NodeGraph) {
    const id = source.metadata?.id;
    if (!id || !safeId(id)) throw new UnsupportedCheck('Invalid workflow ID.');
    if (stack.has(id)) throw new UnsupportedCheck('Recursive workflow call.');
    if (visits.length >= MAX_FIXTURE_GRAPH_VISITS) throw new UnsupportedCheck('More than 16 workflow visits.');
    // Comments have no runtime behavior. Leave wired cards in place for validation.
    const wired = new Set(source.connections.flatMap((w) => [w.inputNodeId, w.outputNodeId]));
    const graph = fixture
      ? source
      : { ...source, nodes: source.nodes.filter((n) => n.type !== 'comment' || wired.has(n.id)) };
    nodes += graph.nodes.length;
    wires += graph.connections.length;
    if (graph.nodes.length > 96 || graph.connections.length > 128)
      throw new UnsupportedCheck('Workflow exceeds 96 nodes or 128 connections.');
    if (nodes > 192 || wires > 256) throw new UnsupportedCheck('Call tree exceeds 192 nodes or 256 connections.');
    characters += JSON.stringify(graph).length;
    if (characters > 131072) throw new UnsupportedCheck('Call tree exceeds 131,072 characters.');
    if (graph.connections.some((w) => !safeId(w.inputId) || !safeId(w.outputId)))
      throw new UnsupportedCheck('Unsupported port ID.');
    if (hasCycle(graph)) throw new UnsupportedCheck('Circular connections.');
    stack.add(id);
    visits.push(id);
    graphs[id] = graph;
    for (const node of graph.nodes) {
      if ((node.disabled && (fixture || source !== root)) || !supportedNode(node, fixture ? treeTypes : localTypes))
        throw new UnsupportedCheck(
          'Unsupported node or execution mode · ' + node.type.slice(0, 80) + ' (' + node.id.slice(0, 80) + ').',
        );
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
          throw new UnsupportedCheck('Only static calls to local workflows are supported.');
        const child = available[data.graphId];
        if (!child || child.metadata?.id !== data.graphId) throw new UnsupportedCheck('Missing local workflow.');
        visit(child);
      }
      if (substitutions > 12 || jsonNodes > 2 || expansion > 64)
        throw new UnsupportedCheck('Text or JSON expansion exceeds the local check limits.');
    }
    stack.delete(id);
  }
  visit(root);
  if (fixture && Object.keys(graphs).length !== Object.keys(available).length)
    throw new UnsupportedCheck('Unvisited workflow.');
  return { graphs, calls: fixture ? visits.sort() : undefined };
}

// Describe only the workflow's declared interface. A missing port may have a
// private name supplied solely in a local example, so never echo its key.
type Mismatch = { nodeId?: NodeId; message: string; port?: string };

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
    const location = { nodeId: node.id, port: label + ':' + id };
    if (node.disabled) return { ...location, message: 'Enable ' + port + '.' };
    if (!remaining.delete(id))
      return { ...location, message: 'No unique binding for ' + port + '. Keep the declared example interface.' };
    const expected = values[id]!.type;
    if (expected !== dataType)
      return {
        ...location,
        message: 'The ' + port + ' declares ' + dataType + ' but the example requires ' + expected + '.',
      };
  }
  if (remaining.size)
    return {
      port: label + ':missing:' + remaining.size,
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
    port: key,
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
type ExampleResult = {
  status: GraphBuilderExampleResult;
  issue?: Mismatch;
  actual?: Record<string, DataValue>;
  reason?: string;
  checkedOutputs?: Set<string>;
};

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
  const all = (status: GraphBuilderExampleResult, reason?: string) => examples.map(() => ({ status, reason }));
  if (!graph) return all('not-run');

  const id = graph.metadata?.id;
  signal.throwIfAborted();
  if (!id || !Array.isArray(graph.nodes) || !Array.isArray(graph.connections)) return all('invalid-graph');
  let tree: ReturnType<typeof executionTree>;
  let partial: Pick<ExampleResult, 'reason' | 'checkedOutputs'> | undefined;
  try {
    tree = executionTree(graph, scope?.graphs ?? {}, scope?.requireFullTree ?? false);
  } catch (error) {
    if (!(error instanceof UnsupportedCheck)) return all('invalid-graph');
    // Only requested editor comparisons can use partial evidence. The
    // benchmark and ordinary verification still require the entire tree.
    if (!scope?.originalOutputs) return all('unsupported-graph', error.message);
    try {
      const slice = isolateOutputs(graph, examples);
      if (!slice) return all('unsupported-graph', error.message);
      tree = executionTree(slice, scope.graphs, false);
      partial = {
        reason: error.message,
        checkedOutputs: new Set(
          slice.nodes.filter((n): n is GraphOutputNode => n.type === 'graphOutput').map((n) => n.data.id),
        ),
      };
    } catch (cause) {
      return cause instanceof UnsupportedCheck ? all('unsupported-graph', cause.message) : all('invalid-graph');
    }
  }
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
  return partial ? results.map((result) => ({ ...result, ...partial })) : results;
}

export type EvaluationComparison = {
  original: GraphBuilderExampleResult;
  draft: GraphBuilderExampleResult;
  changedOutputs?: string[];
  protectedUnavailable: boolean;
  originalReason?: string;
  draftReason?: string;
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

function summarize(graph: NodeGraph, results: ExampleResult[], targets?: readonly GraphId[]): GraphBuilderExampleCheck {
  if (!results.length) return { status: 'no-examples' };
  const diagnostics: GraphDiagnostic[] = [];
  for (const [index, { status: result, issue }] of results.entries()) {
    if (result === 'unsupported-graph' || result === 'passed') continue;
    const graphId = targets?.[index] ?? graph.metadata?.id;
    diagnostics.push({
      // A different failing port is progress. Node replacements alone are not.
      // Missing ports contribute only their direction and count, never a private key.
      diagnosticKey: toBoundedGraphBuilderIdentifier(
        ['example', index, result, issue?.port].filter((part) => part !== undefined).join(':'),
      ),
      ...(issue?.nodeId ? { nodeId: toBoundedGraphBuilderIdentifier(issue.nodeId) } : {}),
      ruleId: 'example-' + result,
      rulesVersion: 'graph-examples-v2',
      severity: 'error',
      verification: 'verified',
      ...(graphId ? { graphId } : {}),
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
  examples: readonly (Example & { graphId?: GraphId })[],
) {
  const targets = examples.map((row) => row.graphId ?? activeGraphId);
  // Only share preflight when the requested components match. An unsupported
  // output from another suite must not hide a failure on an independent branch.
  const groups = new Map<string, number[]>();
  targets.forEach((id, i) => {
    const key = JSON.stringify([id, ...Object.keys(examples[i]!.outputs).sort()]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(i);
  });
  const outputs = new Map(
    [...new Set(targets)].map((id) => [
      id,
      Object.fromEntries(
        original[id]!.nodes.filter((node): node is GraphOutputNode => node.type === 'graphOutput').map(({ data }) => [
          data.id,
          { type: data.dataType },
        ]),
      ),
    ]),
  );
  const run = async (graphs: Project['graphs'], signal: AbortSignal) => {
    const results: ExampleResult[] = [];
    for (const indexes of groups.values()) {
      const id = targets[indexes[0]!]!;
      const rows = await runExamples(
        graphs[id] ?? null,
        indexes.map((i) => examples[i]!),
        signal,
        { graphs, originalOutputs: outputs.get(id), requireFullTree: false },
      );
      indexes.forEach((i, j) => {
        results[i] = rows[j]!;
      });
    }
    return results;
  };
  let baseline: ExampleResult[] | undefined;
  return async (draft: Pick<Project, 'graphs'>, signal: AbortSignal): Promise<GraphBuilderExampleCheck> => {
    if (!baseline) {
      const checked = await run(original, signal);
      signal.throwIfAborted();
      baseline = checked;
    }
    const results = await run(draft.graphs, signal);
    signal.throwIfAborted();
    const comparisons = results.map((result, index): EvaluationComparison => {
      const id = targets[index]!;
      const candidate = draft.graphs[id]!;
      const originalOutputs = outputs.get(id)!;
      const before = baseline![index]!;
      const expected = examples[index]!.outputs;
      const changedOutputs: string[] | undefined = before.actual && result.actual ? [] : undefined;
      let protectedUnavailable = false;
      for (const id of Object.keys(originalOutputs)) {
        if (
          (before.checkedOutputs && !before.checkedOutputs.has(id)) ||
          (result.checkedOutputs && !result.checkedOutputs.has(id))
        ) {
          if (!Object.hasOwn(expected, id)) protectedUnavailable = true;
          continue;
        }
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
      return {
        original: before.status,
        draft: result.status,
        changedOutputs,
        protectedUnavailable,
        originalReason: before.reason,
        draftReason: result.reason,
      };
    });
    const check = summarize(original[activeGraphId]!, results, targets);
    if (check.status === 'passed' && comparisons.some((c) => c.protectedUnavailable || c.draftReason))
      return { status: 'unsupported', comparisons };
    return { ...check, comparisons };
  };
}
