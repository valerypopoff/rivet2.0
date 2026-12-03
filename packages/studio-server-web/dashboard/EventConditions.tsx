import { WORKFLOW_EVENT_RUN_RESULT_LABELS } from '../../studio-server-shared/workflow-events-types';
import { QueryBuilder, type RuleGroupType, type Field } from 'react-querybuilder';
import { WorkflowEventQueryAction, WorkflowEventQuerySelector } from './WorkflowEventSelect';
const runOutcomes = Object.entries(WORKFLOW_EVENT_RUN_RESULT_LABELS).map(([name, label]) => ({ name, label }));
const operators = [
  ['=', 'equals'],
  ['!=', 'does not equal'],
  ['in', 'is one of'],
  ['notIn', 'is not one of'],
  ['>', 'greater than'],
  ['>=', 'at least'],
  ['<', 'less than'],
  ['<=', 'at most'],
  ['contains', 'contains'],
  ['beginsWith', 'starts with'],
  ['endsWith', 'ends with'],
  ['missing', 'is missing'],
  ['exists', 'exists'],
  ['null', 'is null'],
  ['notNull', 'is not null'],
].map(([name, label]) => ({ name: name!, label: label! }));

export function EventConditions({
  fields,
  query,
  onChange,
  typedOperators = false,
  isRunResult = (f) => f === '{"kind":"metadata","name":"runResult"}',
}: {
  fields: (Field & { type: string })[];
  typedOperators?: boolean;
  query: RuleGroupType;
  onChange: (v: RuleGroupType) => void;
  isRunResult?: (field: string) => boolean;
}) {
  return (
    <QueryBuilder
      fields={fields.map((f) => (isRunResult(f.name) ? { ...f, values: runOutcomes } : f))}
      operators={operators}
      query={query}
      onQueryChange={onChange}
      showNotToggle={false}
      showCloneButtons={false}
      controlElements={{
        actionElement: WorkflowEventQueryAction,
        combinatorSelector: WorkflowEventQuerySelector,
        fieldSelector: WorkflowEventQuerySelector,
        operatorSelector: WorkflowEventQuerySelector,
        valueSelector: WorkflowEventQuerySelector,
        valueSourceSelector: WorkflowEventQuerySelector,
      }}
      getOperators={(name) => {
        const outcome = isRunResult(name);
        if (!typedOperators && !outcome) return operators;
        const type = fields.find((f) => f.name === name)?.type;
        return operators.filter((op) => {
          if (['>', '>=', '<', '<='].includes(op.name)) return type === 'number' && !outcome;
          if (['contains', 'beginsWith', 'endsWith'].includes(op.name)) return type === 'string' && !outcome;
          return true;
        });
      }}
      getValueEditorType={(field, operator) =>
        ['missing', 'exists', 'null', 'notNull'].includes(operator)
          ? null
          : isRunResult(field)
            ? ['in', 'notIn'].includes(operator)
              ? 'multiselect'
              : 'select'
            : 'text'
      }
    />
  );
}
