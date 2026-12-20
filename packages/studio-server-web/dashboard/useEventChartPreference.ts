import { createContext, useContext, useState } from 'react';

export const EventChartScope = createContext('events');

export function useEventChartPreference(setting: string, fallback: boolean) {
  const key = 'rivet.workflow-events.chart.' + useContext(EventChartScope) + '.' + setting;
  const [value, setValue] = useState(() => {
    try {
      const saved = localStorage.getItem(key);
      return saved === 'true' || (saved !== 'false' && fallback);
    } catch {
      return fallback;
    }
  });
  return [
    value,
    (next: boolean) => {
      setValue(next);
      try {
        localStorage.setItem(key, String(next));
      } catch {
        // The current chart still works when browser storage is disabled.
      }
    },
  ] as const;
}
