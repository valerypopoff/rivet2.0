import { useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { useEventChartPreference } from './useEventChartPreference';
import { EventSortButton } from './EventSortButton';
import { sortEventRows } from './workflowEventSort';
import type { SortDirection } from '../../studio-server-shared/workflow-events-presentation';
import { useEventChartValue } from './useEventChartValue';
import {
  contributorChart,
  supportedChartValues,
  type EventChart,
} from '../../studio-server-shared/workflow-events-charts';
import { SegmentedControl, SegmentedControlButton } from './SegmentedControl';
import { EventTimeline } from './EventTimeline';
import { triggerBrowserDownload } from './browserDownload';
import { workflowEventChartPng } from './workflowEventChartPng';
import './WorkflowEventCharts.css';

function useChartDownload() {
  const [status, setStatus] = useState<'idle' | 'saving' | 'failed'>('idle');
  async function download(chart: HTMLElement | null) {
    if (!chart || status === 'saving') return;
    setStatus('saving');
    try {
      const blob = await workflowEventChartPng(chart);
      if (chart.isConnected) triggerBrowserDownload(blob, 'workflow-events-chart.png');
      setStatus('idle');
    } catch {
      setStatus('failed');
    }
  }
  const error = status === 'failed' && <span role="alert">Could not save the chart. Try fewer groups.</span>;
  return { download, error, saving: status === 'saving' };
}

function DownloadButton() {
  const { download, error, saving } = useChartDownload();
  return (
    <div className="event-chart-export">
      {error}
      <button
        type="button"
        className="event-chart-export-button"
        title="Download chart as PNG"
        aria-label="Download chart as PNG"
        aria-busy={saving}
        disabled={saving}
        onClick={(event) => void download(event.currentTarget.closest<HTMLElement>('.event-chart'))}
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M12 4v16m-7-7 7 7 7-7" />
        </svg>
        {saving ? 'Saving…' : 'PNG'}
      </button>
    </div>
  );
}

// Keep menu state local so opening it doesn't re-render the plot.
function WebAppChart({ children }: { children: ReactNode }) {
  const chart = useRef<HTMLElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ x: number; y: number }>();
  const { download, error, saving } = useChartDownload();

  useLayoutEffect(() => {
    const panel = menu.current;
    if (!position || !panel) return;
    // Use the top layer where available so the builder cannot clip the menu.
    panel.popover = 'auto';
    panel.showPopover?.();
    panel.style.left = Math.max(0, Math.min(position.x, window.innerWidth - panel.offsetWidth)) + 'px';
    panel.style.top = Math.max(0, Math.min(position.y, window.innerHeight - panel.offsetHeight)) + 'px';
    panel.querySelector('button')?.focus({ preventScroll: true });

    // A fixed menu must not stay above another card when the chart moves.
    const close = () => setPosition(undefined);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [position]);

  function openMenu(event: MouseEvent<HTMLElement>) {
    if (
      !(event.target instanceof Element) ||
      event.target.closest('input, textarea, [role="combobox"], [role="listbox"]')
    )
      return;
    event.preventDefault();
    if (!saving && !menu.current?.contains(event.target)) setPosition({ x: event.clientX, y: event.clientY });
  }

  return (
    <section ref={chart} className="event-chart" aria-label="Result chart" tabIndex={0} onContextMenu={openMenu}>
      {children}
      {error && <div className="event-chart-export">{error}</div>}
      {position && (
        <div
          ref={menu}
          className="event-chart-export rivet-web-app-context-menu"
          role="menu"
          aria-label="Chart actions"
          onBlur={() => setPosition(undefined)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              chart.current?.focus({ preventScroll: true });
            }
          }}
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setPosition(undefined);
              void download(chart.current);
            }}
          >
            Download PNG
          </button>
        </div>
      )}
    </section>
  );
}

export function WorkflowEventChart({ chart: result, webApp = false }: { chart: EventChart; webApp?: boolean }) {
  const [contributions, setContributions] = useEventChartPreference('contributors', false);
  const chart = contributions ? contributorChart(result) : result;
  const { metric, dimension, points, bucket, dates, note } = chart;
  const chartValue = useEventChartValue(dates);
  const only = points[0];
  if (!only || !supportedChartValues(points)) {
    const message = only
      ? 'A value is outside the supported chart range. See the table for exact values.'
      : note ?? 'No data to chart.';
    const empty = <div className="event-chart-note">{message}</div>;
    return webApp ? (
      <section className="event-chart" aria-label="Result chart">
        {empty}
      </section>
    ) : (
      empty
    );
  }
  const content = (
    <>
      {(!webApp || chart.contributorLabel) && (
        <div className="event-chart-heading">
          {!webApp && <strong>{metric}</strong>}
          {!webApp && dimension && <span>by {dimension}</span>}
          {chart.contributorLabel && (
            <SegmentedControl label="Chart metric">
              <SegmentedControlButton selected={!contributions} onClick={() => setContributions(false)}>
                Result
              </SegmentedControlButton>
              <SegmentedControlButton selected={contributions} onClick={() => setContributions(true)}>
                {chart.contributorLabel}
              </SegmentedControlButton>
            </SegmentedControl>
          )}
          {!webApp && <DownloadButton />}
        </div>
      )}
      {bucket ? (
        <EventTimeline key={dimension} chart={chart} bucket={bucket} />
      ) : dimension ? (
        <CategoryBars key={dimension} chart={chart} />
      ) : (
        <div className="event-chart-single">
          <strong>{chartValue(only.value)}</strong>
          {only.detail && <span>{only.detail}</span>}
          {!webApp && <span>Choose a time split and run again to see a trend.</span>}
        </div>
      )}
      {note && <div className="event-chart-note">{note}</div>}
    </>
  );
  return webApp ? <WebAppChart>{content}</WebAppChart> : content;
}

function CategoryBars({ chart }: { chart: EventChart }) {
  const { points, dates, distribution } = chart;
  const chartValue = useEventChartValue(dates);
  const order = distribution ? 'distribution-order' : 'order';
  const [byValue, setByValue] = useEventChartPreference(order, !distribution);
  const [descending, setDescending] = useEventChartPreference(order + '-descending', byValue);
  const [search, setSearch] = useState('');
  const ranking = useRef<HTMLDivElement>(null);
  const direction = descending ? 'descending' : 'ascending';
  function sort(column: 'label' | 'value', next: SortDirection) {
    setByValue(column === 'value');
    setDescending(next === 'descending');
    if (ranking.current) ranking.current.scrollTop = 0;
  }
  const values = points.map((p) => p.value);
  const low = Math.min(...values, dates ? Infinity : 0);
  const high = Math.max(...values, dates ? -Infinity : 0);
  const position = (n: number) => (high === low ? (dates ? 50 : 0) : ((n - low) / (high - low)) * 100);
  const zero = position(0);
  const filter = points.length > 10 ? search.trim().toLowerCase() : '';
  const filtered = points.filter((p) => p.label.toLowerCase().includes(filter));
  // Distributions already have the server's typed order for compound labels.
  const matches =
    distribution && !byValue
      ? descending
        ? filtered.reverse()
        : filtered
      : sortEventRows(filtered, (p) => (byValue ? p.value : p.labelRank ?? p.label), direction);
  return (
    <>
      {points.length > 1 && (
        <div className="event-chart-tools event-ranking-tools">
          <EventSortButton
            label="label"
            caption="Label"
            direction={byValue ? undefined : direction}
            onSort={(next) => sort('label', next)}
          />
          {points.length > 10 && (
            <>
              <input
                aria-label="Filter chart groups"
                type="search"
                placeholder="Find a group…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              <span>
                {matches.length} of {points.length}
              </span>
            </>
          )}
          <EventSortButton
            label="value"
            caption="Value"
            initial="descending"
            direction={byValue ? direction : undefined}
            onSort={(next) => sort('value', next)}
          />
        </div>
      )}
      {dates && (
        <div className="event-chart-note">
          {chartValue(low)} — {chartValue(high)}
        </div>
      )}
      <div ref={ranking} className="event-chart-ranking" role="list" aria-label={chart.metric}>
        {matches.map(({ key, label, value, detail }) => (
          <div className="event-chart-row" role="listitem" key={key}>
            <span title={label}>{label}</span>
            <div className="event-chart-track" aria-hidden="true">
              {dates ? (
                <i className="event-chart-dot" style={{ left: position(value) + '%' }} />
              ) : (
                <>
                  <i className="event-chart-zero" style={{ left: zero + '%' }} />
                  <i
                    className={value < 0 ? 'negative' : ''}
                    style={{
                      left: Math.min(zero, position(value)) + '%',
                      width: Math.abs(position(value) - zero) + '%',
                    }}
                  />
                </>
              )}
            </div>
            <div className="event-chart-reading">
              <strong>{chartValue(value)}</strong>
              {detail && <small>{detail}</small>}
            </div>
          </div>
        ))}
      </div>
      {!matches.length && <div className="event-chart-note">No matching groups.</div>}
    </>
  );
}
