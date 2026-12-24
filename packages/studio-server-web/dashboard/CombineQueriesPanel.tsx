import Button from '@atlaskit/button';
import equal from 'fast-deep-equal';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  comparisonValues,
  resolveComparisonSeries,
  rowLabel,
  seriesKey,
} from '../../studio-server-shared/workflow-events-comparison';
import { savedCombineResource } from './appSettingsApi';
import { useSettingsFormResource } from './app-settings/useSettingsFormResource';
import { useWorkflowEventResource, type useSavedWorkflowEventQueries } from './useSavedWorkflowEventQueries';
import {
  isComparisonSource,
  maxComparisonSeries,
  comparisonRows,
  calculationOperators,
  type ComparisonCalculation,
  type EventComparison,
  type EventComparisonResult,
  type EventLookback,
  type SavedQueryEntry,
} from '../../studio-server-shared/workflow-events-types';
import { comparisonChart } from '../../studio-server-shared/workflow-events-charts';
import { comparisonExclusionWarning, comparisonTable } from '../../studio-server-shared/workflow-events-presentation';
import { eventSeriesColors } from './EventTimeline';
import { SavedEventQueries } from './SavedEventQueries';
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

type Draft = EventPeriod & Pick<EventComparison, 'series' | 'calculations' | 'includeSources'>;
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
    series: draft.series.map(({ queryId, label, rows }) => ({ queryId, rows, label: label?.trim() || undefined })),
    ...(draft.calculations?.length && {
      calculations: draft.calculations.map((c) => ({ ...c, label: c.label.trim() })),
      includeSources: draft.includeSources || undefined,
    }),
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
        const table = comparisonTable(comparisonValues(result, query), query.timeBucket);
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

const operationLabels = {
  percentage: '% of',
  divide: '÷ Divide by',
  subtract: '− Minus',
  add: '+ Plus',
  multiply: '× Times',
};
export function CombineQueriesPanel({
  access,
  canCombine,
  controller,
  saved,
  viewPicker,
  available,
  canSplitByTime,
}: {
  access: WorkflowEventAccess;
  canCombine: boolean;
  controller: ReturnType<typeof useEventComparison>;
  saved: ReturnType<typeof useSavedWorkflowEventQueries>;
  viewPicker: ReactNode;
  available: boolean | null;
  canSplitByTime: boolean | null;
}) {
  const { draft, setDraft, busy, error, snapshot, run } = controller;
  const { series, calculations = [] } = draft;
  const combined = useSettingsFormResource({
    enabled: canCombine && !!available,
    resource: useWorkflowEventResource(savedCombineResource, access),
    defaultForm: { queries: [] },
    toForm: (settings) => settings,
  });
  const joins = canCombine ? combined.baseline.queries : [];
  const selected = new Set(series.map(seriesKey));
  const usedInputs = new Set(calculations.flatMap((c) => [c.left, c.right]));
  const options = [
    ...saved.queries
      .filter((s) => isComparisonSource(s.definition))
      .map(({ id, name }) => ({ input: { queryId: id, rows: undefined }, label: name, operand: name })),
    ...joins.flatMap(({ id, name, definition }) =>
      comparisonRows.map((rows) => {
        // Keep the row selection visible even when a long query name is truncated.
        const selection = rowLabel(definition, rows);
        return { input: { queryId: id, rows }, label: name + ' · ' + selection, operand: selection + ' · ' + name };
      }),
    ),
  ].map((option) => {
    const value = seriesKey(option.input);
    return { ...option, value, isDisabled: selected.has(value) };
  });
  const resolved = resolveComparisonSeries(draft, saved.queries, joins);
  const issue =
    combined.loading && series.some((s) => s.rows)
      ? 'Loading saved queries…'
      : typeof resolved === 'string'
        ? resolved
        : '';
  const operands = series.map((s, i) => ({
    value: String(i),
    label: s.label?.trim() || options.find((o) => o.value === seriesKey(s))?.operand || 'Query ' + (i + 1),
  }));
  const update = (patch: Partial<Draft>) => setDraft((current) => ({ ...current, ...patch }));
  const edit = (index: number, patch: Partial<Draft['series'][number]>) =>
    update({ series: series.map((s, i) => (i === index ? { ...s, ...patch } : s)) });
  const editCalculation = (index: number, patch: Partial<ComparisonCalculation>) =>
    update({ calculations: calculations.map((c, i) => (i === index ? { ...c, ...patch } : c)) });
  const removeSource = (index: number) => {
    // Never silently redirect a formula to a different query.
    const shift = (i: number) => (i > index ? i - 1 : i);
    update({
      series: series.filter((_, i) => i !== index),
      calculations: calculations.map((c) => ({ ...c, left: shift(c.left), right: shift(c.right) })),
    });
  };
  const output = useMemo(() => {
    if (!snapshot) return;
    const result = comparisonValues(snapshot.result, snapshot.query);
    return {
      chart: comparisonChart(result, snapshot.query.timeBucket),
      table: comparisonTable(result, snapshot.query.timeBucket),
    };
  }, [snapshot]);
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
          <span>Saved query</span>
          <span>Display name</span>
        </div>
        {series.map(({ queryId, rows, label }, i) => (
          <div key={i} className="workflow-events-controls">
            <i
              aria-hidden="true"
              style={{
                background: calculations.length && !draft.includeSources ? 'var(--grey-light)' : eventSeriesColors[i],
              }}
            />
            <WorkflowEventSelect
              label={`Source query ${i + 1}`}
              value={seriesKey({ queryId, rows })}
              options={options}
              placeholder="Choose a query…"
              searchable
              onChange={(value) => edit(i, options.find((o) => o.value === value)!.input)}
            />
            <input
              aria-label={`Display name ${i + 1}`}
              maxLength={100}
              value={label ?? ''}
              placeholder={options.find((o) => o.value === seriesKey({ queryId, rows }))?.label ?? 'Use query name'}
              onChange={(e) => edit(i, { label: e.target.value })}
            />
            <Button
              aria-label={`Remove query ${i + 1}`}
              isDisabled={series.length <= 2 || usedInputs.has(i)}
              title={usedInputs.has(i) ? 'Used by a calculation' : undefined}
              onClick={() => removeSource(i)}
            >
              ×
            </Button>
          </div>
        ))}
        <div className="workflow-query-add">
          <Button
            isDisabled={series.length >= Math.min(options.length, maxComparisonSeries)}
            onClick={() => update({ series: [...series, { queryId: '' }] })}
          >
            + Add query
          </Button>
          <span>
            Choose 2–{maxComparisonSeries} ungrouped summaries{canCombine && ' or row counts from Combine events'}. All
            use the period below.
          </span>
        </div>
        {combined.error && <p role="alert">{combined.error}</p>}
        {series.some((s) => s.rows) && (
          <p className="workflow-query-hint">
            Counts combined rows after result conditions. For one row per key, use First or Latest and keep missing
            matches.
          </p>
        )}
        <div className="workflow-query-calculations">
          {calculations.map((calc, i) => (
            <div key={i} className="workflow-events-controls">
              <i
                aria-hidden="true"
                style={{ background: eventSeriesColors[i + (draft.includeSources ? series.length : 0)] }}
              />
              <input
                aria-label={`Calculation name ${i + 1}`}
                placeholder="Calculation name"
                maxLength={96}
                value={calc.label}
                onChange={(e) => editCalculation(i, { label: e.target.value })}
              />
              <WorkflowEventSelect
                label={`Left input ${i + 1}`}
                options={operands}
                menuMinWidth={300}
                value={String(calc.left)}
                onChange={(value) => editCalculation(i, { left: Number(value) })}
              />
              <WorkflowEventSelect
                label={`Operation ${i + 1}`}
                options={calculationOperators.map((value) => ({ value, label: operationLabels[value] }))}
                value={calc.operator}
                onChange={(value) => editCalculation(i, { operator: value as ComparisonCalculation['operator'] })}
              />
              <WorkflowEventSelect
                label={`Right input ${i + 1}`}
                options={operands}
                menuMinWidth={300}
                value={String(calc.right)}
                onChange={(value) => editCalculation(i, { right: Number(value) })}
              />
              <Button
                aria-label={`Remove calculation ${i + 1}`}
                onClick={() => update({ calculations: calculations.filter((_, j) => j !== i) })}
              >
                ×
              </Button>
            </div>
          ))}
          <div className="workflow-query-add">
            <Button
              isDisabled={calculations.length >= maxComparisonSeries}
              onClick={() =>
                update({ calculations: [...calculations, { label: '', operator: 'percentage', left: 0, right: 1 }] })
              }
            >
              + Add calculation
            </Button>
            {calculations.length > 0 && (
              <label>
                <input
                  type="checkbox"
                  checked={!!draft.includeSources}
                  onChange={(e) => update({ includeSources: e.target.checked })}
                />{' '}
                Show source queries
              </label>
            )}
            <span>
              {calculations.length
                ? 'Calculated per period. Division by zero leaves a gap.'
                : 'Calculate a percentage, ratio, difference, sum or product.'}
            </span>
          </div>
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
