import Button from '@atlaskit/button';
import type { useSavedEventDefinitions } from './useSavedWorkflowEventQueries';
import { WorkflowEventSelect } from './WorkflowEventSelect';

type EventFields = { name: string; description: string };

export function SavedEventFields({
  label,
  value,
  onChange,
  disabled,
}: {
  label: 'Query name' | 'Report name';
  value: EventFields;
  onChange: (patch: Partial<EventFields>) => void;
  disabled: boolean;
}) {
  return (
    <>
      <label>
        {label}
        <input
          value={value.name}
          maxLength={100}
          disabled={disabled}
          placeholder={label === 'Report name' ? 'Name this report' : undefined}
          onChange={(e) => onChange({ name: e.target.value })}
        />
      </label>
      <label className="workflow-events-description">
        Description
        <textarea
          rows={2}
          placeholder="Optional"
          value={value.description}
          onChange={(e) => onChange({ description: e.target.value })}
          disabled={disabled}
        />
      </label>
    </>
  );
}

export function SavedEventQueries({
  saved,
  canSave,
}: {
  saved: ReturnType<typeof useSavedEventDefinitions>;
  canSave: boolean;
}) {
  const disabled = saved.disabled || !!saved.conflict;
  return (
    <div className="workflow-events-saved">
      <div className="workflow-events-controls workflow-events-save-form">
        <label>
          Saved queries
          <WorkflowEventSelect
            label="Saved queries"
            value={saved.selectedId}
            options={[
              { value: '', label: 'Unsaved query' },
              ...saved.queries.map((q) => ({ value: q.id, label: q.name })),
            ]}
            onChange={saved.select}
            disabled={saved.disabled}
            searchable
          />
        </label>
        <SavedEventFields
          label="Query name"
          value={saved.details}
          onChange={saved.updateDetails}
          disabled={saved.disabled}
        />
        <Button onClick={saved.save} isDisabled={disabled || !canSave}>
          {saved.selectedId ? 'Update query' : 'Save query'}
        </Button>
        {saved.selectedId && (
          <Button appearance="danger" onClick={saved.remove} isDisabled={disabled}>
            Delete saved query
          </Button>
        )}
      </div>
      {saved.error && <p role="alert">{saved.error}</p>}
      {saved.saved && <p role="status">Saved queries updated.</p>}
    </div>
  );
}
