import type { GraphId, NodeId, PortId } from '@valerypopoff/rivet2-core';
import {
  parseGraphBuilderTransactionalDecision,
  type ComposeDecision,
  type CompositionEdit,
  type GraphDiagnostic,
  type GraphBuilderAuthoringProject,
} from '../../domain/graphBuilder/index.js';
import type { GraphBuilderAuthoringCatalogSnapshot } from './authoringCatalog.js';
import type { AppGraphBuilderAuthoringSemantics } from './authoringSemantics.js';

export type RejectedComposition = { patchId: string; proposal: ComposeDecision };

// A correction replaces just one record. The combined proposal must still pass
// every protocol limit and the same transaction checks as a fresh submission.
export function recoverComposition(edit: CompositionEdit, rejected?: RejectedComposition): ComposeDecision {
  if (edit.type === 'compose') return edit;
  if (!rejected || rejected.patchId !== edit.patchId || rejected.proposal.baseRevision !== edit.baseRevision)
    throw new Error('Only the last rejected composition at this revision can be repaired. Submit a fresh composition.');
  const proposal = structuredClone(rejected.proposal);
  const graph = proposal.graphs.find((g) => g.target === edit.target);
  if (!graph) throw new Error('Unknown graph target in composition repair.');
  const replacement = edit.replacement;
  if ('id' in replacement) {
    const index = graph.nodes.findIndex((n) => n.id === replacement.id);
    if (index < 0) throw new Error('Replace a node by its original graph-local ID.');
    graph.nodes[index] = replacement;
  } else {
    if (replacement.index >= graph.connections.length)
      throw new Error('Replace a connection by its original zero-based index.');
    graph.connections[replacement.index] = replacement.connection;
  }
  proposal.complete = edit.complete ?? false;
  try {
    return parseGraphBuilderTransactionalDecision(proposal) as ComposeDecision;
  } catch {
    throw new Error('Repaired composition exceeds the decision limits. Submit a smaller batch.');
  }
}

// A rejected helper ID is ephemeral. Return the submitted graph alias and
// offending connection so the next turn can repair it without the full body.
export function compositionDiagnostic(
  diagnostic: GraphDiagnostic,
  graph?: ComposeDecision['graphs'][number],
): GraphDiagnostic {
  if (!graph) return diagnostic;
  const { nodeId, portId } = diagnostic;
  const index =
    portId === undefined
      ? -1
      : graph.connections.findIndex(
          ([from, out, to, input]) => (from === nodeId && out === portId) || (to === nodeId && input === portId),
        );
  const hint = index < 0 ? '' : ' Connection ' + index + ' ' + JSON.stringify(graph.connections[index]);
  return {
    ...diagnostic,
    repairHint: ('Target ' + graph.target + '.' + hint + ' ' + (diagnostic.repairHint ?? '')).trim().slice(0, 2000),
  };
}

// Mutates only the private candidate. Allocate all graphs before nodes and
// all nodes before resolving dynamic ports, independent of submission order.
export function composeGraphs(
  project: GraphBuilderAuthoringProject,
  graphs: ComposeDecision['graphs'],
  resolve: (target: string) => GraphId,
  catalog: GraphBuilderAuthoringCatalogSnapshot,
  semantics: AppGraphBuilderAuthoringSemantics,
) {
  for (const spec of graphs) {
    const graph = project.graphs[resolve(spec.target)]!;
    const ids = new Set(graph.nodes.map((n) => n.id));
    for (const node of spec.nodes) {
      const id = node.id as NodeId;
      const where = spec.target + ' node ' + id + ' (' + node.type + ')';
      if (!/^[A-Za-z0-9_-]+$/.test(id) || Object.hasOwn(Object.prototype, id) || id === 'prototype' || ids.has(id))
        throw new Error(where + ': use a unique graph-local ID containing letters, digits, hyphens or underscores.');
      ids.add(id);
      const choice = catalog.resolveAuthoringChoiceId(node.type);
      if (!choice) throw new Error(where + ': unknown node type. Request a template.');
      if (node.title !== undefined && (!node.title.trim() || node.title.length > 256))
        throw new Error(where + ': supply a nonempty title up to 256 characters, or omit it.');
      const settings = { ...node.settings };
      if (node.call !== undefined) {
        if (choice !== 'registered:subGraph' || Object.hasOwn(settings, 'graphId'))
          throw new Error(where + ': call is only for subGraph and replaces settings.graphId.');
        settings.graphId = resolve(node.call);
      }
      try {
        const created = catalog.createNode({
          authoringChoiceId: choice,
          allocatedNodeId: id,
          project,
          settings,
          forTemplate: true,
        });
        if (node.title !== undefined) created.title = node.title;
        graph.nodes.push(created);
      } catch {
        throw new Error(
          where + ': unsupported template or settings. Request its configured template or use an exact document edit.',
        );
      }
    }
  }
  for (const spec of graphs) {
    const graphId = resolve(spec.target);
    const graph = project.graphs[graphId]!;
    const port = (id: string, ref: string | number, side: 'inputs' | 'outputs'): PortId => {
      if (typeof ref === 'string') return ref as PortId;
      const resolved = semantics.resolveRichPorts({ project, graphId, nodeId: id as NodeId })[side][ref];
      if (!resolved) throw new Error('Invalid port index.');
      return resolved.id;
    };
    for (const [index, [from, out, to, input]] of spec.connections.entries()) {
      try {
        graph.connections.push({
          outputNodeId: from as NodeId,
          outputId: port(from, out, 'outputs'),
          inputNodeId: to as NodeId,
          inputId: port(to, input, 'inputs'),
        });
      } catch {
        throw new Error(
          spec.target + ' connection ' + index + ': cannot resolve the port index on the configured node.',
        );
      }
    }
  }
}
