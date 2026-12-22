import {
  GraphInputNodeImpl,
  GraphOutputNodeImpl,
  LLMChatV2NodeImpl,
  TextNodeImpl,
  type ChartNode,
  type GraphId,
  type NodeConnection,
  type NodeGraph,
  type NodeId,
  type PortId,
  type Project,
  type ProjectId,
} from '@valerypopoff/rivet2-core';
import * as YAML from 'yaml';
import { GRAPH_BUILDER_PROTOCOL_VERSION, type GraphBuilderDecision } from '../../domain/graphBuilder/index.js';
import { GRAPH_BUILDER_POLICY_MANIFEST, GRAPH_BUILDER_POLICY_VERSION } from './policyManifest.js';
import { GRAPH_BUILDER_POLICY_SYSTEM_PROMPT } from './policyPrompt.js';
import type { GraphBuilderPolicyExecutionResult, GraphBuilderPolicyTurn } from './sessionController.js';

export function loadPolicyProject(): Promise<Project> {
  return Promise.resolve(createGraphBuilderPolicyTestProject());
}

export function policyTurn(userRequest = 'Create one text node.'): GraphBuilderPolicyTurn {
  return {
    protocolVersion: GRAPH_BUILDER_PROTOCOL_VERSION,
    policyVersion: GRAPH_BUILDER_POLICY_VERSION,
    sessionId: 'session-1',
    turnId: 'turn-1',
    attemptId: 'attempt-1',
    phase: 'editing',
    userRequest,
    draftRevision: 0,
    workspace: createTestPolicyWorkspace('graph-1'),
    transcript: [],
    contextResults: [],
    diagnostics: [],
    remainingBudget: {
      policyAttempts: 4,
      repairAttempts: 2,
      milliseconds: 30_000,
      inputTokens: 100_000,
      outputTokens: 20_000,
      costUsd: 10,
    },
    contextMode: 'full',
  };
}

export function policyResult(
  turn: GraphBuilderPolicyTurn,
  decision: GraphBuilderDecision,
): GraphBuilderPolicyExecutionResult {
  return {
    protocolVersion: GRAPH_BUILDER_PROTOCOL_VERSION,
    policyVersion: turn.policyVersion,
    sessionId: turn.sessionId,
    turnId: turn.turnId,
    attemptId: turn.attemptId,
    decision,
    usage: { completeness: 'unavailable' },
  };
}

export function editOrReady(
  turn: GraphBuilderPolicyTurn,
  edit: (graph: NodeGraph) => void,
  mode: 'replace-document' | 'apply-patch' = 'replace-document',
): GraphBuilderDecision {
  const summary = 'Completed the requested edit.';
  if (turn.draftRevision > 0) return { type: 'ready', summary };
  const { content, truncated, path } = turn.workspace.activeDocument;
  if (truncated) throw new Error('The test edit requires a complete graph document.');
  const document = YAML.parse(content) as { graph: NodeGraph };
  edit(document.graph);
  const next = YAML.stringify(document, null, { indent: 2, lineWidth: 0 });
  const baseRevision = turn.draftRevision;
  if (mode === 'replace-document') return { type: mode, baseRevision, path, content: next, summary };

  const lines = (text: string) => text.replace(/\r?\n$/, '').split(/\r?\n/);
  const before = lines(content);
  const after = lines(next);
  const unifiedDiff = [
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -1,${before.length} +1,${after.length} @@`,
    ...before.map((line) => '-' + line),
    ...after.map((line) => '+' + line),
  ].join('\n');
  return { type: mode, baseRevision, unifiedDiff, summary };
}

export function createTestPolicyWorkspace(id = 'graph') {
  const path = `graphs/${id}.yaml`;
  return {
    version: 1 as const,
    activeDocumentPath: path,
    overview: {
      description: '',
      graphCount: 1,
      nodeCount: 0,
      selectedNodeCount: 0,
      connectionCount: 0,
      boundaryCount: 0,
      boundaries: [],
      nodes: [],
      connections: [],
      resourceCounts: { data: 0, knowledgeStores: 0, mcpServers: 0, nodePrefabs: 0, referencedProjects: 0 },
    },
    delta: { graphDeltas: [] },
    documents: [
      {
        path,
        graphId: id as GraphId,
        name: 'Graph',
        digest: 'digest',
        totalLength: 11,
        totalLines: 1,
        access: 'editable' as const,
      },
    ],
    activeDocument: {
      path,
      digest: 'digest',
      startOffset: 0,
      endOffset: 11,
      totalLength: 11,
      totalLines: 1,
      startLine: 1,
      endLine: 1,
      content: 'version: 1\n',
      truncated: false,
    },
  };
}

/**
 * Creates an in-memory policy project for runner tests. Asset freshness and
 * exact prompt content belong to check-graph-builder-policy; runtime tests
 * should not read repository files.
 */
export function createGraphBuilderPolicyTestProject(): Project {
  const schema = GRAPH_BUILDER_POLICY_MANIFEST.variants.schema;
  const text = GRAPH_BUILDER_POLICY_MANIFEST.variants.text;
  const schemaGraph = {
    metadata: {
      id: schema.graphId as GraphId,
      name: 'Policy Decision (Schema)',
      description: 'Synthetic Graph Builder schema-policy test graph.',
    },
    nodes: [
      createGraphInput(schema.policyTurnInputNodeId, 'policyTurn', 'string'),
      createGraphInput(schema.responseSchemaInputNodeId!, 'responseSchema', 'object'),
      createSystemPrompt('gbps-system-prompt'),
      createLlmNode(schema.llmNodeId, 'json_schema'),
      createGraphOutput(schema.decisionOutputNodeId, 'any'),
    ],
    connections: [
      connection(schema.policyTurnInputNodeId, 'data', schema.llmNodeId, 'prompt'),
      connection(schema.responseSchemaInputNodeId!, 'data', schema.llmNodeId, 'responseSchema'),
      connection('gbps-system-prompt', 'output', schema.llmNodeId, 'systemPrompt'),
      connection(schema.llmNodeId, 'response', schema.decisionOutputNodeId, 'value'),
    ],
  };
  const textGraph = {
    metadata: {
      id: text.graphId as GraphId,
      name: 'Policy Decision (Text)',
      description: 'Synthetic Graph Builder text-policy test graph.',
    },
    nodes: [
      createGraphInput(text.policyTurnInputNodeId, 'policyTurn', 'string'),
      createSystemPrompt('gbpt-system-prompt'),
      createLlmNode(text.llmNodeId, ''),
      createGraphOutput(text.decisionOutputNodeId, 'string'),
    ],
    connections: [
      connection(text.policyTurnInputNodeId, 'data', text.llmNodeId, 'prompt'),
      connection('gbpt-system-prompt', 'output', text.llmNodeId, 'systemPrompt'),
      connection(text.llmNodeId, 'response', text.decisionOutputNodeId, 'value'),
    ],
  };

  return {
    metadata: {
      id: GRAPH_BUILDER_POLICY_MANIFEST.projectId as ProjectId,
      title: 'Graph Builder Policy Test Fixture',
      description: 'In-memory fixture for policy runner tests.',
    },
    graphs: {
      [schemaGraph.metadata.id]: schemaGraph,
      [textGraph.metadata.id]: textGraph,
    },
    plugins: [],
    references: [],
  };
}

function withIdentity<T extends ChartNode>(node: T, id: string, title: string): T {
  return {
    ...node,
    id: id as NodeId,
    title,
  };
}

function createGraphInput(id: string, inputId: string, dataType: 'object' | 'string') {
  const node = withIdentity(GraphInputNodeImpl.create(), id, inputId);
  node.data = {
    id: inputId,
    dataType,
    useDefaultValueInput: false,
  };
  return node;
}

function createSystemPrompt(id: string) {
  const textNode = withIdentity(TextNodeImpl.create(), id, 'Graph Builder Policy');
  textNode.data = {
    text: GRAPH_BUILDER_POLICY_SYSTEM_PROMPT,
    normalizeLineEndings: true,
  };
  return textNode;
}

function createLlmNode(id: string, responseFormat: 'json_schema' | '') {
  const node = withIdentity(LLMChatV2NodeImpl.create(), id, 'Policy Decision');
  node.data = {
    ...node.data,
    configurationMode: 'inline',
    provider: 'openai',
    model: 'graph-builder-policy-test-model',
    apiKeySource: 'environment',
    customProviderApiKeyEnvVarName: '',
    temperature: undefined,
    maxTokens: 32_768,
    responseFormat,
    responseSchemaName: responseFormat === 'json_schema' ? 'graph_builder_decision' : '',
    responseSchemaDescription:
      responseFormat === 'json_schema' ? 'One GraphBuilderDecision for the current policy turn.' : '',
    useAsGraphPartialOutput: false,
    retryOnNon200: false,
    retryOnNon200RepeatTimes: 0,
    retryOnNon200CooldownMs: 0,
    maxToolRounds: 1,
  };
  return node;
}

function createGraphOutput(id: string, dataType: 'any' | 'string') {
  const node = withIdentity(GraphOutputNodeImpl.create(), id, 'Decision');
  node.data = {
    id: 'decision',
    dataType,
  };
  return node;
}

function connection(outputNodeId: string, outputId: string, inputNodeId: string, inputId: string): NodeConnection {
  return {
    outputNodeId: outputNodeId as NodeId,
    outputId: outputId as PortId,
    inputNodeId: inputNodeId as NodeId,
    inputId: inputId as PortId,
  };
}
