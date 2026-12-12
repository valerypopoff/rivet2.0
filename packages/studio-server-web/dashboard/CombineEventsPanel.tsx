import { useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import Button, { LoadingButton } from '@atlaskit/button';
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
import { localTime, parseWorkflowEventRange } from './workflowEventsQuery';
import { CombineEventSource, recentCombineSources } from './CombineEventSource';
import { requestCombinedEvents, workflowEventsRequest } from './workflowEventsApi';
import { savedCombineResource } from './appSettingsApi';
import { useSavedEventDefinitions } from './useSavedWorkflowEventQueries';
import { triggerBrowserDownload } from './workflowApi';
import { prepareCombinedEventsCsv } from './workflowEventsCsv';
type Source = CombineDraft['sources'][number];
type Props = { draft: CombineDraft; setDraft: Dispatch<SetStateAction<CombineDraft>>; recent: WorkflowEventRow[] };
function cellContent(cell: CombineCell, field: CombineField, count: number) {
  if (field.kind !== 'matchCount' && count === 0) return <em>No match</em>;
  if (!cell.length) return <em>Missing</em>;
  const value = cell[0];
  if (field.kind === 'data' || value === null) return <code>{JSON.stringify(value)}</code>;
  return String(value);
}
export function CombineEventsPanel({ draft: d, setDraft: set, recent }: Props) {
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(''),
    [page, setPage] = useState(0);
  const [shown, show] = useState<{ q: CombineQuery; result: CombineResult } | null>(null);
  type Action = { kind: string; controller: AbortController; done: Promise<void> };
  const owner = useRef<Action | null>(null);
  function cancel() {
    owner.current?.controller.abort();
    owner.current = null;
    setBusy('');
  }
  useEffect(
    () => () => {
      owner.current?.controller.abort();
      owner.current = null;
    },
    [],
  );
  const modify = (part: Partial<CombineDraft>) => set((old) => ({ ...old, ...part }));
  const saved = useSavedEventDefinitions(
    true,
    {
      onAccessDenied: () => {
        cancel();
        show(null);
      },
      captureQuery: () => captureCombine(d),
      restoreQuery: (q) => {
        const next = restoreCombine(q);
        cancel();
        set(next);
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
          if ([401, 403].includes((e as { status?: number }).status ?? 0)) {
            show(null);
            if (owner.current !== action) cancel();
          }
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
  const run = (csv: boolean) =>
    void job(csv ? 'csv' : 'query', async (signal) => {
      const q = captureCombine(d);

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
  const suggest = (s: Source) =>
    void job('suggest', async (signal) => {
      const selector = s.selector;
      const result = await workflowEventsRequest(
        'fields',
        { mode: 'combine', ...parseWorkflowEventRange(d.from, d.to), selector },
        signal,
      );
      signal.throwIfAborted();
      set((current) => {
        const old = current.sources.find((src) => src.id === s.id);
        if (
          !old ||
          current.from !== d.from ||
          current.to !== d.to ||
          old.selector !== selector ||
          old.fields !== s.fields
        )
          return current;
        const fs = new Map(old.fields.map((f) => [JSON.stringify(f.field), f]));
        for (const f of result.fields) {
          const k = JSON.stringify(f.field);
          if (f.field.kind === 'data' && !fs.has(k) && fs.size < 256)
            fs.set(k, {
              field: f.field,
              type:
                f.types.length === 1 && f.types[0] === 'number'
                  ? 'number'
                  : f.types.length === 1 && f.types[0] === 'boolean'
                    ? 'boolean'
                    : 'string',
            });
        }
        if (fs.size === old.fields.length) return current;
        return {
          ...current,
          sources: current.sources.map((src) => (src === old ? { ...src, fields: [...fs.values()] } : src)),
        };
      });
    });
  const editable = !busy || busy === 'suggest',
    resultOpts = resultFields(d);
  const recentSources = useMemo(() => recentCombineSources(recent), [recent]);
  const currentKeyCount = d.sources[0]!.keys.length;
  const resizeKeys = (n: number) =>
    modify({ sources: d.sources.map((s) => ({ ...s, keys: [...s.keys, ...Array<string>(n).fill('')].slice(0, n) })) });
  let stale = false;
  try {
    stale = !!shown && JSON.stringify(captureCombine(d)) !== JSON.stringify(shown.q);
  } catch {
    stale = !!shown;
  }
  return (
    <>
      <div className="workflow-events-controls">
        <label>
          Saved queries
          <WorkflowEventSelect
            label="Saved queries"
            value={saved.selectedId}
            options={[
              { value: '', label: 'Unsaved query' },
              ...saved.queries.map((q) => ({ value: q.id, label: q.name })),
            ]}
            onChange={saved.select}
            disabled={saved.disabled}
          />
        </label>
        <label>
          Query name
          <input value={saved.name} onChange={(e) => saved.setName(e.target.value)} maxLength={100} />
        </label>
        <Button onClick={saved.save} isDisabled={saved.disabled}>
          {saved.selectedId ? 'Update query' : 'Save query'}
        </Button>
        {saved.selectedId && (
          <Button appearance="danger" onClick={saved.remove} isDisabled={saved.disabled}>
            Delete saved query
          </Button>
        )}
      </div>
      {saved.error && <p role="alert">{saved.error}</p>}
      {saved.saved && <p role="status">Saved queries updated.</p>}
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
          {(['from', 'to'] as const).map((k) => (
            <label key={k}>
              {k === 'from' ? 'From (local time)' : 'To (exclusive, local time)'}
              <input
                type="datetime-local"
                step="0.001"
                value={localTime(d[k])}
                onChange={(e) => modify({ [k]: e.target.value })}
              />
            </label>
          ))}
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
                options={resultOpts.map((f) => ({ value: f.name, label: f.label }))}
                searchable
                onChange={(v) => {
                  const r = JSON.parse(v);
                  modify({
                    columns: d.columns.map((col, j) =>
                      j === i
                        ? {
                            alias: r.alias,
                            key: JSON.stringify(r.field),
                            label: resultOpts.find((o) => o.name === v)!.label,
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
          typedOperators
          fields={resultOpts}
          query={d.conditions}
          onChange={(conditions) => modify({ conditions })}
          isRunResult={(name) =>
            resultOpts.some((f) => f.name === name && f.field.kind === 'metadata' && f.field.name === 'runResult')
          }
        />
      </WorkflowEventsSection>
      <div className="workflow-events-controls">
        <LoadingButton
          appearance="primary"
          isLoading={busy === 'query'}
          isDisabled={!editable}
          onClick={() => run(false)}
        >
          Run query
        </LoadingButton>
        <LoadingButton isLoading={busy === 'csv'} isDisabled={!editable} onClick={() => run(true)}>
          Download CSV
        </LoadingButton>
      </div>
      {error && <p role="alert">{error}</p>}
      {shown && (
        <div className="workflow-events-results">
          <p role="status">
            {shown.result.rows.length} combined rows · {shown.result.queriedAt}
            {stale ? ' · Query changed. Run again to update.' : ''}
          </p>
          {shown.result.invalidKeys.map(
            (n, i) =>
              n > 0 && (
                <p key={i}>
                  {shown.q.sources[i]!.label} excluded {n} events with missing or unusable match keys.
                </p>
              ),
          )}
          <table>
            <thead>
              <tr>
                <th>Matches</th>
                {shown.q.columns.map((c) => (
                  <th key={c.label}>{c.label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {shown.result.rows.slice(page * 50, page * 50 + 50).map((r, i) => (
                <tr key={i}>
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
                  {r.cells.map((cell, k) => {
                    const col = shown.q.columns[k]!,
                      idx = shown.q.sources.findIndex((s) => s.id === col.alias);
                    return <td key={k}>{cellContent(cell, col.field, r.counts[idx]!)}</td>;
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          <div className="workflow-events-controls">
            <Button isDisabled={!page} onClick={() => setPage(page - 1)}>
              Previous page
            </Button>
            <Button isDisabled={(page + 1) * 50 >= shown.result.rows.length} onClick={() => setPage(page + 1)}>
              Next page
            </Button>
          </div>
        </div>
      )}
    </>
  );
}
