import { combineColumns, noMatch, type CombineQuery } from '../../studio-server-shared/workflow-events-combine';
import { stringify } from 'csv-stringify/browser/esm/sync';
import type { WorkflowEventColumn, WorkflowEventQuery } from '../../studio-server-shared/workflow-events-types';
import { requestCombinedEvents, workflowEventsRequest } from './workflowEventsApi';
import {
  summaryTable,
  timeBucketColumn,
  workflowEventColumnValue,
  rawEventColumnLabel,
} from '../../studio-server-shared/workflow-events-presentation';
import { eventColumnNeedsRunMetadata } from '../../studio-server-shared/workflow-events-types';

const MAX_CSV_BYTES = 32 * 1024 * 1024;
const EXPORT_TIMEOUT_MS = 120_000;

/** Fetch sequential bounded pages; never publish a partial or failed export. */
export async function prepareWorkflowEventsCsv(
  query: WorkflowEventQuery,
  columns: WorkflowEventColumn[],
  signal: AbortSignal,
): Promise<Blob> {
  if (query.mode === 'events' && !columns.length) throw new Error('Choose at least one column to export.');
  if (query.mode === 'events' && columns.some(eventColumnNeedsRunMetadata))
    query = { ...query, includeRunMetadata: true };
  const deadline = AbortSignal.timeout(EXPORT_TIMEOUT_MS);
  const active = AbortSignal.any([signal, deadline]);
  const { append, finish } = csvWriter();
  const bucket = query.mode === 'events' ? timeBucketColumn(query.timeBucket) : undefined;
  if (query.mode === 'events') append([[...(bucket ? [bucket.label] : []), ...columns.map(rawEventColumnLabel)]]);
  let cursor: string | undefined;
  let outcomeView: string | undefined;
  const cursors = new Set<string>();
  try {
    do {
      active.throwIfAborted();
      const page = await workflowEventsRequest('query', { ...query, cursor, outcomeView, limit: 100 }, active);
      outcomeView = page.outcomeView;
      active.throwIfAborted();
      if (page.truncated)
        throw new Error(
          'The query has more summary groups than can be exported. Use larger time buckets or narrow the query.',
        );
      if (query.mode === 'summary') {
        const table = summaryTable(query, page.groups);
        append([table.headers, ...table.cells]);
        break;
      }
      append(
        page.rows.map((row) => [
          ...(bucket ? [bucket.format(row.bucketStart!)] : []),
          ...columns.map((column) => csvCell(workflowEventColumnValue(row, column))),
        ]),
      );
      cursor = page.nextCursor ?? undefined;
      if (cursor && (!page.rows.length || cursors.has(cursor)))
        throw new Error('CSV pagination did not advance. Try again.');
      if (cursor) cursors.add(cursor);
    } while (cursor);
    active.throwIfAborted();
    return finish();
  } catch (error) {
    if (deadline.aborted && !signal.aborted)
      throw new Error('CSV export took too long. Narrow the query and try again.');
    throw error;
  }
}

export function csvWriter() {
  const chunks: BlobPart[] = ['\uFEFF'];
  const encoder = new TextEncoder();
  let bytes = 3;
  const append = (rows: unknown[][]) => {
    const chunk = encoder.encode(
      stringify(rows, {
        record_delimiter: '\r\n',
        // Escape untrusted text as literals without turning negative numbers into text.
        cast: {
          string: (value) => (/^(?:\s*[=+\-@\uFF1D\uFF0B\uFF0D\uFF20]|[\t\r])/u.test(value) ? `'${value}` : value),
        },
      }),
    );
    bytes += chunk.byteLength;
    if (bytes > MAX_CSV_BYTES) throw new Error('CSV exceeds 32 MiB. Narrow the query and try again.');
    chunks.push(chunk);
  };
  return { append, finish: () => new Blob(chunks, { type: 'text/csv;charset=utf-8' }) };
}

// Preserve numbers for spreadsheet import. Only untrusted strings need formula escaping.
function csvCell(value: unknown) {
  if (value === noMatch) return 'No match';
  if (value === undefined) return 'Missing';
  return typeof value === 'number' || typeof value === 'string' ? value : JSON.stringify(value);
}

// Export one complete, freshly authorized snapshot. Yield periodically so closing the modal cancels formatting too.
export async function prepareCombinedEventsCsv(q: CombineQuery, signal: AbortSignal): Promise<Blob> {
  const active = AbortSignal.any([signal, AbortSignal.timeout(EXPORT_TIMEOUT_MS)]);
  const result = await requestCombinedEvents(q, active);
  active.throwIfAborted();
  const writer = csvWriter();
  const bucket = timeBucketColumn(q.timeBucket);
  writer.append([[...(bucket ? [bucket.label] : []), ...q.columns.map((c) => c.label)]]);
  const columns = combineColumns(q);
  for (let i = 0; i < result.rows.length; i += 50) {
    if (i && i % 250 === 0) await new Promise<void>((resolve) => setTimeout(resolve, 0));
    active.throwIfAborted();
    writer.append(
      result.rows
        .slice(i, i + 50)
        .map((r) => [
          ...(bucket ? [bucket.format(r.bucketStart!)] : []),
          ...columns.map((column) => csvCell(column.value(r))),
        ]),
    );
  }
  active.throwIfAborted();
  return writer.finish();
}
