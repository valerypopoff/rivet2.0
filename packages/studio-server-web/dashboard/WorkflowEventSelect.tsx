import { createContext, useContext, useId, useRef } from 'react';
import Select, { components } from '@atlaskit/select';
import Button from '@atlaskit/button';
import { toFlatOptionArray, type ActionProps, type ValueSelectorProps } from 'react-querybuilder';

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
  const menuOpen = useRef(false);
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
      onKeyDown={(event) => {
        if (event.key === 'Escape' && menuOpen.current) event.stopPropagation();
      }}
      onMenuOpen={() => {
        menuOpen.current = true;
        onMenuChange(true);
      }}
      onMenuClose={() => {
        menuOpen.current = false;
        onMenuChange(false);
      }}
    />
  );
}

/** Keep query-builder selectors on the same control as the explorer's own fields. */
export function WorkflowEventQuerySelector(props: ValueSelectorProps) {
  const id = useId();
  const onMenuChange = useContext(WorkflowEventSelectMenuContext);
  const menuOpen = useRef(false);
  if (props.multiple) {
    const options = toFlatOptionArray(props.options).map((option) => ({
      value: option.name,
      label: option.label,
      isDisabled: option.disabled,
    }));
    const selected = Array.isArray(props.value) ? props.value : String(props.value ?? '').split(',');
    return (
      <Select<Option, true>
        inputId={id}
        aria-label={props.title ?? 'Choose option'}
        isMulti
        closeMenuOnSelect={false}
        className={`workflow-event-select ${props.className ?? ''}`}
        classNamePrefix="workflow-event-select"
        options={options}
        value={options.filter((option) => selected.includes(option.value))}
        onChange={(values) => props.handleOnChange(values.map((value) => value.value))}
        isDisabled={props.disabled}
        menuPortalTarget={document.body}
        menuPosition="fixed"
        menuPlacement="auto"
        styles={{ menuPortal: (base) => ({ ...base, zIndex: 20000 }) }}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && menuOpen.current) event.stopPropagation();
        }}
        onMenuOpen={() => {
          menuOpen.current = true;
          onMenuChange(true);
        }}
        onMenuClose={() => {
          menuOpen.current = false;
          onMenuChange(false);
        }}
      />
    );
  }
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

/** Keep all query-builder actions on the same button as the rest of the explorer. */
export function WorkflowEventQueryAction({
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
