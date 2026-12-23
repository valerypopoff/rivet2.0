import type { NodeConnection, NodeId } from '@valerypopoff/rivet2-core';
import { indexConnectionsByNode } from '../../domain/graphEditing/indexConnectionsByNode.js';
import { markCanvasPerfEnd, markCanvasPerfStart, setCanvasPerf } from './canvasPerfDebug.js';

export function groupConnectionsByNode(connections: NodeConnection[]): Record<NodeId, NodeConnection[]> {
  markCanvasPerfStart('groupConnectionsByNode');

  const connectionsByNodeId = indexConnectionsByNode(connections);

  setCanvasPerf('groupConnectionsByNode:size', connections.length);
  markCanvasPerfEnd('groupConnectionsByNode');

  return connectionsByNodeId;
}
