import { createContext, useContext, useEffect, useId, useRef } from 'react';
import Select, { components, type SelectProps } from '@atlaskit/select';

// Portaled options need to inherit the same theme as the web app card.
export const WorkflowEventSelectPortal = createContext<HTMLElement | null>(null);
export const WorkflowEventSelectMenuContext = createContext<(open: boolean) => void>(() => {});

export type WorkflowEventOption = { value: string; label: string; isDisabled?: boolean };

/** All explorer menus live above the modal and consume Escape before the dialog does. */
export function WorkflowEventPicker<Multi extends boolean = false>({
  menuMinWidth,
  ...props
}: SelectProps<WorkflowEventOption, Multi> & { menuMinWidth?: number }) {
  const id = useId();
  const portal = useContext(WorkflowEventSelectPortal);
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
      menuPlacement="auto"
      {...props}
      classNamePrefix="workflow-event-select"
      components={{ Input: components.Input, ...props.components }}
      menuPortalTarget={portal ?? document.body}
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
