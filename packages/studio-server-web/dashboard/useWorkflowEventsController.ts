import { useEffect, useMemo, useRef, useState } from 'react';
import {
  WORKFLOW_EVENT_METADATA_FIELDS,
  WORKFLOW_EVENT_DEFAULT_COLUMNS,
  WORKFLOW_EVENT_RUN_FIELD_LABELS,
  type WorkflowEventField,
  type WorkflowEventFields,
  type WorkflowEventQuery,
  type WorkflowEventQueryResult,
  type SavedWorkflowEventQuery,
} from '../../studio-server-shared/workflow-events-types';
import { workflowEventsRequest } from './workflowEventsApi';
import { prepareWorkflowEventsCsv } from './workflowEventsCsv';
import { triggerBrowserDownload } from './workflowApi';
import {
  buildWorkflowEventQuery,
  captureWorkflowEventQuery,
  restoreWorkflowEventQuery,
  parseEventDataPath,
  decodeEventColumn,
  encodeEventField,
  initialWorkflowEventRange,
  removeWorkflowEventField,
  workflowEventQueryIdentity,
  type WorkflowEventQueryDraft,
} from './workflowEventsQuery';

type Draft = WorkflowEventQueryDraft & { columns: string[] };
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
});

export function useWorkflowEventsController(open: boolean) {
  const [draft, setDraft] = useState(initialDraft);
  const currentDraft = useRef(draft);
  currentDraft.current = draft;
  const [discovered, setDiscovered] = useState<WorkflowEventFields | null>(null);
  const [manualFields, setManualFields] = useState<Array<{ field: WorkflowEventField; types: string[] }>>([]);
  const [result, setResult] = useState<WorkflowEventQueryResult | null>(null);
  const [applied, setApplied] = useState<WorkflowEventQuery | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');
  const [pages, setPages] = useState<WorkflowEventQuery[]>([]);
  const request = useRef<AbortController | null>(null);
  const exportRequest = useRef<AbortController | null>(null);
  const sequence = useRef(0);
  const fields = useMemo(() => {
    const map = new Map(
      WORKFLOW_EVENT_METADATA_FIELDS.map((name) => [
        encodeEventField({ kind: 'metadata', name }),
        {
          field: { kind: 'metadata', name } as WorkflowEventField,
          types: [name === 'runDurationMs' ? 'number' : 'string'],
        },
      ]),
    );
    for (const item of [...(discovered?.fields ?? []), ...manualFields]) {
      if (item.field.kind === 'data') map.set(encodeEventField(item.field), item);
    }
    return [...map].map(([name, item]) => ({
      name,
      label:
        item.field.kind === 'data'
          ? `Data: ${item.field.path.join(' › ')}`
          : item.field.name === 'runDurationMs'
            ? WORKFLOW_EVENT_RUN_FIELD_LABELS.runDurationMs
            : item.field.name === 'runResult'
              ? WORKFLOW_EVENT_RUN_FIELD_LABELS.runResult
              : item.field.name,
      type: item.types.length === 1 && ['number', 'boolean'].includes(item.types[0]!) ? item.types[0]! : 'string',
    }));
  }, [discovered, manualFields]);
  const types = useMemo(() => new Map(fields.map((f) => [f.name, f.type])), [fields]);
  const desired = useMemo(() => {
    try {
      return { query: buildWorkflowEventQuery(draft, types), error: '' };
    } catch (e) {
      return { query: null, error: e instanceof Error ? e.message : 'Complete the query.' };
    }
  }, [draft, types]);

  function cancelExport() {
    exportRequest.current?.abort();
    exportRequest.current = null;
    setExporting(false);
  }

  function clearDeniedResults(error: unknown) {
    const status = (error as { status?: number } | null)?.status;
    if (status !== 401 && status !== 403) return false;
    onAccessDenied();
    return true;
  }

  function onAccessDenied() {
    request.current?.abort();
    sequence.current++;
    setBusy(false);
    cancelExport();
    setResult(null);
    setApplied(null);
    setPages([]);
    // Drop sampled names and unrelated fields, but keep the schema for edited
    // conditions (including incomplete ones) so a numeric filter cannot become text.
    const d = currentDraft.current;
    const selected = new Set([...d.columns, ...d.groups, d.distinct]);
    function visit(group: Draft['filters']) {
      for (const rule of group.rules) {
        if ('rules' in rule) visit(rule as Draft['filters']);
        else selected.add(rule.field);
      }
    }
    visit(d.filters);
    setDiscovered((previous) => {
      const fields = previous?.fields.filter((f) => selected.has(encodeEventField(f.field)));
      return fields?.length ? { sampled: true, truncated: false, eventNames: [], fields } : null;
    });
  }

  async function run(query: WorkflowEventQuery, previous: WorkflowEventQuery[], discover = false) {
    cancelExport();
    setExportError('');
    request.current?.abort();
    const owner = new AbortController();
    request.current = owner;
    const current = ++sequence.current;
    setBusy(true);
    setError('');
    try {
      const next = await workflowEventsRequest('query', query, owner.signal);
      if (current !== sequence.current || owner.signal.aborted) return;
      setResult(next);
      setApplied({ ...query, ...(next.outcomeView ? { outcomeView: next.outcomeView } : {}) });
      setPages(previous);
      if (discover) {
        try {
          const keys = await workflowEventsRequest(
            'fields',
            { from: query.from, to: query.to, ...(query.eventName ? { eventName: query.eventName } : {}) },
            owner.signal,
          );
          if (current === sequence.current && !owner.signal.aborted) setDiscovered(keys);
        } catch (e) {
          if (!owner.signal.aborted && current === sequence.current && clearDeniedResults(e))
            setError(e instanceof Error ? e.message : 'Access denied.');
        }
      }
    } catch (e) {
      if (!owner.signal.aborted && current === sequence.current) {
        clearDeniedResults(e);
        setError(e instanceof Error ? e.message : 'Could not read workflow events.');
      }
    } finally {
      if (!owner.signal.aborted && current === sequence.current) setBusy(false);
    }
  }

  useEffect(() => {
    if (!open) return;
    const query = applied ?? desired.query;
    if (query)
      void run(
        query.outcomeView ? { ...query, cursor: undefined, outcomeView: undefined } : query,
        query.outcomeView ? [] : pages,
        !applied,
      );
    else setError(desired.error);
    return () => {
      request.current?.abort();
      cancelExport();
      sequence.current++;
      setBusy(false);
    };
    // Each opening owns its reads; drafts/results remain mounted across closes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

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
        { field, types: [type] },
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
    onAccessDenied,
    setDraft,
    setColumns: (columns: string[]) => {
      const nextDraft = { ...draft, columns };
      setDraft(nextDraft);
      try {
        const query = buildWorkflowEventQuery(nextDraft, types);
        if (
          open &&
          applied &&
          query.includeRunMetadata &&
          !applied.includeRunMetadata &&
          workflowEventQueryIdentity(query) === workflowEventQueryIdentity(applied)
        )
          void run(query, []);
      } catch {
        /* Column selection does not submit incomplete edited conditions. */
      }
    },
    fields,
    customFields: manualFields.flatMap(({ field, types }) =>
      field.kind === 'data'
        ? [{ name: encodeEventField(field), label: field.path.join(' › '), type: types[0] ?? 'string' }]
        : [],
    ),
    discovered,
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
      cancelExport();
      setExportError('');
      request.current?.abort();
      sequence.current++;
      setBusy(false);
      setError('');
      setDraft(restored.draft);
      setDiscovered(null);
      setManualFields(restored.fields);
    },
    stale: Boolean(
      result &&
        (error ||
          !desired.query ||
          !applied ||
          workflowEventQueryIdentity(desired.query) !== workflowEventQueryIdentity(applied)),
    ),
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
