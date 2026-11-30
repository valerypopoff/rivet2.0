import assert from 'node:assert/strict';
import test from 'node:test';
import {
  inspectProjectNodePrefabReferences,
  listNodePrefabSelections,
  nodePrefabIssueKey,
} from '../../src/model/NodePrefabReferences.js';
import type { Project, NodePrefabId } from '../../src/model/Project.js';
import type { ChartNode } from '../../src/model/NodeBase.js';

const linked = (data: unknown = { prefabId: 'missing' }): ChartNode => ({
  id: 'linked' as ChartNode['id'],
  type: 'nodePrefabInstance',
  title: 'Linked',
  data,
  visualData: { x: 0, y: 0 },
});
function project(node: ChartNode): Project {
  const graphId = 'graph' as NonNullable<Project['metadata']['mainGraphId']>;
  return {
    metadata: { id: 'project' as Project['metadata']['id'], title: 'Project', description: '' },
    graphs: {
      [graphId]: {
        metadata: { id: graphId, name: 'Graph', description: '' },
        nodes: [node],
        connections: [],
      },
    },
  };
}

test('inspection includes current and inactive selections without evaluating node data', () => {
  const node = linked();
  node.variants = [
    { id: 'saved', data: { prefabId: 'alternate' } },
    { id: 'empty', data: null },
  ];
  assert.deepEqual(
    inspectProjectNodePrefabReferences(project(node)).map(({ code, prefabId }) => [code, prefabId]),
    [
      ['missing-library-definition', 'missing'],
      ['missing-library-definition', 'alternate'],
      ['missing-library-id', undefined],
    ],
  );
  const source: ChartNode = { ...linked(), type: 'code', data: { code: 'throw new Error("must not run")' } };
  const value = project(node);
  value.nodePrefabs = { missing: { id: 'missing' as NodePrefabId, sourceNode: source } };
  assert.equal(inspectProjectNodePrefabReferences(value).length, 2);
});

test('unique variant identity survives reordering; malformed or duplicate variants retain locations', () => {
  const node = linked();
  node.variants = [
    { id: 'b', data: null },
    { id: 'a', data: null },
  ];
  const before = inspectProjectNodePrefabReferences(project(node)).map(nodePrefabIssueKey).sort();
  node.variants.reverse();
  assert.deepEqual(inspectProjectNodePrefabReferences(project(node)).map(nodePrefabIssueKey).sort(), before);
  node.variants = [{ id: 'repeat', data: null }, { id: 'repeat', data: null }, null as never];
  const locations = listNodePrefabSelections(node).map((entry) => entry.location);
  assert.equal(new Set(locations).size, 4);
  const issues = inspectProjectNodePrefabReferences(project(node));
  assert.equal(issues.length, 4);
  assert.equal(nodePrefabIssueKey(issues[1]!), nodePrefabIssueKey(issues[2]!));
  node.variants.splice(0, 1);
  assert.equal(
    nodePrefabIssueKey(inspectProjectNodePrefabReferences(project(node))[1]!),
    nodePrefabIssueKey(issues[2]!),
  );
});

test('inspection covers unused graphs, disabled nodes and invalid definitions', () => {
  const node = { ...linked(), disabled: true };
  const value = project(node);
  const mainId = 'main' as NonNullable<Project['metadata']['mainGraphId']>;
  value.metadata.mainGraphId = mainId;
  value.graphs[mainId] = {
    metadata: { id: mainId, name: 'Main' },
    nodes: [{ ...linked(), type: 'text', data: { text: 'No references to the other graph' } }],
    connections: [],
  };
  value.nodePrefabs = { missing: { id: 'other' as NodePrefabId, sourceNode: linked() } };
  assert.deepEqual(
    inspectProjectNodePrefabReferences(value).map(({ graphId, nodeId, code }) => ({ graphId, nodeId, code })),
    [{ graphId: 'graph', nodeId: node.id, code: 'invalid-library-definition' }],
  );
  assert.deepEqual(listNodePrefabSelections({ ...node, type: 'text' }), []);
});
