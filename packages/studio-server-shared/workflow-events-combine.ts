import type { EventLookback, EventTimeBucket, WorkflowEventField, WorkflowEventRule } from './workflow-events-types.js';

export type CombineField = WorkflowEventField | { kind: 'time' | 'matchCount' };
export type CombineRef = { alias: string; field: CombineField };
export type CombineConditions<F> =
  | (Omit<WorkflowEventRule, 'field'> & { field: F })
  | { combinator: 'and' | 'or'; rules: CombineConditions<F>[] };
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
  filter?: CombineConditions<WorkflowEventField>;
  fields: Array<{ field: WorkflowEventField; type: 'string' | 'number' | 'boolean' }>;
};
export type CombineQuery = {
  mode: 'combine';
  timeBucket?: EventTimeBucket;
  from: string;
  to: string;
  match: 'run' | 'fields';
  sources: CombineSource[];
  columns: Array<CombineRef & { label: string }>;
  filter?: CombineConditions<CombineRef>;
};
// An empty cell is missing. Match counts distinguish a missing field from an absent event.
export type CombineCell = [] | [unknown];
export type CombineRow = { bucketStart?: string; counts: number[]; cells: CombineCell[] };
export type CombineResult = { mode: 'combine'; queriedAt: string; rows: CombineRow[]; invalidKeys: number[] };
export type SavedCombineQueries = {
  queries: Array<{ id: string; name: string; last?: EventLookback; definition: CombineQuery }>;
};
