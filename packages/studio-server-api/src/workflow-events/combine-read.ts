import { setTimeout as delay } from 'node:timers/promises';
import type { PoolClient } from 'pg';
import { beginEventRead } from './read-snapshot.js';
import type {
  CombineField,
  CombineQuery,
  CombineRef,
  CombineResult,
  CombineRow,
  CombineCell,
  CombineSelector,
  CombineSource,
} from '@valerypopoff/rivet-studio-server-shared/workflow-events-combine.js';
import {
  isWorkflowEventRunField,
  visitEventRules,
  type WorkflowEventField,
} from '../../../studio-server-shared/workflow-events-types.js';
import { EventQueryError } from './query-definition.js';
import { eventBucketSql, utcTimeSql } from './event-time-sql.js';
import { sqlParameters, eventMetadataColumns, sqlEventField, sqlFilter, type SqlParameter } from './event-sql.js';
import { combineColumnSources } from '../../../studio-server-shared/workflow-events-combine.js';
import { scopeColumn } from './combine-definition.js';

// Prefer the ordered indexes even when a skewed source makes an unrelated
// index plus a full sort look cheap. PostgreSQL still sorts for ranking.
// Disable JIT here so the cost penalty for unavoidable sorts cannot trigger it.
export const combinePlannerSql = `SELECT set_config('max_parallel_workers_per_gather','0',true),
  set_config('enable_seqscan','off',true), set_config('enable_bitmapscan','off',true),
  set_config('enable_sort','off',true), set_config('jit','off',true)`;
export const combineCandidateLimit = 25_000;
const candidateLimitLabel = combineCandidateLimit.toLocaleString('en-US');
const batchTarget = 5_000;
const combineLimits = {
  inputBytes: 8 * 1024 * 1024,
  rows: 2000,
  responseBytes: 4 * 1024 * 1024,
} as const;

// Read admitted rows directly in index order. The LIMIT stays inside the
// subquery so node and source filters cannot extend the candidate scan.
function candidateScan(
  select: 'event_id' | 'recorded_at' | '*',
  selector: CombineSelector,
  from: string,
  to: string,
  limit: number,
  p: SqlParameter,
) {
  const [column, value] = scopeColumn(selector);
  // Discovery needs timestamp ordering for Merge Append. Keep hot values
  // out of its cost estimate. For payloads request the full scoped order.
  // ANY keeps PostgreSQL from dropping the constant leading index column
  // and scanning the global time index through unrelated events.
  const payload = select === '*';
  const scope = payload ? `ANY(ARRAY[${p(value)}::text])` : `(SELECT ${p(value)}::text)`;
  return `SELECT ${select} FROM workflow_events WHERE ${column}=${scope}
    AND recorded_at >= ${p(from)}::timestamptz AND recorded_at < ${p(to)}::timestamptz
    ORDER BY ${payload ? column + ',' : ''}recorded_at DESC,event_id DESC LIMIT ${p(limit)}`;
}

export function candidateProbe(selector: CombineSelector, from: string, to: string, limit: number) {
  const { param, values } = sqlParameters();
  return { text: candidateScan('event_id', selector, from, to, limit, param), values };
}

type Cut = { boundary: string; through: number };
type PageCut = Cut & { largest: number };
type Split = Cut & { overlap: string[] | null };

// Merge ordered index scans including repeated aliases. One extra timestamp
// tells us the oldest period may be incomplete. Defer it to the next page.
// No payloads or unbounded calendar series are involved in admission.
function periodPage(q: CombineQuery, limit: number, mode: 'page' | 'bisect' = 'page') {
  const { param, values } = sqlParameters();
  const time = eventBucketSql(q.timeBucket, param)!;
  const times = q.sources.map((s) => `(${candidateScan('recorded_at', s.selector, q.from, q.to, limit, param)})`);
  // In some zones the clock has rolled back across midnight. The earlier
  // occurrence of a date can be just beyond the page. Test the previous
  // day's offset too, but only use it if it maps to the same period.
  const earlier = `(((period AT TIME ZONE ${time.zone}) - interval '1 day') AT TIME ZONE ${time.zone}) + interval '24 hours'`;
  const first =
    time.clock || mode === 'bisect' || q.timeBucket!.timeZone === 'UTC'
      ? 'lo'
      : `least(lo,period,CASE WHEN ${time.start(earlier)}=period THEN ${earlier} END)`;
  // A byte-heavy batch already contains complete periods. Prefer a clean
  // boundary near the midpoint so each half can be sized independently.
  const cuts =
    mode === 'bisect'
      ? `SELECT ${utcTimeSql('lo')} AS boundary, through,
         CASE WHEN lo <= prior_end THEN ARRAY(SELECT ${utcTimeSql('period')} FROM periods) END AS overlap
       FROM spans WHERE prior_end IS NOT NULL
       ORDER BY (lo > prior_end) DESC, abs(through - ${param(Math.ceil(limit / 2))}::int) LIMIT 1`
      : `SELECT ${utcTimeSql('min(lo)')} AS boundary, max(through) AS through, max(largest) AS largest
       FROM spans WHERE prior_end IS NULL OR first_possible > prior_end
       GROUP BY through = ${limit}, (through - 1) / ${batchTarget} ORDER BY min(lo) DESC`;
  // Both windows grow from a fixed edge. A moving lower bound would make
  // PostgreSQL recompute min/max for every remaining minute on a long page.
  return {
    text: `WITH candidates AS (
      ${times.join(' UNION ALL ')} ORDER BY recorded_at DESC LIMIT ${limit}
    ), periods AS (
      SELECT ${time.start('recorded_at')} AS period, min(recorded_at) AS lo, max(recorded_at) AS hi, count(*)::int AS n
      FROM candidates GROUP BY 1
    ), spans AS (
      SELECT lo, max(hi) OVER earlier AS prior_end,
        min(${first}) OVER newer AS first_possible,
        max(n) OVER newer AS largest, (sum(n) OVER newer)::int AS through
      FROM periods WINDOW earlier AS (ORDER BY lo ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),
        newer AS (ORDER BY lo DESC ROWS UNBOUNDED PRECEDING)
    ) ${cuts}`,
    values,
  };
}

type Read = Awaited<ReturnType<typeof beginEventRead>>;
type Batch = { range: CombineQuery; count: number; period?: string };

// Apply a period predicate only to separate physically interleaved dates.
// It must stay outside the ordered scan so it cannot extend that scan.
function batchSource({ range, count, period }: Batch, selector: CombineSelector, p: SqlParameter) {
  const scan = candidateScan('*', selector, range.from, range.to, count, p);
  if (!period) return scan;
  const time = eventBucketSql(range.timeBucket, p)!;
  return `SELECT * FROM (${scan}) admitted WHERE ${time.start('recorded_at')}=${p(period)}::timestamptz`;
}

async function* batches(query: Read, q: CombineQuery): AsyncGenerator<Batch> {
  if (!q.timeBucket) {
    let available = combineCandidateLimit;
    for (const s of q.sources) {
      const probe = candidateProbe(s.selector, q.from, q.to, available + 1);
      const [{ n }] = await query<{ n: number }>(
        `SELECT count(*)::int AS n FROM (${probe.text}) candidates`,
        probe.values,
      );
      if (n > available)
        throw new EventQueryError(
          `Too many candidate events. The ${candidateLimitLabel}-event limit across all sources was exceeded while reading ${s.label}. Narrow the time range or split by time.`,
        );
      available -= n;
    }
    if (available < combineCandidateLimit) yield { range: q, count: combineCandidateLimit - available };
    return;
  }

  let to = q.to;
  let limit = combineCandidateLimit + 1;
  for (;;) {
    const page = periodPage({ ...q, to }, limit);
    const cuts = await query<PageCut>(page.text, page.values);
    const last = cuts.at(-1);
    if (!last) return;
    if (last.largest > combineCandidateLimit)
      throw new EventQueryError(
        `Too many candidate events. One ${q.timeBucket.unit} exceeds ${candidateLimitLabel} events across all sources. Choose a finer split or narrow the source.`,
      );
    const more = last.through === limit;
    let consumed = 0;
    for (const { boundary, through } of cuts) {
      if (through === limit) break;
      const start = performance.now();
      yield { range: { ...q, from: boundary, to }, count: through - consumed };
      // Only multi-page reads need pacing. Leave CPU for writers between
      // joins without extending the request deadline or delaying short reads.
      if (more) await delay(Math.min(20, (performance.now() - start) / 5));
      consumed = through;
      to = boundary;
    }
    if (!more) return;
    // Two interleaved dates can fill the page without either exceeding
    // its limit. Only then look ahead far enough to see both complete dates.
    if (!consumed && limit > combineCandidateLimit + 1)
      throw new EventQueryError('Cannot separate overlapping time periods. Try a shorter range.');
    limit = (consumed ? 1 : 2) * combineCandidateLimit + 1;
  }
}

const runField = (f: CombineField) => f.kind === 'metadata' && isWorkflowEventRunField(f);
// Only result predicates and projections need a second lookup by ID.
// LIMIT 1 prevents a hash of the entire retained event table.
const eventLookup = (id: string, alias: string) =>
  `LATERAL (SELECT * FROM workflow_events WHERE event_id=${id} LIMIT 1) ${alias}`;
// The same bound applies to the completion ledger when a report uses run results or duration.
const outcomeJoin = (alias: string) =>
  ` LEFT JOIN LATERAL (SELECT result,duration_ms FROM workflow_event_run_results WHERE source=${alias}.source AND root_project_id=${alias}.root_project_id AND root_run_id=${alias}.metadata->>'rootRunId' LIMIT 1) o${alias} ON true`;
function field(f: CombineField, alias: string, p: SqlParameter, count?: string): string {
  if (f.kind === 'matchCount') return `to_jsonb(${count!})`;
  if (f.kind === 'time') return `to_jsonb(${utcTimeSql(alias + '.recorded_at')})`;
  if (f.kind === 'metadata' && runField(f))
    return `CASE WHEN ${alias}.event_id IS NOT NULL THEN COALESCE(to_jsonb(o${alias}.${f.name === 'runResult' ? 'result' : 'duration_ms'}),'null'::jsonb) END`;
  return sqlEventField(f as WorkflowEventField, p, alias);
}
type Match = { bucketStart?: string; at?: string; ids: (string | null)[]; counts: number[] };
/** Keep the selected event and the full match count together. An expanded
 * source needs every row. For first/latest, aggregate by key instead of
 * materializing and sorting every repeated key twice. PostgreSQL supports
 * min/max on arrays of records and compares their fields in native order. */
function selectMatches(i: number, pick: CombineSource['pick'], valid: string, needEvent: boolean) {
  // Compute the partition counts before the join. Otherwise PostgreSQL
  // can rescan the entire expanded side for every base key.
  if (pick === 'all')
    return `v${i} AS MATERIALIZED (SELECT *,(${valid}) AS ok,
      count(*) OVER (PARTITION BY k)::int AS n FROM k${i})`;
  // All events in a group share its period. Counts need a representative
  // timestamp, but only a projected row or a result predicate needs a winner.
  if (!needEvent)
    return `v${i} AS MATERIALIZED (SELECT k,min(recorded_at) AS recorded_at,
      count(*)::int AS n,(${valid}) AS ok FROM k${i} GROUP BY k)`;
  const choose = pick === 'first' ? 'min' : 'max';
  return `v${i} AS MATERIALIZED (
    SELECT k,recorded_at,event_id,n,(${valid}) AS ok
    FROM (SELECT k,count(*)::int AS n,
      ${choose}(ARRAY[ROW(recorded_at,event_id)]) AS chosen
      FROM k${i} GROUP BY k) grouped
      CROSS JOIN LATERAL unnest(chosen) AS winner(recorded_at timestamptz,event_id uuid))`;
}
function compileMatches(batch: Batch, remaining: number) {
  const q = batch.range;
  const project = q.columns.length > 0;
  const { param: p, values } = sqlParameters(),
    ctes: string[] = [];
  const time = eventBucketSql(q.timeBucket, p);
  const sourceIndex = (r: CombineRef) => q.sources.findIndex((s) => s.id === r.alias);
  const inspect = new Set<number>(),
    outcomes = new Set<number>();
  visitEventRules(q.filter, ({ field: r }) => {
    if (r.field.kind !== 'matchCount') inspect.add(sourceIndex(r));
    if (runField(r.field)) outcomes.add(sourceIndex(r));
  });
  for (const [i, s] of q.sources.entries()) {
    let needs = s.keys.some(runField);
    visitEventRules(s.filter, (r) => {
      needs ||= runField(r.field);
    });
    const key =
      q.match === 'run'
        ? ['to_jsonb(e.source)', 'to_jsonb(e.root_project_id)', "e.metadata->'rootRunId'"]
        : s.keys.map((f) => field(f, 'e', p));
    // Including the period in the match key also scopes ranking and match counts.
    if (time) key.push(time.start('e.recorded_at'));
    const filters: string[] = [];
    if (s.selector.kind === 'node')
      filters.push(`e.metadata->>'graphId'=${p(s.selector.graphId)} AND e.metadata->>'nodeId'=${p(s.selector.nodeId)}`);
    if (s.filter) filters.push(sqlFilter(s.filter, (f) => field(f, 'e', p), p));
    const valid = key.map((_, k) => `jsonb_typeof(k->${k}) IN ('string','number','boolean')`).join(' AND ');
    ctes.push(
      `k${i} AS (SELECT e.event_id,e.recorded_at,jsonb_build_array(${key.join(',')}) AS k FROM (${batchSource(batch, s.selector, p)}) e ${needs ? outcomeJoin('e') : ''} ${filters.length ? 'WHERE ' + filters.join(' AND ') : ''} OFFSET 0)`,
      selectMatches(i, s.pick, valid, project || inspect.has(i)),
      `s${i} AS (SELECT * FROM v${i} WHERE ok)`,
    );
  }
  const sourceNames = q.sources.map((_, i) => 's' + i);
  const joins = q.sources.slice(1).map((s, j) => `${s.required ? 'INNER' : 'LEFT'} JOIN s${j + 1} ON s${j + 1}.k=s0.k`);
  for (const i of inspect)
    joins.push(
      `LEFT JOIN ${eventLookup(`s${i}.event_id`, 'e' + i)} ON true ${outcomes.has(i) ? outcomeJoin('e' + i) : ''}`,
    );
  const filter = q.filter
    ? sqlFilter(
        q.filter,
        (r) => {
          const i = sourceIndex(r);
          return field(r.field, 'e' + i, p, `coalesce(s${i}.n,0)`);
        },
        p,
      )
    : 'TRUE';
  const expand = q.sources.findIndex((s) => s.pick === 'all'),
    order = (expand > 0 ? [0, expand] : [0])
      .flatMap((i) => [`s${i}.recorded_at DESC`, `s${i}.event_id DESC`])
      .join(',');
  const evidence = project ? sourceNames.map((s) => s + '.event_id') : [],
    counts = sourceNames.map((s) => 'coalesce(' + s + '.n,0)');
  const invalid = q.sources.map(
    (s, i) => `(SELECT ${s.pick === 'all' ? 'count(*)' : 'coalesce(sum(n),0)'}::int FROM v${i} WHERE NOT ok)`,
  );
  const period = time ? `${utcTimeSql(time.start('s0.recorded_at'))} AS "bucketStart",` : '';
  const at = batch.period ? `${utcTimeSql('s0.recorded_at')} AS "at",` : '';
  ctes.push(
    `matches AS (SELECT ${period}${at}ARRAY[${evidence.join(',')}]::uuid[] AS ids,ARRAY[${counts.join(',')}] AS counts FROM s0 ${joins.join(' ')} WHERE ${filter} ${project ? 'ORDER BY ' + order : ''} LIMIT ${remaining + 1})`,
  );
  return {
    text: `WITH ${ctes.join(',')} SELECT ARRAY[${invalid.join(',')}] AS invalid, ARRAY(SELECT row_to_json(m) FROM matches m) AS matches`,
    values,
  };
}

/** Size projected values once per distinct selected event, weighted by real repetitions.
 * SQL NULL becomes [], JSON null becomes [null]. Counts and absent sources are filled by the caller. */
function projections(q: CombineQuery, matches: Match[], sizeOnly: boolean) {
  const { param: p, values } = sqlParameters(),
    selects: string[] = [];
  for (const [i, s] of q.sources.entries()) {
    const cols = q.columns.filter((c) => c.alias === s.id && c.field.kind !== 'matchCount');
    if (!cols.length) continue;
    const times = new Map<string, number>();
    for (const m of matches) {
      const id = m.ids[i];
      if (id) times.set(id, 1 + (times.get(id) ?? 0));
    }
    if (!times.size) continue;
    const cells = cols.map((c) => field(c.field, 'e', p));
    const source = `FROM unnest(${p([...times.keys()])}::uuid[],${p([...times.values()])}::int[]) hits(id,n) CROSS JOIN ${eventLookup('hits.id', 'e')} ${cols.some((c) => runField(c.field)) ? outcomeJoin('e') : ''}`;
    selects.push(
      sizeOnly
        ? `SELECT coalesce(sum(hits.n::bigint*(${cells.map((x) => `coalesce(octet_length((${x})::text),0)::bigint`).join('+')})),0)::bigint AS bytes ${source}`
        : `SELECT ${i} AS idx,e.event_id, json_build_array(${cells.map((x) => `CASE WHEN ${x} IS NULL THEN '[]'::json ELSE json_build_array(${x}) END`).join(',')}) AS cells ${source}`,
    );
  }
  return { values, text: selects.join(' UNION ALL ') };
}

/** Charge each alias only for columns its selector, predicates, keys and output inspect. */
function inputOverflow(batch: Batch) {
  const q = batch.range;
  const { param: p, values } = sqlParameters();
  const selects = q.sources.map((src) => {
    const cols = new Set<string>([scopeColumn(src.selector)[0]]);
    if (src.selector.kind === 'node') cols.add('metadata');
    if (q.match === 'run') for (const c of ['source', 'root_project_id', 'metadata']) cols.add(c);
    function add(f: CombineField) {
      if (f.kind === 'data') cols.add('payload');
      if (f.kind === 'metadata') {
        cols.add(eventMetadataColumns[f.name] ?? 'metadata');
        if (runField(f)) {
          cols.add('source');
          cols.add('root_project_id');
        }
      }
    }
    src.keys.forEach(add);
    visitEventRules(src.filter, (r) => add(r.field));
    q.columns.forEach((c) => {
      if (c.alias === src.id) add(c.field);
    });
    visitEventRules(q.filter, (r) => {
      if (r.field.alias === src.id) add(r.field.field);
    });
    const bytes = [...cols].map((c) => `octet_length(e.${c}::text)`).join('+');
    return `SELECT ${bytes} AS bytes FROM (${batchSource(batch, src.selector, p)}) e`;
  });
  // All charges are positive. Stop decoding JSON at the first over-budget row.
  return {
    text: `SELECT 1 FROM (
    SELECT sum(bytes) OVER (ROWS UNBOUNDED PRECEDING) AS total FROM (${selects.join(' UNION ALL ')}) inputs
  ) widths WHERE total > ${p(combineLimits.inputBytes)} LIMIT 1`,
    values,
  };
}

async function collectMatches(query: Read, q: CombineQuery) {
  // Newest first preserves the original ORDER BY across disjoint [from,to)
  // ranges. All batches share one snapshot and one result budget.
  const invalid = q.sources.map(() => 0);
  const matches: Match[] = [];
  async function match(batch: Batch): Promise<void> {
    const { range, count } = batch;
    const input = inputOverflow(batch);
    if ((await query(input.text, input.values)).length) {
      // Coalescing small periods must never make two valid periods fail together.
      if (range.timeBucket && count > 1 && !batch.period) {
        const split = periodPage(range, count, 'bisect');
        const [cut] = await query<Split>(split.text, split.values);
        if (cut?.overlap) {
          // These two dates cannot be separated by a UTC instant. Preserve
          // the SQL tie order within each date when merging the results.
          const start = matches.length;
          for (const period of cut.overlap) await match({ ...batch, period });
          const interleaved = matches.splice(start);
          matches.push(...interleaved.sort((a, b) => b.at!.localeCompare(a.at!)));
          return;
        }
        if (cut) {
          await match({ range: { ...range, from: cut.boundary }, count: cut.through });
          await match({ range: { ...range, to: cut.boundary }, count: count - cut.through });
          return;
        }
      }
      throw new EventQueryError('Combine input exceeds 8 MiB. Narrow the source or time range.');
    }
    const sql = compileMatches(batch, combineLimits.rows - matches.length);
    const [result] = await query<{ invalid: number[]; matches: Match[] }>(sql.text, sql.values);
    if (matches.length + result.matches.length > combineLimits.rows)
      throw new EventQueryError('More than 2,000 combined rows. Narrow the query.');
    matches.push(...result.matches);
    result.invalid.forEach((n, i) => (invalid[i] += n));
  }
  for await (const batch of batches(query, q)) await match(batch);
  return { matches, invalid };
}

// A comparison with only joins has no Summary to supply its zero-filled calendar.
export async function comparisonPeriods(
  read: Read,
  { from, to, timeBucket }: Pick<CombineQuery, 'from' | 'to' | 'timeBucket'>,
) {
  const { param, values } = sqlParameters();
  const calendar = eventBucketSql(timeBucket, param);
  if (!calendar) return [{}];
  const series = calendar.series(param(from) + '::timestamptz', param(to) + '::timestamptz');
  return read<{ bucketStart: string }>(
    `SELECT ${utcTimeSql('period_start')} AS "bucketStart" FROM (${series}) ticks ORDER BY period_start`,
    values,
  );
}

// Use the same admission limits, match choices and result conditions as Combine events.
// A count never needs the projected cells or a second join for the denominator.
export async function readCombinedCounts(read: Read, query: CombineQuery) {
  // A validated saved join always has columns. An empty internal projection
  // skips both the output sort and byte charges for fields we never read.
  const { matches, invalid } = await collectMatches(read, { ...query, columns: [] });
  const periods = new Map<string | undefined, { all: number; only: number; matched: number }>();
  for (const { bucketStart, counts } of matches) {
    const totals = periods.get(bucketStart) ?? { all: 0, only: 0, matched: 0 };
    totals.all++;
    if (counts.some((n, i) => i > 0 && n > 0)) totals.matched++;
    else totals.only++;
    periods.set(bucketStart, totals);
  }
  return { periods, excluded: invalid.some(Boolean) };
}

export async function readCombine(
  client: PoolClient,
  q: CombineQuery,
  deadline: number,
  check: () => void,
): Promise<CombineResult> {
  const query = await beginEventRead(client, deadline, check);
  await query(combinePlannerSql);
  const { matches, invalid } = await collectMatches(query, q);
  const columnSources = combineColumnSources(q);
  const rows: CombineRow[] = matches.map((m) => ({
    ...(m.bucketStart && { bucketStart: m.bucketStart }),
    counts: m.counts,
    cells: q.columns.map((c, k) => (c.field.kind === 'matchCount' ? [m.counts[columnSources[k]!]!] : [])),
  }));
  const result: CombineResult = { mode: 'combine', queriedAt: new Date().toISOString(), invalidKeys: invalid, rows };
  const size = projections(q, matches, true);
  if (size.text) {
    const skeleton = Buffer.byteLength(JSON.stringify(result));
    const sizes = await query<{ bytes: string }>(size.text, size.values);
    if (skeleton + sizes.reduce((n, r) => n + Number(r.bytes), 0) > combineLimits.responseBytes)
      throw new EventQueryError('Combined response exceeds 4 MiB. Choose fewer columns or narrow the query.');
    const select = projections(q, matches, false);
    const values = await query<{ idx: number; event_id: string; cells: CombineCell[] }>(select.text, select.values);
    const maps = q.sources.map(() => new Map<string, CombineCell[]>());
    for (const r of values) maps[r.idx]!.set(r.event_id, r.cells);
    matches.forEach((m, i) => {
      const offsets = q.sources.map(() => 0);
      q.columns.forEach((c, k) => {
        if (c.field.kind === 'matchCount') return;
        const a = columnSources[k]!,
          id = m.ids[a],
          off = offsets[a]!;
        offsets[a] = off + 1;
        if (id) rows[i]!.cells[k] = maps[a]!.get(id)![off]!;
      });
    });
  }
  if (Buffer.byteLength(JSON.stringify(result)) > combineLimits.responseBytes)
    throw new EventQueryError('Combined response exceeds 4 MiB.');
  await query('COMMIT');
  return result;
}
