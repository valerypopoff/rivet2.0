import assert from 'node:assert/strict';
import test from 'node:test';
import ELK from 'elkjs/lib/elk.bundled.js';
import type { WorkflowProjectItem, WorkflowSavedProjectReferences } from '../../studio-server-shared/workflow-types';
import { buildBundleProjectConnections, type BundleProjectConnections } from '../dashboard/bundleProjectConnections';
import {
  createProjectConnectionsLayoutInput,
  getConnectionProjectPath,
  readProjectConnectionsLayout,
  type ProjectConnectionsLayout,
} from '../dashboard/bundleProjectConnectionsLayout';
import { simplifyProjectConnectionRoutes } from '../dashboard/bundleProjectConnectionsRoutes';
import {
  currentRecoverySources,
  overlayRecoveredReferences,
  referenceRecoveryBinding,
  mergeReferenceRecovery,
  type CachedReferenceRecovery,
} from '../dashboard/workflowReferenceRecovery';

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

void test('recovery overlays only matching Saved latest facts and never promotes coverage or invents transitive edges', () => {
  const projects = [project('A', true), project('B'), project('C')];
  const saved = references(projects, { B: ['C'] });
  saved.get('A')!.complete = false;
  const source = {
    projectId: 'A',
    revisionId: 'r-A',
    role: 'saved' as const,
    analysisVersion: 1 as const,
    targets: ['B'],
    complete: false,
    issues: [],
    truncated: false,
  };
  const overlay = overlayRecoveredReferences(saved, [source], projects);
  assert.equal(saved.get('A')!.projects.length, 0, 'The authoritative context is unchanged');
  assert.equal(overlay.get('A')!.complete, false);
  assert.deepEqual(buildBundleProjectConnections('bundle', projects, overlay).edges, [
    { from: 'A', to: 'B' },
    { from: 'B', to: 'C' },
  ]);
  assert.deepEqual(
    overlayRecoveredReferences(saved, [{ ...source, revisionId: 'obsolete' }], projects).get('A')!.projects,
    [],
  );
  saved.get('A')!.complete = true;
  assert.deepEqual(
    overlayRecoveredReferences(saved, [source], projects).get('A')!.projects,
    [],
    'Partial results cannot replace complete metadata',
  );
  const binding = referenceRecoveryBinding({ endpoints: [], bundles: [], complete: false }, projects);
  const cache: CachedReferenceRecovery = {
    binding,
    expires: performance.now() + 1000,
    response: {
      scope: { kind: 'bundle', bundleId: 'bundle' },
      status: 'partial',
      sources: [source, { ...source, role: 'publication' }],
      repaired: 0,
    },
  };
  assert.equal(currentRecoverySources(cache, binding, projects).length, 2);
  assert.equal(currentRecoverySources(cache, 'replacement publication', projects).length, 1);
  assert.equal(
    currentRecoverySources(cache, binding, [{ ...projects[0]!, revisionId: 'replacement' }]).filter(
      (s) => s.role === 'saved',
    ).length,
    0,
  );
});

void test('recovery preserves missing-target hints while current catalog metadata wins', () => {
  const projects = [
    project('A', true),
    { ...project('B'), name: 'Renamed B', relativePath: 'current/B.rivet-project' },
  ];
  const saved = references(projects, { A: ['B', 'missing'] });
  saved.get('A')!.complete = false;
  saved.get('A')!.projects[1] = {
    projectId: 'missing',
    name: 'Known missing library',
    relativePath: 'libraries/Known missing library.rivet-project',
  };
  const original = structuredClone(saved.get('A'));
  const overlay = overlayRecoveredReferences(
    saved,
    [
      {
        projectId: 'A',
        revisionId: 'r-A',
        role: 'saved',
        analysisVersion: 1,
        targets: ['B', 'missing', 'unknown'],
        complete: false,
        issues: [],
        truncated: false,
      },
    ],
    projects,
  );
  assert.deepEqual(overlay.get('A')!.projects, [
    { projectId: 'B', name: 'Renamed B', relativePath: 'current/B.rivet-project' },
    {
      projectId: 'missing',
      name: 'Known missing library',
      relativePath: 'libraries/Known missing library.rivet-project',
    },
    { projectId: 'unknown', name: 'unknown', relativePath: null },
  ]);
  assert.equal(overlay.get('A')!.complete, false);
  assert.deepEqual(saved.get('A'), original);
  const graph = buildBundleProjectConnections('bundle', projects, overlay);
  const missing = graph.nodes.find((node) => node.id === 'missing')!;
  assert.equal(missing.project, undefined);
  assert.equal(getConnectionProjectPath(missing), 'libraries/Known missing library');
  assert.deepEqual(graph.unverifiedProjects, { bundle: 1, connected: 2 });
});

void test('partial rechecks retain current direct facts, refresh diagnostics and never renew retained observations', () => {
  const projects = [project('A', true), project('B'), project('C')];
  const binding = referenceRecoveryBinding({ endpoints: [], bundles: [], complete: false }, projects);
  const priorSource = {
    projectId: 'A',
    revisionId: 'r-A',
    role: 'saved' as const,
    analysisVersion: 1 as const,
    targets: ['B'],
    complete: false,
    issues: [],
    truncated: false,
  };
  const previous: CachedReferenceRecovery = {
    binding,
    expires: performance.now() + 60_000,
    response: { scope: { kind: 'bundle', bundleId: 'bundle' }, status: 'partial', repaired: 0, sources: [priorSource] },
  };
  const failure = {
    ...previous.response,
    sources: [
      { ...priorSource, targets: ['C'], issues: [{ code: 'work-limit' as const, component: 'artifact' as const }] },
    ],
  };
  const merged = mergeReferenceRecovery(failure, previous, binding, projects);
  assert.deepEqual(merged.response.sources[0]!.targets, ['C', 'B']);
  assert.deepEqual(merged.response.sources[0]!.issues, failure.sources[0]!.issues);
  assert.equal(merged.response.sources[0]!.complete, false);
  assert.equal(merged.expires, previous.expires);
  assert.deepEqual(priorSource.targets, ['B'], 'Earlier observations are not mutated');
  assert.equal(
    mergeReferenceRecovery({ ...failure, sources: [] }, previous, binding, projects).response.sources,
    previous.response.sources,
    'A status-only response does not trigger another graph layout',
  );

  for (const status of ['checked', 'changed'] as const) {
    assert.deepEqual(
      mergeReferenceRecovery({ ...failure, status, sources: [] }, previous, binding, projects).response.sources,
      [],
    );
  }
  assert.equal(
    mergeReferenceRecovery({ ...failure, sources: [] }, { ...previous, expires: 0 }, binding, projects).response.sources
      .length,
    0,
  );
  assert.equal(
    mergeReferenceRecovery({ ...failure, sources: [] }, previous, binding, [
      { ...projects[0]!, revisionId: 'replacement' },
    ]).response.sources.length,
    0,
  );
  const publication = {
    ...previous,
    response: { ...previous.response, sources: [{ ...priorSource, role: 'publication' as const }] },
  };
  assert.equal(
    mergeReferenceRecovery({ ...failure, sources: [] }, publication, 'replacement publication', projects).response
      .sources.length,
    0,
  );
});

void test('map follows outgoing dependencies, excluding their consumers and retaining direct edges and cycles', () => {
  const projects = [
    project('A', true),
    project('B', true),
    project('Isolated', true),
    project('C'),
    project('D'),
    project('Consumer'),
    project('ConsumerDependency'),
    project('SharedConsumer'),
    project('UpstreamConsumer'),
    project('Unrelated'),
  ];
  const saved = references(projects, {
    A: ['B', 'C', 'C', 'A'],
    C: ['D'],
    D: ['C'],
    Consumer: ['A'],
    SharedConsumer: ['C', 'ConsumerDependency'],
    UpstreamConsumer: ['SharedConsumer'],
  });
  const graph = buildBundleProjectConnections('bundle', projects, saved);
  assert.deepEqual(
    graph.nodes.map((node) => node.id),
    ['A', 'B', 'Isolated', 'C', 'D'],
  );
  assert.deepEqual(graph.edges, [
    { from: 'A', to: 'B' },
    { from: 'A', to: 'C' },
    { from: 'C', to: 'D' },
    { from: 'D', to: 'C' },
  ]);
  assert.deepEqual(graph.unverifiedProjects, { bundle: 0, connected: 0 });
  // A reaches D through C, but gets its own arrow only when A declares D directly.
  saved.get('A')!.projects.push({ projectId: 'D', name: 'D', relativePath: 'D.rivet-project' });
  assert.deepEqual(buildBundleProjectConnections('bundle', projects, saved).edges, [
    { from: 'A', to: 'B' },
    { from: 'A', to: 'C' },
    { from: 'A', to: 'D' },
    { from: 'C', to: 'D' },
    { from: 'D', to: 'C' },
  ]);
  // A former consumer belongs only when a bundle project actually depends on it.
  saved.get('B')!.projects.push({ projectId: 'SharedConsumer', name: 'SharedConsumer', relativePath: null });
  const expanded = buildBundleProjectConnections('bundle', projects, saved);
  assert.deepEqual(
    expanded.nodes.map((node) => node.id),
    ['A', 'B', 'Isolated', 'C', 'ConsumerDependency', 'D', 'SharedConsumer'],
  );
  assert.deepEqual(expanded.edges, [
    { from: 'A', to: 'B' },
    { from: 'A', to: 'C' },
    { from: 'A', to: 'D' },
    { from: 'B', to: 'SharedConsumer' },
    { from: 'C', to: 'D' },
    { from: 'D', to: 'C' },
    { from: 'SharedConsumer', to: 'C' },
    { from: 'SharedConsumer', to: 'ConsumerDependency' },
  ]);
  assert.equal(buildBundleProjectConnections('missing', projects, references(projects, {})).nodes.length, 0);
});

void test('missing targets remain visible without warnings about unrelated unknown sources', () => {
  const projects = [project('A', true), project('Unknown source')];
  const saved = references(projects, { A: ['missing'] });
  saved.delete('Unknown source');
  const graph = buildBundleProjectConnections('bundle', projects, saved);
  assert.deepEqual(graph.unverifiedProjects, { bundle: 0, connected: 1 });
  const missing = graph.nodes.find((node) => node.id === 'missing')!;
  assert.equal(missing.project, undefined);
  assert.equal(missing.name, 'Unavailable project');
  assert.equal(getConnectionProjectPath(missing), 'missing');
  assert.deepEqual(graph.edges, [{ from: 'A', to: 'missing' }]);
});

void test('unverified references are scoped to bundle members and their outgoing dependencies', () => {
  const projects = [project('A', true), project('External'), project('Elsewhere')];
  const saved = references(projects, { A: ['External'], Elsewhere: ['External'] });
  saved.get('A')!.complete = false;
  saved.get('External')!.complete = false;
  saved.get('Elsewhere')!.complete = false;
  assert.deepEqual(buildBundleProjectConnections('bundle', projects, saved).unverifiedProjects, {
    bundle: 1,
    connected: 1,
  });
  saved.get('A')!.complete = true;
  saved.get('External')!.complete = true;
  const graph = buildBundleProjectConnections('bundle', projects, saved);
  assert.deepEqual(graph.unverifiedProjects, { bundle: 0, connected: 0 });
  assert.deepEqual(
    graph.nodes.map((node) => node.id),
    ['A', 'External'],
  );
  assert.deepEqual(buildBundleProjectConnections('missing', projects, saved).unverifiedProjects, {
    bundle: 0,
    connected: 0,
  });
});

void test('only reachable projects supply missing-target hints and unavailable targets cannot own references', () => {
  const projects = [project('Excluded'), project('A', true)];
  const saved = references(projects, { Excluded: ['missing'], A: ['missing'] });
  saved.get('Excluded')!.projects[0] = {
    projectId: 'missing',
    name: 'Excluded old hint',
    relativePath: 'old/path.rivet-project',
  };
  saved.get('A')!.projects[0] = {
    projectId: 'missing',
    name: 'Bundle dependency hint',
    relativePath: 'bundle/path.rivet-project',
  };
  saved.set('missing', {
    projectId: 'missing',
    revisionId: 'obsolete',
    complete: true,
    projects: [{ projectId: 'phantom', name: 'Phantom', relativePath: null }],
  });
  for (const catalog of [projects, [...projects].reverse()]) {
    const graph = buildBundleProjectConnections('bundle', catalog, saved);
    assert.deepEqual(
      graph.nodes.map((node) => node.id),
      ['A', 'missing'],
    );
    const missing = graph.nodes[1]!;
    assert.equal(missing.name, 'Bundle dependency hint');
    assert.equal(missing.project, undefined);
    assert.equal(getConnectionProjectPath(missing), 'bundle/path');
    assert.deepEqual(graph.edges, [{ from: 'A', to: 'missing' }]);
    assert.deepEqual(graph.unverifiedProjects, { bundle: 0, connected: 1 });
  }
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
      ['external', ['C']],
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
  assert.deepEqual(graph.unverifiedProjects, { bundle: 0, connected: 0 });
});

void test('short names use narrower cards while long titles and external paths retain enough height', () => {
  const input = createProjectConnectionsLayoutInput({
    nodes: [
      { id: 'short', name: 'A', member: true },
      { id: 'long', name: 'A long descriptive project name that needs two lines', member: true },
      { id: 'external', name: 'A', member: false, relativePath: `${'Shared library/'.repeat(12)}A.rivet-project` },
    ],
    edges: [],
    unverifiedProjects: { bundle: 0, connected: 0 },
  });
  const [short, long] = input.children![0]!.children!;
  const external = input.children![1]!.children![0]!;
  assert.ok(short!.width! < long!.width!);
  assert.ok(long!.width! <= 230 && long!.height! > short!.height!);
  assert.ok(external.width! < 230 && external.height! > long!.height!);
});

function detourLayout(): ProjectConnectionsLayout {
  return {
    width: 260,
    height: 220,
    groups: [
      {
        id: 'bundle',
        x: 0,
        y: 0,
        width: 260,
        height: 220,
        nodes: [
          { id: 'A', x: 20, y: 50, width: 40, height: 30 },
          { id: 'B', x: 80, y: 170, width: 40, height: 30 },
        ],
      },
    ],
    edges: [
      {
        from: 'A',
        to: 'B',
        sections: [
          {
            end: true,
            points: [
              { x: 40, y: 80 },
              { x: 40, y: 110 },
              { x: 200, y: 110 },
              { x: 200, y: 150 },
              { x: 100, y: 150 },
              { x: 100, y: 170 },
            ],
          },
        ],
      },
    ],
  };
}

void test('a hierarchy detour loses its unnecessary return bends while preserving ports, direction and input', () => {
  const layout = detourLayout(),
    original = structuredClone(layout);
  const result = simplifyProjectConnectionRoutes(layout);
  const before = layout.edges[0]!.sections[0]!,
    after = result.edges[0]!.sections[0]!;
  assert.equal(after.points.length, 4);
  assert.deepEqual(after.points[0], before.points[0]);
  assert.deepEqual(after.points.at(-1), before.points.at(-1));
  assert.ok(after.points[1]!.y > after.points[0]!.y && after.points[1]!.x === after.points[0]!.x);
  assert.ok(after.points.at(-1)!.y > after.points.at(-2)!.y && after.points.at(-1)!.x === after.points.at(-2)!.x);
  assert.equal(after.end, true);
  assert.ok(routeMetrics(result).length < routeMetrics(layout).length);
  assert.deepEqual(layout, original);
});

void test('shortcut rejection preserves obstacles, separate wires and cluster titles', () => {
  for (const kind of [
    'cards',
    'crossings',
    'overlap',
    'touching',
    'collinear-touching',
    'title',
    'junction',
  ] as const) {
    const layout = detourLayout();
    if (kind === 'cards') {
      layout.groups[0]!.nodes.push(...[30, 90].map((x) => ({ id: `obstacle-${x}`, x, y: 120, width: 20, height: 20 })));
    } else if (kind === 'title') {
      layout.groups[0]!.height = 100;
      const target = layout.groups[0]!.nodes.pop()!;
      layout.groups.push({ id: 'external', x: 0, y: 120, width: 260, height: 100, nodes: [{ ...target, y: 50 }] });
      for (const point of layout.edges[0]!.sections[0]!.points) if (point.y === 150) point.y = 160;
    } else if (kind === 'junction') {
      const points = layout.edges[0]!.sections[0]!.points;
      layout.edges[0]!.sections = [
        { end: false, points: points.slice(0, 4) },
        { end: true, points: points.slice(3) },
      ];
    } else {
      for (const x of [40, 100]) {
        const points =
          kind === 'overlap'
            ? [
                { x, y: 120 },
                { x, y: 140 },
              ]
            : kind === 'collinear-touching'
              ? [
                  { x, y: 150 },
                  { x, y: 160 },
                ]
              : kind === 'touching'
                ? [
                    { x, y: 130 },
                    { x: x + 15, y: 130 },
                  ]
                : [
                    { x: x - 10, y: 130 },
                    { x: x + 10, y: 130 },
                  ];
        layout.edges.push({ from: `X${x}`, to: `Y${x}`, sections: [{ end: true, points }] });
      }
    }
    assert.deepEqual(simplifyProjectConnectionRoutes(layout), layout, kind);
  }
});

void test('crowded maps retain every connection and port when optional cleanup stops early', () => {
  const layout = detourLayout();
  const template = structuredClone(layout);
  layout.width = layout.groups[0]!.width = 400 * 260;
  layout.groups[0]!.nodes = [];
  layout.edges = [];
  for (let i = 0; i < 400; i++) {
    layout.groups[0]!.nodes.push(
      ...template.groups[0]!.nodes.map((node) => ({ ...node, id: `${node.id}${i}`, x: node.x + i * 260 })),
    );
    layout.edges.push({
      from: `A${i}`,
      to: `B${i}`,
      sections: [
        {
          end: true,
          points: template.edges[0]!.sections[0]!.points.map((point) => ({ ...point, x: point.x + i * 260 })),
        },
      ],
    });
  }
  const result = simplifyProjectConnectionRoutes(layout);
  assert.equal(result.edges.length, layout.edges.length);
  for (const [i, edge] of result.edges.entries()) {
    const before = layout.edges[i]!;
    assert.equal(edge.from, before.from);
    assert.equal(edge.to, before.to);
    assert.deepEqual(edge.sections[0]!.points[0], before.sections[0]!.points[0]);
    assert.deepEqual(edge.sections[0]!.points.at(-1), before.sections[0]!.points.at(-1));
    assert.equal(edge.sections[0]!.end, true);
  }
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
    unverifiedProjects: { bundle: 0, connected: 0 },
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
