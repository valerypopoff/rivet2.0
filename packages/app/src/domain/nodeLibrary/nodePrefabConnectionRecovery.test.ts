import assert from 'node:assert/strict';
import test from 'node:test';

import type {
  ChartNode,
  GraphId,
  NodeId,
  NodeConnection,
  NodeInputDefinition,
  NodeOutputDefinition,
  NodePrefabId,
  NodeRegistration,
  PortId,
  Project,
  ProjectId,
} from '@valerypopoff/rivet2-core';
import { reconcileNodePrefabInstanceConnectionsInGraph } from './nodePrefabConnectionRecovery.js';

const projectId = 'project' as ProjectId;
const graphId = 'graph' as GraphId;
const prefabId = 'prefab' as NodePrefabId;
const upstreamNodeId = 'upstream' as NodeId;
const instanceNodeId = 'instance' as NodeId;
const outputPort = 'output' as PortId;
const optionalInputPort = 'apiKey' as PortId;
const responsePort = 'response' as PortId;
const renamedCodeFieldPort = 'field:foo' as PortId;

function node(id: string, type: string, data: unknown = {}): ChartNode {
  return {
    id: id as NodeId,
    type,
    title: id,
    visualData: { x: 0, y: 0 },
    data,
  };
}

function input(id: PortId, title: string): NodeInputDefinition {
  return {
    id,
    title,
    dataType: 'string',
  };
}

function output(id: PortId, title: string): NodeOutputDefinition {
  return {
    id,
    title,
    dataType: 'string',
  };
}

const fakeRegistry = {
  createDynamicImpl(chartNode: ChartNode) {
    return {
      getInputDefinitionsIncludingBuiltIn(): NodeInputDefinition[] {
        if (
          chartNode.type === 'prefabSource' &&
          (chartNode.data as { exposeOptionalInput?: boolean }).exposeOptionalInput
        ) {
          return [input(optionalInputPort, 'API key')];
        }

        if (chartNode.type === 'downstream') {
          return [input(optionalInputPort, 'Input')];
        }

        return [];
      },
      getOutputDefinitions(): NodeOutputDefinition[] {
        if (chartNode.type === 'upstream') {
          return [output(outputPort, 'Output')];
        }

        if (chartNode.type === 'prefabSource') {
          const outputField = (chartNode.data as { outputField?: { id: PortId; key: string } }).outputField;
          if (outputField) {
            return [output(outputField.id, outputField.key)];
          }

          return [output(responsePort, 'Response')];
        }

        return [];
      },
    };
  },
} as unknown as NodeRegistration<any, any>;

function projectWithPrefabSource(exposeOptionalInput: boolean, outputField?: { id: PortId; key: string }): Project {
  return {
    metadata: {
      id: projectId,
      title: 'Project',
      description: '',
    },
    graphs: {},
    nodePrefabs: {
      [prefabId]: {
        id: prefabId,
        sourceNode: node('source', 'prefabSource', { exposeOptionalInput, outputField }),
      },
    },
    plugins: [],
  };
}

const sourceConnection: NodeConnection = {
  outputNodeId: upstreamNodeId,
  outputId: outputPort,
  inputNodeId: instanceNodeId,
  inputId: optionalInputPort,
};

function graphWithInstance(connections: NodeConnection[]) {
  return {
    metadata: { id: graphId, name: 'Graph', description: '' },
    nodes: [node(upstreamNodeId, 'upstream'), node(instanceNodeId, 'nodePrefabInstance', { prefabId })],
    connections,
  };
}

for (const damage of ['missing definition', 'invalid definition', 'missing selection'] as const) {
  test(`unresolved library ports preserve existing wires during source edits (${damage})`, () => {
    const project = projectWithPrefabSource(true);
    const graph = graphWithInstance([sourceConnection]);
    if (damage === 'missing definition') delete project.nodePrefabs![prefabId];
    if (damage === 'invalid definition') project.nodePrefabs![prefabId]!.sourceNode.type = 'graphInput';
    if (damage === 'missing selection') graph.nodes[1]!.data = {};
    const parked = { ...sourceConnection, inputId: 'old-input' as PortId };
    const result = reconcileNodePrefabInstanceConnectionsInGraph({
      graph,
      project,
      projectNodeRegistry: fakeRegistry,
      recoverableConnections: { [instanceNodeId]: [parked] },
      referencedProjects: {},
    });
    assert.deepEqual(result.graph.connections, [sourceConnection]);
    assert.deepEqual(result.recoverableConnections, { [instanceNodeId]: [parked] });
  });
}

test('linked nodes retire confirmed missing-port wires and retain existing recovery entries', () => {
  const parked = { ...sourceConnection, inputId: 'old-input' as PortId };
  const result = reconcileNodePrefabInstanceConnectionsInGraph({
    graph: graphWithInstance([sourceConnection]),
    project: projectWithPrefabSource(false),
    projectNodeRegistry: fakeRegistry,
    recoverableConnections: { [instanceNodeId]: [parked] },
    referencedProjects: {},
  });

  assert.deepEqual(result.graph.connections, []);
  assert.deepEqual(result.recoverableConnections, {
    [instanceNodeId]: [parked, sourceConnection],
  });
});

test('linked nodes restore recoverable wires when the source port returns', () => {
  const result = reconcileNodePrefabInstanceConnectionsInGraph({
    graph: graphWithInstance([]),
    project: projectWithPrefabSource(true),
    projectNodeRegistry: fakeRegistry,
    recoverableConnections: {
      [instanceNodeId]: [sourceConnection],
    },
    referencedProjects: {},
  });

  assert.deepEqual(result.graph.connections, [sourceConnection]);
  assert.deepEqual(result.recoverableConnections, {});
});

test('linked nodes retain a Code object-field wire when its stable ID keeps a renamed key', () => {
  const connection: NodeConnection = {
    outputNodeId: instanceNodeId,
    outputId: renamedCodeFieldPort,
    inputNodeId: 'downstream' as NodeId,
    inputId: optionalInputPort,
  };
  const graph = graphWithInstance([connection]);
  graph.nodes.push(node('downstream', 'downstream'));

  const result = reconcileNodePrefabInstanceConnectionsInGraph({
    graph,
    project: projectWithPrefabSource(true, { id: renamedCodeFieldPort, key: 'foo1' }),
    projectNodeRegistry: fakeRegistry,
    recoverableConnections: {},
    referencedProjects: {},
  });

  assert.deepEqual(result.graph.connections, [connection]);
  assert.deepEqual(result.recoverableConnections, {});
});
