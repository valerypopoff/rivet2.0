import { EventChartScope } from './useEventChartPreference';
import { useId, useState, type ReactNode } from 'react';
import Button, { LoadingButton } from '@atlaskit/button';
import ArrowDownIcon from 'majesticons/line/arrow-down-line.svg?react';
import ChartIcon from 'majesticons/line/presentation-chart-line.svg?react';
import { eventBucketUnits } from '../../studio-server-shared/workflow-events-types';
import { WorkflowEventSelect } from './WorkflowEventSelect';
import { WorkflowEventPeriod, type PeriodProps } from './WorkflowEventPeriod';

type Props = PeriodProps & {
  canSplitByTime: boolean | null;
  report?: boolean;
  disabled?: boolean;
  running: boolean;
  exporting: boolean;
  canExport?: boolean;
  onRun: () => void;
  onExport: () => void;
  chartScope: string;
  chart: ReactNode;
  children: ReactNode;
};

export function WorkflowEventResultsBar({
  canSplitByTime,
  report,
  disabled = false,
  running,
  exporting,
  canExport = true,
  onRun,
  onExport,
  chartScope,
  chart,
  children,
  period,
  onChange,
}: Props) {
  const label = report ? 'Export CSV' : 'Download CSV';
  const [chartOpen, setChartOpen] = useState(false);
  const chartId = useId();
  const showingChart = chartOpen && !!chart;
  const busy = disabled || running || exporting || (!!period.timeBucket && !canSplitByTime);
  return (
    <>
      <div className="workflow-events-controls workflow-events-results-bar">
        <WorkflowEventPeriod period={period} onChange={onChange} />
        <WorkflowEventSelect
          className="workflow-events-split"
          label="Split by time"
          disabled={!canSplitByTime && !period.timeBucket}
          value={period.timeBucket?.unit ?? ''}
          options={[
            { value: '', label: 'No split' },
            ...eventBucketUnits.map((value) => ({
              value,
              label: value[0]!.toUpperCase() + value.slice(1),
              isDisabled: !canSplitByTime,
            })),
          ]}
          formatOptionLabel={({ value, label }, { context }) =>
            context === 'menu' ? label : value ? 'By ' + value : 'Split by time'
          }
          onChange={(value) => {
            const unit = eventBucketUnits.find((u) => u === value);
            const timeZone = period.timeBucket?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
            onChange({ timeBucket: unit ? { unit, timeZone } : undefined });
          }}
        />
        <div className="workflow-events-controls workflow-events-actions">
          <LoadingButton appearance="primary" isDisabled={busy} isLoading={running} onClick={onRun}>
            {report ? 'Run report' : 'Run query'}
          </LoadingButton>
          <Button
            className="workflow-events-icon-action"
            spacing="none"
            aria-label="Chart"
            title={!chart ? 'Run to see a chart' : chartOpen ? 'Hide chart' : 'Show chart'}
            isDisabled={!chart}
            isSelected={showingChart}
            aria-expanded={showingChart}
            aria-controls={showingChart ? chartId : undefined}
            onClick={() => setChartOpen(!chartOpen)}
          >
            <ChartIcon aria-hidden="true" />
          </Button>
          <LoadingButton
            className="workflow-events-icon-action"
            spacing="none"
            aria-label={label}
            title={label}
            aria-busy={exporting}
            testId="workflow-events-export"
            isLoading={exporting}
            isDisabled={busy || !canExport}
            onClick={onExport}
          >
            {!exporting && <ArrowDownIcon aria-hidden="true" />}
          </LoadingButton>
        </div>
      </div>
      <div className="workflow-events-result-status" role="status">
        {canSplitByTime === false && (
          <div>
            Time splitting is unavailable. {period.timeBucket && 'Choose No split to continue. '}
            Check the Rivet Server API version and reopen Workflow events.
          </div>
        )}
        {children}
      </div>
      {showingChart && (
        <section id={chartId} aria-label="Result chart" className="event-chart">
          <EventChartScope.Provider key={chartScope} value={chartScope}>
            {chart}
          </EventChartScope.Provider>
        </section>
      )}
    </>
  );
}
