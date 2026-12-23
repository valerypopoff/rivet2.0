import assert from 'node:assert/strict';
import test from 'node:test';
import {
  NodeRegistration,
  registerBuiltInNodes,
  type ChartNode,
  type DataId,
  type GraphId,
  type NodeId,
  type NodeConnection,
  type PortId,
  type ProjectId,
} from '@valerypopoff/rivet2-core';
import type { GraphBuilderAuthoringProject, GraphBuilderReadResult } from '../../domain/graphBuilder/index.js';
import { createGraphBuilderAuthoringCatalog, type GraphBuilderSettingDescriptor } from './authoringCatalog.js';
import { createAppGraphBuilderAuthoringSemantics } from './authoringSemantics.js';
import { captureGraphBuilderEditScope } from './editScope.js';
import { createGraphBuilderReadExecutor, type GraphBuilderReadExecutorOptions } from './readExecutor.js';
import {
  createVirtualGraphWorkspace,
  getVirtualGraphDocumentPath,
  type VirtualGraphDocumentRead,
  type VirtualGraphWorkspaceOptions,
} from './virtualGraphWorkspace.js';

const activeGraphId = 'main' as GraphId;

function createNode(type: string, id: string, title: string, data: Record<string, unknown>): ChartNode {
  return {
    id: id as NodeId,
    type,
    title,
    visualData: { x: 0, y: 0, width: 300 },
    data,
  };
}

function createProject(): GraphBuilderAuthoringProject {
  return {
    metadata: {
      id: 'project' as ProjectId,
      title: 'Read executor workspace test',
      description: '',
      mainGraphId: activeGraphId,
      knowledgeStores: {
        books: { displayName: 'Books', provider: 'test', config: { apiKey: 'must-not-leak' } },
      },
      mcpServer: {
        mcpServers: { local: { command: 'secret-command', env: { PASSWORD: 'must-not-leak' } } },
      },
    },
    graphs: {
      [activeGraphId]: {
        metadata: { id: activeGraphId, name: 'Main' },
        nodes: [
          createNode('codeNew', 'code', 'Build prompt', {
            code: 'const book = {{bookContent}};\nreturn `Analyze: ${book}`;',
            allowFetch: false,
            allowRequire: false,
            allowRivet: false,
            allowProcess: false,
            allowConsole: false,
            apiKey: 'must-never-reach-the-model',
          }),
          createNode('text', 'text', 'Instructions', {
            text: 'Summarize {{bookContent}}\nwithout dropping chapters.',
            normalizeLineEndings: true,
          }),
        ],
        connections: [],
      },
    },
  };
}

function createHarness(
  options: Partial<Pick<GraphBuilderReadExecutorOptions, 'getDiagnostics' | 'projectDataManifest'>> = {},
  workspaceOptions: VirtualGraphWorkspaceOptions = { project: createProject() },
) {
  const { project } = workspaceOptions;
  const registry = registerBuiltInNodes(new NodeRegistration());
  const catalog = createGraphBuilderAuthoringCatalog({
    registry,
    project,
    referencedProjects: {},
  });
  const semantics = createAppGraphBuilderAuthoringSemantics({
    registry,
    catalog,
    referencedProjects: {},
    mutableBoundaryGraphIds: [activeGraphId],
  });
  const workspace = createVirtualGraphWorkspace(workspaceOptions);
  const executor = createGraphBuilderReadExecutor({
    activeGraphId,
    catalog,
    semantics,
    workspace,
    getDiagnostics: () => [],
    ...options,
  });

  return { executor, workspace, catalog };
}

async function execute(
  harness: ReturnType<typeof createHarness>,
  request: Parameters<ReturnType<typeof createGraphBuilderReadExecutor>['execute']>[0],
  requestIndex = 0,
): Promise<GraphBuilderReadResult> {
  return harness.executor.execute(request, {
    requestId: `request-${requestIndex.toString(10)}`,
    requestIndex,
    observedDraftRevision: harness.workspace.getDraftRevision(),
    draft: harness.workspace.getDraft(),
    abortSignal: new AbortController().signal,
  });
}

function wire(outputNodeId: string, outputId: string, inputNodeId: string, inputId: string): NodeConnection {
  return {
    outputNodeId: outputNodeId as NodeId,
    outputId: outputId as PortId,
    inputNodeId: inputNodeId as NodeId,
    inputId: inputId as PortId,
  };
}

async function payload(harness: ReturnType<typeof createHarness>, request: Parameters<typeof execute>[1]) {
  const result = await execute(harness, request);
  assert.equal(result.status, 'ok', JSON.stringify(result));
  return structuredClone(result.payload) as {
    matches: Array<{ authoringChoiceId: string; description: string }>;
    resources: Array<{ id: string; graphId: string; startLine: number; matchedField?: string; state?: string }>;
    nextCursor?: string;
    nodes: Array<{
      graphId: string;
      id: string;
      path: string;
      startLine: number;
      settings: Record<string, unknown>;
      ports: Template['spec']['ports'];
    }>;
    connections: NodeConnection[];
    truncated: boolean;
  };
}

test('literal lookup pages identical titles and rejects cursors from another search, grant, edit or restore', async () => {
  const project = createProject();
  const graph = project.graphs[activeGraphId]!;
  const query = 'order.total >= 7.5';
  graph.nodes = [
    createNode('prompt', 'c', 'Limit', { promptText: query.toUpperCase() }),
    createNode('text', 'b', 'Limit', { text: query }),
    createNode('codeNew', 'a', 'Limit', { code: 'return ' + query + ';' }),
    createNode('text', 'd', 'Limit', { text: 'order.total > 7.5', headers: [{ text: query }] }),
  ];
  const harness = createHarness({}, { project });
  const request = { type: 'list-project-resources' as const, kinds: ['node'], query, limit: 2 };
  const first = await payload(harness, request);
  assert.deepEqual(await payload(harness, request), first);
  assert.doesNotMatch(JSON.stringify(first), /order.total/i);
  const cursor = first.nextCursor;
  assert.ok(cursor);
  const next = { ...request, cursor };
  const second = await payload(harness, next);
  assert.deepEqual(
    [...first.resources, ...second.resources].map((r) => [r.id, r.matchedField]),
    [
      ['a', 'data.code'],
      ['b', 'data.text'],
      ['c', 'data.promptText'],
    ],
  );
  assert.equal(second.nextCursor, undefined);
  const single = await payload(harness, { ...request, query: 'return ', limit: 1 });
  assert.equal(single.nextCursor, undefined);
  assert.equal((await execute(harness, { ...next, query: 'other' })).status, 'failed');
  const scope = captureGraphBuilderEditScope(project, activeGraphId, {
    kind: 'selected-nodes',
    nodeIds: ['a' as NodeId],
  });
  const restricted = createHarness({}, { project, scope, isSecretLikeKey: (key) => key === 'code' });
  assert.equal((await execute(restricted, next)).status, 'failed');
  assert.deepEqual(
    (await payload(restricted, request)).resources.map((r) => r.id),
    ['b', 'c'],
  );
  const protectedNode = await payload(restricted, { type: 'inspect-nodes', nodeIds: ['a'] });
  assert.doesNotMatch(JSON.stringify(protectedNode), /order.total/i);
  const { restore } = harness.workspace.checkpoint();
  const path = getVirtualGraphDocumentPath(activeGraphId);
  const contents = harness.workspace.readDocument(path).contents.replace('title: Limit', 'title: Changed');
  assert.equal(
    harness.workspace.replaceDocument({ patchId: 'edit', expectedDraftRevision: 0, path, contents }).disposition,
    'applied',
  );
  assert.equal((await execute(harness, next)).status, 'failed');
  restore();
  assert.equal((await execute(harness, next)).status, 'failed');
  assert.deepEqual((await payload(harness, request)).resources, first.resources);
});

test('configured traces cross readable helper ports, respect private boundaries and follow distinct caller sites', async () => {
  const project = createProject();
  const helper = 'helper' as GraphId;
  const hidden = 'hidden' as GraphId;
  const graph = project.graphs[activeGraphId]!;
  graph.nodes = [
    createNode('text', 'source', 'Source', { text: 'Sample' }),
    createNode('subGraph', 'send', 'Format', { graphId: helper }),
    { ...createNode('subGraph', 'skip', 'Format', { graphId: helper }), disabled: true },
    createNode('subGraph', 'external', 'Private', { graphId: hidden }),
  ];
  graph.connections = [
    wire('source', 'output', 'send', 'name'),
    wire('source', 'output', 'send', 'alias'),
    wire('send', 'greeting', 'external', 'message'),
  ];
  project.graphs[helper] = {
    metadata: { id: helper, name: 'Helper' },
    nodes: [
      createNode('graphInput', 'source', 'Name', { id: 'name', dataType: 'string' }),
      createNode('graphInput', 'alias', 'Alias', { id: 'alias', dataType: 'string' }),
      createNode('graphInput', 'unrelated', 'Unused', { id: 'other', dataType: 'number' }),
      createNode('text', 'template', 'Welcome', {
        text: 'Hello {{name}}',
        nested: [{ apiKey: 'canary-secret', enabled: false }],
      }),
      createNode('graphOutput', 'out', 'Reply', { id: 'greeting', dataType: 'string' }),
    ],
    connections: [wire('source', 'data', 'template', 'name'), wire('template', 'output', 'out', 'value')],
  };
  project.graphs[hidden] = {
    metadata: { id: hidden, name: 'Private' },
    nodes: [
      createNode('graphInput', 'canary-port', 'Private', {
        id: 'message',
        dataType: 'string',
        defaultValue: 'canary-default',
      }),
      createNode('subGraph', 'canary-call', 'Private', { graphId: helper }),
      createNode('text', 'canary-node', 'Private', { text: 'canary-payload' }),
    ],
    connections: [],
  };
  const scope = captureGraphBuilderEditScope(project, activeGraphId, {
    kind: 'selected-nodes',
    nodeIds: ['source' as NodeId],
    readGraphIds: [helper],
  });
  const harness = createHarness({}, { project, scope });
  const down = await payload(harness, { type: 'inspect-nodes', nodeIds: ['source'], downstream: 4 });
  assert.equal(down.truncated, false);
  assert.deepEqual(
    down.nodes.filter((n) => n.graphId === helper).map((n) => n.id),
    ['source', 'alias', 'template', 'out'],
  );
  assert.deepEqual(down.nodes.find((n) => n.id === 'template')?.settings.nested, [{ enabled: false }]);
  assert.deepEqual(
    down.nodes.find((n) => n.id === 'external')?.ports.inputs.map((p) => [p.id, p.dataType]),
    [['message', 'string']],
  );
  assert.equal(down.connections.length, 5);
  const up = await payload(harness, { type: 'inspect-nodes', nodeIds: ['external'], upstream: 3 });
  assert.deepEqual(
    up.nodes.filter((n) => n.graphId === helper).map((n) => n.id),
    ['out', 'template'],
  );
  const fromHelper = await payload(harness, {
    type: 'inspect-nodes',
    graphId: helper,
    nodeIds: ['out'],
    downstream: 2,
  });
  assert.deepEqual(
    fromHelper.nodes.map((n) => n.id),
    ['out', 'send', 'external'],
  );
  const callers = await payload(harness, {
    type: 'list-project-resources',
    kinds: ['caller'],
    graphId: helper,
    limit: 10,
  });
  assert.deepEqual(
    callers.resources.map((r) => [r.graphId, r.id, r.state]),
    [
      ['main', 'send', 'active'],
      ['main', 'skip', 'disabled'],
    ],
  );
  const secretSearch = await payload(harness, {
    type: 'list-project-resources',
    kinds: ['node'],
    graphId: helper,
    query: 'canary',
    limit: 5,
  });
  assert.deepEqual(secretSearch.resources, []);
  assert.doesNotMatch(JSON.stringify([up, down, fromHelper, callers]), /canary-/);
  assert.deepEqual(harness.workspace.getDraft(), project);
});

test('oversized node settings, fan-out and UTF-8 payloads return bounded partial results and exact YAML locations', async () => {
  const project = createProject();
  const graph = project.graphs[activeGraphId]!;
  graph.nodes = [createNode('text', 'source', 'Source', { text: 'Before' + '⭐'.repeat(2000) + 'After' })];
  for (let i = 0; i < 70; i++) {
    graph.nodes.push(createNode('text', 'n' + i, 'Consumer', { text: '{{value}}' }));
    graph.connections.push(wire('source', 'output', 'n' + i, 'value'));
  }
  const harness = createHarness({}, { project });
  const result = await payload(harness, { type: 'inspect-nodes', nodeIds: ['source'], downstream: 6 });
  assert.equal(result.truncated, true);
  assert.equal(result.nodes.length, 24);
  assert.equal(result.connections.length, 64);
  assert.match(String(result.nodes[0]!.settings.text), /^Before/);
  assert.doesNotMatch(JSON.stringify(result), /After/);
  const { path, startLine } = result.nodes[0]!;
  assert.match(harness.workspace.readDocument(path, startLine, 10).contents, /After/);
  for (const node of graph.nodes) node.data = { text: '⭐'.repeat(2000) };
  const dense = await payload(createHarness({}, { project }), {
    type: 'inspect-nodes',
    nodeIds: ['source'],
    downstream: 1,
  });
  assert.ok(dense.truncated && dense.nodes.length > 1 && dense.nodes.length < 24);
  assert.ok(Buffer.byteLength(JSON.stringify(dense)) <= 32 * 1024);
});

test('resource reads return the public descriptors without credentials, commands or environment variables', async () => {
  const harness = createHarness({
    projectDataManifest: [
      { id: 'dataset' as DataId, digest: 'sha256:test', metadata: { title: 'Dataset', apiKey: 'hidden' } },
    ],
  });
  const result = await execute(harness, {
    type: 'list-project-resources',
    kinds: ['data', 'knowledge-store', 'mcp-server'],
    limit: 20,
  });
  assert.equal(result.status, 'ok');
  assert.deepEqual(structuredClone(result.payload), {
    resources: [
      { kind: 'data', id: 'dataset', displayName: 'Dataset', digest: 'sha256:test' },
      { kind: 'knowledge-store', id: 'books', displayName: 'Books', provider: 'test' },
      { kind: 'mcp-server', id: 'local', displayName: 'local', disabled: false },
    ],
  });
});

test('revision changes before or during a read discard its payload and cancellation stops the read', async (t) => {
  let revision = 0;
  const harness = createHarness({
    getDiagnostics: () => {
      revision++;
      return [];
    },
  });
  t.mock.method(harness.workspace, 'getDraftRevision', () => revision);
  const request = { type: 'get-diagnostics' } as const;
  // The first read advances the draft while running. The same snapshot is stale on the second read.
  for (const stage of ['during', 'before']) {
    const result = await harness.executor.execute(request, {
      requestId: stage,
      requestIndex: 0,
      observedDraftRevision: 0,
      draft: harness.workspace.getDraft(),
      abortSignal: new AbortController().signal,
    });
    assert.equal(result.status, 'failed', stage);
    assert.equal(result.error.code, 'stale-read-context', stage);
    assert.equal(revision, 1, stage);
  }

  await assert.rejects(
    harness.executor.execute(request, {
      requestId: 'canceled',
      requestIndex: 0,
      observedDraftRevision: revision,
      draft: harness.workspace.getDraft(),
      abortSignal: AbortSignal.abort(new Error('read canceled')),
    }),
    /read canceled/,
  );
  assert.equal(revision, 1);
});

test('read-virtual-document exposes complete source text through bounded windows without exposing host secrets', async () => {
  const harness = createHarness();
  const path = getVirtualGraphDocumentPath(activeGraphId);
  const result = await execute(harness, {
    type: 'read-virtual-document',
    path,
    startLine: 1,
    lineCount: 2_000,
  });

  assert.equal(result.status, 'ok');
  const payload = result.payload as VirtualGraphDocumentRead;
  assert.equal(payload.path, path);
  assert.equal(payload.graphId, activeGraphId);
  assert.equal(payload.draftRevision, 0);
  assert.equal(payload.startLine, 1);
  assert.equal(payload.lineCount, payload.totalLineCount);
  assert.equal(payload.truncated, false);
  assert.match(payload.contents, /const book = \{\{bookContent\}\};/u);
  assert.match(payload.contents, /without dropping chapters/u);
  assert.match(payload.contents, /\$graphBuilderSecret: host-secret:/u);
  assert.doesNotMatch(JSON.stringify(result), /must-never-reach-the-model/u);

  const continuationOffset = payload.contents.indexOf('graph:');
  const continuation = await execute(
    harness,
    {
      type: 'read-virtual-document',
      path,
      startOffset: continuationOffset,
    },
    1,
  );
  assert.equal(continuation.status, 'ok');
  const rest = continuation.payload as VirtualGraphDocumentRead;
  assert.equal(rest.startOffset, continuationOffset);
  assert.equal(rest.contents, payload.contents.slice(continuationOffset));

  const unknown = await execute(
    harness,
    {
      type: 'read-virtual-document',
      path: 'graphs/unknown.yaml',
    },
    2,
  );
  assert.equal(unknown.status, 'failed');
  assert.equal(unknown.error.code, 'unknown-document');
  assert.doesNotMatch(unknown.error.message, /graphs\/unknown\.yaml/);
});

type Template = {
  authoringChoiceId: string;
  status: string;
  node: ChartNode;
  spec: {
    description: string;
    usage?: string;
    settings: GraphBuilderSettingDescriptor[];
    ports: {
      inputs: { id: string; dataType: string; required?: boolean }[];
      outputs: { id: string; title?: string }[];
    };
  };
};

async function templates(
  harness: ReturnType<typeof createHarness>,
  authoringChoiceIds: string[],
  authoringSettings?: Record<string, string | string[] | number | boolean>,
) {
  const result = await execute(harness, { type: 'get-node-templates', authoringChoiceIds, authoringSettings });
  assert.equal(result.status, 'ok');
  assert.doesNotMatch(JSON.stringify(result), /must-never-reach-the-model/u);
  return (result.payload as unknown as { templates: Template[] }).templates;
}

test('catalog search resolves exact choices per query and keeps discovery separate from templates', async () => {
  const harness = createHarness();
  const search = async (...queries: string[]) =>
    (await payload(harness, { type: 'search-node-types', queries, limit: 50 })).matches;
  const exact = await search('If', 'registered:if', 'IF/ELSE');
  assert.deepEqual(
    exact.map((match) => match.authoringChoiceId),
    ['registered:if', 'registered:ifElse'],
  );
  const mixed = await search('if', 'subgra');
  assert.equal(mixed[0]?.authoringChoiceId, 'registered:if');
  assert.ok(mixed.some((match) => match.authoringChoiceId === 'registered:subGraph'));
  const [direct] = await templates(harness, ['ifElse']);
  assert.equal(direct!.authoringChoiceId, exact[1]!.authoringChoiceId);
  assert.ok(direct!.spec.description.length > exact[1]!.description.length);
});

test('every registered built-in returns a usable default template and ports from that same instance', async () => {
  const harness = createHarness();
  const choices = harness.catalog.listEntries().map((entry) => entry.authoringChoiceId);
  for (let start = 0; start < choices.length; start += 16) {
    const batch = choices.slice(start, start + 16);
    const results = await templates(harness, batch);
    assert.deepEqual(
      results.map((item) => item.authoringChoiceId),
      batch,
    );
    for (const [index, item] of results.entries()) {
      assert.equal(item.status, 'ok', item.authoringChoiceId);
      assert.equal(item.node.id, `NEW_NODE_${index + 1}`);
      assert.ok(item.spec.description && item.spec.ports, item.authoringChoiceId);
      if (item.node.type === 'destructure') {
        const { pathPortIds } = item.node.data as { pathPortIds: string[] };
        assert.deepEqual(
          item.spec.ports.outputs.map(({ id }) => id),
          pathPortIds,
        );
      }
    }
  }
});

test('configured templates use editor options, runtime constraints and the configured dynamic ports', async () => {
  const harness = createHarness();
  const [text] = await templates(harness, ['registered:text'], { text: 'Hello, {{name}}' });
  assert.equal((text!.node.data as { normalizeLineEndings: boolean }).normalizeLineEndings, false);
  const [normalized] = await templates(harness, ['registered:text'], { normalizeLineEndings: true });
  assert.equal((normalized!.node.data as { normalizeLineEndings: boolean }).normalizeLineEndings, true);
  const code = 'const summary = {{wholeBookSummary}};\nreturn { summary };';
  const [configured] = await templates(harness, ['registered:codeNew'], { code });
  assert.equal((configured!.node.data as { code: string }).code, code);
  assert.deepEqual(
    configured!.spec.ports.inputs.map(({ id }) => id),
    ['wholeBookSummary'],
  );
  assert.deepEqual(
    configured!.spec.ports.outputs.map(({ id }) => id),
    ['output', 'field:summary'],
  );
  assert.match(configured!.spec.usage!, /require/u);

  const [profileChat] = await templates(harness, ['registered:llmChatV2'], { configurationMode: 'profile' });
  assert.equal(profileChat!.spec.ports.inputs.find(({ id }) => id === 'llmProfile')?.required, true);

  const [query] = await templates(harness, ['registered:queryWorkflowEvents'], {
    useQueryInput: true,
    catchQueryFailures: true,
  });
  assert.match(query!.spec.usage!, /Rivet Server Node/u);
  assert.equal(query!.spec.ports.inputs.find(({ id }) => id === 'query')?.required, true);
  assert.ok(query!.spec.ports.outputs.some(({ id }) => id === 'error'));

  const paths = ['$.customer.name', '$.customer.age'];
  const [split] = await templates(harness, ['registered:destructure'], { paths });
  const ids = (split!.node.data as { pathPortIds: string[] }).pathPortIds;
  assert.equal(new Set(ids).size, paths.length);
  assert.deepEqual(
    split!.spec.ports.outputs.map(({ id, title }) => [id, title]),
    paths.map((path, i) => [ids[i], path]),
  );
  assert.equal(harness.workspace.getDraftRevision(), 0);
});

test('template controls validate enum and numeric choices without exposing secrets', async () => {
  const harness = createHarness();
  const [compare] = await templates(harness, ['registered:compare'], { comparisonFunction: '<=' });
  assert.ok(compare!.spec.settings.find(({ key }) => key === 'comparisonFunction')?.allowedValues?.includes('<='));
  const [llm] = await templates(harness, ['registered:llmChatV2']);
  assert.equal(llm!.spec.settings.find(({ key }) => key === 'temperature')?.min, 0);
  assert.equal(
    llm!.spec.settings.some(({ key }) => /headers|apiKey/iu.test(key)),
    false,
  );
  for (const [type, settings] of [
    ['compare', { comparisonFunction: 'unknown' }],
    ['graphReference', { graphId: 'not-a-project-graph' }],
    ['llmChatV2', { temperature: -1 }],
    ['llmChatV2', { apiKey: 'must-never-reach-the-model' }],
    ['llmChatV2', { autoContinueToolCalls: true, useToolCalling: false }],
  ] as const) {
    const [rejected] = await templates(harness, [`registered:${type}`], settings);
    assert.equal(rejected!.status, 'unsupported');
    assert.equal(rejected!.node, undefined);
  }
});
