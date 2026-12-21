import {
  QueryBuilder,
  toFlatOptionArray,
  type FieldSelectorProps,
  type OperatorSelectorProps,
  type RuleGroupType,
  type ValueEditorProps,
} from 'react-querybuilder';
import {
  maxHistoryDays,
  type DistinctHistoryRule,
  type TypedField,
} from '../../studio-server-shared/workflow-events-types';
import { conditionControls, EventValueEditor, useConditionBuilder } from './EventConditions';
import { WorkflowEventsSection } from './WorkflowEventsSection';
import { WorkflowEventSelect } from './WorkflowEventSelect';
import { defaultHistoryDays } from './workflowEventConditions';

const empty: RuleGroupType = { combinator: 'and', rules: [] };
type Kind = DistinctHistoryRule['kind'];
const appeared: { value: Kind; label: string; negative?: Kind }[] = [
  { value: 'first', label: 'For the first time' },
  { value: 'returning', label: 'Sometime before' },
  { value: 'previous', label: 'In the previous period', negative: 'notPrevious' },
  { value: 'active', label: 'In the previous N days', negative: 'inactive' },
];
const absent = appeared.flatMap(({ negative, label }) => (negative ? [{ value: negative, label }] : []));
const historyOperators = [...appeared, ...absent].map(({ value, label }) => ({ name: value, label }));
const historyPeriod = (operator = '') => appeared.find((p) => p.value === operator || p.negative === operator);

function DistinctField({ options }: FieldSelectorProps) {
  return <code>{toFlatOptionArray(options)[0]?.label}</code>;
}

// Appearance rules share one menu entry per polarity, with a separate period picker.
function ValueOperator({ options, value, handleOnChange, disabled }: OperatorSelectorProps) {
  const period = historyPeriod(value);
  const negative = period && value === period.negative;
  const comparisons = toFlatOptionArray(options)
    .filter(({ name }) => !historyPeriod(name))
    .map(({ name, label }) => ({ value: name, label }));
  return (
    <>
      <WorkflowEventSelect
        label="Value operator"
        placeholder="Choose operator"
        className="rule-operators"
        menuMinWidth={180}
        searchable
        options={[
          { value: period?.value ?? 'first', label: 'Appeared' },
          { value: period?.negative ?? 'notPrevious', label: 'Did not appear' },
          ...comparisons,
        ]}
        value={value ?? ''}
        onChange={handleOnChange}
        disabled={disabled}
      />
      {period && (
        <WorkflowEventSelect
          label="Appearance period"
          className="rule-operators"
          options={negative ? absent : appeared}
          formatOptionLabel={(option, { context }) => {
            if (context === 'menu') return option.label;
            return period.value === 'active' ? 'in the previous' : option.label.toLowerCase();
          }}
          menuMinWidth={215}
          value={value ?? ''}
          onChange={handleOnChange}
          disabled={disabled}
        />
      )}
    </>
  );
}

function ValueConditionEditor(props: ValueEditorProps) {
  const { value, handleOnChange, disabled, operator } = props;
  const period = historyPeriod(operator);
  if (!period) return <EventValueEditor {...props} />;
  if (period.value !== 'active') return null;
  return (
    <div className="workflow-events-lookback">
      <input
        aria-label="Days"
        type="number"
        min={1}
        max={maxHistoryDays}
        step={1}
        value={value.days}
        disabled={disabled}
        onChange={(event) => handleOnChange({ days: event.target.value })}
      />
      {Number(value.days) === 1 ? 'day' : 'days'}
    </div>
  );
}

export function ValueConditions({
  field,
  label,
  type,
  query = empty,
  retentionDays,
  onChange,
}: TypedField & {
  label: string;
  query?: RuleGroupType;
  retentionDays?: number;
  onChange: (value: RuleGroupType) => void;
}) {
  const builder = useConditionBuilder([{ name: 'distinct', field, type, label }], query);
  const comparisons = builder.getOperators('distinct').filter((op) => op.input !== 'none');
  return (
    <WorkflowEventsSection title="Value conditions" className="workflow-events-conditions workflow-events-history">
      <QueryBuilder
        fields={builder.fields}
        operators={[...historyOperators, ...comparisons]}
        query={builder.query}
        onQueryChange={onChange}
        getValueEditorType={builder.getValueEditorType}
        resetOnOperatorChange
        getDefaultValue={({ operator, value }) => {
          // Keep the lookback when toggling polarity. Never turn it into a comparison operand.
          if (historyPeriod(operator)) return { days: value?.days ?? defaultHistoryDays };
          return value?.days === undefined ? value ?? '' : '';
        }}
        controlElements={{
          ...conditionControls,
          fieldSelector: DistinctField,
          operatorSelector: ValueOperator,
          valueEditor: ValueConditionEditor,
        }}
      />
      <p>
        {query.rules.length ? (
          <>
            Rules apply to distinct values in each group. Appearance checks use retained matching events.
            {retentionDays && ` Retention is set to ${retentionDays} ${retentionDays === 1 ? 'day' : 'days'}.`}
          </>
        ) : (
          'With no rules, every distinct value is counted.'
        )}
      </p>
    </WorkflowEventsSection>
  );
}
