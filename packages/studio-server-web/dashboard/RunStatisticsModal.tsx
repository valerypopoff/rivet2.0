import Checkbox from '@atlaskit/checkbox';
import ModalDialog, { ModalBody, ModalTransition } from '@atlaskit/modal-dialog';
import Select from '@atlaskit/select';
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  type XAxisTickContentProps,
  YAxis,
} from 'recharts';
import { useEffect, useState, type FC } from 'react';

import type {
  WorkflowProjectItem,
  WorkflowRunStatisticsStatusCounts,
  WorkflowRunStatisticsAggregation,
  WorkflowRunStatisticsPeriod,
  WorkflowRunStatisticsResponse,
  WorkflowRunStatisticsView as StatisticsView,
  WorkflowRunStatisticsTargetSummary,
} from './types';
import { SegmentedControl, SegmentedControlButton } from './SegmentedControl';
import { getWorkflowRunStatisticsTargetKey } from './types';
import { fetchWorkflowRunStatistics, fetchWorkflowRunStatisticsCatalog } from './workflowApi';
import { chartValueLabels } from './chartValueLabels';
import './RunStatisticsModal.css';

type PeriodPreset = '24h' | '7d' | '30d' | '90d' | 'custom';
type RunKind = 'published' | 'latest' | 'both';
type ChartGrouping = Exclude<WorkflowRunStatisticsAggregation, 'auto'>;

const targetLabels = { endpoint: 'Endpoint', project: 'Project', web_app: 'Web app action' };
const viewDescriptions = {
  endpoint: 'Includes retained runs from every project that served the selected endpoint.',
  project: 'Includes the selected project’s endpoint runs across all endpoint names.',
  web_app: 'Compare duration and estimated AI cost for the selected web app action.',
};

type RunStatisticsModalProps = {
  isOpen: boolean;
  initialProject?: WorkflowProjectItem | null;
  onClose: () => void;
};

const periodOptions: Array<{ value: Exclude<PeriodPreset, 'custom'>; label: string }> = [
  { value: '24h', label: '24 hours' },
  { value: '7d', label: '7 days' },
  { value: '30d', label: '30 days' },
  { value: '90d', label: '90 days' },
];

const timestampFormatter = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});
const chartDateFormatter = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const chartTimeFormatter = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });

function formatChartTimestamp(value: unknown): string {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  return timestampFormatter.format(new Date(value));
}

function renderChartTimestampTick({ x, y, textAnchor, payload }: XAxisTickContentProps) {
  const date = new Date(payload.value);
  return (
    <text x={x} y={y} textAnchor={textAnchor} fontSize={11} fill="var(--grey-light)" aria-label={timestampFormatter.format(date)}>
      <tspan x={x} dy="0.71em">{chartDateFormatter.format(date)}</tspan>
      <tspan x={x} dy="1.3em">{chartTimeFormatter.format(date)}</tspan>
    </text>
  );
}

const timeAxisProps = {
  dataKey: 'from',
  height: 48,
  fontSize: 11,
  minTickGap: 36,
  tickMargin: 6,
  tick: renderChartTimestampTick,
  tickFormatter: formatChartTimestamp,
  tickLine: { stroke: 'var(--grey-light)' },
  axisLine: { stroke: 'rgba(255, 255, 255, 0.16)' },
};

// Green, yellow, and red are reserved for run outcomes in this modal.
const CHART_MEDIAN_COLOR = '#5aa9ff';
const CHART_P95_COLOR = '#c58aff';
const durationLines = [
  { dataKey: 'medianDurationMs', name: 'Median', stroke: CHART_MEDIAN_COLOR },
  { dataKey: 'p95DurationMs', name: 'P95', stroke: CHART_P95_COLOR },
] as const;
const costLines = [
  { dataKey: 'knownCostUsd', name: 'Known subtotal', stroke: CHART_MEDIAN_COLOR, yAxisId: 'subtotal' },
  { dataKey: 'averageCompleteCostUsd', name: 'Average per complete run', stroke: CHART_P95_COLOR, yAxisId: 'average' },
] as const;
const costFormatter = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', maximumSignificantDigits: 6 });

function formatCost(value: number | null | undefined): string {
  return value == null || !Number.isFinite(value) ? 'Unavailable' : costFormatter.format(value);
}

function getPeriod(preset: Exclude<PeriodPreset, 'custom'>): WorkflowRunStatisticsPeriod {
  const to = new Date();
  const durationByPreset = {
    '24h': 24 * 60 * 60 * 1000,
    '7d': 7 * 24 * 60 * 60 * 1000,
    '30d': 30 * 24 * 60 * 60 * 1000,
    '90d': 90 * 24 * 60 * 60 * 1000,
  } as const;
  return {
    from: new Date(to.getTime() - durationByPreset[preset]).toISOString(),
    to: to.toISOString(),
  };
}

function toDateTimeLocal(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const offset = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 16);
}

function formatDuration(value: number | null): string {
  if (value == null) return 'No runs';
  if (value < 1_000) return `${Math.round(value)} ms`;
  if (value < 60_000) return `${(value / 1_000).toFixed(value < 10_000 ? 2 : 1)} s`;
  const totalSeconds = Math.round(value / 1_000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes} m ${seconds} s`;
}

function formatAxisDuration(value: number): string {
  if (value < 1_000) return `${Math.round(value)}ms`;
  return `${(value / 1_000).toFixed(value < 10_000 ? 1 : 0)}s`;
}

function formatTargetLabel(summary: WorkflowRunStatisticsTargetSummary): string {
  if (summary.target.surface === 'endpoint') {
    return summary.target.endpointName === undefined
      ? summary.projectName
      : summary.endpointNameAtExecution?.trim() || summary.target.endpointName;
  }
  if (summary.isLegacy) return `Legacy action - ${summary.endpointNameAtExecution ?? 'unknown route'}`;
  const component = summary.componentLabel || summary.componentType || 'Action';
  return `${summary.uiGraphName || 'Web app'} - ${component}`;
}

function targetOption(summary: WorkflowRunStatisticsTargetSummary): StatisticsTargetOption {
  const { target, totalRuns } = summary;
  const count = `${totalRuns.toLocaleString()} recorded ${totalRuns === 1 ? 'run' : 'runs'}`;
  return {
    target,
    value: getWorkflowRunStatisticsTargetKey(target),
    label: formatTargetLabel(summary),
    description: target.surface === 'web_app' ? `${summary.projectName} - ${count}` : count,
    path: target.workflowId === undefined ? undefined : summary.projectRelativePath,
  };
}

function hasValidPeriod(period: WorkflowRunStatisticsPeriod): boolean {
  const from = Date.parse(period.from);
  const to = Date.parse(period.to);
  return Number.isFinite(from) && Number.isFinite(to) && from < to;
}

function updateDateTimePeriod(
  period: WorkflowRunStatisticsPeriod,
  key: keyof WorkflowRunStatisticsPeriod,
  value: string,
): WorkflowRunStatisticsPeriod {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp)
    ? { ...period, [key]: new Date(timestamp).toISOString() }
    : { ...period, [key]: value };
}

function MetricCard({ label, value }: { label: string; value: number | null }) {
  return (
    <div className="run-statistics-metric-card">
      <div className="run-statistics-metric-label">{label}</div>
      <div className="run-statistics-metric-value">{formatDuration(value)}</div>
    </div>
  );
}

function ChartGroupingControl({ label, value, onChange }: {
  label: string;
  value: ChartGrouping;
  onChange: (value: ChartGrouping) => void;
}) {
  return (
    <SegmentedControl label={label}>
      <SegmentedControlButton selected={value === 'day'} onClick={() => onChange('day')}>By day</SegmentedControlButton>
      <SegmentedControlButton selected={value === 'week'} onClick={() => onChange('week')}>By week</SegmentedControlButton>
    </SegmentedControl>
  );
}

function getStatusTotal(counts: WorkflowRunStatisticsStatusCounts): number {
  return counts.succeeded + counts.failed + counts.suspicious;
}

function formatPercentage(count: number, total: number): string {
  if (count === 0 || total === 0) return '0%';
  const percentage = (count / total) * 100;
  return percentage < 1 ? '<1%' : `${Math.round(percentage)}%`;
}

function OutcomeCard({
  label,
  tone,
  count,
  total,
}: {
  label: string;
  tone: 'succeeded' | 'failed' | 'warning';
  count: number;
  total: number;
}) {
  return (
    <div className={`run-statistics-outcome-card ${tone}`}>
      <div className="run-statistics-outcome-heading">
        <div className="run-statistics-metric-label">{label}</div>
        <div className="run-statistics-outcome-value" title="Share of included runs">{total > 0 ? formatPercentage(count, total) : '—'}</div>
      </div>
      <div className="run-statistics-outcome-count">
        {count.toLocaleString()} {count === 1 ? 'run' : 'runs'}
      </div>
    </div>
  );
}

type StatisticsTargetOption = {
  target: WorkflowRunStatisticsTargetSummary['target'];
  description: string;
  label: string;
  path?: string;
  value: string;
};

function StatisticsTargetSelect({
  view,
  options,
  selected,
  onSelect,
}: {
  view: StatisticsView;
  options: StatisticsTargetOption[];
  selected: StatisticsTargetOption | null;
  onSelect: (key: string) => void;
}) {
  return (
    <Select
      inputId="run-statistics-target-select"
      className="run-statistics-target-select"
      classNamePrefix="run-statistics-target-select"
      options={options}
      value={selected}
      onChange={(option: StatisticsTargetOption | null) => { if (option) onSelect(option.value); }}
      formatOptionLabel={(option: StatisticsTargetOption, { context }: { context: 'menu' | 'value' }) => (
        <div className="run-statistics-target-option">
          <div className="run-statistics-target-option-label">{option.label}</div>
          {context === 'menu' ? <div className="run-statistics-target-option-description">{option.description}</div> : null}
          {context === 'menu' && option.path ? (
            <div className="run-statistics-target-option-description run-statistics-target-option-path">
              {option.path}
            </div>
          ) : null}
        </div>
      )}
      isSearchable
      menuPlacement="auto"
      menuPortalTarget={typeof document === 'undefined' ? undefined : document.body}
      menuPosition="fixed"
      aria-label={targetLabels[view]}
    />
  );
}

export const RunStatisticsModal: FC<RunStatisticsModalProps> = ({ isOpen, initialProject = null, onClose }) => {
  const [view, setView] = useState<StatisticsView>(initialProject ? 'project' : 'endpoint');
  const [periodPreset, setPeriodPreset] = useState<PeriodPreset>('7d');
  const [period, setPeriod] = useState<WorkflowRunStatisticsPeriod>(() => getPeriod('7d'));
  const [runKind, setRunKind] = useState<RunKind>('published');
  const [durationGrouping, setDurationGrouping] = useState<ChartGrouping>('day');
  const [costGrouping, setCostGrouping] = useState<ChartGrouping>('day');
  const [includeFailed, setIncludeFailed] = useState(false);
  const [includeWarnings, setIncludeWarnings] = useState(false);
  const [catalogResult, setCatalogResult] = useState<{
    view: StatisticsView;
    options: StatisticsTargetOption[];
    error?: string;
  } | null>(null);
  const [selections, setSelections] = useState<Partial<Record<StatisticsView, string>>>({});
  const [statisticsResult, setStatisticsResult] = useState<{
    data: WorkflowRunStatisticsResponse;
    populationKey: string;
  } | null>(null);
  const [statisticsLoading, setStatisticsLoading] = useState(false);
  const [statisticsError, setStatisticsError] = useState<{ queryKey: string; message: string } | null>(null);
  const [statisticsRefresh, setStatisticsRefresh] = useState(0);

  const validPeriod = hasValidPeriod(period);
  const catalog = catalogResult?.view === view ? catalogResult : null;
  const selectedTarget = catalog?.options.find(({ value }) => value === selections[view]) ?? null;
  const statisticsPopulationKey = selectedTarget
    ? JSON.stringify([selectedTarget.value, period.from, period.to, runKind, includeFailed, includeWarnings])
    : null;
  const statisticsQueryKey = statisticsPopulationKey
    ? JSON.stringify([statisticsPopulationKey, durationGrouping, costGrouping])
    : null;
  const statistics = statisticsResult?.data ?? null;
  const statisticsReady = Boolean(
    statistics &&
    validPeriod &&
    statisticsPopulationKey &&
    statisticsResult?.populationKey === statisticsPopulationKey,
  );

  useEffect(() => {
    if (!isOpen) return;
    const controller = new AbortController();
    setCatalogResult(null);
    void fetchWorkflowRunStatisticsCatalog(view, { signal: controller.signal })
      .then(({ targets }) => {
        if (controller.signal.aborted) return;
        const options = targets.map(targetOption);
        const project = view === 'project' ? initialProject : null;
        const requested = project && options.find(({ target }) => target.workflowId === project.id);
        if (project && !requested) {
          options.unshift(targetOption({
            target: { surface: 'endpoint', workflowId: project.id },
            projectName: project.name,
            projectRelativePath: project.relativePath,
            totalRuns: 0,
          }));
        }
        setCatalogResult({ view, options });
        setSelections((current) => {
          if (options.some(({ value }) => value === current[view])) return current;
          return { ...current, [view]: requested?.value ?? options[0]?.value };
        });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setCatalogResult({
          view,
          options: [],
          error: error instanceof Error ? error.message : 'Unable to load run statistics targets.',
        });
      });
    return () => controller.abort();
  }, [initialProject, isOpen, view]);

  useEffect(() => {
    if (!isOpen || !selectedTarget || !validPeriod || !statisticsPopulationKey || !statisticsQueryKey) {
      setStatisticsResult(null);
      setStatisticsLoading(false);
      setStatisticsError(null);
      return;
    }
    const controller = new AbortController();
    const requestKey = statisticsQueryKey;
    setStatisticsLoading(true);
    setStatisticsError(null);
    void fetchWorkflowRunStatistics(
      {
        target: selectedTarget.target,
        period,
        runKind,
        includeFailed,
        includeWarnings,
        aggregation: durationGrouping,
        costAggregation: costGrouping,
      },
      { signal: controller.signal },
    )
      .then((nextStatistics) => {
        if (controller.signal.aborted) return;
        setStatisticsResult({ data: nextStatistics, populationKey: statisticsPopulationKey });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setStatisticsError({
          queryKey: requestKey,
          message: error instanceof Error ? error.message : 'Unable to load run statistics.',
        });
      })
      .finally(() => {
        if (!controller.signal.aborted) setStatisticsLoading(false);
      });
    return () => controller.abort();
  }, [isOpen, selectedTarget, statisticsPopulationKey, statisticsQueryKey, validPeriod, statisticsRefresh]);

  if (!isOpen) return null;

  const durationLabels = chartValueLabels(statistics?.buckets ?? [], durationLines, formatDuration);
  const costLabels = chartValueLabels(statistics?.costBuckets ?? [], costLines, formatCost);
  const currentStatusTotal = statistics ? getStatusTotal(statistics.currentStatusCounts) : 0;
  const includedStatusTotal = statistics?.current.runCount ?? 0;
  const incompleteRuns = statisticsReady ? statistics?.incompleteRuns ?? 0 : 0;
  const selectedPeriodLabel = validPeriod
    ? `${timestampFormatter.format(new Date(period.from))} to ${timestampFormatter.format(new Date(period.to))}`
    : 'Choose a valid period';

  return (
    <ModalTransition>
      <ModalDialog testId="run-statistics-modal" label="Run statistics" onClose={onClose}>
        <ModalBody>
          <div className="project-settings-modal-shell run-statistics-shell">
            <div className="project-settings-modal-header-row run-statistics-header-row">
              <div className="run-statistics-header-content">
                <div className="project-settings-modal-heading run-statistics-heading">
                  <div className="project-settings-modal-title run-statistics-title">Run statistics</div>
                  <div className="run-statistics-help">{viewDescriptions[view]}</div>
                </div>
                <SegmentedControl className="run-statistics-surface-switcher" label="Statistics view">
                  <SegmentedControlButton selected={view === 'endpoint'} onClick={() => setView('endpoint')}>Endpoints</SegmentedControlButton>
                  <SegmentedControlButton selected={view === 'project'} onClick={() => setView('project')}>Projects</SegmentedControlButton>
                  <SegmentedControlButton selected={view === 'web_app'} onClick={() => setView('web_app')}>Web apps</SegmentedControlButton>
                </SegmentedControl>
              </div>
              <button type="button" className="project-settings-close-button" onClick={onClose} aria-label="Close run statistics">&times;</button>
            </div>

            <div className="project-settings-modal-content run-statistics-content">
              <div className="run-statistics-target-control">
                <label className="run-recordings-field-label" htmlFor="run-statistics-target-select">{targetLabels[view]}</label>
                {!catalog ? (
                  <div className="run-statistics-empty-state">Loading available runs...</div>
                ) : catalog.error ? (
                  <div className="project-settings-error" role="alert">{catalog.error}</div>
                ) : catalog.options.length === 0 ? (
                  <div className="run-statistics-empty-state">No retained recorded runs.</div>
                ) : (
                  <StatisticsTargetSelect
                    view={view}
                    options={catalog.options}
                    selected={selectedTarget}
                    onSelect={(key) => setSelections((current) => ({ ...current, [view]: key }))}
                  />
                )}
                {view === 'project' && selectedTarget?.path ? (
                  <div className="run-statistics-selected-project-path">{selectedTarget.path}</div>
                ) : null}
              </div>

              <div className="run-statistics-controls">
                <div className="run-statistics-control-group">
                  <div className="run-recordings-field-label">Period</div>
                  <SegmentedControl className="run-statistics-period-options" label="Period">
                    {periodOptions.map((option) => (
                      <SegmentedControlButton
                        key={option.value}
                        selected={periodPreset === option.value}
                        onClick={() => {
                          setPeriodPreset(option.value);
                          setPeriod(getPeriod(option.value));
                        }}
                      >
                        {option.label}
                      </SegmentedControlButton>
                    ))}
                    <SegmentedControlButton selected={periodPreset === 'custom'} onClick={() => setPeriodPreset('custom')}>Custom</SegmentedControlButton>
                  </SegmentedControl>
                </div>
                <div className="run-statistics-control-group">
                  <div className="run-recordings-field-label">Version</div>
                  <SegmentedControl label="Version">
                    {(['published', 'latest', 'both'] as RunKind[]).map((value) => (
                      <SegmentedControlButton key={value} selected={runKind === value} onClick={() => setRunKind(value)}>
                        {value === 'both' ? 'Both' : value.charAt(0).toUpperCase() + value.slice(1)}
                      </SegmentedControlButton>
                    ))}
                  </SegmentedControl>
                </div>
                <div className="run-statistics-control-group">
                  <div className="run-statistics-status-options" role="group" aria-label="Included runs">
                    <Checkbox label="Include failed runs" isChecked={includeFailed} onChange={(event) => setIncludeFailed(event.currentTarget.checked)} />
                    <Checkbox label="Include runs with warnings" isChecked={includeWarnings} onChange={(event) => setIncludeWarnings(event.currentTarget.checked)} />
                  </div>
                </div>
              </div>

              {periodPreset === 'custom' ? (
                <div className="run-statistics-custom-period">
                  <label>
                    <span>From</span>
                    <input
                      type="datetime-local"
                      value={toDateTimeLocal(period.from)}
                      onChange={(event) => {
                        const value = event.currentTarget.value;
                        setPeriod((current) => updateDateTimePeriod(current, 'from', value));
                      }}
                    />
                  </label>
                  <label>
                    <span>To</span>
                    <input
                      type="datetime-local"
                      value={toDateTimeLocal(period.to)}
                      onChange={(event) => {
                        const value = event.currentTarget.value;
                        setPeriod((current) => updateDateTimePeriod(current, 'to', value));
                      }}
                    />
                  </label>
                </div>
              ) : null}

              {!validPeriod ? <div className="project-settings-error">The period end must be after its start.</div> : null}
              {statisticsReady && currentStatusTotal === 0 && incompleteRuns === 0 ? (
                <div className="run-statistics-empty-state">No runs for this target match the selected period and version.</div>
              ) : null}
              {statisticsError && statisticsError.queryKey === statisticsQueryKey ? (
                <div className="project-settings-error" role="alert">
                  {statisticsError.message}
                  {statisticsReady ? ' The previous chart grouping is still shown.' : ''}{' '}
                  <button type="button" className="run-recordings-page-button" onClick={() => setStatisticsRefresh((value) => value + 1)}>Try again</button>
                </div>
              ) : null}
              <section className="run-statistics-details" aria-live="polite" aria-busy={statisticsLoading}>
                {selectedTarget ? (
                  <>
                    <div className="run-statistics-period-label">{statisticsReady ? `${includedStatusTotal.toLocaleString()} ${includedStatusTotal === 1 ? 'run' : 'runs'}, ` : ''}{selectedPeriodLabel}</div>
                    {statisticsLoading && !statisticsReady ? <div className="run-statistics-empty-state">Calculating statistics...</div> : null}
                    {incompleteRuns > 0 ? (
                      <div className="run-statistics-warning" role="status">
                        Excluded {incompleteRuns.toLocaleString()} {incompleteRuns === 1 ? 'run attempt' : 'run attempts'} with incomplete execution telemetry.
                      </div>
                    ) : null}
                    {statisticsReady && statistics && currentStatusTotal > 0 ? (
                      <>
                          {includeFailed || includeWarnings ? <div className="run-statistics-outcomes" role="region" aria-label="Run outcomes">
                            <div className="run-statistics-outcome-cards">
                              <OutcomeCard label="Succeeded" tone="succeeded" count={statistics.currentStatusCounts.succeeded} total={includedStatusTotal} />
                              {includeFailed ? <OutcomeCard label="Errors" tone="failed" count={statistics.currentStatusCounts.failed} total={includedStatusTotal} /> : null}
                              {includeWarnings ? <OutcomeCard label="Warnings" tone="warning" count={statistics.currentStatusCounts.suspicious} total={includedStatusTotal} /> : null}
                            </div>
                          </div> : null}
                          <section className="run-statistics-section" role="region" aria-label="Timing statistics">
                            <div className="run-statistics-chart-heading">Duration</div>
                            <div className="run-statistics-statistics-help">Processor execution time, excluding network and recording persistence.</div>
                            <div className="run-statistics-metrics">
                              <MetricCard label="Median" value={statistics.current.medianDurationMs} />
                              <MetricCard label="P95" value={statistics.current.p95DurationMs} />
                              <MetricCard label="Average" value={statistics.current.averageDurationMs} />
                              <MetricCard label="Fastest" value={statistics.current.minDurationMs} />
                              <MetricCard label="Slowest" value={statistics.current.maxDurationMs} />
                            </div>
                            {statistics.current.runCount === 0 ? <div className="run-statistics-empty-state">No runs match these statistics filters.</div> : null}
                            {statistics.current.runCount > 0 ? (
                              <div className="run-statistics-chart-card">
                                <div className="run-statistics-chart-header">
                                  <div className="run-statistics-chart-heading">Duration over time</div>
                                  <ChartGroupingControl label="Duration chart grouping" value={durationGrouping} onChange={setDurationGrouping} />
                                </div>
                                <div className="run-statistics-chart">
                                  <ResponsiveContainer width="100%" height="100%">
                                    <LineChart data={statistics.buckets} margin={{ top: durationLabels.length ? 24 : 8, right: 12, left: 0, bottom: 0 }}>
                                      <CartesianGrid stroke="rgba(255, 255, 255, 0.08)" vertical={false} />
                                      <XAxis {...timeAxisProps} />
                                      <YAxis tickFormatter={formatAxisDuration} tick={{ fill: 'var(--grey-light)', fontSize: 11 }} tickLine={false} axisLine={false} width={52} />
                                      <Tooltip labelFormatter={formatChartTimestamp} formatter={(value) => formatDuration(typeof value === 'number' ? value : null)} contentStyle={{ background: '#1f2228', border: '1px solid rgba(255,255,255,0.12)', borderRadius: 6 }} labelStyle={{ color: '#dfe1e6' }} />
                                      <Legend wrapperStyle={{ fontSize: 12 }} />
                                      {durationLines.map((line, i) => (
                                        <Line key={line.dataKey} {...line} label={durationLabels[i]} type="monotone" strokeWidth={2} dot={false} connectNulls />
                                      ))}
                                    </LineChart>
                                  </ResponsiveContainer>
                                </div>
                              </div>
                            ) : null}
                          </section>
                          <section className="run-statistics-section" role="region" aria-label="Cost statistics">
                            <div className="run-statistics-chart-heading">Cost</div>
                            <div className="run-statistics-statistics-help">Supported LLM and Decision AI estimates for included runs, including called projects and background work; not provider invoices.</div>
                            {statistics.cost && statistics.costBuckets ? (
                              <>
                                <div className="run-statistics-cost-metrics">
                                  <div className="run-statistics-metric-card"><div className="run-statistics-metric-label">Known subtotal</div><div className="run-statistics-metric-value">{formatCost(statistics.cost.knownCostUsd)}</div></div>
                                  <div className="run-statistics-metric-card"><div className="run-statistics-metric-label">Average per complete run</div><div className="run-statistics-metric-value">{formatCost(statistics.cost.averageCompleteCostUsd)}</div></div>
                                </div>
                                {statistics.cost.partialCount + statistics.cost.unknownCount > 0 ? <div className="run-statistics-notes">Known subtotal can omit costs from partial or unknown runs.</div> : null}
                                {statistics.costBuckets.some((bucket) => bucket.knownCostUsd != null) ? (
                                  <div className="run-statistics-chart-card">
                                    <div className="run-statistics-chart-header">
                                      <div className="run-statistics-chart-heading">Cost over time</div>
                                      <ChartGroupingControl label="Cost chart grouping" value={costGrouping} onChange={setCostGrouping} />
                                    </div>
                                    {!statistics.costBuckets.some((bucket) => bucket.averageCompleteCostUsd != null) ? (
                                      <div className="run-statistics-empty-state">No complete cost estimates to average for these runs.</div>
                                    ) : null}
                                    <div className="run-statistics-chart">
                                      <ResponsiveContainer width="100%" height="100%">
                                        <LineChart data={statistics.costBuckets} margin={{ top: costLabels.length ? 24 : 8, right: 12, left: 0, bottom: 0 }}>
                                          <CartesianGrid stroke="rgba(255, 255, 255, 0.08)" vertical={false} />
                                          <XAxis {...timeAxisProps} />
                                          <YAxis
                                            yAxisId="average"
                                            orientation="left"
                                            tickFormatter={formatCost}
                                            tick={{ fill: CHART_P95_COLOR, fontSize: 11 }}
                                            tickLine={false}
                                            axisLine={false}
                                            width={76}
                                          />
                                          <YAxis
                                            yAxisId="subtotal"
                                            orientation="right"
                                            tickFormatter={formatCost}
                                            tick={{ fill: CHART_MEDIAN_COLOR, fontSize: 11 }}
                                            tickLine={false}
                                            axisLine={false}
                                            width={76}
                                          />
                                          <Tooltip labelFormatter={formatChartTimestamp} formatter={(value) => formatCost(typeof value === 'number' ? value : null)} contentStyle={{ background: '#1f2228', border: '1px solid rgba(255,255,255,0.12)', borderRadius: 6 }} labelStyle={{ color: '#dfe1e6' }} />
                                          <Legend wrapperStyle={{ fontSize: 12 }} />
                                          {costLines.map((line, i) => (
                                            <Line key={line.dataKey} {...line} label={costLabels[i]} type="linear" strokeWidth={2} connectNulls={false} />
                                          ))}
                                        </LineChart>
                                      </ResponsiveContainer>
                                    </div>
                                  </div>
                                ) : <div className="run-statistics-empty-state">No known cost estimates for these runs.</div>}
                              </>
                            ) : <div className="run-statistics-empty-state">Cost statistics are not available from this server yet.</div>}
                          </section>
                      </>
                    ) : null}
                  </>
                ) : null}
              </section>
            </div>
          </div>
        </ModalBody>
      </ModalDialog>
    </ModalTransition>
  );
};
