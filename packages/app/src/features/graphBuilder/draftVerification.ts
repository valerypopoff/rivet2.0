import {
  compileDataBusTopology,
  findMissingRequiredInputs,
  hasValidNodeSourceSyntax,
  type ChartNode,
  type GraphId,
  type NodeConnection,
  type NodeGraph,
  type NodeId,
  type NodeInputDefinition,
} from '@valerypopoff/rivet2-core';
import deepEqual from 'fast-deep-equal';
import {
  canonicalGraphBuilderAuthoringStringify,
  graphBuilderConnectionKey,
  graphBuilderStringTupleKey,
  toBoundedGraphBuilderIdentifier,
  type GraphBuilderAuthoringProject,
  type GraphDiagnostic,
} from '../../domain/graphBuilder/index.js';
import { estimateObstructions } from './deterministicGraphLayout.js';
import type { PortResolver } from './graphGeometry.js';
import type { GraphBuilderAuthoringCatalogSnapshot } from './authoringCatalog.js';

type Context = {
  graphId: GraphId;
  catalog: GraphBuilderAuthoringCatalogSnapshot;
  effectiveNodes(project: GraphBuilderAuthoringProject, nodes: readonly ChartNode[]): Record<NodeId, ChartNode>;
  inputs(
    node: ChartNode,
    incident: NodeConnection[],
    nodes: Record<NodeId, ChartNode>,
    project: GraphBuilderAuthoringProject,
  ): readonly NodeInputDefinition[];
};

// Evidence stays local. In particular, a different, still-invalid script must not
// inherit an exemption just because it occupies the same node as a broken one.
type Finding = { diagnostic: GraphDiagnostic; evidence: unknown };

function inspect(project: GraphBuilderAuthoringProject, context: Context): Map<string, Finding> {
  const { graphId, catalog } = context;
  const graph = project.graphs[graphId]!;
  const nodes = context.effectiveNodes(project, graph.nodes);
  const { executionNodes, connections } = compileDataBusTopology({
    graphNodes: graph.nodes.map((node) => nodes[node.id]!),
    connections: graph.connections,
  });
  const incident = new Map(executionNodes.map((node) => [node.id, [] as NodeConnection[]]));
  for (const wire of connections) {
    incident.get(wire.inputNodeId)?.push(wire);
    if (wire.inputNodeId !== wire.outputNodeId) incident.get(wire.outputNodeId)?.push(wire);
  }

  const findings = new Map<string, Finding>();
  for (const node of executionNodes) {
    const { type, id: nodeId } = node;
    function report(
      ruleId: string,
      message: string,
      evidence?: unknown,
      portId?: string,
      severity: GraphDiagnostic['severity'] = 'error',
    ) {
      const key = graphBuilderStringTupleKey(graphId, nodeId, type, ruleId, portId ?? '');
      findings.set(key, {
        evidence,
        diagnostic: {
          diagnosticKey: toBoundedGraphBuilderIdentifier(key),
          ruleId,
          rulesVersion: 'draft-verification-v1',
          graphId,
          nodeId,
          severity,
          verification: ruleId === 'unverified-node' ? 'unverified' : 'verified',
          message,
          ...(portId ? { portId: toBoundedGraphBuilderIdentifier(portId) } : {}),
        },
      });
    }
    if (node.disabled) {
      if (type === 'graphOutput') report('disabled-graph-output', 'Enable the Graph Output so it can return a value.');
      continue;
    }
    if (!catalog.canResolveNodeType(type)) {
      report('unverified-node', 'This node has no captured port adapter. Its inputs could not be checked.', node.data);
      continue;
    }
    const data = (node.data ?? {}) as Record<string, unknown>;
    const invalid = catalog.invalidSettings(node, project);
    if (invalid.length) {
      report(
        'invalid-settings',
        'Check the types and allowed values of these settings against the node template: ' +
          invalid.slice(0, 8).join(', ') +
          '.',
        data,
      );
    }
    if (type === 'codeNew' || type === 'code' || type === 'expression' || type === 'jsMap' || type === 'jsFilter') {
      const field =
        type === 'expression' ? 'expression' : type === 'jsMap' || type === 'jsFilter' ? 'callbackBody' : 'code';
      const source = data[field];
      if (typeof source !== 'string' || !hasValidNodeSourceSyntax(type, source)) {
        report('invalid-source', 'Fix the JavaScript syntax in ' + field + ' on this ' + type + ' node.', source);
      }
    }
    if (
      type === 'subGraph' &&
      !data.targetProjectId &&
      (typeof data.graphId !== 'string' || !Object.hasOwn(project.graphs, data.graphId))
    ) {
      report('missing-subgraph', 'Choose an existing graph for this Subgraph node.', data.graphId);
    }
    const wires = incident.get(nodeId)!;
    const connected = new Set(
      wires
        .filter((w) => w.inputNodeId === nodeId && nodes[w.outputNodeId] && !nodes[w.outputNodeId]!.disabled)
        .map((w) => String(w.inputId)),
    );
    if (type === 'passthrough') {
      for (const wire of wires) {
        if (wire.outputNodeId !== nodeId) continue;
        const channel = wire.outputId.replace(/^output/, 'input');
        if (!connected.has(channel))
          report(
            'missing-passthrough-input',
            'Connect ' + channel + ' to supply the corresponding Passthrough output.',
            undefined,
            channel,
          );
      }
    }
    if (type === 'graphOutput' && !connected.has('value')) {
      report(
        'disconnected-graph-output',
        'Connect an enabled source to the value port of this Graph Output.',
        undefined,
        'value',
      );
    }
    if (node.isConditional && !connected.has('$if')) {
      report('missing-condition', 'Connect the conditional input or turn off conditional execution.', undefined, '$if');
    }
    try {
      const inputs = context.inputs(node, wires, nodes, project);
      if (type === 'subGraph' && !data.targetProjectId && typeof data.graphId === 'string') {
        for (const input of inputs) {
          if (input.id === '$if' || connected.has(input.id)) continue;
          const source = project.graphs[data.graphId as GraphId]?.nodes.find(
            (n) => n.type === 'graphInput' && (n.data as { id: string }).id === input.id,
          )?.data as { defaultValue?: unknown; useDefaultValueInput?: boolean } | undefined;
          if (source && source.defaultValue == null && !source.useDefaultValueInput)
            report(
              'unwired-helper-input',
              'Subgraph input "' + input.id + '" is unwired and will use its default. Check that this is intentional.',
              undefined,
              input.id,
              'warning',
            );
        }
      }
      for (const input of findMissingRequiredInputs(inputs, (id) => connected.has(id))) {
        report(
          'missing-required-input',
          'Connect an enabled source to the required input "' + String(input.id).slice(0, 160) + '".',
          undefined,
          input.id,
        );
      }
    } catch {
      report('unverified-node', 'Check this node’s settings. Its input definitions could not be resolved.', node.data);
    }
  }
  return findings;
}

export function verifyDraftGraph(
  base: GraphBuilderAuthoringProject,
  draft: GraphBuilderAuthoringProject,
  context: Context,
): GraphDiagnostic[] {
  const current = inspect(draft, context);
  if (!current.size) return [];
  // An uncompilable original topology cannot establish a safe baseline.
  let previous: Map<string, Finding> | undefined;
  try {
    previous = inspect(base, context);
  } catch {
    /* keep all candidate findings blocking */
  }
  return [...current].map(([key, { diagnostic, evidence }]) => {
    const old = previous?.get(key);
    if (old && deepEqual(evidence, old.evidence)) {
      diagnostic.severity = 'warning';
      diagnostic.message = 'Pre-existing issue. ' + diagnostic.message;
    }
    return diagnostic;
  });
}

// A wider grant permits changes in separate branches. Flag those edits for
// human review without inferring intent or blocking a deliberate rewrite.
export function reviewBranchChanges(
  graphId: GraphId,
  base: NodeGraph,
  draft: NodeGraph,
  selection: readonly NodeId[],
): GraphDiagnostic[] {
  const current = new Map(draft.nodes.map((node) => [node.id, node]));
  const original = new Map(base.nodes.map((node) => [node.id, node]));
  const changed = new Set<NodeId>();
  for (const [id, node] of original) if (!deepEqual(node, current.get(id))) changed.add(id);
  for (const id of current.keys()) if (!original.has(id)) changed.add(id);

  const before = new Set(base.connections.map(graphBuilderConnectionKey));
  const after = new Set(draft.connections.map(graphBuilderConnectionKey));
  const adjacent = new Map<NodeId, NodeId[]>();
  const link = (a: NodeId, b: NodeId) => {
    if (!adjacent.has(a)) adjacent.set(a, []);
    adjacent.get(a)!.push(b);
  };
  for (const wire of [...base.connections, ...draft.connections]) {
    const key = graphBuilderConnectionKey(wire);
    if (before.has(key) !== after.has(key)) {
      changed.add(wire.inputNodeId);
      changed.add(wire.outputNodeId);
    }
    link(wire.inputNodeId, wire.outputNodeId);
    link(wire.outputNodeId, wire.inputNodeId);
  }
  const firstExistingChange = [...changed].find((id) => original.has(id));
  if (!selection.length && !firstExistingChange) return [];
  const related = new Set(selection.length ? selection : [firstExistingChange!]);
  for (const id of related) {
    for (const next of adjacent.get(id) ?? []) related.add(next);
  }
  const outside = [...changed].find((id) => !related.has(id));
  if (!outside) return [];
  const ruleId = selection.length ? 'outside-selection' : 'separate-branches';
  return [
    {
      diagnosticKey: toBoundedGraphBuilderIdentifier(ruleId + ':' + graphId),
      ruleId,
      nodeId: outside,
      rulesVersion: 'draft-verification-v1',
      graphId,
      severity: 'warning',
      verification: 'unverified',
      message: selection.length
        ? 'Review changes in a branch separate from the selected nodes.'
        : 'Review changes to nodes or connections across separate branches.',
    },
  ];
}

// Restrict advice to the generated part of the graph. The hints describe
// observable structure, never require a particular business decomposition.
export function reviewGraphDesign(
  graphId: GraphId,
  base: NodeGraph,
  draft: NodeGraph,
  resolve: PortResolver,
): GraphDiagnostic[] {
  const existing = new Set(base.nodes.map((n) => n.id));
  const added = draft.nodes.filter((n) => !existing.has(n.id));
  if (!added.length) return [];
  const findings: GraphDiagnostic[] = [];
  const advise = (ruleId: string, message: string) =>
    findings.push({
      diagnosticKey: toBoundedGraphBuilderIdentifier(ruleId + ':' + graphId),
      ruleId,
      graphId,
      message,
      rulesVersion: 'design-v1',
      severity: 'warning',
      verification: 'unverified',
    });
  const obstructions = estimateObstructions(draft, new Set(added.map((n) => n.id)), resolve);
  if (obstructions)
    advise('layout-obstruction', 'Estimated wires crossing cards: ' + obstructions + '. Inspect the layout in Graph.');
  if (obstructions === undefined)
    advise('layout-unmeasured', 'This graph exceeds the wire inspection limit. Review the layout manually.');

  const decisions = added.filter((n) => ['compare', 'if', 'ifElse', 'match'].includes(n.type) && !n.disabled);
  const inputs = new Map<NodeId, string[]>();
  for (const wire of draft.connections) {
    const ports = inputs.get(wire.inputNodeId) ?? [];
    ports.push(JSON.stringify([wire.inputId, wire.outputNodeId, wire.outputId]));
    inputs.set(wire.inputNodeId, ports);
  }
  const seen = new Map<string, NodeId>();
  for (const node of decisions) {
    const inbound = inputs.get(node.id);
    if (!inbound || node.isConditional || node.isSplitRun) continue;
    const key = canonicalGraphBuilderAuthoringStringify([node.type, node.data, inbound.sort()]);
    const peer = seen.get(key);
    if (peer) {
      advise(
        'design-duplicate',
        'Nodes ' +
          peer +
          ' and ' +
          node.id +
          ' repeat the same decision with identical inputs. Consider sharing one result.',
      );
      break;
    }
    seen.set(key, node.id);
  }
  if (added.length >= 32 && decisions.length >= 8 && !added.some((n) => n.type === 'subGraph')) {
    advise(
      'design-complexity',
      'This graph adds ' +
        added.length +
        ' nodes and ' +
        decisions.length +
        ' decisions without helpers. Consider separating independent responsibilities if allowed.',
    );
  }
  return findings;
}
