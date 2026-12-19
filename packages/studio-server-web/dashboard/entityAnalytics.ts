import type { RuleGroupType } from 'react-querybuilder';
import { timeBucketColumn, workflowEventCellText } from './workflowEventColumns';
import {
  allowedStatistics,
  analysisColumns,
  properties,
  propertyInfo,
  statistics,
  validAnalysisColumns,
  type AnalysisColumn,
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
  eventTimeMinute,
  resolveEventPeriod,
  type EventPeriod,
  restoreEventFilter,
  toEventFilter,
  type WorkflowEventQueryDraft,
} from './workflowEventsQuery';

export type AnalysisDraft = EventPeriod & {
  original: AnalysisLibrary['reports'][number] | null;
  name: string;
  eventName: string;
  filters: RuleGroupType;
  retained: TypedField[];
  custom: TypedField[];
  entity: string;
  property: AnalysisProperty;
  input: string;
  statistic: Statistic;
  breakdown: string;
  layout?: {
    grouped: boolean;
    counting: boolean;
    unit: ReturnType<typeof propertyInfo>['unit'];
    columns: AnalysisColumn[];
  };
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
    last: draft.last,
    lastRun: draft.lastRun,
    timeBucket: draft.timeBucket,
    eventName: draft.eventName,
    filters,
    retained: selectedDataFields(fields, conditionFields(filters)),
    custom: custom.filter(({ field }) => field.kind === 'data'),
    property: 'count',
    entity: '',
    input: '',
    statistic: 'average',
    breakdown: '',
    gapMinutes: null,
  };
}

// A layout belongs to the columns produced by a calculation. Editing the
// sentence must not overwrite the layout used by the displayed results.
export function analysisLayout(query: AnalysisQuery | AnalysisDraft, columns?: string[]) {
  if (columns === undefined) return;
  if (!validAnalysisColumns(query, columns)) throw new Error('Invalid saved report columns.');
  return {
    grouped: !!query.breakdown,
    counting: query.statistic === 'count',
    unit: propertyInfo(query.property).unit,
    columns,
  };
}

export function visibleAnalysisColumns(draft: AnalysisDraft, source: AnalysisDraft | AnalysisQuery = draft) {
  const { layout } = draft;
  if (
    layout &&
    layout.grouped === !!source.breakdown &&
    layout.counting === (source.statistic === 'count') &&
    layout.unit === propertyInfo(source.property).unit
  )
    return layout.columns;
}

export function restoreAnalysis(report: AnalysisLibrary['reports'][number]): AnalysisDraft {
  const { name, query: q } = report;
  const condition = q.source.filter && restoreEventFilter(q.source.filter, encodeEventField);
  return {
    original: report,
    name,
    from: q.source.from,
    to: q.source.to,
    last: report.last,
    lastRun: undefined,
    timeBucket: q.timeBucket,
    previousLast: undefined,
    layout: analysisLayout(q, report.columns),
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
    ...resolveEventPeriod(d),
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
    ...(d.timeBucket && { timeBucket: d.timeBucket }),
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

export function analysisSummary({
  matched,
  invalidKeys,
  excluded,
}: Pick<AnalysisResult, 'matched' | 'invalidKeys' | 'excluded'>) {
  return [
    Number(matched) > 0 && `${matched} matching event${matched === '1' ? '' : 's'}`,
    Number(invalidKeys) > 0 &&
      `${invalidKeys} missing or invalid ${invalidKeys === '1' ? 'ID or group' : 'IDs or groups'}`,
    Number(excluded) > 0 && `${excluded} unavailable measurement${excluded === '1' ? '' : 's'}`,
  ]
    .filter(Boolean)
    .join(' · ');
}

// Keep the displayed contributor tied to the query that produced these results.
export type AnalysisReport = {
  query: AnalysisQuery;
  result: AnalysisResult;
  entityName?: string;
};

export function analysisPresentation(query: AnalysisQuery, entityName?: string) {
  const { kind, label, unit } = propertyInfo(query.property, query.input?.type);
  const statistic = query.statistic;
  const distribution = statistic === 'distribution';
  const measuring = statistic !== 'count' && statistic !== 'distinct';
  const input = query.input?.field;
  const caption = label + (input ? ` · ${rawEventColumnLabel(input)}` : '');
  const heading =
    (distribution || query.property === 'events' ? caption : `${statistics[statistic]} · ${caption}`) +
    (measuring && kind === 'seconds' ? ' (s)' : '');
  return {
    dateValue: measuring && kind === 'time',
    labels: {
      group: query.breakdown ? rawEventColumnLabel(query.breakdown) : '',
      value: heading,
      count: {
        entity: entityName ? `${entityName}s` : 'Entities',
        interval: 'Intervals',
        event: 'Events',
      }[unit],
    },
  };
}

export function analysisTable(
  query: AnalysisQuery,
  result: AnalysisResult,
  {
    columns: selection,
    display = false,
  }: {
    columns?: AnalysisColumn[];
    display?: boolean;
  } = {},
) {
  const { labels, dateValue } = analysisPresentation(query);
  const option = (value: AnalysisColumn) => ({ value, label: labels[value] });
  const keys = analysisColumns(query);
  const columns = (selection ?? keys).map(option);
  // The split is a fixed leading column, independent of the user's measurement layout.
  const bucket = timeBucketColumn(query.timeBucket);
  const output = bucket ? [{ value: 'period' as const, ...bucket }, ...columns] : columns;
  const format = display ? workflowEventCellText : JSON.stringify;
  const cells = result.rows.map((row) =>
    output.map((column) => {
      if (column.value === 'period') return column.format(row.bucketStart!);
      if (column.value === 'group') return format(row.group);
      if (column.value === 'count') return row.count;
      if (dateValue) return display ? eventTimeMinute(String(row.value)) : String(row.value);
      return typeof row.value === 'number' ? row.value : format(row.value);
    }),
  );
  return {
    options: keys.map(option),
    columns,
    cells,
    headers: output.map((column) => column.label),
    countIndex: output.findIndex((column) => column.value === 'count'),
  };
}
