import { SavedEventQueries } from './SavedEventQueries';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { EntityAnalyticsPanel } from './EntityAnalyticsPanel';
import { newAnalysisDraft, type AnalysisDraft } from './entityAnalytics';
import { workflowEventsRequest } from './workflowEventsApi';
import { CombineEventsPanel } from './CombineEventsPanel';
import { newCombineDraft } from './workflowEventsCombineDraft';
import ModalDialog, { ModalBody } from '@atlaskit/modal-dialog';
import Button from '@atlaskit/button';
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
import { eventTimeMinute, type EventFieldSource } from './workflowEventsQuery';
import { useCustomFieldInput, WorkflowEventCustomFields } from './WorkflowEventCustomFields';
import { WorkflowEventResultsBar } from './WorkflowEventResultsBar';
import { EventsChart, SummaryChart } from './WorkflowEventCharts';
import {
  workflowEventCellText,
  workflowEventColumns,
  workflowEventColumnValue,
  summaryTable,
  timeBucketColumn,
} from './workflowEventColumns';
import { useWorkflowEventsController } from './useWorkflowEventsController';
import { useSavedWorkflowEventQueries } from './useSavedWorkflowEventQueries';
import { SegmentedControl, SegmentedControlButton } from './SegmentedControl';
import { WorkflowEventSelect, WorkflowEventSelectMenuContext } from './WorkflowEventSelect';
import { WorkflowEventColumnsSelect, WorkflowEventColumnsToggle } from './WorkflowEventColumnsSelect';
import { WorkflowEventsSection } from './WorkflowEventsSection';
import './WorkflowEventsModal.css';

function eventCell(row: WorkflowEventRow, field: WorkflowEventColumn) {
  if (field === 'time') return <time dateTime={row.recordedAt}>{eventTimeMinute(row.recordedAt)}</time>;
  const value = workflowEventColumnValue(row, field);
  if (typeof field === 'string') return String(value);
  if (field.kind === 'metadata' && (field.name === 'runResult' || field.name === 'runDurationMs')) {
    if (value === undefined) return 'Run query to load';
    if (value === null) return 'Not available yet';
    if (field.name === 'runDurationMs')
      return typeof value === 'number' ? formatRunActivityDuration(value) : 'Not available yet';
    const result = value as keyof typeof WORKFLOW_EVENT_RUN_RESULT_LABELS;
    return <span className={`workflow-event-run-result ${result}`}>{WORKFLOW_EVENT_RUN_RESULT_LABELS[result]}</span>;
  }
  return value === undefined ? 'Missing' : workflowEventCellText(value);
}

const EventRow = memo(function EventRow({
  row,
  columns,
  period,
}: {
  row: WorkflowEventRow;
  columns: ReturnType<typeof workflowEventColumns>['columns'];
  period?: string;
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
        {period && <td>{period}</td>}
        {columns.map((column) => (
          <td key={column.value}>{eventCell(row, column.field)}</td>
        ))}
      </tr>
      {expanded && (
        <tr>
          <td colSpan={columns.length + (period ? 2 : 1)}>
            <pre>{JSON.stringify({ ...row.metadata, eventId: row.eventId, data: row.data }, null, 2)}</pre>
          </td>
        </tr>
      )}
    </>
  );
});

export default function WorkflowEventsModal({ open, onClose }: { open: boolean; onClose(): void }) {
  const [combining, setCombining] = useState(false);
  const [analytics, setAnalytics] = useState<{ source?: EventFieldSource } | null>(null);
  const [analysis, setAnalysis] = useState<AnalysisDraft | null>(null);
  const updateAnalysis = useCallback(
    (update: (current: AnalysisDraft) => AnalysisDraft) => setAnalysis((current) => current && update(current)),
    [],
  );
  const [capabilities, setCapabilities] = useState<Partial<WorkflowEventCapabilities> | null>(null);
  const content = useRef<HTMLDivElement>(null);
  const [combineDraft, setCombineDraft] = useState(newCombineDraft);
  const browsing = open && !combining && !analytics;
  const canSplitByTime = capabilities && !!capabilities.canSplitByTime;
  const c = useWorkflowEventsController({ open, browsing, canSplitByTime });
  const { access } = c;
  useEffect(() => {
    if (!open) {
      setCapabilities(null);
      return;
    }
    const owner = new AbortController();
    void workflowEventsRequest('capabilities', undefined, owner.signal)
      .then((info) => {
        if (owner.signal.aborted) return;
        if (!info.canBrowse) access.deny();
        setCapabilities(info.canBrowse ? info : {});
      })
      .catch((error) => {
        if (owner.signal.aborted) return;
        access.clearDeniedResults(error);
        setCapabilities({});
      });
    return () => owner.abort();
  }, [open, access]);
  const canCombine = capabilities?.canCombine;
  const saved = useSavedWorkflowEventQueries(browsing, c);
  const { draft, setDraft, fields, result, applied } = c;
  const bucket = useMemo(
    () => (applied?.mode === 'events' ? timeBucketColumn(applied.timeBucket) : undefined),
    [applied],
  );
  const summary = useMemo(
    () => applied?.mode === 'summary' && result && summaryTable(applied, result.groups, true),
    [applied, result],
  );
  const { columnOptions, columns } = useMemo(
    () => workflowEventColumns(fields, draft.columns),
    [fields, draft.columns],
  );
  const fieldInput = useCustomFieldInput();
  const [selectMenuOpen, setSelectMenuOpen] = useState(false);
  const [draggingColumn, setDraggingColumn] = useState(false);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const close = () => {
    setColumnsOpen(false);
    setSelectMenuOpen(false);
    onClose();
  };
  const change = <K extends keyof typeof draft>(key: K, value: (typeof draft)[K]) =>
    setDraft((previous) => ({ ...previous, [key]: value }));
  const fieldOptions = fields.map((field) => ({ value: field.name, label: field.label }));
  function switchMode(next: boolean) {
    if (next === !!analytics) return;
    if (next && !analysis) setAnalysis(newAnalysisDraft(draft, fields, c.manualFields));
    // The Events read may have been cancelled by the time capabilities arrive.
    setAnalytics(next ? { source: c.eventSource } : null);
    if (content.current) content.current.scrollTop = 0;
  }
  // Moving the picker between panels remounts its buttons.
  const previousCombining = useRef(combining);
  useLayoutEffect(() => {
    if (previousCombining.current === combining) return;
    previousCombining.current = combining;
    const body = content.current;
    if (!body) return;
    if (combining) body.scrollTop = 0;
    body.querySelector<HTMLButtonElement>('.workflow-events-view button[aria-pressed="true"]')?.focus();
  }, [combining]);
  if (!open) return null;
  const viewPicker = (
    <div className="workflow-events-controls workflow-events-view">
      <SegmentedControl label="Event result view">
        {(['events', 'summary'] as const).map((mode) => (
          <SegmentedControlButton
            key={mode}
            selected={!combining && draft.mode === mode}
            onClick={() => {
              change('mode', mode);
              setCombining(false);
            }}
          >
            {mode === 'events' ? 'Events' : 'Summary'}
          </SegmentedControlButton>
        ))}
        {(canCombine || combining) && (
          <SegmentedControlButton selected={combining} onClick={() => setCombining(true)}>
            Combine events
          </SegmentedControlButton>
        )}
      </SegmentedControl>
    </div>
  );
  const columnsToggle = draft.mode === 'events' && (
    <WorkflowEventColumnsToggle open={columnsOpen} onToggle={() => setColumnsOpen((visible) => !visible)} />
  );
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
                <SegmentedControlButton selected={!!analytics} onClick={() => switchMode(true)}>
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
                  <EntityAnalyticsPanel
                    canSplitByTime={canSplitByTime}
                    onDraggingChange={setDraggingColumn}
                    draft={analysis}
                    setDraft={updateAnalysis}
                    discovery={c.discovery}
                    openingSource={analytics.source}
                    access={access}
                  />
                ) : (
                  <p role="status">
                    {capabilities === null
                      ? 'Checking analytics availability…'
                      : 'Entity analytics is unavailable on this server.'}
                  </p>
                )
              ) : combining ? (
                canCombine ? (
                  <CombineEventsPanel
                    canSplitByTime={canSplitByTime}
                    viewPicker={viewPicker}
                    draft={combineDraft}
                    setDraft={setCombineDraft}
                    recent={c.result?.rows ?? []}
                    access={access}
                  />
                ) : (
                  <>
                    {viewPicker}
                    <p role="status">Combine events is unavailable on this server.</p>
                  </>
                )
              ) : (
                <>
                  <SavedEventQueries saved={saved} canSave={!draft.timeBucket || !!canSplitByTime} />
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
                        {c.eventNames.map((name) => (
                          <option key={name} value={name} />
                        ))}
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
                  </WorkflowEventsSection>
                  <WorkflowEventCustomFields
                    input={fieldInput}
                    fields={c.manualFields}
                    setCustomFields={c.setManualFields}
                    removeField={c.removeField}
                  />
                  <WorkflowEventsSection title="Conditions" className="workflow-events-conditions">
                    <EventConditions fields={fields} query={draft.filters} onChange={(v) => change('filters', v)} />
                  </WorkflowEventsSection>
                  {viewPicker}
                  {draft.mode === 'summary' && (
                    <div className="workflow-events-controls">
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
                    </div>
                  )}
                  <WorkflowEventResultsBar
                    chartScope={c.appliedSavedId || applied?.mode || 'events'}
                    canSplitByTime={canSplitByTime}
                    period={draft}
                    onChange={(patch) => setDraft((current) => ({ ...current, ...patch }))}
                    onRun={() => c.submit(saved.selectedId)}
                    onExport={c.downloadCsv}
                    chart={
                      result &&
                      applied &&
                      (applied.mode === 'summary' ? (
                        <SummaryChart query={applied} result={result} />
                      ) : (
                        <EventsChart query={applied} fields={fieldOptions} onError={c.onChartError} />
                      ))
                    }
                    running={c.busy}
                    canExport={c.canExport}
                    exporting={c.exporting}
                  >
                    {c.busy ? (
                      'Reading events…'
                    ) : c.stale ? (
                      <span className="workflow-events-warning">Filters changed or the last query failed</span>
                    ) : null}
                    {result?.truncated && (
                      <div>
                        More groups exist.{' '}
                        {applied?.timeBucket ? 'Use larger buckets or narrow the query.' : 'Narrow the query.'}
                      </div>
                    )}
                  </WorkflowEventResultsBar>
                  {c.error && <p role="alert">{c.error}</p>}
                  {c.exportError && <p role="alert">{c.exportError}</p>}
                  {columnsOpen && draft.mode === 'events' && (
                    <WorkflowEventColumnsSelect
                      options={columnOptions}
                      columns={columns}
                      onChange={c.setColumns}
                      onDraggingChange={setDraggingColumn}
                    />
                  )}
                  {(!result || applied?.mode === 'summary') && columnsToggle}
                  {result && (
                    <div className="workflow-events-results">
                      {summary ? (
                        <table>
                          <thead>
                            <tr>
                              {summary.headers.map((header) => (
                                <th key={header}>{header}</th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {!summary.cells.length && (
                              <tr>
                                <td colSpan={summary.headers.length}>No matching groups.</td>
                              </tr>
                            )}
                            {summary.cells.map((cells, i) => (
                              <tr key={i}>
                                {cells.map((cell, j) => (
                                  <td key={j}>{cell}</td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      ) : (
                        <>
                          <table>
                            <thead>
                              <tr>
                                <th className="workflow-events-details-cell">{columnsToggle}</th>
                                {bucket && <th scope="col">{bucket.label}</th>}
                                {columns.map((column) => (
                                  <th key={column.value} scope="col">
                                    {column.label}
                                  </th>
                                ))}
                              </tr>
                            </thead>
                            <tbody>
                              {!result.rows.length && (
                                <tr>
                                  <td colSpan={columns.length + (bucket ? 2 : 1)}>No matching stored events.</td>
                                </tr>
                              )}
                              {result.rows.map((row) => (
                                <EventRow
                                  key={row.eventId}
                                  row={row}
                                  columns={columns}
                                  period={bucket?.format(row.bucketStart!)}
                                />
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
