import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AnalysisLibrary,
  AnalysisQuery,
  AnalysisResult,
  ScalarType,
} from '../../studio-server-shared/workflow-events-analytics';
import { analysisLibraryResource } from './appSettingsApi';
import { useSettingsFormResource } from './app-settings/useSettingsFormResource';
import {
  analysisFields,
  analysisTable,
  buildAnalysis,
  clearAnalysisSample,
  retainAnalysisFields,
  reportFields,
  restoreAnalysis,
  type AnalysisDraft,
} from './entityAnalytics';
import { triggerBrowserDownload } from './workflowApi';
import { requestAnalysis, workflowEventsRequest } from './workflowEventsApi';
import { csvWriter } from './workflowEventsCsv';
import {
  decodeEventField,
  encodeEventField,
  newWorkflowEventQueryId,
  parseEventDataPath,
  parseWorkflowEventRange,
  clearEventConditions,
} from './workflowEventsQuery';

const empty: AnalysisLibrary = { entities: [], reports: [] };
export type AnalyticsProps = {
  draft: AnalysisDraft;
  setDraft: (update: (current: AnalysisDraft) => AnalysisDraft) => void;
  onAccessDenied: () => void;
};
export function useEntityAnalytics({ draft, setDraft, onAccessDenied }: AnalyticsProps) {
  const [error, setError] = useState('');
  const [accessDenied, setAccessDenied] = useState(false);
  const [report, setReport] = useState<{ query: AnalysisQuery; result: AnalysisResult } | null>(null);
  const [busy, setBusy] = useState<'fields' | 'report' | 'export' | null>(null);
  const request = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  const denied = useRef(onAccessDenied);
  denied.current = onAccessDenied;
  const clearDenied = useCallback((e: unknown) => {
    const status = (e as { status?: number })?.status;
    if (mounted.current && (status === 401 || status === 403)) {
      setAccessDenied(true);
      request.current?.abort();
      setBusy(null);
      setReport(null);
      denied.current();
    }
  }, []);
  const resource = useMemo(() => {
    const handleError = (error: unknown): never => {
      clearDenied(error);
      throw error;
    };
    return {
      read: () => analysisLibraryResource.read().catch(handleError),
      update: (value: AnalysisLibrary, revision?: string | null) =>
        analysisLibraryResource.update(value, revision).catch(handleError),
    };
  }, [clearDenied]);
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
        if (typeof saved.name !== 'string' || typeof saved.id !== 'string') throw new Error('Invalid saved report.');
        const restored = restoreAnalysis(saved);
        buildAnalysis(restored, analysisFields(restored, value));
      }
      return value;
    },
  });
  const { entities, reports } = library.baseline;
  // The draft outlives this panel. A fresh library revision alone cannot protect an older edit.
  const latest = reports.find((r) => r.id === draft.original?.id);
  const conflict = useMemo(
    () => library.loaded && !!draft.original && JSON.stringify(latest) !== JSON.stringify(draft.original),
    [library.loaded, latest, draft.original],
  );
  function currentQuery() {
    const query = buildAnalysis(draft, fields);
    if (query.entity && !entities.some((e) => encodeEventField(e.field) === draft.entity))
      throw new Error('The selected entity is no longer available. Choose another one.');
    return query;
  }
  const fields = useMemo(() => analysisFields(draft, library.baseline), [draft.sample, draft.custom, library.baseline]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      request.current?.abort();
    };
  }, []);
  function update(patch: Partial<AnalysisDraft>) {
    setError('');
    // Clearing the report status also invalidates a pending save's success message.
    if (library.loaded && library.status !== 'entity') library.clearFeedback();
    setDraft((d) => {
      const next = { ...d, ...patch };
      // Field discovery is scoped to the source. Keep autocomplete while typing the event name.
      if (next.sample && (next.from !== d.from || next.to !== d.to)) return clearAnalysisSample(next);
      if (next.sample && next.eventName !== d.eventName) return clearAnalysisSample(next, true);
      if (!patch.filters && !patch.input && !patch.breakdown) return next;
      // Removing a field must not copy its previous type back into the sample.
      return retainAnalysisFields(next, patch.custom ? analysisFields(next, library.baseline) : fields);
    });
  }
  function selectReport(id: string) {
    const saved = reports.find((r) => r.id === id);
    try {
      const next = saved ? restoreAnalysis(saved) : { original: null, name: '' };
      request.current?.abort();
      setBusy(null);
      setReport(null);
      update(next);
    } catch {
      setError('Unable to open this saved report.');
    }
  }
  function addField(path: string, type: ScalarType) {
    try {
      const field = parseEventDataPath(path);
      const custom = draft.custom.filter((f) => encodeEventField(f.field) !== encodeEventField(field));
      if (custom.length >= 256 && custom.length === draft.custom.length) throw new Error();
      update({ custom: [...custom, { field, type }] });
      return true;
    } catch {
      setError('Enter a valid field path. Use at most 256 custom fields.');
      return false;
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
        next.push({ id, name, query, fields: reportFields(draft, fields) });
      }
      setError('');
      const saved = await library.save({ entities, reports: next }, 'report');
      if (saved && mounted.current) {
        const original = saved.reports.find((r) => r.id === id) ?? null;
        setDraft((d) => ({ ...d, original, name: original?.name ?? '' }));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save this report.');
    }
  }
  async function run(action: NonNullable<typeof busy>) {
    request.current?.abort();
    const owner = new AbortController();
    request.current = owner;
    setBusy(action);
    if (action === 'report') setReport(null);
    setError('');
    try {
      if (action === 'fields') {
        const range = parseWorkflowEventRange(draft.from, draft.to);
        const sample = await workflowEventsRequest(
          'fields',
          { ...range, eventName: draft.eventName || undefined },
          owner.signal,
        );
        if (!owner.signal.aborted)
          setDraft((current) => {
            if (current.eventName !== draft.eventName || current.from !== draft.from || current.to !== draft.to)
              return current;
            return retainAnalysisFields(current, analysisFields(current, library.baseline), sample);
          });
        return;
      }
      const query = currentQuery();
      const result = await requestAnalysis(query, owner.signal);
      if (owner.signal.aborted) return;
      if (action === 'report') setReport({ query, result });
      else {
        const { headers, cells } = analysisTable(query, result);
        const file = csvWriter();
        file.append([headers, ...cells]);
        triggerBrowserDownload(file.finish(), 'entity-analytics.csv');
      }
    } catch (e) {
      if (owner.signal.aborted) return;
      clearDenied(e);
      setError(e instanceof Error ? e.message : 'The report could not be read.');
    } finally {
      if (request.current === owner) setBusy(null);
    }
  }
  let stale = false;
  if (report) {
    try {
      stale = JSON.stringify(report.query) !== JSON.stringify(currentQuery());
    } catch {
      stale = true;
    }
  }
  return {
    entities,
    accessDenied,
    reports,
    fields,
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
    addField,
    removeField,
    saved: library.saved && library.status === 'report',
  };
}
