import type { RuleGroupType } from 'react-querybuilder';
import type { ScalarType, TypedField } from '../../studio-server-shared/workflow-events-types';
import {
  allowedStatistics,
  properties,
  propertyInfo,
  validAnalysisColumns,
  type AnalysisColumn,
  type AnalysisLibrary,
  type AnalysisProperty,
  type AnalysisQuery,
  type AnalysisResult,
  type Statistic,
} from '../../studio-server-shared/workflow-events-analytics';
import { workflowEventFields, selectedDataFields, decodeEventField, encodeEventField } from './workflowEventFields';
import { conditionFields, restoreEventFilter, toEventFilter } from './workflowEventConditions';
import { scopedEventConditions, type WorkflowEventQueryDraft } from './workflowEventsQuery';
import { resolveEventPeriod, type EventPeriod } from './workflowEventRanges';

export type AnalysisDraft = EventPeriod & {
  original: AnalysisLibrary['reports'][number] | null;
  name: string;
  description: string;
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
    description: '',
    original: null,
    from: draft.from,
    skipped: draft.skipped,
    to: draft.to,
    last: draft.last,
    lastRun: draft.lastRun,
    timeBucket: draft.timeBucket,
    previousSplitZone: draft.previousSplitZone,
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
  return {
    original: report,
    name,
    description: report.description ?? '',
    from: q.source.from,
    to: q.source.to,
    last: report.last,
    lastRun: undefined,
    timeBucket: q.timeBucket,
    previousSplitZone: undefined,
    previousLast: undefined,
    layout: analysisLayout(q, report.columns),
    eventName: q.source.eventName ?? '',
    filters: restoreEventFilter(q.source.filter, encodeEventField),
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
