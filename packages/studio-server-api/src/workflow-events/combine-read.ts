import type { PoolClient, QueryResultRow } from 'pg';
import type {
  CombineField,
  CombineQuery,
  CombineRef,
  CombineResult,
  CombineRow,
  CombineCell,
  CombineSelector,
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

const combineLimits = {
  candidates: 5000,
  inputBytes: 8 * 1024 * 1024,
  rows: 2000,
  responseBytes: 4 * 1024 * 1024,
} as const;
export function candidateProbe(selector: CombineSelector, from: string, to: string, limit: number) {
  const [column, value] = scopeColumn(selector);
  return {
    text: `SELECT event_id FROM workflow_events WHERE ${column}=$1 AND recorded_at >= $2::timestamptz AND recorded_at < $3::timestamptz ORDER BY recorded_at DESC,event_id DESC LIMIT $4`,
    values: [value, from, to, limit],
  };
}
const runField = (f: CombineField) => f.kind === 'metadata' && isWorkflowEventRunField(f);
// A primary-key lookup for one admitted identity. LIMIT 1 keeps PostgreSQL from
// flattening this into a hash of the entire retained event table.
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
type Matches = { bucketStart?: string; ids: (string | null)[]; counts: number[] };
/** Only identities, times, typed keys and counts survive ranking. No payload fan-out. */
function compileMatches(q: CombineQuery, ids: string[][]) {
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
    const raw = 'k' + i,
      ranked = 'r' + i;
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
    const admitted = p(ids[i]);
    const filters: string[] = [];
    if (s.selector.kind === 'node')
      filters.push(`e.metadata->>'graphId'=${p(s.selector.graphId)} AND e.metadata->>'nodeId'=${p(s.selector.nodeId)}`);
    if (s.filter) filters.push(sqlFilter(s.filter, (f) => field(f, 'e', p), p));
    const valid = key.map((_, k) => `jsonb_typeof(k->${k}) IN ('string','number','boolean')`).join(' AND ');
    ctes.push(
      `${raw} AS MATERIALIZED (SELECT e.event_id,e.recorded_at,jsonb_build_array(${key.join(',')}) AS k FROM unnest(${admitted}::uuid[]) hit(id) CROSS JOIN ${eventLookup('hit.id', 'e')} ${needs ? outcomeJoin('e') : ''} ${filters.length ? 'WHERE ' + filters.join(' AND ') : ''})`,
      `v${i} AS MATERIALIZED (SELECT *, (${valid}) AS ok FROM ${raw})`,
      `${ranked} AS (SELECT *,count(*) OVER (PARTITION BY k)::int AS n${s.pick === 'all' ? '' : `,row_number() OVER(PARTITION BY k ORDER BY recorded_at ${s.pick === 'latest' ? 'DESC' : 'ASC'},event_id ${s.pick === 'latest' ? 'DESC' : 'ASC'}) AS rn`} FROM v${i} WHERE ok)`,
      `s${i} AS (SELECT * FROM ${ranked} ${s.pick === 'all' ? '' : 'WHERE rn=1'})`,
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
  const evidence = sourceNames.map((s) => s + '.event_id'),
    counts = sourceNames.map((s) => 'coalesce(' + s + '.n,0)');
  const invalid = sourceNames.map((_, i) => `(SELECT count(*)::int FROM v${i} WHERE NOT ok)`);
  const period = time ? `${utcTimeSql(time.start('s0.recorded_at'))} AS "bucketStart",` : '';
  ctes.push(
    `matches AS (SELECT ${period}ARRAY[${evidence.join(',')}] AS ids,ARRAY[${counts.join(',')}] AS counts FROM s0 ${joins.join(' ')} WHERE ${filter} ORDER BY ${order} LIMIT ${combineLimits.rows + 1})`,
  );
  return {
    text: `WITH ${ctes.join(',')} SELECT ARRAY[${invalid.join(',')}] AS invalid, ARRAY(SELECT row_to_json(m) FROM matches m) AS matches`,
    values,
  };
}

/** Size projected values once per distinct selected event, weighted by real repetitions.
 * SQL NULL becomes [], JSON null becomes [null]. Counts and absent sources are filled by the caller. */
function projections(q: CombineQuery, matches: Matches[], sizeOnly: boolean) {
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
function inputWidth(q: CombineQuery, ids: string[][]) {
  const { param: p, values } = sqlParameters();
  const selects = q.sources.map((src, i) => {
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
    return `SELECT COALESCE(sum(${bytes}),0) AS bytes FROM unnest(${p(ids[i])}::uuid[]) hits(id) CROSS JOIN ${eventLookup('hits.id', 'e')}`;
  });
  return { text: selects.join(' UNION ALL '), values };
}

export async function readCombine(
  client: PoolClient,
  q: CombineQuery,
  deadline: number,
  check: () => void,
): Promise<CombineResult> {
  const remaining = () => {
    check();
    const ms = Math.floor(deadline - performance.now());
    if (ms <= 0) throw new EventQueryError('Combine query timed out. Narrow the time range.');
    return ms;
  };
  const query = async <T extends QueryResultRow>(text: string, values: unknown[] = []) => {
    await client.query("SELECT set_config('statement_timeout',$1,true)", [String(remaining())]);
    remaining();
    const result = await client.query<T>(text, values);
    remaining();
    return result.rows;
  };
  remaining();
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  // The read owner destroys the connection (and rolls back) on every error.
  await query('SET LOCAL max_parallel_workers_per_gather=0');
  const ids: string[][] = [];
  let available: number = combineLimits.candidates;
  for (const s of q.sources) {
    const probe = candidateProbe(s.selector, q.from, q.to, available + 1);
    const batch = await query<{ event_id: string }>(probe.text, probe.values);
    if (batch.length > available)
      throw new EventQueryError(
        'Too many candidate events for ' + s.label + '. Narrow the time range or indexed source.',
      );
    ids.push(batch.map((r) => r.event_id));
    available -= batch.length;
  }
  const input = inputWidth(q, ids);
  const widths = await query<{ bytes: string }>(input.text, input.values);
  if (widths.reduce((bytes, r) => bytes + Number(r.bytes), 0) > combineLimits.inputBytes)
    throw new EventQueryError('Combine input exceeds 8 MiB. Narrow the source or time range.');
  const sql = compileMatches(q, ids);
  const [{ invalid, matches }] = (await query<{ invalid: number[]; matches: Matches[] }>(sql.text, sql.values)) as [
    { invalid: number[]; matches: Matches[] },
  ];
  if (matches.length > combineLimits.rows)
    throw new EventQueryError('More than 2,000 combined rows. Narrow the query.');
  const columnSources = combineColumnSources(q);
  const rows: CombineRow[] = matches.map((m) => ({
    ...(m.bucketStart && { bucketStart: m.bucketStart }),
    counts: m.counts,
    cells: q.columns.map((c, k) => (c.field.kind === 'matchCount' ? [m.counts[columnSources[k]!]!] : [])),
  }));
  const result: CombineResult = { mode: 'combine', queriedAt: new Date().toISOString(), invalidKeys: invalid, rows };
  const skeleton = Buffer.byteLength(JSON.stringify(result));
  const size = projections(q, matches, true);
  if (size.text) {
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
