import type { NodeConnection, NodeGraph, NodeId } from '@valerypopoff/rivet2-core';
import deepEqual from 'fast-deep-equal';
import { graphBuilderConnectionKey, graphBuilderStringTupleKey } from '../../domain/graphBuilder/index.js';

export type SelectionEdit = {
  current: NodeGraph;
} & ({ submitted: NodeGraph } | { removals: readonly (readonly string[])[] });

type Crossing = { inside: NodeId; wire: NodeConnection };
type Boundary = Map<string, Map<string, Crossing>>;

// Outside nodes must never link two islands of the selection.
function region(graph: NodeGraph, outside: ReadonlySet<NodeId>) {
  const neighbors = new Map<NodeId, NodeId[]>();
  const boundary: Boundary = new Map();
  for (const node of graph.nodes) if (!outside.has(node.id)) neighbors.set(node.id, []);
  for (const wire of graph.connections) {
    const { inputNodeId: to, outputNodeId: from } = wire;
    if (outside.has(from) === outside.has(to)) {
      neighbors.get(from)?.push(to);
      neighbors.get(to)?.push(from);
      continue;
    }
    const inbound = outside.has(from);
    const key = inbound
      ? graphBuilderStringTupleKey('from', from, wire.outputId)
      : graphBuilderStringTupleKey('to', to, wire.inputId);
    const wires = boundary.get(key) ?? new Map<string, Crossing>();
    const id = graphBuilderConnectionKey(wire);
    if (wires.has(id)) return; // An identical duplicate has no unique replacement.
    wires.set(id, { inside: inbound ? to : from, wire });
    boundary.set(key, wires);
  }
  const component = new Map<NodeId, NodeId>();
  for (const root of neighbors.keys()) {
    if (component.has(root)) continue;
    const pending = new Set([root]);
    for (const id of pending) {
      component.set(id, root);
      for (const next of neighbors.get(id) ?? []) if (neighbors.has(next)) pending.add(next);
    }
  }
  return { boundary, component };
}

// Match retained wires first, then allow exactly one unmatched pair at an
// outside port. Two replacements in a fan-out have no unique correspondence.
function matchBoundary(before: Boundary, after: Boundary, pair: (from: NodeId, to: NodeId) => boolean) {
  if (before.size !== after.size) return false;
  for (const [key, previous] of before) {
    const current = after.get(key);
    if (!current || current.size !== previous.size) return false;
    let removed: Crossing | undefined;
    for (const [id, entry] of previous) {
      const kept = current.get(id);
      if (kept) {
        if (!deepEqual(entry.wire, kept.wire) || !pair(entry.inside, kept.inside)) return false;
      } else if (removed) return false;
      else removed = entry;
    }
    if (removed) {
      const added = [...current].find(([id]) => !previous.has(id))![1];
      if (!pair(removed.inside, added.inside)) return false;
    }
  }
  return true;
}

export function captureSelectionRegion(graph: NodeGraph, selected: ReadonlySet<NodeId>) {
  const outside = new Set(graph.nodes.map((n) => n.id).filter((id) => !selected.has(id)));
  const original = region(graph, outside);
  function permits(candidate: NodeGraph, edit?: SelectionEdit) {
    const draft = region(candidate, outside);
    if (!original || !draft) return false;
    const anchored = new Set<NodeId>();
    const surviving = new Map<NodeId, Set<NodeId>>();
    for (const id of selected) {
      const root = draft.component.get(id);
      if (root) {
        anchored.add(root);
        const previous = original.component.get(id)!;
        const fragments = surviving.get(previous) ?? new Set<NodeId>();
        fragments.add(root);
        surviving.set(previous, fragments);
      }
    }
    // A fully replaced component has no surviving selected ID. Its entire
    // original boundary must still land on a single connected replacement.
    const replacements = new Map<NodeId, NodeId>();
    const matched = matchBoundary(original.boundary, draft.boundary, (from, to) => {
      const oldRoot = original.component.get(from);
      const newRoot = draft.component.get(to);
      if (!oldRoot || !newRoot) return false;
      const fragments = surviving.get(oldRoot);
      if (fragments) return fragments.has(newRoot);
      if (replacements.has(oldRoot)) return replacements.get(oldRoot) === newRoot;
      replacements.set(oldRoot, newRoot);
      return true;
    });
    for (const root of replacements.values()) anchored.add(root);
    if (!matched || ![...draft.component.values()].every((root) => anchored.has(root))) return false;
    return !edit || explicit(edit, draft.boundary);
  }

  // Port reconciliation can rename a surviving wire. A crossing must instead
  // be changed explicitly by the submitted document or composition.
  function explicit(edit: SelectionEdit, next: Boundary) {
    const previous = region(edit.current, outside);
    if (!previous || !matchBoundary(previous.boundary, next, () => true)) return false;
    const composition = 'removals' in edit;
    const declared = new Set(
      composition
        ? edit.removals.map((wire) => graphBuilderStringTupleKey(...wire))
        : edit.submitted.connections.map(graphBuilderConnectionKey),
    );
    for (const [key, wires] of previous.boundary) {
      const now = next.get(key)!;
      for (const id of wires.keys()) {
        if (now.has(id) !== (composition ? !declared.has(id) : declared.has(id))) return false;
      }
      if (!composition) for (const id of now.keys()) if (!declared.has(id)) return false;
    }
    return true;
  }
  return { outside, permits };
}
