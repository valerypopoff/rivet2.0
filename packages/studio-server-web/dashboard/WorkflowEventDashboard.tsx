import { memo, useEffect, useState } from 'react';
import { WorkflowEventSelectPortal } from './WorkflowEventSelect';
import type { UiGraphComponent } from '@valerypopoff/rivet2-core';
import type { EventViewResult } from '../../studio-server-shared/workflow-events-charts';
import { WorkflowEventPeriod } from './WorkflowEventPeriod';
import { WorkflowEventChart } from './WorkflowEventChart';
import { EventChartScope } from './useEventChartPreference';
import { type EventPeriod, resolveEventPeriod, withEventRunRange } from './workflowEventsQuery';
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
const DashboardResult = memo(function DashboardResult({ result, scope }: { result: EventViewResult; scope: string }) {
  if ('chart' in result) {
    return (
      <section className="event-chart" aria-label="Result chart">
        <EventChartScope.Provider value={scope}>
          <WorkflowEventChart chart={result.chart} webApp />
        </EventChartScope.Provider>
      </section>
    );
  }
  const { headers, cells } = result.table;
  if (!headers.length) return <div>No columns selected.</div>;
  if (!cells.length) return <div>No matching results.</div>;
  return (
    <div className="workflow-events-results">
      <table>
        <thead>
          <tr>
            {headers.map((text, i) => (
              <th scope="col" key={i}>
                {text}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {cells.map((row, i) => (
            <tr key={i}>
              {row.map((text, j) => (
                <td key={j}>{text}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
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
  const [page, setPage] = useState<Page & { history: Page[] }>({ history: [] });
  const [result, setResult] = useState<EventViewResult>();
  const [error, setError] = useState<{ message: string; retry?: boolean }>();
  const [loading, setLoading] = useState(true);
  const { history, cursor } = page;
  const body = JSON.stringify({ ...selection, period: page.period, cursor });

  useEffect(() => {
    const request = new AbortController();
    const { signal } = request;
    setLoading(true);
    setError(undefined);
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
      setResult(data);
      if (!page.period || 'last' in page.period) {
        const { last, range } = data;
        setPeriod((edited) => (last ? withEventRunRange(edited ?? { ...range, last }, last, range) : range));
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
  }, [path, body, page]);

  const table = result && 'table' in result ? result.table : undefined;
  const back = history.at(-1);
  const nextCursor = table?.nextCursor;
  return (
    <WorkflowEventSelectPortal.Provider value={card}>
      <section
        ref={setCard}
        className="rivet-web-app-card workflow-event-dashboard"
        aria-label={result?.name}
        aria-busy={loading}
      >
        {result && <strong>{result.name}</strong>}
        {period && (
          <form
            className="workflow-events-controls workflow-events-results-bar"
            onSubmit={(event) => {
              event.preventDefault();
              try {
                const range = resolveEventPeriod(period);
                setPage({ period: period.last ? { last: period.last } : range, history: [] });
              } catch (error) {
                setError({ message: error instanceof Error ? error.message : 'Choose a valid date range.' });
              }
            }}
          >
            <WorkflowEventPeriod period={period} onChange={(change) => setPeriod({ ...period, ...change })} />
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
          <button type="button" className="rivet-web-app-button" onClick={() => setPage({ history: [] })}>
            Retry
          </button>
        )}
        {loading && !period && <div role="status">Loading…</div>}
        {result?.warning && (
          <div role="status" className="workflow-events-warning">
            {result.warning}
          </div>
        )}
        {result && <DashboardResult result={result} scope={scope} key={cursor} />}
        {result && table && (back || nextCursor) && (
          <div className="workflow-event-pages">
            {back && (
              <button
                type="button"
                className="rivet-web-app-button"
                disabled={loading}
                onClick={() => setPage({ ...back, history: history.slice(0, -1) })}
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
  );
}
