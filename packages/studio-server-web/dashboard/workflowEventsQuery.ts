import type { RuleGroupType, RuleType } from 'react-querybuilder';
import type {
  WorkflowEventField,
  WorkflowEventFilter,
  WorkflowEventRule,
  WorkflowEventQuery,
  SavedWorkflowEventQuery,
  WorkflowEventColumn,
} from '../../studio-server-shared/workflow-events-types';
import {
  WORKFLOW_EVENT_DEFAULT_COLUMNS,
  WORKFLOW_EVENT_METADATA_FIELDS,
  isWorkflowEventRunField,
} from '../../studio-server-shared/workflow-events-types';

export const encodeEventField = (field: WorkflowEventField) => JSON.stringify(field);
export const encodeEventColumn = (column: WorkflowEventColumn) =>
  typeof column === 'string' ? column : encodeEventField(column);
export const decodeEventColumn = (column: string): WorkflowEventColumn =>
  WORKFLOW_EVENT_DEFAULT_COLUMNS.some((name) => name === column)
    ? (column as (typeof WORKFLOW_EVENT_DEFAULT_COLUMNS)[number])
    : decodeEventField(column);

export function initialWorkflowEventRange(now = Date.now()) {
  const localInput = (time: number) =>
    new Date(time - new Date(time).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  return {
    // Leave at least a minute within the minimum one-day retention window.
    // Rounding down a full day makes even the first request out of range.
    from: localInput(Math.ceil((now - 86400000 + 60000) / 60000) * 60000),
    to: localInput(Math.ceil(now / 60000) * 60000),
  };
}

export function decodeEventField(value: string): WorkflowEventField {
  const field = JSON.parse(value) as WorkflowEventField;
  if (
    !field ||
    (field.kind === 'metadata'
      ? !WORKFLOW_EVENT_METADATA_FIELDS.includes(field.name)
      : field.kind !== 'data' ||
        !Array.isArray(field.path) ||
        !field.path.length ||
        field.path.length > 8 ||
        field.path.some(
          (segment) => typeof segment !== 'string' || !segment || segment.length > 256 || segment.includes('\0'),
        ))
  )
    throw new Error('Select a valid field.');
  return field;
}
const operators: Record<string, WorkflowEventRule['operator']> = {
  '=': 'eq',
  '!=': 'neq',
  '>': 'gt',
  '>=': 'gte',
  '<': 'lt',
  '<=': 'lte',
  in: 'in',
  notIn: 'notIn',
  contains: 'contains',
  beginsWith: 'startsWith',
  endsWith: 'endsWith',
  missing: 'missing',
  exists: 'exists',
  null: 'isNull',
  notNull: 'notNull',
};
export function toEventFilter(
  group: RuleGroupType,
  fieldTypes: ReadonlyMap<string, string>,
): WorkflowEventFilter | undefined {
  if (!['and', 'or'].includes(group.combinator) || group.not) throw new Error('Unsupported filter group.');
  if (!group.rules.length) return undefined;
  return {
    combinator: group.combinator as 'and' | 'or',
    rules: group.rules.map((item) => {
      if ('rules' in item) {
        const nested = toEventFilter(item as RuleGroupType, fieldTypes);
        if (!nested) throw new Error('Remove empty filter groups.');
        return nested;
      }
      const rule = item as RuleType;
      const operator = operators[rule.operator];
      if (!operator || rule.field === '~' || (rule.valueSource && rule.valueSource !== 'value'))
        throw new Error('Complete or remove the unfinished filter.');
      const field = decodeEventField(rule.field);
      const type = fieldTypes.get(rule.field) ?? 'string';
      if (
        !['missing', 'exists', 'isNull', 'notNull'].includes(operator) &&
        (rule.value === null || rule.value === undefined)
      )
        throw new Error('Enter a filter value.');
      const parse = (v: unknown) => {
        if (v === undefined || v === null) throw new Error('Enter a filter value.');
        if (type === 'number') {
          if (typeof v !== 'number' && typeof v !== 'string') throw new Error('Enter a valid number.');
          const n = Number(v);
          if (String(v).trim() === '' || !Number.isFinite(n) || (Number.isInteger(n) && !Number.isSafeInteger(n)))
            throw new Error('Enter a valid number; large integer IDs must be strings.');
          return n;
        }
        if (type === 'boolean') {
          if (!['true', 'false'].includes(String(v))) throw new Error('Enter true or false.');
          return String(v) === 'true';
        }
        return String(v ?? '');
      };
      return {
        field,
        operator,
        ...(['missing', 'exists', 'isNull', 'notNull'].includes(operator)
          ? {}
          : {
              value: ['in', 'notIn'].includes(operator)
                ? (Array.isArray(rule.value) ? rule.value : String(rule.value).split(',')).map(parse)
                : parse(rule.value),
            }),
      } as WorkflowEventFilter;
    }),
  };
}

export type WorkflowEventQueryDraft = {
  from: string;
  to: string;
  eventName: string;
  source: string;
  projectId: string;
  mode: 'events' | 'summary';
  metric: 'count' | 'distinct';
  distinct: string;
  groups: [string, string];
  filters: RuleGroupType;
};

export function removeWorkflowEventField(draft: WorkflowEventQueryDraft & { columns: string[] }, field: string) {
  const clearConditions = (group: RuleGroupType): RuleGroupType => ({
    ...group,
    rules: group.rules.map((rule) =>
      'rules' in rule ? clearConditions(rule as RuleGroupType) : rule.field === field ? { ...rule, field: '~' } : rule,
    ),
  });
  return {
    ...draft,
    filters: clearConditions(draft.filters),
    distinct: draft.distinct === field ? '' : draft.distinct,
    groups: draft.groups.map((value) => (value === field ? '' : value)) as [string, string],
    columns: draft.columns.filter((value) => value !== field),
  };
}

/** The same projection drives submission and stale-result detection. */
export function buildWorkflowEventQuery(
  draft: WorkflowEventQueryDraft & { columns?: string[] },
  types: ReadonlyMap<string, string>,
): WorkflowEventQuery {
  const start = Date.parse(draft.from),
    end = Date.parse(draft.to);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) throw new Error('Choose a valid date range.');
  const visual = toEventFilter(draft.filters, types);
  const extra: WorkflowEventFilter[] = [];
  for (const [name, value] of [
    ['projectId', draft.projectId],
    ['source', draft.source],
  ] as const)
    if (value) extra.push({ field: { kind: 'metadata', name }, operator: 'eq', value });
  const filter: WorkflowEventFilter | undefined = !extra.length
    ? visual
    : {
        combinator: 'and',
        rules: [
          ...(visual ? ('rules' in visual && visual.combinator === 'and' ? visual.rules : [visual]) : []),
          ...extra,
        ],
      };
  return {
    ...(draft.mode === 'events' &&
    draft.columns?.some((column) => {
      const field = decodeEventColumn(column);
      return typeof field !== 'string' && isWorkflowEventRunField(field);
    })
      ? { includeRunMetadata: true }
      : {}),
    from: new Date(start).toISOString(),
    to: new Date(end).toISOString(),
    mode: draft.mode,
    ...(draft.eventName ? { eventName: draft.eventName } : {}),
    ...(filter ? { filter } : {}),
    ...(draft.mode === 'summary'
      ? {
          metric: draft.metric,
          ...(draft.metric === 'distinct' ? { distinctField: decodeEventField(draft.distinct) } : {}),
          groupBy: draft.groups.filter(Boolean).map(decodeEventField),
        }
      : {}),
  };
}

export function workflowEventQueryIdentity(query: WorkflowEventQuery): string {
  return JSON.stringify({
    ...query,
    cursor: undefined,
    limit: undefined,
    outcomeView: undefined,
    includeRunMetadata: undefined,
  });
}

export function captureWorkflowEventQuery(
  draft: WorkflowEventQueryDraft & { columns: string[] },
  types: ReadonlyMap<string, string>,
): SavedWorkflowEventQuery['definition'] {
  const {
    includeRunMetadata: _projection,
    outcomeView: _view,
    ...query
  } = buildWorkflowEventQuery({ ...draft, source: '', projectId: '' }, types);
  const columns = draft.columns.map(decodeEventColumn);
  const used = new Map<string, WorkflowEventField>();
  const remember = (field: WorkflowEventField) => used.set(encodeEventField(field), field);
  const walk = (filter: WorkflowEventFilter) => {
    if ('rules' in filter) filter.rules.forEach(walk);
    else remember(filter.field);
  };
  if (query.filter) walk(query.filter);
  query.groupBy?.forEach(remember);
  if (query.distinctField) remember(query.distinctField);
  columns.forEach((column) => {
    if (typeof column !== 'string') remember(column);
  });
  return {
    query,
    source: draft.source,
    projectId: draft.projectId,
    columns,
    fieldTypes: [...used].map(([key, field]) => ({
      field,
      type: types.get(key) === 'number' ? 'number' : types.get(key) === 'boolean' ? 'boolean' : 'string',
    })),
  };
}

export function restoreWorkflowEventQuery(definition: SavedWorkflowEventQuery['definition']) {
  const { query } = definition;
  const local = (value: string) => {
    const date = new Date(value);
    return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 19);
  };
  const restoreFilter = (filter: WorkflowEventFilter): RuleType | RuleGroupType => {
    if ('rules' in filter) return { combinator: filter.combinator, rules: filter.rules.map(restoreFilter) };
    const operator = Object.entries(operators).find(([, value]) => value === filter.operator)?.[0];
    if (!operator) throw new Error('Unsupported saved query operator.');
    return { field: encodeEventField(filter.field), operator, value: filter.value ?? '' };
  };
  const restored = query.filter ? restoreFilter(query.filter) : undefined;
  const draft: WorkflowEventQueryDraft & { columns: string[] } = {
    from: local(query.from),
    to: local(query.to),
    eventName: query.eventName ?? '',
    source: definition.source,
    projectId: definition.projectId,
    mode: query.mode,
    metric: query.metric ?? 'count',
    distinct: query.distinctField ? encodeEventField(query.distinctField) : '',
    groups: [
      query.groupBy?.[0] ? encodeEventField(query.groupBy[0]) : '',
      query.groupBy?.[1] ? encodeEventField(query.groupBy[1]) : '',
    ],
    filters: restored && 'rules' in restored ? restored : { combinator: 'and', rules: restored ? [restored] : [] },
    columns: definition.columns.map(encodeEventColumn),
  };
  const fields = definition.fieldTypes.map(({ field, type }) => ({ field, types: [type] }));
  // Validate restored controls before replacing the current draft.
  const types = new Map(fields.map(({ field, types }) => [encodeEventField(field), types[0]!]));
  buildWorkflowEventQuery(draft, types);
  return { draft, fields };
}
