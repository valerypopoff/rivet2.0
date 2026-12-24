import { useMemo, useRef, useState } from 'react';
import {
  maxComparisonSeries,
  type EventLookback,
  type SavedEventDefinition,
  type SavedEventDetails,
  type SavedQueryEntry,
} from '../../studio-server-shared/workflow-events-types';
import { savedWorkflowEventQueriesResource, type AppSettingsResource } from './appSettingsApi';
import { useSettingsFormResource } from './app-settings/useSettingsFormResource';
import type { WorkflowEventAccess } from './useWorkflowEventsController';
import { newWorkflowEventQueryId, restoreWorkflowEventQuery } from './workflowEventsQuery';

const empty: never[] = [];

export function validSavedEventDetails(item: SavedEventDetails) {
  return (
    typeof item.id === 'string' &&
    typeof item.name === 'string' &&
    (item.description === undefined || typeof item.description === 'string')
  );
}

type QueryController<D> = {
  access: WorkflowEventAccess;
  last?: EventLookback;
  captureQuery(): D;
  restoreQuery(definition: D, last?: EventLookback): void;
};

export function useSavedWorkflowEventQueries(open: boolean, controller: QueryController<SavedEventDefinition>) {
  return useSavedEventDefinitions(open, controller, savedWorkflowEventQueriesResource, (definition) => {
    if (!('series' in definition)) return restoreWorkflowEventQuery(definition);
    if (
      definition.mode !== 'compare' ||
      !Array.isArray(definition.series) ||
      definition.series.length < 2 ||
      definition.series.length > maxComparisonSeries ||
      definition.series.some((s) => !s.queryId || (s.label !== undefined && typeof s.label !== 'string'))
    )
      throw new Error('Invalid saved query comparison.');
  });
}

export function useWorkflowEventResource<T>(resource: AppSettingsResource<T, T>, access: WorkflowEventAccess) {
  return useMemo(() => {
    const denied = (error: unknown): never => {
      access.clearDeniedResults(error);
      throw error;
    };
    return {
      read: () => resource.read().catch(denied),
      update: (...args: Parameters<typeof resource.update>) => resource.update(...args).catch(denied),
    };
  }, [resource, access]);
}

export function useSavedEventDefinitions<D>(
  open: boolean,
  controller: QueryController<D>,
  resource: AppSettingsResource<{ queries: SavedQueryEntry<D>[] }, { queries: SavedQueryEntry<D>[] }>,
  validate: (value: D) => unknown,
) {
  const guardedResource = useWorkflowEventResource(resource, controller.access);
  const collection = useSettingsFormResource({
    enabled: open,
    defaultForm: empty as SavedQueryEntry<D>[],
    resource: guardedResource,
    toForm: (settings) => {
      if (!Array.isArray(settings.queries) || settings.queries.length > 50)
        throw new Error('Invalid saved queries response.');
      for (const query of settings.queries) {
        if (!validSavedEventDetails(query)) throw new Error('Invalid saved query.');
        validate(query.definition);
      }
      return settings.queries;
    },
  });
  const [selected, setSelected] = useState<SavedQueryEntry<D>>();
  const [details, setDetails] = useState({ name: '', description: '' });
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

  function setCurrent(item?: SavedQueryEntry<D>) {
    setSelected(item);
    setDetails({ name: item?.name ?? '', description: item?.description ?? '' });
  }

  function clearFeedback() {
    setError('');
    collection.clearFeedback();
  }

  function updateDetails(patch: Partial<typeof details>) {
    clearFeedback();
    setDetails((current) => ({ ...current, ...patch }));
  }

  function select(id: string) {
    if (pending.current) return;
    clearFeedback();
    try {
      const item = queries.find((query) => query.id === id);
      if (item) controller.restoreQuery(item.definition, item.last);
      setCurrent(item);
    } catch {
      setError('This saved query could not be loaded. Your current query was kept.');
    }
  }

  async function save(remove = false) {
    if (pending.current || !collection.loaded || conflict) return;
    pending.current = true;
    clearFeedback();
    try {
      const title = details.name.trim();
      if (!remove && (!title || title.length > 100)) throw new Error('Enter a query name of 1–100 characters.');
      if (
        !remove &&
        queries.some((query) => query.id !== selectedId && query.name.toLowerCase() === title.toLowerCase())
      )
        throw new Error('A query with this name already exists. Select it to update it, or choose another name.');
      const id = selectedId || newWorkflowEventQueryId();
      const next = queries.filter((query) => query.id !== id);
      if (!remove)
        next.push({
          id,
          name: title,
          description: details.description.trim() || undefined,
          last: controller.last,
          definition: controller.captureQuery(),
        });
      const saved = await collection.save({ queries: next });
      if (saved) setCurrent(saved.queries.find((query) => query.id === id));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save this query.');
    } finally {
      pending.current = false;
    }
  }
  return {
    queries,
    selectedId,
    details,
    updateDetails,
    select,
    save: () => save(),
    remove: () => save(true),
    disabled: !collection.loaded || collection.loading || collection.saving,
    saving: collection.saving,
    conflict,
    error: error || conflict || collection.error,
    saved: collection.saved,
  };
}
