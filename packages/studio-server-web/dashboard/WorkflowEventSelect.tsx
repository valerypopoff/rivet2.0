import { createContext, useContext, useEffect, useId, useRef } from 'react';
import Select, { components, type SelectProps } from '@atlaskit/select';
import Button from '@atlaskit/button';
import { toFlatOptionArray, type ActionProps, type ValueSelectorProps } from 'react-querybuilder';

export const WorkflowEventSelectMenuContext = createContext<(open: boolean) => void>(() => {});

export type WorkflowEventOption = { value: string; label: string; isDisabled?: boolean };

/** All explorer menus live above the modal and consume Escape before the dialog does. */
export function WorkflowEventPicker<Multi extends boolean = false>({
  menuMinWidth,
  ...props
}: SelectProps<WorkflowEventOption, Multi> & { menuMinWidth?: number }) {
  const id = useId();
  const onMenuChange = useContext(WorkflowEventSelectMenuContext);
  const open = useRef(false);
  const setOpen = (value: boolean) => {
    open.current = value;
    onMenuChange(value);
  };
  useEffect(
    () => () => {
      if (open.current) onMenuChange(false);
    },
    [onMenuChange],
  );
  return (
    <Select<WorkflowEventOption, Multi>
      inputId={id}
      {...props}
      classNamePrefix="workflow-event-select"
      components={{ Input: components.Input, ...props.components }}
      menuPlacement="auto"
      menuPortalTarget={document.body}
      menuPosition="fixed"
      styles={{
        menuPortal: (base, { rect }) => {
          if (!menuMinWidth) return { ...base, zIndex: 20000 };
          // Inline terms can be much narrower than their options, even at the right edge.
          const width = Math.min(Math.max(rect.width, menuMinWidth), window.innerWidth - 16);
          return { ...base, zIndex: 20000, width, left: Math.min(rect.left, window.innerWidth - width - 8) };
        },
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && open.current) event.stopPropagation();
      }}
      onMenuOpen={() => setOpen(true)}
      onMenuClose={() => setOpen(false)}
    />
  );
}

export function WorkflowEventSelect({
  label,
  value,
  options,
  onChange,
  disabled = false,
  searchable = false,
  className,
  ...picker
}: {
  label: string;
  value: string;
  options: WorkflowEventOption[];
  onChange(value: string): void;
  disabled?: boolean;
  searchable?: boolean;
  className?: string;
  menuMinWidth?: number;
} & Pick<SelectProps<WorkflowEventOption, false>, 'placeholder' | 'formatOptionLabel'>) {
  return (
    <WorkflowEventPicker
      {...picker}
      aria-label={label}
      className={`workflow-event-select ${className ?? ''}`}
      options={options}
      value={options.find((option) => option.value === value) ?? null}
      onChange={(option) => {
        if (option) onChange(option.value);
      }}
      isDisabled={disabled}
      isSearchable={searchable}
    />
  );
}

/** Keep query-builder selectors on the same control as the explorer's own fields. */
export function WorkflowEventQuerySelector(props: ValueSelectorProps) {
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
