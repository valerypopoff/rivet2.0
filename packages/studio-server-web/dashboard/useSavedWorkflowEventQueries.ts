import { useEffect, useMemo, useRef, useState } from 'react';
import type { SavedWorkflowEventQuery } from '../../studio-server-shared/workflow-events-types';
import { savedWorkflowEventQueriesResource, type AppSettingsResource } from './appSettingsApi';
import { useSettingsFormResource } from './app-settings/useSettingsFormResource';
import { newWorkflowEventQueryId, restoreWorkflowEventQuery } from './workflowEventsQuery';

const empty: never[] = [];

export function useSavedWorkflowEventQueries(
  open: boolean,
  controller: {
    onAccessDenied(): void;
    captureQuery(): SavedWorkflowEventQuery['definition'];
    restoreQuery(definition: SavedWorkflowEventQuery['definition']): void;
  },
) {
  return useSavedEventDefinitions(open, controller, savedWorkflowEventQueriesResource, restoreWorkflowEventQuery);
}
type Entry<D> = { id: string; name: string; definition: D };
export function useSavedEventDefinitions<D>(
  open: boolean,
  controller: { captureQuery(): D; restoreQuery(value: D): void; onAccessDenied(): void },
  resource: AppSettingsResource<{ queries: Entry<D>[] }, { queries: Entry<D>[] }>,
  validate: (value: D) => unknown,
) {
  // Ordinary rows survive a close. A denial still owns them until the next opening.
  const latestOpening = useRef<object | null>(null);
  const onDenied = useRef(controller.onAccessDenied);
  onDenied.current = controller.onAccessDenied;
  const scope = useMemo(() => ({ resource, open }), [resource, open]);
  useEffect(() => {
    if (scope.open) latestOpening.current = scope;
  }, [scope]);
  useEffect(
    () => () => {
      latestOpening.current = null;
    },
    [],
  );
  const guardedResource = useMemo(() => {
    const denied = (error: unknown): never => {
      const status = (error as { status?: number } | null)?.status;
      if (latestOpening.current === scope && (status === 401 || status === 403)) onDenied.current();
      throw error;
    };
    return {
      read: () => scope.resource.read().catch(denied),
      update: (...args: Parameters<typeof resource.update>) => scope.resource.update(...args).catch(denied),
    };
  }, [scope]);
  const collection = useSettingsFormResource({
    enabled: open,
    defaultForm: empty as Entry<D>[],
    resource: guardedResource,
    toForm: (settings) => {
      if (!Array.isArray(settings.queries) || settings.queries.length > 50)
        throw new Error('Invalid saved queries response.');
      for (const query of settings.queries) {
        if (typeof query.id !== 'string' || typeof query.name !== 'string') throw new Error('Invalid saved query.');
        validate(query.definition);
      }
      return settings.queries;
    },
  });
  const [selected, setSelected] = useState<Entry<D>>();
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const pending = useRef(false);
  const queries = collection.baseline;
  const selectedId = selected?.id ?? '';
  const latest = queries.find((query) => query.id === selectedId);
  // A 409 refreshes the collection revision, but the editor still holds the older draft.
  const conflict = useMemo(() => {
    if (!selected || selected === latest || JSON.stringify(selected) === JSON.stringify(latest)) return '';
    return latest
      ? 'This query changed in another session. Select it again to reload it, or choose Unsaved query to save a copy.'
      : 'This query was deleted in another session. Choose Unsaved query to save a copy.';
  }, [selected, latest]);

  function select(id: string) {
    if (pending.current) return;
    setError('');
    collection.clearFeedback();
    try {
      const item = queries.find((query) => query.id === id);
      if (item) controller.restoreQuery(item.definition);
      setSelected(item);
      setName(item?.name ?? '');
    } catch {
      setError('This saved query could not be loaded. Your current query was kept.');
    }
  }

  async function save(remove = false) {
    if (pending.current || !collection.loaded || conflict) return;
    pending.current = true;
    setError('');
    collection.clearFeedback();
    try {
      const title = name.trim();
      if (!remove && (!title || title.length > 100)) throw new Error('Enter a query name of 1–100 characters.');
      if (
        !remove &&
        queries.some((query) => query.id !== selectedId && query.name.toLowerCase() === title.toLowerCase())
      )
        throw new Error('A query with this name already exists. Select it to update it, or choose another name.');
      const id = selectedId || newWorkflowEventQueryId();
      const next = queries.filter((query) => query.id !== id);
      if (!remove) next.push({ id, name: title, definition: controller.captureQuery() });
      const saved = await collection.save({ queries: next });
      if (saved) {
        const item = saved.queries.find((query) => query.id === id);
        setSelected(item);
        setName(item?.name ?? '');
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save this query.');
    } finally {
      pending.current = false;
    }
  }
  return {
    queries,
    selectedId,
    name,
    setName,
    select,
    save: () => save(),
    remove: () => save(true),
    disabled: !collection.loaded || collection.loading || collection.saving,
    conflict,
    error: error || conflict || collection.error,
    saved: collection.saved,
  };
}
