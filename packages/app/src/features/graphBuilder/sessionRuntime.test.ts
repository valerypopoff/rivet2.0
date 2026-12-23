import assert from 'node:assert/strict';
import test from 'node:test';
import {
  NodeRegistration,
  serializeProject,
  deserializeProject,
  type Project,
  getCodeOutputFields,
  prepareCodeOutputEdit,
  type CodeNewNode,
  type NodeGraph,
  registerBuiltInNodes,
  type ChartNode,
  type GraphId,
  type NodeConnection,
  type NodeId,
  type PortId,
  type ProjectId,
} from '@valerypopoff/rivet2-core';
import * as YAML from 'yaml';
import {
  GRAPH_BUILDER_PROTOCOL_VERSION,
  parseGraphBuilderDecision,
  type ComposeDecision,
  type GraphBuilderAuthoringProject,
} from '../../domain/graphBuilder/index.js';
import { captureEvaluationProject, checkProjectChanges } from './evaluation/checks.js';
import { checkExamples, verifyExamples } from './exampleVerification.js';
import { parseGraphBuilderExamples } from './exampleContracts.js';
import type { GraphBuilderBaseIdentity } from './identity.js';
import { prepareGraphBuilderPortEdits } from './nodeEdits.js';
import { createGraphBuilderSessionRuntime } from './sessionRuntime.js';
import type { GraphBuilderPolicyTurn } from './sessionController.js';
import { policyResult } from './policyRunnerTestFixture.js';

const activeGraphId = 'analysis' as GraphId;
const projectId = 'book-agent' as ProjectId;

function instantiateNode(
  registry: NodeRegistration<any, any>,
  type: string,
  id: string,
  title: string,
  x: number,
  y: number,
  data: Record<string, unknown>,
): ChartNode {
  return configureNode(registry.createDynamic(type), id, title, x, y, data);
}

function configureNode(
  template: ChartNode,
  id: string,
  title: string,
  x: number,
  y: number,
  data: Record<string, unknown> = {},
): ChartNode {
  return {
    ...template,
    id: id as NodeId,
    title,
    visualData: { ...template.visualData, x, y },
    data: { ...(template.data as Record<string, unknown>), ...data },
  };
}

function createProject(registry: NodeRegistration<any, any>): GraphBuilderAuthoringProject {
  return {
    metadata: {
      id: projectId,
      title: 'Book agent',
      description: '',
      mainGraphId: activeGraphId,
    },
    graphs: {
      [activeGraphId]: {
        metadata: { id: activeGraphId, name: 'Generate complete book analysis' },
        nodes: [
          instantiateNode(registry, 'graphInput', 'book-content', 'Book content', 0, 0, {
            id: 'bookContent',
            dataType: 'string',
          }),
          instantiateNode(registry, 'graphInput', 'chapters', 'Chapters', 0, 160, {
            id: 'chapters',
            dataType: 'object[]',
          }),
          instantiateNode(registry, 'graphInput', 'book-id', 'Book ID', 0, 320, {
            id: 'bookId',
            dataType: 'string',
          }),
          instantiateNode(registry, 'graphInput', 'source-version', 'Source version', 0, 480, {
            id: 'sourceVersion',
            dataType: 'string',
          }),
          instantiateNode(registry, 'codeNew', 'stage-one', 'Generate analysis prompt', 360, 0, {
            code: 'return {{bookContent}};',
            apiKey: 'host-owned-secret-value',
          }),
          instantiateNode(registry, 'text', 'old-prompt', 'Old one-shot prompt', 680, 0, {
            text: 'Analyze all of this at once:\n{{bookContent}}',
          }),
          instantiateNode(registry, 'llmChatV2', 'old-llm', 'Old one-shot analysis', 1_000, 0, {}),
          instantiateNode(registry, 'graphOutput', 'analysis-output', 'Analysis', 1_320, 0, {
            id: 'analysis',
            dataType: 'any',
          }),
        ],
        connections: [],
      },
    },
  };
}

function baseIdentity(): GraphBuilderBaseIdentity {
  return {
    activeGraphId,
    editorRevision: 1,
    policyConfigFingerprint: 'policy-config',
    projectCanonicalIdentity: 'project-canonical',
    projectFingerprint: 'project-fingerprint',
    projectId,
    protocolVersion: GRAPH_BUILDER_PROTOCOL_VERSION,
    referencedProjectsCanonicalIdentity: '{}',
    referencedProjectsFingerprint: 'referenced-fingerprint',
    registryContractCanonicalIdentity: 'registry-canonical',
    registryContractFingerprint: 'registry-fingerprint',
    validationRulesVersion: '1',
  };
}

function connection(outputNodeId: string, outputId: string, inputNodeId: string, inputId: string): NodeConnection {
  return {
    outputNodeId: outputNodeId as NodeId,
    outputId: outputId as PortId,
    inputNodeId: inputNodeId as NodeId,
    inputId: inputId as PortId,
  };
}

test('Graph Builder reads the full private YAML, uses canonical templates, and accepts a broad parallel multi-stage replacement', async () => {
  const registry = registerBuiltInNodes(new NodeRegistration());
  const project = createProject(registry);
  const observedTurns: GraphBuilderPolicyTurn[] = [];
  let committedDraft: GraphBuilderAuthoringProject | undefined;

  const runtime = createGraphBuilderSessionRuntime({
    authoringProject: project,
    base: baseIdentity(),
    commit: ({ draft, draftRevision, summary }) => {
      committedDraft = draft;
      return {
        status: 'committed',
        commitId: 'commit',
        draftRevision,
        summary,
      };
    },
    executePolicy: async (turn) => {
      observedTurns.push(turn);

      if (turn.draftRevision === 0 && turn.contextResults.length === 0) {
        assert.equal(turn.phase, 'gathering-context');
        assert.equal(turn.workspace.starterTemplates, undefined);
        assert.match(turn.workspace.activeDocument.content, /return \{\{bookContent\}\};/u);
        assert.match(turn.workspace.activeDocument.content, /Analyze all of this at once/u);
        assert.match(turn.workspace.activeDocument.content, /\$graphBuilderSecret: host-secret:/u);
        return policyResult(turn, {
          type: 'request-context',
          requests: [
            {
              type: 'read-virtual-document',
              path: turn.workspace.activeDocumentPath,
              startLine: 1,
              lineCount: 2_000,
            },
            {
              type: 'get-node-templates',
              authoringChoiceIds: [
                'registered:graphInput',
                'registered:codeNew',
                'registered:text',
                'registered:llmChatV2',
              ],
            },
          ],
        });
      }

      if (turn.draftRevision === 0) {
        assert.equal(turn.contextResults.length, 2);
        const documentResult = turn.contextResults[0]!;
        const templateResult = turn.contextResults[1]!;
        assert.equal(documentResult.status, 'ok');
        assert.equal(templateResult.status, 'ok');
        const documentPayload = documentResult.payload as { contents: string; path: string };
        const { templates } = templateResult.payload as unknown as {
          templates: Array<{ authoringChoiceId: string; node: ChartNode; status: string }>;
        };
        const template = (type: string) => {
          const entry = templates.find((t) => t.authoringChoiceId === 'registered:' + type);
          assert.equal(entry?.status, 'ok', type);
          return structuredClone(entry.node);
        };
        const document = YAML.parse(documentPayload.contents) as {
          version: number;
          graph: GraphBuilderAuthoringProject['graphs'][GraphId];
        };
        const existingById = new Map(document.graph.nodes.map((node) => [node.id, node]));
        const stageOne = existingById.get('stage-one' as NodeId)!;
        stageOne.title = 'Build basic facts and whole-book prompt';
        stageOne.data = {
          ...(stageOne.data as Record<string, unknown>),
          code: 'return JSON.stringify({ bookContent: {{bookContent}}, basicFacts: {{basicFacts}} });',
        };

        document.graph.nodes = [
          existingById.get('book-content' as NodeId)!,
          existingById.get('chapters' as NodeId)!,
          existingById.get('book-id' as NodeId)!,
          existingById.get('source-version' as NodeId)!,
          configureNode(template('graphInput'), 'basic-facts', 'Basic facts', 0, 640, {
            id: 'basicFacts',
            dataType: 'object',
            useDefaultValueInput: false,
          }),
          stageOne,
          configureNode(template('llmChatV2'), 'stage-one-llm', 'Generate basic analysis', 680, 0),
          configureNode(template('text'), 'character-prompt', 'Build character prompt', 1_000, 0, {
            text: 'Identify the main characters in {{summary}}.',
          }),
          configureNode(template('text'), 'timeline-prompt', 'Build timeline prompt', 1_000, 260, {
            text: 'Build the timeline for {{characters}} in {{summary}}.',
          }),
          configureNode(template('text'), 'chapters-prompt', 'Build chapter summaries prompt', 1_000, 520, {
            text: 'Summarize chapters for {{characters}} in {{summary}}.',
          }),
          configureNode(template('llmChatV2'), 'character-llm', 'Generate characters', 1_340, 0),
          configureNode(template('llmChatV2'), 'timeline-llm', 'Generate timeline', 1_340, 260),
          configureNode(template('llmChatV2'), 'chapters-llm', 'Generate chapter summaries', 1_340, 520),
          configureNode(template('codeNew'), 'merge-analysis', 'Merge complete analysis', 1_680, 260, {
            code: [
              'return {',
              '  basicFacts: {{basicFacts}},',
              '  wholeBookOverview: {{wholeBookOverview}},',
              '  mainCharacters: {{characters}},',
              '  timeline: {{timeline}},',
              '  chapterSummaries: {{chapterSummaries}},',
              '};',
            ].join('\n'),
          }),
          existingById.get('analysis-output' as NodeId)!,
        ];
        document.graph.connections = [
          connection('book-content', 'data', 'stage-one', 'bookContent'),
          connection('basic-facts', 'data', 'stage-one', 'basicFacts'),
          connection('stage-one', 'output', 'stage-one-llm', 'prompt'),
          connection('stage-one-llm', 'response', 'character-prompt', 'summary'),
          connection('stage-one-llm', 'response', 'timeline-prompt', 'summary'),
          connection('stage-one-llm', 'response', 'chapters-prompt', 'summary'),
          connection('character-prompt', 'output', 'character-llm', 'prompt'),
          connection('character-llm', 'response', 'timeline-prompt', 'characters'),
          connection('character-llm', 'response', 'chapters-prompt', 'characters'),
          connection('timeline-prompt', 'output', 'timeline-llm', 'prompt'),
          connection('chapters-prompt', 'output', 'chapters-llm', 'prompt'),
          connection('basic-facts', 'data', 'merge-analysis', 'basicFacts'),
          connection('stage-one-llm', 'response', 'merge-analysis', 'wholeBookOverview'),
          connection('character-llm', 'response', 'merge-analysis', 'characters'),
          connection('timeline-llm', 'response', 'merge-analysis', 'timeline'),
          connection('chapters-llm', 'response', 'merge-analysis', 'chapterSummaries'),
          connection('merge-analysis', 'output', 'analysis-output', 'value'),
        ];

        return policyResult(turn, {
          type: 'replace-document',
          baseRevision: turn.draftRevision,
          path: documentPayload.path,
          content: YAML.stringify(document, { lineWidth: 0 }),
          summary: 'Split complete book analysis into parallel multi-stage generation.',
        });
      }

      return policyResult(turn, {
        type: 'ready',
        summary: 'Split complete book analysis into parallel multi-stage generation.',
      });
    },
    policyVersion: 'test-policy',
    referencedProjects: {},
    registry,
    request: 'Rebuild complete book analysis as several stages with timeline and chapter summaries in parallel.',
    sessionId: 'virtual-yaml-integration',
    verifyIdentity: () => ({ matches: true, currentFingerprint: 'project-fingerprint' }),
  });

  await runtime.controller.start();
  const previewState = runtime.controller.getState();
  assert.equal(previewState.status, 'ready-for-preview');
  assert.equal(previewState.preview.draftRevision, 1);
  assert.doesNotMatch(JSON.stringify(observedTurns), /host-owned-secret-value/u);
  assert.deepEqual(
    observedTurns.map((t) => t.phase),
    ['gathering-context', 'gathering-context', 'reviewing'],
  );
  const review = observedTurns.at(-1)!;
  assert.equal(review.draftRevision, 1);
  assert.deepEqual(review.contextResults, []);
  assert.equal(previewState.preview.delta.graphDeltas.length, 1);
  const [delta] = previewState.preview.delta.graphDeltas;
  assert.ok(delta);
  assert.equal(delta.addedNodes.length, 9);
  assert.equal(delta.addedConnections.length, 17);
  assert.equal(review.workspace.delta.graphDeltas[0]!.addedNodeCount, delta.addedNodes.length);
  assert.equal(review.workspace.delta.graphDeltas[0]!.addedConnectionCount, delta.addedConnections.length);

  const draft = runtime.getDraft();
  const graph = draft.graphs[activeGraphId]!;
  const nodes = new Map(graph.nodes.map((node) => [String(node.id), node]));
  assert.equal(nodes.get('chapters-llm')?.title, 'LLM Chat - Generate chapter summaries');
  assert.equal(nodes.get('merge-analysis')?.title, 'Code - Merge complete analysis');
  assert.match((nodes.get('merge-analysis')!.data as { code: string }).code, /mainCharacters: \{\{characters\}\}/u);
  assert.equal(nodes.get('basic-facts')?.type, 'graphInput');
  assert.equal((nodes.get('stage-one')!.data as Record<string, unknown>).apiKey, 'host-owned-secret-value');
  assert.equal(nodes.has('old-prompt'), false);
  assert.equal(nodes.has('old-llm'), false);
  assert.deepEqual(
    graph.connections
      .filter((wire) => wire.outputNodeId === 'character-llm')
      .map((wire) => [wire.outputId, wire.inputNodeId, wire.inputId])
      .sort(),
    [
      ['response', 'chapters-prompt', 'characters'],
      ['response', 'merge-analysis', 'characters'],
      ['response', 'timeline-prompt', 'characters'],
    ],
  );

  await runtime.controller.apply();
  assert.equal(runtime.controller.getState().status, 'committed');
  assert.deepEqual(committedDraft, draft);
});
test('large workspaces send a focused overview and can look up nodes, graph paths and templates on demand', async () => {
  const registry = registerBuiltInNodes(new NodeRegistration());
  const project = createProject(registry);
  const graph = project.graphs[activeGraphId]!;
  for (let i = 0; i < 140; i++) {
    const id = `helper-${i}` as GraphId;
    project.graphs[id] = { metadata: { id, name: id }, nodes: [], connections: [] };
    graph.nodes.push(
      instantiateNode(registry, 'text', `n-${i}`, 'Shared prompt', i, 0, {
        text: i === 80 ? 'amount > 100' : 'amount >= 100',
      }),
    );
  }
  project.graphs['helper-99' as GraphId]!.nodes.push(
    instantiateNode(registry, 'text', 'large', 'Large', 0, 0, { text: 'x'.repeat(4 * 1024 * 1024) }),
  );
  graph.connections.push(connection('n-138', 'output', 'n-139', 'missing'));
  const turns: GraphBuilderPolicyTurn[] = [];
  const runtime = createGraphBuilderSessionRuntime({
    authoringProject: project,
    base: baseIdentity(),
    registry,
    referencedProjects: {},
    editScope: { kind: 'selected-nodes', nodeIds: ['n-139' as NodeId] },
    request: 'Inspect the selected prompt and its inputs.',
    verifyIdentity: () => ({ matches: true, currentFingerprint: 'unchanged' }),
    commit: () => assert.fail('Inspection must not commit'),
    executePolicy: async (turn) => {
      turns.push(turn);
      if (turns.length === 2) {
        const result = turn.contextResults[1]!;
        assert.equal(result.status, 'ok');
        const match = (result.payload as { resources: { id: string }[] }).resources[0]!;
        return policyResult(turn, {
          type: 'request-context',
          requests: [{ type: 'inspect-nodes', nodeIds: [match.id] }],
        });
      }
      if (turns.length === 3)
        return policyResult(turn, {
          type: 'replace-document',
          path: turn.workspace.activeDocumentPath,
          baseRevision: 0,
          content: 'version: 1',
        });
      if (turns.length > 3) return policyResult(turn, { type: 'no-change', summary: 'Inspected.' });
      return policyResult(turn, {
        type: 'request-context',
        requests: [
          {
            type: 'read-virtual-document',
            path: turn.workspace.activeDocumentPath,
            startLine: turn.workspace.overview.nodes[0]!.startLine,
            lineCount: 12,
          },
          { type: 'list-project-resources', kinds: ['node'], query: 'amount > 100', limit: 1 },
          { type: 'list-project-resources', kinds: ['graph'], query: 'helper-99', limit: 1 },
          { type: 'get-node-templates', authoringChoiceIds: ['registered:subGraph'] },
        ],
      });
    },
  });
  await runtime.controller.start();
  assert.equal(runtime.controller.getState().status, 'no-change');
  const { workspace, diagnostics } = turns[0]!;
  assert.equal(workspace.activeDocument.content, '');
  assert.ok(workspace.activeDocument.totalLength > 16384);
  assert.equal(workspace.overview.nodeCount, graph.nodes.length);
  assert.equal(workspace.overview.graphCount, 141);
  assert.equal(workspace.overview.nodes[0]!.selected, true);
  assert.equal(workspace.overview.nodes[1]!.id, 'n-138');
  assert.equal(workspace.overview.connections[0]!.inputNodeId, 'n-139');
  assert.ok(workspace.overview.boundaries.some((b) => b.name === 'bookContent'));
  assert.ok(diagnostics.length > 0);
  assert.doesNotMatch(JSON.stringify(turns), /host-owned-secret-value/);
  const results = turns[1]!.contextResults;
  assert.deepEqual(
    results.map((result) => result.status),
    ['ok', 'ok', 'ok', 'ok'],
  );
  assert.match(JSON.stringify(results[0]), /n-139/u);
  assert.ok(!workspace.overview.nodes.some((n) => n.id === 'n-80'));
  assert.equal(results[1]!.status, 'ok');
  const match = (results[1]!.payload as { resources: { id: string; startLine: number; matchedField: string }[] })
    .resources[0]!;
  assert.equal(match.id, 'n-80');
  assert.equal(match.matchedField, 'data.text');
  assert.ok(match.startLine > 1);
  assert.match(JSON.stringify(results[2]), /graphs\/helper-99.yaml/u);
  assert.match(JSON.stringify(results[2]), /interface-only/u);
  assert.match(JSON.stringify(results[3]), /allowedValuesTruncated/u);
  assert.match(JSON.stringify(turns[2]!.contextResults), /amount > 100/);
  assert.ok(turns[3]!.diagnostics.some((issue) => issue.ruleId === 'replacement-requires-complete-document'));
});

test('reading a sibling grants replacement coverage but only an explicit grant allows edits through review and Apply', async () => {
  const registry = registerBuiltInNodes(new NodeRegistration());
  const project = createProject(registry);
  const helper = 'helper' as GraphId;
  project.graphs[helper] = {
    metadata: { id: helper, name: 'Helper', description: undefined },
    nodes: [
      instantiateNode(registry, 'text', 'short', 'Short', 0, 0, { text: 'old' }),
      { ...instantiateNode(registry, 'text', 'other', 'Other', 400, 0, { text: 'untouched' }), description: undefined },
    ],
    connections: [],
  };
  const replacement = 'new content '.repeat(9000);
  for (const access of ['interface-only', 'read-only', 'editable']) {
    const authorized = access === 'editable';
    const turns: GraphBuilderPolicyTurn[] = [];
    let committed: GraphBuilderAuthoringProject | undefined;
    const runtime = createGraphBuilderSessionRuntime({
      authoringProject: project,
      base: baseIdentity(),
      registry,
      referencedProjects: {},
      editScope: authorized
        ? { kind: 'additional-graphs', graphIds: [helper] }
        : access === 'read-only'
          ? { kind: 'current-graph', readGraphIds: [helper] }
          : undefined,
      request: 'Update the helper.',
      verifyIdentity: () => ({ matches: true, currentFingerprint: 'unchanged' }),
      commit: ({ draft, draftRevision, summary }) => {
        committed = draft;
        return { status: 'committed', commitId: 'commit', draftRevision, summary };
      },
      executePolicy: async (turn) => {
        turns.push(turn);
        const path = turn.workspace.documents.find((d) => d.graphId === helper)!.path;
        if (turns.length === 1)
          return policyResult(turn, {
            type: 'request-context',
            requests: [
              { type: 'read-virtual-document', path, startLine: 1, lineCount: 100 },
              { type: 'list-project-resources', graphId: helper, kinds: ['node'], query: 'old', limit: 2 },
              { type: 'inspect-nodes', graphId: helper, nodeIds: ['short'] },
            ],
          });
        if (turns.length === 2) {
          const read = turn.contextResults[0]!;
          if (access === 'interface-only') {
            return policyResult(turn, { type: 'no-change', summary: 'Read access required.' });
          }
          assert.equal(read.status, 'ok');
          const contents = (read.payload as { contents: string }).contents;
          return policyResult(turn, {
            type: 'replace-document',
            path,
            baseRevision: 0,
            content: contents.replace('text: old', 'text: ' + replacement.trim()),
          });
        }
        return policyResult(turn, { type: turn.draftRevision ? 'ready' : 'no-change', summary: 'Done.' });
      },
    });
    await runtime.controller.start();
    assert.equal(turns[0]!.workspace.documents[1]!.digest, undefined);
    assert.equal(turns[0]!.workspace.documents[1]!.access, access);
    if (access === 'interface-only') {
      assert.equal(turns.length, 2);
      for (const denied of turns[1]!.contextResults) {
        assert.equal(denied.status, 'failed');
        assert.equal(denied.error.code, 'outside-read-scope');
      }
      assert.doesNotMatch(JSON.stringify(turns), /untouched/);
      assert.equal(turns[1]!.workspace.documents[1]!.digest, undefined);
      continue;
    }
    assert.equal(turns.length, 3);
    assert.ok(turns[1]!.workspace.documents[1]!.digest);
    assert.ok(turns[1]!.contextResults.every((r) => r.status === 'ok'));
    assert.equal(runtime.controller.getState().status, authorized ? 'ready-for-preview' : 'no-change');
    assert.equal(runtime.getDraftRevision(), authorized ? 1 : 0);
    if (!authorized) {
      assert.equal(turns[2]!.diagnostics[0]!.ruleId, 'outside-edit-scope');
      assert.deepEqual(runtime.getDraft(), project);
      continue;
    }
    assert.equal(turns[2]!.phase, 'reviewing');
    assert.doesNotMatch(JSON.stringify(turns[2]), /new content/u);
    const edited = runtime.getDraft().graphs[helper]!;
    assert.deepEqual(edited.metadata, project.graphs[helper]!.metadata);
    assert.deepEqual(edited.nodes[1], project.graphs[helper]!.nodes[1]);
    assert.equal(runtime.getReviewGraph(activeGraphId, 1), undefined);
    const change = runtime.getReviewGraph(helper, 1)!.changes[0]!;
    assert.equal(YAML.parse(change.before).data.text, 'old');
    assert.equal(YAML.parse(change.after).data.text, replacement.trim());
    await runtime.controller.apply();
    assert.equal((committed!.graphs[helper]!.nodes[0]!.data as { text: string }).text, replacement.trim());
    assert.deepEqual(committed!.graphs[activeGraphId], project.graphs[activeGraphId]);
  }
});

test('transactional Code edits keep a selected node wired across renames and reject unrelated replacements', async () => {
  const registry = registerBuiltInNodes(new NodeRegistration());
  const project = createProject(registry);
  const graph = project.graphs[activeGraphId]!;
  const code = instantiateNode(registry, 'codeNew', 'code', 'Code', 0, 0, { code: 'return { total: 1 };' });
  graph.nodes = [code, graph.nodes.at(-1)!];
  graph.connections = [connection('code', 'field:total', 'analysis-output', 'value')];
  const edits = ['return { other: 42 };', 'return { sum: 1 };', 'return { amount: 1 };'];
  let step = 0;
  let committed: GraphBuilderAuthoringProject | undefined;
  const runtime = createGraphBuilderSessionRuntime({
    authoringProject: project,
    base: baseIdentity(),
    registry,
    referencedProjects: {},
    editScope: { kind: 'selected-nodes', nodeIds: [code.id] },
    request: 'Rename the result and keep the existing output wired.',
    verifyIdentity: () => ({ matches: true, currentFingerprint: 'unchanged' }),
    commit: ({ draft, draftRevision, summary }) => {
      committed = draft;
      return { status: 'committed', commitId: 'commit', draftRevision, summary };
    },
    executePolicy: async (turn) => {
      if (step === 1) {
        assert.equal(turn.phase, 'repairing');
        assert.equal(turn.draftRevision, 0);
      }
      if (turn.draftRevision > 0) {
        if (!turn.contextResults.length)
          return policyResult(turn, {
            type: 'request-context',
            requests: [{ type: 'inspect-nodes', nodeIds: ['code'] }],
          });
        const result = turn.contextResults[0]!;
        assert.equal(result.status, 'ok');
        const { nodes } = result.payload as { nodes: { ports: { outputs: { id: string; title: string }[] } }[] };
        assert.equal(nodes[0]!.ports.outputs.find((p) => p.id === 'field:total')?.title, step === 2 ? 'sum' : 'amount');
      }
      if (step === edits.length) return policyResult(turn, { type: 'ready', summary: 'Renamed output.' });
      if (step === 2) {
        return policyResult(turn, {
          type: 'compose',
          baseRevision: turn.draftRevision,
          graphs: [
            {
              target: 'active',
              nodes: [],
              connections: [],
              updates: [{ id: 'code', settings: { code: edits[step++]! } }],
            },
          ],
        });
      }
      const active = turn.workspace.activeDocument;
      const doc = YAML.parse(active.content) as { graph: NodeGraph };
      doc.graph.nodes[0]!.data = { code: edits[step++], inferredOutputFields: [{ id: 'field:total', key: 'other' }] };
      return policyResult(turn, {
        type: 'replace-document',
        path: active.path,
        baseRevision: turn.draftRevision,
        content: YAML.stringify(doc),
      });
    },
  });
  await runtime.controller.start();
  assert.equal(runtime.controller.getState().status, 'ready-for-preview');
  assert.equal(runtime.getDraftRevision(), 2);
  assert.equal(committed, undefined);
  const manual = prepareCodeOutputEdit(prepareCodeOutputEdit((code as CodeNewNode).data, { code: edits[1]! }), {
    code: edits[2]!,
  });
  const preview = runtime.getDraft().graphs[activeGraphId]!;
  assert.deepEqual(preview.nodes[0]!.data, manual);
  assert.deepEqual(preview.connections, graph.connections);
  await runtime.controller.apply();
  assert.deepEqual(committed!.graphs[activeGraphId], preview);
});

test('a private caller can block preview without disclosing its details to repair, reads or metrics', async () => {
  const registry = registerBuiltInNodes(new NodeRegistration());
  const project = createProject(registry);
  project.graphs[activeGraphId]!.nodes = [];
  const hidden = 'checkout' as GraphId;
  project.graphs[hidden] = {
    metadata: { id: hidden, name: 'Checkout' },
    nodes: [
      instantiateNode(registry, 'subGraph', 'canary-call', 'canary-title', 0, 0, {
        graphId: activeGraphId,
        useErrorOutput: true,
        inputData: { name: { type: 'string', value: 'canary-value' } },
      }),
    ],
    connections: [],
  };
  const turns: GraphBuilderPolicyTurn[] = [];
  const metrics: unknown[] = [];
  const { controller } = createGraphBuilderSessionRuntime({
    authoringProject: project,
    base: baseIdentity(),
    registry,
    referencedProjects: {},
    request: 'Expose an error result.',
    verifyIdentity: () => ({ matches: true, currentFingerprint: 'unchanged' }),
    commit: () => assert.fail('Cannot commit a broken contract'),
    metricsSink: { record: (event) => metrics.push(event) },
    executePolicy: async (turn) => {
      turns.push(turn);
      if (turns.length === 1)
        return policyResult(turn, {
          type: 'compose',
          baseRevision: 0,
          complete: true,
          graphs: [
            {
              target: 'active',
              nodes: [
                { id: 'reason', type: 'text', title: 'Missing name message', settings: { text: 'Missing name' } },
                { id: 'out', type: 'graphOutput', settings: { id: 'error', dataType: 'string' } },
              ],
              connections: [['reason', 'output', 'out', 'value']],
            },
          ],
        });
      if (turns.length === 2)
        return policyResult(turn, {
          type: 'request-context',
          requests: [{ type: 'get-diagnostics' }, { type: 'list-project-resources', kinds: ['caller'], limit: 5 }],
        });
      return policyResult(turn, {
        type: 'cannot-complete',
        reasonCode: 'request-conflict',
        reason: 'Preserve the existing contract.',
      });
    },
  });
  await controller.start();
  assert.equal(turns[1]!.phase, 'repairing');
  assert.ok(turns[1]!.diagnostics.some((d) => d.ruleId === 'restricted-caller' && !d.graphId));
  assert.match(JSON.stringify(turns[2]!.contextResults[0]), /restricted-caller/);
  assert.doesNotMatch(
    JSON.stringify([turns, metrics, controller.getConversation()]),
    /canary-|call-port-collision|affected-caller/,
  );
});

test('the original argument stays the baseline across accepted edits, rejected batches and a revert', async () => {
  const registry = registerBuiltInNodes(new NodeRegistration());
  const project = createProject(registry);
  const helper = 'helper' as GraphId;
  const inputData = { label: { type: 'string', value: 'saved label' } };
  const call = instantiateNode(registry, 'subGraph', 'call', 'Call', 0, 0, { graphId: helper, inputData });
  project.graphs[activeGraphId] = { metadata: { id: activeGraphId, name: 'Main' }, nodes: [call], connections: [] };
  project.graphs[helper] = {
    metadata: { id: helper, name: 'Helper' },
    nodes: [instantiateNode(registry, 'graphInput', 'input', 'Input', 0, 0, { id: 'label', dataType: 'string' })],
    connections: [],
  };
  const seen: number[] = [];
  let applied: GraphBuilderAuthoringProject | undefined;
  const { controller, getDraft } = createGraphBuilderSessionRuntime({
    authoringProject: project,
    base: baseIdentity(),
    registry,
    referencedProjects: {},
    editScope: { kind: 'selected-nodes', nodeIds: [call.id] },
    request: 'Update this call.',
    verifyIdentity: () => ({ matches: true, currentFingerprint: 'unchanged' }),
    commit: ({ draft, draftRevision, summary }) => {
      applied = draft;
      return { status: 'committed', commitId: 'test', draftRevision, summary };
    },
    executePolicy: async (turn) => {
      seen.push(turn.draftRevision);
      if (turn.phase === 'reviewing') return policyResult(turn, { type: 'ready', summary: 'Review' });
      const { path, content } = turn.workspace.activeDocument;
      const doc = YAML.parse(content) as { graph: NodeGraph };
      const edited = doc.graph.nodes[0]!;
      if (seen.length === 1) doc.graph.nodes = [];
      else if (!turn.draftRevision) {
        assert.equal(turn.diagnostics[0]?.ruleId, 'outside-edit-scope');
        delete (edited.data as { inputData?: unknown }).inputData;
      } else if (turn.draftRevision === 1) edited.title = 'New title';
      else Object.assign(edited.data as object, { inputData });
      return policyResult(turn, {
        type: 'replace-document',
        path,
        baseRevision: turn.draftRevision,
        content: YAML.stringify(doc),
      });
    },
  });
  await controller.start();
  for (const revision of [1, 2, 3]) {
    const state = controller.getState();
    assert.equal(state.status, 'ready-for-preview');
    assert.equal(state.preview.draftRevision, revision);
    assert.equal(
      state.preview.diagnostics.some((d) => d.ruleId === 'lost-call-override'),
      revision !== 3,
    );
    if (revision === 1) await controller.refine('Rename this node too.');
    if (revision === 2) await controller.refine('Restore the original label.');
  }
  assert.deepEqual(seen.slice(0, 2), [0, 0]);
  assert.deepEqual((call.data as { inputData: unknown }).inputData, inputData);
  assert.equal(applied, undefined);
  assert.deepEqual(getDraft().graphs[activeGraphId]!.nodes, [{ ...call, title: 'New title' }]);
  await controller.apply();
  assert.deepEqual(applied, getDraft());
});

test('clarifications and refinements edit one private draft, review from the original and apply only the last approval', async () => {
  const registry = registerBuiltInNodes(new NodeRegistration());
  const project = createProject(registry);
  const graph = project.graphs[activeGraphId]!;
  graph.nodes = [
    instantiateNode(registry, 'text', 'prompt', 'Prompt', 0, 0, { text: 'Original', apiKey: 'host-owned-secret' }),
    graph.nodes.at(-1)!,
  ];
  graph.connections = [connection('prompt', 'output', 'analysis-output', 'value')];
  const turns: GraphBuilderPolicyTurn[] = [];
  const commits: GraphBuilderAuthoringProject[] = [];
  const runtime = createGraphBuilderSessionRuntime({
    authoringProject: project,
    base: baseIdentity(),
    registry,
    referencedProjects: {},
    request: 'Update the greeting',
    isFrozen: (_graph, id) => id === 'analysis-output',
    verifyIdentity: () => ({ matches: true, currentFingerprint: 'unchanged' }),
    commit: ({ draft, draftRevision, summary }) => {
      commits.push(draft);
      return { status: 'committed', commitId: 'commit', draftRevision, summary };
    },
    executePolicy: async (turn) => {
      turns.push(turn);
      if (turns.length === 1) return policyResult(turn, { type: 'clarify', question: 'Which greeting?' });
      if (turn.phase === 'reviewing') return policyResult(turn, { type: 'ready', summary: 'Untrusted claim' });
      const { path, content } = turn.workspace.activeDocument;
      const doc = YAML.parse(content) as { graph: NodeGraph };
      const data = doc.graph.nodes[0]!.data as { text: string };
      data.text = turn.draftRevision ? data.text + '!' : 'Hello';
      return policyResult(turn, {
        type: 'replace-document',
        path,
        baseRevision: turn.draftRevision,
        content: YAML.stringify(doc),
      });
    },
  });
  const { controller, getReviewGraph } = runtime;
  await controller.start();
  const question = controller.getState();
  assert.equal(question.status, 'awaiting-user');
  await controller.resume(question.resumeToken, 'Hello');
  const first = controller.getState();
  assert.equal(first.status, 'ready-for-preview');
  assert.equal(first.preview.canRefine, true);
  await Promise.all([controller.refine('Add emphasis'), controller.apply(), controller.refine('Duplicate')]);
  assert.equal(commits.length, 0);
  const second = controller.getState();
  assert.equal(second.status, 'ready-for-preview');
  assert.equal(second.preview.draftRevision, 2);
  assert.equal(turns.length, 5);
  const followUp = turns[3]!;
  assert.equal(followUp.userRequest, 'Update the greeting');
  assert.ok(
    followUp.transcript.some(
      (t) => t.type === 'decision' && t.decision.type === 'clarify' && t.decision.question === 'Which greeting?',
    ),
  );
  assert.ok(followUp.transcript.some((t) => t.type === 'clarification-answer' && t.answer === 'Hello'));
  const request = followUp.transcript.at(-1)!;
  assert.equal(request.type, 'refinement');
  assert.equal(request.request, 'Add emphasis');
  assert.equal(request.previousSummary, first.preview.summary);
  assert.ok(second.preview.diagnostics.some((d) => d.ruleId === 'frozen-output' && d.nodeId === 'analysis-output'));
  assert.doesNotMatch(JSON.stringify(turns), /frozen-output/);
  const latest = getReviewGraph(activeGraphId, 2, true)!.changes[0]!;
  assert.equal(YAML.parse(latest.before).data.text, 'Hello');
  assert.deepEqual(latest.fields, ['data.text']);
  assert.deepEqual(
    controller.getConversation().map((m) => m.text),
    ['Update the greeting', 'Which greeting?', 'Hello', first.preview.summary, 'Add emphasis', second.preview.summary],
  );
  assert.equal(getReviewGraph(activeGraphId, 1), undefined);
  const review = getReviewGraph(activeGraphId, 2)!;
  assert.doesNotMatch(JSON.stringify([turns, review, controller.getConversation()]), /host-owned-secret/);
  assert.equal(review.nodes[0]!.kind, 'changed');
  const change = review.changes[review.nodes[0]!.change!]!;
  assert.equal(YAML.parse(change.before).data.text, 'Original');
  assert.deepEqual(YAML.parse(change.after).data, {
    ...(graph.nodes[0]!.data as object),
    text: 'Hello!',
    apiKey: '[redacted]',
  });
  await controller.apply();
  assert.equal(commits.length, 1);
  assert.deepEqual(commits[0]!.graphs[activeGraphId]!.nodes[0]!.data, {
    ...(graph.nodes[0]!.data as object),
    text: 'Hello!',
  });
});

test('new Code field wires follow allocated IDs and existing identities take priority over template aliases', () => {
  const registry = registerBuiltInNodes(new NodeRegistration());
  const code = instantiateNode(registry, 'codeNew', 'code', 'Code', 0, 0, {
    code: 'return { current: 1 };',
    inferredOutputFields: [{ key: 'current', id: 'field:old' }],
  });
  const graph = { nodes: [code], connections: [connection('code', 'field:old', 'output', 'value')] };
  const edited = structuredClone(graph);
  edited.nodes[0]!.data = { code: 'return { current: 1, old: 2, extra: 3 };' };
  edited.connections.push(connection('code', 'field:extra', 'text', 'input'));
  prepareGraphBuilderPortEdits(graph, edited);
  const fields = getCodeOutputFields((edited.nodes[0] as CodeNewNode).data);
  assert.deepEqual(edited.connections[0], graph.connections[0]);
  assert.equal(edited.connections[1]!.outputId, fields.find(({ key }) => key === 'extra')!.id);
  assert.notEqual(fields.find(({ key }) => key === 'old')!.id, 'field:old');
});

test('case edits follow reordered rows, migrate companion wires and require explicit disconnection on removal', () => {
  const registry = registerBuiltInNodes(new NodeRegistration());
  const match = instantiateNode(registry, 'matchCase', 'match', 'Match', 0, 0, {});
  match.data = { cases: ['A', 'B'], returnValue: 'custom', valueInputMode: 'per-output' };
  const graph = {
    nodes: [match],
    connections: [
      connection('source', 'output', 'match', 'value-case1'),
      connection('match', 'case1', 'sink', 'input'),
    ],
  };
  const edited = structuredClone(graph);
  edited.nodes[0]!.data = { ...(match.data as object), cases: ['B', 'A'] };
  prepareGraphBuilderPortEdits(graph, edited);
  const { casePortIds } = edited.nodes[0]!.data as { casePortIds: string[] };
  assert.equal(edited.connections[0]!.inputId, `value-${casePortIds[1]}`);
  assert.equal(edited.connections[1]!.outputId, casePortIds[1]);
  const removed = structuredClone(edited);
  removed.nodes[0]!.data = { cases: ['B'] };
  assert.throws(() => prepareGraphBuilderPortEdits(edited, removed), /remove the affected wires/u);
});

test('legacy Code list edits use the manual identifier rules for both ends of the node', () => {
  const registry = registerBuiltInNodes(new NodeRegistration());
  const legacy = instantiateNode(registry, 'code', 'legacy', 'Legacy', 0, 0, {});
  const graph = {
    nodes: [legacy],
    connections: [connection('source', 'output', 'legacy', 'input1'), connection('legacy', 'output1', 'sink', 'input')],
  };
  const edited = structuredClone(graph);
  edited.nodes[0]!.data = { ...(legacy.data as object), inputNames: ['start here'], outputNames: ['end-here'] };
  prepareGraphBuilderPortEdits(graph, edited);
  assert.deepEqual(edited.connections, [
    connection('source', 'output', 'legacy', 'start_here'),
    connection('legacy', 'end_here', 'sink', 'input'),
  ]);
});
test('local examples need bounded, typed output expectations and safe keys', () => {
  const example = { inputs: { flag: true }, outputs: { total: 0, profile: { name: 'Ada' } } };
  const [parsed] = parseGraphBuilderExamples(JSON.stringify([example])) ?? [];
  assert.deepEqual(parsed?.inputs.flag, { type: 'boolean', value: true });
  assert.deepEqual(parsed?.outputs.total, { type: 'number', value: 0 });
  assert.deepEqual(parsed?.outputs.profile, { type: 'object', value: example.outputs.profile });
  for (const invalid of [
    '[{"inputs":{},"outputs":{}}]',
    '[{"inputs":{},"outputs":{"id":null}}]',
    '[{"inputs":{},"outputs":{"constructor":true}}]',
    JSON.stringify(Array(9).fill(example)),
    JSON.stringify([{ inputs: {}, outputs: { text: 'a'.repeat(16_384) } }]),
  ])
    assert.equal(parseGraphBuilderExamples(invalid), undefined);
});

test('repairing different outputs of one case is progress even when each mismatch is the same type', async () => {
  const registry = registerBuiltInNodes(new NodeRegistration());
  const project = createProject(registry);
  const graph = project.graphs[activeGraphId]!;
  const keys = ['a', 'b', 'c'];
  graph.nodes = keys.flatMap((key, index) => [
    instantiateNode(registry, 'number', 'num-' + key, 'Number', 0, index * 200, { value: 0 }),
    instantiateNode(registry, 'graphOutput', 'out-' + key, 'Output', 500, index * 200, { id: key, dataType: 'number' }),
  ]);
  graph.connections = keys.map((key) => connection('num-' + key, 'value', 'out-' + key, 'value'));
  const runtime = createGraphBuilderSessionRuntime({
    authoringProject: project,
    base: baseIdentity(),
    registry,
    referencedProjects: {},
    request: 'Set all three results to one',
    compareOriginal: true,
    examples: parseGraphBuilderExamples('[{"inputs":{},"outputs":{"a":1,"b":1,"c":1}}]'),
    verifyIdentity: () => ({ matches: true, currentFingerprint: 'unchanged' }),
    commit: () => assert.fail('Only preview the result'),
    executePolicy: async (turn) => {
      const id = 'num-' + (keys[turn.draftRevision - 1] ?? 'a');
      return policyResult(turn, {
        type: 'compose',
        baseRevision: turn.draftRevision,
        complete: true,
        graphs: [
          {
            target: 'active',
            nodes: [],
            connections: [],
            updates: [{ id, settings: { value: turn.draftRevision ? 1 : 2 } }],
          },
        ],
      });
    },
  });
  await runtime.controller.start();
  const state = runtime.controller.getState();
  assert.equal(state.status, 'ready-for-preview');
  assert.equal(state.preview.draftRevision, 4);
  assert.equal(state.preview.examples?.status, 'passed');
  const trace = runtime.controller.getTrace();
  assert.deepEqual(
    trace.attempts.map((t) => t.issues.includes('example-output-mismatch')),
    [true, true, true, false],
  );
});

test('only the exact repaired draft earns local example evidence, without leaking the example or trusting the model', async () => {
  const registry = registerBuiltInNodes(new NodeRegistration());
  const project = createProject(registry);
  const graph = project.graphs[activeGraphId]!;
  graph.nodes = [
    instantiateNode(registry, 'graphInput', 'in', 'Input', 0, 0, { id: 'input', dataType: 'string' }),
    instantiateNode(registry, 'text', 'format', 'Format', 200, 0, { text: '{{input}}' }),
    instantiateNode(registry, 'graphOutput', 'out', 'Output', 400, 0, { id: 'output', dataType: 'string' }),
  ];
  graph.connections = [connection('in', 'data', 'format', 'input'), connection('format', 'output', 'out', 'value')];
  const examples = parseGraphBuilderExamples(
    '[{"inputs":{"input":"PRIVATE"},"outputs":{"output":"PRIVATE!"}},{"inputs":{"input":"ok"},"outputs":{"output":"ok!"}}]',
  );
  assert.ok(examples);
  for (const scenario of ['repair', 'stall', 'unsupported', 'lost', 'restored', 'no-examples']) {
    let commits = 0;
    const turns: GraphBuilderPolicyTurn[] = [];
    const runtime = createGraphBuilderSessionRuntime({
      authoringProject: project,
      base: baseIdentity(),
      registry,
      referencedProjects: {},
      examples: scenario === 'no-examples' ? [] : examples,
      compareOriginal: scenario === 'stall' || scenario === 'lost',
      mutableBoundaryGraphIds: scenario === 'stall' ? [activeGraphId] : [],
      request: 'Append an exclamation mark',
      verifyIdentity: () => ({ matches: true, currentFingerprint: 'unchanged' }),
      commit: ({ draftRevision, summary }) => {
        commits++;
        return { status: 'committed', draftRevision, summary, commitId: 'approved' };
      },
      executePolicy: async (turn) => {
        turns.push(turn);
        const active = turn.workspace.activeDocument;
        const doc = YAML.parse(active.content) as { graph: NodeGraph };
        doc.graph.nodes[1]!.data = {
          text: scenario === 'repair' && turn.draftRevision > 1 ? '{{input}}!' : '{{input}}?' + turn.draftRevision,
        };
        if (scenario === 'stall') {
          // Churning node IDs cannot reset the no-progress limit.
          const id = ('out-' + turn.draftRevision) as NodeId;
          doc.graph.nodes[2]!.id = id;
          doc.graph.connections[1]!.inputNodeId = id;
        }
        if (scenario === 'repair') {
          if (turn.draftRevision === 0) doc.graph.connections.pop();
          if (turn.draftRevision === 1) doc.graph.connections.push(connection('format', 'output', 'out', 'value'));
        }
        if (scenario === 'restored' && turn.draftRevision === 2) {
          doc.graph.nodes.pop();
          doc.graph.nodes[1]!.data = { text: '{{input}}!' };
        }
        if (scenario === 'unsupported' || (turn.draftRevision === 1 && ['lost', 'restored'].includes(scenario))) {
          // The checked component now passes. Skipping the independent Code
          // node still cannot clear the earlier failure or authorize Apply.
          doc.graph.nodes[1]!.data = { text: '{{input}}!' };
          doc.graph.nodes.push(
            instantiateNode(registry, 'codeNew', 'unsafe', 'Local computation', 200, 400, {
              code: 'throw new Error("must not run")',
            }),
          );
        }
        return policyResult(turn, {
          type: 'replace-document',
          complete: true,
          path: active.path,
          baseRevision: turn.draftRevision,
          content: YAML.stringify(doc),
        });
      },
    });
    await runtime.controller.start();
    const state = runtime.controller.getState();
    assert.doesNotMatch(JSON.stringify([turns, state]), /PRIVATE/);
    assert.equal(commits, 0);
    if (scenario === 'lost' || scenario === 'restored') {
      assert.equal(state.status, 'ready-for-preview');
      assert.equal(state.preview.unresolvedExampleRevision, 1);
      assert.equal(state.preview.examples?.status, 'unsupported');
      assert.match(state.preview.diagnostics[0]!.message, /revision 1.*output.*string.*format/i);
      assert.equal(turns[1]!.diagnostics[0]!.nodeId, 'out');
      await runtime.controller.apply();
      await runtime.controller.apply({ previewId: state.preview.previewId, acceptUnverifiedRevision: 1 });
      assert.equal(commits, 0);
      if (scenario === 'restored') {
        await runtime.controller.refine('Use a Text node instead.');
        const corrected = runtime.controller.getState();
        assert.equal(corrected.status, 'ready-for-preview');
        assert.equal(corrected.preview.unresolvedExampleRevision, undefined);
        assert.equal(corrected.preview.examples?.status, 'passed');
        await runtime.controller.undoLastEdit(corrected.preview.previewId);
        const restored = runtime.controller.getState();
        assert.equal(restored.status, 'ready-for-preview');
        assert.equal(restored.preview.unresolvedExampleRevision, 1);
        assert.deepEqual(restored.preview.examples, state.preview.examples);
        assert.deepEqual(restored.preview.diagnostics, state.preview.diagnostics);
        await runtime.controller.apply({ previewId: state.preview.previewId, acceptUnverifiedRevision: 2 });
        assert.equal(commits, 0);
        await runtime.controller.apply({ previewId: restored.preview.previewId, acceptUnverifiedRevision: 2 });
      } else {
        await runtime.controller.apply({ previewId: state.preview.previewId, acceptUnverifiedRevision: 2 });
        const applied = runtime.controller.getState();
        assert.equal(applied.status, 'committed');
        assert.equal(applied.behavior?.check.status, 'unsupported');
      }
      assert.equal(commits, 1);
      continue;
    }
    if (scenario === 'stall') {
      assert.equal(state.status, 'failed');
      assert.equal(state.result.status, 'failed');
      assert.equal(state.result.failure.code, 'repair-stalled');
      assert.equal(state.behavior?.revision, 3);
      assert.equal(state.behavior?.check.status, 'failed');
      assert.equal(runtime.getDraftRevision(), 3);
      continue;
    }
    assert.equal(state.status, 'ready-for-preview');
    assert.equal(turns.length, scenario === 'repair' ? 3 : 1);
    if (scenario === 'repair') {
      assert.equal(turns[1]!.phase, 'repairing');
      assert.equal(turns[1]!.diagnostics[0]?.ruleId, 'disconnected-graph-output');
      assert.deepEqual(
        turns[2]!.diagnostics.map((d) => d.ruleId),
        ['example-output-mismatch', 'example-output-mismatch'],
      );
      assert.equal(state.preview.draftRevision, 3);
      assert.deepEqual(state.preview.examples, { status: 'passed', count: 2 });
      assert.deepEqual(
        state.preview.diagnostics.map((d) => [d.ruleId, d.nodeId]),
        [['affected-output', 'out']],
      );
    } else {
      assert.equal(state.preview.examples?.status, scenario);
      await runtime.controller.apply({ previewId: state.preview.previewId });
      if (scenario === 'unsupported') {
        assert.equal(commits, 0);
        await runtime.controller.apply({
          previewId: state.preview.previewId,
          acceptUnverifiedRevision: state.preview.draftRevision,
        });
      }
      assert.equal(commits, 1);
    }
    await runtime.controller.cancel();
  }
});

test('a single canvas builds, repairs and reviews nested calls with generated IDs and shared helpers', async () => {
  const registry = registerBuiltInNodes(new NodeRegistration());
  const project = createProject(registry);
  project.graphs[activeGraphId] = { metadata: { id: activeGraphId, name: 'Main' }, nodes: [], connections: [] };
  let published: GraphBuilderAuthoringProject | undefined;
  const findings: string[] = [];
  let step = 0;
  const runtime = createGraphBuilderSessionRuntime({
    authoringProject: project,
    registry,
    referencedProjects: {},
    base: baseIdentity(),
    editScope: { kind: 'current-graph', allowCreateGraphs: true },
    request: 'Create Main -> Middle -> Leaf, also call Leaf from Main.',
    verifyIdentity: () => ({ matches: true, currentFingerprint: 'unchanged' }),
    commit: ({ draft, draftRevision, summary }) => {
      published = draft;
      return { status: 'committed', commitId: 'test', draftRevision, summary };
    },
    executePolicy: async (turn) => {
      const { workspace, draftRevision: baseRevision } = turn;
      for (const d of turn.diagnostics) findings.push(d.ruleId);
      const documents = workspace.documents;
      const leaf = documents.find((d) => d.name === 'Leaf')!;
      const middle = documents.find((d) => d.name === 'Middle')!;
      const ready = () => policyResult(turn, { type: 'ready', summary: 'Review' });
      const read = (path: string) =>
        policyResult(turn, {
          type: 'request-context',
          requests: [{ type: 'read-virtual-document', path, startLine: 1, lineCount: 200 }],
        });
      const replace = (
        source: { path: string; contents: string },
        nodes: ChartNode[],
        connections: NodeConnection[],
      ) => {
        const doc = { version: YAML.parse(source.contents).version, graph: { nodes, connections } };
        return policyResult(turn, {
          type: 'replace-document',
          path: source.path,
          baseRevision,
          content: YAML.stringify(doc),
        });
      };
      const call = (id: string, graphId: string) => instantiateNode(registry, 'subGraph', id, id, 0, 0, { graphId });
      const input = (id: string) => instantiateNode(registry, 'graphInput', id, id, 0, 0, { id, dataType: 'number' });
      const output = (id: string) =>
        instantiateNode(registry, 'graphOutput', id, id, 500, 0, { id, dataType: 'boolean' });
      const argumentsFor = (target: string, amount = 'amount') => [
        connection(amount, 'data', target, 'amount'),
        connection('limit', 'data', target, 'limit'),
      ];
      const source = () => {
        const result = turn.contextResults[0]!;
        assert.equal(result.status, 'ok');
        return result.payload as { path: string; contents: string };
      };
      const reviseLeaf = (port: string, recursive = false) => {
        const doc = source();
        const graph = YAML.parse(doc.contents).graph as NodeGraph;
        graph.nodes = graph.nodes.filter((n) => n.id !== 'recursive');
        const result = graph.nodes.find((n) => n.id === 'leaf-result')!;
        (result.data as { id: string }).id = port;
        if (recursive) graph.nodes.push(call('recursive', middle.graphId));
        return replace(doc, graph.nodes, graph.connections);
      };
      switch (++step) {
        case 1:
          return policyResult(turn, { type: 'create-graphs', baseRevision, names: ['Leaf', 'Middle'] });
        case 2:
          return ready();
        case 3: {
          const starters = workspace.starterTemplates!;
          const compare = starters.find((t) => t.authoringChoiceId === 'registered:compare');
          const [setting] = compare!.settings as { key: string; allowedValues: string[] }[];
          assert.equal(setting?.key, 'comparisonFunction');
          assert.ok(setting.allowedValues.includes('>='));
          assert.ok(starters.some((t) => t.authoringChoiceId === 'registered:ifElse'));
          return policyResult(turn, {
            type: 'request-context',
            requests: [leaf, middle].map((d) => ({
              type: 'read-virtual-document',
              path: d.path,
              startLine: 1,
              lineCount: 100,
            })),
          });
        }
        case 4:
          return replace(
            source(),
            [
              input('amount'),
              input('limit'),
              instantiateNode(registry, 'compare', 'compare', 'At least', 250, 0, { comparisonFunction: '>=' }),
              { ...output('enough'), id: 'leaf-result' as NodeId },
            ],
            [
              connection('amount', 'data', 'compare', 'a'),
              connection('limit', 'data', 'compare', 'b'),
              connection('compare', 'output', 'leaf-result', 'value'),
            ],
          );
        case 5:
          return policyResult(turn, {
            type: 'request-context',
            requests: [
              {
                type: 'get-node-templates',
                authoringChoiceIds: ['registered:subGraph'],
                authoringSettings: { graphId: leaf.graphId },
              },
            ],
          });
        case 6: {
          const previous = turn.transcript.find(
            (item) =>
              item.type === 'read-result' &&
              item.result.status === 'ok' &&
              (item.result.payload as { path?: string }).path === middle.path,
          );
          assert.ok(previous?.type === 'read-result' && previous.result.status === 'ok');
          assert.ok(previous.draftRevision < turn.draftRevision);
          const spec = turn.contextResults[0]!;
          assert.equal(spec.status, 'ok');
          const template = spec.payload as unknown as { templates: Array<{ node: ChartNode; status: string }> };
          assert.equal(template.templates[0]!.status, 'ok');
          return replace(
            previous.result.payload as { path: string; contents: string },
            [
              input('amount'),
              input('limit'),
              { ...template.templates[0]!.node, id: 'child' as NodeId, title: 'Evaluate child rule' },
              output('result'),
            ],
            [...argumentsFor('child'), connection('child', 'enough', 'result', 'value')],
          );
        }
        case 7:
          return replace(
            { path: workspace.activeDocumentPath, contents: workspace.activeDocument.content },
            [
              input('east'),
              input('west'),
              input('limit'),
              call('nested', middle.graphId),
              call('direct', leaf.graphId),
              output('first'),
              output('second'),
            ],
            [
              ...argumentsFor('nested', 'east'),
              ...argumentsFor('direct', 'west'),
              connection('nested', 'result', 'first', 'value'),
              connection('direct', 'enough', 'second', 'value'),
            ],
          );
        case 8:
          assert.equal(workspace.starterTemplates, undefined);
          return policyResult(turn, { type: 'discard-created-graphs', baseRevision, graphIds: [leaf.graphId] });
        case 9:
          return ready();
        case 10:
          return read(leaf.path);
        case 11:
          return reviseLeaf('renamed');
        case 12:
          return ready();
        case 13: {
          const broken = turn.diagnostics.filter((issue) => issue.ruleId === 'connection-port-existence');
          assert.deepEqual(
            broken.map((issue) => [issue.graphId, issue.nodeId, issue.portId]).sort(),
            [
              [activeGraphId, 'direct', 'enough'],
              [middle.graphId, 'child', 'enough'],
            ].sort(),
          );
          return read(leaf.path);
        }
        case 14:
          return reviseLeaf('enough', true);
        case 15:
          return ready();
        case 16:
          return read(leaf.path);
        case 17:
          return reviseLeaf('enough');
        default:
          return ready();
      }
    },
  });
  await runtime.controller.start();
  const state = runtime.controller.getState();
  assert.equal(state.status, 'ready-for-preview', JSON.stringify(state));
  assert.equal(state.preview.delta.graphDeltas.filter((d) => d.graphChange === 'created').length, 2);
  const helper = state.preview.delta.graphDeltas.find((d) => d.graphName === 'Leaf')!.graphId as GraphId;
  assert.ok(runtime.getReviewGraph(helper, state.preview.draftRevision)!.nodes.every((n) => n.kind === 'added'));
  assert.equal(published, undefined);
  assert.equal(Object.keys(project.graphs).length, 1);
  await runtime.controller.refine('Revise the Leaf then check its callers.');
  assert.equal(
    runtime.controller.getState().status,
    'ready-for-preview',
    JSON.stringify(runtime.controller.getState()),
  );
  for (const rule of [
    'empty-helper',
    'unreachable-helper',
    'invalid-project',
    'connection-port-existence',
    'recursive-helper',
  ])
    assert.ok(findings.includes(rule), rule + JSON.stringify(findings));
  await runtime.controller.apply();
  assert.equal(Object.keys(runtime.getDraft().graphs).length, 3);
  assert.deepEqual(published, runtime.getDraft());
  await verifySharedHelper(project, published!, helper);
});

async function verifySharedHelper(project: Project, published: Project, helper: GraphId) {
  const [reopened] = deserializeProject(serializeProject(published));
  const examples = parseGraphBuilderExamples(`[
    {"inputs":{"east":5,"west":2,"limit":5},"outputs":{"first":true,"second":false}},
    {"inputs":{"east":1,"west":7,"limit":3},"outputs":{"first":false,"second":true}}
  ]`)!;
  const checks = (candidate: Project) =>
    checkExamples(candidate.graphs[activeGraphId]!, examples, new AbortController().signal, {
      graphs: candidate.graphs,
      requireFullTree: true,
    });
  assert.deepEqual(await checks(reopened), ['passed', 'passed']);

  const capture = (project: Project) =>
    captureEvaluationProject({
      activeGraphId,
      project,
      referencedProjects: {},
      hostState: { configuredCredentials: {}, classifiedSettings: {} },
    });
  const inputs = { amount: 'number', limit: 'number' };
  const changes = {
    additions: 'both' as const,
    workflowTree: {
      Main: {
        inputs: { east: 'number', west: 'number', limit: 'number' },
        outputs: { first: 'boolean', second: 'boolean' },
        calls: ['Leaf', 'Middle'],
      },
      Middle: { inputs, outputs: { result: 'boolean' }, calls: ['Leaf'] },
      Leaf: { inputs, outputs: { enough: 'boolean' }, calls: [] },
    },
  };
  const baseline = capture(project);
  const candidate = structuredClone(published);
  const score = () => checkProjectChanges(baseline, capture(candidate), changes);
  assert.deepEqual(score(), { projectPreserved: true, changesMatched: true });
  const main = candidate.graphs[activeGraphId]!;
  const amount = main.connections.find((w) => w.inputNodeId === 'direct' && w.inputId === 'amount')!;
  const limit = main.connections.find((w) => w.inputNodeId === 'direct' && w.inputId === 'limit')!;
  const wires = main.connections;
  // A defaulted port can yield correct answers by coincidence.
  main.connections = wires.filter((w) => w !== amount);
  assert.equal(score().changesMatched, false);
  main.connections = wires;

  // Both calls still run with valid types. Only distinct test inputs and
  // an equality case distinguish the following faults from correct behavior.
  [amount.outputNodeId, limit.outputNodeId] = [limit.outputNodeId, amount.outputNodeId];
  assert.equal(score().changesMatched, true);
  assert.deepEqual(await checks(candidate), ['output-mismatch', 'output-mismatch']);
  limit.outputNodeId = 'limit' as NodeId;
  amount.outputNodeId = 'east' as NodeId;
  assert.deepEqual(await checks(candidate), ['output-mismatch', 'output-mismatch']);
  amount.outputNodeId = 'west' as NodeId;
  const leaf = reopened.graphs[helper]!.nodes.find((n) => n.type === 'compare')!;
  leaf.data = { comparisonFunction: '>' };
  assert.deepEqual(await checks(reopened), ['output-mismatch', 'passed']);
  leaf.type = 'codeNew';
  assert.deepEqual(await checks(reopened), ['unsupported-graph', 'unsupported-graph']);

  // Executing a helper while ignoring its result must not satisfy the requested design.
  main.connections = wires.map((w) =>
    w.outputNodeId === 'nested' ? connection('direct', 'enough', 'first', 'value') : w,
  );
  assert.equal(score().changesMatched, false);
  main.connections = wires;
  const port = candidate.graphs[helper]!.nodes.find((n) => n.type === 'graphOutput')!;
  port.data = { id: 'renamed', dataType: 'boolean' };
  assert.equal(score().changesMatched, false);
  candidate.graphs['extra' as GraphId] = candidate.graphs[helper]!;
  assert.equal(score().projectPreserved, false);
}

test('composition stages helpers atomically, corrects rejected records and verifies in the final turn', async () => {
  const registry = registerBuiltInNodes(new NodeRegistration());
  const project = createProject(registry);
  project.graphs[activeGraphId] = { metadata: { id: activeGraphId, name: 'Main' }, nodes: [], connections: [] };
  const output = { id: 'out', type: 'graphOutput', settings: { id: 'ok', dataType: 'boolean' } };
  const compare = {
    id: 'gate',
    type: 'compare',
    title: 'Compare - check threshold',
    settings: { comparisonFunction: '>=' },
  };
  const proposal: ComposeDecision = {
    type: 'compose',
    baseRevision: 0,
    complete: true,
    graphs: [
      {
        target: 'active',
        nodes: [{ id: 'gate', type: 'subGraph', title: 'test eligibility', call: 'new:check' }, output],
        connections: [['gate', 'bad', 'out', 'value']],
      },
      {
        target: 'new:check',
        name: 'Threshold',
        nodes: [
          { id: 'zero', type: 'number', title: 'Lower bound', settings: { value: 0, round: false } },
          { ...compare, title: '' },
          output,
        ],
        connections: [
          ['zero', 'value', 'gate', 'a'],
          ['zero', 'value', 'gate', 'b'],
          ['gate', 'output', 'out', 'value'],
        ],
      },
    ],
  };
  const turns: GraphBuilderPolicyTurn[] = [];
  const runtime = createGraphBuilderSessionRuntime({
    authoringProject: project,
    registry,
    referencedProjects: {},
    base: baseIdentity(),
    editScope: { kind: 'current-graph', allowCreateGraphs: true },
    request: 'Test the inclusive boundary',
    verifyIdentity: () => ({ matches: true, currentFingerprint: 'unchanged' }),
    commit: () => assert.fail('Never applied'),
    limits: { maxPolicyAttempts: 3 },
    examples: parseGraphBuilderExamples('[{"inputs":{},"outputs":{"ok":true}}]'),
    executePolicy: async (turn) => {
      turns.push(turn);
      if (turns.length === 1) return policyResult(turn, proposal);
      const previous = turn.transcript.at(-1);
      assert.equal(previous?.type, 'compacted');
      const patchId = previous.patchId;
      assert.ok(patchId);
      return policyResult(turn, {
        type: 'repair-compose',
        baseRevision: 0,
        patchId,
        complete: true,
        target: turns.length === 2 ? 'new:check' : 'active',
        replacement: turns.length === 2 ? compare : { index: 0, connection: ['gate', 'ok', 'out', 'value'] },
      });
    },
  });
  await runtime.controller.start();
  const state = runtime.controller.getState();
  assert.equal(state.status, 'ready-for-preview', JSON.stringify([state, turns.map((t) => t.diagnostics)]));
  assert.deepEqual(
    turns.map((t) => [t.draftRevision, t.workspace.documents.length]),
    [
      [0, 1],
      [0, 1],
      [0, 1],
    ],
  );
  assert.deepEqual(
    turns[1]!.transcript.filter((item) => item.type === 'decision').map((item) => item.decision),
    [proposal],
  );
  assert.deepEqual(
    turns[2]!.transcript.filter((item) => item.type === 'decision').map((item) => item.decision.type),
    ['repair-compose'],
  );
  assert.match(turns[2]!.diagnostics[0]!.repairHint!, /Target active.*Connection 0.*bad/);
  assert.equal(state.preview.draftRevision, 1);
  assert.deepEqual(state.preview.examples, { status: 'passed', count: 1 });
  assert.equal(state.preview.canRefine, false);
  assert.equal(Object.keys(project.graphs).length, 1);
  const draft = runtime.getDraft();
  const helper = Object.values(draft.graphs).find((g) => g.metadata!.name === 'Threshold')!;
  const main = draft.graphs[activeGraphId]!;
  assert.equal(main.nodes.find((n) => n.id === 'gate')!.title, 'Subgraph - test eligibility');
  assert.equal(helper.nodes.find((n) => n.id === 'gate')!.title, 'Compare - check threshold');
  assert.equal(helper.nodes.find((n) => n.id === 'out')!.title, 'Graph Output - ok');
  const verify = () =>
    verifyExamples(
      main,
      parseGraphBuilderExamples('[{"inputs":{},"outputs":{"ok":true}}]')!,
      new AbortController().signal,
      draft.graphs,
    );
  draft.graphs['unrelated' as GraphId] = {
    metadata: { id: 'unrelated' as GraphId, name: 'Other' },
    nodes: [registry.createDynamic('httpCall')],
    connections: [],
  };
  assert.equal((await verify()).status, 'passed');
  helper.nodes.find((n) => n.id === 'gate')!.data = { comparisonFunction: '>' };
  assert.equal((await verify()).status, 'failed');
  const caller = main.nodes.find((n) => n.id === 'gate')!;
  const call = (id: string) => ({ ...caller, id: id as NodeId });
  main.nodes.push(...Array.from({ length: 15 }, (_, i) => call('other' + i)));
  assert.equal((await verify()).status, 'unsupported');
  main.nodes = [caller, main.nodes.find((n) => n.id === 'out')!];
  helper.nodes.push(call('recursive'));
  assert.equal((await verify()).status, 'unsupported');
  helper.nodes.pop();
  helper.nodes.push(registry.createDynamic('codeNew'));
  assert.equal((await verify()).status, 'unsupported');
  await runtime.controller.cancel();
});

test('compose enforces record, byte and key limits before construction', () => {
  const graph = { target: 'active', nodes: [], connections: Array(128).fill(['a', 'output', 'b', 'value']) };
  const decision = { type: 'compose', baseRevision: 0, graphs: [graph] };
  assert.doesNotThrow(() => parseGraphBuilderDecision(decision));
  graph.connections.push(graph.connections[0]);
  assert.throws(() => parseGraphBuilderDecision(decision));
  const edit = { target: 'active', nodes: [], connections: [] };
  for (const change of [
    { updates: [{ id: 'a', type: 'number' }] },
    { updates: [{ id: 'a', isConditional: 'yes' }] },
    { updates: [{ id: 'a', splitRunMax: 0 }] },
    { updates: [{ id: 'a', settings: JSON.parse('{"__proto__":true}') }] },
    { removeConnections: [['a', 0, 'b', 'value']] },
    { removeNodes: Array(129).fill('a') },
  ])
    assert.throws(() => parseGraphBuilderDecision({ ...decision, graphs: [{ ...edit, ...change }] }));
  const node = { type: 'text', id: 'a', settings: { text: 'x'.repeat(16384) } };
  assert.throws(() =>
    parseGraphBuilderDecision({
      ...decision,
      graphs: [{ target: 'active', nodes: Array(16).fill(node), connections: [] }],
    }),
  );
  assert.throws(() =>
    parseGraphBuilderDecision({
      ...decision,
      graphs: [{ target: 'active', nodes: [{ ...node, settings: JSON.parse('{"__proto__":true}') }], connections: [] }],
    }),
  );
});

test('incremental composition uses actual dynamic ports and lays out all session additions together', async () => {
  const registry = registerBuiltInNodes(new NodeRegistration());
  const project = createProject(registry);
  project.graphs[activeGraphId] = { metadata: { id: activeGraphId, name: 'Main' }, nodes: [], connections: [] };
  const nodes = [
    { type: 'graphInput', id: 'in', settings: { id: 'record', dataType: 'object' } },
    { type: 'destructure', id: 'fields', title: 'Select fields' },
    { type: 'graphOutput', id: 'out', settings: { id: 'value', dataType: 'string' } },
  ];
  async function generate(incremental: boolean) {
    const runtime = createGraphBuilderSessionRuntime({
      authoringProject: project,
      registry,
      referencedProjects: {},
      base: baseIdentity(),
      request: 'Return a field',
      verifyIdentity: () => ({ matches: true, currentFingerprint: 'same' }),
      commit: () => assert.fail('Private draft'),
      limits: { maxPolicyAttempts: incremental ? 2 : 1 },
      executePolicy: async (turn) => {
        const first = incremental && turn.draftRevision === 0;
        return policyResult(turn, {
          type: 'compose',
          baseRevision: turn.draftRevision,
          complete: !first,
          graphs: [
            {
              target: 'active',
              nodes: first ? nodes.slice(0, 2) : incremental ? nodes.slice(2) : nodes,
              connections: first
                ? []
                : [
                    ['in', 'data', 'fields', 'object'],
                    ['fields', 0, 'out', 'value'],
                  ],
            },
          ],
        });
      },
    });
    await runtime.controller.start();
    const state = runtime.controller.getState();
    assert.equal(state.status, 'ready-for-preview', JSON.stringify(state));
    const [saved] = deserializeProject(serializeProject(runtime.getDraft()));
    const graph = saved.graphs[activeGraphId]!;
    const fields = graph.nodes.find((n) => n.id === 'fields')!.data as { pathPortIds: string[] };
    assert.equal(graph.connections.find((w) => w.outputNodeId === 'fields')!.outputId, fields.pathPortIds[0]);
    await runtime.controller.cancel();
    return Object.fromEntries(graph.nodes.map((n) => [n.id, n.visualData]));
  }
  assert.deepEqual(await generate(true), await generate(false));
});

test('a failed multi-graph refinement restores only the latest verified draft and consumes its calls', async () => {
  const registry = registerBuiltInNodes(new NodeRegistration());
  const project = createProject(registry);
  project.graphs[activeGraphId] = { metadata: { id: activeGraphId, name: 'Main' }, nodes: [], connections: [] };
  const turns: GraphBuilderPolicyTurn[] = [];
  let committed: GraphBuilderAuthoringProject | undefined;
  const runtime = createGraphBuilderSessionRuntime({
    authoringProject: project,
    registry,
    referencedProjects: {},
    base: baseIdentity(),
    request: 'Add a text node',
    editScope: { kind: 'current-graph', allowCreateGraphs: true },
    verifyIdentity: () => ({ matches: true, currentFingerprint: 'same' }),
    limits: { maxPolicyAttempts: 5 },
    commit: ({ draft, draftRevision, summary }) => {
      committed = draft;
      return { status: 'committed', commitId: 'test', draftRevision, summary };
    },
    executePolicy: async (turn) => {
      turns.push(turn);
      const baseRevision = turn.draftRevision;
      switch (turns.length) {
        case 1:
        case 2:
          return policyResult(turn, {
            type: 'compose',
            baseRevision,
            complete: true,
            graphs: [
              {
                target: 'active',
                nodes: [{ id: 'text' + turns.length, type: 'text', title: 'Message ' + turns.length }],
                connections: [],
              },
            ],
          });
        case 3:
          return policyResult(turn, { type: 'create-graphs', baseRevision, names: ['Temporary'] });
        case 4:
          throw new Error('provider offline');
        default:
          return policyResult(turn, { type: 'no-change', summary: 'Already done.' });
      }
    },
  });
  const { controller } = runtime;
  await controller.start();
  await controller.refine('Add another');
  const previous = controller.getState();
  assert.equal(previous.status, 'ready-for-preview');
  assert.equal(previous.preview.draftRevision, 2);
  const saved = runtime.getDraft();
  const conversation = controller.getConversation();
  assert.equal(previous.preview.lastEdit?.fromRevision, 1);
  await controller.refine('Attempt a helper');
  assert.equal(turns[3]!.workspace.documents.length, 2);
  const restored = controller.getState();
  assert.equal(restored.status, 'ready-for-preview');
  assert.match(restored.refinementIssue!, /provider/);
  assert.notEqual(restored.preview.previewId, previous.preview.previewId);
  assert.deepEqual(restored.preview, { ...previous.preview, previewId: restored.preview.previewId });
  assert.deepEqual(controller.getConversation(), conversation);
  assert.deepEqual(runtime.getDraft(), saved);
  await controller.refine('Leave it as is');
  assert.equal(turns[4]!.workspace.documents.length, 1);
  assert.doesNotMatch(JSON.stringify(turns[4]), /Temporary|Attempt a helper/);
  const last = controller.getState();
  assert.equal(last.status, 'ready-for-preview');
  assert.equal(last.refinementIssue, undefined);
  assert.equal(last.preview.canRefine, false);
  assert.equal(committed, undefined);
  assert.deepEqual(last.preview.lastEdit, previous.preview.lastEdit);
  assert.deepEqual(controller.getConversation(), conversation);
  await Promise.all([controller.undoLastEdit(last.preview.previewId), controller.apply()]);
  const undo = controller.getState();
  assert.equal(undo.status, 'ready-for-preview');
  assert.equal(undo.preview.lastEdit, undefined);
  assert.equal(undo.preview.draftRevision, 1);
  assert.equal(undo.preview.canRefine, false);
  assert.equal(committed, undefined);
  await controller.apply();
  assert.deepEqual(committed, runtime.getDraft());
  assert.deepEqual(runtime.getDraft().graphs[activeGraphId]!.nodes, saved.graphs[activeGraphId]!.nodes.slice(0, 1));
});

test('five refinements, canceled repair and private undo keep the reviewed layout, instructions and real spend', async () => {
  const registry = registerBuiltInNodes(new NodeRegistration());
  const base = createProject(registry);
  base.graphs[activeGraphId]!.nodes = [];
  const turns: GraphBuilderPolicyTurn[] = [];
  const commits: GraphBuilderAuthoringProject[] = [];
  const runtime = createGraphBuilderSessionRuntime({
    registry,
    authoringProject: base,
    base: baseIdentity(),
    referencedProjects: {},
    request: 'Start here',
    verifyIdentity: () => ({ matches: true, currentFingerprint: 'same' }),
    commit: ({ draft, draftRevision, summary }) => {
      commits.push(draft);
      return { status: 'committed', commitId: 'edit', draftRevision, summary };
    },
    limits: {
      maxPolicyAttempts: 10,
      maxCostUsd: 10,
      maxInputTokens: 10000,
      maxOutputTokens: 10000,
      maxRepairAttempts: 1,
    },
    executePolicy: async (turn, _signal, _activity, onDispatch) => {
      turns.push(turn);
      const last = turn.transcript.at(-1);
      const edit = last?.type === 'refinement' ? last.request : 'initial';
      if (turn.phase === 'repairing') {
        onDispatch({ inputTokens: 50, outputTokens: 100, costUsd: 0.25 });
        await runtime.controller.cancel();
        return policyResult(turn, { type: 'ready', summary: 'late' });
      }
      const result = policyResult(turn, {
        type: 'compose',
        complete: true,
        baseRevision: turn.draftRevision,
        graphs: [
          {
            target: 'active',
            connections: edit === 'step 1' ? [['prefix', 'output', 'text', 'name']] : [],
            nodes: !turn.draftRevision
              ? [{ id: 'text', type: 'text', title: 'Greet by name', settings: { text: 'Hello {{name}}' } }]
              : edit === 'step 1'
                ? [{ id: 'prefix', type: 'text', title: 'Salutation' }]
                : [],
            updates:
              turn.draftRevision > 1
                ? [{ id: edit === 'invalid' ? 'missing' : 'prefix', settings: { text: edit } }]
                : [],
          },
        ],
      });
      return { ...result, usage: { completeness: 'complete', inputTokens: 12, outputTokens: 8, costUsd: 1 } };
    },
  });
  const { controller, getDraft } = runtime;
  function ready() {
    const state = controller.getState();
    assert.equal(state.status, 'ready-for-preview', JSON.stringify(state));
    return state.preview;
  }
  await controller.start();
  const first = getDraft().graphs[activeGraphId]!.nodes[0]!;
  for (let i = 1; i <= 4; i++) await controller.refine('step ' + i);
  const previous = getDraft(),
    messages = controller.getConversation();
  assert.deepEqual(previous.graphs[activeGraphId]!.nodes[0], first);
  await controller.refine('step 5');
  assert.equal(ready().draftRevision, 6);
  await controller.refine('invalid');
  assert.equal(turns.at(-1)?.phase, 'repairing');
  const canceled = ready();
  assert.equal(canceled.lastEdit?.fromRevision, 5);
  await controller.undoLastEdit(canceled.previewId);
  assert.deepEqual(getDraft(), previous);
  assert.deepEqual(controller.getConversation(), messages);
  assert.equal(ready().lastEdit, undefined);
  assert.equal(runtime.getReviewGraph(activeGraphId, ready().draftRevision, true), undefined);
  await controller.refine('replacement');
  const replacement = ready();
  assert.equal(replacement.draftRevision, canceled.draftRevision);
  const turn = turns.at(-1)!;
  assert.equal(turn.contextMode, 'compacted');
  assert.deepEqual(
    turn.transcript.flatMap((t) => (t.type === 'refinement' ? [t.request] : [])),
    ['step 1', 'step 2', 'step 3', 'step 4', 'replacement'],
  );
  assert.equal(turn.remainingBudget.repairAttempts, 1, 'a canceled repair must not shorten the next user request');
  assert.equal(turn.remainingBudget.costUsd, 2.75);
  assert.equal(turn.remainingBudget.costUnknown, true);
  assert.equal(turn.remainingBudget.inputTokens, 10000 - 7 * 12 - 50);
  assert.equal(turn.remainingBudget.outputTokens, 10000 - 7 * 8 - 100);
  assert.equal(controller.getTrace().usage.costUsd, 8, 'the pending call has no reported cost');
  await controller.apply({ previewId: canceled.previewId });
  await controller.undoLastEdit(canceled.previewId);
  assert.deepEqual(ready(), replacement);
  await controller.apply({ previewId: replacement.previewId });
  assert.deepEqual(commits, [getDraft()]);
  assert.deepEqual(base.graphs[activeGraphId]!.nodes, []);
});

test('design warnings reach preview without a second unsolicited model edit', async () => {
  const registry = registerBuiltInNodes(new NodeRegistration());
  const project = createProject(registry);
  project.graphs[activeGraphId] = { metadata: { id: activeGraphId, name: 'Main' }, nodes: [], connections: [] };
  let calls = 0;
  const runtime = createGraphBuilderSessionRuntime({
    authoringProject: project,
    registry,
    referencedProjects: {},
    base: baseIdentity(),
    request: 'Compare two numbers',
    verifyIdentity: () => ({ matches: true, currentFingerprint: 'same' }),
    commit: () => assert.fail('Private draft'),
    executePolicy: async (turn) => {
      calls++;
      return policyResult(turn, {
        type: 'compose',
        baseRevision: 0,
        complete: true,
        graphs: [
          {
            target: 'active',
            nodes: [
              { type: 'number', id: 'left', title: 'left operand' },
              { type: 'number', id: 'right', title: 'right operand' },
              { type: 'compare', id: 'first', title: 'first comparison' },
              { type: 'compare', id: 'second', title: 'second comparison' },
              { type: 'graphOutput', id: 'out', settings: { id: 'equal', dataType: 'boolean' } },
            ],
            connections: [
              ['left', 'value', 'first', 'a'],
              ['right', 'value', 'first', 'b'],
              ['right', 'value', 'second', 'b'],
              ['left', 'value', 'second', 'a'],
              ['first', 'output', 'out', 'value'],
            ],
          },
        ],
      });
    },
  });
  await runtime.controller.start();
  const state = runtime.controller.getState();
  assert.equal(state.status, 'ready-for-preview');
  assert.equal(calls, 1);
  assert.equal(state.preview.diagnostics.find((d) => d.ruleId === 'design-duplicate')?.severity, 'warning');
  assert.equal(runtime.getDraft().graphs[activeGraphId]!.nodes.length, 5);
});
