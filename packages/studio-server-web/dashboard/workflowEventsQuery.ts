import type { RuleGroupType } from 'react-querybuilder';
import {
  type WorkflowEventField,
  type WorkflowEventQuery,
  type SavedWorkflowEventQuery,
  type ScalarType,
  eventColumnNeedsRunMetadata,
  visitEventRules,
  visitQueryComparisons,
  scalarTypes,
} from '../../studio-server-shared/workflow-events-types';
import {
  decodeEventColumn,
  decodeEventField,
  encodeEventColumn,
  encodeEventField,
  eventFieldType,
} from './workflowEventFields';
import {
  clearEventConditions,
  restoreDistinctHistory,
  restoreEventFilter,
  toDistinctHistory,
  toEventFilter,
} from './workflowEventConditions';
import { type EventPeriod, resolveEventPeriod, periodIdentity } from './workflowEventRanges';

/** Saved definitions require UUIDv4. getRandomValues also works on HTTP LAN dashboards. */
export function newWorkflowEventQueryId(): string {
  if (globalThis.crypto.randomUUID) return globalThis.crypto.randomUUID();
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

export type WorkflowEventQueryDraft = EventPeriod & {
  eventName: string;
  source: string;
  projectId: string;
  mode: 'events' | 'summary';
  metric: 'count' | 'distinct';
  distinct: string;
  valueConditions?: RuleGroupType;
  groups: [string, string];
  filters: RuleGroupType;
};

export function removeWorkflowEventField(draft: WorkflowEventQueryDraft & { columns: string[] }, field: string) {
  return {
    ...draft,
    filters: clearEventConditions(draft.filters, field),
    distinct: draft.distinct === field ? '' : draft.distinct,
    groups: draft.groups.map((value) => (value === field ? '' : value)) as [string, string],
    columns: draft.columns.filter((value) => value !== field),
  };
}

function columnsNeedRunMetadata(columns: string[]) {
  return columns.some((column) => eventColumnNeedsRunMetadata(decodeEventColumn(column)));
}

// The Events query and its editable analytics copy must apply exactly the same scope.
export function scopedEventConditions(draft: WorkflowEventQueryDraft): RuleGroupType {
  const { filters } = draft;
  if (!draft.projectId && !draft.source) return filters;
  const extra: RuleGroupType['rules'] = [];
  for (const name of ['projectId', 'source'] as const)
    if (draft[name])
      extra.push({ field: encodeEventField({ kind: 'metadata', name }), operator: '=', value: draft[name] });
  if (filters.combinator === 'and' || (filters.combinator === 'or' && !filters.rules.length))
    return { ...filters, combinator: 'and', rules: [...filters.rules, ...extra] };
  return { combinator: 'and', rules: [filters, ...extra] };
}

/** The same projection drives submission and stale-result detection. */
export function buildWorkflowEventQuery(
  draft: WorkflowEventQueryDraft & { columns?: string[] },
  types: ReadonlyMap<string, string>,
): WorkflowEventQuery {
  const range = resolveEventPeriod(draft);
  const filter = toEventFilter(scopedEventConditions(draft), types);
  const distinct = draft.mode === 'summary' && draft.metric === 'distinct';
  if (distinct && !draft.distinct) throw new Error('Select a distinct field.');
  const distinctField = distinct ? decodeEventField(draft.distinct) : undefined;
  const history = distinctField
    ? toDistinctHistory(draft.valueConditions, distinctField, types.get(draft.distinct))
    : undefined;
  return {
    ...(draft.mode === 'events' && draft.columns && columnsNeedRunMetadata(draft.columns)
      ? { includeRunMetadata: true }
      : {}),
    ...range,
    mode: draft.mode,
    ...(draft.timeBucket && { timeBucket: draft.timeBucket }),
    ...(draft.eventName ? { eventName: draft.eventName } : {}),
    ...(filter ? { filter } : {}),
    ...(draft.mode === 'summary'
      ? {
          metric: draft.metric,
          ...(distinctField && { distinctField }),
          ...(history && { distinctHistory: history }),
          groupBy: draft.groups.filter(Boolean).map(decodeEventField),
        }
      : {}),
  };
}

export function workflowEventQueryIdentity(query: WorkflowEventQuery, draft?: EventPeriod): string {
  return JSON.stringify({
    ...periodIdentity(query, draft),
    cursor: undefined,
    limit: undefined,
    outcomeView: undefined,
    includeRunMetadata: undefined,
  });
}

export function captureWorkflowEventQuery(
  draft: WorkflowEventQueryDraft & { columns: string[] },
  types: ReadonlyMap<string, string>,
  customFields: readonly WorkflowEventField[],
): SavedWorkflowEventQuery['definition'] {
  const {
    includeRunMetadata: _projection,
    outcomeView: _view,
    ...query
  } = buildWorkflowEventQuery({ ...draft, source: '', projectId: '' }, types);
  const columns = draft.columns.map(decodeEventColumn);
  const savedFields = new Map<string, WorkflowEventField>();
  const remember = (field: WorkflowEventField) => savedFields.set(encodeEventField(field), field);
  visitEventRules(query.filter, ({ field }) => remember(field));
  query.groupBy?.forEach(remember);
  if (query.distinctField) remember(query.distinctField);
  columns.forEach((column) => {
    if (typeof column !== 'string') remember(column);
  });
  customFields.forEach(remember);
  return {
    query,
    source: draft.source,
    projectId: draft.projectId,
    columns,
    fieldTypes: [...savedFields].map(([key, field]) => ({
      field,
      type: eventFieldType(field, types.get(key)),
    })),
  };
}

export function restoreWorkflowEventDraft({
  query,
  source,
  projectId,
}: Pick<SavedWorkflowEventQuery['definition'], 'query' | 'source' | 'projectId'>): WorkflowEventQueryDraft {
  return {
    from: query.from,
    to: query.to,
    ...(query.timeBucket && { timeBucket: query.timeBucket }),
    eventName: query.eventName ?? '',
    source,
    projectId,
    mode: query.mode,
    metric: query.metric ?? 'count',
    distinct: query.distinctField ? encodeEventField(query.distinctField) : '',
    ...(query.distinctHistory && { valueConditions: restoreDistinctHistory(query.distinctHistory) }),
    groups: [
      query.groupBy?.[0] ? encodeEventField(query.groupBy[0]) : '',
      query.groupBy?.[1] ? encodeEventField(query.groupBy[1]) : '',
    ],
    filters: restoreEventFilter(query.filter, encodeEventField),
  };
}

export function restoreWorkflowEventQuery(definition: SavedWorkflowEventQuery['definition']) {
  const draft = {
    ...restoreWorkflowEventDraft(definition),
    columns: definition.columns.map(encodeEventColumn),
  };
  const types = new Map<string, ScalarType>();
  for (const { field, type } of definition.fieldTypes) {
    if (!scalarTypes.includes(type)) throw new Error('Invalid saved field type.');
    const key = encodeEventField(field);
    if (types.has(key)) throw new Error('Duplicate saved field.');
    types.set(key, type);
  }
  // An omitted data type means string on the server. Pin it before discovery can reinterpret IDs such as "001".
  visitQueryComparisons(definition.query, ({ field, value }) => {
    if (field.kind !== 'data' || value === undefined) return;
    const key = encodeEventField(field);
    if (!types.has(key)) types.set(key, 'string');
  });
  const fields = Array.from(types, ([key, type]) => ({ field: decodeEventField(key), type }));
  if (new Set(draft.columns).size !== draft.columns.length) throw new Error('Duplicate saved column.');
  draft.columns.forEach(decodeEventColumn);
  buildWorkflowEventQuery(draft, types);
  return { draft, fields };
}
