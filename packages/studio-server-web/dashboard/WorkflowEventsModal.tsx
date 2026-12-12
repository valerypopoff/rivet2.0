import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { EntityAnalyticsPanel } from './EntityAnalyticsPanel';
import { clearAnalysisSample, newAnalysisDraft, type AnalysisDraft } from './entityAnalytics';
import { workflowEventsRequest } from './workflowEventsApi';
import { CombineEventsPanel } from './CombineEventsPanel';
import { newCombineDraft } from './workflowEventsCombineDraft';
import ModalDialog, { ModalBody } from '@atlaskit/modal-dialog';
import Button, { LoadingButton } from '@atlaskit/button';
import ChevronDownIcon from 'majesticons/line/chevron-down-line.svg?react';
import ChevronRightIcon from 'majesticons/line/chevron-right-line.svg?react';
import { EventConditions } from './EventConditions';
import 'react-querybuilder/dist/query-builder.css';
import type {
  WorkflowEventCapabilities,
  WorkflowEventColumn,
  WorkflowEventRow,
} from '../../studio-server-shared/workflow-events-types';
import { WORKFLOW_EVENT_RUN_RESULT_LABELS } from '../../studio-server-shared/workflow-events-types';
import { formatRunActivityDuration } from '../../studio-server-shared/run-duration';
import { localTime } from './workflowEventsQuery';
import { workflowEventColumns, workflowEventColumnValue, workflowEventGroupLabel } from './workflowEventColumns';
import { useWorkflowEventsController } from './useWorkflowEventsController';
import { useSavedWorkflowEventQueries } from './useSavedWorkflowEventQueries';
import { SegmentedControl, SegmentedControlButton } from './SegmentedControl';
import { WorkflowEventSelect, WorkflowEventSelectMenuContext } from './WorkflowEventSelect';
import { WorkflowEventColumnsSelect } from './WorkflowEventColumnsSelect';
import { WorkflowEventsSection } from './WorkflowEventsSection';
import './WorkflowEventsModal.css';

function eventCell(row: WorkflowEventRow, field: WorkflowEventColumn) {
  const value = workflowEventColumnValue(row, field);
  if (field === 'time') return <time>{String(value)}</time>;
  if (typeof field === 'string') return String(value);
  if (field.kind === 'metadata' && (field.name === 'runResult' || field.name === 'runDurationMs')) {
    if (value === undefined) return 'Run query to load';
    if (value === null) return 'Not available yet';
    if (field.name === 'runDurationMs')
      return typeof value === 'number' ? formatRunActivityDuration(value) : 'Not available yet';
    const result = value as keyof typeof WORKFLOW_EVENT_RUN_RESULT_LABELS;
    return <span className={`workflow-event-run-result ${result}`}>{WORKFLOW_EVENT_RUN_RESULT_LABELS[result]}</span>;
  }
  return value === undefined ? 'Missing' : JSON.stringify(value);
}

const EventRow = memo(function EventRow({
  row,
  columns,
}: {
  row: WorkflowEventRow;
  columns: ReturnType<typeof workflowEventColumns>['columns'];
}) {
  const [expanded, setExpanded] = useState(false);
  return (
    <>
      <tr>
        <td className="workflow-events-details-cell">
          <Button
            className="workflow-events-expand"
            spacing="none"
            onClick={() => setExpanded(!expanded)}
            aria-expanded={expanded}
            aria-label={`Event details ${row.eventId}`}
          >
            {expanded ? <ChevronDownIcon aria-hidden="true" /> : <ChevronRightIcon aria-hidden="true" />}
          </Button>
        </td>
        {columns.map((column) => (
          <td key={column.value}>{eventCell(row, column.field)}</td>
        ))}
      </tr>
      {expanded && (
        <tr>
          <td colSpan={columns.length + 1}>
            <pre>{JSON.stringify({ ...row.metadata, eventId: row.eventId, data: row.data }, null, 2)}</pre>
          </td>
        </tr>
      )}
    </>
  );
});

export default function WorkflowEventsModal({ open, onClose }: { open: boolean; onClose(): void }) {
  const [combining, setCombining] = useState(false);
  const [analytics, setAnalytics] = useState(false);
  const [analysis, setAnalysis] = useState<AnalysisDraft | null>(null);
  const updateAnalysis = useCallback(
    (update: (current: AnalysisDraft) => AnalysisDraft) => setAnalysis((current) => current && update(current)),
    [],
  );
  const [capabilities, setCapabilities] = useState<Pick<WorkflowEventCapabilities, 'canCombine' | 'canAnalyze'> | null>(
    null,
  );
  const content = useRef<HTMLDivElement>(null);
  const [combineDraft, setCombineDraft] = useState(newCombineDraft);
  useEffect(() => {
    if (!open) {
      setCapabilities(null);
      return;
    }
    const owner = new AbortController();
    void workflowEventsRequest('capabilities', undefined, owner.signal)
      .then((info) => {
        if (!owner.signal.aborted) setCapabilities(info.canBrowse ? info : {});
      })
      .catch(() => {
        if (!owner.signal.aborted) setCapabilities({});
      });
    return () => owner.abort();
  }, [open]);
  const canCombine = capabilities?.canCombine;
  const browsing = open && !combining && !analytics;
  const c = useWorkflowEventsController(browsing, () => updateAnalysis(clearAnalysisSample));
  const saved = useSavedWorkflowEventQueries(browsing, c);
  const { draft, setDraft, fields, result, applied } = c;
  const { columnOptions, columns } = useMemo(
    () => workflowEventColumns(fields, draft.columns),
    [fields, draft.columns],
  );
  const [manualPath, setManualPath] = useState('');
  const [manualType, setManualType] = useState('string');
  const [selectMenuOpen, setSelectMenuOpen] = useState(false);
  const [draggingColumn, setDraggingColumn] = useState(false);
  const close = () => {
    setSelectMenuOpen(false);
    onClose();
  };
  const change = <K extends keyof typeof draft>(key: K, value: (typeof draft)[K]) =>
    setDraft((previous) => ({ ...previous, [key]: value }));
  const fieldOptions = fields.map((field) => ({ value: field.name, label: field.label }));
  function switchMode(next: boolean) {
    if (next === analytics) return;
    if (next && !analysis) setAnalysis(newAnalysisDraft(draft, c.discovered, c.customFields));
    setAnalytics(next);
    if (content.current) content.current.scrollTop = 0;
  }
  if (!open) return null;
  return (
    <ModalDialog
      onClose={close}
      testId="workflow-events-modal"
      label="Workflow events"
      autoFocus
      shouldReturnFocus={false}
      shouldCloseOnEscapePress={!selectMenuOpen && !draggingColumn}
    >
      <ModalBody>
        <WorkflowEventSelectMenuContext.Provider value={setSelectMenuOpen}>
          <div className="workflow-events">
            <div className="project-settings-modal-header-row">
              <h2 className="project-settings-modal-title">Workflow events</h2>
              <SegmentedControl label="Workflow events mode">
                <SegmentedControlButton
                  aria-label="Events mode"
                  selected={!analytics}
                  onClick={() => switchMode(false)}
                >
                  Events
                </SegmentedControlButton>
                <SegmentedControlButton selected={analytics} onClick={() => switchMode(true)}>
                  Entity analytics
                </SegmentedControlButton>
              </SegmentedControl>
              <button
                type="button"
                className="project-settings-close-button"
                aria-label="Close workflow events"
                onClick={close}
              >
                ×
              </button>
            </div>
            <div className="workflow-events-content" ref={content}>
              {analytics && analysis ? (
                capabilities?.canAnalyze ? (
                  <EntityAnalyticsPanel draft={analysis} setDraft={updateAnalysis} onAccessDenied={c.onAccessDenied} />
                ) : (
                  <p role="status">
                    {capabilities === null
                      ? 'Checking analytics availability…'
                      : 'Entity analytics is unavailable on this server.'}
                  </p>
                )
              ) : combining ? (
                <>
                  <SegmentedControl label="Event result view">
                    {(['events', 'summary'] as const).map((v) => (
                      <SegmentedControlButton
                        key={v}
                        selected={false}
                        onClick={() => {
                          change('mode', v);
                          setCombining(false);
                        }}
                      >
                        {v === 'events' ? 'Events' : 'Summary'}
                      </SegmentedControlButton>
                    ))}
                    <SegmentedControlButton selected onClick={() => {}}>
                      Combine events
                    </SegmentedControlButton>
                  </SegmentedControl>
                  {canCombine ? (
                    <CombineEventsPanel draft={combineDraft} setDraft={setCombineDraft} recent={c.result?.rows ?? []} />
                  ) : (
                    <p role="status">Combine events is unavailable on this server.</p>
                  )}
                </>
              ) : (
                <>
                  <div className="workflow-events-saved">
                    <div className="workflow-events-controls">
                      <label>
                        Saved queries
                        <WorkflowEventSelect
                          label="Saved queries"
                          value={saved.selectedId}
                          onChange={saved.select}
                          disabled={saved.disabled}
                          options={[
                            { value: '', label: 'Unsaved query' },
                            ...saved.queries.map((query) => ({ value: query.id, label: query.name })),
                          ]}
                          searchable
                        />
                      </label>
                      <label>
                        Query name
                        <input
                          value={saved.name}
                          maxLength={100}
                          onChange={(e) => saved.setName(e.target.value)}
                          disabled={saved.disabled}
                        />
                      </label>
                      <Button onClick={saved.save} isDisabled={saved.disabled}>
                        {saved.selectedId ? 'Update query' : 'Save query'}
                      </Button>
                      {saved.selectedId && (
                        <Button appearance="danger" onClick={saved.remove} isDisabled={saved.disabled}>
                          Delete saved query
                        </Button>
                      )}
                    </div>
                    {saved.error && <p role="alert">{saved.error}</p>}
                    {saved.saved && <p role="status">Saved queries updated.</p>}
                  </div>
                  <WorkflowEventsSection title="Filters">
                    <div className="workflow-events-controls workflow-events-filters">
                      <label>
                        Source
                        <WorkflowEventSelect
                          label="Source"
                          value={draft.source}
                          onChange={(value) => change('source', value)}
                          options={[
                            { value: '', label: 'All sources' },
                            ...['published-endpoint', 'editor-server', 'web-app-action', 'scheduled', 'evaluation'].map(
                              (source) => ({ value: source, label: source }),
                            ),
                          ]}
                        />
                      </label>
                      <label>
                        Event name
                        <input
                          list="workflow-event-names"
                          value={draft.eventName}
                          onChange={(e) => change('eventName', e.target.value)}
                          placeholder="All events"
                        />
                      </label>
                      <datalist id="workflow-event-names">
                        {c.discovered?.eventNames.map((name) => <option key={name} value={name} />)}
                      </datalist>
                      <label>
                        Project ID
                        <input
                          value={draft.projectId}
                          onChange={(e) => change('projectId', e.target.value)}
                          placeholder="All projects"
                        />
                      </label>
                    </div>
                    <div className="workflow-events-controls workflow-events-date-range">
                      <label>
                        From (local time)
                        <input
                          type="datetime-local"
                          step="0.001"
                          value={localTime(draft.from)}
                          onChange={(e) => change('from', e.target.value)}
                        />
                      </label>
                      <label>
                        To (exclusive, local time)
                        <input
                          type="datetime-local"
                          step="0.001"
                          value={localTime(draft.to)}
                          onChange={(e) => change('to', e.target.value)}
                        />
                      </label>
                    </div>
                  </WorkflowEventsSection>
                  <WorkflowEventsSection title="Custom fields">
                    <div className="workflow-events-controls">
                      <input
                        className="workflow-events-custom-path"
                        aria-label="Data field path"
                        value={manualPath}
                        onChange={(e) => setManualPath(e.target.value)}
                        placeholder={'Data path, e.g. user_id or ["a.b"]'}
                      />
                      <WorkflowEventSelect
                        label="Field type"
                        value={manualType}
                        onChange={setManualType}
                        options={['string', 'number', 'boolean'].map((value) => ({ value, label: value }))}
                      />
                      <Button
                        onClick={() => {
                          if (c.addField(manualPath, manualType)) setManualPath('');
                        }}
                      >
                        Add field
                      </Button>
                    </div>
                    {c.customFields.length > 0 && (
                      <ul className="workflow-events-custom-fields">
                        {c.customFields.map((field) => (
                          <li key={field.name}>
                            <code>{field.label}</code>
                            <span>{field.type}</span>
                            <button
                              type="button"
                              aria-label={`Remove custom field ${field.label}`}
                              onClick={() => c.removeField(field.name)}
                            >
                              ×
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </WorkflowEventsSection>
                  <WorkflowEventsSection title="Conditions" className="workflow-events-conditions">
                    <EventConditions fields={fields} query={draft.filters} onChange={(v) => change('filters', v)} />
                  </WorkflowEventsSection>
                  <div className="workflow-events-controls">
                    <SegmentedControl label="Event result view">
                      {(['events', 'summary'] as const).map((value) => (
                        <SegmentedControlButton
                          key={value}
                          selected={draft.mode === value}
                          onClick={() => change('mode', value)}
                        >
                          {value === 'events' ? 'Events' : 'Summary'}
                        </SegmentedControlButton>
                      ))}
                      {canCombine && (
                        <SegmentedControlButton selected={false} onClick={() => setCombining(true)}>
                          Combine events
                        </SegmentedControlButton>
                      )}
                    </SegmentedControl>
                    {draft.mode === 'summary' ? (
                      <>
                        <label>
                          Metric
                          <WorkflowEventSelect
                            label="Metric"
                            value={draft.metric}
                            onChange={(value) => change('metric', value as typeof draft.metric)}
                            options={[
                              { value: 'count', label: 'Count events' },
                              { value: 'distinct', label: 'Count distinct values' },
                            ]}
                          />
                        </label>
                        {draft.metric === 'distinct' && (
                          <label>
                            Distinct field
                            <WorkflowEventSelect
                              label="Distinct field"
                              value={draft.distinct}
                              onChange={(value) => change('distinct', value)}
                              options={[{ value: '', label: 'Choose field' }, ...fieldOptions]}
                              searchable
                            />
                          </label>
                        )}
                        {draft.groups.map((value, index) => (
                          <label key={index}>
                            Group by {index + 1}
                            <WorkflowEventSelect
                              label={`Group by ${index + 1}`}
                              value={value}
                              onChange={(value) =>
                                change(
                                  'groups',
                                  draft.groups.map((old, i) => (i === index ? value : old)) as [string, string],
                                )
                              }
                              options={[{ value: '', label: 'No grouping' }, ...fieldOptions]}
                              searchable
                            />
                          </label>
                        ))}
                      </>
                    ) : (
                      <WorkflowEventColumnsSelect
                        options={columnOptions}
                        columns={columns}
                        onChange={c.setColumns}
                        onDraggingChange={setDraggingColumn}
                      />
                    )}
                    <Button appearance="primary" onClick={c.submit} isDisabled={c.busy || c.exporting}>
                      Run query
                    </Button>
                    <LoadingButton
                      onClick={c.downloadCsv}
                      isLoading={c.exporting}
                      isDisabled={c.busy || c.exporting || !c.canExport}
                      aria-busy={c.exporting}
                      testId="workflow-events-export"
                    >
                      Download CSV
                    </LoadingButton>
                  </div>
                  {c.error && <p role="alert">{c.error}</p>}
                  {c.exportError && <p role="alert">{c.exportError}</p>}
                  {(c.busy || c.stale) && (
                    <p role="status">
                      {c.busy ? 'Reading events…' : 'Filters changed or the last query failed.'} Previous results may be
                      out of date.
                    </p>
                  )}
                  {result && (
                    <div className="workflow-events-results">
                      <p>
                        Query time: {result.queriedAt} · Range: {applied?.from} to {applied?.to}
                        {result.truncated ? ' · More groups exist; narrow the query.' : ''}
                      </p>
                      {applied?.mode === 'summary' ? (
                        <table>
                          <thead>
                            <tr>
                              <th>Group</th>
                              <th>Count</th>
                            </tr>
                          </thead>
                          <tbody>
                            {result.groups.map((group, i) => (
                              <tr key={i}>
                                <td>{workflowEventGroupLabel(group.keys)}</td>
                                <td>{group.count}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      ) : (
                        <>
                          {!result.rows.length && <p>No matching stored events.</p>}
                          <table>
                            <thead>
                              <tr>
                                <th aria-label="Event details" className="workflow-events-details-cell" />
                                {columns.map((column) => (
                                  <th key={column.value} scope="col">
                                    {column.label}
                                  </th>
                                ))}
                              </tr>
                            </thead>
                            <tbody>
                              {result.rows.map((row) => (
                                <EventRow key={row.eventId} row={row} columns={columns} />
                              ))}
                            </tbody>
                          </table>
                          <div className="workflow-events-controls">
                            <Button onClick={c.previous} isDisabled={c.busy || c.exporting || !c.hasPrevious}>
                              Previous page
                            </Button>
                            <Button onClick={c.next} isDisabled={c.busy || c.exporting || !result.nextCursor}>
                              Next page
                            </Button>
                          </div>
                        </>
                      )}
                      {result.excludedCount !== undefined && result.excludedCount !== '0' && (
                        <p>
                          {result.excludedCount} rows had an unsupported group value or a missing, null or nonscalar
                          distinct value.
                        </p>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </WorkflowEventSelectMenuContext.Provider>
      </ModalBody>
    </ModalDialog>
  );
}
