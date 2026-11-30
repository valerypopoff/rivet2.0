import type { ChartNode, GraphId, NodeGraph, NodeId } from '@valerypopoff/rivet2-core';

export const NODE_LIBRARY_GRAPH_SEARCH_ID = '__node-library__' as GraphId;

const MAX_SERIALIZED_CHARS = 12_000;
const MAX_SERIALIZED_DEPTH = 5;
const MAX_CONTAINER_ENTRIES = 50;
const CONTENT_SNIPPET_CONTEXT_CHARS = 90;
const MAX_CONTENT_SNIPPETS = 5;
const MAX_CONTENT_SNIPPET_CHARS = 300;

export type GraphSearchItem = {
  kind: 'graph' | 'node';
  nodeId?: NodeId;
  graphId: GraphId;
  graphName: string;
  title: string;
  nodeType: string;
  joinedData: string;
  fields: GraphSearchField[];
};

export type GraphSearchNodeMetadata = {
  nodeTypeLabel?: string;
  searchableContentKeys?: readonly string[];
  additionalContent?: string;
};

type SearchableEditorDefinition = {
  type: string;
  dataKey?: string;
  includeInGraphSearch?: boolean;
  editors?: SearchableEditorDefinition[];
};

export type GraphSearchMatchLocation =
  | 'graph name'
  | 'node name'
  | 'node id'
  | 'node description'
  | 'node type'
  | 'node content';

type GraphSearchField = {
  location: GraphSearchMatchLocation;
  normalizedText: string;
};

export type GraphSearchGraphMatch = {
  kind: 'graph';
  graphId: GraphId;
  graphName: string;
  locations: GraphSearchMatchLocation[];
  contentSnippets: string[];
  occurrenceCount: number;
};

export type GraphSearchNodeMatch = {
  kind: 'node';
  nodeId: NodeId;
  graphId: GraphId;
  graphName: string;
  nodeTitle: string;
  nodeType: string;
  locations: GraphSearchMatchLocation[];
  contentSnippets: string[];
  occurrenceCount: number;
};

export type GraphSearchMatch = GraphSearchGraphMatch | GraphSearchNodeMatch;

export type GraphSearchResult = {
  matches: GraphSearchMatch[];
  fallbackToTerms: boolean;
};

export type GraphSearchStats = {
  occurrenceCount: number;
  graphCount: number;
};

export type GroupedGraphSearchMatches = {
  key: string;
  graphId: GraphId;
  graphName: string;
  matches: Array<{
    match: GraphSearchNodeMatch;
    index: number;
  }>;
};

export function buildProjectGraphSearchItems(
  graphs: Record<GraphId, NodeGraph>,
  getNodeMetadata: (node: ChartNode, graphId: GraphId) => string | undefined | GraphSearchNodeMetadata,
): GraphSearchItem[] {
  return getUniqueGraphEntriesById(graphs).flatMap(({ graph, graphId }) =>
    buildGraphSearchItems(graph, getNodeMetadata, graphId),
  );
}

export function buildGraphSearchItems(
  graph: NodeGraph,
  getNodeMetadata: (node: ChartNode, graphId: GraphId) => string | undefined | GraphSearchNodeMetadata,
  fallbackGraphId?: GraphId,
): GraphSearchItem[] {
  const graphId = graph.metadata?.id ?? fallbackGraphId ?? ('' as GraphId);
  const graphName = graph.metadata?.name?.trim() || 'Unknown Graph';
  const normalizedGraphName = normalizeSearchText(graphName);

  const graphItem: GraphSearchItem = {
    kind: 'graph',
    graphId,
    graphName,
    title: graphName,
    nodeType: '',
    joinedData: '',
    fields: [
      {
        location: 'graph name',
        normalizedText: normalizedGraphName,
      },
    ],
  };

  const nodeItems = graph.nodes.map((node) => {
    const metadata = normalizeGraphSearchNodeMetadata(getNodeMetadata(node, graphId));
    const joinedData = [
      serializeSearchableContentFields(node.data, metadata.searchableContentKeys),
      metadata.additionalContent ? serializeGraphSearchValue(metadata.additionalContent) : undefined,
    ]
      .filter(Boolean)
      .join('\n\n');
    const title = node.title ?? '';
    const description = node.description ?? '';
    const nodeType = metadata.nodeTypeLabel ?? node.type;

    const fields: GraphSearchField[] = [
      {
        location: 'node name',
        normalizedText: normalizeSearchText(title),
      },
      {
        location: 'node id',
        normalizedText: normalizeSearchText(node.id),
      },
      {
        location: 'node description',
        normalizedText: normalizeSearchText(description),
      },
      {
        location: 'node type',
        normalizedText: normalizeSearchText(nodeType),
      },
      {
        location: 'node content',
        normalizedText: normalizeSearchText(joinedData),
      },
    ];

    return {
      kind: 'node' as const,
      nodeId: node.id,
      graphId,
      graphName,
      title,
      nodeType,
      joinedData,
      fields,
    };
  });

  return [graphItem, ...nodeItems];
}

export function searchGraphNodes(items: readonly GraphSearchItem[], query: string): GraphSearchMatch[] {
  return searchGraphNodesWithMode(items, query).matches;
}

export function searchGraphNodesWithMode(items: readonly GraphSearchItem[], query: string): GraphSearchResult {
  const wholeQuery = normalizeSearchText(query).trim();
  const queryTerms = wholeQuery.split(/\s+/).filter(Boolean);

  if (queryTerms.length === 0) {
    return { matches: [], fallbackToTerms: false };
  }

  const exactMatches = findGraphSearchMatches(
    items,
    [wholeQuery],
    (item) => item.fields.some((field) => doesSearchFieldMatch(field, wholeQuery)),
    getFieldTermsForSnippets,
  );

  if (exactMatches.length > 0) {
    return { matches: exactMatches, fallbackToTerms: false };
  }

  return {
    matches: findGraphSearchMatches(
      items,
      queryTerms,
      (item) => queryTerms.every((term) => item.fields.some((field) => doesSearchFieldMatch(field, term))),
      getFieldTermsForSnippets,
    ),
    fallbackToTerms: queryTerms.length > 1,
  };
}

export function groupGraphSearchMatches(matches: readonly GraphSearchMatch[]): GroupedGraphSearchMatches[] {
  const groups: GroupedGraphSearchMatches[] = [];
  const groupIndexes = new Map<string, number>();

  matches.forEach((match, index) => {
    const key = match.graphId;
    let groupIndex = groupIndexes.get(key);

    if (groupIndex == null) {
      groupIndex = groups.length;
      groupIndexes.set(key, groupIndex);
      groups.push({
        key,
        graphId: match.graphId,
        graphName: match.graphName,
        matches: [],
      });
    }

    const group = groups[groupIndex]!;

    if (match.kind === 'node') {
      group.matches.push({ match, index });
    }
  });

  return groups;
}

export function getGraphSearchStats(matches: readonly GraphSearchMatch[]): GraphSearchStats {
  const graphIds = new Set<GraphId>();
  let occurrenceCount = 0;

  for (const match of matches) {
    graphIds.add(match.graphId);
    occurrenceCount += match.occurrenceCount;
  }

  return {
    occurrenceCount,
    graphCount: graphIds.size,
  };
}

export function formatGraphSearchStats(stats: GraphSearchStats): string {
  const occurrenceLabel = stats.occurrenceCount === 1 ? 'occurrence' : 'occurrences';
  const graphLabel = stats.graphCount === 1 ? 'graph' : 'graphs';

  return `${stats.occurrenceCount.toLocaleString()} ${occurrenceLabel} in ${stats.graphCount.toLocaleString()} ${graphLabel}`;
}

export function isNodeGraphSearchMatch(match: GraphSearchMatch): match is GraphSearchNodeMatch {
  return match.kind === 'node';
}

export function serializeGraphSearchValue(value: unknown): string {
  // Text editor contents must remain fully searchable; only structured previews are truncated.
  if (typeof value === 'string') return value;

  const seen = new WeakSet<object>();

  const serialized = serializeValue(value, {
    depth: 0,
    seen,
  });

  return serialized.length > MAX_SERIALIZED_CHARS
    ? `${serialized.slice(0, MAX_SERIALIZED_CHARS).trimEnd()} ...`
    : serialized;
}

export function serializeSearchableContentFields(
  value: unknown,
  searchableContentKeys: readonly string[] | undefined,
): string {
  if (!value || typeof value !== 'object' || !searchableContentKeys || searchableContentKeys.length === 0) {
    return '';
  }

  const contentParts: string[] = [];
  const valueRecord = value as Record<string, unknown>;

  for (const key of searchableContentKeys) {
    if (!Object.prototype.hasOwnProperty.call(valueRecord, key)) {
      continue;
    }

    const serializedValue = serializeGraphSearchValue(valueRecord[key]).trim();

    if (serializedValue.length > 0) {
      contentParts.push(serializedValue);
    }
  }

  return contentParts.join('\n\n');
}

export function getSynchronousSearchableEditorDataKeys(loadEditors: () => unknown): string[] {
  let editors: unknown;

  try {
    editors = loadEditors();
  } catch {
    return [];
  }

  if (isPromiseLike(editors)) {
    // Graph search only indexes synchronous editor metadata; async editor loaders need the inspector UI context.
    void Promise.resolve(editors).catch(() => undefined);
    return [];
  }

  return Array.isArray(editors) ? getSearchableEditorDataKeys(editors as SearchableEditorDefinition[]) : [];
}

export function getGraphSearchContentSnippets(
  content: string,
  queryTerms: readonly string[],
  normalizedContent = normalizeSearchText(content),
): string[] {
  const terms = queryTerms.map((term) => normalizeSearchText(term)).filter(Boolean);

  if (terms.length === 0 || content.length === 0) {
    return [];
  }

  const matches = terms.map((term) => ({ term, index: normalizedContent.indexOf(term) }));
  const ranges: Array<{ start: number; end: number }> = [];
  // Merge matches in source order without allocating a range for every occurrence.
  while (true) {
    let next: (typeof matches)[number] | undefined;
    for (const match of matches) {
      if (match.index >= 0 && (!next || match.index < next.index)) next = match;
    }
    if (!next) break;

    const start = Math.max(0, next.index - CONTENT_SNIPPET_CONTEXT_CHARS);
    const end = Math.min(
      normalizedContent.length,
      next.index + next.term.length + CONTENT_SNIPPET_CONTEXT_CHARS,
      start + MAX_CONTENT_SNIPPET_CHARS,
    );
    const previous = ranges[ranges.length - 1];
    if (previous && start <= previous.end && end - previous.start <= MAX_CONTENT_SNIPPET_CHARS) {
      previous.end = Math.max(previous.end, end);
    } else {
      if (ranges.length === MAX_CONTENT_SNIPPETS) break;
      ranges.push({ start, end });
    }
    next.index = normalizedContent.indexOf(next.term, next.index + next.term.length);
  }

  return mapNormalizedSearchRanges(content, normalizedContent, ranges).map((range) =>
    formatContentSnippet(content, range),
  );
}

/** Lowercasing can expand characters (for example İ), so its offsets may differ from the source. */
export function mapNormalizedSearchRanges(
  text: string,
  normalizedText: string,
  ranges: Array<{ start: number; end: number }>,
): Array<{ start: number; end: number }> {
  if (text.length === normalizedText.length) return ranges;

  const boundaries = [...new Set(ranges.flatMap((range) => [range.start, range.end]))].sort((a, b) => a - b);
  const offsets = new Map<number, { start: number; end: number }>();
  let sourceOffset = 0;
  let normalizedOffset = 0;
  // Walk only as far as the requested ranges, without retaining a per-character index.
  for (const boundary of boundaries) {
    while (sourceOffset < text.length) {
      const character = String.fromCodePoint(text.codePointAt(sourceOffset)!);
      const nextOffset = normalizedOffset + character.toLowerCase().length;
      if (nextOffset > boundary) break;
      sourceOffset += character.length;
      normalizedOffset = nextOffset;
    }
    const insideCharacter = boundary > normalizedOffset && sourceOffset < text.length;
    offsets.set(boundary, {
      start: sourceOffset,
      end: sourceOffset + (insideCharacter ? String.fromCodePoint(text.codePointAt(sourceOffset)!).length : 0),
    });
  }
  return ranges.map((range) => ({ start: offsets.get(range.start)!.start, end: offsets.get(range.end)!.end }));
}

export function clampGraphSearchSelectedIndex(selectedIndex: number, matchCount: number): number {
  if (matchCount <= 0) {
    return 0;
  }

  return Math.min(Math.max(selectedIndex, 0), matchCount - 1);
}

function serializeValue(
  value: unknown,
  state: {
    depth: number;
    seen: WeakSet<object>;
  },
): string {
  if (value == null) {
    return String(value);
  }

  if (typeof value === 'string') {
    return value.length > MAX_SERIALIZED_CHARS ? `${value.slice(0, MAX_SERIALIZED_CHARS).trimEnd()} ...` : value;
  }

  const valueType = typeof value;

  if (valueType === 'number' || valueType === 'boolean' || valueType === 'bigint') {
    return String(value);
  }

  if (valueType === 'symbol') {
    return String(value);
  }

  if (valueType === 'function') {
    const functionName = (value as { name?: string }).name;
    return `[Function ${functionName || 'anonymous'}]`;
  }

  if (state.depth >= MAX_SERIALIZED_DEPTH) {
    return '[MaxDepth]';
  }

  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString();
  }

  if (value instanceof RegExp) {
    return value.toString();
  }

  if (typeof value === 'object') {
    if (state.seen.has(value)) {
      return '[Circular]';
    }

    state.seen.add(value);

    try {
      if (Array.isArray(value)) {
        let items: string[];

        try {
          items = value
            .slice(0, MAX_CONTAINER_ENTRIES)
            .map((item) => serializeValue(item, { depth: state.depth + 1, seen: state.seen }));
        } catch {
          return '[Unserializable Array]';
        }

        if (value.length > MAX_CONTAINER_ENTRIES) {
          items.push('...');
        }

        return `[${items.join(' ')}]`;
      }

      let entries: [string, unknown][];
      let entryCount: number;

      try {
        const allEntries = Object.entries(value);
        entries = allEntries.slice(0, MAX_CONTAINER_ENTRIES);
        entryCount = allEntries.length;
      } catch {
        return '[Unserializable Object]';
      }

      const parts = entries.map(([key, entryValue]) => {
        const serializedEntryValue = serializeValue(entryValue, { depth: state.depth + 1, seen: state.seen });
        return `${key} ${serializedEntryValue}`;
      });

      if (entryCount > MAX_CONTAINER_ENTRIES) {
        parts.push('...');
      }

      return `{${parts.join(' ')}}`;
    } finally {
      state.seen.delete(value);
    }
  }

  return '';
}

function normalizeSearchText(text: string): string {
  return text.toLowerCase();
}

function normalizeGraphSearchNodeMetadata(metadata: string | undefined | GraphSearchNodeMetadata): {
  nodeTypeLabel: string | undefined;
  searchableContentKeys: readonly string[];
  additionalContent?: string;
} {
  if (typeof metadata === 'string' || metadata == null) {
    return {
      nodeTypeLabel: metadata,
      searchableContentKeys: [],
    };
  }

  return {
    nodeTypeLabel: metadata.nodeTypeLabel,
    searchableContentKeys: metadata.searchableContentKeys ?? [],
    additionalContent: metadata.additionalContent,
  };
}

function getSearchableEditorDataKeys(editors: readonly SearchableEditorDefinition[]): string[] {
  const dataKeys = new Set<string>();

  for (const editor of editors) {
    if ((editor.type === 'code' || editor.includeInGraphSearch) && typeof editor.dataKey === 'string') {
      dataKeys.add(editor.dataKey);
    }

    if (Array.isArray(editor.editors)) {
      getSearchableEditorDataKeys(editor.editors).forEach((dataKey) => dataKeys.add(dataKey));
    }
  }

  return [...dataKeys];
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    value != null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

function getMatchLocations(item: GraphSearchItem, queryTerms: readonly string[]): GraphSearchMatchLocation[] {
  const locations: GraphSearchMatchLocation[] = [];

  for (const field of item.fields) {
    if (queryTerms.some((term) => doesSearchFieldMatch(field, term)) && !locations.includes(field.location)) {
      locations.push(field.location);
    }
  }

  return locations.length > 0 ? locations : ['node content'];
}

function findGraphSearchMatches(
  items: readonly GraphSearchItem[],
  queryTerms: readonly string[],
  predicate: (item: GraphSearchItem) => boolean,
  getSnippetTerms: (item: GraphSearchItem, queryTerms: readonly string[]) => string[],
): GraphSearchMatch[] {
  return items.filter(predicate).map((item): GraphSearchMatch => {
    if (item.kind === 'graph') {
      return {
        kind: 'graph',
        graphId: item.graphId,
        graphName: item.graphName,
        locations: ['graph name'],
        contentSnippets: [],
        occurrenceCount: countSearchItemOccurrences(item, queryTerms),
      };
    }

    return {
      kind: 'node',
      nodeId: item.nodeId!,
      graphId: item.graphId,
      graphName: item.graphName,
      nodeTitle: item.title.trim() || item.nodeType,
      nodeType: item.nodeType,
      locations: getMatchLocations(item, queryTerms),
      contentSnippets: getGraphSearchContentSnippets(
        item.joinedData,
        getSnippetTerms(item, queryTerms),
        item.fields.find((field) => field.location === 'node content')?.normalizedText,
      ),
      occurrenceCount: countSearchItemOccurrences(item, queryTerms),
    };
  });
}

function getFieldTermsForSnippets(item: GraphSearchItem, queryTerms: readonly string[]): string[] {
  const contentField = item.fields.find((field) => field.location === 'node content');

  if (!contentField) {
    return [];
  }

  return queryTerms.every((term) => doesSearchFieldMatch(contentField, term)) ? [...queryTerms] : [];
}

function doesSearchFieldMatch(field: GraphSearchField, term: string): boolean {
  return term.length > 0 && field.normalizedText.includes(term);
}

function countSearchItemOccurrences(item: GraphSearchItem, queryTerms: readonly string[]): number {
  let occurrenceCount = 0;

  for (const field of item.fields) {
    for (const term of queryTerms) {
      occurrenceCount += countSearchFieldOccurrences(field, term);
    }
  }

  return occurrenceCount;
}

function countSearchFieldOccurrences(field: GraphSearchField, term: string): number {
  if (term.length === 0) {
    return 0;
  }

  let occurrenceCount = 0;
  let startIndex = 0;

  while (startIndex < field.normalizedText.length) {
    const matchIndex = field.normalizedText.indexOf(term, startIndex);

    if (matchIndex === -1) {
      break;
    }

    occurrenceCount += 1;
    startIndex = matchIndex + Math.max(term.length, 1);
  }

  return occurrenceCount;
}

function formatContentSnippet(content: string, range: { start: number; end: number }): string {
  const prefix = range.start > 0 ? '...' : '';
  const suffix = range.end < content.length ? '...' : '';
  return `${prefix}${content.slice(range.start, range.end).trim()}${suffix}`;
}

export function getUniqueGraphEntriesById(
  graphs: Record<GraphId, NodeGraph>,
): Array<{ graphId: GraphId; graph: NodeGraph }> {
  const uniqueGraphs = new Map<GraphId, NodeGraph>();

  Object.entries(graphs).forEach(([recordKey, graph]) => {
    uniqueGraphs.set(graph.metadata?.id ?? (recordKey as GraphId), graph);
  });

  return Array.from(uniqueGraphs.entries()).map(([graphId, graph]) => ({ graphId, graph }));
}
