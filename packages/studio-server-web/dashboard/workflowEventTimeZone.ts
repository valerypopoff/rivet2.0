import { createContext, useContext } from 'react';
import type { EventTimeBucket } from '../../studio-server-shared/workflow-events-types';
import { eventTimeMinute } from '../../studio-server-shared/workflow-events-presentation';

const preference = 'rivet.workflow-events.timeZone';
const zones = new Set(['UTC', ...(Intl.supportedValuesOf?.('timeZone') ?? [])]);
export const eventTimeZoneOptions = [
  { value: '', label: 'Automatic' },
  ...Array.from(zones, (value) => ({ value, label: value })),
];

export function readEventTimeZone() {
  try {
    const zone = localStorage.getItem(preference);
    return zone && zones.has(zone) ? zone : '';
  } catch {
    return '';
  }
}

export function saveEventTimeZone(zone: string) {
  if (zone) localStorage.setItem(preference, zone);
  else localStorage.removeItem(preference);
}

// Project only executable reads. Shared definitions and dashboard cards keep their saved zone.
export function eventViewQuery<T extends { timeBucket?: EventTimeBucket }>(query: T, timeZone: string): T {
  const bucket = query.timeBucket;
  return bucket && timeZone && bucket.timeZone !== timeZone ? { ...query, timeBucket: { ...bucket, timeZone } } : query;
}

export function eventTimeView(timeZone: string) {
  const formatter = new Intl.DateTimeFormat('en', {
    timeZone: timeZone || undefined,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
    timeZoneName: 'shortOffset',
  });
  // datetime-local requires ISO fields. Never parse a locale's punctuation or field order.
  function parts(ms: number) {
    const p = Object.fromEntries(formatter.formatToParts(ms).map(({ type, value }) => [type, value]));
    const minute = `${p.year!.padStart(4, '0')}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
    return { minute, second: `${minute}:${p.second}`, offset: p.timeZoneName };
  }

  function formatTime(value: string, precise = false) {
    const ms = Date.parse(value);
    if (!timeZone || timeZone === 'UTC' || !Number.isFinite(ms)) return eventTimeMinute(value, precise);
    const { minute, second, offset } = parts(ms);
    // Date truncates microseconds. Keep the original fraction when distinguishing measurements.
    const stamp = precise ? second + (/\.\d+/.exec(value)?.[0] ?? '') : minute;
    return stamp.replace('T', ' ') + ' ' + offset;
  }

  const input = {
    display(value: string) {
      const ms = Date.parse(value);
      return Number.isFinite(ms) ? parts(ms).minute : '';
    },
    instant(value: string) {
      if (!value) return '';
      const wall = Date.parse(value + ':00Z');
      if (!Number.isFinite(wall)) return '';
      // Try offsets on both sides of a clock change. Earlier wins for repeats, neither for gaps.
      for (const probe of [wall - 86400000, wall + 86400000]) {
        const offset = Date.parse(parts(probe).second + 'Z') - probe;
        const candidate = wall - offset;
        if (Number.isFinite(candidate) && parts(candidate).second === value + ':00')
          return new Date(candidate).toISOString();
      }
      return '';
    },
  };
  return { timeZone, input, formatTime };
}

// Shared controls outside the explorer (web apps and the query node) retain local inputs.
export const EventTimeView = createContext<{
  timeZone: string;
  input?: ReturnType<typeof eventTimeView>['input'];
  formatTime: typeof eventTimeMinute;
}>({ timeZone: '', formatTime: eventTimeMinute });
export const useEventTimeView = () => useContext(EventTimeView);
