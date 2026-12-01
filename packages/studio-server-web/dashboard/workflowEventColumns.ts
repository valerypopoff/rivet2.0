import {
  WORKFLOW_EVENT_DEFAULT_COLUMNS,
  WORKFLOW_EVENT_RUN_FIELD_LABELS,
  type WorkflowEventColumn,
  type WorkflowEventQueryResult,
  type WorkflowEventRow,
} from '../../studio-server-shared/workflow-events-types';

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

export const basicWorkflowEventColumns = WORKFLOW_EVENT_DEFAULT_COLUMNS.map((value) => ({
  value,
  label: workflowEventColumnLabel(value),
}));

/** Keep the table and exported cells bound to the same historical event values. */
export function workflowEventColumnValue(row: WorkflowEventRow, column: WorkflowEventColumn): unknown {
  if (column === 'time') return row.recordedAt;
  if (column === 'event') return row.eventName;
  if (column === 'project') return String(row.metadata.projectName ?? row.projectId);
  return column.kind === 'metadata'
    ? ({ ...row.metadata, ...row } as Record<string, unknown>)[column.name]
    : column.path.reduce<unknown>(
        (item, key) =>
          item && typeof item === 'object' && Object.hasOwn(item, key)
            ? (item as Record<string, unknown>)[key]
            : undefined,
        row.data,
      );
}

export function workflowEventGroupLabel(keys: WorkflowEventQueryResult['groups'][number]['keys']): string {
  return keys.length
    ? keys.map((key) => `${key.type}: ${JSON.stringify(key.value)}`).join(' / ')
    : 'All matching events';
}
