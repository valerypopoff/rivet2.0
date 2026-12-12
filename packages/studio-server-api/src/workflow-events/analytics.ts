import { z } from 'zod';
import {
  outcomeFilter,
  isWorkflowEventRunField,
  type WorkflowEventField,
} from '../../../studio-server-shared/workflow-events-types.js';
import {
  allowedStatistics,
  properties,
  propertyInfo,
  scalarTypes,
  statistics,
  type AnalysisQuery,
  type AnalysisProperty,
  type Statistic,
  type AnalysisResult,
} from '../../../studio-server-shared/workflow-events-analytics.js';
import {
  eventFieldSchema,
  EventQueryError,
  eventTimeSql,
  parseEventQueryDefinition,
  sqlEventField,
  sqlFilter,
} from './query.js';

export const typedFieldSchema = z.strictObject({ field: eventFieldSchema, type: z.enum(scalarTypes) });
const schema = z.strictObject({
  mode: z.literal('analytics'),
  source: z.strictObject({
    from: z.string(),
    to: z.string(),
    eventName: z.string().optional(),
    filter: z.unknown().optional(),
  }),
  entity: eventFieldSchema.optional(),
  property: z.enum(Object.keys(properties) as [AnalysisProperty, ...AnalysisProperty[]]),
  input: typedFieldSchema.optional(),
  statistic: z.enum(Object.keys(statistics) as [Statistic, ...Statistic[]]),
  breakdown: eventFieldSchema.optional(),
  gapLimitSeconds: z.number().min(0.000001).finite().optional(),
});

export function parseAnalysis(input: unknown): AnalysisQuery {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new EventQueryError('Check the entity, property and report settings.');
  const q = parsed.data;
  const { mode: _mode, ...source } = parseEventQueryDefinition({ ...q.source, mode: 'events' });
  const info = propertyInfo(q.property, q.input?.type);
  if (info.unit === 'event' ? q.entity : !q.entity) throw new EventQueryError('Choose an entity for each history.');
  if ((info.input === 'none' ? q.input : !q.input) || (info.input === 'number' && q.input?.type !== 'number'))
    throw new EventQueryError('Choose a compatible field for this property.');
  if (
    q.input?.field.kind === 'metadata' &&
    q.input.type !== (q.input.field.name === 'runDurationMs' ? 'number' : 'string')
  )
    throw new EventQueryError('Invalid metadata field type.');
  if (!allowedStatistics(q.property, q.input?.type).includes(q.statistic))
    throw new EventQueryError('Choose a compatible statistic.');
  if (!info.usesGaps && q.gapLimitSeconds !== undefined)
    throw new EventQueryError('Only intervals can have a time limit.');
  return { ...q, source };
}

const seconds = (expr: string) => `extract(epoch FROM ${expr})`;
const median = (expr: string) => `percentile_cont(0.5) WITHIN GROUP (ORDER BY ${expr})`;

// Project only the key, breakdown and requested value. One statement gives events,
// run outcomes, exclusions and all groups a common snapshot before any display limit.
export function compileAnalysis(q: AnalysisQuery) {
  const values: unknown[] = [];
  const param = (v: unknown) => {
    values.push(v);
    return `$${values.length}`;
  };
  const field = (f: WorkflowEventField) => sqlEventField(f, param);
  const { source, property, statistic } = q;
  const { unit, usesGaps } = propertyInfo(property, q.input?.type);
  const outcomes =
    outcomeFilter(source.filter) ||
    [q.entity, q.breakdown, q.input?.field].some((f) => f && isWorkflowEventRunField(f));
  const table = outcomes
    ? `(SELECT e.*, r.result AS __run_result, r.duration_ms AS __run_duration
    FROM public.workflow_events e LEFT JOIN public.workflow_event_run_results r
    ON r.source=e.source AND r.root_project_id=e.root_project_id AND r.root_run_id=e.metadata->>'rootRunId') AS entries`
    : 'public.workflow_events';
  const where = [`recorded_at >= ${param(source.from)}::timestamptz`, `recorded_at < ${param(source.to)}::timestamptz`];
  if (source.eventName) where.push(`event_name=${param(source.eventName)}`);
  if (source.filter) where.push(sqlFilter(source.filter, field, param));
  const key = (f?: WorkflowEventField) => (f ? field(f) : "'true'::jsonb");
  const value = q.input ? field(q.input.field) : 'NULL::jsonb';
  const reading = q.input?.type === 'number' ? "(raw_value #>> '{}')::numeric" : 'raw_value';
  const typed = q.input
    ? `CASE WHEN jsonb_typeof(raw_value)=${param(q.input.type)} THEN ${reading} END`
    : 'NULL::jsonb';
  const validKey = (name: string) =>
    `jsonb_typeof(${name}) IN ('number','boolean','string') AND ${name} <> '""'::jsonb`;
  const ctes = [
    `events AS (SELECT event_id,recorded_at,${key(q.entity)} AS subject,${key(q.breakdown)} AS bucket,${value} AS raw_value
      FROM ${table} WHERE ${where.join(' AND ')})`,
    `samples AS (SELECT event_id,recorded_at,subject,bucket,${typed} AS reading,
      (${validKey('subject')} AND ${validKey('bucket')}) AS valid FROM events)`,
  ];
  const order = 'PARTITION BY bucket,subject ORDER BY recorded_at,event_id';
  const gap = seconds('(recorded_at-prior_time)');
  const expressions: Record<AnalysisProperty, string> = {
    events: '1',
    time: eventTimeSql,
    value: 'reading',
    count: 'count(*)',
    firstTime: `min(${eventTimeSql})`,
    lastTime: `max(${eventTimeSql})`,
    duration: seconds('(max(recorded_at)-min(recorded_at))'),
    distinct: 'NULLIF(count(DISTINCT reading),0)',
    frequent: 'mode() WITHIN GROUP (ORDER BY reading)',
    max: 'max(reading)',
    min: 'min(reading)',
    mean: 'avg(reading)',
    sum: 'sum(reading)',
    median: median('reading'),
    first: 'first_value(reading) OVER w',
    last: 'last_value(reading) OVER w',
    change: 'last_value(reading) OVER w - first_value(reading) OVER w',
    previous: 'prior',
    current: 'reading',
    difference: 'reading - prior',
    changed: 'reading <> prior',
    elapsed: gap,
    avgGap: `avg(${gap})`,
    minGap: `min(${gap})`,
    maxGap: `max(${gap})`,
    medianGap: median(gap),
  };
  const expr = expressions[property];
  let observation: string;
  if (usesGaps) {
    // Compute adjacency before excluding long pauses or missing values. Never bridge a removed pair.
    ctes.push(`pairs AS (SELECT bucket,subject,recorded_at,reading,lag(recorded_at) OVER w AS prior_time,
      lag(reading) OVER w AS prior FROM samples WHERE valid WINDOW w AS (${order}))`);
    // Match recorded_at precision even when converting fractional minutes leaves floating point noise.
    const cutoff = q.gapLimitSeconds === undefined ? '' : ` AND ${gap} < round(${param(q.gapLimitSeconds)}::numeric,6)`;
    const eligible = `prior_time IS NOT NULL${cutoff}`;
    observation =
      unit === 'interval'
        ? `SELECT bucket,${expr} AS v FROM pairs WHERE ${eligible}`
        : `SELECT bucket,${expr} FILTER (WHERE ${eligible}) AS v FROM pairs GROUP BY bucket,subject`;
  } else if (property === 'first' || property === 'last' || property === 'change') {
    observation = `SELECT DISTINCT ON (bucket,subject) bucket,${expr} AS v FROM samples WHERE valid
      WINDOW w AS (${order} ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING)`;
  } else {
    observation = `SELECT bucket,${expr} AS v FROM samples WHERE valid${unit === 'entity' ? ' GROUP BY bucket,subject' : ''}`;
  }
  const measure = {
    count: 'count(*)',
    distinct: 'count(DISTINCT v)',
    distribution: 'v',
    average: 'avg(v)',
    min: 'min(v)',
    max: 'max(v)',
    sum: 'sum(v)',
    median: median('v'),
  }[statistic];
  ctes.push(
    `observations AS (${observation})`,
    `results AS (SELECT bucket,to_jsonb(${measure}) AS value,count(*)::text AS count FROM observations
      WHERE v IS NOT NULL GROUP BY bucket${statistic === 'distribution' ? ',v' : ''} ORDER BY bucket,value LIMIT 501)`,
    `cells AS (SELECT bucket,value,jsonb_build_object('group',${q.breakdown ? 'bucket' : 'NULL'},'value',value,'count',count) AS cell FROM results)`,
  );
  // Check the complete response size in PostgreSQL, before building or transferring a large JSON array.
  return {
    values,
    text: `WITH ${ctes.join(',\n')}
    SELECT (SELECT count(*)::text FROM samples) AS matched,
      (SELECT count(*)::text FROM samples WHERE valid IS NOT TRUE) AS invalid,
      (SELECT count(*)::text FROM observations WHERE v IS NULL) AS excluded,
      CASE WHEN (SELECT count(*)>500 OR sum(octet_length(cell::text)+2)>4194304 FROM cells)
        THEN NULL ELSE COALESCE((SELECT jsonb_agg(cell ORDER BY bucket,value) FROM cells),'[]'::jsonb) END AS rows`,
  };
}

export function analysisResult(row: {
  matched: string;
  invalid: string;
  excluded: string;
  rows: AnalysisResult['rows'] | null;
}): AnalysisResult {
  const rows = row.rows;
  if (!rows) throw new EventQueryError('Report exceeds 500 rows or 4 MiB. Narrow the dates or filters.');
  if (
    rows.some(({ value, group }) =>
      [value, group].some(
        (v) => typeof v === 'number' && (!Number.isFinite(v) || (Number.isInteger(v) && !Number.isSafeInteger(v))),
      ),
    )
  )
    throw new EventQueryError('A measurement exceeds the supported numeric range.');
  return {
    mode: 'analytics',
    queriedAt: new Date().toISOString(),
    matched: row.matched,
    invalidKeys: row.invalid,
    excluded: row.excluded,
    rows,
  };
}
