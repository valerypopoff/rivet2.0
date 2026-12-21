import Button from '@atlaskit/button';
import equal from 'fast-deep-equal';
import DeleteIcon from 'majesticons/line/delete-bin-line.svg?react';
import { useEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import {
  eventValueType,
  scalarTypes,
  type WorkflowEventVariable,
} from '../../studio-server-shared/workflow-events-types';
import { eventVariablesResource } from './appSettingsApi';
import { useSettingsFormResource } from './app-settings/useSettingsFormResource';
import { EventVariablesContext } from './EventConditions';
import { SegmentedControl, SegmentedControlButton } from './SegmentedControl';
import { useWorkflowEventResource } from './useSavedWorkflowEventQueries';
import type { WorkflowEventAccess } from './useWorkflowEventsController';
import { WorkflowEventSelect } from './WorkflowEventSelect';
import { eventFilterListText, parseEventFilterList, parseEventLiteral } from './workflowEventConditions';
import { newWorkflowEventQueryId } from './workflowEventsQuery';

const empty: WorkflowEventVariable[] = [];
const panels = [
  { name: 'events', label: 'Events' },
  { name: 'analytics', label: 'Entity analytics' },
  { name: 'variables', label: 'Variables' },
] as const;
export type WorkflowEventPanel = (typeof panels)[number]['name'];

function useVariableLibrary(access: WorkflowEventAccess, enabled: boolean) {
  return useSettingsFormResource({
    resource: useWorkflowEventResource(eventVariablesResource, access),
    enabled,
    defaultForm: empty,
    toForm: ({ variables }) => variables,
  });
}

// One library per modal opening. Switching tabs preserves the draft, but only
// saved variables appear in the query builders.
export function WorkflowEventPanels({
  access,
  canUseVariables,
  active,
  onSwitch,
  onClose,
  contentRef,
  children,
}: {
  access: WorkflowEventAccess;
  canUseVariables: boolean | null;
  active: WorkflowEventPanel;
  onSwitch(panel: WorkflowEventPanel): void;
  onClose(): void;
  contentRef: Ref<HTMLDivElement>;
  children: ReactNode;
}) {
  const [denied, setDenied] = useState(false);
  useEffect(() => access.onDenied(() => setDenied(true)), [access]);
  const allowed = !!canUseVariables && !denied;
  const library = useVariableLibrary(access, allowed);
  const editing = active === 'variables';
  const loadError = denied || canUseVariables === false ? 'Variables are unavailable on this server.' : library.error;
  return (
    <>
      <div className="project-settings-modal-header-row">
        <h2 className="project-settings-modal-title">Workflow events</h2>
        <SegmentedControl label="Workflow events mode">
          {panels.map(({ name, label }) => {
            if (name === 'variables' && !allowed && !editing) return null;
            return (
              <SegmentedControlButton
                key={name}
                aria-label={name === 'events' ? 'Events mode' : undefined}
                selected={name === active}
                disabled={library.saving}
                onClick={() => onSwitch(name)}
              >
                {label}
              </SegmentedControlButton>
            );
          })}
        </SegmentedControl>
        <button
          type="button"
          className="project-settings-close-button"
          aria-label="Close workflow events"
          onClick={onClose}
        >
          ×
        </button>
      </div>
      <div className="workflow-events-content" ref={contentRef}>
        {allowed && library.loaded && <VariableEditor active={editing} library={library} />}
        {editing &&
          (!allowed || !library.loaded) &&
          (loadError ? <p role="alert">{loadError}</p> : <p role="status">Loading variables…</p>)}
        {!editing && (
          <EventVariablesContext.Provider value={allowed ? library.baseline : empty}>
            {children}
          </EventVariablesContext.Provider>
        )}
      </div>
    </>
  );
}

const types = scalarTypes.flatMap((type) => {
  const label = type[0]!.toUpperCase() + type.slice(1);
  return [
    { value: type, type, list: false, label },
    { value: type + '[]', type, list: true, label: label + ' list' },
  ];
});

function variableDraft(variable?: WorkflowEventVariable) {
  const value = variable?.value ?? '';
  const list = Array.isArray(value);
  return {
    variable,
    name: variable?.name ?? '',
    type: eventValueType(value),
    list,
    text: list ? eventFilterListText(value) : String(value),
  };
}

function VariableEditor({ active, library }: { active: boolean; library: ReturnType<typeof useVariableLibrary> }) {
  const { baseline: variables, saving } = library;
  const [draft, setDraft] = useState(() => variableDraft(variables[0]));
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const nameInput = useRef<HTMLInputElement>(null);
  const selectedRow = useRef<HTMLButtonElement>(null);
  const { variable, name, type, list, text } = draft;
  useEffect(() => {
    if (active) selectedRow.current?.scrollIntoView({ block: 'nearest' });
  }, [active, variable, search]);
  if (!active) return null;
  const current = variable && variables.find((v) => v.id === variable.id);
  const conflict = !equal(variable, current);
  const filter = search.trim().toLowerCase();
  const visible = filter ? variables.filter((v) => v.name.toLowerCase().includes(filter)) : variables;
  function edit(next: typeof draft) {
    library.clearFeedback();
    setError('');
    setDraft(next);
  }
  async function submit(remove = false) {
    if (saving || conflict) return;
    setError('');
    try {
      const id = variable?.id ?? newWorkflowEventQueryId();
      const next = variables.filter((v) => v.id !== id);
      if (!remove) {
        if (!name.trim()) throw new Error('Enter a variable name.');
        if (next.some((v) => v.name.toLowerCase() === name.trim().toLowerCase()))
          throw new Error('Choose a unique variable name.');
        const value = parseEventLiteral(list ? parseEventFilterList(text, true) : text, type, list);
        next.push({ id, name: name.trim(), value });
        next.sort((a, b) => a.name.localeCompare(b.name));
      }
      const saved = await library.save({ variables: next });
      if (saved) {
        setSearch('');
        setDraft(variableDraft(saved.variables.find((v) => v.id === id)));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the variable.');
    }
  }
  return (
    <section className="workflow-event-variables" aria-label="Workflow event variables">
      <div className="event-variable-library">
        <div className="event-variable-heading">
          <h3>Saved variables</h3>
          {(variables.length > 0 || variable) && (
            <Button
              spacing="compact"
              aria-label="New variable"
              isDisabled={saving}
              onClick={() => {
                setSearch('');
                if (variable) edit(variableDraft());
                nameInput.current?.focus();
              }}
            >
              + New
            </Button>
          )}
        </div>
        {variables.length === 0 && <p>Reuse variables across queries, reports and web apps.</p>}
        {(variables.length >= 8 || search) && (
          <input
            type="search"
            aria-label="Find a variable"
            placeholder="Find a variable…"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        )}
        <div className="event-variable-list">
          {filter && !visible.length && <p>No matching variables.</p>}
          {visible.map((v) => (
            <button
              key={v.id}
              ref={variable?.id === v.id ? selectedRow : undefined}
              type="button"
              disabled={saving}
              title={v.name}
              aria-pressed={variable?.id === v.id}
              onClick={() => edit(variableDraft(v))}
            >
              <code>{v.name}</code>
              <span>
                {eventValueType(v.value)}
                {Array.isArray(v.value) && ' list · ' + v.value.length}
              </span>
            </button>
          ))}
        </div>
      </div>
      <div className="event-variable-editor">
        <div className="event-variable-heading">
          <h3>{variable ? 'Edit variable' : 'New variable'}</h3>
          {variable && (
            <Button
              appearance="subtle"
              spacing="compact"
              className="event-variable-delete"
              aria-label="Delete variable"
              iconBefore={<DeleteIcon aria-hidden="true" />}
              isDisabled={saving || conflict}
              onClick={() => submit(true)}
            >
              Delete
            </Button>
          )}
        </div>
        <div className="workflow-events-controls event-variable-fields">
          <label>
            Name
            <input
              ref={nameInput}
              aria-label="Variable name"
              placeholder="e.g. Test players"
              value={name}
              maxLength={100}
              disabled={saving}
              onChange={(e) => edit({ ...draft, name: e.target.value })}
            />
          </label>
          <label>
            Type
            <WorkflowEventSelect
              label="Variable type"
              value={type + (list ? '[]' : '')}
              options={types}
              disabled={saving}
              onChange={(key) => {
                const choice = types.find((option) => option.value === key)!;
                // Match the condition editor. Keep a scalar as one item and unwrap the first list item.
                let value = text;
                if (list !== choice.list)
                  value = list ? parseEventFilterList(text, true)[0] ?? '' : eventFilterListText(text);
                if (choice.type === 'boolean' && !choice.list) value = String(value === 'true');
                edit({
                  ...draft,
                  type: choice.type,
                  list: choice.list,
                  text: value,
                });
              }}
            />
          </label>
          <label className="event-variable-value">
            {list ? 'Values' : 'Value'}
            {list || type === 'string' ? (
              <textarea
                aria-label={list ? 'Values' : 'Value'}
                rows={list ? 5 : 1}
                value={text}
                placeholder={list ? 'One value per line, or comma-separated' : undefined}
                onChange={(e) => edit({ ...draft, text: e.target.value })}
                disabled={saving}
              />
            ) : type === 'boolean' ? (
              <WorkflowEventSelect
                label="Variable value"
                value={text}
                options={['true', 'false'].map((value) => ({ value, label: value }))}
                disabled={saving}
                onChange={(value) => edit({ ...draft, text: value })}
              />
            ) : (
              <input value={text} disabled={saving} onChange={(e) => edit({ ...draft, text: e.target.value })} />
            )}
          </label>
        </div>
        <p>
          {list ? (
            <>
              Select <strong>is one of</strong> or <strong>is not one of</strong>, then open <strong>Literal</strong>.
              Up to 100 values.
            </>
          ) : (
            <>
              Choose this variable from <strong>Literal</strong> in a condition.
            </>
          )}
        </p>
        {conflict ? (
          <p role="alert">
            {current
              ? 'This variable changed in another session. Select it again to reload it.'
              : 'This variable was deleted in another session.'}
          </p>
        ) : (
          (error || library.error) && <p role="alert">{error || library.error}</p>
        )}
        <div className="workflow-events-controls event-variable-actions">
          {library.saved && <span role="status">Variables saved.</span>}
          {conflict ? (
            <Button
              appearance="primary"
              isDisabled={saving}
              onClick={() => {
                edit({ ...draft, variable: undefined });
                nameInput.current?.select();
              }}
            >
              Keep draft as new
            </Button>
          ) : (
            <Button appearance="primary" isDisabled={saving || !name.trim()} onClick={() => submit()}>
              {variable ? 'Update variable' : 'Save variable'}
            </Button>
          )}
        </div>
      </div>
    </section>
  );
}
