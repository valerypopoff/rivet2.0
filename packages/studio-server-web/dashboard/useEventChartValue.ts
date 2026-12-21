import { useEventTimeView } from './workflowEventTimeZone';

const compact = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 6 });
export function useEventChartValue(dates?: boolean) {
  const { formatTime } = useEventTimeView();
  return (value: number) =>
    dates
      ? formatTime(new Date(value).toISOString())
      : Number.isInteger(value)
        ? value.toLocaleString()
        : compact.format(value);
}
