import { useCallback, useState } from 'react';
import type { TypedField } from '../../studio-server-shared/workflow-events-types';
import { workflowEventsRequest } from './workflowEventsApi';
import { eventFieldSource, sameLookback, type EventFieldSource } from './workflowEventRanges';
import { sampledEventType } from './workflowEventFields';

type Entry = { source: EventFieldSource; sample: TypedField[]; eventNames: string[] };
const maxSamples = 8;

function sameBounds(a: EventFieldSource, b: EventFieldSource) {
  return a.from === b.from && a.to === b.to;
}

export function sameFieldSource(a: EventFieldSource, b: EventFieldSource) {
  if (a.eventName !== b.eventName) return false;
  return a.last || b.last ? sameLookback(a.last, b.last) : sameBounds(a, b);
}

// Keep only server suggestions for this modal. Custom fields and pinned
// types belong to each draft and must never enter another report's suggestions.
export function useWorkflowEventDiscovery() {
  const [entries, setEntries] = useState<Entry[]>([]);
  const clear = useCallback(() => setEntries([]), []);

  const refresh = useCallback(async (draft: EventFieldSource, signal: AbortSignal, last = draft.last) => {
    // Events passes the already frozen query bounds and the rolling key separately.
    const { from, to, eventName } = eventFieldSource(draft);
    const { fields, eventNames } = await workflowEventsRequest('fields', { from, to, eventName }, signal);
    if (signal.aborted) return;
    const source = { from, to, eventName, last };
    const sample = fields.map(({ field, types }) => ({ field, type: sampledEventType(types) }));
    setEntries((old) =>
      [{ source, sample, eventNames }, ...old.filter((e) => !sameFieldSource(e.source, source))].slice(0, maxSamples),
    );
  }, []);

  function lookup(draft: EventFieldSource, { allowNarrowing = false } = {}) {
    let source: EventFieldSource;
    try {
      source = eventFieldSource(draft);
    } catch {
      // Date inputs can be incomplete while editing. Validate on explicit requests.
      return { source: undefined, sample: undefined, eventNames: [] };
    }
    // Exact dates can reuse a rolling sample at those instants. A rolling
    // lookup stays keyed by amount and unit as the clock advances.
    const range = entries.filter(({ source: sample }) =>
      source.last ? sameLookback(sample.last, source.last) : sameBounds(sample, source),
    );
    let sample = range.find((e) => e.source.eventName === source.eventName)?.sample;
    // Events has no separate Find fields action. While narrowing the initial
    // query, keep suggestions if every sampled event had the selected name.
    if (!sample && allowNarrowing && source.eventName) {
      const all = range.find((e) => !e.source.eventName);
      if (all?.eventNames.length === 1 && all.eventNames[0] === source.eventName) sample = all.sample;
    }
    // A named lookup must not hide other event names from the same range.
    const eventNames = [...new Set(range.flatMap((e) => e.eventNames))];
    return { source, sample, eventNames };
  }

  return { lookup, refresh, clear };
}

export type WorkflowEventDiscovery = ReturnType<typeof useWorkflowEventDiscovery>;
