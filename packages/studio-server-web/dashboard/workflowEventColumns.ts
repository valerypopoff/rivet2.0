import { WORKFLOW_EVENT_DEFAULT_COLUMNS } from '../../studio-server-shared/workflow-events-types';
import { decodeEventColumn } from './workflowEventsQuery';
import { workflowEventColumnLabel } from '../../studio-server-shared/workflow-events-presentation';
export {
  timeBucketColumn,
  workflowEventColumnLabel,
  workflowEventColumnValue,
  workflowEventCellText,
  workflowEventGroupLabel,
  summaryTable,
} from '../../studio-server-shared/workflow-events-presentation';

/** Keep selected fields available even if the latest discovery sample omits them. */
export function workflowEventColumns(fields: { name: string }[], selected: string[], timeZone?: string) {
  const keys = new Set([...WORKFLOW_EVENT_DEFAULT_COLUMNS, ...fields.map((field) => field.name), ...selected]);
  const options = new Map(
    [...keys].map((value) => {
      const field = decodeEventColumn(value);
      return [
        value,
        { value, field, label: field === 'time' && timeZone ? `Time (${timeZone})` : workflowEventColumnLabel(field) },
      ];
    }),
  );
  return { columnOptions: [...options.values()], columns: selected.map((key) => options.get(key)!) };
}
