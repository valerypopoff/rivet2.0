import { z } from 'zod';
import type {
  CombineConditions,
  CombineField,
  CombineQuery,
  CombineRef,
  CombineSelector,
} from '@valerypopoff/rivet-studio-server-shared/workflow-events-combine.js';
import type {
  WorkflowEventField,
  WorkflowEventRule,
} from '@valerypopoff/rivet-studio-server-shared/workflow-events-types.js';
import { eventFieldSchema, eventRuleSchema, EventQueryError, portableString, sqlEventComparison } from './query.js';

const text = (length: number) => z.string().min(1).max(length).refine(portableString);
const id = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,39}$/);
const label = z.string().trim().min(1).max(100).refine(portableString);
export const combineSelector = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('event'), eventName: text(128) }),
  z.strictObject({ kind: z.literal('node'), projectId: text(256), graphId: text(256), nodeId: text(256) }),
]);
export const scopeColumn = (s: CombineSelector) =>
  s.kind === 'event' ? (['event_name', s.eventName] as const) : (['project_id', s.projectId] as const);
const ref = z.strictObject({
  alias: id,
  field: z.union([eventFieldSchema, z.strictObject({ kind: z.enum(['time', 'matchCount']) })]),
});
function filters<F>(rule: z.ZodType<Omit<WorkflowEventRule, 'field'> & { field: F }>): z.ZodType<CombineConditions<F>> {
  const tree: z.ZodType<CombineConditions<F>> = z.lazy(() =>
    z.union([rule, z.strictObject({ combinator: z.enum(['and', 'or']), rules: z.array(tree).min(1).max(32) })]),
  );
  return tree;
}
const date = z.string().datetime({ offset: true });
export const scopeSchema = z.strictObject({
  mode: z.literal('combine'),
  selector: combineSelector,
  from: date,
  to: date,
});
const source = z.strictObject({
  id,
  label,
  selector: combineSelector,
  pick: z.enum(['first', 'latest', 'all']),
  required: z.boolean(),
  keys: z.array(eventFieldSchema).max(3),
  filter: filters<WorkflowEventField>(eventRuleSchema).optional(),
  fields: z.array(z.strictObject({ field: eventFieldSchema, type: z.enum(['string', 'number', 'boolean']) })).max(256),
});
const schema = z.strictObject({
  mode: z.literal('combine'),
  from: date,
  to: date,
  match: z.enum(['run', 'fields']),
  sources: z.array(source).min(2).max(4),
  columns: z.array(ref.extend({ label })).min(1).max(32),
  filter: filters<CombineRef>(eventRuleSchema.extend({ field: ref })).optional(),
});
const fail = (s: string): never => {
  throw new EventQueryError(s);
};
export function checkCombineRange(q: { from: string; to: string }, days?: number) {
  const start = Date.parse(q.from),
    end = Date.parse(q.to),
    now = Date.now();
  if (!(start < end)) fail('Choose a valid date range.');
  if (days !== undefined && (start < now - days * 86400000 || end > now + 86400000))
    fail('Choose a valid range within event retention.');
}
export function visitRules<F>(
  tree: CombineConditions<F> | undefined,
  visit: (rule: Omit<WorkflowEventRule, 'field'> & { field: F }) => void,
) {
  if (!tree) return;
  if ('rules' in tree) tree.rules.forEach((child) => visitRules(child, visit));
  else visit(tree);
}
export function parseCombine(input: unknown, days?: number): CombineQuery {
  let nodes = 0,
    leaves = 0;
  const walk = (item: unknown, depth: number) => {
    if (++nodes > 80 || depth > 4) fail('Combine conditions are too complex.');
    if (item && typeof item === 'object' && 'rules' in item && Array.isArray(item.rules))
      for (const child of item.rules) walk(child, depth + 1);
    else if (++leaves > 32) fail('Use at most 32 conditions across all sources and results.');
  };
  if (input && typeof input === 'object') {
    if ('filter' in input) walk(input.filter, 0);
    if ('sources' in input && Array.isArray(input.sources)) {
      if (input.sources.length > 4) fail('Choose two to four sources.');
      for (const s of input.sources) if (s && typeof s === 'object' && 'filter' in s) walk(s.filter, 0);
    }
  }
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new EventQueryError('Complete the sources, match keys, columns and conditions.');
  const q: CombineQuery = parsed.data;
  checkCombineRange(q, days);
  const unique = (items: string[]) => new Set(items).size === items.length;
  if (
    !unique(q.sources.map((s) => s.id)) ||
    !unique(q.sources.map((s) => s.label.toLowerCase())) ||
    !unique(q.columns.map((c) => c.label.toLowerCase()))
  )
    fail('Use unique source names, identifiers and column headings.');
  if (!q.sources[0]!.required || q.sources.filter((s) => s.pick === 'all').length > 1)
    fail('Keep the base source required. Expand at most one source.');
  const keyCount = q.sources[0]!.keys.length;
  if (
    (q.match === 'run' ? keyCount !== 0 : keyCount === 0) ||
    q.sources.some((s) => s.keys.length !== keyCount || !unique(s.keys.map((k) => JSON.stringify(k))))
  )
    fail('Map one to three distinct fields per source, or choose Same workflow run.');
  const byId = new Map(q.sources.map((s) => [s.id, s]));
  const ensure = (r: CombineRef) => byId.get(r.alias) ?? fail('Choose an existing source.');
  q.columns.forEach(ensure);
  // HTTP callers can supply a payload path directly. Canonical saved definitions
  // also carry the field and its comparison type so the builder can reopen them.
  for (const s of q.sources) {
    const known = new Map(s.fields.map((entry) => [JSON.stringify(entry.field), entry]));
    if (known.size !== s.fields.length || s.fields.some((x) => x.field.kind !== 'data'))
      fail('Use distinct custom data fields.');
    const add = (f: CombineField, type?: 'number' | 'boolean' | 'string') => {
      if (f.kind !== 'data') return;
      const k = JSON.stringify(f);
      if (!known.has(k)) {
        const entry = { field: f, type: type ?? ('string' as const) };
        known.set(k, entry);
        s.fields.push(entry);
      }
    };
    const infer = (f: CombineField, v: unknown) => {
      const val = Array.isArray(v) ? v[0] : v;
      if (['number', 'boolean', 'string'].includes(typeof val)) add(f, typeof val as 'number' | 'boolean' | 'string');
    };
    visitRules(s.filter, (r) => infer(r.field, r.value));
    visitRules(q.filter, (r) => {
      if (r.field.alias === s.id) infer(r.field.field, r.value);
    });
    for (const f of s.keys) add(f);
    visitRules(s.filter, (r) => add(r.field));
    visitRules(q.filter, (r) => {
      if (r.field.alias === s.id) add(r.field.field);
    });
    for (const c of q.columns) if (c.alias === s.id) add(c.field);
    if (s.fields.length > 256) fail('Use at most 256 custom fields per source.');
  }
  if (Buffer.byteLength(JSON.stringify(q)) > 65536) fail('Combine query exceeds 64 KiB.');
  function check(f: CombineField, rule: Omit<WorkflowEventRule, 'field'>, alias: string) {
    sqlEventComparison('value', rule.operator, rule.value, () => '$1');
    if (rule.value === undefined) return;
    const values = Array.isArray(rule.value) ? rule.value : [rule.value];
    const declared = byId.get(alias)?.fields.find((item) => JSON.stringify(item.field) === JSON.stringify(f))?.type;
    const type =
      f.kind === 'matchCount' || (f.kind === 'metadata' && f.name === 'runDurationMs')
        ? 'number'
        : f.kind === 'time' || f.kind === 'metadata'
          ? 'string'
          : declared;
    if (type && values.some((v) => typeof v !== type)) fail('A condition has an incompatible value type.');
    if (
      f.kind === 'metadata' &&
      f.name === 'runResult' &&
      (!['eq', 'neq', 'in', 'notIn'].includes(rule.operator) ||
        values.some((v) => !['successful', 'failed', 'no-final-result'].includes(String(v))))
    )
      fail('Choose a valid run result.');
  }
  for (const s of q.sources) {
    visitRules(s.filter, (r) => check(r.field, r, s.id));
  }
  visitRules(q.filter, (r) => {
    ensure(r.field);
    check(r.field.field, r, r.field.alias);
  });
  return q;
}
