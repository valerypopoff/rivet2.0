import type {
  DistinctHistory,
  EventTimeBucket,
} from '@valerypopoff/rivet-studio-server-shared/workflow-events-types.js';
import type { SqlParameter } from './event-sql.js';

export const utcTimeSql = (column: string) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
export const eventTimeSql = utcTimeSql('recorded_at');

// Keep the native timestamp through grouping, joins and ordering. Only format returned rows.
export function eventBucketSql(bucket: EventTimeBucket | undefined, param: SqlParameter) {
  if (!bucket) return;
  const unit = param(bucket.unit);
  const zone = param(bucket.timeZone);
  const clock = bucket.unit === 'hour' || bucket.unit === 'minute';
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
    unit,
    zone,
    clock,
    // Generate only ungrouped count rows. Keep the set-returning function in the
    // SELECT list so LIMIT stops even a centuries-long minute series early.
    series(from: string, to: string) {
      // The last included instant can be in the first occurrence of a repeated
      // midnight. Compare local dates before converting them back to instants.
      const end = `(${to} - interval '1 microsecond')`;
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

export function distinctHistorySql(
  history: DistinctHistory,
  time: ReturnType<typeof eventBucketSql>,
  from: string,
  to: string,
  param: SqlParameter,
) {
  // Calendar keys can represent the *second* midnight, or 01:00 when midnight
  // was skipped. Compare local dates for whole days and instants for clock units.
  const calendar = time && !time.clock;
  const first = time?.start(from) ?? from;
  const key = (instant: string) => (calendar ? `(${instant} AT TIME ZONE ${time.zone})::date` : instant);
  const period = `CASE WHEN ${key('recorded_at')} >= ${key(first)} THEN ${time?.start('recorded_at') ?? from} END`;
  if (history.kind === 'first' || history.kind === 'returning')
    return { period, matches: history.kind === 'first' ? 'prior_at IS NULL' : 'prior_at IS NOT NULL' };

  const days = history.kind === 'inactive' ? param(history.days) : undefined;
  if (!time) {
    // One period. The indexed time filter can apply the entire lookback.
    const since = days
      ? `(${from} - ${days}::int * interval '24 hours')`
      : `(((${from} AT TIME ZONE 'UTC') - (${to} - ${from})) AT TIME ZONE 'UTC')`;
    return { period, since, matches: days ? 'prior_at IS NULL' : 'prior_at IS NOT NULL' };
  }
  if (time.clock && !days) {
    // Scan one full minute/hour. The previous bucket may be shorter after a clock change.
    return {
      period,
      since: `(${first} - ('1 ' || ${time.unit})::interval)`,
      matches: `prior_at >= ${time.start("(period_start - interval '1 microsecond')")}`,
    };
  }

  const lower = (start: string) => {
    if (time.clock)
      return `(((${start} AT TIME ZONE ${time.zone}) - make_interval(days => ${days}::int)) AT TIME ZONE ${time.zone})`;
    const date = key(start);
    return days ? `(${date} - ${days}::int)` : `date_trunc(${time.unit},(${date} - 1)::timestamp)::date`;
  };
  // Keep a timestamp lower bound for the index. Include a day of slack for
  // offset changes, then apply the exact boundary to the previous appearance.
  const earliest = calendar ? `(${lower(first)}::timestamp AT TIME ZONE 'UTC')` : lower(first);
  const previous = key('prior_at');
  const boundary = lower('period_start');
  return {
    period,
    since: `(${earliest} - interval '24 hours')`,
    matches: days ? `(prior_at IS NULL OR ${previous} < ${boundary})` : `${previous} >= ${boundary}`,
  };
}
