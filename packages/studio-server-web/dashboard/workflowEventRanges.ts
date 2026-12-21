import {
  eventLookbackStart,
  isWorkflowEventRange,
  type EventLookback,
  type EventTimeBucket,
} from '../../studio-server-shared/workflow-events-types';

type EventRange = { from: string; to: string };

export type EventPeriod = EventRange & {
  // Skipped clock minutes have no instant. Retain the edit across view switches for correction only.
  skipped?: Partial<EventRange>;
  last?: EventLookback;
  timeBucket?: EventTimeBucket;
  // A draft can temporarily turn off a saved split from a different time zone.
  previousSplitZone?: string;
  // Submitted bounds for the rolling selection, independent of edits to the date inputs.
  lastRun?: EventRange & { last: EventLookback };
  // Remember the inactive choice while editing exact dates. Never sent or saved.
  previousLast?: EventLookback;
};

export function initialWorkflowEventRange(now = Date.now()) {
  const end = Math.ceil(now / 60000) * 60000;
  return {
    from: new Date(end - 86400000).toISOString(),
    to: new Date(end).toISOString(),
  };
}

const eventTimeOffset = /(?:Z|[+-]\d{2}:\d{2})$/i;
const absoluteEventTime = (value: string) => {
  if (!value) throw new Error('Choose a valid local date and time.');
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) throw new Error('Choose a valid date range.');
  // A restored instant may carry finer precision than Date or a local input.
  if (eventTimeOffset.test(value)) return value;
  const local = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/.exec(value);
  const absolute = new Date(parsed).toISOString();
  if (!local || localTime(absolute) !== `${local[1]}:${local[2] ?? '00'}.${(local[3] ?? '').padEnd(3, '0')}`)
    throw new Error('Choose a valid local date and time.');
  return absolute;
};

export function parseWorkflowEventRange(from: string, to: string) {
  const range = { from: absoluteEventTime(from), to: absoluteEventTime(to) };
  if (!isWorkflowEventRange(range.from, range.to)) throw new Error('Choose a valid date range.');
  return range;
}

function rollingRange(last: EventLookback, now: number) {
  const start = eventLookbackStart(last, now);
  return start && { from: start.toISOString(), to: new Date(now).toISOString() };
}

export function resolveEventPeriod(period: EventPeriod, now = Date.now()) {
  if (!period.last) return parseWorkflowEventRange(period.from, period.to);
  const range = rollingRange(period.last, now);
  if (!range) throw new Error('Enter a positive whole number for the period. The range must start in year 1 or later.');
  return range;
}

export function sameLookback(a: EventLookback | undefined, b: EventLookback | undefined) {
  return !!a && !!b && a.amount === b.amount && a.unit === b.unit;
}

// An automatic refresh may replay a result while a different period is being edited.
export function withEventRunRange<T extends EventPeriod>(draft: T, last: EventLookback, { from, to }: EventRange): T {
  return sameLookback(draft.last, last) ? { ...draft, lastRun: { last, from, to } } : draft;
}

function submittedRange({ last, lastRun }: EventPeriod) {
  return sameLookback(lastRun?.last, last) ? lastRun : undefined;
}

export function exactEventPeriod(draft: EventPeriod, now = Date.now()): Partial<EventPeriod> {
  const { last } = draft;
  if (!last) return {};
  const { from, to } = submittedRange(draft) ?? rollingRange(last, now) ?? draft;
  return { from, to, last: undefined, previousLast: last };
}

// Compare the draft with the actual result bounds. An unrun selection has no matching bounds.
export function periodIdentity<T extends EventRange>(query: T, draft?: EventPeriod) {
  if (!draft?.last) return query;
  const range = submittedRange(draft);
  return { ...query, from: range?.from, to: range?.to };
}

export type EventFieldSource = EventPeriod & { eventName?: string };

// Local inputs, saved reports and queries can spell the same instant differently.
// Keep sub-millisecond digits, which Date alone would discard.
export function eventFieldSource(draft: EventFieldSource): EventFieldSource {
  const { eventName, last } = draft;
  const range = resolveEventPeriod(draft);
  const utc = (value: string) => {
    const fraction = /\.(\d+)(?:Z|[+-]\d{2}:\d{2})$/i.exec(value)?.[1]?.replace(/0+$/, '');
    return new Date(value).toISOString().replace(/\.\d{3}Z$/, fraction ? `.${fraction}Z` : 'Z');
  };
  return { from: utc(range.from), to: utc(range.to), ...(eventName ? { eventName } : {}), ...(last && { last }) };
}

export const localTime = (value: string) => {
  if (!eventTimeOffset.test(value)) return value;
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) return '';
  // Historical offsets can include seconds, which getTimezoneOffset truncates.
  const pad = (n: number, size = 2) => String(n).padStart(size, '0');
  return `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
};
