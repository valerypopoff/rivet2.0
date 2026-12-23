import type {
  EventLookback,
  EventTimeBucket,
  WorkflowEventField,
  WorkflowEventFilter,
  TypedField,
} from './workflow-events-types.js';

export type CombineField = WorkflowEventField | { kind: 'time' | 'matchCount' };
export type CombineRef = { alias: string; field: CombineField };
export type CombineSelector =
  | { kind: 'event'; eventName: string }
  | { kind: 'node'; projectId: string; graphId: string; nodeId: string };
export type CombineSource = {
  id: string;
  label: string;
  selector: CombineSelector;
  pick: 'first' | 'latest' | 'all';
  required: boolean;
  keys: WorkflowEventField[];
  filter?: WorkflowEventFilter;
  fields: TypedField[];
};
export type CombineQuery = {
  mode: 'combine';
  timeBucket?: EventTimeBucket;
  from: string;
  to: string;
  match: 'run' | 'fields';
  sources: CombineSource[];
  columns: Array<CombineRef & { label: string }>;
  filter?: WorkflowEventFilter<CombineRef>;
};
// An empty cell is missing. Match counts distinguish a missing field from an absent event.
export type CombineCell = [] | [unknown];
export type CombineRow = { bucketStart?: string; counts: number[]; cells: CombineCell[] };
export type CombineResult = { mode: 'combine'; queriedAt: string; rows: CombineRow[]; invalidKeys: number[] };
export type SavedCombineQueries = {
  queries: Array<{ id: string; name: string; last?: EventLookback; definition: CombineQuery }>;
};

// A missing source is different from a matched event without the selected field.
// Keep the marker out of the wire format and preserve a real match count of zero.
export const noMatch = Symbol('No match');

export function combineColumnSources(query: CombineQuery) {
  return query.columns.map(({ alias }) => query.sources.findIndex((source) => source.id === alias));
}

export function combineColumns(query: CombineQuery, timeZone = '') {
  const sources = combineColumnSources(query);
  return query.columns.map(({ field, label }, index) => {
    const source = sources[index]!;
    const name = query.sources[source]?.label;
    if (field.kind === 'time' && timeZone && timeZone !== 'UTC' && name && label === name + ' · Time (UTC)')
      label = name + ' · Time';
    return {
      field,
      label,
      source,
      value(row: CombineRow) {
        if (field.kind !== 'matchCount' && !row.counts[source]) return noMatch;
        return row.cells[index]![0];
      },
    };
  });
}
