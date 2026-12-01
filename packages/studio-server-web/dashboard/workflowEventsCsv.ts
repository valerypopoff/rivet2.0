import { stringify } from 'csv-stringify/browser/esm/sync';
import type { WorkflowEventColumn, WorkflowEventQuery } from '../../studio-server-shared/workflow-events-types';
import { workflowEventsRequest } from './workflowEventsApi';
import { workflowEventColumnLabel, workflowEventColumnValue, workflowEventGroupLabel } from './workflowEventColumns';
import { isWorkflowEventRunField } from '../../studio-server-shared/workflow-events-types';

const MAX_CSV_BYTES = 32 * 1024 * 1024;
const EXPORT_TIMEOUT_MS = 120_000;

/** Fetch sequential bounded pages; never publish a partial or failed export. */
export async function prepareWorkflowEventsCsv(
  query: WorkflowEventQuery,
  columns: WorkflowEventColumn[],
  signal: AbortSignal,
): Promise<Blob> {
  if (query.mode === 'events' && !columns.length) throw new Error('Choose at least one column to export.');
  query = {
    ...query,
    ...(query.mode === 'events' &&
    columns.some((column) => typeof column !== 'string' && isWorkflowEventRunField(column))
      ? { includeRunMetadata: true }
      : {}),
  };
  const deadline = AbortSignal.timeout(EXPORT_TIMEOUT_MS);
  const active = AbortSignal.any([signal, deadline]);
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
  const cell = (value: unknown): unknown =>
    value === undefined
      ? 'Missing'
      : value === null || typeof value === 'boolean' || typeof value === 'object'
        ? JSON.stringify(value)
        : value;
  append([
    query.mode === 'events'
      ? columns.map((column) =>
          typeof column !== 'string' && column.kind === 'metadata' && column.name === 'runDurationMs'
            ? 'Run time (ms)'
            : workflowEventColumnLabel(column),
        )
      : ['Group', 'Count'],
  ]);
  let cursor: string | undefined;
  let outcomeView: string | undefined;
  const cursors = new Set<string>();
  try {
    do {
      active.throwIfAborted();
      const page = await workflowEventsRequest('query', { ...query, cursor, outcomeView, limit: 100 }, active);
      outcomeView = page.outcomeView;
      active.throwIfAborted();
      if (page.truncated) throw new Error('The query has more summary groups than can be exported. Narrow the query.');
      if (query.mode === 'summary') {
        append(page.groups.map((group) => [workflowEventGroupLabel(group.keys), group.count]));
        break;
      }
      append(page.rows.map((row) => columns.map((column) => cell(workflowEventColumnValue(row, column)))));
      cursor = page.nextCursor ?? undefined;
      if (cursor && (!page.rows.length || cursors.has(cursor)))
        throw new Error('CSV pagination did not advance. Try again.');
      if (cursor) cursors.add(cursor);
    } while (cursor);
    active.throwIfAborted();
    return new Blob(chunks, { type: 'text/csv;charset=utf-8' });
  } catch (error) {
    if (deadline.aborted && !signal.aborted)
      throw new Error('CSV export took too long. Narrow the query and try again.');
    throw error;
  }
}
