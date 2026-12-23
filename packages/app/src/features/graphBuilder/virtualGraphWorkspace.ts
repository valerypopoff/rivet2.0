import { emptyNodeGraph, newId, type GraphId, type NodeGraph, type NodeId } from '@valerypopoff/rivet2-core';
import deepEqual from 'fast-deep-equal';
import { cloneDeep } from 'lodash-es';
import * as YAML from 'yaml';
import {
  GRAPH_BUILDER_LIMITS,
  canonicalGraphBuilderAuthoringStringify,
  calculateGraphBuilderDraftDelta,
  GraphBuilderUnifiedDiffError,
  graphBuilderStringTupleKey,
  hashGraphBuilderString,
  isNormalizedGraphBuilderVirtualDocumentPath,
  parseGraphBuilderUnifiedDiff,
  parseGraphBuilderDocumentPatchResult,
  parseGraphValidationResult,
  toBoundedGraphBuilderIdentifier,
  type FreshGraphBuilderDocumentPatchResult,
  type GraphBuilderAuthoringProject,
  type GraphBuilderDiffSyntaxRule,
  type GraphBuilderDocumentPatchResult,
  type GraphBuilderProjectDraftDelta,
  type GraphBuilderDecision,
  type CompositionEdit,
  type ComposeDecision,
  type ParsedGraphBuilderUnifiedDiff,
  type PortableJsonObject,
  type GraphDiagnostic,
  type GraphValidationResult,
} from '../../domain/graphBuilder/index.js';
import type { CapturedGraphBuilderEditScope, GraphBuilderDocumentAccess } from './editScope.js';
import { compositionDiagnostic, repairComposition, type GraphComposition } from './composition.js';
import { findHelperReference, helperNameTaken } from './helperGraphs.js';
import type { CardSource } from './graphGeometry.js';
import { compareReviewGraphs, type GraphReview } from './graphReview.js';
import { isGraphBuilderSecretFieldName } from './secretFields.js';

export const GRAPH_BUILDER_VIRTUAL_GRAPH_DOCUMENT_VERSION = 1 as const;
export const GRAPH_BUILDER_VIRTUAL_GRAPH_DOCUMENT_DIRECTORY = 'graphs';
export const GRAPH_BUILDER_VIRTUAL_GRAPH_DOCUMENT_SUFFIX = '.yaml';
export const GRAPH_BUILDER_SECRET_PLACEHOLDER_KEY = '$graphBuilderSecret';

const VIRTUAL_WORKSPACE_RULES_VERSION = 'graph-builder-virtual-workspace-v1';
const MAX_RETAINED_PATCH_IDENTITIES = 128;
const MAX_VIRTUAL_GRAPH_DOCUMENT_BYTES = 4 * 1024 * 1024;
const MAX_VIRTUAL_GRAPH_READ_LINES = 2_000;
const MAX_VIRTUAL_GRAPH_READ_BYTES = 12 * 1024;
const MAX_POLICY_ACTIVE_DOCUMENT_BYTES = 8 * 1024;
const SAFE_SECRET_LOOKUP_POLICY_FIELDS = new Set([
  'apikeyenvvarname',
  'apikeyprogrammaticname',
  'apikeysource',
  'customproviderapikeyenvvarname',
  'customproviderapikeyprogrammaticname',
]);

type AuthoringProject = GraphBuilderAuthoringProject;
type SecretPathSegment = string | number;

type SecretPlaceholder = {
  [GRAPH_BUILDER_SECRET_PLACEHOLDER_KEY]: string;
};

type SecretSlot = {
  locator: string;
  ownerNodeId?: string;
  placeholder: SecretPlaceholder;
  value: unknown;
};

type InternalVirtualGraphDocument = {
  contents: string;
  digest: string;
  graphId: GraphId;
  lineOffsets: readonly number[];
  nodeLines: readonly number[];
  connectionsLine?: number;
  path: string;
  secretSlots: Map<string, SecretSlot>;
};

type TextLine = {
  text: string;
  hasNewline: boolean;
};

type PatchLedgerEntry = {
  canonicalPatch: string;
  result: FreshGraphBuilderDocumentPatchResult;
};

type ResolvedVirtualGraphDocumentEdit = {
  document: InternalVirtualGraphDocument;
  editedContents: string;
  replacementBase?: NodeGraph;
};

export type VirtualGraphDocumentDescriptor = Readonly<{
  digest: string;
  draftRevision: number;
  graphId: GraphId;
  lineCount: number;
  path: string;
}>;

export type VirtualGraphDocumentRead = VirtualGraphDocumentDescriptor &
  Readonly<{
    contents: string;
    endOffset: number;
    lineCount: number;
    nextOffset?: number;
    startOffset: number;
    startLine: number;
    totalLength: number;
    totalLineCount: number;
    truncated: boolean;
  }>;

export type VirtualGraphPolicyWorkspaceContext = Readonly<{
  version: 1;
  activeDocumentPath: string;
  helperSlots?: number;
  allowRestructuring?: boolean;
  allowRepositioning?: boolean;
  starterTemplates?: readonly PortableJsonObject[];
  overview: ReturnType<typeof graphOverview>;
  delta: {
    graphDeltas: Array<{
      graphId: string;
      addedNodeCount: number;
      removedNodeCount: number;
      updatedNodeCount: number;
      addedConnectionCount: number;
      removedConnectionCount: number;
    }>;
  };
  documents: Array<{
    path: string;
    graphId: string;
    name: string;
    created?: boolean;
    digest?: string;
    totalLength?: number;
    totalLines?: number;
    access: GraphBuilderDocumentAccess;
  }>;
  activeDocument: {
    path: string;
    digest: string;
    startOffset: number;
    endOffset: number;
    totalLength: number;
    nextOffset?: number;
    totalLines: number;
    startLine: number;
    endLine: number;
    content: string;
    truncated: boolean;
  };
}>;

export type VirtualGraphWorkspaceNormalizationInput = Readonly<{
  composition?: GraphComposition;
  base: AuthoringProject;
  candidate: AuthoringProject;
  changedGraphIds: readonly GraphId[];
  current: AuthoringProject;
}>;

export type VirtualGraphWorkspaceValidationInput = Readonly<{
  helperIds: GraphId[];
  base: AuthoringProject;
  candidate: AuthoringProject;
  changedGraphIds: readonly GraphId[];
}>;

export type VirtualGraphWorkspaceOptions = Readonly<{
  project: AuthoringProject;
  scope?: CapturedGraphBuilderEditScope;
  graphPorts?: (project: AuthoringProject, graphId: GraphId) => CardSource;
  initialDraftRevision?: number;
  isSecretLikeKey?: (key: string) => boolean;
  normalizeCandidate?: (input: VirtualGraphWorkspaceNormalizationInput) => AuthoringProject;
  validateCandidate?: (input: VirtualGraphWorkspaceValidationInput) => GraphValidationResult;
}>;

export type HelperGraphDecision = Extract<GraphBuilderDecision, { type: 'create-graphs' | 'discard-created-graphs' }>;

export type ApplyVirtualGraphUnifiedDiffInput = Readonly<{
  expectedDraftRevision: number;
  patchId: string;
  unifiedDiff: string;
}>;

export type ReplaceVirtualGraphDocumentInput = Readonly<{
  contents: string;
  expectedDraftRevision: number;
  patchId: string;
  path: string;
}>;

export type VirtualGraphWorkspaceErrorCode =
  | 'invalid-project'
  | 'outside-edit-scope'
  | 'outside-read-scope'
  | 'invalid-document-path'
  | 'unknown-document'
  | 'invalid-read-window'
  | GraphBuilderDiffSyntaxRule
  | 'diff-context-mismatch'
  | 'invalid-graph-document'
  | 'secret-placeholder-mismatch'
  | 'patch-identity-content-mismatch';

export class VirtualGraphWorkspaceError extends Error {
  readonly code: VirtualGraphWorkspaceErrorCode;
  readonly path?: string;

  constructor(
    code: VirtualGraphWorkspaceErrorCode,
    message: string,
    options: {
      cause?: unknown;
      path?: string;
    } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'VirtualGraphWorkspaceError';
    this.code = code;
    this.path = options.path;
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function normalizedVirtualDocumentPath(path: string): string {
  if (typeof path !== 'string' || !isNormalizedGraphBuilderVirtualDocumentPath(path)) {
    throw new VirtualGraphWorkspaceError(
      'invalid-document-path',
      'Use a normalized relative path from the current workspace.',
      { path },
    );
  }
  return path;
}

function encodedGraphId(graphId: GraphId): string {
  return encodeURIComponent(graphId);
}

export function getVirtualGraphDocumentPath(graphId: GraphId): string {
  return `${GRAPH_BUILDER_VIRTUAL_GRAPH_DOCUMENT_DIRECTORY}/${encodedGraphId(graphId)}${GRAPH_BUILDER_VIRTUAL_GRAPH_DOCUMENT_SUFFIX}`;
}

function buildLineOffsets(contents: string): number[] {
  if (contents.length === 0) {
    return [];
  }
  const offsets = [0];
  for (let index = 0; index < contents.length; index += 1) {
    if (contents[index] === '\n' && index + 1 < contents.length) {
      offsets.push(index + 1);
    }
  }
  return offsets;
}

function splitTextLines(contents: string): TextLine[] {
  if (contents.length === 0) {
    return [];
  }
  const rawLines = contents.split('\n');
  const endsWithNewline = rawLines.at(-1) === '';
  if (endsWithNewline) {
    rawLines.pop();
  }
  return rawLines.map((text, index) => ({
    text,
    hasNewline: index < rawLines.length - 1 || endsWithNewline,
  }));
}

function joinTextLines(lines: readonly TextLine[]): string {
  return lines.map((line) => `${line.text}${line.hasNewline ? '\n' : ''}`).join('');
}

function lineNumberAtOffset(lineOffsets: readonly number[], offset: number): number {
  let lower = 0;
  let upper = lineOffsets.length;
  while (lower < upper) {
    const middle = Math.floor((lower + upper) / 2);
    if (lineOffsets[middle]! <= offset) {
      lower = middle + 1;
    } else {
      upper = middle;
    }
  }
  return Math.max(1, lower);
}

function unicodePrefix(value: string, maxCodePoints: number): string {
  return typeof value === 'string'
    ? Array.from(value.slice(0, maxCodePoints * 2))
        .slice(0, maxCodePoints)
        .join('')
    : '';
}

// Index only the top-level sequence entries of our canonical YAML. A multiline
// setting is always indented further than the node/connection sequence.
function indexGraphLines(contents: string, offsets: readonly number[]) {
  const nodeLines: number[] = [];
  let inNodes = false;
  let connectionsLine: number | undefined;
  for (const [index, start] of offsets.entries()) {
    if (contents.startsWith('  nodes:', start)) inNodes = true;
    if (contents.startsWith('  connections:', start)) {
      connectionsLine = index + 1;
      break;
    }
    if (inNodes && contents.startsWith('    - ', start)) nodeLines.push(index + 1);
  }
  return { nodeLines, connectionsLine };
}

function graphOverview(
  project: AuthoringProject,
  graph: NodeGraph,
  doc: InternalVirtualGraphDocument,
  dataCount: number,
  scope?: CapturedGraphBuilderEditScope,
) {
  const selected = new Set(graph.nodes.filter((node) => scope?.isSelected(node.id)).map((node) => node.id));
  const adjacent = new Set<NodeId>();
  for (const wire of graph.connections) {
    if (selected.has(wire.inputNodeId)) adjacent.add(wire.outputNodeId);
    if (selected.has(wire.outputNodeId)) adjacent.add(wire.inputNodeId);
  }
  const focus = (id: NodeId) => (selected.has(id) ? 0 : adjacent.has(id) ? 1 : 2);
  const nodes = graph.nodes
    .map((node, index) => ({
      id: node.id,
      type: node.type,
      title: unicodePrefix(node.title, 96),
      startLine: doc.nodeLines[index] ?? 1,
      ...(selected.has(node.id) ? { selected: true } : {}),
    }))
    .sort((a, b) => focus(a.id) - focus(b.id))
    .slice(0, 24);
  const visible = new Set(nodes.map((node) => node.id));
  const boundaries = graph.nodes.filter((node) => node.type === 'graphInput' || node.type === 'graphOutput');
  const connections = graph.connections
    .filter((wire) => visible.has(wire.inputNodeId) || visible.has(wire.outputNodeId))
    .sort(
      (a, b) =>
        Math.min(focus(a.inputNodeId), focus(a.outputNodeId)) - Math.min(focus(b.inputNodeId), focus(b.outputNodeId)),
    )
    .slice(0, 24)
    .map(({ inputNodeId, inputId, outputNodeId, outputId }) => ({ inputNodeId, inputId, outputNodeId, outputId }));
  return {
    description: unicodePrefix(graph.metadata?.description ?? '', 512),
    graphCount: Object.keys(project.graphs).length,
    resourceCounts: {
      data: dataCount,
      knowledgeStores: Object.keys(project.metadata.knowledgeStores ?? {}).length,
      mcpServers: Object.keys(project.metadata.mcpServer?.mcpServers ?? {}).length,
      nodePrefabs: Object.keys(project.nodePrefabs ?? {}).length,
      referencedProjects: project.references?.length ?? 0,
    },
    nodeCount: graph.nodes.length,
    selectedNodeCount: selected.size,
    connectionCount: graph.connections.length,
    ...(doc.connectionsLine ? { connectionsLine: doc.connectionsLine } : {}),
    boundaryCount: boundaries.length,
    boundaries: boundaries.slice(0, 24).map((node) => {
      const data = node.data as { id?: string; dataType?: string };
      return {
        nodeId: node.id,
        type: node.type,
        name: unicodePrefix(data?.id ?? '', 128),
        dataType: unicodePrefix(data?.dataType ?? 'any', 64),
      };
    }),
    nodes,
    connections,
  };
}

function boundedDocumentWindow(
  contents: string,
  lineOffsets: readonly number[],
  startLine: number,
  maxLines: number,
  maxBytes: number,
  startOffset?: number,
): {
  contents: string;
  endOffset: number;
  endLine: number;
  lineCount: number;
  nextOffset?: number;
  startOffset: number;
  totalLength: number;
  totalLineCount: number;
  truncated: boolean;
} {
  const resolvedStartOffset = startOffset ?? lineOffsets[startLine - 1] ?? contents.length;
  const resolvedStartLine =
    startOffset === undefined ? startLine : lineNumberAtOffset(lineOffsets, resolvedStartOffset);
  const requestedEndLine = Math.min(lineOffsets.length, resolvedStartLine - 1 + maxLines);
  const requestedEndOffset = requestedEndLine >= lineOffsets.length ? contents.length : lineOffsets[requestedEndLine]!;
  let windowContents = '';
  let windowByteLength = 0;
  let endOffset = resolvedStartOffset;

  while (endOffset < requestedEndOffset) {
    const codePoint = contents.codePointAt(endOffset);
    if (codePoint === undefined) {
      break;
    }
    const character = String.fromCodePoint(codePoint);
    const remainingBytes = maxBytes - windowByteLength;
    if (remainingBytes <= 0) {
      break;
    }
    const characterByteLength = utf8ByteLength(character);
    if (characterByteLength > remainingBytes) {
      break;
    }
    windowContents += character;
    windowByteLength += characterByteLength;
    endOffset += character.length;
  }

  const lineCount =
    windowContents.length === 0 ? 0 : windowContents.split('\n').length - (windowContents.endsWith('\n') ? 1 : 0);
  const touchedLineCount = Math.max(lineCount, windowContents.length > 0 && !windowContents.endsWith('\n') ? 1 : 0);
  const nextOffset = endOffset < contents.length ? endOffset : undefined;
  return {
    contents: windowContents,
    endOffset,
    endLine: resolvedStartLine + touchedLineCount - 1,
    lineCount: touchedLineCount,
    ...(nextOffset === undefined ? {} : { nextOffset }),
    startOffset: resolvedStartOffset,
    totalLength: contents.length,
    totalLineCount: lineOffsets.length,
    truncated: resolvedStartOffset > 0 || endOffset < contents.length,
  };
}

function secretLocator(path: readonly SecretPathSegment[]): string {
  return JSON.stringify(path);
}

function createSecretPlaceholder(locator: string): SecretPlaceholder {
  return {
    [GRAPH_BUILDER_SECRET_PLACEHOLDER_KEY]: `host-secret:${hashGraphBuilderString(locator)}`,
  };
}

function isExactSecretPlaceholder(value: unknown, expected: SecretPlaceholder): boolean {
  return (
    isPlainRecord(value) &&
    Object.keys(value).length === 1 &&
    value[GRAPH_BUILDER_SECRET_PLACEHOLDER_KEY] === expected[GRAPH_BUILDER_SECRET_PLACEHOLDER_KEY]
  );
}

function isInertSecretLikeValue(value: unknown): boolean {
  return (
    value === null ||
    value === '' ||
    (Array.isArray(value) && value.length === 0) ||
    (isPlainRecord(value) && Object.keys(value).length === 0)
  );
}

export function shouldProtectVirtualGraphSecretField(
  key: string,
  value: unknown,
  isSecretLikeKey: (candidateKey: string) => boolean = isGraphBuilderSecretFieldName,
): boolean {
  if (!isSecretLikeKey(key)) {
    return false;
  }
  const compactKey = key.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (
    (typeof value === 'string' && SAFE_SECRET_LOOKUP_POLICY_FIELDS.has(compactKey)) ||
    (typeof value === 'boolean' &&
      (key === 'includeHeaders' || (compactKey.startsWith('use') && compactKey.endsWith('input'))))
  ) {
    return false;
  }
  return !isInertSecretLikeValue(value);
}

function connectionLocator(connection: Record<string, unknown>, index: number): string {
  return JSON.stringify([
    connection.outputNodeId ?? '',
    connection.outputId ?? '',
    connection.inputNodeId ?? '',
    connection.inputId ?? '',
    index,
  ]);
}

function visitSecretLikeFields(
  value: unknown,
  path: readonly SecretPathSegment[],
  isSecretLikeKey: (key: string) => boolean,
  visitor: (input: {
    key: string;
    locator: string;
    ownerNodeId?: string;
    record: Record<string, unknown>;
    value: unknown;
  }) => void,
  ownerNodeId?: string,
): void {
  if (Array.isArray(value)) {
    value.forEach((entry, index) =>
      visitSecretLikeFields(entry, [...path, index], isSecretLikeKey, visitor, ownerNodeId),
    );
    return;
  }
  if (!isPlainRecord(value)) {
    return;
  }

  for (const key of Object.keys(value).sort()) {
    const childPath = [...path, key];
    const child = value[key];
    if (shouldProtectVirtualGraphSecretField(key, child, isSecretLikeKey)) {
      visitor({
        key,
        locator: secretLocator(childPath),
        ownerNodeId,
        record: value,
        value: child,
      });
      continue;
    }
    visitSecretLikeFields(child, childPath, isSecretLikeKey, visitor, ownerNodeId);
  }
}

function visitGraphSecretLikeFields(
  graph: NodeGraph,
  isSecretLikeKey: (key: string) => boolean,
  visitor: Parameters<typeof visitSecretLikeFields>[3],
): void {
  visitSecretLikeFields(graph.metadata, ['metadata'], isSecretLikeKey, visitor);

  const duplicateCounts = new Map<string, number>();
  for (const node of graph.nodes) {
    const occurrence = duplicateCounts.get(node.id) ?? 0;
    duplicateCounts.set(node.id, occurrence + 1);
    visitSecretLikeFields(node, ['nodes', node.id, occurrence], isSecretLikeKey, visitor, node.id);
  }

  graph.connections.forEach((connection, index) => {
    visitSecretLikeFields(
      connection,
      ['connections', connectionLocator(connection as unknown as Record<string, unknown>, index)],
      isSecretLikeKey,
      visitor,
    );
  });

  const graphRecord = graph as unknown as Record<string, unknown>;
  for (const key of Object.keys(graphRecord).sort()) {
    if (key === 'metadata' || key === 'nodes' || key === 'connections') {
      continue;
    }
    visitSecretLikeFields(graphRecord[key], ['graph', key], isSecretLikeKey, visitor);
  }
}

function redactGraphSecrets(
  graph: NodeGraph,
  isSecretLikeKey: (key: string) => boolean,
): {
  graph: NodeGraph;
  secretSlots: Map<string, SecretSlot>;
} {
  const redacted = cloneDeep(graph);
  const secretSlots = new Map<string, SecretSlot>();
  visitGraphSecretLikeFields(redacted, isSecretLikeKey, ({ key, locator, ownerNodeId, record, value }) => {
    const placeholder = createSecretPlaceholder(locator);
    secretSlots.set(locator, {
      locator,
      ...(ownerNodeId === undefined ? {} : { ownerNodeId }),
      placeholder,
      value: cloneDeep(value),
    });
    record[key] = cloneDeep(placeholder);
  });
  return { graph: redacted, secretSlots };
}

// Compare the actual values after adapters and port normalization. A location
// includes the owning node ID, so unrelated array insertions cannot move it.
function assertProtectedSettings(
  before: ReadonlyMap<string, SecretSlot>,
  after: ReadonlyMap<string, SecretSlot>,
  removed: ReadonlyMap<NodeId, string>,
) {
  for (const [locator, slot] of after) {
    if (!before.has(locator) || !deepEqual(before.get(locator)!.value, slot.value))
      throw new VirtualGraphWorkspaceError(
        'secret-placeholder-mismatch',
        'An edit introduced or changed a protected setting.',
      );
  }
  for (const [locator, slot] of before) {
    if (!after.has(locator) && !(slot.ownerNodeId && removed.has(slot.ownerNodeId as NodeId)))
      throw new VirtualGraphWorkspaceError(
        'secret-placeholder-mismatch',
        'Only removing the owning node can remove a protected setting.',
      );
  }
}

function restoreGraphSecrets(
  graph: NodeGraph,
  secretSlots: ReadonlyMap<string, SecretSlot>,
  isSecretLikeKey: (key: string) => boolean,
  path: string,
): NodeGraph {
  const restored = cloneDeep(graph);
  const seen = new Set<string>();
  visitGraphSecretLikeFields(restored, isSecretLikeKey, ({ key, locator, record, value }) => {
    const slot = secretSlots.get(locator);
    if (!slot) {
      throw new VirtualGraphWorkspaceError(
        'secret-placeholder-mismatch',
        `Virtual graph document "${path}" introduced a new secret-like field at ${locator}.`,
        { path },
      );
    }
    if (!isExactSecretPlaceholder(value, slot.placeholder)) {
      throw new VirtualGraphWorkspaceError(
        'secret-placeholder-mismatch',
        `Virtual graph document "${path}" changed the host-owned secret placeholder at ${locator}.`,
        { path },
      );
    }
    record[key] = cloneDeep(slot.value);
    seen.add(locator);
  });

  const survivingNodeIds = new Set<string>(restored.nodes.map((node) => node.id));
  for (const slot of secretSlots.values()) {
    if (seen.has(slot.locator)) {
      continue;
    }
    if (slot.ownerNodeId !== undefined && !survivingNodeIds.has(slot.ownerNodeId)) {
      continue;
    }
    throw new VirtualGraphWorkspaceError(
      'secret-placeholder-mismatch',
      `Virtual graph document "${path}" removed the host-owned secret placeholder at ${slot.locator}.`,
      { path },
    );
  }
  return restored;
}

function canonicalVirtualGraphContents(
  graph: NodeGraph,
  isSecretLikeKey: (key: string) => boolean,
): {
  contents: string;
  secretSlots: Map<string, SecretSlot>;
} {
  const redacted = redactGraphSecrets(graph, isSecretLikeKey);
  const canonicalGraph = JSON.parse(canonicalGraphBuilderAuthoringStringify(redacted.graph)) as Record<string, unknown>;
  const orderedGraph: Record<string, unknown> = {};
  for (const key of ['metadata', 'nodes', 'connections']) {
    if (Object.hasOwn(canonicalGraph, key)) {
      orderedGraph[key] = canonicalGraph[key];
    }
  }
  for (const key of Object.keys(canonicalGraph).sort()) {
    if (!Object.hasOwn(orderedGraph, key)) {
      orderedGraph[key] = canonicalGraph[key];
    }
  }
  const contents = YAML.stringify(
    {
      version: GRAPH_BUILDER_VIRTUAL_GRAPH_DOCUMENT_VERSION,
      graph: orderedGraph,
    },
    null,
    { indent: 2, lineWidth: 0 },
  );
  if (utf8ByteLength(contents) > MAX_VIRTUAL_GRAPH_DOCUMENT_BYTES) {
    throw new VirtualGraphWorkspaceError(
      'invalid-project',
      `Virtual graph document exceeds the ${MAX_VIRTUAL_GRAPH_DOCUMENT_BYTES}-byte internal workspace limit.`,
    );
  }
  return { contents, secretSlots: redacted.secretSlots };
}

function invalidVirtualNode(path: string, index: number, detail: string): never {
  throw new VirtualGraphWorkspaceError(
    'invalid-graph-document',
    `Virtual graph document "${path}" has an invalid node at index ${index}: ${detail}.`,
    { path },
  );
}

function isSafeFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER;
}

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

const nodeSwitches = ['disabled', 'isConditional', 'isSplitRun', 'isSplitSequential'] as const;
const splitLimits = ['splitRunMax', 'splitRunConcurrency'] as const;
const editableNodeFields = new Set<string>([
  'id',
  'type',
  'title',
  'description',
  'visualData',
  'data',
  'variants',
  ...nodeSwitches,
  ...splitLimits,
]);

function assertVirtualNodeEnvelope(
  node: unknown,
  index: number,
  path: string,
): asserts node is NodeGraph['nodes'][number] {
  if (!isPlainRecord(node)) {
    invalidVirtualNode(path, index, 'the node envelope must be an object');
  }
  if (typeof node.id !== 'string' || node.id.length === 0) {
    invalidVirtualNode(path, index, '"id" must be a non-empty string');
  }
  if (typeof node.type !== 'string' || node.type.length === 0) {
    invalidVirtualNode(path, index, '"type" must be a non-empty string');
  }
  if (typeof node.title !== 'string') {
    invalidVirtualNode(path, index, '"title" must be a string');
  }
  if (!Object.hasOwn(node, 'data')) {
    invalidVirtualNode(path, index, '"data" is required');
  }
  if (node.description !== undefined && typeof node.description !== 'string') {
    invalidVirtualNode(path, index, '"description" must be a string when present');
  }

  for (const field of nodeSwitches) {
    if (node[field] !== undefined && typeof node[field] !== 'boolean') {
      invalidVirtualNode(path, index, `"${field}" must be a boolean when present`);
    }
  }
  for (const field of splitLimits) {
    if (node[field] !== undefined && !isPositiveSafeInteger(node[field])) {
      invalidVirtualNode(path, index, `"${field}" must be a positive safe integer when present`);
    }
  }

  if (!isPlainRecord(node.visualData)) {
    invalidVirtualNode(path, index, '"visualData" must be an object');
  }
  if (!isSafeFiniteNumber(node.visualData.x) || !isSafeFiniteNumber(node.visualData.y)) {
    invalidVirtualNode(path, index, '"visualData.x" and "visualData.y" must be finite safe numbers');
  }
  if (
    node.visualData.width !== undefined &&
    (!isSafeFiniteNumber(node.visualData.width) || node.visualData.width <= 0)
  ) {
    invalidVirtualNode(path, index, '"visualData.width" must be a positive finite safe number when present');
  }
  if (node.visualData.zIndex !== undefined && !Number.isSafeInteger(node.visualData.zIndex)) {
    invalidVirtualNode(path, index, '"visualData.zIndex" must be a safe integer when present');
  }
  if (node.visualData.color !== undefined) {
    if (
      !isPlainRecord(node.visualData.color) ||
      typeof node.visualData.color.border !== 'string' ||
      typeof node.visualData.color.bg !== 'string'
    ) {
      invalidVirtualNode(path, index, '"visualData.color" must contain string "border" and "bg" values');
    }
  }

  if (node.variants !== undefined) {
    if (!Array.isArray(node.variants)) {
      invalidVirtualNode(path, index, '"variants" must be an array when present');
    }
    const variantIds = new Set<string>();
    node.variants.forEach((variant, variantIndex) => {
      if (
        !isPlainRecord(variant) ||
        typeof variant.id !== 'string' ||
        variant.id.length === 0 ||
        !Object.hasOwn(variant, 'data')
      ) {
        invalidVirtualNode(
          path,
          index,
          `"variants[${variantIndex}]" must contain a non-empty string "id" and a "data" value`,
        );
      }
      if (variantIds.has(variant.id)) {
        invalidVirtualNode(path, index, `"variants[${variantIndex}].id" must be unique`);
      }
      variantIds.add(variant.id);
    });
  }
}

function assertVirtualGraphShape(value: unknown, graphId: GraphId, path: string): asserts value is NodeGraph {
  if (!isPlainRecord(value)) {
    throw new VirtualGraphWorkspaceError(
      'invalid-graph-document',
      `Virtual graph document "${path}" must contain a graph object.`,
      { path },
    );
  }
  if (!isPlainRecord(value.metadata)) {
    throw new VirtualGraphWorkspaceError(
      'invalid-graph-document',
      `Virtual graph document "${path}" is missing graph metadata.`,
      { path },
    );
  }
  if (value.metadata.id !== graphId) {
    throw new VirtualGraphWorkspaceError(
      'invalid-graph-document',
      `Virtual graph document "${path}" must retain graph ID "${graphId}".`,
      { path },
    );
  }
  if (!Array.isArray(value.nodes)) {
    throw new VirtualGraphWorkspaceError(
      'invalid-graph-document',
      `Virtual graph document "${path}" must contain a nodes array.`,
      { path },
    );
  }
  if (!Array.isArray(value.connections)) {
    throw new VirtualGraphWorkspaceError(
      'invalid-graph-document',
      `Virtual graph document "${path}" must contain a connections array.`,
      { path },
    );
  }

  value.nodes.forEach((node, index) => {
    assertVirtualNodeEnvelope(node, index, path);
  });

  value.connections.forEach((connection, index) => {
    if (
      !isPlainRecord(connection) ||
      typeof connection.outputNodeId !== 'string' ||
      typeof connection.outputId !== 'string' ||
      typeof connection.inputNodeId !== 'string' ||
      typeof connection.inputId !== 'string'
    ) {
      throw new VirtualGraphWorkspaceError(
        'invalid-graph-document',
        `Virtual graph document "${path}" has an invalid connection at index ${index}. Use string outputNodeId, outputId, inputNodeId and inputId. Quote IDs like "true", "false" and "1" in YAML.`,
        { path },
      );
    }
    if (
      connection.bendPoint !== undefined &&
      (!isPlainRecord(connection.bendPoint) ||
        typeof connection.bendPoint.x !== 'number' ||
        !Number.isFinite(connection.bendPoint.x) ||
        typeof connection.bendPoint.y !== 'number' ||
        !Number.isFinite(connection.bendPoint.y))
    ) {
      throw new VirtualGraphWorkspaceError(
        'invalid-graph-document',
        `Virtual graph document "${path}" has an invalid bend point at connection index ${index}.`,
        { path },
      );
    }
  });
}

// Replacements describe the entire editable body. Older clients may also echo
// the header. Compare only against its public form, then let the normal secret
// checks restore the original values. Never fill a missing nodes or connections list.
function withHostGraphHeader(
  graph: Record<string, unknown>,
  current: NodeGraph,
  isSecretLikeKey: (key: string) => boolean,
  path: string,
) {
  const { graph: header } = redactGraphSecrets({ ...current, nodes: [], connections: [] }, isSecretLikeKey);
  const { nodes, connections, ...provided } = graph;
  if (isPlainRecord(provided.metadata)) {
    provided.metadata = { ...header.metadata, ...provided.metadata };
  }
  if (
    canonicalGraphBuilderAuthoringStringify({ ...header, ...provided }) !==
    canonicalGraphBuilderAuthoringStringify(header)
  ) {
    const metadata = provided.metadata;
    const field = isPlainRecord(metadata)
      ? (['id', 'name', 'description'] as const).find((key) => metadata[key] !== header.metadata?.[key])
      : undefined;
    throw new VirtualGraphWorkspaceError(
      'outside-edit-scope',
      `Rivet owns ${field ? 'graph.metadata.' + field : 'the graph header'} in "${path}". Omit the header and supply only graph.nodes and graph.connections under version 1.`,
      { path },
    );
  }
  return { ...header, nodes, connections };
}

function parseVirtualGraphContents(
  contents: string,
  graphId: GraphId,
  path: string,
  secretSlots: ReadonlyMap<string, SecretSlot>,
  isSecretLikeKey: (key: string) => boolean,
  replacementBase?: NodeGraph,
): NodeGraph {
  if (utf8ByteLength(contents) > MAX_VIRTUAL_GRAPH_DOCUMENT_BYTES) {
    throw new VirtualGraphWorkspaceError(
      'invalid-graph-document',
      `Virtual graph document "${path}" exceeds the ${MAX_VIRTUAL_GRAPH_DOCUMENT_BYTES}-byte internal limit.`,
      { path },
    );
  }

  let documents: YAML.Document.Parsed[];
  try {
    documents = YAML.parseAllDocuments(contents, {
      merge: false,
      prettyErrors: true,
      strict: true,
      uniqueKeys: true,
      version: '1.2',
    });
  } catch (cause) {
    throw new VirtualGraphWorkspaceError(
      'invalid-graph-document',
      `Virtual graph document "${path}" is not valid YAML: ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause, path },
    );
  }
  if (documents.length !== 1) {
    throw new VirtualGraphWorkspaceError(
      'invalid-graph-document',
      `Virtual graph document "${path}" must contain exactly one YAML document.`,
      { path },
    );
  }
  const document = documents[0]!;
  if (document.errors.length > 0) {
    const detail = document.errors.map((error) => error.message).join('; ');
    throw new VirtualGraphWorkspaceError(
      'invalid-graph-document',
      `Virtual graph document "${path}" is not valid YAML: ${detail}`,
      { cause: document.errors[0], path },
    );
  }

  let parsed: unknown;
  try {
    parsed = document.toJS({ maxAliasCount: 0 });
    canonicalGraphBuilderAuthoringStringify(parsed);
  } catch (cause) {
    throw new VirtualGraphWorkspaceError(
      'invalid-graph-document',
      `Virtual graph document "${path}" is not bounded data-only YAML: ${
        cause instanceof Error ? cause.message : String(cause)
      }`,
      { cause, path },
    );
  }
  if (
    !isPlainRecord(parsed) ||
    Object.keys(parsed).some((key) => key !== 'version' && key !== 'graph') ||
    parsed.version !== GRAPH_BUILDER_VIRTUAL_GRAPH_DOCUMENT_VERSION
  ) {
    throw new VirtualGraphWorkspaceError(
      'invalid-graph-document',
      `Virtual graph document "${path}" must use version ${GRAPH_BUILDER_VIRTUAL_GRAPH_DOCUMENT_VERSION} and contain only its graph.`,
      { path },
    );
  }
  const graph =
    replacementBase && isPlainRecord(parsed.graph)
      ? withHostGraphHeader(parsed.graph, replacementBase, isSecretLikeKey, path)
      : parsed.graph;
  assertVirtualGraphShape(graph, graphId, path);
  return restoreGraphSecrets(graph, secretSlots, isSecretLikeKey, path);
}

// Core restores optional fields as undefined. YAML omits them. Reuse the
// detached records for unchanged metadata and nodes, so a round trip cannot
// manufacture a metadata edit or a new validation issue on another branch.
function restoreUnchangedRecords(edited: NodeGraph, current: NodeGraph) {
  function retain<T>(before: T | undefined, after: T): T {
    return before &&
      after &&
      canonicalGraphBuilderAuthoringStringify(before) === canonicalGraphBuilderAuthoringStringify(after)
      ? before
      : after;
  }
  edited.metadata = retain(current.metadata, edited.metadata);
  const nodes = new Map(current.nodes.map((node) => [node.id, node]));
  edited.nodes = edited.nodes.map((node) => {
    const old = nodes.get(node.id);
    const retained = retain(old, node);
    if (old === retained) return retained;
    for (const key of new Set([...Object.keys(old ?? {}), ...Object.keys(node)])) {
      if (!editableNodeFields.has(key) && !deepEqual(Reflect.get(old ?? {}, key), Reflect.get(node, key)))
        throw new Error('Unknown node field. Keep existing metadata and put settings in node.data.');
    }
    return node;
  });
}

function parseVirtualGraphUnifiedDiff(unifiedDiff: string): ParsedGraphBuilderUnifiedDiff {
  try {
    return parseGraphBuilderUnifiedDiff(unifiedDiff);
  } catch (cause) {
    if (cause instanceof GraphBuilderUnifiedDiffError) {
      throw new VirtualGraphWorkspaceError(cause.ruleId, cause.message, {
        cause,
        ...(cause.path === undefined ? {} : { path: cause.path }),
      });
    }
    throw cause;
  }
}

function sourceHunkIndex(start: number, count: number): number {
  return count === 0 ? start : start - 1;
}

function applyParsedUnifiedDiff(baseContents: string, diff: ParsedGraphBuilderUnifiedDiff): string {
  const source = splitTextLines(baseContents);
  const output: TextLine[] = [];
  let sourceIndex = 0;

  for (const [hunkIndex, hunk] of diff.hunks.entries()) {
    const expectedSourceIndex = sourceHunkIndex(hunk.oldStart, hunk.oldCount);
    if (expectedSourceIndex < sourceIndex || expectedSourceIndex > source.length) {
      throw new VirtualGraphWorkspaceError(
        'diff-context-mismatch',
        `Hunk ${hunkIndex + 1} starts outside the remaining source. Use ordered, non-overlapping ranges in the ${source.length}-line document.`,
        { path: diff.path },
      );
    }
    // Empty ranges point just before the next line. Account for changes in earlier hunks.
    const outputIndex = output.length + (expectedSourceIndex - sourceIndex);
    const expectedNewStart = hunk.newCount === 0 ? outputIndex : outputIndex + 1;
    if (hunk.newStart !== expectedNewStart) {
      throw new VirtualGraphWorkspaceError(
        'diff-context-mismatch',
        `Hunk ${hunkIndex + 1} declares new start ${hunk.newStart}. Its old range and preceding edits require new start ${expectedNewStart}.`,
        { path: diff.path },
      );
    }
    while (sourceIndex < expectedSourceIndex) output.push(source[sourceIndex++]!);

    for (const line of hunk.lines) {
      if (line.kind === 'add') {
        output.push({ text: line.text, hasNewline: !line.noNewline });
        continue;
      }
      const sourceLine = source[sourceIndex];
      if (!sourceLine || sourceLine.text !== line.text || sourceLine.hasNewline === line.noNewline) {
        throw new VirtualGraphWorkspaceError(
          'diff-context-mismatch',
          `Hunk ${hunkIndex + 1} does not exactly match source line ${sourceIndex + 1}. ` +
            (sourceLine && sourceLine.text === line.text
              ? 'Check the no-newline marker.'
              : 'Copy unchanged and removed lines exactly, including indentation.'),
          { path: diff.path },
        );
      }
      if (line.kind === 'context') {
        output.push(sourceLine);
      }
      sourceIndex += 1;
    }
  }
  while (sourceIndex < source.length) output.push(source[sourceIndex++]!);
  return joinTextLines(output);
}

function emptyProjectDelta(): GraphBuilderProjectDraftDelta {
  return { graphDeltas: [] };
}

function projectDelta(
  before: AuthoringProject,
  after: AuthoringProject,
  helpers?: ReadonlyMap<GraphId, NodeGraph>,
): GraphBuilderProjectDraftDelta {
  const beforeGraphIds = Object.keys(before.graphs).sort();
  const afterGraphIds = Object.keys(after.graphs).sort();
  if (JSON.stringify(beforeGraphIds) !== JSON.stringify(afterGraphIds)) {
    throw new VirtualGraphWorkspaceError(
      'invalid-project',
      'Virtual graph normalization may not add, remove, or rename project graphs.',
    );
  }
  const graphDeltas = beforeGraphIds.flatMap((rawGraphId) => {
    const graphId = rawGraphId as GraphId;
    const beforeGraph = before.graphs[graphId]!;
    const afterGraph = after.graphs[graphId]!;
    const created = helpers?.has(graphId);
    if (
      !created &&
      canonicalGraphBuilderAuthoringStringify(beforeGraph) === canonicalGraphBuilderAuthoringStringify(afterGraph)
    ) {
      return [];
    }
    return [
      {
        ...calculateGraphBuilderDraftDelta(graphId, beforeGraph, afterGraph),
        ...(created && { graphChange: 'created' as const }),
        graphName: unicodePrefix(afterGraph.metadata?.name || graphId, 128),
      },
    ];
  });
  if (graphDeltas.length > GRAPH_BUILDER_LIMITS.maxGraphsPerDraft) {
    throw new VirtualGraphWorkspaceError(
      'invalid-project',
      `A virtual graph patch may not change more than ${GRAPH_BUILDER_LIMITS.maxGraphsPerDraft} graphs.`,
    );
  }
  return { graphDeltas };
}

function diagnostic(input: {
  code: string;
  message: string;
  graphId?: GraphId;
  expected?: unknown;
  actual?: unknown;
  repairHint?: string;
}): GraphDiagnostic {
  return {
    diagnosticKey: toBoundedGraphBuilderIdentifier(`virtual-workspace:${input.code}:${input.graphId ?? ''}`),
    ruleId: toBoundedGraphBuilderIdentifier(input.code),
    rulesVersion: VIRTUAL_WORKSPACE_RULES_VERSION,
    severity: 'error',
    verification: 'verified',
    message: input.message.slice(0, GRAPH_BUILDER_LIMITS.maxDiagnosticMessageLength),
    ...(input.graphId === undefined ? {} : { graphId: input.graphId }),
    ...(input.expected === undefined ? {} : { expected: input.expected as never }),
    ...(input.actual === undefined ? {} : { actual: input.actual as never }),
    ...(input.repairHint === undefined ? {} : { repairHint: input.repairHint }),
  };
}

export class VirtualGraphWorkspace {
  readonly #base: AuthoringProject;
  readonly #isSecretLikeKey: (key: string) => boolean;
  readonly #normalizeCandidate?: VirtualGraphWorkspaceOptions['normalizeCandidate'];
  readonly #validateCandidate: NonNullable<VirtualGraphWorkspaceOptions['validateCandidate']>;
  #patchLedger = new Map<string, PatchLedgerEntry>();
  readonly #graphPorts?: VirtualGraphWorkspaceOptions['graphPorts'];
  #rejectedComposition?: { patchId: string; proposal: ComposeDecision };
  readonly #scope?: CapturedGraphBuilderEditScope;
  // Empty, host-owned shells extend validation only. The editor snapshot never changes.
  #helpers = new Map<GraphId, NodeGraph>();
  #retiredNodeIds = new Set<string>();
  #graphIds = new Map<string, GraphId>();
  #documents = new Map<string, InternalVirtualGraphDocument>();
  #projectDelta: GraphBuilderProjectDraftDelta | undefined = emptyProjectDelta();
  #draft: AuthoringProject;
  #previous?: AuthoringProject;
  #draftRevision: number;
  #readScope = newId();

  constructor(options: VirtualGraphWorkspaceOptions) {
    if (!Number.isSafeInteger(options.initialDraftRevision ?? 0) || (options.initialDraftRevision ?? 0) < 0) {
      throw new VirtualGraphWorkspaceError(
        'invalid-project',
        'Initial virtual graph draft revision must be a non-negative safe integer.',
      );
    }
    try {
      canonicalGraphBuilderAuthoringStringify(options.project);
    } catch (cause) {
      throw new VirtualGraphWorkspaceError(
        'invalid-project',
        'Virtual graph workspace project must be bounded, data-only authoring state.',
        { cause },
      );
    }
    this.#base = cloneDeep(options.project);
    this.#draft = cloneDeep(options.project);
    this.#draftRevision = options.initialDraftRevision ?? 0;
    this.#isSecretLikeKey = options.isSecretLikeKey ?? isGraphBuilderSecretFieldName;
    this.#normalizeCandidate = options.normalizeCandidate;
    this.#validateCandidate =
      options.validateCandidate ??
      (() => ({
        completeness: 'complete',
        diagnostics: [],
        blockingDiagnosticKeys: [],
      }));
    this.#scope = options.scope;
    this.#graphPorts = options.graphPorts;
    for (const id of Object.keys(this.#draft.graphs).sort() as GraphId[]) {
      if (this.#draft.graphs[id]!.metadata?.id !== id) {
        throw new VirtualGraphWorkspaceError(
          'invalid-project',
          `Project graph "${id}" must retain the same metadata ID in the virtual workspace.`,
        );
      }
      this.#graphIds.set(normalizedVirtualDocumentPath(getVirtualGraphDocumentPath(id)), id);
    }
  }

  // Edits replace the draft and helper map. Only the caches and replay ledger
  // mutate in place. Capture one restore point before a user refinement.
  checkpoint() {
    const draft = this.#draft;
    let previous = this.#previous;
    this.#previous = draft;
    const revision = this.#draftRevision;
    const helpers = this.#helpers;
    const retiredNodeIds = this.#retiredNodeIds;
    const rejected = this.#rejectedComposition;
    const ledger = new Map(this.#patchLedger);
    const documents = new Map(this.#documents);
    const graphIds = new Map(this.#graphIds);
    return {
      // A failed refinement needs the old comparison. Once accepted, this
      // checkpoint is the only undo target and can release that older draft.
      accept: () => {
        previous = undefined;
      },
      restore: () => {
        this.#draft = draft;
        this.#previous = previous;
        this.#draftRevision = revision;
        // A different refinement can reuse the same revision number.
        this.#readScope = newId();
        this.#helpers = helpers;
        this.#retiredNodeIds = retiredNodeIds;
        this.#rejectedComposition = rejected;
        this.#patchLedger = ledger;
        this.#documents = documents;
        this.#graphIds = graphIds;
        this.#projectDelta = undefined;
      },
    };
  }

  getDraft(): AuthoringProject {
    return cloneDeep(this.#draft);
  }

  resourceCursor(search: string, offset: number): string {
    return (
      offset + '-' + hashGraphBuilderString(JSON.stringify([this.#readScope, this.#draftRevision, search, offset]))
    );
  }

  // Pure adapters get their own copy. Keep graph names and callable boundaries
  // for port resolution without sharing private nodes, defaults or wiring.
  getReadProject(draft = this.#draft, onlyGraphId?: GraphId): AuthoringProject {
    const graphs: AuthoringProject['graphs'] = Object.create(null);
    const omit = ({ record, key }: { record: Record<string, unknown>; key: string }) => {
      delete record[key];
    };
    const ids = onlyGraphId ? [onlyGraphId] : (Object.keys(draft.graphs) as GraphId[]);
    for (const id of ids) {
      const graph = draft.graphs[id]!;
      if (this.access(id) === 'interface-only') {
        graphs[id] = {
          metadata: { id, name: graph.metadata?.name },
          nodes: graph.nodes
            .filter(({ type }) => type === 'graphInput' || type === 'graphOutput')
            .map(({ type, data }, index) => {
              const port = data as { id?: string; dataType?: string } | undefined;
              return {
                type,
                id: String(index) as NodeId,
                title: type,
                visualData: { x: 0, y: 0 },
                data: { id: port?.id, dataType: port?.dataType },
              };
            }),
          connections: [],
        };
      } else {
        graphs[id] = cloneDeep(graph);
        visitGraphSecretLikeFields(graphs[id]!, this.#isSecretLikeKey, omit);
      }
    }
    const { graphs: _graphs, ...resources } = draft;
    const safe = cloneDeep(resources);
    visitSecretLikeFields(safe.metadata, [], this.#isSecretLikeKey, omit);
    for (const prefab of Object.values(safe.nodePrefabs ?? {})) {
      visitSecretLikeFields(prefab.sourceNode, [], this.#isSecretLikeKey, omit);
    }
    return { ...safe, graphs };
  }

  getValidationBase(): AuthoringProject {
    return cloneDeep(this.#validationBase());
  }

  #validationBase(helpers = this.#helpers): AuthoringProject {
    if (!helpers.size) return this.#base;
    return { ...this.#base, graphs: { ...this.#base.graphs, ...Object.fromEntries(helpers) } };
  }

  helperIds(): GraphId[] {
    return [...this.#helpers.keys()];
  }

  access(id: GraphId): GraphBuilderDocumentAccess {
    return this.#helpers.has(id) ? 'editable' : this.#scope?.access(id) ?? 'editable';
  }

  permits(candidate: AuthoringProject): boolean {
    return this.#scope?.permits(candidate, this.#helpers, undefined, this.#previous) ?? true;
  }

  // A refinement can revert a graph to its original state or discard a
  // helper. Neither would appear in the cumulative delta.
  getLastEditGraphs() {
    if (!this.#previous) return [];
    const previous = this.#previous.graphs;
    const current = this.#draft.graphs;
    const ids = new Set([...Object.keys(previous), ...Object.keys(current)] as GraphId[]);
    return [...ids].flatMap((graphId) => {
      const left = previous[graphId];
      const right = current[graphId];
      if (
        left &&
        right &&
        canonicalGraphBuilderAuthoringStringify(left) === canonicalGraphBuilderAuthoringStringify(right)
      )
        return [];
      return [
        {
          graphId,
          graphName: (right ?? left)?.metadata?.name || graphId,
          graphChange: !left ? ('created' as const) : !right ? ('removed' as const) : ('modified' as const),
        },
      ];
    });
  }

  // Use the full graphs, including node and connection order. The delta
  // shown in the transcript can omit changed fields and entire nodes.
  getEditNotice(graphIds: readonly GraphId[], lastEdit = false): string {
    const base = lastEdit ? this.#previous : this.#base;
    if (!base || !graphIds.length) return '';
    let renamed = 0,
      cosmetic = true;
    for (const id of graphIds) {
      const before = base.graphs[id],
        after = this.#draft.graphs[id];
      if (!before || !after) {
        cosmetic = false;
        continue;
      }
      const existing = new Map(before.nodes.map((n) => [n.id, n]));
      const nodes = after.nodes.map((n) => {
        const old = existing.get(n.id);
        if (!old) return n;
        if (old.title !== n.title) renamed++;
        return { ...n, title: old.title, visualData: old.visualData };
      });
      if (!deepEqual(before, { ...after, nodes })) cosmetic = false;
    }
    if (cosmetic)
      return renamed
        ? 'Only node titles or layout changed. Check the request if you expected a change in behavior.'
        : 'Only the layout changed.';
    return renamed
      ? `${renamed} existing node${renamed === 1 ? ' was' : 's were'} renamed. Review the names in Changes.`
      : '';
  }

  getReviewGraph(graphId: GraphId, revision: number, lastEdit = false): GraphReview | undefined {
    if (revision !== this.#draftRevision) return;
    const changes = lastEdit ? this.getLastEditGraphs() : this.getProjectDraftDelta().graphDeltas;
    if (!changes.some((change) => change.graphId === graphId)) return;
    const previous = lastEdit ? this.#previous : this.#base;
    const before = lastEdit ? previous?.graphs[graphId] : this.#helpers.get(graphId) ?? this.#base.graphs[graphId];
    const after = this.#draft.graphs[graphId];
    const protectedOwners = new Set<string>();
    const forDisplay = (graph: NodeGraph) => {
      const copy = cloneDeep(graph);
      visitGraphSecretLikeFields(copy, this.#isSecretLikeKey, ({ record, key, ownerNodeId }) => {
        if (ownerNodeId) protectedOwners.add(ownerNodeId);
        record[key] = '[redacted]';
      });
      return copy;
    };
    const review = compareReviewGraphs(
      forDisplay(before ?? { nodes: [], connections: [] }),
      forDisplay(after ?? { nodes: [], connections: [] }),
      previous?.graphs[graphId] ? this.#graphPorts?.(previous, graphId) : undefined,
      after ? this.#graphPorts?.(this.#draft, graphId) : undefined,
    );
    for (const node of review.nodes) {
      if (node.kind === 'removed' && node.change !== undefined && protectedOwners.has(node.id))
        review.changes[node.change]!.removesProtectedSettings = true;
    }
    return review;
  }

  getDraftRevision(): number {
    return this.#draftRevision;
  }

  hasDraftChanges(): boolean {
    return this.getProjectDraftDelta().graphDeltas.length > 0;
  }

  getProjectDraftDelta(): GraphBuilderProjectDraftDelta {
    this.#projectDelta ??= projectDelta(this.#validationBase(), this.#draft, this.#helpers);
    return cloneDeep(this.#projectDelta);
  }

  getPolicyWorkspaceContext(activeGraphId: GraphId, dataCount = 0): VirtualGraphPolicyWorkspaceContext {
    const activeDocumentPath = getVirtualGraphDocumentPath(activeGraphId);
    const document = this.#document(activeDocumentPath);
    const graph = this.#draft.graphs[activeGraphId]!;
    const inline =
      document.contents.length <= MAX_POLICY_ACTIVE_DOCUMENT_BYTES &&
      utf8ByteLength(document.contents) <= MAX_POLICY_ACTIVE_DOCUMENT_BYTES;
    const editable: GraphId[] = [activeGraphId];
    const readable: GraphId[] = [];
    const others: GraphId[] = [];
    for (const id of this.#graphIds.values()) {
      if (id === activeGraphId) continue;
      if (this.access(id) === 'interface-only') others.push(id);
      else if (this.access(id) === 'read-only') readable.push(id);
      else editable.push(id);
    }
    const graphIds = [...editable, ...readable, ...others].slice(0, GRAPH_BUILDER_LIMITS.maxGraphsPerDraft);
    const delta = this.getProjectDraftDelta();
    return {
      version: GRAPH_BUILDER_VIRTUAL_GRAPH_DOCUMENT_VERSION,
      activeDocumentPath,
      ...(this.#scope?.allowRestructuring && { allowRestructuring: true }),
      ...(this.#scope?.allowRepositioning && { allowRepositioning: true }),
      ...(this.#scope?.helperLimit && { helperSlots: this.#scope.helperLimit - this.#helpers.size }),
      overview: graphOverview(this.#draft, graph, document, dataCount, this.#scope),
      delta: {
        graphDeltas: delta.graphDeltas.map((change) => ({
          graphId: change.graphId,
          addedNodeCount: change.addedNodeCount ?? change.addedNodes.length,
          removedNodeCount: change.removedNodeCount ?? change.removedNodes.length,
          updatedNodeCount: change.updatedNodeCount ?? change.updatedNodes.length,
          addedConnectionCount: change.addedConnectionCount ?? change.addedConnections.length,
          removedConnectionCount: change.removedConnectionCount ?? change.removedConnections.length,
        })),
      },
      documents: graphIds.map((graphId) => {
        const path = getVirtualGraphDocumentPath(graphId);
        const loaded = this.#documents.get(path);
        return {
          path,
          graphId,
          name: unicodePrefix(this.#draft.graphs[graphId]!.metadata?.name ?? graphId, 128),
          access: this.access(graphId),
          ...(this.#helpers.has(graphId) && { created: true }),
          ...(loaded
            ? { digest: loaded.digest, totalLength: loaded.contents.length, totalLines: loaded.lineOffsets.length }
            : {}),
        };
      }),
      activeDocument: {
        path: document.path,
        digest: document.digest,
        startOffset: 0,
        endOffset: inline ? document.contents.length : 0,
        totalLength: document.contents.length,
        ...(!inline ? { nextOffset: 0 } : {}),
        totalLines: document.lineOffsets.length,
        startLine: 1,
        endLine: inline ? document.lineOffsets.length : 0,
        content: inline ? document.contents : '',
        truncated: !inline,
      },
    };
  }

  nodeResources(graphId: GraphId) {
    const doc = this.#document(getVirtualGraphDocumentPath(graphId));
    return this.#draft.graphs[graphId]!.nodes.map((node, index) => ({
      kind: 'node',
      graphId,
      id: node.id,
      displayName: unicodePrefix(node.title, 128),
      type: node.type,
      selected: this.#scope?.activeGraphId === graphId && this.#scope.isSelected(node.id),
      startLine: doc.nodeLines[index] ?? 1,
    }));
  }

  readDocument(path: string, startLine = 1, lineCount?: number, startOffset?: number): VirtualGraphDocumentRead {
    const normalizedPath = normalizedVirtualDocumentPath(path);
    const document = this.#document(normalizedPath);
    if (
      !Number.isSafeInteger(startLine) ||
      startLine < 1 ||
      (startOffset !== undefined &&
        (!Number.isSafeInteger(startOffset) ||
          startOffset < 0 ||
          startOffset >= document.contents.length ||
          startLine !== 1 ||
          lineCount !== undefined ||
          (startOffset > 0 && /[\uDC00-\uDFFF]/u.test(document.contents[startOffset]!)))) ||
      (lineCount !== undefined &&
        (!Number.isSafeInteger(lineCount) || lineCount < 1 || lineCount > MAX_VIRTUAL_GRAPH_READ_LINES))
    ) {
      throw new VirtualGraphWorkspaceError(
        'invalid-read-window',
        `Virtual graph document reads require either a positive line window (up to ${MAX_VIRTUAL_GRAPH_READ_LINES} lines) or a non-negative continuation offset.`,
        { path: normalizedPath },
      );
    }

    const totalLineCount = document.lineOffsets.length;
    if (startLine > totalLineCount) {
      throw new VirtualGraphWorkspaceError(
        'invalid-read-window',
        `Virtual graph document "${normalizedPath}" has only ${totalLineCount} lines.`,
        { path: normalizedPath },
      );
    }
    const window = boundedDocumentWindow(
      document.contents,
      document.lineOffsets,
      startLine,
      lineCount ?? MAX_VIRTUAL_GRAPH_READ_LINES,
      MAX_VIRTUAL_GRAPH_READ_BYTES,
      startOffset,
    );
    return {
      contents: window.contents,
      digest: document.digest,
      draftRevision: this.#draftRevision,
      endOffset: window.endOffset,
      graphId: document.graphId,
      lineCount: window.lineCount,
      ...(window.nextOffset === undefined ? {} : { nextOffset: window.nextOffset }),
      path: document.path,
      startOffset: window.startOffset,
      startLine: startOffset === undefined ? startLine : window.endLine - window.lineCount + 1,
      totalLength: window.totalLength,
      totalLineCount: window.totalLineCount,
      truncated: window.truncated,
    };
  }

  applyUnifiedDiff(input: ApplyVirtualGraphUnifiedDiffInput): GraphBuilderDocumentPatchResult {
    return this.#applyEdit({
      patchId: input.patchId,
      expectedDraftRevision: input.expectedDraftRevision,
      patchIdentity: {
        type: 'unified-diff',
        expectedDraftRevision: input.expectedDraftRevision,
        unifiedDiff: input.unifiedDiff,
      },
      resolveEdit: () => {
        const parsedDiff = parseVirtualGraphUnifiedDiff(input.unifiedDiff);
        const document = this.#document(parsedDiff.path, true);
        return {
          document,
          editedContents: applyParsedUnifiedDiff(document.contents, parsedDiff),
        };
      },
    });
  }

  applyDocumentPatch(input: ApplyVirtualGraphUnifiedDiffInput): GraphBuilderDocumentPatchResult {
    return this.applyUnifiedDiff(input);
  }

  replaceDocument(input: ReplaceVirtualGraphDocumentInput): GraphBuilderDocumentPatchResult {
    return this.#applyEdit({
      patchId: input.patchId,
      expectedDraftRevision: input.expectedDraftRevision,
      patchIdentity: {
        type: 'replace-document',
        contents: input.contents,
        expectedDraftRevision: input.expectedDraftRevision,
        path: input.path,
      },
      resolveEdit: () => {
        const path = normalizedVirtualDocumentPath(input.path);
        if (typeof input.contents !== 'string' || utf8ByteLength(input.contents) > MAX_VIRTUAL_GRAPH_DOCUMENT_BYTES) {
          throw new VirtualGraphWorkspaceError(
            'invalid-graph-document',
            `Replacement content for "${path}" must be a string no larger than ${MAX_VIRTUAL_GRAPH_DOCUMENT_BYTES} bytes.`,
            { path },
          );
        }
        const document = this.#document(path, true);
        return { document, editedContents: input.contents, replacementBase: this.#draft.graphs[document.graphId] };
      },
    });
  }

  editHelpers(patchId: string, decision: HelperGraphDecision): GraphBuilderDocumentPatchResult {
    return this.#applyEdit({
      patchId,
      expectedDraftRevision: decision.baseRevision,
      patchIdentity: decision,
      helpers: decision,
    });
  }

  compose(patchId: string, decision: CompositionEdit): GraphBuilderDocumentPatchResult {
    return this.#applyEdit({
      patchId,
      expectedDraftRevision: decision.baseRevision,
      patchIdentity: decision,
      composition: decision,
    });
  }

  #allocateHelpers(names: string[], helpers: Map<GraphId, NodeGraph>, graphs: AuthoringProject['graphs']) {
    const scope = this.#scope;
    if (!scope?.helperLimit) {
      throw new VirtualGraphWorkspaceError(
        'outside-edit-scope',
        'Enable Allow creating helper graphs in a whole-graph scope.',
      );
    }
    const changed: GraphId[] = [];

    if (!names.length || helpers.size + names.length > scope.helperLimit)
      throw new VirtualGraphWorkspaceError(
        'outside-edit-scope',
        'Too many helper graphs for the remaining helper slots.',
      );
    const activeName = graphs[scope.activeGraphId]!.metadata?.name ?? '';
    const prefix = activeName.slice(0, activeName.lastIndexOf('/') + 1);
    const occupied = Object.values(graphs).map((g) => g.metadata?.name ?? '');
    for (const raw of names) {
      const leaf = raw.trim();
      const name = prefix + leaf;
      if (!leaf || name.length > 128 || leaf === '.' || leaf === '..' || /[\\/\x00-\x1f\x7f]/.test(leaf))
        throw new VirtualGraphWorkspaceError(
          'invalid-project',
          'Use a simple helper name without a folder path (128 characters including the current folder).',
        );
      if (helperNameTaken(occupied, name))
        throw new VirtualGraphWorkspaceError(
          'invalid-project',
          'A graph or folder already has that name. Choose a unique helper name or use the existing graph.',
        );
      occupied.push(name);
      const graph = emptyNodeGraph();
      const id = graph.metadata!.id!;
      if (Object.hasOwn(graphs, id))
        throw new VirtualGraphWorkspaceError('invalid-project', 'Graph ID collision. Retry creation.');
      graph.metadata!.name = name;
      helpers.set(id, graph);
      graphs[id] = graph;
      changed.push(id);
    }

    return changed;
  }

  #scopeError() {
    return new VirtualGraphWorkspaceError(
      'outside-edit-scope',
      this.#scope?.allowRestructuring
        ? 'Keep new nodes attached to the selection or replace it at its existing boundary. Reconnect crossing wires explicitly one for one. Start over with Current graph to change outside nodes, ports or wires.'
        : 'Edit only authorized nodes and internal wires. Preserve styling, annotations and bends. Move cards only with repositioning enabled. For local replacements, start over and allow restructuring within selection.',
    );
  }

  #stageComposition(edit: CompositionEdit, patchId: string) {
    if (!this.#normalizeCandidate || !this.#scope) throw new Error('Composition is unavailable.');
    let proposal: ComposeDecision;
    if (edit.type === 'compose') {
      proposal = edit;
    } else {
      const previous = this.#rejectedComposition;
      if (!previous || previous.patchId !== edit.patchId || previous.proposal.baseRevision !== edit.baseRevision) {
        throw new Error(
          'Only the last rejected composition at this revision can be repaired. Submit a fresh composition.',
        );
      }
      // A bad correction (such as a missing setting index) must not erase the
      // last eligible proposal. The next retry still uses the newest patch ID.
      this.#rejectedComposition = { patchId, proposal: previous.proposal };
      proposal = repairComposition(previous.proposal, edit);
    }
    const rejectSecret = () => {
      throw new VirtualGraphWorkspaceError(
        'secret-placeholder-mismatch',
        'A composition may not introduce protected fields.',
      );
    };
    visitSecretLikeFields(proposal, [], this.#isSecretLikeKey, rejectSecret);
    this.#rejectedComposition = { patchId, proposal: cloneDeep(proposal) };
    const helpers = new Map(this.#helpers);
    const current = { ...this.#draft, graphs: { ...this.#draft.graphs } };
    const names = proposal.graphs.filter((g) => g.target.startsWith('new:'));
    if (
      proposal.graphs.some((g) => g.target.startsWith('new:') !== (g.name !== undefined)) ||
      names.some((g) => g.target === 'new:')
    )
      throw new Error('Only new:alias graphs require a name.');
    const added = names.length
      ? this.#allocateHelpers(
          names.map((g) => g.name!),
          helpers,
          current.graphs,
        )
      : [];
    const shells = new Map(added.map((id) => [id, helpers.get(id)!]));
    const aliases = new Map(names.map((g, i) => [g.target, added[i]!]));
    const resolve = (target: string): GraphId => {
      const id =
        target === 'active'
          ? this.#scope!.activeGraphId
          : aliases.get(target) ?? (target.startsWith('graph:') ? (target.slice(6) as GraphId) : undefined);
      if (!id || !Object.hasOwn(current.graphs, id))
        throw new Error('Unknown composition target ' + target + '. Use active, graph:ID or new:alias.');
      return id;
    };
    const changedGraphIds = proposal.graphs.map((g) => resolve(g.target));
    if (new Set(changedGraphIds).size !== changedGraphIds.length)
      throw new Error('Specify each composition target only once.');
    const targets = new Map(changedGraphIds.map((id, index) => [id, proposal.graphs[index]!]));
    const selected = this.#scope.isSelected;
    for (const [id, spec] of targets) {
      const access = this.access(id);
      if (shells.has(id) || access === 'editable') continue;
      if (access !== 'selected-nodes')
        throw new VirtualGraphWorkspaceError(
          'outside-edit-scope',
          'Start over and grant edit access under Additional graphs.',
        );
      const refactor = this.#scope.allowRestructuring;
      if (
        spec.updates?.some((node) => !selected(node.id as NodeId)) ||
        spec.removeNodes?.some((id) => !selected(id as NodeId)) ||
        (!refactor && (spec.nodes.length || spec.removeNodes?.length)) ||
        [...spec.connections, ...(spec.removeConnections ?? [])].some(([from, , to]) =>
          refactor
            ? !selected(from as NodeId) && !selected(to as NodeId)
            : !selected(from as NodeId) || !selected(to as NodeId),
        )
      )
        throw this.#scopeError();
    }
    return { current, changedGraphIds, helpers, shells, composition: { targets, resolve } };
  }

  #applyHelperChange(decision: HelperGraphDecision, patchId: string, canonicalPatch: string) {
    const scope = this.#scope;
    if (!scope?.helperLimit)
      throw new VirtualGraphWorkspaceError(
        'outside-edit-scope',
        'Enable Allow creating helper graphs in a whole-graph scope.',
      );
    const helpers = new Map(this.#helpers);
    const graphs = { ...this.#draft.graphs };
    let changed: GraphId[] = [];
    if (decision.type === 'create-graphs') {
      changed = this.#allocateHelpers(decision.names, helpers, graphs);
    } else {
      const ids = decision.graphIds as GraphId[];
      if (!ids.length || new Set(ids).size !== ids.length || ids.some((id) => !helpers.has(id)))
        throw new VirtualGraphWorkspaceError(
          'outside-edit-scope',
          'Discard only distinct helper IDs created in this draft.',
        );
      const caller = findHelperReference(this.#draft, new Set(ids));
      if (caller)
        throw new VirtualGraphWorkspaceError(
          'invalid-project',
          'Remove references from ' + caller + ' before discarding the helpers.',
        );
      for (const id of ids) {
        helpers.delete(id);
        delete graphs[id];
        changed.push(id);
      }
    }
    const candidate = { ...this.#draft, graphs };
    canonicalGraphBuilderAuthoringStringify(candidate);
    if (!scope.permits(candidate, helpers))
      throw new VirtualGraphWorkspaceError('outside-edit-scope', 'The helper change would exceed the edit scope.');
    const paths = changed.map((id) => normalizedVirtualDocumentPath(getVirtualGraphDocumentPath(id)));
    const result: FreshGraphBuilderDocumentPatchResult = {
      disposition: 'applied',
      patchId,
      baseRevision: this.#draftRevision,
      draftRevision: this.#draftRevision + 1,
      diagnostics: [],
      delta: {
        graphDeltas: changed.map((id) => ({
          graphId: id,
          graphName: (helpers.get(id) ?? this.#helpers.get(id))!.metadata!.name!,
          graphChange: helpers.has(id) ? 'created' : 'discarded',
          addedNodes: [],
          removedNodes: [],
          updatedNodes: [],
          addedConnections: [],
          removedConnections: [],
        })),
      },
    };
    const accepted = this.#recordPatch(canonicalPatch, result);
    this.#helpers = helpers;
    this.#draft = candidate;
    this.#draftRevision = result.draftRevision;
    this.#projectDelta = undefined;
    changed.forEach((id, i) => {
      const path = paths[i]!;
      if (helpers.has(id)) this.#graphIds.set(path, id);
      else {
        this.#graphIds.delete(path);
        this.#documents.delete(path);
      }
    });
    return accepted;
  }

  #applyEdit(
    input: {
      expectedDraftRevision: number;
      patchId: string;
      patchIdentity: unknown;
    } & (
      | { resolveEdit: () => ResolvedVirtualGraphDocumentEdit }
      | { helpers: HelperGraphDecision }
      | { composition: CompositionEdit }
    ),
  ): GraphBuilderDocumentPatchResult {
    if (
      typeof input.patchId !== 'string' ||
      input.patchId.length === 0 ||
      input.patchId.length > GRAPH_BUILDER_LIMITS.maxIdentifierLength ||
      input.patchId.trim() !== input.patchId
    ) {
      throw new VirtualGraphWorkspaceError(
        'patch-identity-content-mismatch',
        'Virtual graph patch ID must be a bounded, non-empty, trimmed identifier.',
      );
    }
    const canonicalPatch = canonicalGraphBuilderAuthoringStringify(input.patchIdentity);
    const previous = this.#patchLedger.get(input.patchId);
    if (previous) {
      if (previous.canonicalPatch !== canonicalPatch) {
        throw new VirtualGraphWorkspaceError(
          'patch-identity-content-mismatch',
          `Virtual graph patch ID "${input.patchId}" was reused with different content.`,
        );
      }
      const original = cloneDeep(previous.result);
      return parseGraphBuilderDocumentPatchResult({
        disposition: 'replayed',
        patchId: original.patchId,
        baseRevision: original.baseRevision,
        draftRevision: original.draftRevision,
        diagnostics: cloneDeep(original.diagnostics),
        original,
      });
    }

    if (this.#patchLedger.size >= MAX_RETAINED_PATCH_IDENTITIES) {
      throw new VirtualGraphWorkspaceError(
        'invalid-project',
        'Virtual graph patch identity capacity has been exhausted for this bounded workspace.',
      );
    }

    let result: FreshGraphBuilderDocumentPatchResult;
    if (input.expectedDraftRevision !== this.#draftRevision) {
      result = {
        disposition: 'rejected',
        patchId: input.patchId,
        baseRevision: this.#draftRevision,
        draftRevision: this.#draftRevision,
        diagnostics: [
          diagnostic({
            code: 'expected-draft-revision',
            message: 'The document edit was proposed against a stale virtual graph draft revision.',
            expected: input.expectedDraftRevision,
            actual: this.#draftRevision,
            repairHint: 'Read the current virtual document revision and regenerate the edit against that exact text.',
          }),
        ],
      };
      return this.#recordPatch(canonicalPatch, result);
    }

    if ('helpers' in input) {
      try {
        return this.#applyHelperChange(input.helpers, input.patchId, canonicalPatch);
      } catch (cause) {
        const rejected = this.#rejectedPatchResult(input.patchId, cause);
        return this.#recordPatch(canonicalPatch, rejected);
      }
    }

    let document: InternalVirtualGraphDocument | undefined;
    let helpers = this.#helpers;
    let shells = new Map<GraphId, NodeGraph>();
    let composition: GraphComposition | undefined;
    const retiredNodeIds = new Set(this.#retiredNodeIds);
    let current = this.#draft;
    let normalizedCandidate: AuthoringProject;
    let attemptedDelta: GraphBuilderProjectDraftDelta | undefined;
    let normalizedChangedGraphIds: GraphId[];
    let updatedDocuments: InternalVirtualGraphDocument[];
    try {
      let candidate: AuthoringProject;
      let changedGraphIds: GraphId[];
      if ('composition' in input) {
        ({ current, changedGraphIds, helpers, shells, composition } = this.#stageComposition(
          input.composition,
          input.patchId,
        ));
        candidate = cloneDeep(current);
      } else {
        const edit = input.resolveEdit();
        document = edit.document;
        const editedGraph = parseVirtualGraphContents(
          edit.editedContents,
          document.graphId,
          document.path,
          document.secretSlots,
          this.#isSecretLikeKey,
          edit.replacementBase,
        );
        candidate = cloneDeep(current);
        restoreUnchangedRecords(editedGraph, candidate.graphs[document.graphId]!);
        candidate.graphs[document.graphId] = editedGraph;
        changedGraphIds = [document.graphId];
      }
      normalizedCandidate = cloneDeep(
        this.#normalizeCandidate?.({
          composition,
          // Only positioning uses the previous preview. Authorization and
          // validation still compare with the captured original.
          base: cloneDeep(
            this.#previous
              ? { ...this.#previous, graphs: { ...Object.fromEntries(helpers), ...this.#previous.graphs } }
              : this.#validationBase(helpers),
          ),
          candidate,
          changedGraphIds,
          current: cloneDeep(current),
        }) ?? candidate,
      );
      canonicalGraphBuilderAuthoringStringify(normalizedCandidate);
      for (const id of changedGraphIds) {
        if (
          normalizedCandidate.graphs[id]?.nodes.some((node) =>
            retiredNodeIds.has(graphBuilderStringTupleKey(id, node.id)),
          )
        )
          throw new Error('Use a fresh node ID for a replacement. Deleted IDs cannot be reused.');
      }
      const scope = this.#scope;
      if (scope) {
        const id = scope.activeGraphId;
        const edit = composition
          ? { current: current.graphs[id]!, removals: composition.targets.get(id)?.removeConnections ?? [] }
          : { current: current.graphs[id]!, submitted: candidate.graphs[id]! };
        if (!scope.permits(normalizedCandidate, helpers, edit, this.#previous)) throw this.#scopeError();
      }
      attemptedDelta = projectDelta(current, normalizedCandidate, shells);
      normalizedChangedGraphIds = attemptedDelta.graphDeltas.map((change) => change.graphId as GraphId);
      updatedDocuments = normalizedChangedGraphIds.map((id) => {
        const before = current.graphs[id]!;
        const after = normalizedCandidate.graphs[id]!;
        const remaining = new Map(before.nodes.map((node) => [node.id, node.type]));
        for (const node of after.nodes) {
          if (remaining.has(node.id) && remaining.get(node.id) !== node.type)
            throw new Error('Use a fresh node ID for a replacement.');
          remaining.delete(node.id);
        }
        for (const removed of remaining.keys()) retiredNodeIds.add(graphBuilderStringTupleKey(id, removed));
        const updated = this.#serializeDocument(after, id);
        const previous = shells.has(id) ? new Map<string, SecretSlot>() : this.#document(updated.path).secretSlots;
        assertProtectedSettings(previous, updated.secretSlots, remaining);
        return updated;
      });
    } catch (cause) {
      result = this.#rejectedPatchResult(input.patchId, cause);
      return this.#recordPatch(canonicalPatch, result);
    }

    let validation: GraphValidationResult;
    try {
      validation = parseGraphValidationResult(
        this.#validateCandidate({
          base: cloneDeep(this.#validationBase(helpers)),
          candidate: cloneDeep(normalizedCandidate),
          changedGraphIds: normalizedChangedGraphIds,
          helperIds: [...helpers.keys()],
        }),
      );
    } catch (cause) {
      result = this.#rejectedPatchResult(
        input.patchId,
        new VirtualGraphWorkspaceError(
          'invalid-project',
          `Virtual graph candidate validation failed: ${cause instanceof Error ? cause.message : String(cause)}`,
          { cause, path: document?.path },
        ),
        attemptedDelta,
      );
      return this.#recordPatch(canonicalPatch, result);
    }

    if (validation.completeness !== 'complete' || validation.blockingDiagnosticKeys.length > 0) {
      const diagnostics = validation.diagnostics.map((d) =>
        compositionDiagnostic(d, composition?.targets.get(d.graphId as GraphId)),
      );
      if (validation.completeness !== 'complete') {
        diagnostics.push(
          diagnostic({
            code: 'candidate-validation-incomplete',
            graphId: document?.graphId,
            message: 'Virtual graph candidate validation did not complete.',
            repairHint: 'Repair the graph or request the missing host context before applying another edit.',
          }),
        );
      }
      result = {
        disposition: 'rejected',
        patchId: input.patchId,
        baseRevision: this.#draftRevision,
        draftRevision: this.#draftRevision,
        diagnostics: diagnostics.slice(0, GRAPH_BUILDER_LIMITS.maxArrayItems),
        ...(attemptedDelta.graphDeltas.length > 0 ? { attemptedDelta } : {}),
      };
      return this.#recordPatch(canonicalPatch, result);
    }

    if (
      canonicalGraphBuilderAuthoringStringify(this.#draft) ===
      canonicalGraphBuilderAuthoringStringify(normalizedCandidate)
    ) {
      result = {
        disposition: 'no-op',
        patchId: input.patchId,
        baseRevision: this.#draftRevision,
        draftRevision: this.#draftRevision,
        delta: emptyProjectDelta(),
        diagnostics: validation.diagnostics,
      };
      return this.#recordPatch(canonicalPatch, result);
    }

    const previousRevision = this.#draftRevision;
    result = {
      disposition: 'applied',
      patchId: input.patchId,
      baseRevision: previousRevision,
      draftRevision: previousRevision + 1,
      delta: attemptedDelta,
      diagnostics: validation.diagnostics,
    };
    // Finish protocol validation before publishing any part of the new revision.
    const accepted = this.#recordPatch(canonicalPatch, result);
    this.#helpers = helpers;
    for (const id of shells.keys()) this.#graphIds.set(getVirtualGraphDocumentPath(id), id);
    this.#retiredNodeIds = retiredNodeIds;
    this.#draft = normalizedCandidate;
    this.#draftRevision = result.draftRevision;
    this.#projectDelta = undefined;
    for (const updated of updatedDocuments) this.#documents.set(updated.path, updated);
    return accepted;
  }

  #serializeDocument(graph: NodeGraph, graphId: GraphId): InternalVirtualGraphDocument {
    const { contents, secretSlots } = canonicalVirtualGraphContents(graph, this.#isSecretLikeKey);
    const lineOffsets = buildLineOffsets(contents);
    return {
      contents,
      secretSlots,
      graphId,
      lineOffsets,
      path: getVirtualGraphDocumentPath(graphId),
      digest: hashGraphBuilderString(contents),
      ...indexGraphLines(contents, lineOffsets),
    };
  }

  #document(path: string, editing = false): InternalVirtualGraphDocument {
    const graphId = this.#graphIds.get(path);
    if (!graphId)
      throw new VirtualGraphWorkspaceError(
        'unknown-document',
        'Unknown virtual graph document. Use an exact path from the workspace.',
        { path },
      );
    const access = this.access(graphId);
    if (editing && (access === 'read-only' || access === 'interface-only')) {
      throw new VirtualGraphWorkspaceError('outside-edit-scope', 'This graph is read-only for this request.', { path });
    }
    if (access === 'interface-only') {
      throw new VirtualGraphWorkspaceError(
        'outside-read-scope',
        'Reading this graph requires explicit context access.',
        { path },
      );
    }
    const cached = this.#documents.get(path);
    if (cached) return cached;
    const document = this.#serializeDocument(this.#draft.graphs[graphId]!, graphId);
    this.#documents.set(path, document);
    return document;
  }

  #rejectedPatchResult(
    patchId: string,
    cause: unknown,
    attemptedDelta?: GraphBuilderProjectDraftDelta,
  ): FreshGraphBuilderDocumentPatchResult {
    const error =
      cause instanceof VirtualGraphWorkspaceError
        ? cause
        : new VirtualGraphWorkspaceError('invalid-project', cause instanceof Error ? cause.message : String(cause), {
            cause,
          });
    return {
      disposition: 'rejected',
      patchId,
      baseRevision: this.#draftRevision,
      draftRevision: this.#draftRevision,
      diagnostics: [
        diagnostic({
          code: error.code,
          message: error.message,
          repairHint:
            error.code === 'diff-context-mismatch'
              ? 'Read the exact current document lines and regenerate the hunk without fuzzy offsets.'
              : undefined,
        }),
      ],
      ...(attemptedDelta && attemptedDelta.graphDeltas.length > 0 ? { attemptedDelta } : {}),
    };
  }

  #recordPatch(canonicalPatch: string, result: FreshGraphBuilderDocumentPatchResult) {
    const validated = parseGraphBuilderDocumentPatchResult(result);
    const { patchId } = result;
    if (result.disposition !== 'rejected' || this.#rejectedComposition?.patchId !== patchId)
      this.#rejectedComposition = undefined;
    this.#patchLedger.set(patchId, {
      canonicalPatch,
      result: cloneDeep(result),
    });
    return validated;
  }
}

export function createVirtualGraphWorkspace(options: VirtualGraphWorkspaceOptions): VirtualGraphWorkspace {
  return new VirtualGraphWorkspace(options);
}
