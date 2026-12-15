import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  WORKFLOW_EVENT_DEFAULT_COLUMNS,
  type WorkflowEventQuery,
  type WorkflowEventQueryResult,
  type SavedWorkflowEventQuery,
} from '../../studio-server-shared/workflow-events-types';
import type { TypedField } from '../../studio-server-shared/workflow-events-analytics';
import { useWorkflowEventDiscovery } from './useWorkflowEventDiscovery';
import { workflowEventsRequest } from './workflowEventsApi';
import { prepareWorkflowEventsCsv } from './workflowEventsCsv';
import { triggerBrowserDownload } from './workflowApi';
import {
  buildWorkflowEventQuery,
  workflowEventFields,
  conditionFields,
  selectedDataFields,
  captureWorkflowEventQuery,
  columnsNeedRunMetadata,
  restoreWorkflowEventQuery,
  parseEventDataPath,
  decodeEventColumn,
  encodeEventField,
  eventScalarType,
  eventPathLabel,
  initialWorkflowEventRange,
  removeWorkflowEventField,
  workflowEventQueryIdentity,
  type WorkflowEventQueryDraft,
} from './workflowEventsQuery';

type Draft = WorkflowEventQueryDraft & { columns: string[]; retained: TypedField[] };

export type WorkflowEventAccess = {
  deny(): void;
  clearDeniedResults(error: unknown): boolean;
  onDenied(handler: () => void): () => void;
};

const initialDraft = (): Draft => ({
  ...initialWorkflowEventRange(),
  eventName: '',
  source: '',
  projectId: '',
  mode: 'events',
  metric: 'count',
  distinct: '',
  groups: ['', ''],
  filters: { combinator: 'and', rules: [] },
  columns: [...WORKFLOW_EVENT_DEFAULT_COLUMNS],
  retained: [],
});

export function useWorkflowEventsController({ open, browsing }: { open: boolean; browsing: boolean }) {
  const [draft, replaceDraft] = useState(initialDraft);
  const discovery = useWorkflowEventDiscovery();
  const { source, sample, eventNames } = discovery.lookup(draft, { allowNarrowing: true });
  const [manualFields, setManualFields] = useState<TypedField[]>([]);
  const [result, setResult] = useState<WorkflowEventQueryResult | null>(null);
  const [applied, setApplied] = useState<WorkflowEventQuery | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');
  const [pages, setPages] = useState<WorkflowEventQuery[]>([]);
  const request = useRef<AbortController | null>(null);
  const exportRequest = useRef<AbortController | null>(null);
  const fields = useMemo(
    () => workflowEventFields([...(sample ?? []), ...draft.retained, ...manualFields]),
    [sample, draft.retained, manualFields],
  );
  function setDraft(update: (current: Draft) => WorkflowEventQueryDraft & { columns: string[] }) {
    replaceDraft((current) => {
      const next = update(current);
      if (
        next.columns === current.columns &&
        next.groups === current.groups &&
        next.distinct === current.distinct &&
        next.filters === current.filters
      )
        return { ...next, retained: current.retained };
      const selected = new Set([...next.columns, ...next.groups, next.distinct, ...conditionFields(next.filters)]);
      return { ...next, retained: selectedDataFields(fields, selected) };
    });
  }
  const types = useMemo(() => new Map(fields.map((f) => [f.name, f.type])), [fields]);
  const desired = useMemo(() => {
    try {
      return { query: buildWorkflowEventQuery(draft, types), error: '' };
    } catch (e) {
      return { query: null, error: e instanceof Error ? e.message : 'Complete the query.' };
    }
  }, [draft, types]);
  const matchesApplied =
    applied && desired.query && workflowEventQueryIdentity(desired.query) === workflowEventQueryIdentity(applied);

  const cancelReads = useCallback(() => {
    request.current?.abort();
    setBusy(false);
    exportRequest.current?.abort();
    exportRequest.current = null;
    setExporting(false);
  }, []);

  // Switching tabs keeps the same authorization context. Only reopening the
  // modal supersedes outstanding settings requests from an earlier opening.
  const scope = useMemo(() => ({ open }), [open]);
  const latestOpening = useRef<typeof scope | null>(null);
  useEffect(() => {
    if (scope.open) latestOpening.current = scope;
  }, [scope]);
  const { clear } = discovery;
  const access = useMemo<WorkflowEventAccess>(() => {
    const handlers = new Set<() => void>();
    function deny() {
      if (latestOpening.current !== scope) return;
      cancelReads();
      setResult(null);
      setApplied(null);
      setPages([]);
      clear();
      for (const handler of handlers) handler();
    }
    return {
      deny,
      clearDeniedResults(error) {
        const status = (error as { status?: number } | null)?.status;
        if (status !== 401 && status !== 403) return false;
        deny();
        return true;
      },
      onDenied(handler) {
        handlers.add(handler);
        return () => {
          handlers.delete(handler);
        };
      },
    };
  }, [cancelReads, clear, scope]);
  const { clearDeniedResults } = access;

  async function run(query: WorkflowEventQuery, previous: WorkflowEventQuery[], discover = false) {
    cancelReads();
    setExportError('');
    const owner = new AbortController();
    request.current = owner;
    setBusy(true);
    setError('');
    try {
      const next = await workflowEventsRequest('query', query, owner.signal);
      if (owner.signal.aborted) return;
      setResult(next);
      setApplied({ ...query, ...(next.outcomeView ? { outcomeView: next.outcomeView } : {}) });
      setPages(previous);
      if (discover) {
        try {
          await discovery.refresh(query, owner.signal);
        } catch (e) {
          if (!owner.signal.aborted && clearDeniedResults(e))
            setError(e instanceof Error ? e.message : 'Access denied.');
        }
      }
    } catch (e) {
      if (!owner.signal.aborted) {
        clearDeniedResults(e);
        setError(e instanceof Error ? e.message : 'Could not read workflow events.');
      }
    } finally {
      if (!owner.signal.aborted) setBusy(false);
    }
  }

  useEffect(() => {
    if (!browsing) return;
    const query = applied ?? desired.query;
    if (query)
      void run(
        query.outcomeView ? { ...query, cursor: undefined, outcomeView: undefined } : query,
        query.outcomeView ? [] : pages,
        !discovery.lookup(query).sample,
      );
    else setError(desired.error);
    return cancelReads;
    // Each visit owns its reads. Drafts and results remain mounted across closes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [browsing]);

  function submit() {
    if (desired.query) void run(desired.query, [], true);
    else setError(desired.error);
  }

  async function downloadCsv() {
    if (busy || exportRequest.current) return;
    setExportError('');
    if (!desired.query) {
      setExportError(desired.error);
      return;
    }
    const owner = new AbortController();
    exportRequest.current = owner;
    setExporting(true);
    const fileName = `workflow-${desired.query.mode}-${new Date().toISOString().replaceAll(':', '-')}.csv`;
    try {
      const blob = await prepareWorkflowEventsCsv(desired.query, draft.columns.map(decodeEventColumn), owner.signal);
      if (!owner.signal.aborted && exportRequest.current === owner) triggerBrowserDownload(blob, fileName);
    } catch (e) {
      if (!owner.signal.aborted && exportRequest.current === owner) {
        clearDeniedResults(e);
        setExportError(e instanceof Error ? e.message : 'Could not export workflow events.');
      }
    } finally {
      if (exportRequest.current === owner) {
        exportRequest.current = null;
        setExporting(false);
      }
    }
  }

  function addField(pathText: string, type: string) {
    try {
      const field = parseEventDataPath(pathText);
      const name = encodeEventField(field);
      if (
        !manualFields.some((item) => encodeEventField(item.field) === name) &&
        manualFields.filter((item) => item.field.kind === 'data').length >= 256
      ) {
        setError('Use at most 256 custom fields. Remove one before adding another.');
        return false;
      }
      setManualFields((previous) => [
        ...previous.filter((item) => encodeEventField(item.field) !== name),
        { field, type: eventScalarType(type) },
      ]);
      setError('');
      return true;
    } catch {
      setError('Enter a field path, or a JSON array of path segments (at most eight).');
      return false;
    }
  }
  return {
    draft,
    access,
    setDraft,
    setColumns: (columns: string[]) => {
      setDraft((previous) => ({ ...previous, columns }));
      // Only adding the first run column to the displayed query can require another read.
      if (
        browsing &&
        matchesApplied &&
        desired.query?.mode === 'events' &&
        !desired.query.includeRunMetadata &&
        !applied.includeRunMetadata &&
        columnsNeedRunMetadata(columns)
      )
        void run({ ...desired.query, includeRunMetadata: true }, []);
    },
    fields,
    customFields: manualFields.flatMap(({ field, type }) =>
      field.kind === 'data' ? [{ field, name: encodeEventField(field), label: eventPathLabel(field.path), type }] : [],
    ),
    discovery,
    // Only hand off a valid source from an active or successfully loaded view.
    eventSource: busy || applied ? source : undefined,
    eventNames,
    result,
    applied,
    busy,
    exporting,
    exportError,
    downloadCsv,
    canExport: Boolean(desired.query && (draft.mode === 'summary' || draft.columns.length)),
    error,
    submit,
    addField,
    removeField: (name: string) => {
      setManualFields((previous) => previous.filter((item) => encodeEventField(item.field) !== name));
      setDraft((previous) => removeWorkflowEventField(previous, name));
    },
    captureQuery: () =>
      captureWorkflowEventQuery(
        draft,
        types,
        manualFields.map(({ field }) => field),
      ),
    restoreQuery: (definition: SavedWorkflowEventQuery['definition']) => {
      const restored = restoreWorkflowEventQuery(definition);
      cancelReads();
      setExportError('');
      setError('');
      replaceDraft({ ...restored.draft, retained: [] });
      setManualFields(restored.fields);
    },
    stale: Boolean(result && (error || !matchesApplied)),
    hasPrevious: pages.length > 0,
    previous: () => {
      const query = pages.at(-1);
      if (query) void run(query, pages.slice(0, -1));
    },
    next: () => {
      if (applied && result?.nextCursor) void run({ ...applied, cursor: result.nextCursor }, [...pages, applied]);
    },
  };
}
