import type { ComparisonValues } from './workflow-events-comparison.js';
import { combineColumns, noMatch, type CombineQuery, type CombineResult } from './workflow-events-combine.js';
import type {
  SavedEventDetails,
  EventTimeBucket,
  WorkflowEventField,
  WorkflowEventQuery,
  WorkflowEventQueryResult,
} from './workflow-events-types.js';
import {
  timeBucketColumn,
  numericGroupRanks,
  analysisPresentation,
  distributionTimeLabels,
  eventTimeMinute,
  rawEventColumnLabel,
  type AnalysisReport,
  type EventTableData,
} from './workflow-events-presentation.js';

type ChartPoint = {
  key: string;
  label: string;
  period?: string;
  value: number;
  labelRank?: number;
  /** Keep the report's series and colors when inspecting its contributor counts. */
  resultValue?: number;
  contributors?: number;
  detail?: string;
};

export type EventChart = {
  metric: string;
  dimension: string;
  bucket?: EventTimeBucket;
  points: ChartPoint[];
  dates?: boolean;
  distribution?: boolean;
  orderedSeries?: boolean;
  emptyPeriods?: string[];
  contributorLabel?: string;
  note?: string;
};

export type EventViewResult = Pick<SavedEventDetails, 'name' | 'description' | 'last'> & {
  range: { from: string; to: string };
  warning?: string;
} & ({ chart: EventChart } | { table: EventTableData & { nextCursor?: string | null } });

// Never use a display string as a grouping key. In particular, 1, "1" and a missing value are distinct.
function category(parts: unknown[], display = parts) {
  const key = JSON.stringify(parts.map((v) => [typeof v, v]));
  const label = display
    .map((v) => {
      if (v === noMatch) return 'No match';
      if (v === undefined) return 'Missing';
      if (v === null) return 'Null';
      if (typeof v === 'string') {
        if (!v) return 'Empty text';
        // Delimit just the ambiguous parts of a compound label, e.g. "A / B" / C.
        if (v.trim() !== v || /["\r\n\t]| \(text\)$/.test(v) || (parts.length > 1 && v.includes('/')))
          return JSON.stringify(v);
        if (/^(Missing|Null|No match|Empty text|true|false)$/.test(v) || Number.isFinite(Number(v)))
          return v + ' (text)';
      }
      return String(v);
    })
    .join(' / ');
  return { key, label };
}

export function supportedChartValues(points: ChartPoint[]) {
  return points.every(
    ({ value }) => Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value)),
  );
}

export function defaultEventChartGroup(query: WorkflowEventQuery): WorkflowEventField | undefined {
  return query.timeBucket ? undefined : { kind: 'metadata', name: query.eventName ? 'source' : 'eventName' };
}

// Events are paged. Count the whole applied range, without carrying a cursor or a query-bound outcome snapshot.
export function eventChartQuery(query: WorkflowEventQuery, group?: WorkflowEventField): WorkflowEventQuery {
  const { from, to, filter, eventName, timeBucket } = query;
  return { mode: 'summary', metric: 'count', from, to, filter, eventName, timeBucket, groupBy: group ? [group] : [] };
}

export function comparisonChart(result: ComparisonValues, bucket?: EventTimeBucket): EventChart {
  return {
    metric: 'Combined queries',
    dimension: bucket ? '' : 'Query',
    bucket,
    orderedSeries: true,
    emptyPeriods: result.rows.flatMap(({ bucketStart, counts }) =>
      bucketStart && counts.every((c) => c === null) ? [bucketStart] : [],
    ),
    note: result.rows.some((r) => r.counts.some((value) => value === null))
      ? 'No result where the denominator is zero.'
      : undefined,
    points: result.rows.flatMap(({ bucketStart, counts }) =>
      counts.flatMap((count, i) =>
        count === null
          ? []
          : [
              {
                key: String(i),
                label: result.labels[i]!,
                period: bucketStart,
                value: Number(count),
              },
            ],
      ),
    ),
  };
}

export function summaryChart(query: WorkflowEventQuery, result: WorkflowEventQueryResult): EventChart {
  const labelRanks = !query.timeBucket && !result.truncated && numericGroupRanks(result.groups);
  const metric =
    query.metric === 'distinct' && query.distinctField
      ? `Distinct · ${rawEventColumnLabel(query.distinctField)}`
      : 'Event count';
  return {
    metric,
    dimension: (query.groupBy ?? []).map(rawEventColumnLabel).join(' / '),
    bucket: query.timeBucket,
    points: result.truncated
      ? []
      : result.groups.map(({ keys, count, bucketStart }, index) => ({
          ...(labelRanks && { labelRank: labelRanks[index] }),
          ...category(keys.map(({ type, value }) => (type === 'missing' ? undefined : value))),
          period: bucketStart,
          value: Number(count),
        })),
    note: result.truncated
      ? 'The summary is incomplete. Narrow the query or use larger time buckets to draw the chart.'
      : undefined,
  };
}

export function analysisChart({ query, result, entityName }: AnalysisReport, formatTime = eventTimeMinute): EventChart {
  const { labels, dateValue } = analysisPresentation(query, entityName);
  const distribution = query.statistic === 'distribution';
  const contributorLabel = distribution || query.statistic === 'count' ? undefined : labels.count;
  const timeLabels = distribution && dateValue ? distributionTimeLabels(result, formatTime) : undefined;
  return {
    metric: distribution ? labels.count : labels.value,
    dimension: [labels.group, distribution && labels.value].filter(Boolean).join(' / '),
    dates: dateValue && !distribution,
    distribution,
    contributorLabel,
    bucket: query.timeBucket,
    points: result.rows.map(({ bucketStart, group, count, value }) => {
      const groups = group === null ? [] : [group];
      const parts = distribution ? [...groups, value] : groups;
      const measurement = distribution ? Number(count) : dateValue ? Date.parse(String(value)) : Number(value);
      return {
        ...category(parts, timeLabels ? [...groups, timeLabels.get(String(value))] : parts),
        period: bucketStart,
        value: measurement,
        ...(contributorLabel && { contributors: Number(count) }),
        detail: contributorLabel ? `${contributorLabel} · ${count}` : undefined,
      };
    }),
  };
}

export function contributorChart(chart: EventChart): EventChart {
  if (!chart.contributorLabel) return chart;
  return {
    ...chart,
    metric: chart.contributorLabel,
    dates: false,
    points: chart.points.map((point) => ({
      ...point,
      value: point.contributors!,
      resultValue: point.value,
      detail: undefined,
    })),
  };
}

export function combineChartOptions(query: CombineQuery, result: CombineResult, selectedMetric: string) {
  const groups = [
    { value: '', label: 'No grouping' },
    { value: 'matches', label: 'Matched sources' },
  ];
  const metrics = [{ value: '', label: 'Combined rows' }];
  query.columns.forEach(({ label, field }, i) => {
    if (field.kind === 'time') return;
    groups.push({ value: String(i), label });
    // A rerun can have no matches for the chosen column. Keep its average selected until the columns change.
    if (String(i) === selectedMetric || result.rows.some((row) => typeof row.cells[i]?.[0] === 'number')) {
      metrics.push({ value: String(i), label: 'Average · ' + label });
    }
  });
  return { groups, metrics };
}

export function defaultCombineChartGroup(query: CombineQuery) {
  return query.timeBucket ? '' : 'matches';
}

function matchedSources(query: CombineQuery, counts: number[]) {
  const names = query.sources.filter((_, i) => counts[i]).map((source) => source.label);
  // Quote names containing the separator so a single source cannot look like several.
  const label = names.map((name) => (/[+"\r\n\t]/.test(name) ? JSON.stringify(name) : name)).join(' + ');
  return { key: JSON.stringify(names), label: names.length === 1 ? label + ' only' : label };
}

// Aggregate the final join, across every table page. A row contributes once even if a source matched many events.
export function combineChart(
  query: CombineQuery,
  result: CombineResult,
  group = defaultCombineChartGroup(query),
  metric = '',
): EventChart {
  const columns = combineColumns(query);
  const points = new Map<string, ChartPoint & { n: number }>();
  let invalidGroups = 0;
  let missingValues = 0;
  for (const row of result.rows) {
    const cell = (index: string) => columns[Number(index)]!.value(row);
    const dimension = group && group !== 'matches' ? cell(group) : undefined;
    const value = metric ? cell(metric) : 1;
    if (dimension !== null && typeof dimension === 'object') {
      invalidGroups++;
      continue;
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      missingValues++;
      continue;
    }
    const item = group === 'matches' ? matchedSources(query, row.counts) : category(group ? [dimension] : []);
    const id = JSON.stringify([row.bucketStart, item.key]);
    const point = points.get(id) ?? { ...item, period: row.bucketStart, value: 0, n: 0 };
    point.n++;
    point.value = metric ? point.value + (value - point.value) / point.n : point.n;
    points.set(id, point);
  }
  const omitted = (n: number, reason: string) => n && `${n} row${n === 1 ? '' : 's'} omitted (${reason}).`;
  return {
    metric: metric ? 'Average · ' + query.columns[Number(metric)]!.label : 'Combined rows',
    dimension: group === 'matches' ? 'Matched sources' : group ? query.columns[Number(group)]!.label : '',
    bucket: query.timeBucket,
    points: Array.from(points.values(), ({ n, ...point }) => ({
      ...point,
      detail: metric ? `Combined rows · ${n}` : undefined,
    })),
    note:
      [omitted(invalidGroups, 'group is an object or array'), omitted(missingValues, 'no numeric value')]
        .filter(Boolean)
        .join(' ') || undefined,
  };
}

// Grouped reports omit empty buckets. A null row breaks every line when even the entire period is absent.
// Use civil dates for day/week/month/year, and absolute instants for repeated intraday hours.
function bucketIndex(period: number, label: string, unit: EventTimeBucket['unit']) {
  if (unit === 'minute' || unit === 'hour') return period / (unit === 'hour' ? 3600000 : 60000);
  const [year, month] = label.split('-').map(Number);
  if (unit === 'year') return year!;
  if (unit === 'month') return year! * 12 + month!;
  const day = Date.parse(label.padStart(10, '0')) / 86400000;
  return unit === 'week' ? Math.floor(day / 7) : day;
}

export function chartTimeline(
  points: ChartPoint[],
  bucket: EventTimeBucket,
  orderedSeries = false,
  emptyPeriods: string[] = [],
) {
  const axis = timeBucketColumn(bucket)!;
  const series = new Map<string, { value: string; label: string; peak: number }>();
  const periods = new Map<number, Map<string, ChartPoint>>();
  for (const start of emptyPeriods) periods.set(Date.parse(start), new Map());
  for (const point of points) {
    const { key, label } = point;
    // The response validators require a timestamp for every split row.
    const period = Date.parse(point.period!);
    const group = series.get(key) ?? { value: key, label, peak: 0 };
    group.peak = Math.max(group.peak, Math.abs(point.resultValue ?? point.value));
    series.set(key, group);
    const row = periods.get(period) ?? new Map<string, ChartPoint>();
    row.set(key, point);
    periods.set(period, row);
  }
  const rows: { label: string; values: Map<string, ChartPoint> }[] = [];
  let previous: number | undefined;
  for (const [period, values] of [...periods].sort(([a], [b]) => a - b)) {
    const label = axis.format(period);
    const index = bucketIndex(period, label, bucket.unit);
    if (previous !== undefined && index - previous > 1) rows.push({ label: '…', values: new Map() });
    rows.push({ label, values });
    previous = index;
  }
  return {
    axis: axis.label,
    series: orderedSeries
      ? // The first period may have gaps. Comparison keys are the saved series
        // positions, so even a completely empty series keeps its color reserved.
        [...series.values()]
          .map((s) => ({ ...s, colorIndex: Number(s.value) }))
          .sort((a, b) => a.colorIndex - b.colorIndex)
      : [...series.values()].sort((a, b) => b.peak - a.peak),
    rows,
    compressed: rows.length > periods.size,
  };
}
