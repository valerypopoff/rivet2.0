import {
  type ChartNode,
  type GraphId,
  type NodeId,
  type NodeInputDefinition,
  type NodeOutputDefinition,
} from '@valerypopoff/rivet2-core';
import { cloneDeep } from 'lodash-es';
import {
  compareGraphBuilderStrings,
  parseGraphBuilderReadResult,
  parsePortableJson,
  type GraphBuilderAuthoringProject,
  type GraphBuilderReadRequest,
  type GraphBuilderReadResult,
  type GraphDiagnostic,
  type PortableJsonObject,
  type PortableJsonValue,
} from '../../domain/graphBuilder/index.js';
import type { GraphBuilderAuthoringCatalogEntry, GraphBuilderAuthoringCatalogSnapshot } from './authoringCatalog.js';
import type { GraphBuilderProjectDataManifestEntry } from './editorSnapshot.js';
import type { GraphBuilderDocumentAccess } from './editScope.js';
import {
  getVirtualGraphDocumentPath,
  shouldProtectVirtualGraphSecretField,
  VirtualGraphWorkspaceError,
} from './virtualGraphWorkspace.js';
import type { AppGraphBuilderAuthoringSemantics } from './authoringSemantics.js';

const SUPPORTED_RESOURCE_KINDS = new Set([
  'data',
  'graph',
  'knowledge-store',
  'mcp-server',
  'node',
  'node-prefab',
  'referenced-project',
]);
const MAX_READ_PAYLOAD_BYTES = 128 * 1024;
const MAX_PROJECTED_TEXT = 2_000;

export type GraphBuilderReadExecutorOptions = {
  activeGraphId: GraphId;
  projectDataManifest?: readonly GraphBuilderProjectDataManifestEntry[];
  catalog: GraphBuilderAuthoringCatalogSnapshot;
  semantics: AppGraphBuilderAuthoringSemantics;
  getDraft: () => GraphBuilderAuthoringProject;
  getDraftRevision: () => number;
  getDiagnostics: () => readonly GraphDiagnostic[];
  nodeResources?(): PortableJsonObject[];
  graphAccess?(id: GraphId): GraphBuilderDocumentAccess;
  readVirtualDocument?(input: {
    path: string;
    startLine?: number;
    lineCount?: number;
    startOffset?: number;
  }): PortableJsonValue;
};

export type ExecuteGraphBuilderReadContext = {
  requestId: string;
  requestIndex: number;
  observedDraftRevision: number;
  draft: GraphBuilderAuthoringProject;
  abortSignal: AbortSignal;
};

function truncate(value: string, maximum = MAX_PROJECTED_TEXT): string {
  if (value.length <= maximum) {
    return value;
  }
  let prefixLength = Math.max(0, maximum - 1);
  const finalCodeUnit = value.charCodeAt(prefixLength - 1);
  const nextCodeUnit = value.charCodeAt(prefixLength);
  if (finalCodeUnit >= 0xd800 && finalCodeUnit <= 0xdbff && nextCodeUnit >= 0xdc00 && nextCodeUnit <= 0xdfff) {
    prefixLength -= 1;
  }
  return `${value.slice(0, prefixLength)}…`;
}

function normalizeSearchText(value: string): string {
  return value
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function scoreCatalogEntry(entry: GraphBuilderAuthoringCatalogEntry, queries: readonly string[]): number {
  const displayName = normalizeSearchText(entry.displayName);
  const nodeType = normalizeSearchText(entry.nodeType);
  const aliases = entry.aliases.map(normalizeSearchText);
  const description = normalizeSearchText(entry.description);
  let score = 0;

  for (const rawQuery of queries) {
    const query = normalizeSearchText(rawQuery);
    if (!query) {
      continue;
    }
    const tokens = query.split(/\s+/);
    if (displayName === query || nodeType === query || aliases.includes(query)) {
      score = Math.max(score, 100);
      continue;
    }
    if (displayName.startsWith(query) || nodeType.startsWith(query)) {
      score = Math.max(score, 80);
    }
    if (displayName.includes(query) || nodeType.includes(query) || aliases.some((alias) => alias.includes(query))) {
      score = Math.max(score, 60);
    }
    const matchedTokens = tokens.filter(
      (token) =>
        displayName.includes(token) ||
        nodeType.includes(token) ||
        description.includes(token) ||
        aliases.some((alias) => alias.includes(token)),
    ).length;
    score = Math.max(score, matchedTokens * 10);
  }
  return score;
}

function portablePayload(value: unknown): PortableJsonValue {
  return parsePortableJson(value, {
    maxBytes: MAX_READ_PAYLOAD_BYTES,
    maxStringLength: 16_384,
  });
}

function portableDataType(dataType: string | readonly string[]): string | string[] {
  return typeof dataType === 'string' ? dataType : [...dataType];
}

function containsSecretLikeObjectKey(value: unknown): boolean {
  if (Array.isArray(value)) {
    return value.some(containsSecretLikeObjectKey);
  }
  if (value === null || typeof value !== 'object') {
    return false;
  }
  return Object.entries(value).some(([key, child]) => {
    return shouldProtectVirtualGraphSecretField(key, child) || containsSecretLikeObjectKey(child);
  });
}

function omitUndefinedObjectProperties(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((entry, index) => {
      if (entry === undefined) {
        throw new Error(`Node template arrays cannot contain undefined at index ${index.toString(10)}.`);
      }
      return omitUndefinedObjectProperties(entry);
    });
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }

  return Object.fromEntries(
    Object.entries(value).flatMap(([key, child]) =>
      child === undefined ? [] : [[key, omitUndefinedObjectProperties(child)]],
    ),
  );
}

export class GraphBuilderReadExecutor {
  readonly #options: GraphBuilderReadExecutorOptions;

  constructor(options: GraphBuilderReadExecutorOptions) {
    this.#options = options;
  }

  async execute(
    request: GraphBuilderReadRequest,
    context: ExecuteGraphBuilderReadContext,
  ): Promise<GraphBuilderReadResult> {
    this.#throwIfAborted(context.abortSignal);
    if (this.#options.getDraftRevision() !== context.observedDraftRevision) {
      return parseGraphBuilderReadResult({
        requestId: context.requestId,
        requestIndex: context.requestIndex,
        observedDraftRevision: context.observedDraftRevision,
        status: 'failed',
        error: {
          code: 'stale-read-context',
          message: 'The Graph Builder draft changed before this context read started.',
        },
      });
    }

    // Every parallel read gets an isolated copy of the controller-captured
    // draft. Pure adapters should not mutate it, but isolation prevents a
    // defective trusted adapter from contaminating sibling reads.
    const draft = cloneDeep(context.draft);
    try {
      const payload = this.#executePayload(request, draft);
      this.#throwIfAborted(context.abortSignal);
      if (this.#options.getDraftRevision() !== context.observedDraftRevision) {
        return parseGraphBuilderReadResult({
          requestId: context.requestId,
          requestIndex: context.requestIndex,
          observedDraftRevision: context.observedDraftRevision,
          status: 'failed',
          error: {
            code: 'stale-read-context',
            message: 'The Graph Builder draft changed while this context read was running.',
          },
        });
      }
      return parseGraphBuilderReadResult({
        requestId: context.requestId,
        requestIndex: context.requestIndex,
        observedDraftRevision: context.observedDraftRevision,
        status: 'ok',
        payload: portablePayload(payload),
      });
    } catch (error) {
      this.#throwIfAborted(context.abortSignal);
      const unsupported = error instanceof UnsupportedGraphBuilderReadError;
      const workspaceError = error instanceof VirtualGraphWorkspaceError;
      return parseGraphBuilderReadResult({
        requestId: context.requestId,
        requestIndex: context.requestIndex,
        observedDraftRevision: context.observedDraftRevision,
        status: unsupported ? 'unsupported' : 'failed',
        error: {
          code: unsupported || workspaceError ? error.code : 'read-failed',
          message: truncate(unsupported || workspaceError ? error.message : 'Graph Builder read failed.'),
        },
      });
    }
  }

  /** Reuse normal template validation and port resolution without sending the full editor spec. */
  getStarterTemplates(nodeTypes: readonly string[]): PortableJsonObject[] {
    const descriptions = this.#describeTemplates(this.#options.getDraft(), {
      type: 'get-node-templates',
      authoringChoiceIds: nodeTypes.map((type) => `registered:${type}`),
    });
    return descriptions.flatMap(({ status, authoringChoiceId, node, spec }) => {
      if (status !== 'ok' || !node || typeof authoringChoiceId !== 'string') return [];
      if (!spec || typeof spec !== 'object' || Array.isArray(spec) || !spec.ports) return [];
      const comparison = Array.isArray(spec.settings)
        ? spec.settings.find((s) => s && typeof s === 'object' && !Array.isArray(s) && s.key === 'comparisonFunction')
        : undefined;
      return [{ authoringChoiceId, node, ports: spec.ports, ...(comparison && { settings: [comparison] }) }];
    });
  }

  #executePayload(request: GraphBuilderReadRequest, draft: GraphBuilderAuthoringProject): PortableJsonValue {
    switch (request.type) {
      case 'search-node-types':
        return this.#searchNodeTypes(request.queries, request.limit);
      case 'get-node-templates':
        return { templates: this.#describeTemplates(draft, request) };
      case 'read-virtual-document':
        if (!this.#options.readVirtualDocument) {
          throw new UnsupportedGraphBuilderReadError(
            'virtual-document-read-unavailable',
            'This Graph Builder runtime has no virtual-document workspace.',
          );
        }
        return this.#options.readVirtualDocument({
          path: request.path,
          ...(request.startLine === undefined ? {} : { startLine: request.startLine }),
          ...(request.lineCount === undefined ? {} : { lineCount: request.lineCount }),
          ...(request.startOffset === undefined ? {} : { startOffset: request.startOffset }),
        });
      case 'get-diagnostics':
        return this.#options.getDiagnostics().slice(0, 32);
      case 'list-project-resources':
        return this.#listProjectResources(draft, request.kinds, request.query, request.limit);
      default:
        throw new UnsupportedGraphBuilderReadError('unsupported-read', 'The requested read type is unsupported.');
    }
  }

  #throwIfAborted(abortSignal: AbortSignal): void {
    if (abortSignal.aborted) {
      throw abortSignal.reason instanceof Error ? abortSignal.reason : new Error('Graph Builder read was canceled.');
    }
  }

  #searchNodeTypes(queries: readonly string[], limit: number): PortableJsonValue {
    const matches = this.#options.catalog
      .listEntries()
      .map((entry) => ({ entry, score: scoreCatalogEntry(entry, queries) }))
      .filter(({ score }) => score > 0)
      .sort(
        (left, right) =>
          right.score - left.score ||
          compareGraphBuilderStrings(left.entry.displayName, right.entry.displayName) ||
          compareGraphBuilderStrings(left.entry.authoringChoiceId, right.entry.authoringChoiceId),
      )
      .slice(0, limit)
      .map(({ entry, score }) => ({
        authoringChoiceId: entry.authoringChoiceId,
        family: entry.family,
        nodeType: entry.nodeType,
        displayName: truncate(entry.displayName, 500),
        description: truncate(entry.description, 1_000),
        capabilities: entry.capabilities,
        score,
      }));
    return { matches };
  }

  #describeTemplates(
    draft: GraphBuilderAuthoringProject,
    request: Extract<GraphBuilderReadRequest, { type: 'get-node-templates' }>,
  ): PortableJsonObject[] {
    const { authoringChoiceIds, authoringSettings } = request;
    const activeGraph = draft.graphs[this.#options.activeGraphId];
    if (!activeGraph) {
      throw new Error(`Active graph "${this.#options.activeGraphId}" does not exist.`);
    }
    if (
      authoringSettings !== undefined &&
      (authoringChoiceIds.length !== 1 || Object.keys(authoringSettings).length === 0)
    ) {
      throw new Error('Configured node templates require exactly one authoring choice and non-empty settings.');
    }

    const occupied = new Set(activeGraph.nodes.map((node) => node.id));
    let suffix = 1;
    return authoringChoiceIds.map((requestedChoiceId): PortableJsonObject => {
      const authoringChoiceId = this.#options.catalog.resolveAuthoringChoiceId(requestedChoiceId);
      if (!authoringChoiceId) {
        return {
          authoringChoiceId: requestedChoiceId,
          status: 'unsupported',
          reason: 'Unknown authoring choice.',
        };
      }
      const entry = this.#options.catalog.getEntry(authoringChoiceId, draft);
      if (!entry) {
        throw new Error(`Resolved authoring choice "${authoringChoiceId}" is absent from the catalog.`);
      }

      const base: PortableJsonObject = {
        authoringChoiceId,
        status: 'ok',
        family: entry.family,
        nodeType: entry.nodeType,
        displayName: truncate(entry.displayName, 500),
        description: truncate(entry.description, 1_000),
        aliases: entry.aliases.map((alias) => truncate(alias, 500)),
        capabilities: { ...entry.capabilities },
        ...(entry.usage ? { usage: entry.usage } : {}),
        settings: entry.settings.map((descriptor) => ({
          key: descriptor.key,
          valueKind: descriptor.valueKind,
          ...(descriptor.min !== undefined ? { min: descriptor.min } : {}),
          ...(descriptor.max !== undefined ? { max: descriptor.max } : {}),
          description: truncate(descriptor.description, 1_000),
          ...(descriptor.allowedValues
            ? {
                allowedValues: descriptor.allowedValues.slice(0, 64),
                ...(descriptor.allowedValues.length > 64
                  ? { allowedValuesTruncated: true, allowedValueCount: descriptor.allowedValues.length }
                  : {}),
              }
            : {}),
        })),
      };

      let nodeId: NodeId;
      do {
        nodeId = `NEW_NODE_${suffix++}` as NodeId;
      } while (occupied.has(nodeId));
      let node: ChartNode;
      try {
        node = this.#options.catalog.createNode({
          authoringChoiceId,
          allocatedNodeId: nodeId,
          project: draft,
          ...(authoringSettings ? { settings: authoringSettings } : {}),
        });
      } catch {
        return {
          authoringChoiceId,
          status: 'unsupported',
          reason: authoringSettings
            ? 'Configuration rejected. Request the default template and check spec.settings, allowed values and dependencies.'
            : 'The captured authoring adapter could not construct this node template.',
        };
      }

      // Omit optional undefined fields exactly as YAML does before checking
      // the entire object that would be sent, including its envelope.
      const template = omitUndefinedObjectProperties(node);
      if (containsSecretLikeObjectKey(template)) {
        return {
          authoringChoiceId,
          status: 'unsupported',
          reason: 'This node template contains host-sensitive defaults and cannot be exposed to Graph Builder.',
        };
      }

      if (entry.capabilities.resolvePorts) {
        if (authoringSettings) base.configurationStatus = 'resolved';
        const ports = this.#resolveSpecPorts(draft, node);
        if (ports) base.ports = ports;
        else {
          base.portResolutionStatus = 'rejected';
          base.portResolutionReason = 'Ports are unavailable through the captured pure authoring adapter.';
        }
      }

      return {
        authoringChoiceId,
        status: 'ok',
        instructions:
          'Copy the complete node object into the YAML nodes list, replace NEW_NODE_* with a unique graph-local ID, and change only task-required fields.',
        node: parsePortableJson(template),
        spec: base,
      };
    });
  }

  #resolveSpecPorts(draft: GraphBuilderAuthoringProject, node: ChartNode): PortableJsonObject | undefined {
    const candidate = cloneDeep(draft);
    const graphId = this.#options.activeGraphId;
    candidate.graphs[graphId]!.nodes.push(cloneDeep(node));
    const describe = (port: NodeInputDefinition | NodeOutputDefinition) => ({
      id: port.id,
      dataType: portableDataType(port.dataType),
      ...(port.title && port.title !== port.id ? { title: truncate(port.title, 256) } : {}),
      ...('required' in port && port.required ? { required: true } : {}),
      ...('coerced' in port && port.coerced !== undefined ? { coerced: port.coerced } : {}),
    });
    try {
      const ports = this.#options.semantics.resolveRichPorts({ graphId, nodeId: node.id, project: candidate });
      return { inputs: ports.inputs.map(describe), outputs: ports.outputs.map(describe) };
    } catch {
      // Never send exception text or user data from a port implementation.
      return undefined;
    }
  }

  #listProjectResources(
    draft: GraphBuilderAuthoringProject,
    kinds: readonly string[],
    query: string | undefined,
    limit: number,
  ): PortableJsonValue {
    const unsupportedKinds = kinds.filter((kind) => !SUPPORTED_RESOURCE_KINDS.has(kind));
    if (unsupportedKinds.length > 0) {
      throw new UnsupportedGraphBuilderReadError(
        'unsupported-resource-kind',
        `Unsupported project resource kind(s): ${unsupportedKinds.join(', ')}.`,
      );
    }

    const resources: PortableJsonObject[] = [];
    const requested = new Set(kinds);
    if (requested.has('data')) {
      for (const item of this.#options.projectDataManifest ?? []) {
        const metadata =
          item.metadata && typeof item.metadata === 'object' && !Array.isArray(item.metadata)
            ? item.metadata
            : undefined;
        const displayName =
          metadata && typeof metadata.title === 'string'
            ? metadata.title
            : metadata && typeof metadata.name === 'string'
              ? metadata.name
              : item.id;
        resources.push({
          kind: 'data',
          id: item.id,
          displayName: truncate(displayName, 500),
          digest: item.digest,
        });
      }
    }
    if (requested.has('knowledge-store')) {
      for (const [id, store] of Object.entries(draft.metadata.knowledgeStores ?? {})) {
        resources.push({
          kind: 'knowledge-store',
          id,
          displayName: truncate(store.displayName, 500),
          provider: truncate(store.provider, 500),
        });
      }
    }
    if (requested.has('mcp-server')) {
      for (const [id, server] of Object.entries(draft.metadata.mcpServer?.mcpServers ?? {})) {
        resources.push({
          kind: 'mcp-server',
          id,
          displayName: truncate(id, 500),
          disabled: server.disabled ?? false,
        });
      }
    }
    if (requested.has('node')) {
      for (const node of this.#options.nodeResources?.() ?? []) resources.push(node);
    }
    if (requested.has('graph')) {
      for (const [id, graph] of Object.entries(draft.graphs)) {
        resources.push({
          kind: 'graph',
          id,
          ...(this.#options.graphAccess
            ? { path: getVirtualGraphDocumentPath(id as GraphId), access: this.#options.graphAccess(id as GraphId) }
            : {}),
          displayName: truncate(graph.metadata?.name ?? id, 500),
        });
      }
    }
    if (requested.has('node-prefab')) {
      for (const [id, prefab] of Object.entries(draft.nodePrefabs ?? {})) {
        resources.push({
          kind: 'node-prefab',
          id,
          displayName: truncate(prefab.sourceNode.title || 'Untitled library node', 500),
          sourceType: prefab.sourceNode.type,
        });
      }
    }
    if (requested.has('referenced-project')) {
      for (const reference of draft.references ?? []) {
        resources.push({
          kind: 'referenced-project',
          id: reference.id,
          displayName: truncate(reference.title ?? reference.id, 500),
        });
      }
    }

    const normalizedQuery = normalizeSearchText(query ?? '');
    return {
      resources: resources
        .filter((resource) => {
          if (!normalizedQuery) {
            return true;
          }
          return normalizeSearchText(
            `${resource.id ?? ''} ${resource.displayName ?? ''} ${resource.type ?? ''}`,
          ).includes(normalizedQuery);
        })
        .sort(
          (left, right) =>
            compareGraphBuilderStrings(String(left.kind), String(right.kind)) ||
            compareGraphBuilderStrings(String(left.displayName), String(right.displayName)) ||
            compareGraphBuilderStrings(String(left.id), String(right.id)),
        )
        .slice(0, limit),
    };
  }
}

class UnsupportedGraphBuilderReadError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'UnsupportedGraphBuilderReadError';
    this.code = code;
  }
}

export function createGraphBuilderReadExecutor(options: GraphBuilderReadExecutorOptions): GraphBuilderReadExecutor {
  return new GraphBuilderReadExecutor(options);
}
