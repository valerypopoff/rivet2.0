import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  GraphInputNodeImpl,
  GraphOutputNodeImpl,
  LLMChatV2NodeImpl,
  TextNodeImpl,
} from '../../../packages/core/src/index.ts';
import {
  GRAPH_BUILDER_POLICY_SYSTEM_PROMPT,
  normalizeGraphBuilderPolicyPrompt,
} from '../../../packages/app/src/features/graphBuilder/policyPrompt.ts';
import {
  GRAPH_BUILDER_POLICY_ALLOWED_NODE_TYPES,
  GRAPH_BUILDER_POLICY_ASSET_PATH,
  GRAPH_BUILDER_POLICY_EXPECTED_CONNECTIONS,
  GRAPH_BUILDER_POLICY_IDS,
  GRAPH_BUILDER_POLICY_INJECTABLE_LLM_DATA_KEYS,
  GRAPH_BUILDER_POLICY_SEALED_EMPTY_LLM_DATA_KEYS,
  GRAPH_BUILDER_POLICY_SEALED_FALSE_LLM_DATA_KEYS,
  GRAPH_BUILDER_POLICY_VERSION,
} from '../../../packages/app/src/features/graphBuilder/policyAssetContract.ts';

export { GRAPH_BUILDER_POLICY_ASSET_PATH };
export const GRAPH_BUILDER_POLICY_MANIFEST_PATH = 'packages/app/graphs/graph-builder-policy.manifest.json';

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function withIdentity(node, id, title, x, y) {
  return {
    ...node,
    id,
    title,
    visualData: {
      ...node.visualData,
      x,
      y,
    },
  };
}

function createPolicyTurnInput(id, x, y) {
  const node = withIdentity(GraphInputNodeImpl.create(), id, 'Policy Turn', x, y);
  node.data = {
    id: 'policyTurn',
    dataType: 'string',
    useDefaultValueInput: false,
  };
  return node;
}

function createSystemPromptNode(id, x, y) {
  const node = withIdentity(TextNodeImpl.create(), id, 'Graph Builder Policy', x, y);
  node.data = {
    text: GRAPH_BUILDER_POLICY_SYSTEM_PROMPT,
    normalizeLineEndings: true,
  };
  return node;
}

function createPolicyLlmNode(id, x, y) {
  const node = withIdentity(LLMChatV2NodeImpl.create(), id, 'Policy Decision', x, y);
  node.data = {
    ...node.data,
    configurationMode: 'inline',
    provider: 'openai',
    model: 'gpt-5',
    apiKeySource: 'environment',
    customProviderApiKeyEnvVarName: '',
    // Clear the Chat node default. Some models reject any explicit temperature.
    temperature: undefined,
    maxTokens: 32_768,
    responseFormat: '',
    useAsGraphPartialOutput: false,
    retryOnNon200: false,
    retryOnNon200RepeatTimes: 0,
    retryOnNon200CooldownMs: 0,
    maxToolRounds: 1,
  };
  return node;
}

function createDecisionOutput(id, x, y) {
  const node = withIdentity(GraphOutputNodeImpl.create(), id, 'Decision', x, y);
  node.data = {
    id: 'decision',
    dataType: 'string',
  };
  return node;
}

export function buildGraphBuilderPolicyProject() {
  const ids = GRAPH_BUILDER_POLICY_IDS;
  const graph = {
    metadata: {
      id: ids.graph,
      name: 'Policy Decision (Text)',
      description: 'Graph Builder policy decision for conservative host-side JSON extraction.',
    },
    nodes: [
      createPolicyTurnInput(ids.policyTurnInput, 0, 240),
      createSystemPromptNode(ids.systemPrompt, 420, 0),
      createPolicyLlmNode(ids.llm, 850, 180),
      createDecisionOutput(ids.decisionOutput, 1280, 180),
    ],
    connections: GRAPH_BUILDER_POLICY_EXPECTED_CONNECTIONS.map(([outputNodeId, outputId, inputNodeId, inputId]) => ({
      outputNodeId,
      outputId,
      inputNodeId,
      inputId,
    })),
  };
  return {
    metadata: {
      id: ids.project,
      title: 'Graph Builder Policy',
      description: 'Checked model-policy workflow for Graph Builder.',
    },
    graphs: {
      [ids.graph]: graph,
    },
    plugins: [],
    references: [],
  };
}

export function buildGraphBuilderPolicyManifest() {
  return {
    version: 2,
    policyVersion: GRAPH_BUILDER_POLICY_VERSION,
    assetPath: GRAPH_BUILDER_POLICY_ASSET_PATH,
    projectId: GRAPH_BUILDER_POLICY_IDS.project,
    normalizedPromptSha256: sha256(normalizeGraphBuilderPolicyPrompt(GRAPH_BUILDER_POLICY_SYSTEM_PROMPT)),
    allowedInjectedLlmDataKeys: [...GRAPH_BUILDER_POLICY_INJECTABLE_LLM_DATA_KEYS],
    graph: {
      graphId: GRAPH_BUILDER_POLICY_IDS.graph,
      llmNodeId: GRAPH_BUILDER_POLICY_IDS.llm,
      policyTurnInputNodeId: GRAPH_BUILDER_POLICY_IDS.policyTurnInput,
      decisionOutputNodeId: GRAPH_BUILDER_POLICY_IDS.decisionOutput,
    },
  };
}

function findNode(graph, id, type, errors) {
  const node = graph.nodes.find((candidate) => candidate.id === id);
  if (!node) {
    errors.push(`Missing node ${id}.`);
    return undefined;
  }
  if (node.type !== type) {
    errors.push(`Node ${id} must have type ${type}, found ${node.type}.`);
  }
  return node;
}

function validateGraphEnvelope(graph, errors) {
  const types = graph.nodes.map((node) => node.type).sort();
  if (!isDeepStrictEqual(types, [...GRAPH_BUILDER_POLICY_ALLOWED_NODE_TYPES].sort())) {
    errors.push('Policy graph contains an unexpected node set.');
  }
  for (const node of graph.nodes) {
    if (
      node.disabled ||
      node.isConditional ||
      node.isSplitRun ||
      node.isSplitSequential ||
      node.splitRunConcurrency != null ||
      (node.variants?.length ?? 0) > 0
    ) {
      errors.push(`node ${node.id} enables unsupported execution or variant behavior.`);
    }
  }
  const expected = GRAPH_BUILDER_POLICY_EXPECTED_CONNECTIONS;
  const actual = graph.connections.map((wire) => [wire.outputNodeId, wire.outputId, wire.inputNodeId, wire.inputId]);
  if (
    actual.length !== expected.length ||
    expected.some((edge) => !actual.some((wire) => isDeepStrictEqual(wire, edge)))
  ) {
    errors.push('Policy graph connections do not match the checked topology.');
  }
}

function validateLlmNode(node, errors) {
  if (!node) return;
  const data = node.data ?? {};
  if (data.configurationMode !== 'inline') {
    errors.push(`LLM node ${node.id} must use inline configuration.`);
  }
  if (data.apiKeySource !== 'environment') {
    errors.push(`LLM node ${node.id} must resolve credentials from the environment.`);
  }
  for (const key of GRAPH_BUILDER_POLICY_SEALED_FALSE_LLM_DATA_KEYS) {
    if (data[key]) {
      errors.push(`LLM node ${node.id} must keep ${key} disabled.`);
    }
  }
  for (const key of GRAPH_BUILDER_POLICY_SEALED_EMPTY_LLM_DATA_KEYS) {
    if (data[key] !== '') {
      errors.push(`LLM node ${node.id} must keep ${key} empty.`);
    }
  }
  if (!Array.isArray(data.headers) || data.headers.length !== 0) {
    errors.push(`LLM node ${node.id} must not serialize headers.`);
  }
  if (data.responseFormat !== '') {
    errors.push(`LLM node ${node.id} has the wrong response format.`);
  }
  if (data.retryOnNon200RepeatTimes !== 0 || data.retryOnNon200CooldownMs !== 0) {
    errors.push(`LLM node ${node.id} must not retain lower-level retry settings.`);
  }
  if (data.maxToolRounds !== 1) {
    errors.push(`LLM node ${node.id} must retain the inert single-round tool limit.`);
  }
}

function validateGraph(project, manifest, errors) {
  const config = manifest?.graph;
  if (typeof config?.graphId !== 'string') {
    errors.push('Manifest is missing the policy graph.');
    return;
  }
  const graph = project.graphs?.[config.graphId];
  if (!graph || graph.metadata?.id !== config.graphId) {
    errors.push(`Missing or mismatched policy graph ${config.graphId}.`);
    return;
  }

  validateGraphEnvelope(graph, errors);
  const turnInput = findNode(graph, config.policyTurnInputNodeId, 'graphInput', errors);
  const systemPrompt = findNode(graph, GRAPH_BUILDER_POLICY_IDS.systemPrompt, 'text', errors);
  const llm = findNode(graph, config.llmNodeId, 'llmChatV2', errors);
  const output = findNode(graph, config.decisionOutputNodeId, 'graphOutput', errors);

  if (
    turnInput &&
    (turnInput.data?.id !== 'policyTurn' ||
      turnInput.data.dataType !== 'string' ||
      turnInput.data.useDefaultValueInput !== false ||
      turnInput.data.defaultValue !== undefined)
  ) {
    errors.push(`Graph input ${turnInput.id} does not match policyTurn:string.`);
  }
  if (output && (output.data?.id !== 'decision' || output.data.dataType !== 'string')) {
    errors.push(`Graph output ${output.id} must be the sole decision:string output.`);
  }
  validateLlmNode(llm, errors);

  if (systemPrompt) {
    const normalizedPrompt = normalizeGraphBuilderPolicyPrompt(String(systemPrompt.data?.text ?? ''));
    if (sha256(normalizedPrompt) !== manifest.normalizedPromptSha256) {
      errors.push('Policy graph prompt does not match the checked prompt hash.');
    }
    if (systemPrompt.data?.normalizeLineEndings !== true) {
      errors.push('Policy graph prompt must normalize line endings.');
    }
  }

  if (
    graph.nodes.some((node) => node.type === 'graphInput' && node.data?.id === 'responseSchema') ||
    graph.connections.some((item) => item.inputNodeId === config.llmNodeId && item.inputId === 'responseSchema')
  ) {
    errors.push('Policy graph must not contain a responseSchema input or edge.');
  }
}

export function validateGraphBuilderPolicyAsset(project, manifest) {
  const errors = [];
  if (!isDeepStrictEqual(manifest, buildGraphBuilderPolicyManifest())) {
    errors.push('Manifest does not match the checked Graph Builder policy contract.');
  }

  if (project.metadata?.id !== manifest?.projectId) {
    errors.push('Project ID does not match the policy manifest.');
  }
  if (
    project.data != null ||
    project.nodePrefabs != null ||
    project.uiGraphs != null ||
    project.metadata?.knowledgeStores != null ||
    (project.plugins?.length ?? 0) !== 0 ||
    (project.references?.length ?? 0) !== 0
  ) {
    errors.push('Policy project must not contain data, prefabs, UI graphs, knowledge stores, plugins, or references.');
  }

  const graphIds = Object.keys(project.graphs ?? {});
  if (graphIds.length !== 1 || graphIds[0] !== manifest?.graph?.graphId) {
    errors.push('Policy project must contain exactly the manifested entry graph.');
  }
  validateGraph(project, manifest, errors);

  return errors;
}
