import { useEventTimeView } from './workflowEventTimeZone';
export * from '../../studio-server-shared/workflow-events-charts';

const compact = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 6 });
export function useChartValue(dates?: boolean) {
  const { formatTime } = useEventTimeView();
  return (value: number) =>
    dates
      ? formatTime(new Date(value).toISOString())
      : Number.isInteger(value)
        ? value.toLocaleString()
        : compact.format(value);
}
