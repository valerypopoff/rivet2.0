import { EventTimeView, eventTimeView, readEventTimeZone, useEventTimeView } from './workflowEventTimeZone';
import { WorkflowEventTable, EventCellTable } from './WorkflowEventTable';
import { SavedEventQueries } from './SavedEventQueries';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { EntityAnalyticsPanel } from './EntityAnalyticsPanel';
import { WorkflowEventPanels, type WorkflowEventPanel } from './WorkflowEventPanels';
import { newAnalysisDraft, type AnalysisDraft } from './entityAnalytics';
import {
  newestFirstOrder,
  eventTimeMinute,
  workflowEventCellText,
  workflowEventColumnValue,
  summaryTable,
  timeBucketColumn,
} from '../../studio-server-shared/workflow-events-presentation';
import { decodeEventField, withSelectedEventFields, workflowEventColumns } from './workflowEventFields';
import type { EventFieldSource } from './workflowEventRanges';
import { workflowEventsRequest } from './workflowEventsApi';
import { CombineEventsPanel } from './CombineEventsPanel';
import { CombineQueriesPanel, useEventComparison } from './CombineQueriesPanel';
import { newCombineDraft } from './workflowEventsCombineDraft';
import ModalDialog, { ModalBody } from '@atlaskit/modal-dialog';
import Button from '@atlaskit/button';
import ChevronDownIcon from 'majesticons/line/chevron-down-line.svg?react';
import ChevronRightIcon from 'majesticons/line/chevron-right-line.svg?react';
import { WorkflowEventFilters } from './WorkflowEventFilters';
import { ValueConditions } from './ValueConditions';
import type {
  WorkflowEventCapabilities,
  WorkflowEventColumn,
  WorkflowEventRow,
} from '../../studio-server-shared/workflow-events-types';
import { WORKFLOW_EVENT_RUN_RESULT_LABELS } from '../../studio-server-shared/workflow-events-types';
import { formatRunActivityDuration } from '../../studio-server-shared/run-duration';
import { useCustomFieldInput } from './WorkflowEventCustomFields';
import { WorkflowEventResultsBar } from './WorkflowEventResultsBar';
import { EventsChart, SummaryChart } from './WorkflowEventCharts';
import { useWorkflowEventsController } from './useWorkflowEventsController';
import { useSavedWorkflowEventQueries } from './useSavedWorkflowEventQueries';
import { SegmentedControl, SegmentedControlButton } from './SegmentedControl';
import { WorkflowEventSelect, WorkflowEventSelectMenuContext } from './WorkflowEventSelect';
import { WorkflowEventColumnsSelect, WorkflowEventColumnsToggle } from './WorkflowEventColumnsSelect';
import './WorkflowEventsModal.css';

function eventCell(row: WorkflowEventRow, field: WorkflowEventColumn, formatTime: typeof eventTimeMinute) {
  if (field === 'time') return <time dateTime={row.recordedAt}>{formatTime(row.recordedAt)}</time>;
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
  const { formatTime } = useEventTimeView();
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
          <td key={column.value}>{eventCell(row, column.field, formatTime)}</td>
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

type ModalProps = { open: boolean; onClose(): void };

export default function WorkflowEventsModal(props: ModalProps) {
  const view = useMemo(() => eventTimeView(readEventTimeZone()), [props.open]);
  return (
    <EventTimeView.Provider value={view}>
      <WorkflowEventsExplorer {...props} />
    </EventTimeView.Provider>
  );
}

function WorkflowEventsExplorer({ open, onClose }: ModalProps) {
  const { timeZone } = useEventTimeView();
  const [editor, setEditor] = useState<'query' | 'combine' | 'compare'>('query');
  const combining = editor === 'combine';
  const comparing = editor === 'compare';
  const [panel, setPanel] = useState<{ name: WorkflowEventPanel; source?: EventFieldSource }>({
    name: 'events',
  });
  const [analysis, setAnalysis] = useState<AnalysisDraft | null>(null);
  const updateAnalysis = useCallback(
    (update: (current: AnalysisDraft) => AnalysisDraft) => setAnalysis((current) => current && update(current)),
    [],
  );
  const [capabilities, setCapabilities] = useState<Partial<WorkflowEventCapabilities> | null>(null);
  const content = useRef<HTMLDivElement>(null);
  const [combineDraft, setCombineDraft] = useState(newCombineDraft);
  const active = open && panel.name === 'events';
  const browsing = active && editor === 'query';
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
  const comparison = useEventComparison(active && comparing, access);
  const saved = useSavedWorkflowEventQueries(active && !combining, {
    access,
    last: comparing ? comparison.draft.last : c.last,
    captureQuery: comparing ? comparison.captureQuery : c.captureQuery,
    restoreQuery(definition, last) {
      if ('series' in definition) {
        comparison.restoreQuery(definition, last);
        setEditor('compare');
      } else {
        c.restoreQuery(definition, last);
        setEditor('query');
      }
    },
  });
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
    () => workflowEventColumns(fields, draft.columns, timeZone),
    [fields, draft.columns, timeZone],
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
  const fieldOptions = useMemo(
    () =>
      withSelectedEventFields(
        fields.map(({ name, label }) => ({ value: name, label })),
        [draft.distinct, ...draft.groups],
      ),
    [fields, draft.distinct, draft.groups],
  );
  const distinctField =
    draft.mode === 'summary' && draft.metric === 'distinct' && fieldOptions.find((f) => f.value === draft.distinct);
  function switchMode(next: typeof panel.name) {
    if (next === panel.name) return;
    if (next === 'analytics' && !analysis) setAnalysis(newAnalysisDraft(draft, fields, c.manualFields));
    // The Events read may have been cancelled by the time capabilities arrive.
    setPanel({ name: next, source: c.eventSource });
    if (content.current) content.current.scrollTop = 0;
  }
  function switchView(next: typeof draft.mode | 'combine' | 'compare') {
    if (next === editor) return;
    // A comparison is a new saved item. Never let Save overwrite the source summary.
    if (next === 'compare' && !combining)
      comparison.startWith(saved.queries.find((item) => item.id === saved.selectedId));
    if (comparing || next === 'compare') saved.select('');
    if (next === 'events' || next === 'summary') {
      change('mode', next);
      setEditor('query');
    } else setEditor(next);
  }
  // Moving the picker between panels remounts its buttons.
  const previousEditor = useRef(editor);
  useLayoutEffect(() => {
    if (previousEditor.current === editor) return;
    previousEditor.current = editor;
    const body = content.current;
    if (!body) return;
    if (editor !== 'query') body.scrollTop = 0;
    body.querySelector<HTMLButtonElement>('.workflow-events-view button[aria-pressed="true"]')?.focus();
  }, [editor]);
  if (!open) return null;
  // Only switching into or out of a comparison clears the pending saved query selection.
  const savingComparison = comparing && saved.saving;
  const viewPicker = (
    <div className="workflow-events-controls workflow-events-view">
      <SegmentedControl label="Event result view">
        {(['events', 'summary'] as const).map((mode) => (
          <SegmentedControlButton
            key={mode}
            selected={editor === 'query' && draft.mode === mode}
            disabled={savingComparison}
            onClick={() => switchView(mode)}
          >
            {mode === 'events' ? 'Events' : 'Summary'}
          </SegmentedControlButton>
        ))}
        {(canCombine || combining) && (
          <SegmentedControlButton
            selected={combining}
            disabled={savingComparison}
            onClick={() => switchView('combine')}
          >
            Combine events
          </SegmentedControlButton>
        )}
        {(capabilities?.canCompareQueries || comparing) && (
          <SegmentedControlButton selected={comparing} disabled={saved.saving} onClick={() => switchView('compare')}>
            Combine queries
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
            <WorkflowEventPanels
              contentRef={content}
              access={access}
              canUseVariables={capabilities && !!capabilities.canUseVariables}
              active={panel.name}
              onSwitch={switchMode}
              onClose={close}
            >
              {panel.name === 'analytics' && analysis ? (
                capabilities?.canAnalyze ? (
                  <EntityAnalyticsPanel
                    canSplitByTime={canSplitByTime}
                    onDraggingChange={setDraggingColumn}
                    draft={analysis}
                    setDraft={updateAnalysis}
                    discovery={c.discovery}
                    openingSource={panel.source}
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
              ) : comparing ? (
                <CombineQueriesPanel
                  controller={comparison}
                  access={access}
                  canCombine={!!canCombine}
                  saved={saved}
                  viewPicker={viewPicker}
                  available={capabilities && !!capabilities.canCompareQueries}
                  canSplitByTime={canSplitByTime}
                />
              ) : (
                <>
                  <SavedEventQueries saved={saved} canSave={!draft.timeBucket || !!canSplitByTime} />
                  <WorkflowEventFilters
                    draft={draft}
                    change={(patch) => setDraft((current) => ({ ...current, ...patch }))}
                    options={fields}
                    eventNames={c.eventNames}
                    input={fieldInput}
                    fields={c.manualFields}
                    setCustomFields={c.setManualFields}
                    removeField={c.removeField}
                  />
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
                  {distinctField && (
                    <ValueConditions
                      field={decodeEventField(distinctField.value)}
                      type={fields.find((f) => f.name === distinctField.value)?.type ?? 'string'}
                      label={distinctField.label}
                      query={draft.valueConditions}
                      retentionDays={capabilities?.retentionDays}
                      onChange={(value) => change('valueConditions', value)}
                    />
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
                    <div className="workflow-events-results" key={c.appliedSavedId || 'unsaved'}>
                      {summary ? (
                        <EventCellTable table={summary} empty="No matching groups." />
                      ) : (
                        <>
                          <WorkflowEventTable
                            headers={[...(bucket ? [bucket.label] : []), ...columns.map((column) => column.label)]}
                            leadingHeader={<th className="workflow-events-details-cell">{columnsToggle}</th>}
                            rows={result.rows}
                            order={newestFirstOrder(
                              columns.findIndex((column) => column.field === 'time'),
                              !!bucket,
                            )}
                            pageOnly={c.hasPrevious || !!result.nextCursor}
                            value={(row, i) =>
                              bucket && i === 0
                                ? row.bucketStart
                                : workflowEventColumnValue(row, columns[i - Number(!!bucket)]!.field)
                            }
                            empty="No matching stored events."
                          >
                            {(row) => (
                              <EventRow
                                key={row.eventId}
                                row={row}
                                columns={columns}
                                period={bucket?.format(row.bucketStart!)}
                              />
                            )}
                          </WorkflowEventTable>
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
            </WorkflowEventPanels>
          </div>
        </WorkflowEventSelectMenuContext.Provider>
      </ModalBody>
    </ModalDialog>
  );
}
