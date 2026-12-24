export const WORKFLOW_EVENT_METADATA_FIELDS = [
  'eventName',
  'source',
  'projectId',
  'rootProjectId',
  'operationId',
  'graphId',
  'nodeId',
  'projectName',
  'graphName',
  'nodeName',
  'projectPath',
  'projectRevision',
  'correlationId',
  'rootProjectPath',
  'rootDefinitionKey',
  'runResult',
  'runDurationMs',
] as const;
const runFieldTypes: Partial<Record<(typeof WORKFLOW_EVENT_METADATA_FIELDS)[number], ScalarType>> = {
  runResult: 'string',
  runDurationMs: 'number',
};
export const WORKFLOW_EVENT_RUN_FIELD_LABELS = { runResult: 'Run result', runDurationMs: 'Run time (ms)' } as const;
export const WORKFLOW_EVENT_RUN_RESULT_LABELS = {
  successful: 'Successful',
  failed: 'Failed',
  'no-final-result': 'No final result',
} as const;
export function isWorkflowEventRunField(field: WorkflowEventField): boolean {
  return field.kind === 'metadata' && Object.hasOwn(runFieldTypes, field.name);
}
/** Compare validated absolute ISO dates without losing sub-millisecond precision. */
export function isWorkflowEventRange(from: string, to: string): boolean {
  const start = Date.parse(from),
    end = Date.parse(to);
  if (start !== end) return start < end;
  if (!Number.isFinite(start)) return false;
  // Equal milliseconds imply the same UTC second. Canonical decimal fractions
  // compare lexically, including values with different numbers of digits.
  const fraction = (value: string) => (/\.(\d+)(?:Z|[+-]\d{2}:\d{2})$/.exec(value)?.[1] ?? '').replace(/0+$/, '');
  return fraction(from) < fraction(to);
}
// JSON keys can be empty or longer than a query path segment. In Unicode
// mode the range below matches isolated surrogates, never a valid pair.
export function isWorkflowEventPathSegment(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 256 &&
    !value.includes('\0') &&
    !/[\uD800-\uDFFF]/u.test(value)
  );
}

export type WorkflowEventField =
  | { kind: 'data'; path: string[] }
  | { kind: 'metadata'; name: (typeof WORKFLOW_EVENT_METADATA_FIELDS)[number] };
export const scalarTypes = ['string', 'number', 'boolean'] as const;
// Editable data paths per editor or Combine source. Saved definitions may also retain inferred fields.
export const maxCustomFields = 256;
export type ScalarType = (typeof scalarTypes)[number];
export type TypedField = { field: WorkflowEventField; type: ScalarType };

export function eventMetadataType(name: (typeof WORKFLOW_EVENT_METADATA_FIELDS)[number]): ScalarType {
  return runFieldTypes[name] ?? 'string';
}

// The API and the editors must agree about the operand for each wire operator.
export const eventComparisonInputs = {
  eq: 'scalar',
  neq: 'scalar',
  in: 'list',
  notIn: 'list',
  gt: 'number',
  gte: 'number',
  lt: 'number',
  lte: 'number',
  contains: 'string',
  startsWith: 'string',
  endsWith: 'string',
} as const;
export const eventOperatorInputs = {
  ...eventComparisonInputs,
  missing: 'none',
  exists: 'none',
  isNull: 'none',
  notNull: 'none',
} as const;
type EventScalar = string | number | boolean;
export type EventLiteral = EventScalar | EventScalar[];
export type WorkflowEventVariable = { id: string; name: string; value: EventLiteral };
export type WorkflowEventVariables = { variables: WorkflowEventVariable[] };
// Keep the expected type in saved rules so a changed or missing variable never reinterprets a field.
export type EventVariableRef = { variableId: string; type: ScalarType };

export function isEventVariableRef(value: unknown): value is EventVariableRef {
  return !!value && typeof value === 'object' && 'variableId' in value && 'type' in value;
}

export function eventValueType(value: EventLiteral | EventVariableRef): ScalarType {
  return isEventVariableRef(value) ? value.type : (typeof (Array.isArray(value) ? value[0] : value) as ScalarType);
}

export function matchesEventVariable(value: EventLiteral, type: unknown, list: boolean) {
  return Array.isArray(value) === list && eventValueType(value) === type;
}

export type WorkflowEventRule<F = WorkflowEventField> = {
  field: F;
  operator: keyof typeof eventOperatorInputs;
  value?: EventLiteral | EventVariableRef;
};
export function validRunResultCondition(
  operator: WorkflowEventRule['operator'],
  value: EventLiteral | EventVariableRef,
) {
  if (isEventVariableRef(value)) return false;
  const values = Array.isArray(value) ? value : [value];
  return (
    ['eq', 'neq', 'in', 'notIn'].includes(operator) &&
    values.every((v) => Object.hasOwn(WORKFLOW_EVENT_RUN_RESULT_LABELS, String(v)))
  );
}

export type ConditionTree<Rule> = Rule | { combinator: 'and' | 'or'; rules: ConditionTree<Rule>[] };
export type WorkflowEventFilter<F = WorkflowEventField> = ConditionTree<WorkflowEventRule<F>>;

export function visitEventRules<Rule extends object>(
  filter: ConditionTree<Rule> | undefined,
  visit: (rule: Rule) => void,
) {
  if (!filter) return;
  if ('rules' in filter) filter.rules.forEach((child) => visitEventRules(child, visit));
  else visit(filter);
}

export const eventBucketUnits = ['minute', 'hour', 'day', 'week', 'month', 'year'] as const;
export type EventTimeBucket = { unit: (typeof eventBucketUnits)[number]; timeZone: string };
// Rules always refer to distinctField. A single rule keeps the original saved representation.
export type DistinctHistoryRule =
  | { kind: 'first' | 'returning' | 'previous' | 'notPrevious' }
  | { kind: 'active' | 'inactive'; days: number };
export type ValueComparison = {
  operator: keyof typeof eventComparisonInputs;
  value: NonNullable<WorkflowEventRule['value']>;
};
export type DistinctValueRule = DistinctHistoryRule | ValueComparison;
// Keep the saved distinctHistory key and the original appearance rules.
export type DistinctHistory = ConditionTree<DistinctValueRule>;
export const maxHistoryDays = 3650;
export type WorkflowEventQuery = {
  timeBucket?: EventTimeBucket;
  includeRunMetadata?: boolean;
  outcomeView?: string;
  from: string;
  to: string;
  eventName?: string;
  filter?: WorkflowEventFilter;
  mode: 'events' | 'summary';
  metric?: 'count' | 'distinct';
  distinctField?: WorkflowEventField;
  distinctHistory?: DistinctHistory;
  groupBy?: WorkflowEventField[];
  limit?: number;
  cursor?: string;
};

// Value comparisons inherit the distinct field. Appearance checks have no comparison operand.
export function visitQueryComparisons(
  query: WorkflowEventQuery,
  visit: (rule: WorkflowEventRule, distinct: boolean) => void,
) {
  visitEventRules(query.filter, (rule) => visit(rule, false));
  const field = query.distinctField;
  if (!field) return;
  visitEventRules(query.distinctHistory, (rule) => {
    if ('operator' in rule) visit({ field, ...rule }, true);
  });
}

export type WorkflowEventRow = {
  bucketStart?: string;
  eventId: string;
  recordedAt: string;
  eventName: string;
  source: string;
  projectId: string;
  operationId: string;
  metadata: Record<string, unknown>;
  data: Record<string, unknown>;
};
// Each ungrouped, time-split summary contributes one row per comparison period.
export const maxSummaryGroups = 500;

export type WorkflowEventQueryResult = {
  outcomeView?: string;
  queriedAt: string;
  rows: WorkflowEventRow[];
  groups: Array<{ bucketStart?: string; keys: Array<{ type: string; value: unknown }>; count: string }>;
  nextCursor: string | null;
  truncated: boolean;
  excludedCount?: string;
};
export type WorkflowEventCapabilities = {
  protocol: 1;
  canRecord: boolean;
  canBrowse: boolean;
  canCombine?: boolean;
  canCompareQueries?: boolean;
  canAnalyze?: boolean;
  canUseVariables?: boolean;
  canSplitByTime?: boolean;
  retentionDays: number;
};
export type WorkflowEventFields = {
  sampled: true;
  fields: Array<{ field: WorkflowEventField; types: string[] }>;
  eventNames: string[];
  truncated: boolean;
};

/** Portable query definition; no result rows, page cursors or browser state. */
export type WorkflowEventColumn = 'time' | 'event' | 'project' | WorkflowEventField;
export function eventColumnNeedsRunMetadata(column: WorkflowEventColumn) {
  return typeof column !== 'string' && isWorkflowEventRunField(column);
}
export const WORKFLOW_EVENT_DEFAULT_COLUMNS = ['time', 'event', 'project'] as const;

// Only saved definitions carry a rolling period. Executable queries use fixed bounds.
export const eventPeriodUnits = ['hours', 'days', 'weeks', 'months'] as const;
export type EventLookback = { amount: number; unit: (typeof eventPeriodUnits)[number] };

// Months use local calendar time. Shorter units keep their elapsed duration across clock changes.
export function eventLookbackStart({ amount, unit }: EventLookback, end: number) {
  if (!Number.isSafeInteger(amount) || amount < 1) return;
  const start = new Date(end);
  if (unit === 'months') {
    const target = start.getMonth() - amount;
    const lastDay = new Date(end);
    lastDay.setMonth(target + 1, 0);
    start.setMonth(target, Math.min(start.getDate(), lastDay.getDate()));
  } else {
    const hours = { hours: 1, days: 24, weeks: 168 }[unit];
    start.setTime(end - amount * hours * 3600000);
  }
  if (start.getUTCFullYear() >= 1) return start;
}

export type SavedEventDetails = {
  id: string;
  name: string;
  description?: string;
  last?: EventLookback;
};

export type SavedQueryEntry<D = SavedEventDefinition> = SavedEventDetails & {
  definition: D;
};

export type SavedWorkflowEventQuery = SavedQueryEntry<{
  query: Omit<WorkflowEventQuery, 'cursor' | 'limit' | 'outcomeView' | 'includeRunMetadata'>;
  source: string;
  projectId: string;
  columns: WorkflowEventColumn[];
  fieldTypes: TypedField[];
}>;

// A comparison always reads the current saved summaries, never copies of their filters.
export const maxComparisonSeries = 6;
export type EventComparison = {
  mode: 'compare';
  from: string;
  to: string;
  timeBucket?: EventTimeBucket;
  series: { queryId: string; label?: string }[];
};
export type EventComparisonResult = {
  labels: string[];
  rows: { bucketStart?: string; counts: string[] }[];
  excluded: boolean;
};
export type SavedEventDefinition = SavedWorkflowEventQuery['definition'] | EventComparison;
export type SavedWorkflowEventQueries = { queries: SavedQueryEntry[] };

export function isComparisonSource(
  definition: SavedEventDefinition,
): definition is SavedWorkflowEventQuery['definition'] & { query: { mode: 'summary'; groupBy?: [] } } {
  return 'query' in definition && definition.query.mode === 'summary' && !definition.query.groupBy?.length;
}

/** Use the same eligibility and effective names for editing, saving and execution. */
export function resolveComparisonSeries(
  series: EventComparison['series'],
  queries: SavedQueryEntry[],
  owner = 'Combine queries',
) {
  const sources: { label: string; definition: SavedWorkflowEventQuery['definition'] }[] = [];
  const labels = new Set<string>();
  if (new Set(series.map((s) => s.queryId)).size !== series.length)
    return `${owner} needs a different saved summary for each series.`;
  for (const { queryId, label } of series) {
    const source = queries.find((q) => q.id === queryId);
    if (!source) return `${owner} references a missing summary. Remove or replace that source first.`;
    if (!isComparisonSource(source.definition))
      return `${owner} requires “${source.name}” to remain a Summary without grouping.`;
    const name = label?.trim() || source.name;
    if (labels.has(name.toLowerCase())) return `Use unique series names in ${owner}.`;
    labels.add(name.toLowerCase());
    sources.push({ label: name, definition: source.definition });
  }
  return sources;
}

export function outcomeFilter(filter: WorkflowEventFilter | undefined): boolean {
  return !!filter && ('rules' in filter ? filter.rules.some(outcomeFilter) : isWorkflowEventRunField(filter.field));
}
export function needsOutcomeView(query: WorkflowEventQuery): boolean {
  return (
    !!query.includeRunMetadata ||
    outcomeFilter(query.filter) ||
    !!query.groupBy?.some(isWorkflowEventRunField) ||
    !!(query.distinctField && isWorkflowEventRunField(query.distinctField))
  );
}
