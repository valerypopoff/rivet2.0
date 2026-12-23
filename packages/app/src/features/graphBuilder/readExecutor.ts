import type { ChartNode, GraphId, NodeId } from '@valerypopoff/rivet2-core';
import { cloneDeep } from 'lodash-es';
import {
  GRAPH_BUILDER_LIMITS,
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
import { discoverGraphCalls } from './helperGraphs.js';
import { describePorts, inspectNodes, nodeLocations, truncateReadText as truncate } from './nodeInspection.js';
import {
  getVirtualGraphDocumentPath,
  shouldProtectVirtualGraphSecretField,
  type VirtualGraphWorkspace,
  VirtualGraphWorkspaceError,
} from './virtualGraphWorkspace.js';
import type { AppGraphBuilderAuthoringSemantics } from './authoringSemantics.js';

const SUPPORTED_RESOURCE_KINDS = new Set([
  'caller',
  'data',
  'graph',
  'knowledge-store',
  'mcp-server',
  'node',
  'node-prefab',
  'referenced-project',
]);
const MAX_READ_PAYLOAD_BYTES = 128 * 1024;
const SEARCH_FIELDS = ['promptText', 'prompt', 'userPrompt', 'systemPrompt', 'text', 'code', 'expression'];
const MAX_SEARCH_CHARS = 64 * 1024;
const MAX_SEARCH_CANDIDATES = 256;

export type GraphBuilderReadExecutorOptions = {
  activeGraphId: GraphId;
  projectDataManifest?: readonly GraphBuilderProjectDataManifestEntry[];
  catalog: GraphBuilderAuthoringCatalogSnapshot;
  semantics: AppGraphBuilderAuthoringSemantics;
  workspace: VirtualGraphWorkspace;
  getDiagnostics: () => readonly GraphDiagnostic[];
};

export type ExecuteGraphBuilderReadContext = {
  requestId: string;
  requestIndex: number;
  observedDraftRevision: number;
  draft: GraphBuilderAuthoringProject;
  abortSignal: AbortSignal;
};

function normalizeSearchText(value: string): string {
  return value
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function searchCatalog(entries: readonly GraphBuilderAuthoringCatalogEntry[], queries: readonly string[]) {
  const candidates = entries.map((entry) => ({
    entry,
    names: [entry.displayName, entry.nodeType, ...entry.aliases].map(normalizeSearchText),
    description: normalizeSearchText(entry.description),
    score: 0,
  }));
  // Resolve each query independently. A precise name such as "If" should
  // neither flood the result with prose matches nor suppress another query.
  for (const raw of queries) {
    const query = normalizeSearchText(raw);
    if (!query) continue;
    const exact = candidates.filter(({ entry, names }) => entry.authoringChoiceId === raw || names.includes(query));
    if (exact.length) {
      for (const match of exact) match.score = 100;
      continue;
    }
    const tokens = [...new Set(query.split(' '))];
    for (const candidate of candidates) {
      const { names, description } = candidate;
      if (names.some((name) => name.startsWith(query))) candidate.score = Math.max(candidate.score, 80);
      else if (names.some((name) => name.includes(query))) candidate.score = Math.max(candidate.score, 60);
      else if (candidate.score < 60) {
        const hits = tokens.filter(
          (token) =>
            names.some((name) => name.includes(token)) ||
            (token.length <= 2 ? description.split(' ').includes(token) : description.includes(token)),
        );
        candidate.score = Math.max(candidate.score, Math.min(50, hits.length * 10));
      }
    }
  }
  return candidates.filter(({ score }) => score > 0);
}

function portablePayload(value: unknown): PortableJsonValue {
  return parsePortableJson(value, {
    maxBytes: MAX_READ_PAYLOAD_BYTES,
    maxStringLength: 16_384,
  });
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
    if (this.#options.workspace.getDraftRevision() !== context.observedDraftRevision) {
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

    try {
      const payload = this.#executePayload(request, context.draft);
      this.#throwIfAborted(context.abortSignal);
      if (this.#options.workspace.getDraftRevision() !== context.observedDraftRevision) {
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
          message: truncate(
            unsupported || workspaceError ? error.message : 'Graph Builder read failed.',
            GRAPH_BUILDER_LIMITS.maxDiagnosticMessageLength,
          ),
        },
      });
    }
  }

  /** Reuse normal template validation and port resolution without sending the full editor spec. */
  getStarterTemplates(nodeTypes: readonly string[]): PortableJsonObject[] {
    const descriptions = this.#describeTemplates(this.#options.workspace.getReadProject(), {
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
    const { workspace, activeGraphId, semantics } = this.#options;
    switch (request.type) {
      case 'search-node-types':
        return this.#searchNodeTypes(request.queries, request.limit);
      case 'get-node-templates':
        return { templates: this.#describeTemplates(workspace.getReadProject(draft), request) };
      case 'read-virtual-document':
        return workspace.readDocument(request.path, request.startLine, request.lineCount, request.startOffset);
      case 'inspect-nodes': {
        const id = (request.graphId ?? activeGraphId) as GraphId;
        this.#checkGraph(draft, id, true);
        return inspectNodes(workspace, semantics, workspace.getReadProject(draft), id, request);
      }
      case 'get-diagnostics':
        return this.#options.getDiagnostics().slice(0, 32);
      case 'list-project-resources':
        return this.#listProjectResources(draft, request);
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
    const matches = searchCatalog(this.#options.catalog.listEntries(), queries)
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
        description: truncate(entry.description, 240),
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
    try {
      const ports = this.#options.semantics.resolveRichPorts({ graphId, nodeId: node.id, project: candidate });
      return describePorts(ports);
    } catch {
      // Never send exception text or user data from a port implementation.
      return undefined;
    }
  }

  #checkGraph(draft: GraphBuilderAuthoringProject, id: GraphId, requiresBody: boolean) {
    if (!Object.hasOwn(draft.graphs, id))
      throw new VirtualGraphWorkspaceError('unknown-document', 'Unknown graph. Use a graph ID from the workspace.');
    if (requiresBody && this.#options.workspace.access(id) === 'interface-only')
      throw new VirtualGraphWorkspaceError(
        'outside-read-scope',
        'Reading this graph requires explicit context access.',
      );
  }

  #listProjectResources(
    draft: GraphBuilderAuthoringProject,
    request: Extract<GraphBuilderReadRequest, { type: 'list-project-resources' }>,
  ): PortableJsonValue {
    const { kinds, limit, cursor, query = '' } = request;
    const { workspace, activeGraphId } = this.#options;
    const graphId = (request.graphId ?? activeGraphId) as GraphId;
    if (kinds.some((kind) => !SUPPORTED_RESOURCE_KINDS.has(kind))) {
      throw new UnsupportedGraphBuilderReadError(
        'unsupported-resource-kind',
        'Unknown project resource kind. Use a kind from the listed resource types.',
      );
    }

    const resources: PortableJsonObject[] = [];
    const requested = new Set(kinds);
    if (request.graphId || requested.has('node') || requested.has('caller'))
      this.#checkGraph(draft, graphId, requested.has('node'));

    const search = JSON.stringify([graphId, [...requested].sort(), query, limit]);
    const offset = cursor ? Number.parseInt(cursor, 10) : 0;
    if (cursor && (!Number.isSafeInteger(offset) || cursor !== workspace.resourceCursor(search, offset))) {
      throw new VirtualGraphWorkspaceError(
        'invalid-read-window',
        'Invalid or stale resource cursor. Restart the search without a cursor.',
      );
    }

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
    const calls =
      requested.has('caller') || (requested.has('node') && query)
        ? discoverGraphCalls(workspace.getReadProject(draft, requested.has('caller') ? undefined : graphId))
        : undefined;
    if (requested.has('node')) {
      for (const node of workspace.nodeResources(graphId)) resources.push(node);
    }
    if (requested.has('caller') && calls) {
      for (const source of calls.ids) {
        if (workspace.access(source) === 'interface-only') continue;
        for (const call of calls.calls(source)) {
          if (call.target !== graphId) continue;
          resources.push({
            kind: 'caller',
            graphId: source,
            id: call.node.id,
            displayName: truncate(call.node.title, 128),
            type: call.node.type,
            target: graphId,
            state: call.state,
            binding: call.kind,
          });
        }
      }
    }
    if (requested.has('graph')) {
      for (const [id, graph] of Object.entries(draft.graphs)) {
        if (request.graphId && id !== request.graphId) continue;
        resources.push({
          kind: 'graph',
          id,
          path: getVirtualGraphDocumentPath(id as GraphId),
          access: workspace.access(id as GraphId),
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

    resources.sort(
      (left, right) =>
        compareGraphBuilderStrings(String(left.kind), String(right.kind)) ||
        compareGraphBuilderStrings(String(left.displayName), String(right.displayName)) ||
        compareGraphBuilderStrings(String(left.graphId), String(right.graphId)) ||
        compareGraphBuilderStrings(String(left.id), String(right.id)),
    );
    const page: PortableJsonObject[] = [];
    const literal = query.toLowerCase();
    const location = nodeLocations(workspace);
    let truncated = false;
    let index = offset;
    // Bound work even for sparse searches. Resume at the first unexamined
    // descriptor, not after the last match (a page can have no matches).
    for (; index < resources.length && index - offset < MAX_SEARCH_CANDIDATES; index++) {
      const resource = resources[index]!;
      if (
        literal &&
        ![resource.id, resource.displayName, resource.type].some(
          (field) => typeof field === 'string' && field.toLowerCase().includes(literal),
        )
      ) {
        if (resource.kind !== 'node' || !calls) continue;
        const data = calls.index(graphId).nodesById.get(resource.id as NodeId)?.data as
          | Record<string, unknown>
          | undefined;
        for (const key of SEARCH_FIELDS) {
          const value = data?.[key];
          if (typeof value !== 'string') continue;
          if (value.length > MAX_SEARCH_CHARS) truncated = true;
          if (value.slice(0, MAX_SEARCH_CHARS).toLowerCase().includes(literal)) {
            resource.matchedField = 'data.' + key;
            break;
          }
        }
        if (!resource.matchedField) continue;
      }
      if (page.length === limit) break;
      if (resource.kind === 'caller')
        Object.assign(resource, location(resource.graphId as GraphId, resource.id as NodeId));
      page.push(resource);
    }
    return {
      resources: page,
      ...(index < resources.length && { nextCursor: workspace.resourceCursor(search, index) }),
      ...(truncated && { truncated: true }),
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
