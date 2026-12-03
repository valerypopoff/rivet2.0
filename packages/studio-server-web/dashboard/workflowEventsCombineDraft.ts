import type { RuleGroupType } from 'react-querybuilder';
import type {
  CombineQuery,
  CombineSource,
  CombineField,
  CombineRef,
  CombineConditions,
  CombineSelector,
} from '../../studio-server-shared/workflow-events-combine';
import { WORKFLOW_EVENT_METADATA_FIELDS } from '../../studio-server-shared/workflow-events-types';
import {
  decodeEventField,
  encodeEventField,
  initialWorkflowEventRange,
  newWorkflowEventQueryId,
  restoreEventFilter,
  toTypedEventFilter,
} from './workflowEventsQuery';
export const group = (): RuleGroupType => ({ combinator: 'and', rules: [] });
type DraftSource = Omit<CombineSource, 'filter' | 'keys'> & { conditions: RuleGroupType; keys: string[] };
export type CombineDraft = {
  from: string;
  to: string;
  match: 'run' | 'fields';
  sources: DraftSource[];
  columns: Array<{ alias: string; key: string; label: string }>;
  conditions: RuleGroupType;
};
const newSource = (n: number): DraftSource => ({
  id: 's' + newWorkflowEventQueryId(),
  label: 'Source ' + n,
  selector: { kind: 'event', eventName: '' },
  pick: 'latest',
  required: n === 1,
  keys: [''],
  fields: [],
  conditions: group(),
});
export function addCombineSource(d: CombineDraft): CombineDraft {
  if (d.sources.length >= 4) return d;
  const used = new Set(d.sources.map((s) => s.label.trim().toLowerCase()));
  let n = 2;
  while (used.has('source ' + n)) n++;
  return { ...d, sources: [...d.sources, { ...newSource(n), keys: d.sources[0]!.keys.map(() => '') }] };
}
export const newCombineDraft = (): CombineDraft => {
  const range = initialWorkflowEventRange(),
    sources = [newSource(1), newSource(2)];
  return {
    from: new Date(range.from).toISOString(),
    to: new Date(range.to).toISOString(),
    match: 'run',
    sources,
    columns: sources.map((s) => ({ alias: s.id, key: JSON.stringify({ kind: 'time' }), label: s.label + ' time' })),
    conditions: group(),
  };
};
const label = (f: CombineField) =>
  f.kind === 'matchCount'
    ? 'Match count'
    : f.kind === 'time'
      ? 'Time (UTC)'
      : f.kind === 'data'
        ? f.path.join(' › ')
        : f.kind === 'metadata'
          ? ({ runResult: 'Run result', runDurationMs: 'Run time (ms)' } as Record<string, string>)[f.name] ?? f.name
          : '';
export function sourceFields(s: DraftSource, extras = false) {
  const list: Array<{ field: CombineField; type: string }> = [
    ...WORKFLOW_EVENT_METADATA_FIELDS.map((name) => ({
      field: { kind: 'metadata' as const, name },
      type: name === 'runDurationMs' ? 'number' : 'string',
    })),
    ...s.fields,
  ];
  if (extras)
    list.unshift({ field: { kind: 'time' }, type: 'string' }, { field: { kind: 'matchCount' }, type: 'number' });
  return list.map(({ field, type }) => ({ field, type, name: JSON.stringify(field), label: label(field) }));
}
export const refId = (alias: string, field: CombineField) => JSON.stringify({ alias, field });
export function resultFields(d: CombineDraft) {
  return d.sources.flatMap((s) =>
    sourceFields(s, true).map((f) => ({ ...f, name: refId(s.id, f.field), label: s.label + ' · ' + f.label })),
  );
}
const selectorOK = (s: CombineSelector) =>
  s.kind === 'event' ? s.eventName.trim() : s.projectId && s.graphId && s.nodeId;
export function captureCombine(d: CombineDraft): CombineQuery {
  const names = d.sources.map((s) => s.label.trim().toLowerCase()),
    headings = d.columns.map((c) => c.label.trim().toLowerCase());
  if (names.includes('') || new Set(names).size !== names.length) throw new Error('Give each source a unique name.');
  if (!headings.length || headings.includes('') || new Set(headings).size !== headings.length)
    throw new Error('Choose columns with unique headings.');
  if (!(Date.parse(d.from) < Date.parse(d.to))) throw new Error('Choose a valid time range.');
  const options = resultFields(d),
    byRef = new Map(options.map((o) => [o.name, o]));
  const lookup = (name: string) => {
    if (!byRef.has(name)) throw new Error('Choose a current source and field, or remove the unfinished rule.');
    return JSON.parse(name) as CombineRef;
  };
  const result = toTypedEventFilter(d.conditions, new Map(options.map((o) => [o.name, o.type])), lookup);
  if (d.sources.filter((s) => s.pick === 'all').length > 1) throw Error('Expand at most one source.');
  const keyCount = d.sources[0]?.keys.length ?? 0;
  if (
    d.match === 'fields' &&
    (keyCount < 1 ||
      keyCount > 3 ||
      d.sources.some((s) => s.keys.length !== keyCount || new Set(s.keys).size !== keyCount))
  )
    throw Error('Choose the same number of distinct match keys for every source.');
  const sources = d.sources.map(({ conditions, keys, ...s }) => {
    if (!selectorOK(s.selector))
      throw new Error('Choose the event name or project, graph and node IDs for ' + s.label + '.');
    const types = new Map(sourceFields({ ...s, keys, conditions }).map((o) => [o.name, o.type]));
    const selected = (name: string) => {
      if (!types.has(name)) throw new Error('Choose a current field for ' + s.label + '.');
      return decodeEventField(name);
    };
    const filter = toTypedEventFilter(conditions, types, selected);
    return { ...s, keys: d.match === 'run' ? [] : keys.map(selected), ...(filter ? { filter } : {}) };
  });
  return {
    mode: 'combine',
    from: d.from,
    to: d.to,
    match: d.match,
    sources,
    columns: d.columns.map((c) => ({
      ...lookup(refId(c.alias, JSON.parse(c.key || 'null') as CombineField)),
      label: c.label.trim(),
    })),
    ...(result ? { filter: result } : {}),
  };
}
function restore<F>(t: CombineConditions<F> | undefined, encode: (f: F) => string) {
  if (!t) return group();
  const r = restoreEventFilter(t, encode);
  return 'rules' in r ? (r as RuleGroupType) : ({ combinator: 'and', rules: [r] } as RuleGroupType);
}
export function restoreCombine(q: CombineQuery): CombineDraft {
  if (q?.mode !== 'combine' || q.sources.length < 2 || q.sources.length > 4 || q.columns.length > 32)
    throw new Error('Invalid saved Combine query.');
  const d = {
    from: q.from,
    to: q.to,
    match: q.match,
    sources: q.sources.map(({ keys, filter, ...s }) => ({
      ...s,
      keys: keys.length ? keys.map(encodeEventField) : [''],
      conditions: restore(filter, encodeEventField),
    })),
    columns: q.columns.map((c) => ({ alias: c.alias, key: JSON.stringify(c.field), label: c.label })),
    conditions: restore(q.filter, (r) => refId(r.alias, r.field)),
  };
  captureCombine(d);
  return d;
}
