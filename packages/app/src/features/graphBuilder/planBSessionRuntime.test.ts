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
  parseGraphBuilderTransactionalDecision,
  type ComposeDecision,
  type GraphBuilderAuthoringProject,
} from '../../domain/graphBuilder/index.js';
import { captureEvaluationProject, checkProjectChanges } from './evaluation/checks.js';
import { checkExamples, verifyExamples } from './exampleVerification.js';
import { parseGraphBuilderExamples } from './exampleContracts.js';
import type { GraphBuilderBaseIdentity } from './identity.js';
import { prepareGraphBuilderNodeEdits } from './nodeEdits.js';
import { createPlanBGraphBuilderSessionRuntime } from './planBSessionRuntime.js';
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
  const created = registry.createDynamic(type);
  return {
    ...created,
    id: id as NodeId,
    title,
    visualData: { ...created.visualData, x, y },
    data: { ...(created.data as Record<string, unknown>), ...data },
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

function cloneTemplate(
  templates: Array<{ authoringChoiceId: string; node: ChartNode; status: string }>,
  authoringChoiceId: string,
  id: string,
  title: string,
  x: number,
  y: number,
  data: Record<string, unknown>,
): ChartNode {
  const match = templates.find(
    (template) => template.authoringChoiceId === authoringChoiceId && template.status === 'ok',
  );
  assert.ok(match, `expected canonical template ${authoringChoiceId}`);
  const node = structuredClone(match.node);
  return {
    ...node,
    id: id as NodeId,
    title,
    visualData: { ...node.visualData, x, y },
    data: { ...(node.data as Record<string, unknown>), ...structuredClone(data) },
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

test('Plan B reads the full private YAML, uses canonical templates, and accepts a broad parallel multi-stage replacement', async () => {
  const registry = registerBuiltInNodes(new NodeRegistration());
  const project = createProject(registry);
  const observedTurns: GraphBuilderPolicyTurn[] = [];
  let committedDraft: GraphBuilderAuthoringProject | undefined;

  const runtime = createPlanBGraphBuilderSessionRuntime({
    activeGraphId,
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
      observedTurns.push(structuredClone(turn));
      assert.doesNotMatch(JSON.stringify(turn), /host-owned-secret-value/u);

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
        assert.ok(documentResult.status === 'ok' && templateResult.status === 'ok');
        const documentPayload = documentResult.payload as unknown as {
          contents: string;
          path: string;
        };
        const templates = (
          templateResult.payload as unknown as {
            templates: Array<{
              authoringChoiceId: string;
              node: ChartNode;
              status: string;
            }>;
          }
        ).templates;
        assert.deepEqual(
          templates.map(({ authoringChoiceId, status }) => ({ authoringChoiceId, status })),
          [
            { authoringChoiceId: 'registered:graphInput', status: 'ok' },
            { authoringChoiceId: 'registered:codeNew', status: 'ok' },
            { authoringChoiceId: 'registered:text', status: 'ok' },
            { authoringChoiceId: 'registered:llmChatV2', status: 'ok' },
          ],
        );

        const document = YAML.parse(documentPayload.contents) as {
          version: number;
          graph: GraphBuilderAuthoringProject['graphs'][GraphId];
        };
        const existingById = new Map(document.graph.nodes.map((node) => [node.id, node]));
        const stageOne = existingById.get('stage-one' as NodeId)!;
        stageOne.title = 'Build basic facts and whole-book prompt';
        stageOne.visualData = { ...stageOne.visualData, x: 360, y: 0 };
        stageOne.data = {
          ...(stageOne.data as Record<string, unknown>),
          code: [
            'const bookContent = {{bookContent}};',
            'const basicFacts = {{basicFacts}};',
            'return JSON.stringify({',
            '  basicFacts,',
            '  requested: ["wholeBookSummary", "themes", "analysisNotes"],',
            '  bookContent,',
            '});',
          ].join('\n'),
        };

        const basicFactsInput = cloneTemplate(
          templates,
          'registered:graphInput',
          'basic-facts',
          'Basic facts',
          0,
          640,
          {
            id: 'basicFacts',
            dataType: 'object',
            useDefaultValueInput: false,
          },
        );
        const stageOneLlm = cloneTemplate(
          templates,
          'registered:llmChatV2',
          'stage-one-llm',
          'Generate basic analysis',
          680,
          0,
          {},
        );
        const characterPrompt = cloneTemplate(
          templates,
          'registered:text',
          'character-prompt',
          'Build character prompt',
          1_000,
          0,
          {
            text: [
              'Using this whole-book analysis:',
              '{{summary}}',
              'Generate mainCharacters and secondaryCharacters.',
            ].join('\n'),
          },
        );
        const timelinePrompt = cloneTemplate(
          templates,
          'registered:text',
          'timeline-prompt',
          'Build timeline prompt',
          1_000,
          260,
          {
            text: [
              'Using this whole-book analysis:',
              '{{summary}}',
              'And these characters:',
              '{{characters}}',
              'Generate the timeline.',
            ].join('\n'),
          },
        );
        const chaptersPrompt = cloneTemplate(
          templates,
          'registered:text',
          'chapters-prompt',
          'Build chapter summaries prompt',
          1_000,
          520,
          {
            text: [
              'Using this whole-book analysis:',
              '{{summary}}',
              'And these characters:',
              '{{characters}}',
              'Summarize every chapter in the manifest.',
            ].join('\n'),
          },
        );
        const characterLlm = cloneTemplate(
          templates,
          'registered:llmChatV2',
          'character-llm',
          'Generate characters',
          1_340,
          0,
          {},
        );
        const timelineLlm = cloneTemplate(
          templates,
          'registered:llmChatV2',
          'timeline-llm',
          'Generate timeline',
          1_340,
          260,
          {},
        );
        const chaptersLlm = cloneTemplate(
          templates,
          'registered:llmChatV2',
          'chapters-llm',
          'Generate chapter summaries',
          1_340,
          520,
          {},
        );
        const merge = cloneTemplate(
          templates,
          'registered:codeNew',
          'merge-analysis',
          'Merge complete analysis',
          1_680,
          260,
          {
            code: [
              'return {',
              '  basicFacts: {{basicFacts}},',
              '  wholeBookOverview: {{wholeBookOverview}},',
              '  mainCharacters: {{characters}},',
              '  timeline: {{timeline}},',
              '  chapterSummaries: {{chapterSummaries}},',
              '};',
            ].join('\n'),
          },
        );

        document.graph.nodes = [
          existingById.get('book-content' as NodeId)!,
          existingById.get('chapters' as NodeId)!,
          existingById.get('book-id' as NodeId)!,
          existingById.get('source-version' as NodeId)!,
          basicFactsInput,
          stageOne,
          stageOneLlm,
          characterPrompt,
          timelinePrompt,
          chaptersPrompt,
          characterLlm,
          timelineLlm,
          chaptersLlm,
          merge,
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

      assert.equal(turn.draftRevision, 1);
      assert.equal(turn.phase, 'reviewing');
      assert.equal(turn.contextResults.length, 0);
      assert.equal(turn.workspace.delta.graphDeltas.length, 1);
      assert.ok(turn.workspace.delta.graphDeltas[0]!.addedNodeCount >= 8);
      assert.ok(turn.workspace.delta.graphDeltas[0]!.addedConnectionCount >= 16);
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
  assert.equal(
    previewState.status,
    'ready-for-preview',
    JSON.stringify({
      previewState,
      turns: observedTurns.map((turn) => ({
        diagnostics: turn.diagnostics,
        draftRevision: turn.draftRevision,
        phase: turn.phase,
        transcript: turn.transcript,
      })),
    }),
  );
  if (previewState.status !== 'ready-for-preview') {
    return;
  }
  assert.equal(previewState.preview.draftRevision, 1);
  assert.equal(previewState.preview.delta.graphDeltas.length, 1);
  assert.ok(previewState.preview.delta.graphDeltas[0]!.addedNodes.length >= 8);
  assert.ok(previewState.preview.delta.graphDeltas[0]!.addedConnections.length >= 16);

  const draft = runtime.getDraft();
  const graph = draft.graphs[activeGraphId]!;
  assert.match(JSON.stringify(graph.nodes), /Generate chapter summaries/u);
  assert.match(JSON.stringify(graph.nodes), /mainCharacters: \{\{characters\}\}/u);
  assert.equal(graph.nodes.find((node) => node.id === ('basic-facts' as NodeId))?.type, 'graphInput');
  assert.equal(
    (graph.nodes.find((node) => node.id === ('stage-one' as NodeId))!.data as Record<string, unknown>).apiKey,
    'host-owned-secret-value',
  );
  assert.equal(
    graph.nodes.some((node) => node.id === ('old-prompt' as NodeId)),
    false,
  );
  assert.equal(
    graph.nodes.some((node) => node.id === ('old-llm' as NodeId)),
    false,
  );
  assert.ok(
    graph.connections.some(
      (candidate) =>
        candidate.outputNodeId === ('character-llm' as NodeId) &&
        candidate.inputNodeId === ('timeline-prompt' as NodeId),
    ),
  );
  assert.ok(
    graph.connections.some(
      (candidate) =>
        candidate.outputNodeId === ('character-llm' as NodeId) &&
        candidate.inputNodeId === ('chapters-prompt' as NodeId),
    ),
  );
  assert.doesNotMatch(JSON.stringify(observedTurns), /host-owned-secret-value/u);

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
    graph.nodes.push(instantiateNode(registry, 'text', `n-${i}`, `Prompt ${i}`, i, 0, {}));
  }
  project.graphs['helper-99' as GraphId]!.nodes.push(
    instantiateNode(registry, 'text', 'large', 'Large', 0, 0, { text: 'x'.repeat(4 * 1024 * 1024) }),
  );
  graph.connections.push(connection('n-138', 'output', 'n-139', 'missing'));
  const turns: GraphBuilderPolicyTurn[] = [];
  const runtime = createPlanBGraphBuilderSessionRuntime({
    activeGraphId,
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
      if (turns.length > 1) return policyResult(turn, { type: 'no-change', summary: 'Inspected.' });
      return policyResult(turn, {
        type: 'request-context',
        requests: [
          {
            type: 'read-virtual-document',
            path: turn.workspace.activeDocumentPath,
            startLine: turn.workspace.overview.nodes[0]!.startLine,
            lineCount: 12,
          },
          { type: 'list-project-resources', kinds: ['node'], query: 'Prompt 80', limit: 1 },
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
  assert.match(JSON.stringify(results[1]), /n-80/u);
  assert.match(JSON.stringify(results[2]), /graphs\/helper-99.yaml/u);
  assert.match(JSON.stringify(results[2]), /read-only/u);
  assert.match(JSON.stringify(results[3]), /allowedValuesTruncated/u);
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
  for (const authorized of [false, true]) {
    const turns: GraphBuilderPolicyTurn[] = [];
    let committed: GraphBuilderAuthoringProject | undefined;
    const runtime = createPlanBGraphBuilderSessionRuntime({
      activeGraphId,
      authoringProject: project,
      base: baseIdentity(),
      registry,
      referencedProjects: {},
      editScope: authorized ? { kind: 'additional-graphs', graphIds: [helper] } : undefined,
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
            requests: [{ type: 'read-virtual-document', path, startLine: 1, lineCount: 100 }],
          });
        if (turns.length === 2) {
          const read = turn.contextResults[0]!;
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
    assert.equal(turns.length, 3);
    assert.equal(turns[0]!.workspace.documents[1]!.digest, undefined);
    assert.equal(turns[0]!.workspace.documents[1]!.access, authorized ? 'editable' : 'read-only');
    assert.ok(turns[1]!.workspace.documents[1]!.digest);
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
  const runtime = createPlanBGraphBuilderSessionRuntime({
    activeGraphId,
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
      if (step === edits.length) return policyResult(turn, { type: 'ready', summary: 'Renamed output.' });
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
  const runtime = createPlanBGraphBuilderSessionRuntime({
    activeGraphId,
    authoringProject: project,
    base: baseIdentity(),
    registry,
    referencedProjects: {},
    request: 'Update the greeting',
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
  prepareGraphBuilderNodeEdits(graph, edited);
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
  prepareGraphBuilderNodeEdits(graph, edited);
  const { casePortIds } = edited.nodes[0]!.data as { casePortIds: string[] };
  assert.equal(edited.connections[0]!.inputId, `value-${casePortIds[1]}`);
  assert.equal(edited.connections[1]!.outputId, casePortIds[1]);
  const removed = structuredClone(edited);
  removed.nodes[0]!.data = { cases: ['B'] };
  assert.throws(() => prepareGraphBuilderNodeEdits(edited, removed), /remove the affected wires/u);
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
  prepareGraphBuilderNodeEdits(graph, edited);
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
  for (const scenario of ['repair', 'stall', 'unsupported', 'no-examples']) {
    const turns: GraphBuilderPolicyTurn[] = [];
    const runtime = createPlanBGraphBuilderSessionRuntime({
      activeGraphId,
      authoringProject: project,
      base: baseIdentity(),
      registry,
      referencedProjects: {},
      examples: scenario === 'no-examples' ? [] : examples,
      request: 'Append an exclamation mark',
      verifyIdentity: () => ({ matches: true, currentFingerprint: 'unchanged' }),
      commit: () => assert.fail('Verification must never commit'),
      executePolicy: async (turn) => {
        turns.push(turn);
        const active = turn.workspace.activeDocument;
        const doc = YAML.parse(active.content) as { graph: NodeGraph };
        doc.graph.nodes[1]!.data = {
          text: scenario === 'repair' && turn.draftRevision > 1 ? '{{input}}!' : '{{input}}?' + turn.draftRevision,
        };
        if (scenario === 'repair') {
          if (turn.draftRevision === 0) doc.graph.connections.pop();
          if (turn.draftRevision === 1) doc.graph.connections.push(connection('format', 'output', 'out', 'value'));
        }
        if (scenario === 'unsupported')
          doc.graph.nodes.push(
            instantiateNode(registry, 'codeNew', 'unsafe', 'Code', 200, 400, {
              code: 'throw new Error("must not run")',
            }),
          );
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
    if (scenario === 'stall') {
      assert.equal(state.status, 'failed');
      assert.equal(state.result.status, 'failed');
      assert.equal(state.result.failure.code, 'repair-stalled');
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
      assert.deepEqual(state.preview.diagnostics, []);
    } else assert.equal(state.preview.examples?.status, scenario);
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
  const runtime = createPlanBGraphBuilderSessionRuntime({
    activeGraphId,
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
      const buildLeaf = (port: string, extra: ChartNode[] = []) =>
        replace(
          source(),
          [
            input('amount'),
            input('limit'),
            instantiateNode(registry, 'compare', 'compare', 'At least', 250, 0, { comparisonFunction: '>=' }),
            output(port),
            ...extra,
          ],
          [
            connection('amount', 'data', 'compare', 'a'),
            connection('limit', 'data', 'compare', 'b'),
            connection('compare', 'output', port, 'value'),
          ],
        );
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
          return buildLeaf('enough');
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
              { ...template.templates[0]!.node, id: 'child' as NodeId },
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
          return buildLeaf('renamed');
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
          return buildLeaf('enough', [call('recursive', middle.graphId)]);
        case 15:
          return ready();
        case 16:
          return read(leaf.path);
        case 17:
          return buildLeaf('enough');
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
  const compare = { id: 'gate', type: 'compare', settings: { comparisonFunction: '>=' } };
  const proposal: ComposeDecision = {
    type: 'compose',
    baseRevision: 0,
    complete: true,
    graphs: [
      {
        target: 'active',
        nodes: [{ id: 'gate', type: 'subGraph', call: 'new:check' }, output],
        connections: [['gate', 'bad', 'out', 'value']],
      },
      {
        target: 'new:check',
        name: 'Threshold',
        nodes: [
          { id: 'zero', type: 'number', settings: { value: 0, round: false } },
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
  const runtime = createPlanBGraphBuilderSessionRuntime({
    activeGraphId,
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
  assert.match(turns[2]!.diagnostics[0]!.repairHint!, /Target active.*Connection 0.*bad/);
  assert.equal(state.preview.draftRevision, 1);
  assert.deepEqual(state.preview.examples, { status: 'passed', count: 1 });
  assert.equal(state.preview.canRefine, false);
  assert.equal(Object.keys(project.graphs).length, 1);
  const draft = runtime.getDraft();
  const helper = Object.values(draft.graphs).find((g) => g.metadata!.name === 'Threshold')!;
  const main = draft.graphs[activeGraphId]!;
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
  assert.doesNotThrow(() => parseGraphBuilderTransactionalDecision(decision));
  graph.connections.push(graph.connections[0]);
  assert.throws(() => parseGraphBuilderTransactionalDecision(decision));
  const node = { type: 'text', id: 'a', settings: { text: 'x'.repeat(16384) } };
  assert.throws(() =>
    parseGraphBuilderTransactionalDecision({
      ...decision,
      graphs: [{ target: 'active', nodes: Array(16).fill(node), connections: [] }],
    }),
  );
  assert.throws(() =>
    parseGraphBuilderTransactionalDecision({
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
    { type: 'destructure', id: 'fields' },
    { type: 'graphOutput', id: 'out', settings: { id: 'value', dataType: 'string' } },
  ];
  async function generate(incremental: boolean) {
    const runtime = createPlanBGraphBuilderSessionRuntime({
      activeGraphId,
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
