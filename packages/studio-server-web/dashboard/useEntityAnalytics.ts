import { eventViewQuery, useEventTimeView } from './workflowEventTimeZone';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AnalysisLibrary } from '../../studio-server-shared/workflow-events-analytics';
import { analysisLibraryResource } from './appSettingsApi';
import { useSettingsFormResource } from './app-settings/useSettingsFormResource';
import { useWorkflowEventResource, validSavedEventDetails } from './useSavedWorkflowEventQueries';
import {
  analysisFields,
  buildAnalysis,
  retainAnalysisFields,
  reportFields,
  restoreAnalysis,
  visibleAnalysisColumns,
  type AnalysisDraft,
} from './entityAnalytics';
import { analysisTable, type AnalysisReport } from '../../studio-server-shared/workflow-events-presentation';
import { decodeEventField, encodeEventField } from './workflowEventFields';
import { eventFieldSource, periodIdentity, withEventRunRange, type EventFieldSource } from './workflowEventRanges';
import { newWorkflowEventQueryId } from './workflowEventsQuery';
import { clearEventConditions } from './workflowEventConditions';
import { triggerBrowserDownload } from './workflowApi';
import { requestAnalysis } from './workflowEventsApi';
import { sameFieldSource, type WorkflowEventDiscovery } from './useWorkflowEventDiscovery';
import type { WorkflowEventAccess } from './useWorkflowEventsController';
import { csvWriter } from './workflowEventsCsv';

const empty: AnalysisLibrary = { entities: [], reports: [] };
function reportSource(report: AnalysisDraft['original']) {
  return report ? { ...report.query.source, last: report.last } : undefined;
}

export type AnalyticsProps = {
  draft: AnalysisDraft;
  discovery: WorkflowEventDiscovery;
  openingSource?: EventFieldSource;
  setDraft: (update: (current: AnalysisDraft) => AnalysisDraft) => void;
  access: WorkflowEventAccess;
};
export function useEntityAnalytics({ draft, setDraft, discovery, openingSource, access }: AnalyticsProps) {
  const { timeZone } = useEventTimeView();
  const { clearDeniedResults } = access;
  const [error, setError] = useState('');
  const [accessDenied, setAccessDenied] = useState(false);
  const [report, setReport] = useState<AnalysisReport | null>(null);
  const [busy, setBusy] = useState<'fields' | 'report' | 'export' | null>(null);
  const [opening, setOpening] = useState(() => reportSource(draft.original) ?? openingSource);
  const request = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  const resource = useWorkflowEventResource(analysisLibraryResource, access);
  const library = useSettingsFormResource<AnalysisLibrary, AnalysisLibrary, AnalysisLibrary, 'entity' | 'report'>({
    enabled: true,
    resource,
    defaultForm: empty,
    toForm: (value) => {
      if (!Array.isArray(value.entities) || !Array.isArray(value.reports))
        throw new Error('Invalid analytics library.');
      for (const entity of value.entities) {
        if (typeof entity.name !== 'string') throw new Error('Invalid entity name.');
        decodeEventField(encodeEventField(entity.field));
      }
      for (const saved of value.reports) {
        if (!validSavedEventDetails(saved)) throw new Error('Invalid saved report.');
        const restored = restoreAnalysis(saved);
        buildAnalysis(restored, analysisFields(restored, value));
      }
      return value;
    },
  });
  const { entities, reports } = library.baseline;
  const selectedEntity = entities.find((e) => encodeEventField(e.field) === draft.entity);
  // The draft outlives this panel. A fresh library revision alone cannot protect an older edit.
  const latest = reports.find((r) => r.id === draft.original?.id);
  const conflict = useMemo(
    () => library.loaded && !!draft.original && JSON.stringify(latest) !== JSON.stringify(draft.original),
    [library.loaded, latest, draft.original],
  );
  function currentQuery() {
    const query = buildAnalysis(draft, fields);
    if (query.entity && !selectedEntity)
      throw new Error('The selected entity is no longer available. Choose another one.');
    return query;
  }
  const { source, sample, eventNames } = discovery.lookup(draft);
  const fields = useMemo(
    () => analysisFields(draft, library.baseline, sample),
    [draft.retained, draft.custom, library.baseline, sample],
  );
  const { refresh } = discovery;
  useEffect(() => {
    mounted.current = true;
    const unsubscribe = access.onDenied(() => {
      setAccessDenied(true);
      request.current?.abort();
      setBusy(null);
      setReport(null);
    });
    return () => {
      unsubscribe();
      mounted.current = false;
      request.current?.abort();
    };
  }, [access]);
  function update(patch: Partial<AnalysisDraft>) {
    setError('');
    if (
      busy === 'fields' &&
      !('original' in patch) &&
      ('from' in patch || 'to' in patch || 'last' in patch || 'eventName' in patch)
    ) {
      request.current?.abort();
      setBusy(null);
    }
    // Clearing the report status also invalidates a pending save's success message.
    if (library.loaded && library.status !== 'entity') library.clearFeedback();
    setDraft((d) => {
      const next = { ...d, ...patch };
      if ('retained' in patch || !('filters' in patch || 'input' in patch || 'breakdown' in patch)) return next;
      // Recompute available types after removing an explicit override.
      return retainAnalysisFields(next, patch.custom ? analysisFields(next, library.baseline, sample) : fields);
    });
  }
  function selectReport(id: string) {
    const saved = reports.find((r) => r.id === id);
    try {
      const next = saved ? restoreAnalysis(saved) : { original: null, name: '', description: '' };
      const nextSource = reportSource(saved ?? null);
      const reuse = busy === 'fields' && source && nextSource && sameFieldSource(source, eventFieldSource(nextSource));
      if (!reuse) {
        request.current?.abort();
        setBusy(null);
      }
      setReport(null);
      update(next);
      setOpening(reuse ? undefined : nextSource);
    } catch {
      setError('Unable to open this saved report.');
    }
  }
  function removeField(key: string) {
    // Keep the grouping key so a missing field cannot silently ungroup a report.
    update({
      custom: draft.custom.filter((f) => encodeEventField(f.field) !== key),
      filters: clearEventConditions(draft.filters, key),
      input: draft.input === key ? '' : draft.input,
    });
  }
  async function saveEntity(name: string, key: string, remove = false) {
    name = name.trim();
    const selected = fields.find((f) => f.name === key);
    if (!selected || (!remove && !name)) return false;
    const index = entities.findIndex((e) => encodeEventField(e.field) === key);
    const next = [...entities];
    if (remove) {
      if (index < 0) return false;
      next.splice(index, 1);
    } else {
      if (index < 0) next.push({ name, field: decodeEventField(key), type: selected.type });
      else next[index] = { ...next[index]!, name };
    }
    const saved = await library.save({ entities: next, reports }, 'entity');
    if (!saved || !mounted.current) return false;
    setDraft((current) => {
      if (remove) return current.entity === key ? { ...current, entity: '' } : current;
      // Only guide a fresh report to its first entity. Never retarget a saved or edited report.
      if (
        !entities.length &&
        current === draft &&
        !current.original &&
        !current.entity &&
        !current.name &&
        !current.description &&
        !current.breakdown &&
        current.property === 'count' &&
        current.statistic === 'average'
      )
        return { ...current, entity: key };
      return current;
    });
    return true;
  }
  async function saveReport(remove = false) {
    try {
      const name = draft.name.trim();
      if (conflict || (remove && !latest)) return;
      const next = reports.filter((r) => r !== latest);
      const id = latest?.id ?? newWorkflowEventQueryId();
      if (!remove) {
        if (!name || next.some((r) => r.name.toLowerCase() === name.toLowerCase()))
          throw new Error('Choose a unique report name.');
        const query = currentQuery();
        next.push({
          id,
          name,
          description: draft.description.trim() || undefined,
          query,
          last: draft.last,
          columns: visibleAnalysisColumns(draft),
          fields: reportFields(draft, fields),
        });
      }
      setError('');
      const saved = await library.save({ entities, reports: next }, 'report');
      if (saved && mounted.current) {
        const original = saved.reports.find((r) => r.id === id) ?? null;
        setDraft((d) => ({ ...d, original, name: original?.name ?? '', description: original?.description ?? '' }));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save this report.');
    }
  }
  const perform = useCallback(
    async (action: NonNullable<typeof busy>, read: (signal: AbortSignal) => Promise<void>) => {
      request.current?.abort();
      const owner = new AbortController();
      request.current = owner;
      setBusy(action);
      if (action === 'report') setReport(null);
      setError('');
      try {
        await read(owner.signal);
      } catch (e) {
        if (owner.signal.aborted) return;
        clearDeniedResults(e);
        setError(e instanceof Error ? e.message : 'The report could not be read.');
      } finally {
        if (request.current === owner) setBusy(null);
      }
    },
    [clearDeniedResults],
  );

  const needsSample =
    opening &&
    (!sample || (draft.original && opening.last)) &&
    !accessDenied &&
    source &&
    sameFieldSource(source, eventFieldSource(opening));
  // Try once on open, including a return to a previously interrupted read.
  // Saving or typing in the source controls must never start a request.
  useEffect(() => {
    if (!opening || !library.loaded) return;
    setOpening(undefined);
    if (needsSample) void perform('fields', (signal) => refresh(opening, signal));
  }, [opening, library.loaded, needsSample, perform, refresh]);

  function run(action: NonNullable<typeof busy>) {
    setOpening(undefined);
    return perform(action, async (signal) => {
      if (action === 'fields') return refresh(draft, signal);
      const query = eventViewQuery(currentQuery(), timeZone);
      const { last } = draft;
      if (action === 'report' && last) setDraft((current) => withEventRunRange(current, last, query.source));
      const result = await requestAnalysis(query, signal);
      if (signal.aborted) return;
      if (action === 'report') setReport({ query, result, entityName: selectedEntity?.name });
      else {
        const { headers, cells } = analysisTable(query, result, { columns: visibleAnalysisColumns(draft) });
        const file = csvWriter();
        file.append([headers, ...cells]);
        triggerBrowserDownload(file.finish(), 'entity-analytics.csv');
      }
    });
  }
  let stale = false;
  if (report) {
    try {
      const query = eventViewQuery(currentQuery(), timeZone);
      stale =
        JSON.stringify({ ...query, source: periodIdentity(query.source, draft) }) !== JSON.stringify(report.query);
    } catch {
      stale = true;
    }
  }
  return {
    entities,
    accessDenied,
    reports,
    fields,
    eventNames,
    sample,
    report,
    stale,
    error: error || (library.status !== 'entity' && library.error),
    entityError: library.status === 'entity' && library.error,
    clearEntityFeedback: () => {
      if (library.status === 'entity') library.clearFeedback();
    },
    loadError: !library.loaded && library.error,
    conflict,
    latest,
    disabled: !library.loaded || library.saving,
    busy,
    update,
    run,
    selectReport,
    saveReport,
    saveEntity,
    removeField,
    saved: library.saved && library.status === 'report',
  };
}
