import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  WORKFLOW_EVENT_DEFAULT_COLUMNS,
  type EventLookback,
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
  restoreWorkflowEventQuery,
  decodeEventColumn,
  encodeEventField,
  initialWorkflowEventRange,
  resolveEventPeriod,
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

export function useWorkflowEventsController({
  open,
  browsing,
  canSplitByTime,
}: {
  open: boolean;
  browsing: boolean;
  canSplitByTime: boolean | null;
}) {
  const [draft, replaceDraft] = useState(initialDraft);
  const discovery = useWorkflowEventDiscovery();
  const { source, sample, eventNames } = discovery.lookup(draft, { allowNarrowing: true });
  const [manualFields, setManualFields] = useState<TypedField[]>([]);
  const [snapshot, setSnapshot] = useState<{
    query: WorkflowEventQuery;
    result: WorkflowEventQueryResult;
    pages: WorkflowEventQuery[];
    last?: EventLookback;
  } | null>(null);
  const result = snapshot?.result;
  const applied = snapshot?.query;
  const pages = snapshot?.pages ?? [];
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');
  const metadataRequested = useRef(false);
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
    snapshot &&
    desired.query &&
    workflowEventQueryIdentity(desired.query, draft.last) === workflowEventQueryIdentity(snapshot.query, snapshot.last);

  const cancelReads = useCallback(() => {
    metadataRequested.current = false;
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
      setSnapshot(null);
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

  // Re-evaluate rolling periods only for new reads. Pagination and projection
  // changes must use the bounds of the displayed result.
  function freshQuery(query: WorkflowEventQuery, last?: EventLookback) {
    return last ? { ...query, ...resolveEventPeriod({ ...query, last }) } : query;
  }

  async function run(
    query: WorkflowEventQuery,
    last: EventLookback | undefined,
    previous: WorkflowEventQuery[],
    discover = false,
  ) {
    cancelReads();
    setExportError('');
    const owner = new AbortController();
    request.current = owner;
    setBusy(true);
    setError('');
    try {
      const next = await workflowEventsRequest('query', query, owner.signal);
      if (owner.signal.aborted) return;
      setSnapshot({
        query: { ...query, outcomeView: next.outcomeView },
        result: next,
        pages: previous,
        last,
      });
      if (discover) {
        try {
          await discovery.refresh(query, owner.signal, last);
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

  // Reopening can replay a split from an earlier server. Only those reads
  // must wait for this opening's capabilities. Ordinary reads start immediately.
  const queryToRefresh = applied ?? desired.query;
  const splitBlocked = !!queryToRefresh?.timeBucket && !canSplitByTime;
  const waitingForSplit = splitBlocked && canSplitByTime === null;
  useEffect(() => {
    if (!browsing || waitingForSplit) return;
    const query = queryToRefresh;
    if (splitBlocked) {
      metadataRequested.current = false;
      setSnapshot(null);
      setError('');
      setExportError('');
      return;
    }
    const last = snapshot ? snapshot.last : draft.last;
    if (query) {
      const restart = last || query.outcomeView;
      const current = restart ? { ...freshQuery(query, last), cursor: undefined, outcomeView: undefined } : query;
      void run(current, last, restart ? [] : pages, !!last || !discovery.lookup(query).sample);
    } else setError(desired.error);
    return cancelReads;
    // Each visit owns its reads. Drafts and results remain mounted across closes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [browsing, waitingForSplit]);

  // Adding the first run column must not cancel an export, page read or field lookup.
  // Consume the request once idle, and only for the result still matching this draft.
  useEffect(() => {
    if (!metadataRequested.current || busy || exporting || splitBlocked) return;
    metadataRequested.current = false;
    if (
      matchesApplied &&
      desired.query?.includeRunMetadata &&
      !snapshot.query.includeRunMetadata &&
      !error &&
      !exportError
    ) {
      const { from, to } = snapshot.query;
      void run({ ...desired.query, from, to }, snapshot.last, []);
    }
  });

  function submit() {
    if (desired.query) void run(freshQuery(desired.query, draft.last), draft.last, [], true);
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
      const query = freshQuery(desired.query, draft.last);
      const blob = await prepareWorkflowEventsCsv(query, draft.columns.map(decodeEventColumn), owner.signal);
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

  return {
    draft,
    last: draft.last,
    access,
    setDraft,
    setColumns: (columns: string[]) => {
      // The rebuilt query tells us whether this edit actually added a run column.
      if (!desired.query?.includeRunMetadata) metadataRequested.current = true;
      setDraft((previous) => ({ ...previous, columns }));
    },
    fields,
    manualFields,
    setManualFields,
    discovery,
    // Only hand off a valid source from an active or successfully loaded view.
    eventSource: busy || applied ? source : undefined,
    eventNames,
    result,
    applied,
    busy: busy || waitingForSplit,
    exporting,
    exportError,
    downloadCsv,
    canExport: Boolean(desired.query && (draft.mode === 'summary' || draft.columns.length)),
    error,
    submit,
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
    restoreQuery: (definition: SavedWorkflowEventQuery['definition'], last?: EventLookback) => {
      const restored = restoreWorkflowEventQuery(definition);
      cancelReads();
      setExportError('');
      setError('');
      replaceDraft({ ...restored.draft, last, retained: [] });
      setManualFields(restored.fields);
    },
    stale: Boolean(result && (error || !matchesApplied)),
    hasPrevious: pages.length > 0,
    previous: () => {
      const query = pages.at(-1);
      if (query) void run(query, snapshot?.last, pages.slice(0, -1));
    },
    next: () => {
      if (applied && result?.nextCursor)
        void run({ ...applied, cursor: result.nextCursor }, snapshot?.last, [...pages, applied]);
    },
  };
}
