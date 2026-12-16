import {
  WORKFLOW_EVENT_DEFAULT_COLUMNS,
  type EventTimeBucket,
  type WorkflowEventColumn,
  type WorkflowEventQuery,
  type WorkflowEventQueryResult,
  type WorkflowEventRow,
} from '../../studio-server-shared/workflow-events-types';
import { decodeEventColumn, rawEventColumnLabel } from './workflowEventsQuery';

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

/** Keep selected fields available even if the latest discovery sample omits them. */
export function workflowEventColumns(fields: { name: string }[], selected: string[]) {
  const keys = new Set([...WORKFLOW_EVENT_DEFAULT_COLUMNS, ...fields.map((field) => field.name), ...selected]);
  const options = new Map(
    [...keys].map((value) => {
      const field = decodeEventColumn(value);
      return [value, { value, field, label: workflowEventColumnLabel(field) }];
    }),
  );
  return { columnOptions: [...options.values()], columns: selected.map((key) => options.get(key)!) };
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
