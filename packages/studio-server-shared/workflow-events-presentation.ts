import {
  WORKFLOW_EVENT_RUN_FIELD_LABELS,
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

export function eventTimeMinute(value: string) {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : value;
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

export function summaryTable(query: WorkflowEventQuery, groups: WorkflowEventQueryResult['groups'], display = false) {
  const bucket = timeBucketColumn(query.timeBucket);
  const showGroup = !bucket || !!query.groupBy?.length;
  return {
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

export function analysisTable(
  query: AnalysisQuery,
  result: AnalysisResult,
  {
    columns: selection,
    entityName,
    display = false,
  }: {
    columns?: AnalysisColumn[];
    entityName?: string;
    display?: boolean;
  } = {},
) {
  const { labels, dateValue } = analysisPresentation(query, entityName);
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
