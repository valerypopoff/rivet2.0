import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import type { UiGraphComponent } from '@valerypopoff/rivet2-core';

type Source = NonNullable<Extract<UiGraphComponent, { type: 'eventTable' | 'eventChart' }>['saved']>;
type Catalog = { items: (Source & { name: string })[]; message?: string };
const EventSources = createContext<Catalog>({ items: [] });
export const useEventSources = () => useContext(EventSources);

// All cards in the builder share one catalog. No query definitions enter the project.
export function EventSourceProvider({ path, children }: { path?: string; children: ReactNode }) {
  const [catalog, setCatalog] = useState<Catalog>({ items: [] });
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    setCatalog({ items: [], message: 'Loading saved queries and reports…' });
    void fetch(path, { signal: controller.signal, cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const items: Catalog['items'] = await response.json();
        if (!Array.isArray(items)) throw new Error();
        if (!controller.signal.aborted)
          setCatalog({ items, message: items.length ? undefined : 'Save a query or report in Workflow events first.' });
      })
      .catch(() => {
        if (!controller.signal.aborted) setCatalog({ items: [], message: 'Cannot load saved queries and reports.' });
      });
    return () => controller.abort();
  }, [path]);
  return (
    <EventSources.Provider value={path ? catalog : { items: [], message: 'Available in Studio Server.' }}>
      {children}
    </EventSources.Provider>
  );
}
