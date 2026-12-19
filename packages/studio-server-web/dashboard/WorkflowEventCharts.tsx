import { memo, useEffect, useMemo, useState, type ReactNode } from 'react';
import ArrowDownIcon from 'majesticons/line/arrow-down-line.svg?react';
import type { CombineQuery, CombineResult } from '../../studio-server-shared/workflow-events-combine';
import type { WorkflowEventQuery, WorkflowEventQueryResult } from '../../studio-server-shared/workflow-events-types';
import type { AnalysisReport } from './entityAnalytics';
import { SegmentedControl, SegmentedControlButton } from './SegmentedControl';
import { WorkflowEventSelect, type WorkflowEventOption } from './WorkflowEventSelect';
import { EventTimeline } from './EventTimeline';
import {
  analysisChart,
  chartValue,
  combineChart,
  combineChartOptions,
  eventChartQuery,
  summaryChart,
  type EventChart,
} from './workflowEventChartData';
import { workflowEventsRequest } from './workflowEventsApi';
import { triggerBrowserDownload } from './workflowApi';
import { workflowEventChartPng } from './workflowEventChartPng';
import { decodeEventField, encodeEventField, rawEventColumnLabel } from './workflowEventsQuery';
import './WorkflowEventCharts.css';

type QueryProps = { query: WorkflowEventQuery; result: WorkflowEventQueryResult };

function ChartSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: WorkflowEventOption[];
  onChange: (value: string) => void;
}) {
  return (
    <label>
      {label}
      <WorkflowEventSelect
        label={`Chart ${label.toLowerCase()}`}
        value={value}
        options={options}
        searchable={options.length > 6}
        menuMinWidth={260}
        onChange={onChange}
      />
    </label>
  );
}

export function EventsChart({
  query,
  fields,
  onError,
}: {
  query: WorkflowEventQuery;
  fields: WorkflowEventOption[];
  onError: (error: unknown) => void;
}) {
  const [group, setGroup] = useState<string>();
  const defaultGroup = query.timeBucket
    ? ''
    : encodeEventField({ kind: 'metadata', name: query.eventName ? 'source' : 'eventName' });
  const selected = group ?? defaultGroup;
  const options = [{ value: '', label: 'No grouping' }, ...fields];
  // Editing the draft can change discovery suggestions without changing the displayed result.
  if (selected && !fields.some((field) => field.value === selected)) {
    options.push({ value: selected, label: rawEventColumnLabel(decodeEventField(selected)) });
  }
  const summary = useMemo(
    () => eventChartQuery(query, selected ? decodeEventField(selected) : undefined),
    [query, selected],
  );
  const [response, setResponse] = useState<QueryProps | { query: WorkflowEventQuery; error: string }>();
  useEffect(() => {
    const owner = new AbortController();
    void workflowEventsRequest('query', summary, owner.signal).then(
      (result) => {
        if (!owner.signal.aborted) setResponse({ query: summary, result });
      },
      (error) => {
        if (owner.signal.aborted) return;
        onError(error);
        setResponse({ query: summary, error: error instanceof Error ? error.message : 'Could not count events.' });
      },
    );
    return () => owner.abort();
  }, [summary, onError]);

  return (
    <>
      <div className="event-chart-tools">
        <ChartSelect label="Group by" value={selected} onChange={setGroup} options={options} />
        <span>Counts all pages in a separate read using the last query’s filters and dates.</span>
      </div>
      {response?.query !== summary ? (
        <span role="status">Counting events…</span>
      ) : 'error' in response ? (
        <span role="alert">{response.error}</span>
      ) : (
        <>
          <SummaryChart {...response} />
          {Number(response.result.excludedCount) > 0 && (
            <div className="event-chart-note">
              {response.result.excludedCount} event{response.result.excludedCount === '1' ? '' : 's'} omitted due to
              unsupported group values.
            </div>
          )}
        </>
      )}
    </>
  );
}

// Draft edits can rerender the modal on every keystroke. Only redraw applied results when their inputs change.
export const SummaryChart = memo(function SummaryChart({ query, result }: QueryProps) {
  return <Chart chart={summaryChart(query, result)} />;
});

export const AnalyticsChart = memo(function AnalyticsChart(report: AnalysisReport) {
  const [contributions, setContributions] = useState(false);
  const chart = analysisChart(report, contributions);
  return (
    <Chart chart={chart}>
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
    </Chart>
  );
});

export const CombineChart = memo(function CombineChart({
  query,
  result,
}: {
  query: CombineQuery;
  result: CombineResult;
}) {
  const [grouping, setGroup] = useState<string>();
  const group = grouping ?? (query.timeBucket ? '' : 'matches');
  const [metric, setMetric] = useState('');
  const { groups, metrics } = useMemo(() => combineChartOptions(query, result, metric), [query, result, metric]);
  return (
    <>
      <div className="event-chart-tools">
        {metrics.length > 1 && <ChartSelect label="Show" value={metric} options={metrics} onChange={setMetric} />}
        <ChartSelect label="Group by" value={group} options={groups} onChange={setGroup} />
        <span>Each combined row contributes once across all pages.</span>
      </div>
      <Chart chart={combineChart(query, result, group, metric)} />
    </>
  );
});

function DownloadChart() {
  const [status, setStatus] = useState<'idle' | 'saving' | 'failed'>('idle');
  const saving = status === 'saving';
  return (
    <div className="event-chart-export">
      {status === 'failed' && <span role="alert">Could not save the chart. Try fewer groups.</span>}
      <button
        type="button"
        title="Download chart as PNG"
        aria-label="Download chart as PNG"
        aria-busy={saving}
        disabled={saving}
        onClick={async (event) => {
          const button = event.currentTarget;
          const chart = button.closest<HTMLElement>('.event-chart');
          if (!chart) return;
          setStatus('saving');
          try {
            const blob = await workflowEventChartPng(chart);
            if (button.isConnected) triggerBrowserDownload(blob, 'workflow-events-chart.png');
            setStatus('idle');
          } catch {
            setStatus('failed');
          }
        }}
      >
        <ArrowDownIcon aria-hidden="true" />
        {saving ? 'Saving…' : 'PNG'}
      </button>
    </div>
  );
}

function Chart({ chart, children }: { chart: EventChart; children?: ReactNode }) {
  const { metric, dimension, points, bucket, dates, note } = chart;
  const only = points[0];
  if (!only) return <div className="event-chart-note">{note ?? 'No data to chart.'}</div>;
  if (points.some((p) => !Number.isFinite(p.value) || (Number.isInteger(p.value) && !Number.isSafeInteger(p.value)))) {
    return (
      <div className="event-chart-note">
        A value is outside the supported chart range. See the table for exact values.
      </div>
    );
  }
  return (
    <>
      <div className="event-chart-heading">
        <strong>{metric}</strong>
        {dimension && <span>by {dimension}</span>}
        {children}
        <DownloadChart />
      </div>
      {bucket ? (
        <EventTimeline key={dimension} chart={chart} bucket={bucket} />
      ) : dimension ? (
        <CategoryBars key={dimension} chart={chart} />
      ) : (
        <div className="event-chart-single">
          <strong>{chartValue(only.value, dates)}</strong>
          {only.detail && <span>{only.detail}</span>}
          <span>Choose a time split and run again to see a trend.</span>
        </div>
      )}
      {note && <div className="event-chart-note">{note}</div>}
    </>
  );
}

const byLabel = new Intl.Collator(undefined, { numeric: true });
function CategoryBars({ chart }: { chart: EventChart }) {
  const { points, dates, distribution } = chart;
  const [byValue, setByValue] = useState(!distribution);
  const [search, setSearch] = useState('');
  const values = points.map((p) => p.value);
  const low = Math.min(...values, dates ? Infinity : 0);
  const high = Math.max(...values, dates ? -Infinity : 0);
  const position = (n: number) => (high === low ? (dates ? 50 : 0) : ((n - low) / (high - low)) * 100);
  const zero = position(0);
  const filter = points.length > 10 ? search.trim().toLowerCase() : '';
  const matches = points.filter((p) => p.label.toLowerCase().includes(filter));
  // The server orders distribution categories by typed group and value, including signed decimals.
  if (byValue) matches.sort((a, b) => b.value - a.value);
  else if (!distribution) matches.sort((a, b) => byLabel.compare(a.label, b.label));
  return (
    <>
      {points.length > 1 && (
        <div className="event-chart-tools">
          <SegmentedControl label="Sort chart">
            <SegmentedControlButton selected={byValue} onClick={() => setByValue(true)}>
              Highest first
            </SegmentedControlButton>
            <SegmentedControlButton selected={!byValue} onClick={() => setByValue(false)}>
              By label
            </SegmentedControlButton>
          </SegmentedControl>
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
        </div>
      )}
      {dates && (
        <div className="event-chart-note">
          {chartValue(low, true)} — {chartValue(high, true)}
        </div>
      )}
      <div className="event-chart-ranking" role="list" aria-label={chart.metric}>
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
              <strong>{chartValue(value, dates)}</strong>
              {detail && <small>{detail}</small>}
            </div>
          </div>
        ))}
      </div>
      {!matches.length && <div className="event-chart-note">No matching groups.</div>}
    </>
  );
}
