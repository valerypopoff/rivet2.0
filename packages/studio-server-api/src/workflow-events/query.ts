import { z } from 'zod';
import {
  maxSummaryGroups,
  outcomeFilter,
  needsOutcomeView,
  type WorkflowEventField,
  type WorkflowEventQuery,
} from '../../../studio-server-shared/workflow-events-types.js';
import { eventQueryFingerprint, type OutcomeSnapshot } from './outcome-view.js';
import { EventQueryError } from './query-definition.js';
import { sqlParameters, sqlEventField, sqlFilter } from './event-sql.js';
import { eventBucketSql, eventTimeSql, utcTimeSql, distinctConditionsSql } from './event-time-sql.js';

export function compileEventQuery(q: WorkflowEventQuery, outcomeSnapshot?: OutcomeSnapshot) {
  const { values, param } = sqlParameters();
  const field = (f: WorkflowEventField) => sqlEventField(f, param);
  const from = `${param(q.from)}::timestamptz`,
    to = `${param(q.to)}::timestamptz`;
  const time = eventBucketSql(q.timeBucket, param);
  const conditions = q.distinctHistory && distinctConditionsSql(q.distinctHistory, time, from, to, param);
  const history = conditions?.history;
  const since = history ? history.since : from;
  const filters = [`recorded_at < ${to}`];
  if (since) filters.push(`recorded_at >= ${since}`);
  if (q.eventName) filters.push(`event_name = ${param(q.eventName)}`);
  if (q.filter) filters.push(sqlFilter(q.filter, field, param));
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
        throw new EventQueryError(
          'Invalid or mismatched event cursor. Use the unchanged Next query object or start a new query.',
        );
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
  if (history) groups.unshift('recorded_at', `${history.period} AS period_start`);
  else if (time) groups.unshift(`${time.start('recorded_at')} AS period_start`);
  const invalidGroup =
    groupFields.map((x) => `COALESCE(jsonb_typeof(${x}) IN ('array','object'),FALSE)`).join(' OR ') || 'FALSE';
  const usable = `NOT invalid_group${distinct ? ' AND d IS NOT NULL' : ''}`;
  const metric = `COUNT(*) FILTER (WHERE ${usable}${conditions ? ' AND ' + conditions.matches : ''})`;
  const d = distinct
    ? `CASE WHEN jsonb_typeof(${distinct}) IN ('string','number','boolean') THEN ${distinct} ELSE NULL END`
    : 'NULL::jsonb';
  const source = withOutcomes ? outcomeJoin('workflow_events') : 'workflow_events';
  const base = `SELECT ${groups.length ? `${groups.join(',')},` : ''}(${invalidGroup}) AS invalid_group,${d} AS d FROM ${source} WHERE ${filters.join(' AND ')}`;
  // Hashable scalar populations avoid sorting every source row for COUNT(DISTINCT).
  // Multiplicity preserves exact excluded-row counts after deduplication.
  let population = base;
  if (distinct) {
    const keys = [...fieldAliases, 'invalid_group', 'd'].join(',');
    const fields = time || history ? 'period_start,' + keys : keys;
    // Older buckets collapse into one NULL period per group and typed value.
    // Keep the first visit within each bucket too, since From can fall inside it.
    const prior = history
      ? `,min(recorded_at) AS first_in_period,
        lag(max(recorded_at)) OVER (PARTITION BY ${keys} ORDER BY period_start NULLS FIRST) AS prior_at`
      : '';
    // Only events inside the requested range contribute to counts and exclusions.
    const visible = history ? ` FILTER (WHERE recorded_at >= ${from})` : '';
    population = `SELECT ${fields},COUNT(*)${visible} AS n${prior} FROM (${base}) AS source GROUP BY ${fields}`;
    if (history) population = `SELECT * FROM (${population}) AS history WHERE n > 0`;
  }
  const excluded = distinct
    ? `COALESCE(SUM(n) FILTER (WHERE NOT (${usable})),0)`
    : `COUNT(*) FILTER (WHERE NOT (${usable}))`;
  if (!aliases.length)
    return {
      values,
      fingerprint,
      text: `SELECT ${metric}::text AS count,${excluded}::text AS excluded FROM (${population}) AS selected`,
    };
  // The small aggregate result is reused for exclusions; distinct aggregation
  // runs once, not again for a grand-total grouping set. This is one snapshot.
  const grouped = `SELECT ${aliases.join(',')},invalid_group,${metric} AS count,${excluded} AS excluded FROM (${population}) AS selected GROUP BY ${aliases.join(',')},invalid_group`;
  // Read one extra group to detect truncation. Grouped results also include a totals row.
  const groupLimit = maxSummaryGroups + 1;
  if (time && !groupFields.length) {
    return {
      values,
      fingerprint,
      text: `WITH grouped AS (${grouped})
        SELECT ${utcTimeSql('period_start')} AS "bucketStart", COALESCE(count,0)::text AS count,
          (SELECT COALESCE(SUM(excluded),0)::text FROM grouped) AS excluded
        FROM (${time.series(from, to)}) periods FULL JOIN grouped USING (period_start)
        ORDER BY period_start LIMIT ${groupLimit}`,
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
    ) AS result ORDER BY total DESC,${order.join(',')} LIMIT ${groupLimit + 1}`,
  };
}
