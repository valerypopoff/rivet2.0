import { EventCellTable } from './WorkflowEventTable';
import { memo, useEffect, useMemo, useState } from 'react';
import { WorkflowEventSelectPortal } from './WorkflowEventSelect';
import type { UiGraphComponent } from '@valerypopoff/rivet2-core';
import type { EventViewResult } from '../../studio-server-shared/workflow-events-charts';
import { EventTimeView, eventTimeView, readEventTimeZone, watchEventTimeZone } from './workflowEventTimeZone';
import { WorkflowEventPeriod } from './WorkflowEventPeriod';
import { WorkflowEventChart } from './WorkflowEventChart';
import { EventChartScope } from './useEventChartPreference';
import { type EventPeriod, resolveEventPeriod, withEventRunRange } from './workflowEventRanges';
import './WorkflowEventDashboard.css';

type Props = {
  component: Extract<UiGraphComponent, { type: 'eventTable' | 'eventChart' }>;
  path: string;
  revisionKey?: string;
};
type Selection = Pick<Props['component'], 'type' | 'saved'> | { componentId: string; revisionKey: string };
type Range = EventViewResult['range'];
type Page = { period?: Range | { last: NonNullable<EventPeriod['last']> }; cursor?: string };

// Date edits should not redraw the last applied chart or rebuild a page of cells.
const DashboardResult = memo(function DashboardResult({
  result,
  scope,
  pageOnly,
}: {
  result: EventViewResult;
  scope: string;
  pageOnly: boolean;
}) {
  if ('chart' in result) {
    return (
      <EventChartScope.Provider value={scope}>
        <WorkflowEventChart chart={result.chart} webApp />
      </EventChartScope.Provider>
    );
  }
  if (!result.table.headers.length) return <div>No columns selected.</div>;
  return (
    <div className="workflow-events-results">
      <EventCellTable table={result.table} empty="No matching results." pageOnly={pageOnly} />
    </div>
  );
});

// Studio admits one Workflow events reader per server with no queue. A page
// of cards must not race itself for that slot. Release it on error or abort.
let pending = Promise.resolve();
// Published cards have separate React roots but share the same app access.
const accessChanged = new EventTarget();
function requestView(path: string, body: string, signal: AbortSignal) {
  const read = pending.then(async () => {
    signal.throwIfAborted();
    return fetch(path, {
      method: 'POST',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body,
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    });
  });
  pending = read.then(
    () => {},
    () => {},
  );
  return read;
}

export default function WorkflowEventDashboard({ component, path, revisionKey }: Props) {
  const { id, type, saved } = component;
  const scope = 'dashboard.' + id + '.' + saved?.kind + '.' + saved?.id;
  const selection = revisionKey === undefined ? { type, saved } : { componentId: id, revisionKey };
  return <DashboardCard key={scope + type} path={path} selection={selection} scope={scope} />;
}

function DashboardCard({ path, selection, scope }: { path: string; selection: Selection; scope: string }) {
  const [card, setCard] = useState<HTMLElement | null>(null);
  const [period, setPeriod] = useState<EventPeriod>();
  const [page, setPage] = useState<Page & { history: Page[]; timeZone: string }>(() => ({
    history: [],
    timeZone: readEventTimeZone(),
  }));
  const [result, setResult] = useState<EventViewResult>();
  const [error, setError] = useState<{ message: string; retry?: boolean }>();
  const [loading, setLoading] = useState(true);
  const { history, cursor, timeZone } = page;
  const view = useMemo(() => eventTimeView(timeZone), [timeZone]);
  const body = JSON.stringify({ ...selection, period: page.period, cursor, timeZone: timeZone || undefined });

  useEffect(() => {
    const request = new AbortController();
    const { signal } = request;
    // Once the server resolves a rolling or saved period, a zone change must
    // reuse those exact instants, even when the viewer has edited the form.
    let appliedPeriod = page.period;
    setLoading(true);
    setError(undefined);
    watchEventTimeZone(signal, (zone) => {
      if (zone === timeZone) return;
      request.abort();
      setResult(undefined);
      setPage({ period: appliedPeriod, history: [], timeZone: zone });
    });
    accessChanged.addEventListener(
      path,
      () => {
        request.abort();
        setResult(undefined);
        setPeriod(undefined);
        setLoading(false);
        setError({ message: 'Access or app version changed. Reload the app.' });
      },
      { signal },
    );
    async function load() {
      const response = await requestView(path, body, signal);
      if (!response.ok) {
        if (signal.aborted) return;
        setResult(undefined);
        if ([401, 403, 409].includes(response.status)) {
          accessChanged.dispatchEvent(new Event(path));
          return;
        }
        if (response.status === 404) {
          setError({ message: 'Saved query or report unavailable.' });
          return;
        }
        if (response.status === 400) {
          setPeriod((draft) => draft ?? { from: '', to: '' });
          setError({ message: 'Could not load results. Choose a valid, shorter period and refresh.' });
          return;
        }
        setError({
          message: response.status === 429 ? 'Workflow events is busy.' : 'Could not load results.',
          retry: true,
        });
        return;
      }
      const data: EventViewResult = await response.json();
      if (signal.aborted) return;
      appliedPeriod = data.range;
      setResult(data);
      if (!page.period || 'last' in page.period) {
        const { last, range } = data;
        setPeriod((edited) => (last ? withEventRunRange(edited ?? { ...range, last }, last, range) : edited ?? range));
      }
    }
    void load()
      .catch(() => {
        if (signal.aborted) return;
        setResult(undefined);
        setError({ message: 'Could not load results.', retry: true });
      })
      .finally(() => {
        if (!signal.aborted) setLoading(false);
      });
    return () => request.abort();
  }, [path, body, page, timeZone]);

  const table = result && 'table' in result ? result.table : undefined;
  const back = history.at(-1);
  const nextCursor = table?.nextCursor;
  return (
    <EventTimeView.Provider value={view}>
      <WorkflowEventSelectPortal.Provider value={card}>
        <section
          ref={setCard}
          className="rivet-web-app-card workflow-event-dashboard"
          aria-label={result?.name}
          aria-busy={loading}
        >
          {result && <strong>{result.name}</strong>}
          {period && !period.last && timeZone && <small className="workflow-event-dashboard-zone">{timeZone}</small>}
          {result?.description?.trim() && (
            <div className="workflow-event-dashboard-description">{result.description}</div>
          )}
          {period && (
            <form
              className="workflow-events-controls workflow-events-results-bar"
              onSubmit={(event) => {
                event.preventDefault();
                try {
                  const range = resolveEventPeriod(period);
                  setPage({ timeZone, period: period.last ? { last: period.last } : range, history: [] });
                } catch (error) {
                  setError({ message: error instanceof Error ? error.message : 'Choose a valid date range.' });
                }
              }}
            >
              <WorkflowEventPeriod
                period={period}
                showTimeZone={false}
                onChange={(change) => setPeriod({ ...period, ...change })}
              />
              <div className="workflow-events-actions">
                <button type="submit" className="rivet-web-app-button" disabled={loading} aria-busy={loading}>
                  {loading && <span className="rivet-web-app-running-indicator" aria-hidden="true" />}
                  Refresh
                </button>
              </div>
            </form>
          )}
          {error && <div role="alert">{error.message}</div>}
          {error?.retry && !period && (
            <button type="button" className="rivet-web-app-button" onClick={() => setPage({ timeZone, history: [] })}>
              Retry
            </button>
          )}
          {loading && !period && <div role="status">Loading…</div>}
          {result?.warning && (
            <div role="status" className="workflow-events-warning">
              {result.warning}
            </div>
          )}
          {result && <DashboardResult result={result} scope={scope} pageOnly={!!(back || nextCursor)} />}
          {result && table && (back || nextCursor) && (
            <div className="workflow-event-pages">
              {back && (
                <button
                  type="button"
                  className="rivet-web-app-button"
                  disabled={loading}
                  onClick={() => setPage({ timeZone, ...back, history: history.slice(0, -1) })}
                >
                  Previous page
                </button>
              )}
              {nextCursor && (
                <button
                  type="button"
                  className="rivet-web-app-button"
                  disabled={loading}
                  onClick={() =>
                    setPage({
                      timeZone,
                      period: result.range,
                      cursor: nextCursor,
                      history: [...history, { period: result.range, cursor }],
                    })
                  }
                >
                  Next page
                </button>
              )}
            </div>
          )}
        </section>
      </WorkflowEventSelectPortal.Provider>
    </EventTimeView.Provider>
  );
}
