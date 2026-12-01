import { createContext, useContext, useId } from 'react';
import Select, { components } from '@atlaskit/select';
import { toFlatOptionArray, type ValueSelectorProps } from 'react-querybuilder';

export const WorkflowEventSelectMenuContext = createContext<(open: boolean) => void>(() => {});

type Option = { value: string; label: string; isDisabled?: boolean };

export function WorkflowEventSelect({
  label,
  value,
  options,
  onChange,
  disabled = false,
  searchable = false,
  className,
}: {
  label: string;
  value: string;
  options: Option[];
  onChange(value: string): void;
  disabled?: boolean;
  searchable?: boolean;
  className?: string;
}) {
  const id = useId();
  const onMenuChange = useContext(WorkflowEventSelectMenuContext);
  return (
    <Select<Option>
      inputId={id}
      aria-label={label}
      className={`workflow-event-select ${className ?? ''}`}
      classNamePrefix="workflow-event-select"
      components={{ Input: components.Input }}
      options={options}
      value={options.find((option) => option.value === value) ?? null}
      onChange={(option) => {
        if (option) onChange(option.value);
      }}
      isDisabled={disabled}
      isSearchable={searchable}
      menuPlacement="auto"
      menuPortalTarget={document.body}
      menuPosition="fixed"
      styles={{ menuPortal: (base) => ({ ...base, zIndex: 20000 }) }}
      onMenuOpen={() => onMenuChange(true)}
      onMenuClose={() => onMenuChange(false)}
    />
  );
}

/** Keep query-builder selectors on the same control as the explorer's own fields. */
export function WorkflowEventQuerySelector(props: ValueSelectorProps) {
  return (
    <WorkflowEventSelect
      label={props.title ?? 'Choose option'}
      value={props.value ?? ''}
      options={toFlatOptionArray(props.options).map((option) => ({
        value: option.name,
        label: option.label,
        isDisabled: option.disabled,
      }))}
      onChange={props.handleOnChange}
      disabled={props.disabled}
      searchable
      className={props.className}
    />
  );
}
