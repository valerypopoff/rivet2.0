import type { GraphId, NodeId, PortId } from '@valerypopoff/rivet2-core';
import {
  graphBuilderConnectionKey,
  graphBuilderStringTupleKey,
  parseGraphBuilderDecision,
  type ComposeDecision,
  type CompositionEdit,
  type GraphDiagnostic,
  type GraphBuilderAuthoringProject,
} from '../../domain/graphBuilder/index.js';
import { isGeneratedPort } from './nodeEdits.js';
import { GraphBuilderSettingError, type GraphBuilderAuthoringCatalogSnapshot } from './authoringCatalog.js';
import type { AppGraphBuilderAuthoringSemantics } from './authoringSemantics.js';

function compositionSettingError(where: string, error: unknown) {
  const reason =
    error instanceof GraphBuilderSettingError
      ? error.message
      : 'Unsupported template or settings. Request the configured template.';
  return new Error(where + ': ' + reason);
}

type NodeUpdate = NonNullable<ComposeDecision['graphs'][number]['updates']>[number];

function hasUpdateFields({ id, settings, ...fields }: NodeUpdate) {
  return Object.keys(fields).length > 0 || Object.keys(settings ?? {}).length > 0;
}

// A correction replaces just one record. The combined proposal must still pass
// every protocol limit and the same transaction checks as a fresh submission.
export function repairComposition(
  original: ComposeDecision,
  edit: Exclude<CompositionEdit, ComposeDecision>,
): ComposeDecision {
  const proposal = structuredClone(original);
  const graph = proposal.graphs.find((g) => g.target === edit.target);
  if (!graph) throw new Error('Unknown graph target in composition repair.');
  const replacement = edit.replacement;
  if ('id' in replacement) {
    const index = graph.nodes.findIndex((n) => n.id === replacement.id);
    if (index < 0) throw new Error('Replace a node by its original graph-local ID.');
    graph.nodes[index] = replacement;
  } else if ('settingIndex' in replacement) {
    const records = [...graph.nodes, ...(graph.updates ?? [])].filter((node) => node.id === replacement.nodeId);
    const settings = records.length === 1 ? records[0]!.settings : undefined;
    const key = settings && Object.keys(settings)[replacement.settingIndex];
    if (!settings || key === undefined) throw new Error('Choose a single original node and its reported settingIndex.');
    if (replacement.value === undefined) {
      delete settings[key];
      // Drop only the update emptied by this repair. An addition still creates a node.
      if (graph.updates)
        graph.updates = graph.updates.filter((update) => update.id !== replacement.nodeId || hasUpdateFields(update));
    } else settings[key] = replacement.value;
  } else {
    if (replacement.index >= graph.connections.length)
      throw new Error('Replace a connection by its original zero-based index.');
    graph.connections[replacement.index] = replacement.connection;
  }
  proposal.complete = edit.complete ?? false;
  try {
    return parseGraphBuilderDecision(proposal) as ComposeDecision;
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

export type GraphComposition = {
  targets: ReadonlyMap<GraphId, ComposeDecision['graphs'][number]>;
  resolve: (target: string) => GraphId;
};

// Work from the submitted revision. No implicit wire removal, input eviction
// or node replacement. Survivors keep their original order and metadata.
export function composeGraphNodes(
  project: GraphBuilderAuthoringProject,
  { targets, resolve }: GraphComposition,
  catalog: GraphBuilderAuthoringCatalogSnapshot,
) {
  for (const [graphId, spec] of targets) {
    const graph = project.graphs[graphId]!;
    const ids = new Set(graph.nodes.map((n) => n.id));
    if (ids.size !== graph.nodes.length) throw new Error(spec.target + ': ambiguous node IDs.');
    const removed = new Set(spec.removeNodes);
    if (removed.size !== (spec.removeNodes?.length ?? 0) || [...removed].some((id) => !ids.has(id as NodeId)))
      throw new Error(spec.target + ': remove each existing node only once.');

    const drop = new Set(spec.removeConnections?.map((wire) => graphBuilderStringTupleKey(...wire)));
    const found = new Set<string>();
    graph.connections = graph.connections.filter((wire) => {
      const key = graphBuilderConnectionKey(wire);
      if (drop.has(key)) {
        if (found.has(key)) throw new Error(spec.target + ': ambiguous wire removal.');
        found.add(key);
        return false;
      }
      if (removed.has(wire.inputNodeId) || removed.has(wire.outputNodeId))
        throw new Error(spec.target + ': explicitly remove every wire attached to a removed node.');
      return true;
    });
    if (found.size !== (spec.removeConnections?.length ?? 0))
      throw new Error(spec.target + ': remove each existing wire only once, using all four endpoint IDs.');

    const updates = new Map(spec.updates?.map((update) => [update.id, update]));
    if (
      updates.size !== (spec.updates?.length ?? 0) ||
      [...updates.keys()].some((id) => removed.has(id) || !ids.has(id as NodeId))
    )
      throw new Error(spec.target + ': update each surviving node only once.');
    graph.nodes = graph.nodes
      .filter((node) => !removed.has(node.id))
      .map((node) => {
        const update = updates.get(node.id);
        if (!update) return node;
        const { id, settings, ...fields } = update;
        if (!hasUpdateFields(update))
          throw new Error(spec.target + ' node ' + id + ': supply a setting, title or flag to update.');
        try {
          const configured = settings ? catalog.configureNode(node, project, settings) : node;
          return { ...configured, ...fields };
        } catch (error) {
          throw compositionSettingError(spec.target + ' node ' + id, error);
        }
      });

    for (const node of spec.nodes) {
      const id = node.id as NodeId;
      const where = spec.target + ' node ' + id + ' (' + node.type + ')';
      if (!/^[A-Za-z0-9_-]+$/.test(id) || Object.hasOwn(Object.prototype, id) || id === 'prototype' || ids.has(id))
        throw new Error(where + ': use a unique graph-local ID containing letters, digits, hyphens or underscores.');
      ids.add(id);
      const choice = catalog.resolveAuthoringChoiceId(node.type);
      if (!choice) throw new Error(where + ': unknown node type. Request a template.');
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
        });
        if (node.title !== undefined) created.title = node.title;
        graph.nodes.push(created);
      } catch (error) {
        throw compositionSettingError(where, error);
      }
    }
  }
}

// Reconcile stored port identities and materialize every helper interface
// before resolving a single new connection.
export function composeGraphConnections(
  project: GraphBuilderAuthoringProject,
  { targets }: GraphComposition,
  semantics: AppGraphBuilderAuthoringSemantics,
) {
  for (const [graphId, spec] of targets) {
    const graph = project.graphs[graphId]!;
    const removed = new Set(spec.removeConnections?.map((wire) => graphBuilderStringTupleKey(...wire)));
    const { resolve, nodesById } = semantics.graphPorts(project, graphId);
    const port = (id: string, ref: string | number, side: 'inputs' | 'outputs'): PortId => {
      if (typeof ref === 'string') return ref as PortId;
      const ports = resolve(id as NodeId)[side];
      const resolved = ports[ref];
      const node = nodesById[id as NodeId];
      if (
        !node ||
        !resolved ||
        !isGeneratedPort(node, side === 'inputs' ? 'input' : 'output', resolved.id) ||
        ports.filter((p) => p.id === resolved.id).length !== 1
      )
        throw new Error('Invalid port index.');
      return resolved.id;
    };
    const additions = spec.connections.map(([from, out, to, input], index) => {
      const where = spec.target + ' connection ' + index;
      let outputId: PortId, inputId: PortId;
      try {
        outputId = port(from, out, 'outputs');
        inputId = port(to, input, 'inputs');
      } catch {
        throw new Error(where + ': cannot resolve a unique port index on the configured node. Use exact port IDs.');
      }
      const wire = { outputNodeId: from as NodeId, outputId, inputNodeId: to as NodeId, inputId };
      if (removed.has(graphBuilderConnectionKey(wire)))
        throw new Error(where + ': cannot both remove and add the same wire.');
      return wire;
    });
    // Never displace an existing provider. Candidate validation rejects a
    // second supplier and can report the offending connection for repair.
    graph.connections.push(...additions);
  }
}
