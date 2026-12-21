import { z } from 'zod';
import type {
  CombineField,
  CombineQuery,
  CombineRef,
  CombineSelector,
  CombineSource,
} from '@valerypopoff/rivet-studio-server-shared/workflow-events-combine.js';
import {
  visitEventRules,
  eventMetadataType,
  validRunResultCondition,
  maxCustomFields,
  type WorkflowEventRule,
  type ScalarType,
} from '../../../studio-server-shared/workflow-events-types.js';
import {
  checkEventRange,
  eventBucketSchema,
  eventFieldSchema,
  eventRuleSchema,
  EventQueryError,
  portableString,
  eventFilterSchema,
  eventOperand,
  filterSchema,
  filterBudget,
  typedFieldSchema,
} from './query-definition.js';

const text = (length: number) => z.string().min(1).max(length).refine(portableString);
const id = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,39}$/);
const label = z.string().trim().min(1).max(100).refine(portableString);
const combineSelector = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('event'), eventName: text(128) }),
  z.strictObject({ kind: z.literal('node'), projectId: text(256), graphId: text(256), nodeId: text(256) }),
]);
export const scopeColumn = (s: CombineSelector) =>
  s.kind === 'event' ? (['event_name', s.eventName] as const) : (['project_id', s.projectId] as const);
const ref = z.strictObject({
  alias: id,
  field: z.union([eventFieldSchema, z.strictObject({ kind: z.enum(['time', 'matchCount']) })]),
});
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
  filter: eventFilterSchema.optional(),
  fields: z.array(typedFieldSchema).max(maxCustomFields),
});
const schema = z.strictObject({
  mode: z.literal('combine'),
  timeBucket: eventBucketSchema,
  from: date,
  to: date,
  match: z.enum(['run', 'fields']),
  sources: z.array(source).min(2).max(4),
  columns: z.array(ref.extend({ label })).min(1).max(32),
  filter: filterSchema<WorkflowEventRule<CombineRef>>(eventRuleSchema.extend({ field: ref })).optional(),
});
const fail = (s: string): never => {
  throw new EventQueryError(s);
};

// Keep explicit field types first, then infer from values before registering
// paths used only by match keys, presence checks or projected columns.
function completeSourceFields(source: CombineSource, query: CombineQuery) {
  const types = new Map(source.fields.map(({ field, type }) => [JSON.stringify(field), type]));
  if (types.size !== source.fields.length || source.fields.some(({ field }) => field.kind !== 'data'))
    fail('Use distinct custom data fields.');

  function add(field: CombineField, type: ScalarType = 'string') {
    if (field.kind !== 'data') return;
    const key = JSON.stringify(field);
    if (types.has(key)) return;
    types.set(key, type);
    source.fields.push({ field, type });
  }

  const referenced: CombineField[] = [];
  function infer(field: CombineField, value: WorkflowEventRule['value']) {
    referenced.push(field);
    const sample = Array.isArray(value) ? value[0] : value;
    if (sample !== undefined) add(field, typeof sample as ScalarType);
  }
  visitEventRules(source.filter, (r) => infer(r.field, r.value));
  visitEventRules(query.filter, (r) => {
    if (r.field.alias === source.id) infer(r.field.field, r.value);
  });
  for (const key of source.keys) add(key);
  for (const field of referenced) add(field);
  for (const column of query.columns) if (column.alias === source.id) add(column.field);
  if (source.fields.length > maxCustomFields) fail(`Use at most ${maxCustomFields} custom fields per source.`);
  return types;
}

export function parseCombine(input: unknown): CombineQuery {
  const checkFilter = filterBudget(
    'Combine conditions are too complex.',
    'Use at most 32 conditions across all sources and results.',
  );
  if (input && typeof input === 'object') {
    if ('filter' in input) checkFilter(input.filter);
    if ('sources' in input && Array.isArray(input.sources)) {
      if (input.sources.length > 4) fail('Choose two to four sources.');
      for (const s of input.sources) if (s && typeof s === 'object' && 'filter' in s) checkFilter(s.filter);
    }
  }
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new EventQueryError('Complete the sources, match keys, columns and conditions.');
  const q: CombineQuery = parsed.data;
  checkEventRange(q);
  const unique = (items: string[]) => new Set(items).size === items.length;
  const sourceIds = new Set(q.sources.map((s) => s.id));
  if (
    sourceIds.size !== q.sources.length ||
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
  const ensure = (ref: CombineRef) => {
    if (!sourceIds.has(ref.alias)) fail('Choose an existing source.');
  };
  q.columns.forEach(ensure);
  const fieldTypes = new Map(q.sources.map((s) => [s.id, completeSourceFields(s, q)]));
  if (Buffer.byteLength(JSON.stringify(q)) > 65536) fail('Combine query exceeds 64 KiB.');
  function check(f: CombineField, rule: Omit<WorkflowEventRule, 'field'>, alias: string) {
    eventOperand(rule.operator, rule.value);
    if (rule.value === undefined) return;
    const values = Array.isArray(rule.value) ? rule.value : [rule.value];
    const type =
      f.kind === 'metadata'
        ? eventMetadataType(f.name)
        : f.kind === 'matchCount'
          ? 'number'
          : f.kind === 'time'
            ? 'string'
            : fieldTypes.get(alias)?.get(JSON.stringify(f));
    if (type && values.some((v) => typeof v !== type)) fail('A condition has an incompatible value type.');
    if (f.kind === 'metadata' && f.name === 'runResult' && !validRunResultCondition(rule.operator, values))
      fail('Choose a valid run result.');
  }
  for (const s of q.sources) {
    visitEventRules(s.filter, (r) => check(r.field, r, s.id));
  }
  visitEventRules(q.filter, (r) => {
    ensure(r.field);
    check(r.field.field, r, r.field.alias);
  });
  return q;
}
