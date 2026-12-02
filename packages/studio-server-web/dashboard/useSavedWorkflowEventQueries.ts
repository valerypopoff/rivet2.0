import { useRef, useState } from 'react';
import type { SavedWorkflowEventQuery } from '../../studio-server-shared/workflow-events-types';
import { savedWorkflowEventQueriesResource } from './appSettingsApi';
import { useSettingsFormResource } from './app-settings/useSettingsFormResource';
import { restoreWorkflowEventQuery } from './workflowEventsQuery';

const empty: SavedWorkflowEventQuery[] = [];

export function useSavedWorkflowEventQueries(
  open: boolean,
  controller: {
    captureQuery(): SavedWorkflowEventQuery['definition'];
    restoreQuery(definition: SavedWorkflowEventQuery['definition']): void;
  },
) {
  const collection = useSettingsFormResource({
    enabled: open,
    defaultForm: empty,
    resource: savedWorkflowEventQueriesResource,
    toForm: (settings) => {
      if (!Array.isArray(settings.queries) || settings.queries.length > 50)
        throw new Error('Invalid saved queries response.');
      for (const query of settings.queries) {
        if (typeof query.id !== 'string' || typeof query.name !== 'string') throw new Error('Invalid saved query.');
        restoreWorkflowEventQuery(query.definition);
      }
      return settings.queries;
    },
  });
  const [selectedId, setSelectedId] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const pending = useRef(false);
  const queries = collection.baseline;

  function select(id: string) {
    if (pending.current) return;
    setError('');
    collection.clearFeedback();
    try {
      const item = queries.find((query) => query.id === id);
      if (item) controller.restoreQuery(item.definition);
      setSelectedId(item?.id ?? '');
      setName(item?.name ?? '');
    } catch {
      setError('This saved query could not be loaded. Your current query was kept.');
    }
  }

  async function save(remove = false) {
    if (pending.current || !collection.loaded) return;
    pending.current = true;
    setError('');
    collection.clearFeedback();
    try {
      if (selectedId && !queries.some((query) => query.id === selectedId))
        throw new Error('This query was deleted in another session. Select Unsaved query to save a new copy.');
      const title = name.trim();
      if (!remove && (!title || title.length > 100)) throw new Error('Enter a query name of 1–100 characters.');
      if (
        !remove &&
        queries.some((query) => query.id !== selectedId && query.name.toLowerCase() === title.toLowerCase())
      )
        throw new Error('A query with this name already exists. Select it to update it, or choose another name.');
      const id = selectedId || crypto.randomUUID();
      const next = queries.filter((query) => query.id !== id);
      if (!remove) next.push({ id, name: title, definition: controller.captureQuery() });
      const saved = await collection.save({ queries: next });
      if (saved) {
        setSelectedId(remove ? '' : id);
        setName(remove ? '' : title);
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
    error: error || collection.error,
    saved: collection.saved,
  };
}
