import assert from 'node:assert/strict';
import test from 'node:test';
import type { GraphId, Project, ProjectId, SubGraphNode } from '@valerypopoff/rivet2-core';
import { buildProjectGraphSearchItems, isNodeGraphSearchMatch, searchGraphNodes } from './graphSearch.js';
import {
  collectSubgraphSearchTargets,
  loadSubgraphSearchTargets,
  subgraphSearchKey,
  subgraphSearchText,
} from './subgraphSearch.js';

const project = (id: string, title: string, name: string): Project => ({
  metadata: { id: id as ProjectId, title, description: '' },
  graphs: { ['target' as GraphId]: { metadata: { id: 'target' as GraphId, name }, nodes: [], connections: [] } },
  plugins: [],
});
const call = (id: string, data: Partial<SubGraphNode['data']> = {}): SubGraphNode => ({
  id: id as SubGraphNode['id'],
  type: 'subGraph',
  title: 'Subgraph',
  visualData: { x: 0, y: 0 },
  data: { graphId: 'target' as GraphId, ...data },
});
const caller = () => {
  const own = project('caller', 'Caller project', 'Normalize addresses');
  own.graphs['source' as GraphId] = {
    metadata: { id: 'source' as GraphId, name: 'Callers' },
    connections: [],
    nodes: [
      call('local'),
      call('bundle', { targetScope: 'same-bundle', targetProjectId: 'shared' as ProjectId }),
      call('duplicate', { targetScope: 'same-bundle', targetProjectId: 'shared' as ProjectId }),
      call('latest', { targetScope: 'other-projects', targetProjectId: 'renderer' as ProjectId }),
      call('published', {
        targetScope: 'other-projects',
        targetProjectId: 'renderer' as ProjectId,
        targetVersion: 'published',
      }),
    ],
  };
  return own;
};

test('project search matches referenced project and graph names in all modes, keeping versions distinct', async () => {
  const own = caller();
  const targets = collectSubgraphSearchTargets(own.graphs, own.metadata.id, false);
  assert.equal(targets.length, 3, 'duplicate project/version targets share one read');
  const previews = {
    shared: project('shared', 'Shared profiles', 'Decode profile'),
    latest: project('renderer', 'Saved renderer', 'Draft report'),
    published: project('renderer', 'Published renderer', 'Create report'),
  };
  const result = await loadSubgraphSearchTargets(
    targets,
    {
      async preview(target) {
        return target.projectId === 'shared' ? previews.shared : previews[target.version];
      },
    },
    new AbortController().signal,
  );
  assert.equal(result.unavailable, false);
  assert.deepEqual(Object.keys(result.projects.values().next().value!.graphs['target' as GraphId]!), ['metadata']);
  const items = buildProjectGraphSearchItems(own.graphs, (node, graphId) => ({
    additionalContent: subgraphSearchText(
      node,
      own,
      result.projects.get(subgraphSearchKey(node as SubGraphNode, graphId, false)),
    ),
  }));
  for (const [query, expected] of [
    ['normalize ADDRESSES', ['local']],
    ['caller project', ['local']],
    ['Shared profiles', ['bundle', 'duplicate']],
    ['decode PROFILE', ['bundle', 'duplicate']],
    ['Published renderer', ['published']],
    ['create report', ['published']],
    ['Saved renderer', ['latest']],
    ['draft report', ['latest']],
  ] as const) {
    const matches = searchGraphNodes(items, query).filter(isNodeGraphSearchMatch);
    assert.deepEqual(
      matches.map((match) => match.nodeId),
      expected,
      query,
    );
    assert.ok(
      matches.every((match) => match.graphId === 'source'),
      'navigate to the caller, not the target',
    );
    assert.ok(matches.every((match) => match.contentSnippets.length > 0));
  }
  const historical = collectSubgraphSearchTargets(own.graphs, own.metadata.id, true);
  assert.equal(historical.length, 4, 'captured targets retain each call-site binding');
  assert.equal(historical[0]!.target.sourceNodeId, 'bundle');
  assert.equal(historical[0]!.target.sourceGraphId, 'source');
});

test('missing, unreadable or replaced targets cannot contribute incorrect names to search', async () => {
  const own = caller();
  const result = await loadSubgraphSearchTargets(
    collectSubgraphSearchTargets(own.graphs, own.metadata.id, false),
    {
      async preview(target) {
        if (target.projectId === 'shared') return project('shared', 'Readable', 'Valid graph');
        if (target.version === 'published') throw new Error('No access');
        return project('replaced', 'Wrong identity', 'Wrong graph');
      },
    },
    new AbortController().signal,
  );
  assert.equal(result.unavailable, true);
  assert.equal(result.projects.size, 1);
  assert.equal(subgraphSearchText(call('unconfigured', { graphId: '' as GraphId }), own), '');
  assert.equal(subgraphSearchText(call('missing', { targetProjectId: 'missing' as ProjectId }), own), '');
  assert.equal(
    subgraphSearchText(
      call('wrong', { targetProjectId: 'shared' as ProjectId }),
      own,
      project('replaced', 'Wrong', 'Wrong'),
    ),
    '',
  );
});

test('reordering nodes without changing Subgraph targets keeps the same lookup set', () => {
  const own = caller();
  const original = collectSubgraphSearchTargets(own.graphs, own.metadata.id, false);
  own.graphs['source' as GraphId]!.nodes.reverse();
  assert.deepEqual(collectSubgraphSearchTargets(own.graphs, own.metadata.id, false), original);
});

test('Subgraph lookups ignore replaced graph records just like the displayed search results', () => {
  const own = caller();
  const graphs = {
    ['old-key' as GraphId]: {
      metadata: { id: 'source' as GraphId, name: 'Obsolete graph' },
      nodes: [call('obsolete', { targetProjectId: 'obsolete-target' as ProjectId })],
      connections: [],
    },
    ...own.graphs,
  };
  assert.deepEqual(
    collectSubgraphSearchTargets(graphs, own.metadata.id, false),
    collectSubgraphSearchTargets(own.graphs, own.metadata.id, false),
  );
});

test('Subgraph search bounds concurrent reads and stops queued work when cancelled', async () => {
  const own = caller();
  let started = 0;
  const controller = new AbortController();
  const pending = loadSubgraphSearchTargets(
    collectSubgraphSearchTargets(own.graphs, own.metadata.id, false),
    {
      preview() {
        started++;
        // Even a host that cannot cancel its underlying read cannot retain this search.
        return new Promise(() => {});
      },
    },
    controller.signal,
  );
  assert.equal(started, 2);
  const rejected = assert.rejects(pending, { name: 'AbortError' });
  controller.abort();
  await rejected;
  assert.equal(started, 2, 'cancelled searches must not load the third target');
});
