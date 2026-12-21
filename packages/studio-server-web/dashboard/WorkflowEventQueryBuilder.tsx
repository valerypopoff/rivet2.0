import { useEffect, useRef, useState } from 'react';
import Button, { LoadingButton } from '@atlaskit/button';
import ModalDialog, { ModalBody } from '@atlaskit/modal-dialog';
import { WorkflowEventFilters } from './WorkflowEventFilters';
import { useCustomFieldInput } from './WorkflowEventCustomFields';
import { WorkflowEventPeriod, WorkflowEventSplit } from './WorkflowEventPeriod';
import { WorkflowEventSelectMenuContext } from './WorkflowEventSelect';
import { useWorkflowEventDiscovery } from './useWorkflowEventDiscovery';
import { buildNodeQuery, restoreNodeQuery, type NodeQueryDraft } from './workflowEventNodeQuery';
import { clearEventConditions, conditionFields } from './workflowEventConditions';
import { encodeEventField, selectedDataFields, workflowEventFields } from './workflowEventFields';
import './WorkflowEventsModal.css';

type Props = { query: string; onApply: (query: string) => void; onClose: () => void };

export default function WorkflowEventQueryBuilder({ query, onApply, onClose }: Props) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [initial, setInitial] = useState(() => {
    try {
      return restoreNodeQuery(query);
    } catch {
      return null;
    }
  });
  return (
    <ModalDialog
      testId="workflow-events-modal"
      label="Build event query"
      onClose={onClose}
      shouldCloseOnEscapePress={!menuOpen}
    >
      <ModalBody>
        <WorkflowEventSelectMenuContext.Provider value={setMenuOpen}>
          <div className="workflow-events event-query-builder">
            <header>
              <h2>Build event query</h2>
              <button type="button" aria-label="Close query builder" onClick={onClose}>
                ×
              </button>
            </header>
            {initial ? (
              <QueryForm initial={initial} onApply={onApply} onClose={onClose} />
            ) : (
              <div className="workflow-events-content">
                <p>
                  This query contains variables or settings the form cannot display. Keep editing the JSON, or start a
                  new query. Your JSON stays unchanged until you apply.
                </p>
                <div className="workflow-events-controls">
                  <Button onClick={onClose}>Back to JSON</Button>
                  <Button onClick={() => setInitial(restoreNodeQuery('{"last":{"amount":24,"unit":"hours"}}'))}>
                    Start new query
                  </Button>
                </div>
              </div>
            )}
          </div>
        </WorkflowEventSelectMenuContext.Provider>
      </ModalBody>
    </ModalDialog>
  );
}

function QueryForm({
  initial,
  onApply,
  onClose,
}: Omit<Props, 'query'> & { initial: ReturnType<typeof restoreNodeQuery> }) {
  const [draft, setDraft] = useState<NodeQueryDraft>(initial.draft);
  const [manual, setManual] = useState(initial.fields);
  const [retained, setRetained] = useState<typeof initial.fields>([]);
  const input = useCustomFieldInput();
  const discovery = useWorkflowEventDiscovery();
  const { sample, eventNames } = discovery.lookup(draft, { allowNarrowing: true });
  const fields = workflowEventFields([...(sample ?? []), ...retained, ...manual]);
  const change = (patch: Partial<NodeQueryDraft>) => {
    if (patch.filters) setRetained(selectedDataFields(fields, conditionFields(patch.filters)));
    setDraft((current) => ({ ...current, ...patch }));
  };
  const pending = useRef<AbortController | null>(null);
  const [finding, setFinding] = useState(false);
  const [lookupError, setLookupError] = useState('');
  useEffect(() => () => pending.current?.abort(), []);
  async function findFields() {
    const request = new AbortController();
    pending.current = request;
    setFinding(true);
    setLookupError('');
    try {
      await discovery.refresh(draft, request.signal);
    } catch (error) {
      if (!request.signal.aborted) {
        discovery.clear();
        setLookupError(error instanceof Error ? error.message : 'Could not find fields.');
      }
    } finally {
      if (!request.signal.aborted) setFinding(false);
    }
  }

  let json = '',
    error = '';
  try {
    json = JSON.stringify(buildNodeQuery(draft, fields), null, 2);
  } catch (e) {
    error = e instanceof Error ? e.message : 'Complete the query.';
  }
  return (
    <>
      <div className="workflow-events-content">
        <div className="workflow-events-controls workflow-events-results-bar">
          <WorkflowEventPeriod period={draft} onChange={change} />
          <WorkflowEventSplit period={draft} onChange={change} canSplitByTime />
          <LoadingButton isLoading={finding} isDisabled={finding} onClick={findFields}>
            Find fields
          </LoadingButton>
        </div>
        {lookupError && <p role="alert">{lookupError}</p>}
        <WorkflowEventFilters
          draft={draft}
          change={change}
          options={fields}
          eventNames={eventNames}
          input={input}
          fields={manual}
          setCustomFields={setManual}
          removeField={(key) => {
            setManual(manual.filter((item) => encodeEventField(item.field) !== key));
            change({ filters: clearEventConditions(draft.filters, key) });
          }}
        />
        <div className="workflow-events-controls">
          <label>
            Event limit
            <input
              type="number"
              min={1}
              max={10000}
              placeholder="10,000"
              value={draft.limit ?? ''}
              onChange={(e) => change({ limit: e.target.value === '' ? undefined : e.target.valueAsNumber })}
            />
          </label>
          <label className="query-run-fields">
            <input
              type="checkbox"
              checked={!!draft.includeRunMetadata}
              onChange={(e) => change({ includeRunMetadata: e.target.checked })}
            />{' '}
            Include run result and time
          </label>
        </div>
        <strong>Query JSON</strong>
        {error ? <p role="alert">{error}</p> : <pre aria-label="Query JSON">{json}</pre>}
      </div>
      <div className="query-builder-actions">
        <Button onClick={onClose}>Cancel</Button>
        <Button appearance="primary" isDisabled={!json} onClick={() => onApply(json)}>
          Apply query
        </Button>
      </div>
    </>
  );
}
