import type { UiGraph } from '@valerypopoff/rivet2-core';
import { z } from 'zod';
import {
  eventLookbackStart,
  isWorkflowEventRange,
  eventColumnNeedsRunMetadata,
  type WorkflowEventRow,
  type EventTimeBucket,
  type SavedEventDetails,
} from '../../../studio-server-shared/workflow-events-types.js';
import {
  analysisChart,
  combineChart,
  comparisonChart,
  eventChartQuery,
  defaultEventChartGroup,
  supportedChartValues,
  summaryChart,
  type EventChart,
  type EventViewResult,
} from '../../../studio-server-shared/workflow-events-charts.js';
import {
  type EventTableData,
  analysisTable,
  bucketSortKeys,
  combineTableOrder,
  comparisonExclusionWarning,
  comparisonTable,
  eventTimeView,
  eventViewQuery,
  newestFirstOrder,
  rawEventColumnLabel,
  summaryTable,
  timeBucketColumn,
  timestampRanks,
  workflowEventCellText,
  workflowEventColumnValue,
} from '../../../studio-server-shared/workflow-events-presentation.js';
import { combineColumns, noMatch } from '../../../studio-server-shared/workflow-events-combine.js';
import { createHttpError } from '../utils/httpError.js';
import { comparisonValues, usesCombinedRows } from '../workflow-event-comparison.js';
import { analysisRepository } from './analytics-settings.js';
import { getSavedCombineRepository } from './combine-settings.js';
import { COMBINE_QUALIFIED } from './combine-release.js';
import { eventTimeZoneSchema, savedLookback } from './query-definition.js';
import { comparisonSources, executableSavedQuery, readSavedWorkflowEventQueries } from './saved-queries.js';
import type { WorkflowEventStore } from './store.js';

const instant = z.string().max(64).datetime({ offset: true });
const bounds = z.strictObject({ from: instant, to: instant }).refine(({ from, to }) => isWorkflowEventRange(from, to));
const options = {
  timeZone: eventTimeZoneSchema.optional(),
  period: z.union([bounds, z.strictObject({ last: savedLookback.unwrap() })]).optional(),
  cursor: z.string().min(1).max(4096).optional(),
};
const preview = z.strictObject({
  type: z.enum(['eventTable', 'eventChart']),
  saved: z.strictObject({ kind: z.enum(['query', 'combine', 'report']), id: z.string().uuid() }),
  ...options,
});
const viewer = z.strictObject({ componentId: z.string().min(1), revisionKey: z.string().min(1), ...options });
type Selection = z.infer<typeof preview>;

// Only the authenticated editor can choose a definition. For apps, bind both
// the source and the output shape to the same authorized project revision.
export function dashboardSelection(body: unknown, graph: UiGraph, revisionKey: string): Selection {
  const request = viewer.safeParse(body);
  if (!request.success) throw createHttpError(400, 'Invalid dashboard request.');
  const { componentId, revisionKey: expected, ...filters } = request.data;
  if (expected !== revisionKey) throw createHttpError(409, 'Reload the app to see the latest version.');
  const item = graph.components.find((c) => c.id === componentId);
  if (!item || (item.type !== 'eventTable' && item.type !== 'eventChart') || !item.saved)
    throw createHttpError(404, 'Dashboard component not found.');
  return { type: item.type, saved: item.saved, ...filters };
}

export function previewSelection(body: unknown): Selection {
  const parsed = preview.safeParse(body);
  if (!parsed.success) throw createHttpError(400, 'Invalid dashboard preview.');
  return parsed.data;
}

async function combinations() {
  return (await getSavedCombineRepository().read()).value.queries;
}

export async function dashboardCatalog(combineEnabled: boolean) {
  const [{ queries }, combined, library] = await Promise.all([
    readSavedWorkflowEventQueries(),
    combineEnabled ? combinations() : [],
    analysisRepository.read(),
  ]);
  return [
    ...queries
      .filter(({ definition }) => combineEnabled || !usesCombinedRows(definition))
      .map(({ id, name }) => ({ kind: 'query', id, name })),
    ...combined.map(({ id, name }) => ({ kind: 'combine', id, name })),
    ...library.value.reports.map(({ id, name }) => ({ kind: 'report', id, name })),
  ];
}

function viewDetails(
  { name, description, last }: SavedEventDetails,
  defaults: { from: string; to: string },
  period: Selection['period'],
) {
  const heading = { name, description };
  if (period && 'from' in period) return { ...heading, range: period };
  const rolling = period?.last ?? last;
  if (!rolling) return { ...heading, range: { from: defaults.from, to: defaults.to } };
  const now = Date.now();
  const start = eventLookbackStart(rolling, now);
  if (!start) throw createHttpError(400, 'Invalid time period.');
  return { ...heading, range: { from: start.toISOString(), to: new Date(now).toISOString() }, last: rolling };
}

// Group keys may contain typed source values. Only send opaque series IDs
// alongside the display labels and measurements used by the shared chart.
function projectChart(chart: EventChart): EventChart {
  if (!supportedChartValues(chart.points))
    return { ...chart, points: [], note: 'A value is outside the supported chart range.' };
  // Comparisons already use opaque ordinal keys. Renumbering them by first
  // appearance swaps colors when a denominator starts at zero.
  if (chart.orderedSeries) return chart;
  const ids = new Map<string, string>();
  const points = chart.points.map(({ key, ...point }) => {
    if (!ids.has(key)) ids.set(key, String(ids.size));
    return { ...point, key: ids.get(key)! };
  });
  return { ...chart, points };
}

// Only projected display cells cross the viewer boundary. Keep missing and
// JSON null values last when sorting, even when the display uses a text label.
function projectRows<Row extends { bucketStart?: string }>(
  rows: Row[],
  timeBucket: EventTimeBucket | undefined,
  columns: { label: string; time?: boolean; value(row: Row): unknown }[],
  order: EventTableData['order'],
  missing: string,
  formatTime?: (value: string) => string,
): EventTableData {
  const bucket = timeBucketColumn(timeBucket);
  const offset = bucket ? 1 : 0;
  const headers = [...(bucket ? [bucket.label] : []), ...columns.map((c) => c.label)];
  const sortKeys = bucketSortKeys(timeBucket, rows);
  if (formatTime) {
    columns.forEach((column, i) => {
      if (!column.time) return;
      sortKeys[i + offset] = timestampRanks(
        rows.map((row) => {
          const value = column.value(row);
          return typeof value === 'string' ? value : '';
        }),
      );
    });
  }
  const cells = rows.map((row, index) => [
    ...(bucket ? [bucket.format(row.bucketStart!)] : []),
    ...columns.map((column, i) => {
      const value = column.value(row);
      if (value === noMatch || value == null) (sortKeys[i + offset] ??= {})[index] = null;
      if (value === noMatch) return 'No match';
      if (formatTime && column.time && typeof value === 'string') return formatTime(value);
      return value === undefined ? missing : workflowEventCellText(value);
    }),
  ]);
  return { headers, cells, order, sortKeys };
}

function requireItem<T>(item: T | undefined): T {
  if (!item) throw createHttpError(404, 'Saved query or report is unavailable.');
  return item;
}

export async function readDashboard(
  { type, saved, period, cursor, timeZone = '' }: Selection,
  store: Pick<WorkflowEventStore, 'query' | 'analyze' | 'combine' | 'compare'>,
  signal: AbortSignal,
  verifyAvailable: () => void,
  combineEnabled = COMBINE_QUALIFIED,
): Promise<EventViewResult> {
  const graph = type === 'eventChart';
  if (cursor && (graph || saved.kind !== 'query' || !period || !('from' in period)))
    throw createHttpError(400, 'Invalid dashboard page.');
  const formatTime = timeZone ? eventTimeView(timeZone).formatTime : undefined;
  if (saved.kind === 'report') {
    const {
      value: { reports, entities },
    } = await analysisRepository.read();
    const item = requireItem(reports.find((r) => r.id === saved.id));
    const details = viewDetails(item, item.query.source, period);
    const query = eventViewQuery({ ...item.query, source: { ...item.query.source, ...details.range } }, timeZone);
    const entityName = entities.find((e) => JSON.stringify(e.field) === JSON.stringify(query.entity))?.name;
    const result = await store.analyze(query, signal, verifyAvailable);
    const base = {
      ...details,
      warning:
        Number(result.invalidKeys) || Number(result.excluded)
          ? 'Some IDs, groups or measurements were missing or invalid and were excluded.'
          : undefined,
    };
    if (graph) return { ...base, chart: projectChart(analysisChart({ query, result, entityName }, formatTime)) };
    const { headers, cells, order, sortKeys } = analysisTable(query, result, {
      columns: item.columns,
      display: true,
      formatTime,
      entityName,
    });
    return { ...base, table: { headers, cells, order, sortKeys } };
  }
  if (saved.kind === 'combine') {
    if (!combineEnabled) throw createHttpError(400, 'Combine events is unavailable on this server.');
    const item = requireItem((await combinations()).find((r) => r.id === saved.id));
    const details = viewDetails(item, item.definition, period);
    const query = eventViewQuery({ ...item.definition, ...details.range }, timeZone);
    const result = await store.combine(query, signal, verifyAvailable);
    const base = {
      ...details,
      warning: result.invalidKeys.some(Boolean)
        ? 'Events with missing or invalid match keys were excluded.'
        : undefined,
    };
    if (graph) return { ...base, chart: projectChart(combineChart(query, result)) };
    const table = projectRows(
      result.rows,
      query.timeBucket,
      combineColumns(query, timeZone).map((column) => ({ ...column, time: column.field.kind === 'time' })),
      combineTableOrder(query),
      'Missing',
      formatTime,
    );
    return { ...base, table };
  }
  const { queries } = await readSavedWorkflowEventQueries();
  const item = requireItem(queries.find((r) => r.id === saved.id));
  if ('series' in item.definition) {
    if (cursor) throw createHttpError(400, 'Invalid dashboard page.');
    const details = viewDetails(item, item.definition, period);
    const comparison = eventViewQuery({ ...item.definition, ...details.range }, timeZone);
    const raw = await store.compare(
      await comparisonSources(comparison, queries, combineEnabled),
      signal,
      verifyAvailable,
    );
    const result = comparisonValues(raw, comparison);
    const warning = raw.excluded ? comparisonExclusionWarning : undefined;
    const base = { ...details, warning };
    return graph
      ? { ...base, chart: projectChart(comparisonChart(result, comparison.timeBucket)) }
      : { ...base, table: comparisonTable(result, comparison.timeBucket) };
  }
  const base = viewDetails(item, item.definition.query, period);
  const query = eventViewQuery({ ...executableSavedQuery(item.definition), ...base.range }, timeZone);
  const { columns } = item.definition;
  if (query.mode === 'events' && !graph) {
    const includeRunMetadata = columns.some(eventColumnNeedsRunMetadata);
    const { rows, nextCursor } = await store.query({ ...query, includeRunMetadata, cursor }, signal, verifyAvailable);
    const order = newestFirstOrder(columns.indexOf('time'), !!query.timeBucket);
    const selected = columns.map((column) => ({
      label: column === 'time' && timeZone ? `Time (${timeZone})` : rawEventColumnLabel(column),
      time: column === 'time',
      value: (row: WorkflowEventRow) => workflowEventColumnValue(row, column),
    }));
    const table = projectRows(rows, query.timeBucket, selected, order, '', formatTime);
    return { ...base, table: { ...table, nextCursor } };
  }
  if (cursor) throw createHttpError(400, 'Invalid dashboard page.');
  const summary = query.mode === 'summary' ? query : eventChartQuery(query, defaultEventChartGroup(query));
  const result = await store.query(summary, signal, verifyAvailable);
  const warning =
    Number(result.excludedCount) > 0
      ? 'Rows with unsupported groups or unusable distinct values were excluded.'
      : undefined;
  if (graph) return { ...base, warning, chart: projectChart(summaryChart(summary, result)) };
  return {
    ...base,
    table: summaryTable(summary, result.groups, true),
    warning: result.truncated ? 'Incomplete summary. Narrow the date range.' : warning,
  };
}
