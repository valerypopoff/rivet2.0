import { z } from 'zod';
import type { CombineConditions } from '@valerypopoff/rivet-studio-server-shared/workflow-events-combine.js';
import { validateWorkflowEventString } from '@valerypopoff/rivet2-core';
import {
  outcomeFilter,
  needsOutcomeView,
  isWorkflowEventRange,
  isWorkflowEventPathSegment,
  eventPeriodUnits,
  eventBucketUnits,
  type EventTimeBucket,
  eventLookbackStart,
  WORKFLOW_EVENT_METADATA_FIELDS,
  type WorkflowEventField,
  type WorkflowEventQuery,
  type WorkflowEventFilter,
  type WorkflowEventRule,
} from '../../../studio-server-shared/workflow-events-types.js';
import { eventQueryFingerprint } from './outcome-view.js';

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
export const eventRuleSchema = z.strictObject({
  field: eventFieldSchema,
  operator: z.enum([
    'eq',
    'neq',
    'in',
    'notIn',
    'gt',
    'gte',
    'lt',
    'lte',
    'contains',
    'startsWith',
    'endsWith',
    'missing',
    'exists',
    'isNull',
    'notNull',
  ]),
  value: z.union([scalar, z.array(scalar).min(1).max(100)]).optional(),
});
const filter: z.ZodType<WorkflowEventFilter> = z.lazy(() =>
  z.union([
    eventRuleSchema,
    z.strictObject({ combinator: z.enum(['and', 'or']), rules: z.array(filter).min(1).max(32) }),
  ]),
);
const schema = z.strictObject({
  timeBucket: eventBucketSchema,
  includeRunMetadata: z.boolean().optional(),
  outcomeView: z.string().max(3072).optional(),
  from: z.string().datetime({ offset: true }),
  to: z.string().datetime({ offset: true }),
  eventName: z.string().min(1).max(128).refine(portableString).optional(),
  filter: filter.optional(),
  mode: z.enum(['events', 'summary']),
  metric: z.enum(['count', 'distinct']).optional(),
  distinctField: eventFieldSchema.optional(),
  groupBy: z.array(eventFieldSchema).max(2).optional(),
  limit: z.number().int().min(1).max(100).optional(),
  cursor: z.string().max(4096).optional(),
});
export class EventQueryError extends Error {
  readonly status = 400;
}
export const utcTimeSql = (column: string) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
export const eventTimeSql = utcTimeSql('recorded_at');

// Keep the native timestamp through grouping, joins and ordering. Only format returned rows.
export function eventBucketSql(bucket: EventTimeBucket | undefined, param: (value: unknown) => string) {
  if (!bucket) return;
  const unit = param(bucket.unit);
  const zone = param(bucket.timeZone);
  const start = (instant: string) => {
    const floor = `date_trunc(${unit},${instant},${zone})`;
    if (bucket.unit !== 'hour') return floor;
    // PostgreSQL keeps the instant's UTC offset when truncating an hour. If the
    // offset changed partway through it, the nominal start uses the old offset.
    // Only in that short hour, find its first minute on the new clock.
    const local = `(${instant} AT TIME ZONE ${zone})`;
    return `CASE WHEN (${floor} AT TIME ZONE ${zone}) = date_trunc('hour',${local}) THEN ${floor}
      ELSE (SELECT min(m) FROM generate_series(${floor},${instant},interval '1 minute') m
        WHERE (m AT TIME ZONE ${zone}) + (${instant} - m) = ${local}) END`;
  };
  return {
    start,
    // Generate only ungrouped count rows. Keep the set-returning function in the
    // SELECT list so LIMIT stops even a centuries-long minute series early.
    series(from: string, to: string) {
      // The last included instant can be in the first occurrence of a repeated
      // midnight. Compare local dates before converting them back to instants.
      const end = `(${to} - interval '1 microsecond')`;
      const clock = bucket.unit === 'hour' || bucket.unit === 'minute';
      const first = clock ? start(from) : `date_trunc(${unit},${from} AT TIME ZONE ${zone})`;
      const last = clock ? end : `${end} AT TIME ZONE ${zone}`;
      // Sample quarter hours to catch short hours and realign after offset
      // changes. Use the same key as the event rows, including repeated hours.
      const hourly = bucket.unit === 'hour';
      const step = param(hourly ? '15 minutes' : '1 ' + bucket.unit);
      const instant = hourly ? start('tick') : clock ? 'tick' : `tick AT TIME ZONE ${zone}`;
      // A skipped civil date (e.g. Apia in 2011) can consume one probe
      // before DISTINCT. Always leave room to detect a 501st result.
      const limit = hourly ? 4 * 501 : bucket.unit === 'day' ? 502 : 501;
      return `SELECT DISTINCT ${instant} AS period_start FROM (
        SELECT generate_series(${first},${last},${step}::interval) AS tick LIMIT ${limit}
      ) AS calendar WHERE ${from} < ${to}`;
    },
  };
}
export const eventMetadataColumns: Readonly<Record<string, string | undefined>> = {
  eventName: 'event_name',
  source: 'source',
  projectId: 'project_id',
  rootProjectId: 'root_project_id',
  operationId: 'operation_id',
};

/** Validate an executable or saved definition; dates filter rows, not retention policy. */
export function parseEventQueryDefinition(input: unknown): WorkflowEventQuery {
  // Bound tree traversal before recursive schema validation.
  let count = 0,
    predicates = 0;
  const walk = (v: unknown, depth: number): void => {
    if (++count > 80 || depth > 4) throw new EventQueryError('Filter is too complex.');
    if (v && typeof v === 'object' && 'rules' in v && Array.isArray(v.rules))
      for (const r of v.rules) walk(r, depth + 1);
    else if (++predicates > 32) throw new EventQueryError('Use at most 32 filter conditions.');
  };
  if (input && typeof input === 'object' && 'filter' in input && input.filter) walk(input.filter, 0);
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new EventQueryError('Invalid event query. Check its fields, operators and values.');
  const q = parsed.data;
  const checkRunFields = (item: WorkflowEventFilter): void => {
    if ('rules' in item) {
      item.rules.forEach(checkRunFields);
      return;
    }
    if (
      item.field.kind !== 'metadata' ||
      !['runResult', 'runDurationMs'].includes(item.field.name) ||
      item.value === undefined
    )
      return;
    const values = Array.isArray(item.value) ? item.value : [item.value];
    if (item.field.name === 'runDurationMs' && values.some((value) => typeof value !== 'number'))
      throw new EventQueryError('Run time conditions use numeric milliseconds.');
    if (
      item.field.name === 'runResult' &&
      (!['eq', 'neq', 'in', 'notIn'].includes(item.operator) ||
        values.some((value) => !['successful', 'failed', 'no-final-result'].includes(String(value))))
    )
      throw new EventQueryError('Select a valid run result.');
  };
  if (q.filter) checkRunFields(q.filter);
  checkEventRange(q);
  if (q.mode === 'summary' && q.metric === 'distinct' && !q.distinctField)
    throw new EventQueryError('Select a distinct field.');
  if (q.mode === 'summary' && q.cursor) throw new EventQueryError('Summary queries do not use event cursors.');
  return q;
}

export function checkEventRange(q: Pick<WorkflowEventQuery, 'from' | 'to'>): void {
  if (!isWorkflowEventRange(q.from, q.to)) throw new EventQueryError('Choose a valid date range.');
}

export function sqlEventField(f: WorkflowEventField, param: (value: unknown) => string, alias = ''): string {
  const c = (name: string) => (alias ? alias + '.' + name : name);
  return f.kind === 'data'
    ? `(${c('payload')} #> ${param(f.path)}::text[])`
    : f.name === 'runResult'
      ? `COALESCE(to_jsonb(${c('__run_result')}),'null'::jsonb)`
      : f.name === 'runDurationMs'
        ? `COALESCE(to_jsonb(${c('__run_duration')}),'null'::jsonb)`
        : eventMetadataColumns[f.name]
          ? `to_jsonb(${c(eventMetadataColumns[f.name]!)})`
          : `(${c('metadata')} -> ${param(f.name)})`;
}
export function sqlEventComparison(
  x: string,
  op: WorkflowEventRule['operator'],
  v: WorkflowEventRule['value'],
  param: (value: unknown) => string,
): string {
  if (['missing', 'exists', 'isNull', 'notNull'].includes(op)) {
    if (v !== undefined) throw new EventQueryError('This operator has no value.');
    return op === 'missing'
      ? `${x} IS NULL`
      : op === 'exists'
        ? `${x} IS NOT NULL`
        : op === 'isNull'
          ? `${x} = 'null'::jsonb`
          : `(${x} IS NOT NULL AND ${x} <> 'null'::jsonb)`;
  }
  if (op === 'in' || op === 'notIn') {
    if (!Array.isArray(v) || !v.length || v.some((item) => typeof item !== typeof v[0]))
      throw new EventQueryError('Use a nonempty list of one value type.');
    return `(jsonb_typeof(${x}) = ${param(typeof v[0])} AND ${x} ${op === 'in' ? 'IN' : 'NOT IN'} (${v.map((item) => `${param(JSON.stringify(item))}::jsonb`).join(',')}))`;
  }
  if (v === undefined || Array.isArray(v)) throw new EventQueryError('This operator needs one scalar value.');
  if (['contains', 'startsWith', 'endsWith'].includes(op)) {
    if (typeof v !== 'string') throw new EventQueryError('Text matching requires a string.');
    const escaped = v.replace(/[\\%_]/g, '\\$&');
    const pattern = `${op === 'startsWith' ? '' : '%'}${escaped}${op === 'endsWith' ? '' : '%'}`;
    return `(jsonb_typeof(${x}) = 'string' AND (${x} #>> '{}') LIKE ${param(pattern)} ESCAPE '\\')`;
  }
  if (['gt', 'gte', 'lt', 'lte'].includes(op)) {
    if (typeof v !== 'number') throw new EventQueryError('Range comparisons require a number.');
    const operators = { gt: '>', gte: '>=', lt: '<', lte: '<=' };
    return `(CASE WHEN jsonb_typeof(${x}) = 'number' THEN (${x} #>> '{}')::numeric END ${operators[op as keyof typeof operators]} ${param(v)})`;
  }
  return `(jsonb_typeof(${x}) = ${param(typeof v)} AND ${x} ${op === 'eq' ? '=' : '<>'} ${param(JSON.stringify(v))}::jsonb)`;
}
export function sqlFilter<F>(
  f: CombineConditions<F>,
  field: (f: F) => string,
  param: (value: unknown) => string,
): string {
  if ('rules' in f)
    return (
      '(' + f.rules.map((child) => sqlFilter(child, field, param)).join(f.combinator === 'and' ? ' AND ' : ' OR ') + ')'
    );
  return sqlEventComparison(field(f.field), f.operator, f.value, param);
}

export function compileEventQuery(q: WorkflowEventQuery, outcomeSnapshot?: { snapshot: string; epoch: string }) {
  const values: unknown[] = [];
  const param = (v: unknown) => {
    values.push(v);
    return `$${values.length}`;
  };
  const field = (f: WorkflowEventField) => sqlEventField(f, param);
  const condition = (f: WorkflowEventFilter) => sqlFilter(f, field, param);
  const from = `${param(q.from)}::timestamptz`,
    to = `${param(q.to)}::timestamptz`;
  const filters = [`recorded_at >= ${from}`, `recorded_at < ${to}`];
  const time = eventBucketSql(q.timeBucket, param);
  if (q.eventName) filters.push(`event_name = ${param(q.eventName)}`);
  if (q.filter) filters.push(condition(q.filter));
  const fingerprint = eventQueryFingerprint(q);
  const outcomeJoin = (source: string) => {
    if (!outcomeSnapshot) throw new EventQueryError('Missing outcome view. Run the query again.');
    return `(SELECT events.*, outcome.result AS __run_result, outcome.duration_ms AS __run_duration
      FROM ${source} events LEFT JOIN workflow_event_run_results outcome
      ON outcome.source=events.source AND outcome.root_project_id=events.root_project_id
      AND outcome.root_run_id=events.metadata->>'rootRunId'
      AND (outcome.transaction_epoch <> ${param(outcomeSnapshot.epoch)}::timestamptz
        OR pg_visible_in_snapshot(outcome.created_xid,${param(outcomeSnapshot.snapshot)}::pg_snapshot))) event_rows`;
  };
  const withOutcomes = needsOutcomeView(q);
  if (q.mode === 'events') {
    if (q.cursor) {
      const cursorSchema = z.strictObject({
        outcomeView: z.string().max(3072).optional(),
        hash: z.literal(fingerprint),
        time: z
          .string()
          .regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/)
          .refine((s) => Number.isFinite(Date.parse(s))),
        id: z.string().uuid(),
      });
      let cursor: z.infer<typeof cursorSchema>;
      try {
        cursor = cursorSchema.parse(JSON.parse(Buffer.from(q.cursor, 'base64url').toString()));
      } catch {
        throw new EventQueryError('Invalid or mismatched event cursor.');
      }
      filters.push(`(recorded_at,event_id) < (${param(cursor.time)}::timestamptz,${param(cursor.id)}::uuid)`);
    }
    const limit = param((q.limit ?? 50) + 1);
    const selected = `SELECT * FROM workflow_events WHERE ${filters.join(' AND ')} ORDER BY recorded_at DESC,event_id DESC LIMIT ${limit}`;
    const metadata = withOutcomes
      ? `metadata || jsonb_build_object('runResult',__run_result,'runDurationMs',__run_duration)`
      : 'metadata';
    const period = time ? `${utcTimeSql(time.start('recorded_at'))} AS "bucketStart",` : '';
    const projection = `${period} event_id AS "eventId", ${eventTimeSql} AS "recordedAt", event_name AS "eventName", source, project_id AS "projectId", operation_id AS "operationId", ${metadata} AS metadata, payload AS data`;
    if (withOutcomes && !outcomeFilter(q.filter)) {
      const source = outcomeJoin('selected');
      return {
        values,
        fingerprint,
        text: `WITH selected AS MATERIALIZED (${selected}) SELECT ${projection} FROM ${source} ORDER BY recorded_at DESC,event_id DESC`,
      };
    }
    const source = withOutcomes ? outcomeJoin('workflow_events') : 'workflow_events';
    return {
      values,
      fingerprint,
      text: `SELECT ${projection} FROM ${source} WHERE ${filters.join(' AND ')} ORDER BY recorded_at DESC,event_id DESC LIMIT ${limit}`,
    };
  }
  const groupFields = (q.groupBy ?? []).map(field);
  // Aggregate native scalar keys. Build display objects only for the final
  // groups, rather than constructing and sorting one object per event.
  const groups = groupFields.map(
    (x, i) => `CASE WHEN jsonb_typeof(${x}) IN ('string','number','boolean','null') THEN ${x} ELSE NULL END AS g${i}`,
  );
  const distinct = q.metric === 'distinct' ? field(q.distinctField!) : null;
  const fieldAliases = groups.map((_, i) => `g${i}`);
  const aliases = time ? ['period_start', ...fieldAliases] : fieldAliases;
  if (time) groups.unshift(`${time.start('recorded_at')} AS period_start`);
  const invalidGroup =
    groupFields.map((x) => `COALESCE(jsonb_typeof(${x}) IN ('array','object'),FALSE)`).join(' OR ') || 'FALSE';
  const usable = `NOT invalid_group${distinct ? ' AND d IS NOT NULL' : ''}`;
  const metric = `COUNT(*) FILTER (WHERE ${usable})`;
  const d = distinct
    ? `CASE WHEN jsonb_typeof(${distinct}) IN ('string','number','boolean') THEN ${distinct} ELSE NULL END`
    : 'NULL::jsonb';
  const source = withOutcomes ? outcomeJoin('workflow_events') : 'workflow_events';
  const base = `SELECT ${groups.length ? `${groups.join(',')},` : ''}(${invalidGroup}) AS invalid_group,${d} AS d FROM ${source} WHERE ${filters.join(' AND ')}`;
  // Hashable scalar populations avoid sorting every source row for COUNT(DISTINCT).
  // Multiplicity preserves exact excluded-row counts after deduplication.
  const population = distinct
    ? `SELECT ${aliases.length ? `${aliases.join(',')},` : ''}invalid_group,d,COUNT(*) AS n FROM (${base}) AS source GROUP BY ${aliases.length ? `${aliases.join(',')},` : ''}invalid_group,d`
    : base;
  const excluded = distinct
    ? `COALESCE(SUM(n) FILTER (WHERE NOT (${usable})),0)`
    : `COUNT(*) FILTER (WHERE NOT (${usable}))`;
  if (!groups.length)
    return {
      values,
      fingerprint,
      text: `SELECT ${metric}::text AS count,${excluded}::text AS excluded FROM (${population}) AS selected`,
    };
  // The small aggregate result is reused for exclusions; distinct aggregation
  // runs once, not again for a grand-total grouping set. This is one snapshot.
  const grouped = `SELECT ${aliases.join(',')},invalid_group,${metric} AS count,${excluded} AS excluded FROM (${population}) AS selected GROUP BY ${aliases.join(',')},invalid_group`;
  if (time && !groupFields.length) {
    return {
      values,
      fingerprint,
      text: `WITH grouped AS (${grouped})
        SELECT ${utcTimeSql('period_start')} AS "bucketStart", COALESCE(count,0)::text AS count,
          (SELECT COALESCE(SUM(excluded),0)::text FROM grouped) AS excluded
        FROM (${time.series(from, to)}) periods FULL JOIN grouped USING (period_start)
        ORDER BY period_start LIMIT 501`,
    };
  }
  const display = fieldAliases.map(
    (g) => `jsonb_build_object('type',COALESCE(jsonb_typeof(${g}),'missing'),'value',${g}) AS ${g}`,
  );
  if (time) display.unshift(`${utcTimeSql('period_start')} AS "bucketStart"`);
  const order = time ? ['"bucketStart"', ...fieldAliases] : fieldAliases;
  return {
    values,
    fingerprint,
    text: `WITH grouped AS (${grouped}) SELECT * FROM (
      SELECT ${display.join(',')},count::text,'0'::text AS excluded,FALSE AS total FROM grouped WHERE NOT invalid_group
      UNION ALL SELECT ${aliases.map(() => 'NULL').join(',')},'0',COALESCE(SUM(excluded),0)::text,TRUE FROM grouped
    ) AS result ORDER BY total DESC,${order.join(',')} LIMIT 502`,
  };
}
