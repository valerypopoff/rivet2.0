import type { RuleGroupType } from 'react-querybuilder';
import type {
  CombineQuery,
  CombineSource,
  CombineField,
  CombineRef,
  CombineConditions,
  CombineSelector,
} from '../../studio-server-shared/workflow-events-combine';
import {
  decodeEventField,
  encodeEventField,
  workflowEventFields,
  rawEventColumnLabel,
  initialWorkflowEventRange,
  resolveEventPeriod,
  type EventPeriod,
  newWorkflowEventQueryId,
  restoreEventFilter,
  toTypedEventFilter,
} from './workflowEventsQuery';
export const group = (): RuleGroupType => ({ combinator: 'and', rules: [] });
type DraftSource = Omit<CombineSource, 'filter' | 'keys'> & { conditions: RuleGroupType; keys: string[] };
export type CombineDraft = EventPeriod & {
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
  const sources = [newSource(1), newSource(2)];
  return {
    ...initialWorkflowEventRange(),
    match: 'run',
    sources,
    columns: sources.map((s) => ({ alias: s.id, key: JSON.stringify({ kind: 'time' }), label: s.label + ' time' })),
    conditions: group(),
  };
};
export function sourceFields(s: DraftSource, extras = false) {
  const fields = workflowEventFields(s.fields);
  if (!extras) return fields;
  const time = { kind: 'time' } as const;
  const matches = { kind: 'matchCount' } as const;
  return [
    { field: time, type: 'string', name: JSON.stringify(time), label: rawEventColumnLabel('time') },
    { field: matches, type: 'number', name: JSON.stringify(matches), label: 'Match count' },
    ...fields,
  ];
}
export const refId = (alias: string, field: CombineField) => JSON.stringify({ alias, field });
export function resultFields(d: CombineDraft) {
  return d.sources.flatMap((s) =>
    sourceFields(s, true).map((f) => ({
      ...f,
      name: refId(s.id, f.field),
      // Conditions compare raw UTC values. Column headings travel with saved reports.
      label: s.label + ' · ' + f.label,
      heading: s.label + ' · ' + (f.field.kind === 'time' ? 'Time' : f.label),
    })),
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
  const range = resolveEventPeriod(d);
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
    ...range,
    ...(d.timeBucket && { timeBucket: d.timeBucket }),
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
    ...(q.timeBucket && { timeBucket: q.timeBucket }),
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
