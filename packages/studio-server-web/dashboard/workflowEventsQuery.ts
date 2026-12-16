import type { ScalarType, TypedField } from '../../studio-server-shared/workflow-events-analytics';
import type { CombineConditions } from '../../studio-server-shared/workflow-events-combine';
import type { RuleGroupType, RuleType } from 'react-querybuilder';
import type {
  EventLookback,
  EventTimeBucket,
  WorkflowEventField,
  WorkflowEventFilter,
  WorkflowEventRule,
  WorkflowEventQuery,
  SavedWorkflowEventQuery,
  WorkflowEventColumn,
} from '../../studio-server-shared/workflow-events-types';
import {
  WORKFLOW_EVENT_DEFAULT_COLUMNS,
  eventLookbackStart,
  WORKFLOW_EVENT_METADATA_FIELDS,
  WORKFLOW_EVENT_RUN_FIELD_LABELS,
  isWorkflowEventRunField,
  isWorkflowEventRange,
  isWorkflowEventPathSegment,
} from '../../studio-server-shared/workflow-events-types';

export const encodeEventField = (field: WorkflowEventField) => JSON.stringify(field);
export const encodeEventColumn = (column: WorkflowEventColumn) =>
  typeof column === 'string' ? column : encodeEventField(column);
export const decodeEventColumn = (column: string): WorkflowEventColumn =>
  WORKFLOW_EVENT_DEFAULT_COLUMNS.some((name) => name === column)
    ? (column as (typeof WORKFLOW_EVENT_DEFAULT_COLUMNS)[number])
    : decodeEventField(column);

/** Saved definitions require UUIDv4. getRandomValues also works on HTTP LAN dashboards. */
export function newWorkflowEventQueryId(): string {
  if (globalThis.crypto.randomUUID) return globalThis.crypto.randomUUID();
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

export function initialWorkflowEventRange(now = Date.now()) {
  const end = Math.ceil(now / 60000) * 60000;
  return {
    from: new Date(end - 86400000).toISOString(),
    to: new Date(end).toISOString(),
  };
}

export function parseEventDataPath(text: string): WorkflowEventField {
  const path: unknown = text.startsWith('[') ? JSON.parse(text) : text.split('.');
  return decodeEventField(JSON.stringify({ kind: 'data', path }));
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
        !field.path.every(isWorkflowEventPathSegment))
  )
    throw new Error('Select a valid field.');
  return field;
}

// A JSON key may itself contain the separator or the quotes used to escape it.
export function eventPathLabel(path: readonly string[]) {
  return path.map((key) => (/[›"]/.test(key) || key.trim() !== key ? JSON.stringify(key) : key)).join(' › ');
}

// Pickers, analytics and exports use raw values. The explorer formats durations separately.
export function rawEventColumnLabel(column: WorkflowEventColumn): string {
  if (column === 'time') return 'Time (UTC)';
  if (column === 'event') return 'Event';
  if (column === 'project') return 'Project';
  if (column.kind === 'data') return `Data: ${eventPathLabel(column.path)}`;
  const { name } = column;
  return name === 'runDurationMs' || name === 'runResult' ? WORKFLOW_EVENT_RUN_FIELD_LABELS[name] : name;
}

export function eventScalarType(type?: string): ScalarType {
  return type === 'number' || type === 'boolean' ? type : 'string';
}

export function sampledEventType(types: string[]): ScalarType {
  const values = types.filter((type) => type !== 'null');
  return values.length === 1 ? eventScalarType(values[0]) : 'string';
}

// Later definitions take precedence over inferred types. Metadata is fixed.
export function workflowEventFields(items: { field: WorkflowEventField; type?: ScalarType }[]) {
  const map = new Map<string, TypedField>();
  for (const name of WORKFLOW_EVENT_METADATA_FIELDS) {
    const field = { kind: 'metadata', name } as const;
    map.set(encodeEventField(field), { field, type: name === 'runDurationMs' ? 'number' : 'string' });
  }
  for (const { field, type } of items) {
    if (field.kind === 'data') map.set(encodeEventField(field), { field, type: eventScalarType(type) });
  }
  return Array.from(map, ([name, { field, type }]) => ({ field, name, label: rawEventColumnLabel(field), type }));
}

export function supportsEventOperator(operator: string, type?: string) {
  if (['>', '>=', '<', '<='].includes(operator)) return type === 'number';
  if (['contains', 'beginsWith', 'endsWith'].includes(operator)) return type === 'string';
  return true;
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
// Keep each saved value on one editable line, including literal separators and empty strings.
export function eventFilterListText(value: unknown): string {
  return eventFilterValues(value)
    .map(String)
    .map((line) => (!line.trim() || /[,"\r\n]/.test(line) ? JSON.stringify(line) : line))
    .join('\n');
}

export function eventFilterValues(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  return String(value)
    .split(/\r\n?|\n/)
    .flatMap((line) => {
      if (line.startsWith('"') && line.endsWith('"')) {
        try {
          return [JSON.parse(line) as string];
        } catch {
          // Keep partially typed quotes editable.
        }
      }
      return line.split(',').filter((item) => item.trim());
    });
}

// Only the draft owns the types of its selections. Discovery can change or be cleared.
export function selectedDataFields(fields: ReturnType<typeof workflowEventFields>, names: Set<string>): TypedField[] {
  return fields.filter((f) => f.field.kind === 'data' && names.has(f.name)).map(({ field, type }) => ({ field, type }));
}

// Include unfinished conditions so discovery cannot silently change their value types.
export function conditionFields(filters: RuleGroupType) {
  const names = new Set<string>();
  const visit = (group: RuleGroupType) => {
    for (const item of group.rules) {
      if ('rules' in item) visit(item as RuleGroupType);
      else names.add(item.field);
    }
  };
  visit(filters);
  return names;
}

export function toEventFilter(
  group: RuleGroupType,
  fieldTypes: ReadonlyMap<string, string>,
): WorkflowEventFilter | undefined {
  return toTypedEventFilter(group, fieldTypes, decodeEventField);
}
export function toTypedEventFilter<F>(
  group: RuleGroupType,
  fieldTypes: ReadonlyMap<string, string>,
  decode: (name: string) => F,
): CombineConditions<F> | undefined {
  if (!['and', 'or'].includes(group.combinator) || group.not) throw new Error('Unsupported filter group.');
  if (!group.rules.length) return undefined;
  return {
    combinator: group.combinator as 'and' | 'or',
    rules: group.rules.map((item) => {
      if ('rules' in item) {
        const nested = toTypedEventFilter(item as RuleGroupType, fieldTypes, decode);
        if (!nested) throw new Error('Remove empty filter groups.');
        return nested;
      }
      const rule = item as RuleType;
      const operator = operators[rule.operator];
      if (!operator || rule.field === '~' || (rule.valueSource && rule.valueSource !== 'value'))
        throw new Error('Complete or remove the unfinished filter.');
      const field = decode(rule.field);
      const type = fieldTypes.get(rule.field) ?? 'string';
      if (!supportsEventOperator(rule.operator, type))
        throw new Error('Choose an operator compatible with the field type.');
      if (['missing', 'exists', 'isNull', 'notNull'].includes(operator)) return { field, operator };
      if (rule.value === null || rule.value === undefined) throw new Error('Enter a filter value.');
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
          const text = String(v).trim();
          if (text !== 'true' && text !== 'false') throw new Error('Enter true or false.');
          return text === 'true';
        }
        return String(v);
      };
      if (operator === 'in' || operator === 'notIn') {
        const values = eventFilterValues(rule.value);
        if (!values.length || values.length > 100) throw new Error('Enter 1–100 values for a list condition.');
        return { field, operator, value: values.map(parse) };
      }
      return { field, operator, value: parse(rule.value) };
    }),
  };
}

type EventRange = { from: string; to: string };

export type EventPeriod = EventRange & {
  last?: EventLookback;
  timeBucket?: EventTimeBucket;
  // Submitted bounds for the rolling selection, independent of edits to the date inputs.
  lastRun?: EventRange & { last: EventLookback };
  // Remember the inactive choice while editing exact dates. Never sent or saved.
  previousLast?: EventLookback;
};

export type WorkflowEventQueryDraft = EventPeriod & {
  eventName: string;
  source: string;
  projectId: string;
  mode: 'events' | 'summary';
  metric: 'count' | 'distinct';
  distinct: string;
  groups: [string, string];
  filters: RuleGroupType;
};

export function clearEventConditions(filters: RuleGroupType, field: string) {
  const clearConditions = (group: RuleGroupType): RuleGroupType => ({
    ...group,
    rules: group.rules.map((rule) =>
      'rules' in rule ? clearConditions(rule as RuleGroupType) : rule.field === field ? { ...rule, field: '~' } : rule,
    ),
  });
  return clearConditions(filters);
}
export function removeWorkflowEventField(draft: WorkflowEventQueryDraft & { columns: string[] }, field: string) {
  return {
    ...draft,
    filters: clearEventConditions(draft.filters, field),
    distinct: draft.distinct === field ? '' : draft.distinct,
    groups: draft.groups.map((value) => (value === field ? '' : value)) as [string, string],
    columns: draft.columns.filter((value) => value !== field),
  };
}

const eventTimeOffset = /(?:Z|[+-]\d{2}:\d{2})$/i;
const absoluteEventTime = (value: string) => {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) throw new Error('Choose a valid date range.');
  // A restored instant may carry finer precision than Date or a local input.
  if (eventTimeOffset.test(value)) return value;
  const local = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/.exec(value);
  const absolute = new Date(parsed).toISOString();
  if (!local || localTime(absolute) !== `${local[1]}:${local[2] ?? '00'}.${(local[3] ?? '').padEnd(3, '0')}`)
    throw new Error('Choose a valid local date and time.');
  return absolute;
};

export function parseWorkflowEventRange(from: string, to: string) {
  const range = { from: absoluteEventTime(from), to: absoluteEventTime(to) };
  if (!isWorkflowEventRange(range.from, range.to)) throw new Error('Choose a valid date range.');
  return range;
}

function rollingRange(last: EventLookback, now: number) {
  const start = eventLookbackStart(last, now);
  return start && { from: start.toISOString(), to: new Date(now).toISOString() };
}

export function resolveEventPeriod(period: EventPeriod, now = Date.now()) {
  if (!period.last) return parseWorkflowEventRange(period.from, period.to);
  const range = rollingRange(period.last, now);
  if (!range) throw new Error('Enter a positive whole number for the period. The range must start in year 1 or later.');
  return range;
}

export function sameLookback(a: EventLookback | undefined, b: EventLookback | undefined) {
  return !!a && !!b && a.amount === b.amount && a.unit === b.unit;
}

// An automatic refresh may replay a result while a different period is being edited.
export function withEventRunRange<T extends EventPeriod>(draft: T, last: EventLookback, { from, to }: EventRange): T {
  return sameLookback(draft.last, last) ? { ...draft, lastRun: { last, from, to } } : draft;
}

function submittedRange({ last, lastRun }: EventPeriod) {
  return sameLookback(lastRun?.last, last) ? lastRun : undefined;
}

export function exactEventPeriod(draft: EventPeriod, now = Date.now()): Partial<EventPeriod> {
  const { last } = draft;
  if (!last) return {};
  const { from, to } = submittedRange(draft) ?? rollingRange(last, now) ?? draft;
  return { from, to, last: undefined, previousLast: last };
}

// Compare the draft with the actual result bounds. An unrun selection has no matching bounds.
export function periodIdentity<T extends EventRange>(query: T, draft?: EventPeriod) {
  if (!draft?.last) return query;
  const range = submittedRange(draft);
  return { ...query, from: range?.from, to: range?.to };
}

export type EventFieldSource = EventPeriod & { eventName?: string };

// Local inputs, saved reports and queries can spell the same instant differently.
// Keep sub-millisecond digits, which Date alone would discard.
export function eventFieldSource(draft: EventFieldSource): EventFieldSource {
  const { eventName, last } = draft;
  const range = resolveEventPeriod(draft);
  const utc = (value: string) => {
    const fraction = /\.(\d+)(?:Z|[+-]\d{2}:\d{2})$/i.exec(value)?.[1]?.replace(/0+$/, '');
    return new Date(value).toISOString().replace(/\.\d{3}Z$/, fraction ? `.${fraction}Z` : 'Z');
  };
  return { from: utc(range.from), to: utc(range.to), ...(eventName ? { eventName } : {}), ...(last && { last }) };
}

export function columnsNeedRunMetadata(columns: string[]) {
  return columns.some((column) => {
    const field = decodeEventColumn(column);
    return typeof field !== 'string' && isWorkflowEventRunField(field);
  });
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
          ...(draft.metric === 'distinct' ? { distinctField: decodeEventField(draft.distinct) } : {}),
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
  customFields.forEach(remember);
  return {
    query,
    source: draft.source,
    projectId: draft.projectId,
    columns,
    fieldTypes: [...savedFields].map(([key, field]) => ({
      field,
      type: eventScalarType(types.get(key)),
    })),
  };
}

export function restoreWorkflowEventQuery(definition: SavedWorkflowEventQuery['definition']) {
  const { query } = definition;
  const restored = query.filter ? restoreEventFilter(query.filter, encodeEventField) : undefined;
  const draft: WorkflowEventQueryDraft & { columns: string[] } = {
    from: query.from,
    to: query.to,
    ...(query.timeBucket && { timeBucket: query.timeBucket }),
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
  const fields = definition.fieldTypes.map(({ field, type }) => {
    if (!['string', 'number', 'boolean'].includes(type)) throw new Error('Invalid saved field type.');
    return { field: decodeEventField(encodeEventField(field)), type };
  });
  // Validate restored controls before replacing the current draft.
  const types = new Map(fields.map(({ field, type }) => [encodeEventField(field), type]));
  if (types.size !== fields.length) throw new Error('Duplicate saved field.');
  if (new Set(draft.columns).size !== draft.columns.length) throw new Error('Duplicate saved column.');
  draft.columns.forEach(decodeEventColumn);
  buildWorkflowEventQuery(draft, types);
  return { draft, fields };
}

export function restoreEventFilter<F>(
  filter: CombineConditions<F>,
  encode: (f: F) => string,
): RuleType | RuleGroupType {
  if ('rules' in filter)
    return { combinator: filter.combinator, rules: filter.rules.map((r) => restoreEventFilter(r, encode)) };
  const operator = Object.entries(operators).find(([, v]) => v === filter.operator)?.[0];
  if (!operator) throw new Error('Unsupported saved query operator.');
  return { field: encode(filter.field), operator, value: filter.value ?? '' };
}

export function eventTimeMinute(value: string) {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : value;
}

export const localTime = (value: string) => {
  if (!eventTimeOffset.test(value)) return value;
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) return '';
  // Historical offsets can include seconds, which getTimezoneOffset truncates.
  const pad = (n: number, size = 2) => String(n).padStart(size, '0');
  return `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
};
