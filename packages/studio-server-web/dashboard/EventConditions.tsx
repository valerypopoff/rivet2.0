import Button from '@atlaskit/button';
import type { CombineField } from '../../studio-server-shared/workflow-events-combine';
import { createContext, useContext, useMemo, useState } from 'react';
import {
  matchesEventVariable,
  isEventVariableRef,
  WORKFLOW_EVENT_RUN_RESULT_LABELS,
  type WorkflowEventVariable,
} from '../../studio-server-shared/workflow-events-types';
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
import {
  eventFilterListText,
  eventListValues,
  parseEventFilterList,
  supportsEventOperator,
  conditionOperators,
} from './workflowEventConditions';

const runOutcomes = Object.entries(WORKFLOW_EVENT_RUN_RESULT_LABELS).map(([name, label]) => ({ name, label }));
export const EventVariablesContext = createContext<WorkflowEventVariable[]>([]);

export function EventValueEditor(props: ValueEditorProps) {
  const variables = useContext(EventVariablesContext);
  const list = props.type === 'textarea';
  if (!list && props.type !== 'text') return <ValueEditor {...props} />;
  const reference = isEventVariableRef(props.value) ? props.value : undefined;
  const available = variables.filter(({ value }) => matchesEventVariable(value, props.fieldData.type, list));
  // Keep the literal in the same position when variable discovery finishes mid-edit.
  return (
    <>
      {(available.length > 0 || reference) && (
        <WorkflowEventSelect
          label="Condition value source"
          className={reference ? 'rule-value workflow-event-variable' : 'workflow-event-literal'}
          value={reference?.variableId ?? ''}
          placeholder="Variable unavailable"
          options={[{ value: '', label: 'Literal' }, ...available.map(({ id, name }) => ({ value: id, label: name }))]}
          formatOptionLabel={({ value, label }, { context }) =>
            context === 'menu' && value && label === 'Literal' ? (
              <>
                <code>{label}</code> (variable)
              </>
            ) : (
              label
            )
          }
          onChange={(variableId) => props.handleOnChange(variableId ? { variableId, type: props.fieldData.type } : '')}
          disabled={props.disabled}
          menuMinWidth={220}
          searchable
        />
      )}
      {!reference && (list ? <EventListEditor key={props.field} {...props} /> : <ValueEditor {...props} />)}
    </>
  );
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
        props.handleOnChange(parseEventFilterList(event.target.value));
      }}
    />
  );
}

export const conditionControls = {
  actionElement: WorkflowEventQueryAction,
  combinatorSelector: WorkflowEventQuerySelector,
  fieldSelector: WorkflowEventQuerySelector,
  operatorSelector: WorkflowEventQuerySelector,
  valueEditor: EventValueEditor,
  valueSelector: WorkflowEventQuerySelector,
  valueSourceSelector: WorkflowEventQuerySelector,
};

type ConditionField = Field & { type: string; field: CombineField };

function isRunResult(field?: CombineField) {
  return field?.kind === 'metadata' && field.name === 'runResult';
}

export function useConditionBuilder(fields: ConditionField[], query: RuleGroupType) {
  const byName = new Map(fields.map((f) => [f.name, f]));
  // Saved definitions omit UI IDs. Give restored rules stable keys so rerenders keep focus and open menus.
  const prepared = useMemo(() => prepareRuleGroup(query), [query]);
  return {
    fields: fields.map((f) => (isRunResult(f.field) ? { ...f, values: runOutcomes } : f)),
    query: prepared,
    getOperators(name: string) {
      const field = byName.get(name);
      const type = isRunResult(field?.field) ? undefined : field?.type;
      return conditionOperators.filter((op) => supportsEventOperator(op, type));
    },
    getValueEditorType(field: string, operator: string) {
      const input = conditionOperators.find(({ name }) => name === operator)?.input;
      if (input === 'none') return null;
      const multiple = input === 'list';
      if (isRunResult(byName.get(field)?.field)) return multiple ? 'multiselect' : 'select';
      return multiple ? 'textarea' : 'text';
    },
  };
}

export function EventConditions({
  fields,
  query,
  onChange,
}: {
  fields: ConditionField[];
  query: RuleGroupType;
  onChange: (v: RuleGroupType) => void;
}) {
  const builder = useConditionBuilder(fields, query);
  return (
    <QueryBuilder
      {...builder}
      operators={conditionOperators}
      onQueryChange={onChange}
      showNotToggle={false}
      showCloneButtons={false}
      controlElements={conditionControls}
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
    const selected = eventListValues(props.value);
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
