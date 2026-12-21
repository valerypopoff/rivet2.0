import { useEventTimeView } from './workflowEventTimeZone';
import { memo, useEffect, useMemo, useState } from 'react';
import { WorkflowEventChart } from './WorkflowEventChart';
import type { CombineQuery, CombineResult } from '../../studio-server-shared/workflow-events-combine';
import type { WorkflowEventQuery, WorkflowEventQueryResult } from '../../studio-server-shared/workflow-events-types';
import type { AnalysisReport } from './entityAnalytics';
import { WorkflowEventSelect, type WorkflowEventOption } from './WorkflowEventSelect';
import {
  analysisChart,
  combineChart,
  combineChartOptions,
  eventChartQuery,
  defaultEventChartGroup,
  summaryChart,
} from './workflowEventChartData';
import { workflowEventsRequest } from './workflowEventsApi';
import { decodeEventField, encodeEventField, rawEventColumnLabel } from './workflowEventsQuery';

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
  const defaultGroup = defaultEventChartGroup(query);
  const selected = group ?? (defaultGroup ? encodeEventField(defaultGroup) : '');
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
  return <WorkflowEventChart chart={summaryChart(query, result)} />;
});

export const AnalyticsChart = memo(function AnalyticsChart(report: AnalysisReport) {
  const { formatTime } = useEventTimeView();
  return <WorkflowEventChart chart={analysisChart(report, formatTime)} />;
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
      <WorkflowEventChart chart={combineChart(query, result, group, metric)} />
    </>
  );
});
