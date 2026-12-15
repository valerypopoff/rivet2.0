import type {
  EventLookback,
  EventTimeBucket,
  WorkflowEventField,
  WorkflowEventQuery,
} from './workflow-events-types.js';

export const scalarTypes = ['number', 'string', 'boolean'] as const;
export type ScalarType = (typeof scalarTypes)[number];
export type TypedField = { field: WorkflowEventField; type: ScalarType };
// The type is a fallback for field pickers when no sample is available. IDs retain their JSON type in SQL.
export type NamedEntity = { name: string; field: WorkflowEventField; type?: ScalarType };

// A property describes one observation. The final statistic decides how much weight each observation gets.
export const properties = {
  count: ['Event count', 'entity', 'none', 'number'],
  firstTime: ['First event time', 'entity', 'none', 'time'],
  lastTime: ['Last event time', 'entity', 'none', 'time'],
  duration: ['Duration', 'entity', 'none', 'seconds'],
  avgGap: ['Time between events · Average', 'entity', 'none', 'seconds'],
  minGap: ['Time between events · Minimum', 'entity', 'none', 'seconds'],
  maxGap: ['Time between events · Maximum', 'entity', 'none', 'seconds'],
  medianGap: ['Time between events · Median', 'entity', 'none', 'seconds'],
  first: ['First value', 'entity', 'any', 'field'],
  last: ['Last value', 'entity', 'any', 'field'],
  max: ['Highest value', 'entity', 'number', 'number'],
  min: ['Lowest value', 'entity', 'number', 'number'],
  mean: ['Average value', 'entity', 'number', 'number'],
  median: ['Median value', 'entity', 'number', 'number'],
  sum: ['Sum of values', 'entity', 'number', 'number'],
  change: ['Change from first to last', 'entity', 'number', 'number'],
  distinct: ['Number of distinct values', 'entity', 'any', 'number'],
  frequent: ['Most frequent value', 'entity', 'any', 'field'],
  elapsed: ['Elapsed time', 'interval', 'none', 'seconds'],
  previous: ['Previous value', 'interval', 'any', 'field'],
  current: ['Current value', 'interval', 'any', 'field'],
  difference: ['Difference', 'interval', 'number', 'number'],
  changed: ['Value changed', 'interval', 'any', 'boolean'],
  events: ['Event count', 'event', 'none', 'number'],
  value: ['Field value', 'event', 'any', 'field'],
  time: ['Recorded time', 'event', 'none', 'time'],
} as const satisfies Record<
  string,
  readonly [
    label: string,
    unit: 'event' | 'interval' | 'entity',
    input: 'number' | 'any' | 'none',
    output: 'number' | 'time' | 'seconds' | 'field' | 'boolean',
  ]
>;
export type AnalysisProperty = keyof typeof properties;
export const statistics = {
  average: 'Average',
  median: 'Median',
  min: 'Minimum',
  max: 'Maximum',
  sum: 'Sum',
  count: 'Count',
  distinct: 'Count distinct values',
  distribution: 'Distribution',
} as const;
export type Statistic = keyof typeof statistics;
export type AnalysisQuery = {
  mode: 'analytics';
  timeBucket?: EventTimeBucket;
  source: Pick<WorkflowEventQuery, 'from' | 'to' | 'eventName' | 'filter'>;
  entity?: WorkflowEventField;
  property: AnalysisProperty;
  input?: TypedField;
  statistic: Statistic;
  breakdown?: WorkflowEventField;
  gapLimitSeconds?: number;
};

export function propertyInfo(property: AnalysisProperty, type?: ScalarType) {
  const [label, unit, input, output] = properties[property];
  const kind = output === 'field' ? type : output;
  return { label, unit, input, kind, usesGaps: unit === 'interval' || (kind === 'seconds' && property !== 'duration') };
}

export function allowedStatistics(property: AnalysisProperty, type?: ScalarType): Statistic[] {
  const { kind } = propertyInfo(property, type);
  if (property === 'events') return ['count'];
  const common: Statistic[] = ['distribution', 'count', 'distinct'];
  if (kind === 'time') return ['min', 'max', ...common];
  return kind === 'number' || kind === 'seconds' ? ['average', 'median', 'min', 'max', 'sum', ...common] : common;
}

export const analysisColumnKeys = ['group', 'value', 'count'] as const;
export type AnalysisColumn = (typeof analysisColumnKeys)[number];

// The editor represents the grouping field by its encoded name.
type ColumnSource = { breakdown?: WorkflowEventField | string; statistic: Statistic };

export function analysisColumns({ breakdown, statistic }: ColumnSource) {
  // For Count, the measurement already is the number of contributions.
  return analysisColumnKeys.filter(
    (key) => (key !== 'group' || breakdown) && (key !== 'count' || statistic !== 'count'),
  );
}

export function validAnalysisColumns(query: ColumnSource, columns: string[]): columns is AnalysisColumn[] {
  const available = new Set<string>(analysisColumns(query));
  return Array.isArray(columns) && columns.every((key) => available.delete(key));
}

export type AnalysisLibrary = {
  entities: NamedEntity[];
  reports: {
    id: string;
    name: string;
    last?: EventLookback;
    query: AnalysisQuery;
    fields: TypedField[];
    columns?: AnalysisColumn[];
  }[];
};
export type AnalysisResult = {
  mode: 'analytics';
  queriedAt: string;
  matched: string;
  invalidKeys: string;
  excluded: string;
  rows: {
    bucketStart?: string;
    group: string | number | boolean | null;
    value: string | number | boolean;
    count: string;
  }[];
};
