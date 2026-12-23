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
import { compareGraphLayout } from './deterministicGraphLayout.js';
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
    function report(ruleId: string, message: string, evidence: unknown, portId?: string, settingPath?: string) {
      const key = graphBuilderStringTupleKey(graphId, nodeId, type, ruleId, portId ?? settingPath ?? '');
      findings.set(key, {
        evidence,
        diagnostic: {
          diagnosticKey: toBoundedGraphBuilderIdentifier(key),
          ruleId,
          rulesVersion: 'draft-verification-v2',
          graphId,
          nodeId,
          severity: 'error',
          ...(settingPath ? { settingPath } : {}),
          verification: ruleId === 'unverified-node' ? 'unverified' : 'verified',
          message,
          ...(portId ? { portId: toBoundedGraphBuilderIdentifier(portId) } : {}),
        },
      });
    }
    if (node.disabled) {
      if (type === 'graphOutput')
        report('disabled-graph-output', 'Enable the Graph Output so it can return a value.', node.data);
      continue;
    }
    if (!catalog.canResolveNodeType(type)) {
      report('unverified-node', 'This node has no captured port adapter. Its inputs could not be checked.', node.data);
      continue;
    }
    const data = (node.data ?? {}) as Record<string, unknown>;
    for (const { key, value } of catalog.invalidSettings(node, project)) {
      report(
        'invalid-settings',
        'Check the type and allowed values of the setting "' + key + '".',
        value,
        undefined,
        key,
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
    const wires = incident.get(nodeId)!;
    const connected = new Set(
      wires
        .filter((w) => w.inputNodeId === nodeId && nodes[w.outputNodeId] && !nodes[w.outputNodeId]!.disabled)
        .map((w) => String(w.inputId)),
    );
    function missingSupply(port: string, input?: NodeInputDefinition) {
      return {
        input: input && [input.dataType, !!input.required, !!input.coerced],
        suppliers: wires
          .filter((w) => w.inputNodeId === nodeId && w.inputId === port)
          .map((w) => [w.outputNodeId, w.outputId, nodes[w.outputNodeId]?.type]),
      };
    }
    if (type === 'passthrough') {
      for (const wire of wires) {
        if (wire.outputNodeId !== nodeId) continue;
        const channel = wire.outputId.replace(/^output/, 'input');
        if (!connected.has(channel))
          report(
            'missing-passthrough-input',
            'Connect ' + channel + ' to supply the corresponding Passthrough output.',
            {
              ...missingSupply(channel),
              consumers: wires
                .filter((w) => w.outputNodeId === nodeId && w.outputId === wire.outputId)
                .map(graphBuilderConnectionKey)
                .sort(),
            },
            channel,
          );
      }
    }
    if (type === 'graphOutput' && !connected.has('value')) {
      report(
        'disconnected-graph-output',
        'Connect an enabled source to the value port of this Graph Output.',
        { ...missingSupply('value'), id: data.id, type: data.dataType },
        'value',
      );
    }
    if (node.isConditional && !connected.has('$if')) {
      report(
        'missing-condition',
        'Connect the conditional input or turn off conditional execution.',
        missingSupply('$if'),
        '$if',
      );
    }
    try {
      const inputs = context.inputs(node, wires, nodes, project);
      for (const input of findMissingRequiredInputs(inputs, (id) => connected.has(id))) {
        report(
          'missing-required-input',
          'Connect an enabled source to the required input "' + String(input.id).slice(0, 160) + '".',
          missingSupply(input.id, input),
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
    if (old && diagnostic.verification === 'verified' && deepEqual(evidence, old.evidence)) {
      diagnostic.severity = 'warning';
      diagnostic.message = 'Pre-existing issue. ' + diagnostic.message;
    }
    return diagnostic;
  });
}

// Compare the complete graphs, even for a settings-only or wiring edit.
export function reviewGraphDesign(
  graphId: GraphId,
  base: NodeGraph,
  draft: NodeGraph,
  resolveBase: PortResolver,
  resolveDraft: PortResolver,
): GraphDiagnostic[] {
  const existing = new Map(base.nodes.map((n) => [n.id, n]));
  const added = draft.nodes.filter((n) => !existing.has(n.id));
  const moved = draft.nodes.filter(({ id, visualData: { x, y } }) => {
    const old = existing.get(id)?.visualData;
    return old && (old.x !== x || old.y !== y);
  });
  const findings: GraphDiagnostic[] = [];
  const advise = (ruleId: string, message: string) =>
    findings.push({
      diagnosticKey: toBoundedGraphBuilderIdentifier(ruleId + ':' + graphId),
      ruleId,
      graphId,
      message,
      rulesVersion: 'design-v2',
      severity: 'warning',
      verification: 'unverified',
    });
  if (moved.length)
    advise('layout-movement', 'Existing cards moved: ' + moved.length + '. Check their positions in Graph.');
  const layout = compareGraphLayout(base, draft, resolveBase, resolveDraft);
  if (!layout)
    advise('layout-unmeasured', 'Layout comparison skipped above 256 nodes or 512 wires. Inspect the canvas manually.');
  else {
    if (layout.incomplete)
      advise('layout-unmeasured', 'Some ports or endpoints could not be resolved. Layout estimates are incomplete.');
    if (layout.overlaps)
      advise('layout-overlap', 'Estimated new card overlaps: ' + layout.overlaps + '. Inspect spacing in Graph.');
    if (layout.obstructions)
      advise(
        'layout-obstruction',
        'Estimated new wire crossings behind cards: ' + layout.obstructions + '. Inspect routing in Graph.',
      );
    if (layout.backward)
      advise(
        'layout-backward',
        'New backward routes: ' +
          layout.backward +
          '. Check for crowding. Only forward routes are checked for obstructions.',
      );
  }

  const prior = decisionSignatures(base);
  const decisions = decisionSignatures(draft);
  const seen = new Map<string, NodeId>();
  for (const [id, key] of decisions) {
    const peer = seen.get(key);
    if (peer && (prior.get(peer) !== key || prior.get(id) !== key)) {
      advise(
        'design-duplicate',
        'Nodes ' +
          peer +
          ' and ' +
          id +
          ' repeat the same decision with identical inputs. Consider sharing one result.',
      );
      break;
    }
    seen.set(key, id);
  }
  const addedDecisions = added.filter((n) => isDecision(n)).length;
  if (added.length >= 32 && addedDecisions >= 8 && !added.some((n) => n.type === 'subGraph')) {
    advise(
      'design-complexity',
      'This graph adds ' +
        added.length +
        ' nodes and ' +
        addedDecisions +
        ' decisions without helpers. Consider separating independent responsibilities if allowed.',
    );
  }
  return findings;
}

function isDecision(node: ChartNode) {
  return !node.disabled && ['compare', 'if', 'ifElse', 'match'].includes(node.type);
}

function decisionSignatures(graph: NodeGraph) {
  const inputs = new Map<NodeId, string[]>();
  for (const wire of graph.connections) {
    const ports = inputs.get(wire.inputNodeId) ?? [];
    ports.push(JSON.stringify([wire.inputId, wire.outputNodeId, wire.outputId]));
    inputs.set(wire.inputNodeId, ports);
  }
  const signatures = new Map<NodeId, string>();
  for (const node of graph.nodes) {
    const inbound = inputs.get(node.id);
    if (!inbound || !isDecision(node) || node.isConditional || node.isSplitRun) continue;
    signatures.set(node.id, canonicalGraphBuilderAuthoringStringify([node.type, node.data, inbound.sort()]));
  }
  return signatures;
}
