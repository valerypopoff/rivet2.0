import assert from 'node:assert/strict';
import test from 'node:test';
import {
  NodeRegistration,
  registerBuiltInNodes,
  type ChartNode,
  type DataId,
  type GraphId,
  type NodeId,
  type ProjectId,
} from '@valerypopoff/rivet2-core';
import type { GraphBuilderAuthoringProject, GraphBuilderReadResult } from '../../domain/graphBuilder/index.js';
import { createGraphBuilderAuthoringCatalog, type GraphBuilderSettingDescriptor } from './authoringCatalog.js';
import { createAppGraphBuilderAuthoringSemantics } from './authoringSemantics.js';
import { createGraphBuilderReadExecutor, type GraphBuilderReadExecutorOptions } from './readExecutor.js';
import {
  createVirtualGraphWorkspace,
  getVirtualGraphDocumentPath,
  type VirtualGraphDocumentRead,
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
  options: Partial<
    Pick<GraphBuilderReadExecutorOptions, 'getDraftRevision' | 'getDiagnostics' | 'projectDataManifest'>
  > = {},
) {
  const project = createProject();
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
  const workspace = createVirtualGraphWorkspace({ project });
  const executor = createGraphBuilderReadExecutor({
    activeGraphId,
    catalog,
    semantics,
    getDraft: () => workspace.getDraft(),
    getDraftRevision: () => workspace.getDraftRevision(),
    getDiagnostics: () => [],
    readVirtualDocument: ({ path, startLine, lineCount, startOffset }) =>
      workspace.readDocument(path, startLine, lineCount, startOffset),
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

test('revision changes before or during a read discard its payload and cancellation stops the read', async () => {
  let revision = 0;
  const harness = createHarness({
    getDraftRevision: () => revision,
    getDiagnostics: () => {
      revision++;
      return [];
    },
  });
  const request = { type: 'get-diagnostics' } as const;
  // The first read advances the draft while running. The same snapshot is stale on the second read.
  for (const stage of ['during', 'before']) {
    const result = await execute(harness, request);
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
    ports: { inputs: { id: string; required?: boolean }[]; outputs: { id: string; title?: string }[] };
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
