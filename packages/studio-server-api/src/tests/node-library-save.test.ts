import assert from 'node:assert/strict';
import test from 'node:test';
import type { Project, NodeId, GraphId, NodePrefabId } from '@valerypopoff/rivet2-node';
import { getNodeLibrarySaveError } from '../routes/workflows/managed/node-library-save-validation.js';

const graphId = 'graph' as GraphId;

function project(): Project {
  return {
    metadata: { id: 'library-save' as Project['metadata']['id'], title: 'Library save', description: '' },
    graphs: {
      [graphId]: {
        metadata: { id: 'graph' as GraphId, name: 'Graph' },
        connections: [],
        nodes: [
          {
            id: 'instance' as NodeId,
            type: 'nodePrefabInstance',
            title: 'Linked',
            visualData: { x: 0, y: 0 },
            data: { prefabId: 'missing' },
            variants: [{ id: 'alternate', data: { prefabId: 'also-missing' } }],
          },
        ],
      },
    },
  };
}

void test('healthy saves do not inspect a baseline and new targets cannot import unresolved links', () => {
  assert.match(getNodeLibrarySaveError(project())!, /2 new unresolved/);
  const healthy = project();
  healthy.graphs[graphId]!.nodes = [];
  const unusedId = 'unused' as NodePrefabId;
  healthy.nodePrefabs = { [unusedId]: { id: unusedId, sourceNode: project().graphs[graphId]!.nodes[0]! } };
  assert.equal(
    getNodeLibrarySaveError(healthy, () => {
      throw new Error('Unexpected baseline read');
    }),
    undefined,
  );
});

void test('diagnostic limits do not hide new damage beyond the displayed locations', () => {
  const baseline = project();
  const graph = baseline.graphs[graphId]!;
  const instance = graph.nodes[0]!;
  graph.metadata!.name = 'Graph'.repeat(500);
  graph.nodes = Array.from({ length: 12 }, (_, index) => ({
    ...instance,
    id: `instance-${index}` as NodeId,
    title: 'Linked'.repeat(500),
    variants: undefined,
  }));
  const candidate = structuredClone(baseline);
  candidate.graphs[graphId]!.nodes.at(-1)!.data = { prefabId: 'new-damage-after-the-display-limit' };
  const changeError = getNodeLibrarySaveError(candidate, () => baseline)!;
  assert.match(changeError, /1 new unresolved/);
  assert.match(changeError, /new-damage-after-the-display-limit/);
  const newTargetError = getNodeLibrarySaveError(candidate)!;
  assert.match(newTargetError, /12 new unresolved/);
  assert.match(newTargetError, /additional locations omitted/);
  assert.ok(newTargetError.length < 4_500, 'Large project labels must not make the error response unbounded');
});

void test('repair saves compare locations and selected definitions rather than only issue counts', () => {
  const baseline = project();
  const next = structuredClone(baseline);
  next.metadata.title = 'Renamed';
  next.graphs[graphId]!.nodes[0]!.title = 'Edited';
  assert.equal(
    getNodeLibrarySaveError(next, () => baseline),
    undefined,
  );
  next.graphs[graphId]!.nodes[0]!.data = { prefabId: 'new-damage' };
  assert.match(getNodeLibrarySaveError(next, () => baseline)!, /1 new unresolved/);
  next.graphs[graphId]!.nodes[0]!.data = baseline.graphs[graphId]!.nodes[0]!.data;
  next.graphs[graphId]!.nodes[0]!.variants = [];
  assert.equal(
    getNodeLibrarySaveError(next, () => baseline),
    undefined,
  );
  next.graphs[graphId]!.nodes.push({ ...next.graphs[graphId]!.nodes[0]!, id: 'duplicate' as NodeId });
  assert.match(getNodeLibrarySaveError(next, () => baseline)!, /1 new unresolved/);
  const relocated = structuredClone(baseline);
  const otherGraphId = 'other-graph' as GraphId;
  relocated.graphs[otherGraphId] = {
    ...relocated.graphs[graphId]!,
    metadata: { id: otherGraphId, name: 'Other graph' },
  };
  delete relocated.graphs[graphId];
  assert.match(getNodeLibrarySaveError(relocated, () => baseline)!, /2 new unresolved/);
});

void test('variant reordering is allowed, but activating a broken alternate is new damage', () => {
  const baseline = project();
  const next = structuredClone(baseline);
  next.graphs[graphId]!.nodes[0]!.variants!.push({ id: 'third', data: null });
  const withThird = structuredClone(next);
  next.graphs[graphId]!.nodes[0]!.variants!.reverse();
  assert.equal(
    getNodeLibrarySaveError(next, () => withThird),
    undefined,
  );
  next.graphs[graphId]!.nodes[0]!.data = { prefabId: 'also-missing' };
  assert.ok(getNodeLibrarySaveError(next, () => withThird));
});

for (const variantId of ['duplicate', '']) {
  void test(`removing an already-broken ambiguous variant remains a repair (${variantId || 'unnamed'})`, () => {
    const baseline = project();
    baseline.graphs[graphId]!.nodes[0]!.variants = [
      { id: variantId, data: { prefabId: 'old-missing-a' } },
      { id: variantId, data: { prefabId: 'old-missing-b' } },
    ];
    for (const retained of [0, 1]) {
      const repaired = structuredClone(baseline);
      repaired.graphs[graphId]!.nodes[0]!.variants = [baseline.graphs[graphId]!.nodes[0]!.variants![retained]!];
      assert.equal(
        getNodeLibrarySaveError(repaired, () => baseline),
        undefined,
      );
    }
    const duplicated = structuredClone(baseline);
    duplicated.graphs[graphId]!.nodes[0]!.variants!.push(
      structuredClone(baseline.graphs[graphId]!.nodes[0]!.variants![0]!),
    );
    assert.ok(getNodeLibrarySaveError(duplicated, () => baseline));
  });
}
