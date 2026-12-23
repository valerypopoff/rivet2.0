import type { ChartNode, GraphId, NodeConnection, NodeGraph, Project } from '@valerypopoff/rivet2-core';
import deepEqual from 'fast-deep-equal';
import stableStringify from 'safe-stable-stringify';
import { graphBuilderStringTupleKey, hashCanonicalGraphBuilderValue } from './canonicalGraphBuilderValue.js';
import { GRAPH_BUILDER_LIMITS } from './graphBuilderLimits.js';
import type { GraphBuilderConnectionDescriptor, GraphDraftDelta } from './graphBuilderSchemas.js';

export type GraphBuilderAuthoringProject = Omit<Project, 'data'>;

function stableSerialize(value: unknown): string {
  if (value === undefined) {
    return 'undefined';
  }
  const serialized = stableStringify(value);
  if (serialized === undefined) {
    throw new Error('Authoring project is not serializable.');
  }
  return serialized;
}

function areStructurallyEqual(left: unknown, right: unknown): boolean {
  return deepEqual(left, right) && stableSerialize(left) === stableSerialize(right);
}

function connectionDescriptor(connection: NodeConnection): GraphBuilderConnectionDescriptor {
  return {
    outputNodeId: connection.outputNodeId,
    outputId: connection.outputId,
    inputNodeId: connection.inputNodeId,
    inputId: connection.inputId,
  };
}

export function graphBuilderConnectionKey(connection: GraphBuilderConnectionDescriptor): string {
  return graphBuilderStringTupleKey(
    connection.outputNodeId,
    connection.outputId,
    connection.inputNodeId,
    connection.inputId,
  );
}

export function getChangedPaths(before: unknown, after: unknown, prefix = ''): string[] {
  if (areStructurallyEqual(before, after)) {
    return [];
  }

  if (
    before === null ||
    after === null ||
    typeof before !== 'object' ||
    typeof after !== 'object' ||
    Array.isArray(before) !== Array.isArray(after)
  ) {
    return [prefix || '*'];
  }

  if (Array.isArray(before) && Array.isArray(after)) {
    if (before.length !== after.length) {
      return [prefix || '*'];
    }
    return before.flatMap((value, index) => getChangedPaths(value, after[index], `${prefix}[${index}]`));
  }

  const beforeObject = before as Record<string, unknown>;
  const afterObject = after as Record<string, unknown>;
  const keys = [...new Set([...Object.keys(beforeObject), ...Object.keys(afterObject)])].sort();
  return keys.flatMap((key) =>
    getChangedPaths(beforeObject[key], afterObject[key], prefix.length === 0 ? key : `${prefix}.${key}`),
  );
}

function describeNode(node: ChartNode) {
  return {
    nodeId: node.id,
    type: node.type,
    title:
      node.title.length <= GRAPH_BUILDER_LIMITS.maxDeltaNodeTitleLength
        ? node.title
        : `${node.title.slice(0, GRAPH_BUILDER_LIMITS.maxDeltaNodeTitleLength - 1)}…`,
  };
}

function unmatchedConnections(connections: readonly NodeConnection[], other: readonly NodeConnection[]) {
  // A draft can repair an existing duplicate. Match each occurrence once in document order.
  const remaining = new Map<string, number>();
  for (const wire of other) {
    const key = graphBuilderConnectionKey(wire);
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }
  const unmatched: GraphBuilderConnectionDescriptor[] = [];
  for (const wire of connections) {
    const key = graphBuilderConnectionKey(wire);
    const count = remaining.get(key) ?? 0;
    if (count) remaining.set(key, count - 1);
    else unmatched.push(connectionDescriptor(wire));
  }
  return unmatched;
}

export function calculateGraphBuilderDraftDelta(
  graphId: GraphId,
  beforeGraph: NodeGraph,
  afterGraph: NodeGraph,
): GraphDraftDelta {
  const beforeNodes = new Map(beforeGraph.nodes.map((node) => [node.id, node]));
  const afterNodes = new Map(afterGraph.nodes.map((node) => [node.id, node]));

  const allAddedNodes = afterGraph.nodes.filter((node) => !beforeNodes.has(node.id)).map(describeNode);
  const allRemovedNodes = beforeGraph.nodes.filter((node) => !afterNodes.has(node.id)).map(describeNode);
  const allUpdatedNodes = afterGraph.nodes.flatMap((node) => {
    const previousNode = beforeNodes.get(node.id);
    if (!previousNode) {
      return [];
    }
    const changedFields = getChangedPaths(previousNode, node);
    return changedFields.length === 0
      ? []
      : [
          {
            ...describeNode(node),
            changedFields: changedFields
              .slice(0, 128)
              .map((path) =>
                path.length <= GRAPH_BUILDER_LIMITS.maxSettingPathLength
                  ? path
                  : `${path.slice(0, 470)}:${hashCanonicalGraphBuilderValue(path)}`,
              ),
          },
        ];
  });
  const addedConnections = unmatchedConnections(afterGraph.connections, beforeGraph.connections);
  const removedConnections = unmatchedConnections(beforeGraph.connections, afterGraph.connections);
  const limit = GRAPH_BUILDER_LIMITS.maxDeltaEntriesPerKind;

  return {
    graphId,
    addedNodeCount: allAddedNodes.length,
    removedNodeCount: allRemovedNodes.length,
    updatedNodeCount: allUpdatedNodes.length,
    addedConnectionCount: addedConnections.length,
    removedConnectionCount: removedConnections.length,
    truncated:
      allAddedNodes.length > limit ||
      allRemovedNodes.length > limit ||
      allUpdatedNodes.length > limit ||
      addedConnections.length > limit ||
      removedConnections.length > limit,
    addedNodes: allAddedNodes.slice(0, limit),
    removedNodes: allRemovedNodes.slice(0, limit),
    updatedNodes: allUpdatedNodes.slice(0, limit),
    addedConnections: addedConnections.slice(0, limit),
    removedConnections: removedConnections.slice(0, limit),
  };
}
