import type { ChartNode, GraphId, NodeGraph, NodeId } from '@valerypopoff/rivet2-core';
import deepEqual from 'fast-deep-equal';
import {
  graphBuilderConnectionKey,
  graphBuilderStringTupleKey,
  toBoundedGraphBuilderIdentifier,
  type GraphDiagnostic,
} from '../../domain/graphBuilder/index.js';
import { AI_ASSIST_GENERATOR_CHAT_NODE_TYPE } from '../../utils/aiAssistGeneratorPorts.js';
import type { GraphDependencyIndex } from '../../utils/graphDependencyDiscovery.js';
import { requestedNodes, type GraphCall, type ProjectCalls } from './helperGraphs.js';

const IMPACT_VERSION = 'impact-v1';

export function isImpactDiagnostic(issue: GraphDiagnostic) {
  return issue.rulesVersion === IMPACT_VERSION;
}

export function isScriptNode(type: string) {
  return type === 'codeNew' || type === 'code' || type === 'expression' || type === 'jsMap' || type === 'jsFilter';
}

function executionSettings({ title, description, visualData, variants, ...runtime }: ChartNode) {
  return runtime;
}

export function behavior(graph: NodeGraph) {
  return [graph.connections.map(graphBuilderConnectionKey), graph.nodes.map(executionSettings)];
}

// Only host-owned labels enter findings. Never interpolate a configured URL,
// body, header, tool argument or arbitrary key from a project.
const operations = new Map<string, string>([
  ['queryWorkflowEvents', 'Workflow event query'],
  ['httpCall', 'HTTP request'],
  ['recordWorkflowEvent', 'Workflow event logging'],
  ['raiseEvent', 'Event emission'],
  ['reportProgress', 'Progress reporting'],
  ['setGlobal', 'Global write'],
  ['getStoredValue', 'Stored value read'],
  ['setStoredValue', 'Stored value write'],
  ['readFile', 'File read'],
  ['readAllFiles', 'File reads'],
  ['readDirectory', 'Directory listing'],
  ['vectorNearestNeighbors', 'Vector database search'],
  ['vectorStore', 'Vector database write'],
  ['getKnowledgeSourceStatus', 'Knowledge source lookup'],
  ['searchKnowledge', 'Knowledge search'],
  ['syncKnowledgeSource', 'Knowledge sync'],
  ['getAllDatasets', 'Dataset listing'],
  ['getDatasetRow', 'Dataset row read'],
  ['loadDataset', 'Dataset read'],
  ['datasetNearestNeighbors', 'Dataset search'],
  ['createDataset', 'Dataset creation'],
  ['appendToDataset', 'Dataset append'],
  ['replaceDataset', 'Dataset replacement'],
  ['llmChatV2', 'Model request'],
  [AI_ASSIST_GENERATOR_CHAT_NODE_TYPE, 'Model request'],
  ['llmProfile', 'Model profile'],
  ['chat', 'Model request'],
  ['chatLoop', 'Chat loop'],
  ['getEmbedding', 'Embedding request'],
  ['classifierEvaluate', 'Classifier request'],
  ['externalCall', 'External call'],
  ['mcpDiscovery', 'MCP discovery'],
  ['mcpGetPrompt', 'MCP prompt request'],
  ['mcpToolCall', 'MCP tool call'],
  ['gptFunction', 'Tool definition'],
  ['delegateFunctionCall', 'Tool dispatch'],
  ['abortGraph', 'Workflow cancellation'],
  ['startBackgroundBranch', 'Background execution'],
  ['cron', 'Scheduled call'],
  ['userInput', 'User interaction'],
  ['playAudio', 'Audio playback'],
  ['streamValue', 'Streaming'],
]);

function field(key: string): string | undefined {
  if (key === '$if' || key === 'if') return 'guard';
  if (/retry|retries/i.test(key)) return 'retries';
  if (/error|fail|fallback/i.test(key)) return 'error handling';
  if (/provider|profile/i.test(key)) return 'provider';
  if (/apiKey|credential|authentication/i.test(key)) return 'authentication';
  if (/model/i.test(key)) return 'model';
  if (/tool|function/i.test(key)) return 'tools';
  if (/url|endpoint/i.test(key)) return 'URL';
  if (/method/i.test(key)) return 'method';
  if (/header/i.test(key)) return 'headers';
  if (/body/i.test(key)) return 'body';
  if (/event-?name/i.test(key)) return 'event name';
  if (key === 'targetGraph' || key === 'graphId') return 'target workflow';
  if (key === 'skipUnusedOutputs') return 'output pruning';
  if (['key', 'value', 'data', 'prompt', 'name', 'schema', 'server', 'collection', 'namespace'].includes(key))
    return key;
}

function changedFields(old: ChartNode, node: ChartNode) {
  const fields = new Set<string>();
  if (old.isConditional !== node.isConditional) fields.add('guard');
  if (old.disabled !== node.disabled) fields.add('enabled state');
  if (
    old.isSplitRun !== node.isSplitRun ||
    old.splitRunMax !== node.splitRunMax ||
    old.isSplitSequential !== node.isSplitSequential ||
    old.splitRunConcurrency !== node.splitRunConcurrency
  )
    fields.add('split execution');
  const a = (old.data ?? {}) as Record<string, unknown>,
    b = (node.data ?? {}) as Record<string, unknown>;
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (!deepEqual(a[key], b[key])) fields.add(field(key) ?? 'settings');
  }
  return fields;
}

type Impact = {
  graphId: GraphId;
  node: ChartNode;
  observed: Set<string>;
  rewired: Set<string>;
  upstream: Set<string>;
  nested: boolean;
  direct: boolean;
};

// Upstream and downstream are separate walks. Never turn around at a
// common input and count all its other consumers as part of the selection.
function separateBranch(
  before: GraphDependencyIndex,
  after: GraphDependencyIndex,
  changed: Set<NodeId>,
  selection: readonly NodeId[],
) {
  const anchor = [...changed].find((id) => before.nodesById.has(id));
  const start = selection.length ? selection : anchor ? [anchor] : [];
  if (!start.length) return;
  const related = new Set<NodeId>();
  for (const index of [before, after]) {
    for (const upstream of [false, true]) {
      const pending = new Set(start);
      for (const id of pending) {
        related.add(id);
        const edges = upstream ? index.connectionsByInputNodeId : index.connectionsByOutputNodeId;
        for (const wire of edges.get(id) ?? []) pending.add(upstream ? wire.outputNodeId : wire.inputNodeId);
      }
    }
  }
  const outside = [...changed].find((id) => !related.has(id));
  if (!outside) return;
  return {
    ruleId: selection.length ? 'outside-selection' : 'separate-branches',
    graphId: after.graphId,
    nodeId: outside,
    message: selection.length
      ? 'Review a change outside the selected data paths.'
      : 'Review changes on separate data paths.',
  };
}

type ReviewContext = {
  activeGraphId: GraphId;
  changedGraphIds: readonly GraphId[];
  selectedNodeIds?: readonly NodeId[];
  canReadGraph?: (id: GraphId) => boolean;
  isFrozen?: (graphId: GraphId, nodeId: NodeId) => boolean;
  effectiveNode: (snapshot: ProjectCalls, node: ChartNode) => ChartNode;
  isPlugin: (type: string) => boolean;
};

export function reviewImpact(before: ProjectCalls, after: ProjectCalls, context: ReviewContext): GraphDiagnostic[] {
  const findings = new Map<string, GraphDiagnostic>();
  function report(
    { graphId, nodeId, ruleId, message }: { graphId: GraphId; nodeId: NodeId; ruleId: string; message: string },
    severity: GraphDiagnostic['severity'] = 'warning',
  ) {
    const readable = context.canReadGraph?.(graphId) ?? context.changedGraphIds.includes(graphId);
    const key = graphBuilderStringTupleKey(ruleId, graphId, readable ? nodeId : '');
    findings.set(key, {
      diagnosticKey: toBoundedGraphBuilderIdentifier(key),
      ruleId,
      graphId,
      ...(readable ? { nodeId } : {}),
      severity,
      verification: 'unverified',
      rulesVersion: IMPACT_VERSION,
      message: readable
        ? message
        : ruleId === 'frozen-output'
          ? 'A frozen result outside the shared context may hide this change. Check the caller before running.'
          : 'A workflow outside the shared context may be affected. Review its outputs and operations locally.',
    });
  }

  const impacts = new Map<string, Impact>();
  function impact(graphId: GraphId, node: ChartNode) {
    const key = graphBuilderStringTupleKey(graphId, node.id);
    if (!impacts.has(key))
      impacts.set(key, {
        graphId,
        node,
        observed: new Set(),
        rewired: new Set(),
        upstream: new Set(),
        nested: false,
        direct: false,
      });
    return impacts.get(key)!;
  }

  const roots = new Map<GraphId, Set<NodeId>>();
  for (const graphId of new Set(context.changedGraphIds)) {
    const old = before.project.graphs[graphId]?.nodes.length ? before.index(graphId) : undefined;
    const next = after.index(graphId);
    const changed = new Set<NodeId>();
    for (const id of new Set([...(old?.nodesById.keys() ?? []), ...next.nodesById.keys()])) {
      const a = old?.nodesById.get(id),
        b = next.nodesById.get(id);
      if (a && b && deepEqual(executionSettings(a), executionSettings(b))) continue;
      changed.add(id);
      const entry = impact(graphId, (b ?? a)!);
      entry.direct = true;
      if (!a || !b) entry.observed.add(b ? 'added' : 'removed');
      else for (const name of changedFields(a, b)) entry.observed.add(name);
    }
    // On an empty canvas or a new helper every operation is already an addition.
    if (!old) {
      if (changed.size) roots.set(graphId, changed);
      continue;
    }
    // A changed wire affects its consumer, not unrelated users of its source.
    for (const index of [old, next]) {
      const other = index === old ? next : old;
      for (const [id, wires] of index.connectionsByInputNodeId) {
        const node = index.nodesById.get(id);
        if (!node) continue;
        const retained = new Set(other.connectionsByInputNodeId.get(id)?.map(graphBuilderConnectionKey));
        for (const wire of wires) {
          if (retained.has(graphBuilderConnectionKey(wire))) continue;
          changed.add(id);
          // Changing a failure route also changes how the operation's errors
          // are handled. Do not mark its other outputs as changed.
          const source = index.nodesById.get(wire.outputNodeId);
          if (
            source &&
            ['requestError', 'requestFailed', 'runError', 'runFailed', 'error'].includes(wire.outputId) &&
            (operations.has(source.type) || (source.data as { useErrorOutput?: boolean })?.useErrorOutput)
          ) {
            impact(graphId, source).observed.add('error handling');
          }
          const name = field(wire.inputId) ?? 'input';
          const entry = impact(graphId, node);
          entry.rewired.add(wire.inputId);
          const replaced = other.firstValidInputConnections.get(id)?.has(wire.inputId);
          entry.observed.add(name + (replaced ? ' rewired' : index === old ? ' disconnected' : ' connected'));
        }
      }
    }
    // With output pruning the last consumer controls whether an operation
    // runs at all. A changed request set is itself an invocation change.
    const previous = new Map(before.calls(graphId).map((call) => [call.node.id, call.requestedOutputs]));
    for (const call of after.calls(graphId)) {
      const prior = previous.get(call.node.id);
      const requested = call.requestedOutputs;
      if (prior?.size === requested?.size && (!prior || [...prior].every((id) => requested!.has(id)))) continue;
      changed.add(call.node.id);
      const entry = impact(graphId, call.node);
      entry.observed.add('requested outputs');
      entry.direct = true;
    }
    if (!changed.size) continue;
    roots.set(graphId, changed);
    const separate = separateBranch(
      old,
      next,
      changed,
      graphId === context.activeGraphId ? context.selectedNodeIds ?? [] : [],
    );
    if (separate) report(separate);
  }
  if (!roots.size) return [];

  trace(before, roots, impact);
  trace(after, roots, impact);

  for (const { graphId, node, observed, upstream, nested } of impacts.values()) {
    const snapshot = after.index(graphId).nodesById.has(node.id) ? after : before;
    if (
      snapshot === after &&
      context.isFrozen?.(graphId, node.id) &&
      before.project.graphs[graphId] &&
      before.index(graphId).nodesById.has(node.id)
    ) {
      report({
        graphId,
        nodeId: node.id,
        ruleId: 'frozen-output',
        message: 'Frozen output may hide this change in the editor. Unfreeze the node before testing.',
      });
    }
    const { type } = context.effectiveNode(snapshot, node);
    const output = type === 'graphOutput';
    const unknown = isScriptNode(type) || context.isPlugin(type);
    const settingRisk = observed.has('error handling') || observed.has('retries');
    const label = output
      ? 'Graph output'
      : operations.get(type) ?? (unknown ? 'Custom operation' : settingRisk ? 'Execution policy' : undefined);
    if (!label || (output && (!before.project.graphs[graphId]?.nodes.length || (nested && !roots.has(graphId)))))
      continue;
    const facts = observed.size ? ' — ' + [...observed].sort().join(', ') : '';
    const potential = upstream.size ? ' Upstream changes may affect the ' + [...upstream].join(' and ') + '.' : '';
    const risk = unknown
      ? ' Behavior and side effects are unknown.'
      : nested
        ? ' A changed workflow call may affect whether this runs.'
        : output
          ? ' Verify the result.'
          : ' Review when and how it runs.';
    report(
      {
        graphId,
        nodeId: node.id,
        ruleId: output ? 'affected-output' : unknown ? 'unknown-effect' : 'affected-operation',
        message: label + facts + '.' + potential + risk,
      },
      output ? 'info' : 'warning',
    );
  }
  return [...findings.values()];
}

// Follow each version independently. Mixing edges from different versions
// would invent paths that never existed. Visit each node at most twice:
// from a real edit, or inside an invocation affected by a caller edit.
function trace(
  snapshot: ProjectCalls,
  roots: Map<GraphId, Set<NodeId>>,
  impact: (graphId: GraphId, node: ChartNode) => Impact,
) {
  const callers = new Map<GraphId, GraphCall[]>();
  const targets = new Map<string, (GraphCall & { target: GraphId })[]>();
  for (const id of snapshot.ids) {
    for (const call of snapshot.active(id)) {
      const sites = callers.get(call.target) ?? [];
      sites.push(call);
      callers.set(call.target, sites);
      const key = graphBuilderStringTupleKey(id, call.node.id);
      const invoked = targets.get(key) ?? [];
      invoked.push(call);
      targets.set(key, invoked);
    }
  }
  const simpleCall = (node: ChartNode, entry: Impact) =>
    node.type === 'subGraph' && !entry.direct && !node.isSplitRun && !node.isConditional;
  const queue = new Map<string, { graphId: GraphId; node: ChartNode; nested: boolean }>();
  const expanded = new Set<GraphId>();
  const visit = (graphId: GraphId, id: NodeId, nested: boolean, input?: string) => {
    const node = snapshot.index(graphId).nodesById.get(id);
    if (!node || node.disabled) return;
    const entry = impact(graphId, node);
    if (input && !entry.rewired.has(input)) entry.upstream.add(field(input) ?? 'input');
    if (nested) entry.nested = true;
    const key = graphBuilderStringTupleKey(graphId, id, String(nested));
    if (!queue.has(key)) queue.set(key, { graphId, node, nested });

    // Map each affected argument separately, even if another argument to
    // the same call was visited earlier via a shorter path.
    if (!nested && simpleCall(node, entry)) {
      const inputs = input ? [input] : entry.rewired;
      for (const call of targets.get(graphBuilderStringTupleKey(graphId, id)) ?? []) {
        const used = call.requestedOutputs && requestedNodes(snapshot.index(call.target), call.requestedOutputs);
        for (const port of inputs) {
          const target = snapshot.boundary(call.target).inputs.find((i) => i.portId === port)?.nodeId;
          if (target && (!used || used.has(target))) enqueueEffects(call, [target], used);
        }
      }
    }
  };

  // A changed invocation may affect even a helper with no return value.
  // Limit nested review to requested paths and never spread a caller's
  // own argument change to other users of the same helper.
  function enqueueEffects(call: GraphCall & { target: GraphId }, from?: NodeId[], used?: Set<NodeId>) {
    const { target, requestedOutputs } = call;
    if (expanded.has(target)) return;
    const index = snapshot.index(target);
    const allowed = used ?? (requestedOutputs && requestedNodes(index, requestedOutputs));
    if (!from && !allowed) expanded.add(target);
    const nodes = new Set(from ?? allowed ?? index.nodesById.keys());
    for (const id of nodes) {
      if (index.nodesById.get(id)?.disabled) continue;
      visit(target, id, true);
      if (from)
        for (const edge of index.connectionsByOutputNodeId.get(id) ?? []) {
          if (!allowed || allowed.has(edge.inputNodeId)) nodes.add(edge.inputNodeId);
        }
    }
  }

  for (const [id, seeds] of roots) if (snapshot.project.graphs[id]) for (const seed of seeds) visit(id, seed, false);
  for (const { graphId, node, nested } of queue.values()) {
    if (!nested)
      for (const wire of snapshot.index(graphId).connectionsByOutputNodeId.get(node.id) ?? [])
        visit(graphId, wire.inputNodeId, false, wire.inputId);
    if (nested || !simpleCall(node, impact(graphId, node))) {
      for (const call of targets.get(graphBuilderStringTupleKey(graphId, node.id)) ?? []) enqueueEffects(call);
    }
    if (nested || node.type !== 'graphOutput') continue;
    const port = snapshot.boundary(graphId).outputs.find((output) => output.nodeId === node.id)?.portId;
    for (const caller of callers.get(graphId) ?? []) {
      for (const wire of snapshot.index(caller.graphId).connectionsByOutputNodeId.get(caller.node.id) ?? []) {
        if (caller.node.type === 'subGraph' && wire.outputId !== port) continue;
        visit(caller.graphId, wire.inputNodeId, false, wire.inputId);
      }
    }
  }
}
