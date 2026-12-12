import { useMemo, useState } from 'react';
import { WORKFLOW_EVENT_RUN_RESULT_LABELS } from '../../studio-server-shared/workflow-events-types';
import {
  prepareRuleGroup,
  QueryBuilder,
  ValueEditor,
  type RuleGroupType,
  type Field,
  type ValueEditorProps,
} from 'react-querybuilder';
import { WorkflowEventQueryAction, WorkflowEventQuerySelector } from './WorkflowEventSelect';
import { eventFilterListText, eventFilterValues } from './workflowEventsQuery';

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

function EventValueEditor(props: ValueEditorProps) {
  return props.type === 'textarea' ? <EventListEditor key={props.field} {...props} /> : <ValueEditor {...props} />;
}

function EventListEditor(props: ValueEditorProps) {
  // Keep the user's separators until the rule is replaced. Normalizing on blur can move the button being clicked.
  const [text, setText] = useState(() => eventFilterListText(props.value ?? ''));
  return (
    <textarea
      className={props.className}
      data-testid={props.testID}
      title="Use a JSON string on its own line to keep literal commas, line breaks or an empty value."
      aria-label={props.title}
      disabled={props.disabled}
      placeholder="One value per line, or comma-separated"
      rows={Math.max(2, text.split('\n', 8).length)}
      value={text}
      onChange={(event) => {
        setText(event.target.value);
        // Query Builder uses the first entry when switching from a list to a scalar.
        props.handleOnChange(eventFilterValues(event.target.value));
      }}
    />
  );
}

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
  // Saved definitions omit UI IDs. Give restored rules stable keys so rerenders keep focus and open menus.
  const prepared = useMemo(() => prepareRuleGroup(query), [query]);
  return (
    <QueryBuilder
      fields={fields.map((f) => (isRunResult(f.name) ? { ...f, values: runOutcomes } : f))}
      operators={operators}
      query={prepared}
      onQueryChange={onChange}
      showNotToggle={false}
      showCloneButtons={false}
      controlElements={{
        actionElement: WorkflowEventQueryAction,
        combinatorSelector: WorkflowEventQuerySelector,
        fieldSelector: WorkflowEventQuerySelector,
        operatorSelector: WorkflowEventQuerySelector,
        valueEditor: EventValueEditor,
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
      getValueEditorType={(field, operator) => {
        if (['missing', 'exists', 'null', 'notNull'].includes(operator)) return null;
        const multiple = operator === 'in' || operator === 'notIn';
        if (isRunResult(field)) return multiple ? 'multiselect' : 'select';
        return multiple ? 'textarea' : 'text';
      }}
    />
  );
}
