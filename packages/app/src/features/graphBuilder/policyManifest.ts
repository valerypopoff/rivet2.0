import { graphBuilderPolicyManifest } from '../../graphBuilderAssets.js';
import {
  GRAPH_BUILDER_POLICY_ALLOWED_NODE_TYPES,
  GRAPH_BUILDER_POLICY_ASSET_PATH,
  GRAPH_BUILDER_POLICY_IDS,
  GRAPH_BUILDER_POLICY_INJECTABLE_LLM_DATA_KEYS,
  GRAPH_BUILDER_POLICY_VERSION,
} from './policyAssetContract.js';

export { GRAPH_BUILDER_POLICY_ALLOWED_NODE_TYPES, GRAPH_BUILDER_POLICY_INJECTABLE_LLM_DATA_KEYS };

export const GRAPH_BUILDER_POLICY_RESPONSE_MODE = 'exact-json-text';

export type GraphBuilderPolicyManifest = {
  version: 2;
  policyVersion: string;
  assetPath: string;
  projectId: string;
  normalizedPromptSha256: string;
  allowedInjectedLlmDataKeys: string[];
  graph: { graphId: string; llmNodeId: string; policyTurnInputNodeId: string; decisionOutputNodeId: string };
};

function equalStringArrays(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function parsePolicyManifest(value: unknown): GraphBuilderPolicyManifest {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Graph Builder policy manifest must be an object.');
  }

  const manifest = value as Partial<GraphBuilderPolicyManifest>;
  if (
    manifest.version !== 2 ||
    manifest.policyVersion !== GRAPH_BUILDER_POLICY_VERSION ||
    manifest.assetPath !== GRAPH_BUILDER_POLICY_ASSET_PATH ||
    manifest.projectId !== GRAPH_BUILDER_POLICY_IDS.project ||
    typeof manifest.normalizedPromptSha256 !== 'string' ||
    !Array.isArray(manifest.allowedInjectedLlmDataKeys) ||
    manifest.graph == null ||
    typeof manifest.graph !== 'object'
  ) {
    throw new Error('Graph Builder policy manifest is incomplete.');
  }

  if (!equalStringArrays(manifest.allowedInjectedLlmDataKeys, GRAPH_BUILDER_POLICY_INJECTABLE_LLM_DATA_KEYS)) {
    throw new Error('Graph Builder policy manifest LLM injection allowlist does not match the host contract.');
  }

  const { graph } = manifest;
  if (
    graph.graphId !== GRAPH_BUILDER_POLICY_IDS.graph ||
    graph.llmNodeId !== GRAPH_BUILDER_POLICY_IDS.llm ||
    graph.policyTurnInputNodeId !== GRAPH_BUILDER_POLICY_IDS.policyTurnInput ||
    graph.decisionOutputNodeId !== GRAPH_BUILDER_POLICY_IDS.decisionOutput
  ) {
    throw new Error('Graph Builder policy graph does not match the host contract.');
  }

  return manifest as GraphBuilderPolicyManifest;
}

function deepFreeze<T>(value: T): Readonly<T> {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) {
      deepFreeze(child);
    }
    Object.freeze(value);
  }
  return value;
}

export const GRAPH_BUILDER_POLICY_MANIFEST = deepFreeze(parsePolicyManifest(graphBuilderPolicyManifest));
export { GRAPH_BUILDER_POLICY_VERSION };
