import {
  eventBucketUnits,
  eventPeriodUnits,
  type EventLookback,
} from '../../studio-server-shared/workflow-events-types';
import { SegmentedControl, SegmentedControlButton } from './SegmentedControl';
import { WorkflowEventSelect } from './WorkflowEventSelect';
import { exactEventPeriod, localTime, type EventPeriod } from './workflowEventsQuery';
import './WorkflowEventResults.css';

export type PeriodProps = {
  period: EventPeriod;
  onChange: (change: Partial<EventPeriod>) => void;
};

export function WorkflowEventPeriod({ period, onChange }: PeriodProps) {
  const { last } = period;
  const dateInput = (key: 'from' | 'to') => (
    <input
      aria-label={key === 'from' ? 'From (local time)' : 'To (exclusive, local time)'}
      type="datetime-local"
      step="60"
      value={localTime(period[key]).slice(0, 16)}
      onChange={(e) => onChange({ [key]: e.target.value.slice(0, 16) })}
    />
  );
  return (
    <>
      <SegmentedControl label="Time range">
        <SegmentedControlButton selected={!last} onClick={() => last && onChange(exactEventPeriod(period))}>
          Exact dates
        </SegmentedControlButton>
        <SegmentedControlButton
          selected={!!last}
          onClick={() => !last && onChange({ last: period.previousLast ?? { amount: 24, unit: 'hours' } })}
        >
          Last
        </SegmentedControlButton>
      </SegmentedControl>
      {last ? (
        <div className="workflow-events-lookback">
          <input
            aria-label="Period length"
            type="number"
            min={1}
            step={1}
            required
            value={Number.isNaN(last.amount) ? '' : last.amount}
            onChange={(e) => onChange({ last: { ...last, amount: e.target.valueAsNumber } })}
          />
          <WorkflowEventSelect
            label="Period unit"
            value={last.unit}
            options={eventPeriodUnits.map((unit) => ({
              value: unit,
              label: last.amount === 1 ? unit.slice(0, -1) : unit,
            }))}
            onChange={(unit) => onChange({ last: { ...last, unit: unit as EventLookback['unit'] } })}
          />
        </div>
      ) : (
        <div className="workflow-events-date-range">
          {dateInput('from')}
          <span aria-hidden="true">—</span>
          {dateInput('to')}
        </div>
      )}
    </>
  );
}

export function WorkflowEventSplit({
  period,
  onChange,
  canSplitByTime,
}: PeriodProps & { canSplitByTime: boolean | null }) {
  return (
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
  );
}
