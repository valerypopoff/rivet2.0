import {
  WORKFLOW_EVENT_DEFAULT_COLUMNS,
  WORKFLOW_EVENT_RUN_FIELD_LABELS,
  type WorkflowEventColumn,
  type WorkflowEventQueryResult,
  type WorkflowEventRow,
} from '../../studio-server-shared/workflow-events-types';
import { decodeEventColumn } from './workflowEventsQuery';

export function workflowEventColumnLabel(column: WorkflowEventColumn): string {
  if (column === 'time') return 'Time (UTC)';
  if (column === 'event') return 'Event';
  if (column === 'project') return 'Project';
  return column.kind === 'metadata'
    ? column.name === 'runDurationMs'
      ? 'Run time'
      : column.name === 'runResult'
        ? WORKFLOW_EVENT_RUN_FIELD_LABELS.runResult
        : column.name
    : `Data: ${column.path.join(' › ')}`;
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

export function workflowEventGroupLabel(keys: WorkflowEventQueryResult['groups'][number]['keys']): string {
  return keys.length
    ? keys.map((key) => `${key.type}: ${JSON.stringify(key.value)}`).join(' / ')
    : 'All matching events';
}
