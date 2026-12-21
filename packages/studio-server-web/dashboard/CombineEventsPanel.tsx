import { eventViewQuery, useEventTimeView } from './workflowEventTimeZone';
import { combineTableOrder } from '../../studio-server-shared/workflow-events-presentation';
import { WorkflowEventTable } from './WorkflowEventTable';
import { SavedEventQueries } from './SavedEventQueries';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from 'react';
import Button from '@atlaskit/button';
import type {
  CombineCell,
  CombineField,
  CombineQuery,
  CombineResult,
} from '../../studio-server-shared/workflow-events-combine';
import type { WorkflowEventRow } from '../../studio-server-shared/workflow-events-types';
import { WorkflowEventSelect } from './WorkflowEventSelect';
import { WorkflowEventsSection } from './WorkflowEventsSection';
import { EventConditions } from './EventConditions';
import {
  captureCombine,
  addCombineSource,
  refId,
  restoreCombine,
  resultFields,
  type CombineDraft,
} from './workflowEventsCombineDraft';
import {
  eventTimeMinute,
  periodIdentity,
  resolveEventPeriod,
  sampledEventType,
  withEventRunRange,
} from './workflowEventsQuery';
import { WorkflowEventResultsBar } from './WorkflowEventResultsBar';
import { CombineChart } from './WorkflowEventCharts';
import { timeBucketColumn, workflowEventCellText } from './workflowEventColumns';
import { CombineEventSource, recentCombineSources } from './CombineEventSource';
import { requestCombinedEvents, workflowEventsRequest } from './workflowEventsApi';
import { savedCombineResource } from './appSettingsApi';
import { useSavedEventDefinitions } from './useSavedWorkflowEventQueries';
import type { WorkflowEventAccess } from './useWorkflowEventsController';
import { triggerBrowserDownload } from './workflowApi';
import { prepareCombinedEventsCsv } from './workflowEventsCsv';
type Source = CombineDraft['sources'][number];
type Props = {
  canSplitByTime: boolean | null;
  viewPicker: ReactNode;
  draft: CombineDraft;
  setDraft: Dispatch<SetStateAction<CombineDraft>>;
  recent: WorkflowEventRow[];
  access: WorkflowEventAccess;
};
function cellContent(cell: CombineCell, field: CombineField, count: number, formatTime: typeof eventTimeMinute) {
  if (field.kind !== 'matchCount' && count === 0) return <em>No match</em>;
  if (!cell.length) return <em>Missing</em>;
  const value = cell[0];
  if (field.kind === 'data' || value === null)
    return <code title={value === null ? 'null' : typeof value}>{workflowEventCellText(value)}</code>;
  if (field.kind === 'time') return formatTime(String(value));
  return String(value);
}
export function CombineEventsPanel({ draft: d, setDraft: set, recent, access, viewPicker, canSplitByTime }: Props) {
  const { timeZone, formatTime } = useEventTimeView();
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(''),
    [page, setPage] = useState(0);
  const [shown, show] = useState<{ q: CombineQuery; result: CombineResult } | null>(null);
  type Action = { kind: string; controller: AbortController; done: Promise<void> };
  const owner = useRef<Action | null>(null);
  const cancel = useCallback(() => {
    owner.current?.controller.abort();
    owner.current = null;
    setBusy('');
  }, []);
  useEffect(() => {
    const unsubscribe = access.onDenied(() => {
      cancel();
      show(null);
    });
    return () => {
      unsubscribe();
      owner.current?.controller.abort();
      owner.current = null;
    };
  }, [access, cancel]);
  const modify = (part: Partial<CombineDraft>) => set((old) => ({ ...old, ...part }));
  const saved = useSavedEventDefinitions(
    true,
    {
      access,
      last: d.last,
      captureQuery: () => captureCombine(d),
      restoreQuery: (q, last) => {
        const next = restoreCombine(q);
        cancel();
        set({ ...next, last });
        setError('');
        show(null);
        setPage(0);
      },
    },
    savedCombineResource,
    restoreCombine,
  );
  const editSource = (id: string, fn: (s: Source) => Source) =>
    set((old) => ({ ...old, sources: old.sources.map((s) => (s.id === id ? fn(s) : s)) }));
  const job = async (kind: string, work: (signal: AbortSignal) => Promise<void>) => {
    const previous = owner.current;
    if (previous && (previous.kind !== 'suggest' || kind === 'suggest')) return;
    const controller = new AbortController();
    const stopPrevious = () => previous?.controller.abort();
    controller.signal.addEventListener('abort', stopPrevious, { once: true });
    const action: Action = { kind, controller, done: Promise.resolve() };
    owner.current = action;
    setBusy(kind);
    setError('');
    action.done = (async () => {
      try {
        await previous?.done;
        controller.signal.throwIfAborted();
        await work(controller.signal);
      } catch (e) {
        if (!controller.signal.aborted) {
          access.clearDeniedResults(e);
          setError(e instanceof Error ? e.message : 'Combine query failed.');
        }
      } finally {
        controller.signal.removeEventListener('abort', stopPrevious);
        if (owner.current === action) {
          owner.current = null;
          setBusy('');
        }
      }
    })();
    await action.done;
  };
  const run = (csv: boolean) => {
    // Capture the selection before waiting for a pending field suggestion.
    let q: CombineQuery;
    try {
      q = eventViewQuery(captureCombine(d), timeZone);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Invalid Combine query.');
      return;
    }
    const { last } = d;
    if (!csv && last) set((current) => withEventRunRange(current, last, q));
    void job(csv ? 'csv' : 'query', async (signal) => {
      if (csv) {
        const blob = await prepareCombinedEventsCsv(q, signal);
        signal.throwIfAborted();
        triggerBrowserDownload(blob, 'workflow-combined-events.csv');
        return;
      }
      const result = await requestCombinedEvents(q, signal);
      signal.throwIfAborted();
      show({ q, result });
      setPage(0);
    });
  };
  const suggest = (s: Source) =>
    void job('suggest', async (signal) => {
      const selector = s.selector;
      const result = await workflowEventsRequest(
        'fields',
        { mode: 'combine', ...resolveEventPeriod(d), selector },
        signal,
      );
      signal.throwIfAborted();
      set((current) => {
        const old = current.sources.find((src) => src.id === s.id);
        if (
          !old ||
          current.from !== d.from ||
          current.to !== d.to ||
          current.last !== d.last ||
          old.selector !== selector ||
          old.fields !== s.fields
        )
          return current;
        const fs = new Map(old.fields.map((f) => [JSON.stringify(f.field), f]));
        for (const f of result.fields) {
          const k = JSON.stringify(f.field);
          if (f.field.kind === 'data' && !fs.has(k) && fs.size < 256)
            fs.set(k, { field: f.field, type: sampledEventType(f.types) });
        }
        if (fs.size === old.fields.length) return current;
        return {
          ...current,
          sources: current.sources.map((src) => (src === old ? { ...src, fields: [...fs.values()] } : src)),
        };
      });
    });
  const resultOpts = resultFields(d);
  const bucket = timeBucketColumn(shown?.q.timeBucket);
  const rowCount = shown?.result.rows.length ?? 0;
  const recentSources = useMemo(() => recentCombineSources(recent), [recent]);
  const currentKeyCount = d.sources[0]!.keys.length;
  const resizeKeys = (n: number) =>
    modify({ sources: d.sources.map((s) => ({ ...s, keys: [...s.keys, ...Array<string>(n).fill('')].slice(0, n) })) });
  let stale = false;
  try {
    stale =
      !!shown &&
      JSON.stringify(periodIdentity(eventViewQuery(captureCombine(d), timeZone), d)) !== JSON.stringify(shown.q);
  } catch {
    stale = !!shown;
  }
  return (
    <>
      <SavedEventQueries saved={saved} canSave={!d.timeBucket || !!canSplitByTime} />
      {viewPicker}
      <WorkflowEventsSection title="Match on">
        <div className="workflow-events-controls">
          <WorkflowEventSelect
            label="Match on"
            value={d.match}
            options={[
              { value: 'run', label: 'Same workflow run' },
              { value: 'fields', label: 'Fields I choose' },
            ]}
            onChange={(v) => modify({ match: v as CombineDraft['match'] })}
          />
          {d.match === 'fields' && (
            <>
              <Button isDisabled={currentKeyCount >= 3} onClick={() => resizeKeys(currentKeyCount + 1)}>
                Add key
              </Button>
              <Button isDisabled={currentKeyCount <= 1} onClick={() => resizeKeys(currentKeyCount - 1)}>
                Remove last key
              </Button>
            </>
          )}
        </div>
      </WorkflowEventsSection>
      {d.sources.map((s, i) => (
        <CombineEventSource
          key={s.id}
          s={s}
          index={i}
          recent={recentSources}
          matching={d.match === 'fields'}
          update={(fn) => editSource(s.id, fn)}
          onError={setError}
          discover={() => suggest(s)}
          disableDiscover={!!busy}
          remove={
            i && d.sources.length > 2 ? () => modify({ sources: d.sources.filter((x) => x.id !== s.id) }) : undefined
          }
        />
      ))}
      <Button isDisabled={d.sources.length >= 4} onClick={() => set(addCombineSource)}>
        Add source
      </Button>
      <WorkflowEventsSection title="Columns">
        {d.columns.map((c, i) => {
          const s = d.sources.find((s) => s.id === c.alias);
          return (
            <div className="workflow-events-controls" key={i}>
              <WorkflowEventSelect
                label={'Field for column ' + (i + 1)}
                value={s && c.key ? refId(c.alias, JSON.parse(c.key)) : ''}
                options={resultOpts.map((f) => ({ value: f.name, label: f.heading }))}
                searchable
                onChange={(v) => {
                  const r = JSON.parse(v);
                  modify({
                    columns: d.columns.map((col, j) =>
                      j === i
                        ? {
                            alias: r.alias,
                            key: JSON.stringify(r.field),
                            label: resultOpts.find((o) => o.name === v)!.heading,
                          }
                        : col,
                    ),
                  });
                }}
              />
              <label>
                Column heading
                <input
                  value={c.label}
                  onChange={(e) =>
                    modify({ columns: d.columns.map((col, j) => (i === j ? { ...col, label: e.target.value } : col)) })
                  }
                />
              </label>
              <Button
                isDisabled={!i}
                onClick={() => {
                  const cols = [...d.columns];
                  cols.splice(i - 1, 0, ...cols.splice(i, 1));
                  modify({ columns: cols });
                }}
              >
                Move up
              </Button>
              <Button onClick={() => modify({ columns: d.columns.filter((_, j) => i !== j) })}>Remove column</Button>
            </div>
          );
        })}
        <Button
          isDisabled={d.columns.length >= 32}
          onClick={() => modify({ columns: [...d.columns, { alias: '', key: '', label: '' }] })}
        >
          Add column
        </Button>
      </WorkflowEventsSection>
      <WorkflowEventsSection title="Result conditions" className="workflow-events-conditions">
        <EventConditions
          fields={resultOpts}
          query={d.conditions}
          onChange={(conditions) => modify({ conditions })}
          isRunResult={(name) =>
            resultOpts.some((f) => f.name === name && f.field.kind === 'metadata' && f.field.name === 'runResult')
          }
        />
      </WorkflowEventsSection>
      <WorkflowEventResultsBar
        chartScope={saved.selectedId || 'combine'}
        canSplitByTime={canSplitByTime}
        period={d}
        onChange={modify}
        running={busy === 'query'}
        exporting={busy === 'csv'}
        onRun={() => run(false)}
        onExport={() => run(true)}
        chart={shown && <CombineChart key={JSON.stringify(shown.q.columns)} query={shown.q} result={shown.result} />}
      >
        {rowCount > 0 && `${rowCount} combined row${rowCount === 1 ? '' : 's'}`}
        {stale && (
          <span className="workflow-events-warning">{rowCount > 0 && ' · '}Query changed. Run again to update.</span>
        )}
      </WorkflowEventResultsBar>
      {error && <p role="alert">{error}</p>}
      {shown && (
        <div className="workflow-events-results">
          {shown.result.invalidKeys.map(
            (n, i) =>
              n > 0 && (
                <p key={i}>
                  {shown.q.sources[i]!.label} excluded {n} events with missing or unusable match keys.
                </p>
              ),
          )}
          <WorkflowEventTable
            headers={[
              ...(bucket ? [bucket.label] : []),
              ...shown.q.columns.map(({ alias, field, label }) => {
                if (field.kind !== 'time' || !timeZone || timeZone === 'UTC') return label;
                const source = shown.q.sources.find((s) => s.id === alias);
                return source && label === source.label + ' · Time (UTC)' ? source.label + ' · Time' : label;
              }),
            ]}
            leadingHeader={<th>Matches</th>}
            rows={shown.result.rows}
            order={combineTableOrder(shown.q)}
            page={{ index: page, size: 50, reset: () => setPage(0) }}
            value={(row, i) => (bucket && i === 0 ? row.bucketStart : row.cells[i - Number(!!bucket)]![0])}
            empty="No matching combinations."
          >
            {(r) => (
              <tr>
                <td>
                  <details>
                    <summary>Details</summary>
                    {shown.q.sources.map((s, k) => (
                      <div key={s.id}>
                        {s.label} · {r.counts[k]}
                      </div>
                    ))}
                  </details>
                </td>
                {bucket && <td>{bucket.format(r.bucketStart!)}</td>}
                {r.cells.map((cell, k) => {
                  const col = shown.q.columns[k]!,
                    idx = shown.q.sources.findIndex((s) => s.id === col.alias);
                  return <td key={k}>{cellContent(cell, col.field, r.counts[idx]!, formatTime)}</td>;
                })}
              </tr>
            )}
          </WorkflowEventTable>
          <div className="workflow-events-controls">
            <Button isDisabled={!page} onClick={() => setPage(page - 1)}>
              Previous page
            </Button>
            <Button isDisabled={(page + 1) * 50 >= rowCount} onClick={() => setPage(page + 1)}>
              Next page
            </Button>
          </div>
        </div>
      )}
    </>
  );
}
