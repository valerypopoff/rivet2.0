import type { NodeConnection, NodeId } from '@valerypopoff/rivet2-core';

// Dynamic ports depend on all incident wires, in graph order. A self-loop
// is one wire. Project-supplied node IDs need not be safe object keys.
export function indexConnectionsByNode(connections: readonly NodeConnection[]): Record<NodeId, NodeConnection[]> {
  const byNode = Object.create(null) as Record<NodeId, NodeConnection[]>;
  for (const wire of connections) {
    (byNode[wire.inputNodeId] ??= []).push(wire);
    if (wire.outputNodeId !== wire.inputNodeId) (byNode[wire.outputNodeId] ??= []).push(wire);
  }
  return byNode;
}
