import Button from '@atlaskit/button';
import { useMemo, useState } from 'react';
import { WORKFLOW_EVENT_RUN_RESULT_LABELS } from '../../studio-server-shared/workflow-events-types';
import {
  toFlatOptionArray,
  type ActionProps,
  type ValueSelectorProps,
  prepareRuleGroup,
  QueryBuilder,
  ValueEditor,
  type RuleGroupType,
  type Field,
  type ValueEditorProps,
} from 'react-querybuilder';
import { WorkflowEventPicker, WorkflowEventSelect } from './WorkflowEventSelect';
import { eventFilterListText, eventFilterValues, supportsEventOperator } from './workflowEventsQuery';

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
  isRunResult = (f) => f === '{"kind":"metadata","name":"runResult"}',
}: {
  fields: (Field & { type: string })[];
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
        const type = isRunResult(name) ? undefined : fields.find((f) => f.name === name)?.type;
        return operators.filter((op) => supportsEventOperator(op.name, type));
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

/** Keep query-builder selectors on the same control as the explorer's own fields. */
function WorkflowEventQuerySelector(props: ValueSelectorProps) {
  const options = toFlatOptionArray(props.options).map((option) => ({
    value: option.name,
    label: option.label,
    isDisabled: option.disabled,
  }));
  if (props.multiple) {
    const selected = Array.isArray(props.value) ? props.value : String(props.value ?? '').split(',');
    return (
      <WorkflowEventPicker<true>
        aria-label={props.title ?? 'Choose option'}
        isMulti
        closeMenuOnSelect={false}
        className={`workflow-event-select ${props.className ?? ''}`}
        options={options}
        value={options.filter((option) => selected.includes(option.value))}
        onChange={(values) => props.handleOnChange(values.map((value) => value.value))}
        isDisabled={props.disabled}
      />
    );
  }
  return (
    <WorkflowEventSelect
      label={props.title ?? 'Choose option'}
      value={props.value ?? ''}
      options={options}
      onChange={props.handleOnChange}
      disabled={props.disabled}
      searchable
      className={props.className}
    />
  );
}

/** Keep all query-builder actions on the same button as the rest of the explorer. */
function WorkflowEventQueryAction({
  className,
  disabled,
  disabledTranslation,
  handleOnClick,
  label,
  testID,
  title,
}: ActionProps) {
  const translation = disabled && disabledTranslation ? disabledTranslation : { label, title };
  return (
    <Button
      className={className}
      isDisabled={disabled && !disabledTranslation}
      onClick={(event) => handleOnClick(event)}
      testId={testID}
      title={translation.title}
    >
      {translation.label}
    </Button>
  );
}
