import Button from '@atlaskit/button';
import equal from 'fast-deep-equal';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  isComparisonSource,
  maxComparisonSeries,
  resolveComparisonSeries,
  type EventComparison,
  type EventComparisonResult,
  type EventLookback,
  type SavedQueryEntry,
} from '../../studio-server-shared/workflow-events-types';
import { comparisonChart } from '../../studio-server-shared/workflow-events-charts';
import { comparisonExclusionWarning, comparisonTable } from '../../studio-server-shared/workflow-events-presentation';
import { eventSeriesColors } from './EventTimeline';
import { SavedEventQueries } from './SavedEventQueries';
import type { useSavedWorkflowEventQueries } from './useSavedWorkflowEventQueries';
import { WorkflowEventChart } from './WorkflowEventChart';
import { WorkflowEventResultsBar } from './WorkflowEventResultsBar';
import { WorkflowEventSelect } from './WorkflowEventSelect';
import { EventCellTable } from './WorkflowEventTable';
import { triggerBrowserDownload } from './browserDownload';
import { csvWriter } from './workflowEventsCsv';
import { requestEventComparison } from './workflowEventsApi';
import { eventViewQuery, useEventTimeView } from './workflowEventTimeZone';
import {
  initialWorkflowEventRange,
  periodIdentity,
  resolveEventPeriod,
  withEventRunRange,
  type EventPeriod,
} from './workflowEventRanges';
import type { WorkflowEventAccess } from './useWorkflowEventsController';

type Draft = EventPeriod & Pick<EventComparison, 'series'>;
type Snapshot = { query: EventComparison; result: EventComparisonResult; scope: string };

function newComparison(): Draft {
  return {
    ...initialWorkflowEventRange(),
    last: { amount: 7, unit: 'days' },
    timeBucket: { unit: 'day', timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone },
    series: [{ queryId: '' }, { queryId: '' }],
  };
}

export function useEventComparison(active: boolean, access: WorkflowEventAccess) {
  const { timeZone } = useEventTimeView();
  const [draft, setDraft] = useState(newComparison);
  const [snapshot, show] = useState<Snapshot>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<'query' | 'csv'>();
  const owner = useRef<AbortController>();
  const clear = useCallback(() => {
    owner.current?.abort();
    owner.current = undefined;
    setBusy(undefined);
    show(undefined);
    setError('');
  }, []);
  useEffect(() => {
    if (!active) return;
    const unsubscribe = access.onDenied(clear);
    return () => {
      unsubscribe();
      clear();
    };
  }, [active, access, clear]);

  const captureQuery = (): EventComparison => ({
    mode: 'compare',
    ...resolveEventPeriod(draft),
    timeBucket: draft.timeBucket,
    series: draft.series.map(({ queryId, label }) => ({ queryId, label: label?.trim() || undefined })),
  });
  const viewQuery = () => eventViewQuery(captureQuery(), timeZone);
  let stale = false;
  if (snapshot) {
    try {
      stale = !equal(periodIdentity(viewQuery(), draft), snapshot.query);
    } catch {
      stale = true; // An incomplete date edit cannot describe the displayed result.
    }
  }
  const run = async (kind: 'query' | 'csv', scope: string) => {
    if (owner.current) return;
    const request = new AbortController();
    owner.current = request;
    setBusy(kind);
    setError('');
    try {
      const query = viewQuery();
      const { last } = draft;
      if (kind === 'query' && last) setDraft((current) => withEventRunRange(current, last, query));
      const result = await requestEventComparison(query, request.signal);
      request.signal.throwIfAborted();
      if (kind === 'csv') {
        const table = comparisonTable(result, query.timeBucket);
        const csv = csvWriter();
        csv.append([table.headers, ...table.cells]);
        triggerBrowserDownload(csv.finish(), 'workflow-queries.csv');
      } else {
        show({ query, result, scope });
      }
    } catch (e) {
      if (!request.signal.aborted) {
        access.clearDeniedResults(e);
        setError(e instanceof Error ? e.message : 'Could not combine queries.');
      }
    } finally {
      if (owner.current === request) {
        owner.current = undefined;
        setBusy(undefined);
      }
    }
  };
  return {
    draft,
    setDraft,
    busy,
    error,
    snapshot,
    run,
    captureQuery,
    stale,
    startWith(selected?: SavedQueryEntry) {
      if (!selected || !isComparisonSource(selected.definition) || draft.series.some((s) => s.queryId)) return;
      const { from, to, timeBucket } = selected.definition.query;
      setDraft({
        from,
        to,
        last: selected.last,
        timeBucket: timeBucket ?? draft.timeBucket,
        series: [{ queryId: selected.id }, { queryId: '' }],
      });
    },
    restoreQuery(query: EventComparison, last?: EventLookback) {
      clear();
      setDraft({ ...query, last });
    },
  };
}

export function CombineQueriesPanel({
  controller,
  saved,
  viewPicker,
  available,
  canSplitByTime,
}: {
  controller: ReturnType<typeof useEventComparison>;
  saved: ReturnType<typeof useSavedWorkflowEventQueries>;
  viewPicker: ReactNode;
  available: boolean | null;
  canSplitByTime: boolean | null;
}) {
  const { draft, setDraft, busy, error, snapshot, run } = controller;
  const { series } = draft;
  const sources = saved.queries.filter((s) => isComparisonSource(s.definition));
  const resolved = resolveComparisonSeries(series, saved.queries);
  const issue = typeof resolved === 'string' ? resolved : '';
  const options = sources.map(({ id, name }) => ({
    value: id,
    label: name,
    isDisabled: series.some((s) => s.queryId === id),
  }));
  const update = (patch: Partial<Draft>) => setDraft((current) => ({ ...current, ...patch }));
  const edit = (index: number, patch: Partial<Draft['series'][number]>) =>
    update({ series: series.map((s, i) => (i === index ? { ...s, ...patch } : s)) });
  const output = useMemo(
    () =>
      snapshot && {
        chart: comparisonChart(snapshot.result, snapshot.query.timeBucket),
        table: comparisonTable(snapshot.result, snapshot.query.timeBucket),
      },
    [snapshot],
  );
  const scope = saved.selectedId || 'compare';
  const header = (
    <>
      <SavedEventQueries saved={saved} canSave={!!available && !issue && (!draft.timeBucket || !!canSplitByTime)} />
      {viewPicker}
    </>
  );
  if (!available)
    return (
      <>
        {header}
        {available === false && <p role="status">Combine queries is unavailable on this server.</p>}
      </>
    );
  return (
    <>
      {header}
      <div className="workflow-query-series">
        <div className="workflow-query-series-labels">
          <span>Saved summary</span>
          <span>Display name</span>
        </div>
        {series.map(({ queryId, label }, i) => (
          <div key={i} className="workflow-events-controls">
            <i aria-hidden="true" style={{ background: eventSeriesColors[i] }} />
            <WorkflowEventSelect
              label={`Saved summary ${i + 1}`}
              value={queryId}
              options={options}
              placeholder="Choose a summary…"
              searchable
              onChange={(value) => edit(i, { queryId: value })}
            />
            <input
              aria-label={`Display name ${i + 1}`}
              maxLength={100}
              value={label ?? ''}
              placeholder={sources.find((s) => s.id === queryId)?.name ?? 'Use query name'}
              onChange={(e) => edit(i, { label: e.target.value })}
            />
            <Button
              aria-label={`Remove query ${i + 1}`}
              isDisabled={series.length <= 2}
              onClick={() => update({ series: series.filter((_, j) => i !== j) })}
            >
              ×
            </Button>
          </div>
        ))}
        <div className="workflow-query-add">
          <Button
            isDisabled={series.length >= Math.min(sources.length, maxComparisonSeries)}
            onClick={() => update({ series: [...series, { queryId: '' }] })}
          >
            + Add query
          </Button>
          <span>
            {sources.length < 2
              ? 'Save at least two queries in Summary with both Group by fields set to No grouping.'
              : `Choose 2–${maxComparisonSeries} saved summaries without grouping. All use the period below.`}
          </span>
        </div>
      </div>
      <WorkflowEventResultsBar
        period={draft}
        onChange={update}
        canSplitByTime={canSplitByTime}
        disabled={!!issue}
        running={busy === 'query'}
        exporting={busy === 'csv'}
        onRun={() => run('query', scope)}
        onExport={() => run('csv', scope)}
        chartScope={snapshot?.scope ?? scope}
        chart={output && <WorkflowEventChart chart={output.chart} />}
      >
        {issue && series.every((s) => s.queryId) && <span className="workflow-events-warning">{issue}</span>}
        {snapshot && (controller.stale || error || issue) && (
          <span className="workflow-events-warning">
            Showing the previous result. Run the query again to update it.
          </span>
        )}
        {snapshot?.result.excluded && <div>{comparisonExclusionWarning}</div>}
      </WorkflowEventResultsBar>
      {error && <p role="alert">{error}</p>}
      {output && (
        <div className="workflow-events-results">
          <EventCellTable table={output.table} empty="No matching periods." />
        </div>
      )}
    </>
  );
}
