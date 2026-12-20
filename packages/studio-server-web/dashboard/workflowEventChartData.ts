import { eventTimeMinute } from '../../studio-server-shared/workflow-events-presentation';
export * from '../../studio-server-shared/workflow-events-charts';

const compact = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 6 });
export const chartValue = (value: number, dates?: boolean) =>
  dates
    ? eventTimeMinute(new Date(value).toISOString())
    : Number.isInteger(value)
      ? value.toLocaleString()
      : compact.format(value);
