import { eventViewQuery, useEventTimeView } from './workflowEventTimeZone';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  WORKFLOW_EVENT_DEFAULT_COLUMNS,
  isEventVariableRef,
  visitEventRules,
  type EventLookback,
  type TypedField,
  type WorkflowEventQuery,
  type WorkflowEventQueryResult,
  type SavedWorkflowEventQuery,
} from '../../studio-server-shared/workflow-events-types';
import { useWorkflowEventDiscovery } from './useWorkflowEventDiscovery';
import { workflowEventsRequest } from './workflowEventsApi';
import { prepareWorkflowEventsCsv } from './workflowEventsCsv';
import { triggerBrowserDownload } from './workflowApi';
import {
  buildWorkflowEventQuery,
  captureWorkflowEventQuery,
  restoreWorkflowEventQuery,
  removeWorkflowEventField,
  workflowEventQueryIdentity,
  type WorkflowEventQueryDraft,
} from './workflowEventsQuery';
import {
  workflowEventFields,
  selectedDataFields,
  decodeEventColumn,
  decodeEventField,
  encodeEventField,
} from './workflowEventFields';
import { conditionFields } from './workflowEventConditions';
import { initialWorkflowEventRange, resolveEventPeriod, withEventRunRange } from './workflowEventRanges';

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
  const { timeZone } = useEventTimeView();
  const [draft, replaceDraft] = useState(initialDraft);
  const discovery = useWorkflowEventDiscovery();
  const { source, sample, eventNames } = discovery.lookup(draft, { allowNarrowing: true });
  const [manualFields, setManualFields] = useState<TypedField[]>([]);
  const [snapshot, setSnapshot] = useState<{
    savedId?: string;
    applied: WorkflowEventQuery;
    page: WorkflowEventQuery;
    result: WorkflowEventQueryResult;
    pages: WorkflowEventQuery[];
    last?: EventLookback;
  } | null>(null);
  // Keep the original page for replay when returning to Automatic. A cursor belongs to one split.
  const zoneChanged =
    snapshot && eventViewQuery(snapshot.page, timeZone).timeBucket?.timeZone !== snapshot.applied.timeBucket?.timeZone;
  const result = zoneChanged ? undefined : snapshot?.result;
  const page = snapshot?.page;
  const pages = snapshot?.pages ?? [];
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');
  const metadataRequested = useRef(false);
  const restoredOnEntry = useRef(false);
  const request = useRef<AbortController | null>(null);
  const exportRequest = useRef<AbortController | null>(null);
  const fields = useMemo(
    () => workflowEventFields([...(sample ?? []), ...draft.retained, ...manualFields]),
    [sample, draft.retained, manualFields],
  );
  const types = useMemo(() => new Map(fields.map((f) => [f.name, f.type])), [fields]);
  function setDraft(update: (current: Draft) => WorkflowEventQueryDraft & { columns: string[] }) {
    replaceDraft((current) => {
      const next = update(current);
      if (
        next.columns === current.columns &&
        next.groups === current.groups &&
        next.distinct === current.distinct &&
        next.valueConditions === current.valueConditions &&
        next.filters === current.filters
      )
        return { ...next, retained: current.retained };
      const selected = new Set([...next.columns, ...next.groups, next.distinct, ...conditionFields(next.filters)]);
      const retained = selectedDataFields(fields, selected);
      // Older queries can name a distinct field absent from both the saved types and the sample.
      // Keep the editor's text fallback so a later numeric sample cannot change an ID like "001".
      if (next.distinct && next.valueConditions?.rules.length && !types.has(next.distinct))
        retained.push({ field: decodeEventField(next.distinct), type: 'string' });
      return { ...next, retained };
    });
  }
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
    workflowEventQueryIdentity(eventViewQuery(desired.query, timeZone), draft) ===
      workflowEventQueryIdentity(snapshot.applied);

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
  const onChartError = useCallback(
    (error: unknown) => {
      if (clearDeniedResults(error)) setError('Access to workflow events was denied.');
    },
    [clearDeniedResults],
  );

  // Re-evaluate rolling periods only for new reads. Pagination and projection
  // changes must use the bounds of the displayed result.
  function freshQuery(query: WorkflowEventQuery, last?: EventLookback) {
    return last ? { ...query, ...resolveEventPeriod({ ...query, last }) } : query;
  }

  async function run(
    query: WorkflowEventQuery,
    {
      last,
      pages = [],
      savedId = snapshot?.savedId,
      discover,
      applied,
    }: {
      last?: EventLookback;
      pages?: WorkflowEventQuery[];
      savedId?: string;
      discover?: boolean;
      applied?: WorkflowEventQuery;
    },
  ) {
    cancelReads();
    setExportError('');
    const owner = new AbortController();
    request.current = owner;
    setBusy(true);
    setError('');
    if (last && !applied) replaceDraft((current) => withEventRunRange(current, last, query));
    try {
      const view = eventViewQuery(query, timeZone);
      const next = await workflowEventsRequest('query', view, owner.signal);
      if (owner.signal.aborted) return;
      const current = { ...query, outcomeView: next.outcomeView };
      setSnapshot({
        savedId,
        applied: applied ?? { ...view, outcomeView: next.outcomeView },
        page: current,
        result: next,
        pages,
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

  // Paging and run-column projections share one applied query and one chart read.
  function readPage(query: WorkflowEventQuery, pages: WorkflowEventQuery[]) {
    if (snapshot) void run(query, { last: snapshot.last, pages, applied: snapshot.applied });
  }

  // Reopening can replay a split from an earlier server. Only those reads
  // must wait for this opening's capabilities. Ordinary reads start immediately.
  const queryToRefresh = page ?? desired.query;
  const splitBlocked = !!queryToRefresh?.timeBucket && !canSplitByTime;
  const waitingForSplit = splitBlocked && canSplitByTime === null;
  useEffect(() => {
    if (!browsing || waitingForSplit) return;
    // Picking an ordinary saved query from Combine queries also changes editors.
    // As with in-place selection, leave the draft unsubmitted until Run query.
    if (restoredOnEntry.current) {
      restoredOnEntry.current = false;
      return cancelReads;
    }
    const query = queryToRefresh;
    if (splitBlocked) {
      metadataRequested.current = false;
      setSnapshot(null);
      setError('');
      setExportError('');
      return;
    }
    // Honor mode switches on the same result, but never apply a different unsubmitted lookback.
    const last = draft.last && snapshot && !matchesApplied ? snapshot.last : draft.last;
    if (query) {
      // A variable may have changed on another tab. Its old cursor belongs to the previous values.
      let restart = !!(zoneChanged || last || query.outcomeView);
      if (query.cursor)
        visitEventRules(query.filter, ({ value }) => {
          if (isEventVariableRef(value)) restart = true;
        });
      const current = restart ? { ...freshQuery(query, last), cursor: undefined, outcomeView: undefined } : query;
      void run(current, { last, pages: restart ? [] : pages, discover: !!last || !discovery.lookup(query).sample });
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
      !snapshot.page.includeRunMetadata &&
      !error &&
      !exportError
    ) {
      const { from, to } = snapshot.applied;
      readPage({ ...desired.query, from, to }, []);
    }
  });

  function submit(savedId: string) {
    if (desired.query) void run(freshQuery(desired.query, draft.last), { savedId, last: draft.last, discover: true });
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
      const blob = await prepareWorkflowEventsCsv(
        eventViewQuery(query, timeZone),
        draft.columns.map(decodeEventColumn),
        owner.signal,
      );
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
    eventSource: busy || page ? source : undefined,
    eventNames,
    result,
    applied: snapshot?.applied,
    appliedSavedId: snapshot?.savedId,
    onChartError,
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
      restoredOnEntry.current = !browsing;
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
      if (query) readPage(query, pages.slice(0, -1));
    },
    next: () => {
      if (page && result?.nextCursor) readPage({ ...page, cursor: result.nextCursor }, [...pages, page]);
    },
  };
}
