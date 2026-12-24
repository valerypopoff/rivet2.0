import type { ComparisonValues } from './workflow-events-comparison.js';
import {
  WORKFLOW_EVENT_RUN_FIELD_LABELS,
  isWorkflowEventRange,
  type EventTimeBucket,
  type WorkflowEventColumn,
  type WorkflowEventQuery,
  type WorkflowEventQueryResult,
  type WorkflowEventRow,
} from './workflow-events-types.js';
import {
  analysisColumns,
  propertyInfo,
  statistics,
  type AnalysisColumn,
  type AnalysisQuery,
  type AnalysisResult,
} from './workflow-events-analytics.js';
import type { CombineQuery } from './workflow-events-combine.js';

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

export function eventTimeMinute(value: string, precise = false) {
  if (precise) return value;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : value;
}

// Apply the viewing zone only to executable reads, never to the saved definition.
export function eventViewQuery<T extends { timeBucket?: EventTimeBucket }>(query: T, timeZone: string): T {
  const bucket = query.timeBucket;
  return bucket && timeZone && bucket.timeZone !== timeZone ? { ...query, timeBucket: { ...bucket, timeZone } } : query;
}

export function eventTimeView(timeZone: string) {
  const formatter = new Intl.DateTimeFormat('en', {
    timeZone: timeZone || undefined,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
    timeZoneName: 'shortOffset',
  });
  // datetime-local requires ISO fields. Never parse a locale's punctuation or field order.
  function parts(ms: number) {
    const p = Object.fromEntries(formatter.formatToParts(ms).map(({ type, value }) => [type, value]));
    const minute = `${p.year!.padStart(4, '0')}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
    return { minute, second: `${minute}:${p.second}`, offset: p.timeZoneName };
  }

  function formatTime(value: string, precise = false) {
    const ms = Date.parse(value);
    if (!timeZone || timeZone === 'UTC' || !Number.isFinite(ms)) return eventTimeMinute(value, precise);
    const { minute, second, offset } = parts(ms);
    // Date truncates microseconds. Keep the original fraction when distinguishing measurements.
    const stamp = precise ? second + (/\.\d+/.exec(value)?.[0] ?? '') : minute;
    return stamp.replace('T', ' ') + ' ' + offset;
  }

  const input = {
    display(value: string) {
      const ms = Date.parse(value);
      return Number.isFinite(ms) ? parts(ms).minute : '';
    },
    instant(value: string) {
      if (!value) return '';
      const wall = Date.parse(value + ':00Z');
      if (!Number.isFinite(wall)) return '';
      // Try offsets on both sides of a clock change. Earlier wins for repeats, neither for gaps.
      for (const probe of [wall - 86400000, wall + 86400000]) {
        const offset = Date.parse(parts(probe).second + 'Z') - probe;
        const candidate = wall - offset;
        if (Number.isFinite(candidate) && parts(candidate).second === value + ':00')
          return new Date(candidate).toISOString();
      }
      return '';
    },
  };
  return { timeZone, input, formatTime };
}

// Keep calendar labels in the report's zone. Include the offset for repeated hours during fall-back.
export function timeBucketColumn(bucket?: EventTimeBucket) {
  if (!bucket) return;
  const { unit, timeZone } = bucket;
  const intraday = unit === 'minute' || unit === 'hour';
  const formatter = new Intl.DateTimeFormat('sv-SE', {
    timeZone,
    year: 'numeric',
    month: unit !== 'year' ? '2-digit' : undefined,
    day: unit !== 'year' && unit !== 'month' ? '2-digit' : undefined,
    ...(intraday && { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'shortOffset' }),
  });
  const name = unit === 'week' ? 'Week of' : unit[0]!.toUpperCase() + unit.slice(1);
  return { label: `${name} (${timeZone})`, format: (value: string | number) => formatter.format(new Date(value)) };
}

export function workflowEventColumnLabel(column: WorkflowEventColumn): string {
  return typeof column !== 'string' && column.kind === 'metadata' && column.name === 'runDurationMs'
    ? 'Run time'
    : rawEventColumnLabel(column);
}

/** Keep the table and exported cells bound to the same historical event values. */
export function workflowEventColumnValue(row: WorkflowEventRow, column: WorkflowEventColumn): unknown {
  if (column === 'time') return row.recordedAt;
  if (column === 'event') return row.eventName;
  if (column === 'project') return String(row.metadata.projectName ?? row.projectId);
  if (column.kind === 'metadata') {
    const source: Record<string, unknown> = Object.hasOwn(row, column.name) ? row : row.metadata;
    return source[column.name];
  }
  return column.path.reduce<unknown>(
    (item, key) =>
      item && typeof item === 'object' && Object.hasOwn(item, key) ? (item as Record<string, unknown>)[key] : undefined,
    row.data,
  );
}

export function workflowEventCellText(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

export function workflowEventGroupLabel(
  keys: WorkflowEventQueryResult['groups'][number]['keys'],
  format: (value: unknown) => string = JSON.stringify,
): string {
  return keys.length ? keys.map((key) => `${key.type}: ${format(key.value)}`).join(' / ') : 'All matching events';
}

export type SortDirection = 'ascending' | 'descending';
export type EventTableOrder = { column: number; direction: SortDirection };
// Only override cells whose display text loses ordering information. Index by visible
// column, then by original row. A null key marks an absent value, including JSON null.
type EventTableSortKeys = Record<number, Record<number, number | null>>;
export type EventTableData = {
  headers: string[];
  cells: (string | number)[][];
  order?: EventTableOrder;
  sortKeys?: EventTableSortKeys;
};

export function bucketSortKeys(
  bucket: EventTimeBucket | undefined,
  rows: { bucketStart?: string }[],
): EventTableSortKeys {
  // Local hours and minutes can repeat or run backwards during a clock change.
  return bucket?.unit === 'hour' || bucket?.unit === 'minute'
    ? { 0: rows.map((row) => Date.parse(row.bucketStart!)) }
    : {};
}

// Send relative order only. A dashboard must not learn the full timestamps
// of minute-resolution measurements or receive a second copy of group data.
function ranks<T>(items: T[], compare: (a: T, b: T) => number) {
  const sorted = items.map((item, i) => ({ item, i })).sort((a, b) => compare(a.item, b.item));
  const result: number[] = [];
  let rank = 0;
  sorted.forEach(({ item, i }, index) => {
    if (index && compare(sorted[index - 1]!.item, item) !== 0) rank = index;
    result[i] = rank;
  });
  return result;
}

export function timestampRanks(times: string[]) {
  return ranks(times, (a, b) => {
    if (!a || !b) return Number(!!a) - Number(!!b);
    return isWorkflowEventRange(a, b) ? -1 : isWorkflowEventRange(b, a) ? 1 : 0;
  });
}

const groupLabels = new Intl.Collator(undefined, { numeric: true });

export function numericGroupRanks(groups: WorkflowEventQueryResult['groups']) {
  if (!groups.some((group) => group.keys.some((key) => key.type === 'number'))) return;
  return ranks(groups, (a, b) => {
    for (let i = 0; i < Math.min(a.keys.length, b.keys.length); i++) {
      const left = a.keys[i]!,
        right = b.keys[i]!;
      const delta =
        groupLabels.compare(left.type, right.type) ||
        (typeof left.value === 'number' && typeof right.value === 'number'
          ? left.value - right.value
          : groupLabels.compare(String(left.value), String(right.value)));
      if (delta) return delta;
    }
    return a.keys.length - b.keys.length;
  });
}

// Events and Combine are returned newest first. Use the bucket if the precise time is hidden.
export function newestFirstOrder(time: number, split: boolean): EventTableOrder | undefined {
  if (time < 0 && !split) return;
  return { column: time + Number(split), direction: 'descending' };
}

export function combineTableOrder(query: CombineQuery) {
  const time = query.columns.findIndex((c) => c.alias === query.sources[0]!.id && c.field.kind === 'time');
  return newestFirstOrder(time, !!query.timeBucket);
}

export const comparisonExclusionWarning =
  'Some distinct values or match keys were missing or invalid and were excluded.';

export function comparisonTable(result: ComparisonValues, timeBucket?: EventTimeBucket): EventTableData {
  const bucket = timeBucketColumn(timeBucket);
  const sortKeys = bucketSortKeys(timeBucket, result.rows);
  const cells = result.rows.map(({ bucketStart, counts }, row) => [
    ...(bucket ? [bucket.format(bucketStart!)] : []),
    ...counts.map((value, i) => {
      if (value !== null) return value;
      (sortKeys[i + Number(!!bucket)] ??= {})[row] = null;
      return '';
    }),
  ]);
  return {
    headers: [...(bucket ? [bucket.label] : []), ...result.labels],
    cells,
    order: bucket ? { column: 0, direction: 'ascending' } : undefined,
    sortKeys,
  };
}

export function summaryTable(query: WorkflowEventQuery, groups: WorkflowEventQueryResult['groups'], display = false) {
  const bucket = timeBucketColumn(query.timeBucket);
  const showGroup = !bucket || !!query.groupBy?.length;
  const sortKeys = display ? bucketSortKeys(query.timeBucket, groups) : {};
  const groupRanks = display && showGroup && numericGroupRanks(groups);
  if (groupRanks) sortKeys[bucket ? 1 : 0] = groupRanks;
  return {
    sortKeys,
    order: { column: 0, direction: 'ascending' } as const,
    headers: [...(bucket ? [bucket.label] : []), ...(showGroup ? ['Group'] : []), 'Count'],
    cells: groups.map((group) => [
      ...(bucket ? [bucket.format(group.bucketStart!)] : []),
      ...(showGroup ? [workflowEventGroupLabel(group.keys, display ? workflowEventCellText : JSON.stringify)] : []),
      group.count,
    ]),
  };
}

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

// A distribution counts distinct instants. A minute label can hide multiple different values.
export function distributionTimeLabels(result: AnalysisResult, format: typeof eventTimeMinute) {
  const times = new Set(result.rows.map((row) => String(row.value)));
  const labels = new Map([...times].map((value) => [value, format(value)]));
  if (new Set(labels.values()).size !== labels.size) {
    for (const value of times) labels.set(value, format(value, true));
  }
  return labels;
}

export function analysisTable(
  query: AnalysisQuery,
  result: AnalysisResult,
  {
    columns: selection,
    entityName,
    display = false,
    formatTime = eventTimeMinute,
  }: {
    columns?: AnalysisColumn[];
    entityName?: string;
    display?: boolean;
    formatTime?: typeof eventTimeMinute;
  } = {},
) {
  const { labels, dateValue } = analysisPresentation(query, entityName);
  const option = (value: AnalysisColumn) => ({ value, label: labels[value] });
  const keys = analysisColumns(query);
  const columns = (selection ?? keys).map(option);
  // The split is a fixed leading column, independent of the user's measurement layout.
  const bucket = timeBucketColumn(query.timeBucket);
  const output = bucket ? [{ value: 'period' as const, ...bucket }, ...columns] : columns;
  const primary = bucket ? 'period' : query.breakdown ? 'group' : 'value';
  const column = output.findIndex((c) => c.value === primary);
  const sortKeys = display ? bucketSortKeys(query.timeBucket, result.rows) : {};
  const valueColumn = output.findIndex((c) => c.value === 'value');
  if (display && dateValue && valueColumn >= 0) {
    sortKeys[valueColumn] = timestampRanks(result.rows.map((row) => String(row.value)));
  }
  const timeLabels =
    display && dateValue && valueColumn >= 0 && query.statistic === 'distribution'
      ? distributionTimeLabels(result, formatTime)
      : undefined;
  const format = display ? workflowEventCellText : JSON.stringify;
  const cells = result.rows.map((row) =>
    output.map((column) => {
      if (column.value === 'period') return column.format(row.bucketStart!);
      if (column.value === 'group') return format(row.group);
      if (column.value === 'count') return row.count;
      if (dateValue) {
        const value = String(row.value);
        return display ? timeLabels?.get(value) ?? formatTime(value) : value;
      }
      return typeof row.value === 'number' ? row.value : format(row.value);
    }),
  );
  return {
    sortKeys,
    order: column < 0 ? undefined : { column, direction: 'ascending' as const },
    options: keys.map(option),
    columns,
    cells,
    headers: output.map((column) => column.label),
    countIndex: output.findIndex((column) => column.value === 'count'),
  };
}
