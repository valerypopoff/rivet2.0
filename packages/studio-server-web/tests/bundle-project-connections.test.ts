import assert from 'node:assert/strict';
import test from 'node:test';
import ELK from 'elkjs/lib/elk.bundled.js';
import type { WorkflowProjectItem, WorkflowSavedProjectReferences } from '../../studio-server-shared/workflow-types';
import { buildBundleProjectConnections, type BundleProjectConnections } from '../dashboard/bundleProjectConnections';
import {
  createProjectConnectionsLayoutInput,
  getConnectionProjectPath,
  readProjectConnectionsLayout,
} from '../dashboard/bundleProjectConnectionsLayout';

function project(id: string, member = false): WorkflowProjectItem {
  return {
    id,
    projectMetadataId: id,
    name: id,
    revisionId: `r-${id}`,
    bundleId: member ? 'bundle' : null,
    fileName: `${id}.rivet-project`,
    relativePath: `${id}.rivet-project`,
    absolutePath: `/workflows/${id}.rivet-project`,
    updatedAt: '',
    settings: { status: 'unpublished', endpointName: '', lastPublishedAt: null, publishedWebApps: [] },
  };
}
function references(projects: WorkflowProjectItem[], targets: Record<string, string[]>) {
  return new Map<string, WorkflowSavedProjectReferences>(
    projects.map((source) => [
      source.id,
      {
        projectId: source.id,
        revisionId: source.revisionId!,
        complete: true,
        projects: (targets[source.id] ?? []).map((id) => ({
          projectId: id,
          name: id,
          relativePath: `${id}.rivet-project`,
        })),
      },
    ]),
  );
}

void test('map includes isolated members, recursive dependencies and incoming consumers; deduplicates arrows', () => {
  const projects = [
    project('A', true),
    project('B', true),
    project('Isolated', true),
    project('C'),
    project('D'),
    project('Consumer'),
    project('Unrelated'),
  ];
  const graph = buildBundleProjectConnections(
    'bundle',
    projects,
    references(projects, { A: ['B', 'C', 'C', 'A'], C: ['D'], Consumer: ['A'] }),
  );
  assert.deepEqual(
    graph.nodes.map((node) => node.id),
    ['A', 'B', 'Isolated', 'C', 'Consumer', 'D'],
  );
  assert.deepEqual(graph.edges, [
    { from: 'A', to: 'B' },
    { from: 'A', to: 'C' },
    { from: 'C', to: 'D' },
    { from: 'Consumer', to: 'A' },
  ]);
  assert.equal(graph.incomplete, false);
  assert.equal(buildBundleProjectConnections('missing', projects, references(projects, {})).nodes.length, 0);
});

void test('missing targets remain visible and missing source metadata marks the map incomplete', () => {
  const projects = [project('A', true), project('Unknown source')];
  const saved = references(projects, { A: ['missing'] });
  saved.delete('Unknown source');
  const graph = buildBundleProjectConnections('bundle', projects, saved);
  assert.equal(graph.incomplete, true);
  const missing = graph.nodes.find((node) => node.id === 'missing')!;
  assert.equal(missing.project, undefined);
  assert.equal(missing.name, 'Unavailable project');
  assert.equal(getConnectionProjectPath(missing), 'missing');
  assert.deepEqual(graph.edges, [{ from: 'A', to: 'missing' }]);
});

void test('layered layout preserves clusters, cycles and isolated members with clear routes', async () => {
  const projects = [
    project('A', true),
    project('B', true),
    project('Isolated', true),
    project('C'),
    project('Consumer'),
  ];
  const saved = references(projects, { A: ['B', 'C'], B: ['A', 'C'], C: ['A'], Consumer: ['A'] });
  const graph = buildBundleProjectConnections('bundle', projects, saved);
  const result = await new ELK().layout(createProjectConnectionsLayoutInput(graph));
  const layout = readProjectConnectionsLayout(graph, result);
  assert.deepEqual(
    layout.groups.map((group) => [group.id, group.nodes.map((node) => node.id).sort()]),
    [
      ['bundle', ['A', 'B', 'Isolated']],
      ['external', ['C', 'Consumer']],
    ],
  );
  const boxes = layout.groups.flatMap((group) =>
    group.nodes.map((node) => ({ ...node, x: node.x + group.x, y: node.y + group.y })),
  );
  for (const group of layout.groups)
    for (const node of group.nodes) {
      assert.ok(
        node.x >= 0 && node.y >= 0 && node.x + node.width <= group.width && node.y + node.height <= group.height,
      );
    }
  for (const [i, box] of boxes.entries())
    for (const other of boxes.slice(i + 1)) {
      assert.ok(
        box.x + box.width <= other.x ||
          other.x + other.width <= box.x ||
          box.y + box.height <= other.y ||
          other.y + other.height <= box.y,
        'Cards must not overlap',
      );
    }
  assert.equal(layout.edges.length, graph.edges.length);
  for (const edge of layout.edges) {
    assert.ok(
      edge.sections.some((section) => section.end),
      'Every connection retains its arrowhead',
    );
    for (const section of edge.sections)
      for (let i = 1; i < section.points.length; i++) {
        const a = section.points[i - 1]!,
          b = section.points[i]!;
        assert.ok(Number.isFinite(a.x) && Number.isFinite(a.y) && Number.isFinite(b.x) && Number.isFinite(b.y));
        assert.ok(a.x === b.x || a.y === b.y, 'Routes are orthogonal');
        for (const node of boxes.filter((box) => box.id !== edge.from && box.id !== edge.to)) {
          const crosses =
            a.x === b.x
              ? a.x > node.x &&
                a.x < node.x + node.width &&
                Math.max(a.y, b.y) > node.y &&
                Math.min(a.y, b.y) < node.y + node.height
              : a.y > node.y &&
                a.y < node.y + node.height &&
                Math.max(a.x, b.x) > node.x &&
                Math.min(a.x, b.x) < node.x + node.width;
          assert.equal(crosses, false, `Route ${edge.from} to ${edge.to} crosses ${node.id}`);
        }
      }
  }
});

void test('layout input retains all known projects and uses metadata identity rather than catalog paths', () => {
  const projects = [
    project('A', true),
    ...Array.from({ length: 240 }, (_, i) => project(`P${String(i).padStart(3, '0')}`)),
  ];
  const saved = references(projects, { A: projects.slice(1).map((node) => node.id) });
  projects[0] = { ...projects[0]!, id: 'catalog-path', projectMetadataId: 'A' };
  const graph = buildBundleProjectConnections('bundle', projects, saved);
  const input = createProjectConnectionsLayoutInput(graph);
  assert.equal(input.children![0]!.children![0]!.id, 'project:A');
  assert.equal(input.children![1]!.children!.length, 240);
  assert.equal(input.children![1]!.children!.at(-1)!.id, 'project:P239');
  assert.equal(graph.edges.length, 240);
  assert.equal(graph.incomplete, false);
});

function routeMetrics(layout: ReturnType<typeof readProjectConnectionsLayout>) {
  const segments = layout.edges.flatMap((edge, edgeIndex) =>
    edge.sections.flatMap((section) =>
      section.points.slice(1).map((end, index) => ({ start: section.points[index]!, end, edgeIndex })),
    ),
  );
  const crossings = new Set<string>();
  let length = 0;
  for (const [index, segment] of segments.entries()) {
    length += Math.abs(segment.end.x - segment.start.x) + Math.abs(segment.end.y - segment.start.y);
    for (const other of segments.slice(index + 1)) {
      if (segment.edgeIndex === other.edgeIndex) continue;
      const horizontal = segment.start.y === segment.end.y;
      if (horizontal === (other.start.y === other.end.y)) continue;
      const h = horizontal ? segment : other,
        v = horizontal ? other : segment;
      const x = v.start.x,
        y = h.start.y;
      if (
        x > Math.min(h.start.x, h.end.x) &&
        x < Math.max(h.start.x, h.end.x) &&
        y > Math.min(v.start.y, v.end.y) &&
        y < Math.max(v.start.y, v.end.y)
      ) {
        crossings.add(
          `${Math.min(segment.edgeIndex, other.edgeIndex)}:${Math.max(segment.edgeIndex, other.edgeIndex)}:${x.toFixed(4)}:${y.toFixed(4)}`,
        );
      }
    }
  }
  return { crossings: crossings.size, length };
}

void test('layout refinement shortens dense routes without adding crossings or losing connections', async () => {
  const pairs = [
    [4, 8],
    [4, 5],
    [4, 3],
    [2, 5],
    [2, 7],
    [1, 8],
    [1, 2],
    [1, 3],
    [6, 5],
    [5, 6],
    [0, 8],
    [0, 4],
    [0, 1],
    [0, 6],
    [0, 5],
    [0, 3],
    [3, 8],
    [3, 6],
    [3, 5],
  ];
  const graph: BundleProjectConnections = {
    nodes: Array.from({ length: 9 }, (_, i) => ({ id: `p${i}`, name: `Project ${i}`, member: i < 7 })),
    edges: pairs.map(([from, to]) => ({ from: `p${from}`, to: `p${to}` })),
    incomplete: false,
  };
  const baseline = createProjectConnectionsLayoutInput(graph);
  for (const node of [baseline, ...baseline.children!]) {
    delete node.layoutOptions!['elk.layered.nodePlacement.strategy'];
    delete node.layoutOptions!['elk.layered.thoroughness'];
  }
  const before = readProjectConnectionsLayout(graph, await new ELK().layout(baseline));
  const after = readProjectConnectionsLayout(graph, await new ELK().layout(createProjectConnectionsLayoutInput(graph)));
  const oldMetrics = routeMetrics(before),
    newMetrics = routeMetrics(after);
  assert.ok(newMetrics.crossings <= oldMetrics.crossings);
  assert.ok(newMetrics.length < oldMetrics.length);
  assert.equal(after.edges.length, graph.edges.length);
});
