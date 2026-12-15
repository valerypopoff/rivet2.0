import Button from '@atlaskit/button';
import type { useSavedEventDefinitions } from './useSavedWorkflowEventQueries';
import { WorkflowEventSelect } from './WorkflowEventSelect';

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
      <div className="workflow-events-controls">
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
        <label>
          Query name
          <input
            value={saved.name}
            onChange={(e) => saved.setName(e.target.value)}
            maxLength={100}
            disabled={saved.disabled}
          />
        </label>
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
