import type { RuleGroupType } from 'react-querybuilder';
import {
  allowedStatistics,
  properties,
  propertyInfo,
  statistics,
  type AnalysisLibrary,
  type AnalysisProperty,
  type AnalysisQuery,
  type AnalysisResult,
  type Statistic,
  type ScalarType,
  type TypedField,
} from '../../studio-server-shared/workflow-events-analytics';
import {
  rawEventColumnLabel,
  workflowEventFields,
  conditionFields,
  scopedEventConditions,
  selectedDataFields,
  decodeEventField,
  encodeEventField,
  parseWorkflowEventRange,
  restoreEventFilter,
  toEventFilter,
  type WorkflowEventQueryDraft,
} from './workflowEventsQuery';

export type AnalysisDraft = {
  original: AnalysisLibrary['reports'][number] | null;
  name: string;
  from: string;
  to: string;
  eventName: string;
  filters: RuleGroupType;
  retained: TypedField[];
  custom: TypedField[];
  entity: string;
  property: AnalysisProperty;
  input: string;
  statistic: Statistic;
  breakdown: string;
  // Draft only. An interval has no per-entity statistic of its own.
  previousGap?: AnalysisProperty;
  // null includes every pause. An empty input is an unfinished cutoff.
  gapMinutes: string | null;
};

export function newAnalysisDraft(
  draft: WorkflowEventQueryDraft,
  fields: AnalysisFields,
  custom: TypedField[],
): AnalysisDraft {
  const filters = scopedEventConditions(draft);
  return {
    name: '',
    original: null,
    from: draft.from,
    to: draft.to,
    eventName: draft.eventName,
    filters,
    retained: selectedDataFields(fields, conditionFields(filters)),
    custom: custom.map(({ field, type }) => ({ field, type })),
    property: 'count',
    entity: '',
    input: '',
    statistic: 'average',
    breakdown: '',
    gapMinutes: null,
  };
}

export function restoreAnalysis(report: AnalysisLibrary['reports'][number]): AnalysisDraft {
  const { name, query: q } = report;
  const condition = q.source.filter && restoreEventFilter(q.source.filter, encodeEventField);
  return {
    original: report,
    name,
    from: q.source.from,
    to: q.source.to,
    eventName: q.source.eventName ?? '',
    filters: condition && 'rules' in condition ? condition : { combinator: 'and', rules: condition ? [condition] : [] },
    retained: [],
    custom: report.fields,
    entity: q.entity ? encodeEventField(q.entity) : '',
    input: q.input ? encodeEventField(q.input.field) : '',
    property: q.property,
    statistic: q.statistic,
    breakdown: q.breakdown ? encodeEventField(q.breakdown) : '',
    previousGap: undefined,
    gapMinutes: q.gapLimitSeconds ? String(q.gapLimitSeconds / 60) : null,
  };
}

export function analysisFields(d: AnalysisDraft, library: AnalysisLibrary, sample: TypedField[] = []) {
  return workflowEventFields([...library.entities, ...sample, ...d.retained, ...d.custom]);
}
export type AnalysisFields = ReturnType<typeof analysisFields>;

function references(d: AnalysisDraft) {
  const names = conditionFields(d.filters);
  names.add(d.input);
  names.add(d.breakdown);
  names.delete('');
  return names;
}

// A shared entity can be the only source of a field used in a draft. Retain its
// type when selected, and keep active inferred types across fresh discovery.
export function retainAnalysisFields(d: AnalysisDraft, available: AnalysisFields) {
  const keep = references(d);
  for (const f of d.custom) keep.delete(encodeEventField(f.field));
  return { ...d, retained: selectedDataFields(available, keep) };
}

function pauseSeconds(d: AnalysisDraft) {
  return propertyInfo(d.property).usesGaps && d.gapMinutes !== null ? Number(d.gapMinutes) * 60 : undefined;
}

export function measurementError(d: AnalysisDraft, type?: ScalarType) {
  const { input, unit } = propertyInfo(d.property);
  if (unit !== 'event' && !d.entity) return 'Choose an entity to keep histories separate.';
  if (input !== 'none' && (!type || (input === 'number' && type !== 'number')))
    return 'Choose a compatible field or measurement.';
  if (!allowedStatistics(d.property, type).includes(d.statistic)) return 'Choose how to combine the contributions.';
  const seconds = pauseSeconds(d);
  if (seconds !== undefined && (!Number.isFinite(seconds) || seconds < 0.000001))
    return 'Enter a positive pause length of at least one microsecond or choose Include all pauses.';
}

export function buildAnalysis(d: AnalysisDraft, fields: AnalysisFields): AnalysisQuery {
  const types = new Map(fields.map((f) => [f.name, f.type]));
  for (const key of references(d))
    if (!types.has(key)) throw new Error('Choose an available field or add it under Custom fields.');
  const filter = toEventFilter(d.filters, types);
  const source = {
    ...parseWorkflowEventRange(d.from, d.to),
    ...(d.eventName ? { eventName: d.eventName } : {}),
    ...(filter ? { filter } : {}),
  };
  const { input, unit } = propertyInfo(d.property);
  const type = types.get(d.input);
  const error = measurementError(d, type);
  if (error) throw new Error(error);
  const gapLimitSeconds = pauseSeconds(d);
  return {
    mode: 'analytics',
    source,
    property: d.property,
    statistic: d.statistic,
    ...(unit !== 'event' ? { entity: decodeEventField(d.entity) } : {}),
    ...(input !== 'none' && type ? { input: { field: decodeEventField(d.input), type } } : {}),
    ...(d.breakdown ? { breakdown: decodeEventField(d.breakdown) } : {}),
    ...(gapLimitSeconds !== undefined ? { gapLimitSeconds } : {}),
  };
}

export function reportFields(d: AnalysisDraft, fields: AnalysisFields) {
  const keep = references(d);
  for (const f of d.custom) keep.add(encodeEventField(f.field));
  return selectedDataFields(fields, keep);
}

export const propertyNames = Object.keys(properties) as AnalysisProperty[];

export function analysisTable(query: AnalysisQuery, result: AnalysisResult) {
  const { kind, label, unit } = propertyInfo(query.property, query.input?.type);
  const statistic = query.statistic;
  const distribution = statistic === 'distribution';
  const measuring = statistic !== 'count' && statistic !== 'distinct';
  const input = query.input?.field;
  const caption = label + (input ? ` · ${rawEventColumnLabel(input)}` : '');
  const heading =
    (distribution || query.property === 'events' ? caption : `${statistics[statistic]} · ${caption}`) +
    (measuring && kind === 'seconds' ? ' (s)' : '');
  const headers = [
    ...(query.breakdown ? [rawEventColumnLabel(query.breakdown)] : []),
    heading,
    ...(statistic === 'count' ? [] : [unit === 'entity' ? 'Entities' : unit === 'interval' ? 'Intervals' : 'Events']),
  ];
  const cells = result.rows.map((row) => [
    ...(query.breakdown ? [JSON.stringify(row.group)] : []),
    measuring && kind === 'time'
      ? String(row.value)
      : typeof row.value === 'number'
        ? row.value
        : JSON.stringify(row.value),
    ...(statistic === 'count' ? [] : [row.count]),
  ]);
  return { headers, cells };
}
