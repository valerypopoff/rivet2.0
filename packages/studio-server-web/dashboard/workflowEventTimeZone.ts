import { createContext, useContext } from 'react';
import { eventTimeMinute, type eventTimeView } from '../../studio-server-shared/workflow-events-presentation';

export { eventTimeView, eventViewQuery } from '../../studio-server-shared/workflow-events-presentation';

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
  window.dispatchEvent(new Event(preference));
}

export function watchEventTimeZone(signal: AbortSignal, onChange: (zone: string) => void) {
  const update = () => onChange(readEventTimeZone());
  const onStorage = (event: StorageEvent) => {
    if (event.key === preference || event.key === null) update();
  };
  window.addEventListener('storage', onStorage, { signal });
  window.addEventListener(preference, update, { signal });
  update();
}

// The query node keeps local inputs without a viewing preference.
export const EventTimeView = createContext<{
  timeZone: string;
  input?: ReturnType<typeof eventTimeView>['input'];
  formatTime: typeof eventTimeMinute;
}>({ timeZone: '', formatTime: eventTimeMinute });
export const useEventTimeView = () => useContext(EventTimeView);
