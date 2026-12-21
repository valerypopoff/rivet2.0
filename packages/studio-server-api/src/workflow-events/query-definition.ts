import { z } from 'zod';
import { validateWorkflowEventString } from '@valerypopoff/rivet2-core';
import {
  isWorkflowEventRange,
  isWorkflowEventPathSegment,
  eventPeriodUnits,
  eventBucketUnits,
  eventComparisonInputs,
  eventMetadataType,
  eventOperatorInputs,
  scalarTypes,
  maxHistoryDays,
  eventLookbackStart,
  visitQueryComparisons,
  WORKFLOW_EVENT_METADATA_FIELDS,
  validRunResultCondition,
  type ConditionTree,
  type DistinctValueRule,
  type ValueComparison,
  type WorkflowEventQuery,
  type WorkflowEventFilter,
  type WorkflowEventRule,
} from '../../../studio-server-shared/workflow-events-types.js';

export class EventQueryError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export const portableString = (value: string) => {
  try {
    validateWorkflowEventString(value);
    return true;
  } catch {
    return false;
  }
};
const scalar = z.union([
  z.string().max(8192).refine(portableString),
  z
    .number()
    .finite()
    .refine((n) => !Number.isInteger(n) || Number.isSafeInteger(n)),
  z.boolean(),
]);
export const savedLookback = z
  .strictObject({ amount: z.number(), unit: z.enum(eventPeriodUnits) })
  .refine((last) => !!eventLookbackStart(last, Date.now()))
  .optional();

export const eventBucketSchema = z
  .strictObject({
    unit: z.enum(eventBucketUnits),
    timeZone: z
      .string()
      .max(100)
      .regex(/^[A-Za-z][A-Za-z0-9_+\-/]*$/)
      .refine((timeZone) => {
        try {
          new Intl.DateTimeFormat('en', { timeZone });
          return true;
        } catch {
          return false;
        }
      }),
  })
  .optional();

export const eventFieldSchema = z.union([
  z.strictObject({
    kind: z.literal('data'),
    path: z.array(z.string().refine(isWorkflowEventPathSegment)).min(1).max(8),
  }),
  z.strictObject({ kind: z.literal('metadata'), name: z.enum(WORKFLOW_EVENT_METADATA_FIELDS) }),
]);
export const typedFieldSchema = z.strictObject({ field: eventFieldSchema, type: z.enum(scalarTypes) });

const comparisonValue = z.union([scalar, z.array(scalar).min(1).max(100)]);
export const eventRuleSchema = z.strictObject({
  field: eventFieldSchema,
  operator: z.enum(Object.keys(eventOperatorInputs) as WorkflowEventRule['operator'][]),
  value: comparisonValue.optional(),
});

export function filterSchema<Rule>(rule: z.ZodType<Rule>): z.ZodType<ConditionTree<Rule>> {
  const tree: z.ZodType<ConditionTree<Rule>> = z.lazy(() =>
    z.union([rule, z.strictObject({ combinator: z.enum(['and', 'or']), rules: z.array(tree).min(1).max(32) })]),
  );
  return tree;
}
export const eventFilterSchema = filterSchema<WorkflowEventRule>(eventRuleSchema);
const valueConditionsSchema = filterSchema<DistinctValueRule>(
  z.union([
    z.strictObject({
      operator: z.enum(Object.keys(eventComparisonInputs) as ValueComparison['operator'][]),
      value: comparisonValue,
    }),
    z.strictObject({ kind: z.enum(['first', 'returning', 'previous', 'notPrevious']) }),
    z.strictObject({ kind: z.enum(['active', 'inactive']), days: z.number().int().min(1).max(maxHistoryDays) }),
  ]),
);

// Bound traversal before recursive schema validation. Combine shares one budget
// across all source filters and the final result filter.
export function filterBudget(complexityError: string, predicateError: string) {
  let nodes = 0,
    predicates = 0;
  return function check(item: unknown, depth = 0): void {
    if (++nodes > 80 || depth > 4) throw new EventQueryError(complexityError);
    if (item && typeof item === 'object' && 'rules' in item && Array.isArray(item.rules)) {
      for (const child of item.rules) check(child, depth + 1);
    } else if (++predicates > 32) throw new EventQueryError(predicateError);
  };
}

// Validate saved and executable conditions without building SQL or binding parameters.
export function eventOperand(op: WorkflowEventRule['operator'], value: WorkflowEventRule['value']) {
  const kind = eventOperatorInputs[op];
  if (kind === 'none') {
    if (value !== undefined) throw new EventQueryError('This operator has no value.');
    return { kind };
  }
  if (kind === 'list') {
    if (!Array.isArray(value) || !value.length || value.some((item) => typeof item !== typeof value[0]))
      throw new EventQueryError('Use a nonempty list of one value type.');
    return { kind, value };
  }
  if (value === undefined || Array.isArray(value)) throw new EventQueryError('This operator needs one scalar value.');
  if (kind === 'string') {
    if (typeof value !== 'string') throw new EventQueryError('Text matching requires a string.');
    return { kind, value };
  }
  if (kind === 'number' && typeof value !== 'number') throw new EventQueryError('Range comparisons require a number.');
  return { kind, value };
}

const schema = z.strictObject({
  timeBucket: eventBucketSchema,
  includeRunMetadata: z.boolean().optional(),
  outcomeView: z.string().max(3072).optional(),
  from: z.string().datetime({ offset: true }),
  to: z.string().datetime({ offset: true }),
  eventName: z.string().min(1).max(128).refine(portableString).optional(),
  filter: eventFilterSchema.optional(),
  mode: z.enum(['events', 'summary']),
  metric: z.enum(['count', 'distinct']).optional(),
  distinctField: eventFieldSchema.optional(),
  distinctHistory: valueConditionsSchema.optional(),
  groupBy: z.array(eventFieldSchema).max(2).optional(),
  limit: z.number().int().min(1).max(100).optional(),
  cursor: z.string().min(1).max(4096).optional(),
});

// A continuation adds a cursor (up to 4096 characters) and its JSON envelope.
export const nodeQueryRequestLimit = 69 * 1024;

export function nodeQuery(input: Record<string, unknown>) {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Buffer.byteLength(JSON.stringify(input)) > nodeQueryRequestLimit
  )
    throw new EventQueryError('Provide a workflow event query object of at most 64 KiB.');
  const { last, projectId, source, mode = 'events', ...query } = input;
  if (
    mode !== 'events' ||
    'metric' in query ||
    'groupBy' in query ||
    'distinctField' in query ||
    'distinctHistory' in query ||
    'outcomeView' in query
  )
    throw new EventQueryError('Query workflow events accepts raw Events queries only.');
  const validScope = (value: unknown): value is string | undefined =>
    value === undefined || (typeof value === 'string' && !!value.trim());
  if (!validScope(projectId) || !validScope(source))
    throw new EventQueryError('Use nonempty strings for source and projectId or omit them.');
  if (last !== undefined) {
    const period = savedLookback.safeParse(last);
    if (!period.success || !period.data || 'from' in query || 'to' in query || 'cursor' in query)
      throw new EventQueryError(
        'Use either last with a positive whole number of hours, days, weeks or months, or fixed from and to dates. A cursor requires fixed dates.',
      );
    const now = Date.now();
    query.from = eventLookbackStart(period.data, now)!.toISOString();
    query.to = new Date(now).toISOString();
  }
  const scoped = scopeEventQuery(parseEventQueryDefinition({ ...query, mode }), { source, projectId });
  // Check the fixed definition once scoped, independent of page size and cursor.
  if (Buffer.byteLength(JSON.stringify({ ...scoped, cursor: undefined, limit: undefined })) > 65536)
    throw new EventQueryError('Workflow event query exceeds 64 KiB.');
  return scoped;
}

/** Add the two scope controls without changing the meaning of an OR group. */
export function scopeEventQuery(query: WorkflowEventQuery, scope: { projectId?: string; source?: string }) {
  const controls: WorkflowEventFilter[] = [];
  for (const name of ['source', 'projectId'] as const)
    if (scope[name]) controls.push({ field: { kind: 'metadata', name }, operator: 'eq', value: scope[name] });
  if (!controls.length) return query;
  const { filter } = query;
  const rules = filter && 'rules' in filter && filter.combinator === 'and' ? filter.rules : filter ? [filter] : [];
  return { ...query, filter: { combinator: 'and' as const, rules: [...rules, ...controls] } };
}

/** Validate an executable or saved definition; dates filter rows, not retention policy. */
export function parseEventQueryDefinition(input: unknown): WorkflowEventQuery {
  if (input && typeof input === 'object') {
    if ('filter' in input && input.filter)
      filterBudget('Filter is too complex.', 'Use at most 32 filter conditions.')(input.filter);
    if ('distinctHistory' in input && input.distinctHistory)
      filterBudget('Value conditions are too complex.', 'Use at most 32 value conditions.')(input.distinctHistory);
  }
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    // Give actionable advice without reflecting filter values or raw validation details.
    const issue = parsed.error.issues[0]!;
    switch (issue.path[0]) {
      case 'from':
      case 'to':
        throw new EventQueryError(
          'Provide both from and to as ISO timestamps with a time zone, such as 2026-01-01T00:00:00Z.',
        );
      case 'timeBucket':
        throw new EventQueryError(
          'Check the timeBucket unit and timeZone. Use a time zone such as UTC or Asia/Tbilisi.',
        );
      case 'eventName':
        throw new EventQueryError('Use an eventName of 1 to 128 characters or omit it to match all events.');
      case 'distinctHistory':
        throw new EventQueryError(
          `Choose a valid distinct condition. Check the comparison value, remove empty groups and use 1–${maxHistoryDays} whole days for day ranges.`,
        );
      case 'filter':
        throw new EventQueryError(
          'Invalid filter. Check each field path, operator and value type. For groups, set combinator to "and" or "or" and provide at least one rule.',
        );
      case 'cursor':
        throw new EventQueryError('Invalid cursor. Use the unchanged Next query object or start a new query.');
      case 'includeRunMetadata':
        throw new EventQueryError('Set includeRunMetadata to true or false.');
    }
    if (issue.code === 'unrecognized_keys')
      throw new EventQueryError('Unknown query property. Check the names of the top-level query fields.');
    throw new EventQueryError('Invalid event query. Check its fields, operators and values.');
  }
  const q = parsed.data;
  checkEventRange(q);
  if (q.mode === 'summary' && q.metric === 'distinct' && !q.distinctField)
    throw new EventQueryError('Select a distinct field.');
  if (q.distinctHistory && (q.mode !== 'summary' || q.metric !== 'distinct'))
    throw new EventQueryError('Value conditions require a distinct count.');
  visitQueryComparisons(q, ({ field, operator, value }, distinct) => {
    eventOperand(operator, value);
    if (field.kind !== 'metadata' || value === undefined) return;
    const values = Array.isArray(value) ? value : [value];
    if (field.name === 'runDurationMs' && values.some((v) => typeof v !== 'number'))
      throw new EventQueryError('Run time conditions use numeric milliseconds.');
    if (field.name === 'runResult' && !validRunResultCondition(operator, values))
      throw new EventQueryError('Select a valid run result.');
    if (distinct && values.some((v) => typeof v !== eventMetadataType(field.name)))
      throw new EventQueryError('Choose a comparison value that matches the distinct field type.');
  });
  if (q.mode === 'summary' && q.cursor) throw new EventQueryError('Summary queries do not use event cursors.');
  return q;
}

export function checkEventRange(q: Pick<WorkflowEventQuery, 'from' | 'to'>): void {
  if (!isWorkflowEventRange(q.from, q.to))
    throw new EventQueryError('Choose a valid date range. The from timestamp must be earlier than to.');
}
