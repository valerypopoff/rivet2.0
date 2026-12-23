import { useEventTimeView } from './workflowEventTimeZone';
import {
  eventBucketUnits,
  eventPeriodUnits,
  type EventLookback,
} from '../../studio-server-shared/workflow-events-types';
import { SegmentedControl, SegmentedControlButton } from './SegmentedControl';
import { WorkflowEventSelect } from './WorkflowEventSelect';
import { exactEventPeriod, localTime, type EventPeriod } from './workflowEventRanges';
import './WorkflowEventResults.css';

export type PeriodProps = {
  period: EventPeriod;
  onChange: (change: Partial<EventPeriod>) => void;
};

export function WorkflowEventPeriod({
  period,
  onChange,
  showTimeZone = true,
}: PeriodProps & { showTimeZone?: boolean }) {
  const { last } = period;
  const { timeZone, input } = useEventTimeView();
  const zone = timeZone || 'local time';
  const dateInput = (key: 'from' | 'to') => (
    <input
      aria-label={key === 'from' ? `From (${zone})` : `To (exclusive, ${zone})`}
      type="datetime-local"
      step="60"
      value={input ? input.display(period[key]) || period.skipped?.[key] || '' : localTime(period[key]).slice(0, 16)}
      onChange={(e) => {
        const value = e.target.value.slice(0, 16);
        if (!input) return onChange({ [key]: value });
        const instant = input.instant(value);
        onChange({ [key]: instant, skipped: { ...period.skipped, [key]: instant ? undefined : value } });
      }}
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
          {showTimeZone && timeZone && <span>{timeZone}</span>}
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
        const zone = period.timeBucket?.timeZone ?? period.previousSplitZone;
        if (!unit) return onChange({ timeBucket: undefined, previousSplitZone: zone });
        onChange({ timeBucket: { unit, timeZone: zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone } });
      }}
    />
  );
}
