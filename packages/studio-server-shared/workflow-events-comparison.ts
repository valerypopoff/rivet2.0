import type { CombineQuery, SavedCombineQueries } from './workflow-events-combine.js';
import {
  isComparisonSource,
  maxComparisonSeries,
  type EventComparison,
  type EventComparisonResult,
  type SavedQueryEntry,
  type SavedEventDefinition,
  type SavedWorkflowEventQuery,
  type ComparisonCalculation,
  type ComparisonRows,
} from './workflow-events-types.js';

type Inputs = Pick<EventComparison, 'series' | 'calculations' | 'includeSources'>;
type Series = EventComparison['series'][number];
type Source =
  | { label: string; definition: SavedWorkflowEventQuery['definition'] }
  | { label: string; queryId: string; rows: ComparisonRows; definition: CombineQuery };

export function usesCombinedRows(definition: SavedEventDefinition) {
  return 'series' in definition && definition.series.some((s) => s.rows);
}

export function seriesKey({ queryId, rows }: Series) {
  return rows ? queryId + ':' + rows : queryId;
}

export function rowLabel(query: CombineQuery, rows: ComparisonRows) {
  if (rows === 'all') return 'All rows';
  const base = query.sources[0]!.label;
  return rows === 'only'
    ? base + ' only'
    : base + ' + ' + (query.sources.length === 2 ? query.sources[1]!.label : 'any match');
}

function calculationLabel({ label, operator }: ComparisonCalculation) {
  const name = label.trim();
  return operator === 'percentage' && !/%\)?$/.test(name) ? name + ' (%)' : name;
}

export function calculationIssue({ series, calculations = [], includeSources }: Inputs) {
  if (!calculations.length) return;
  if (calculations.length + (includeSources ? series.length : 0) > maxComparisonSeries)
    return 'Show up to six series. Hide the source queries or remove a calculation.';
  for (const { left, right, label } of calculations) {
    if (!series[left] || !series[right]) return 'Choose both inputs for each calculation.';
    if (!label.trim()) return 'Name each calculation.';
  }
}

export function resolveComparisonSeries(
  input: Inputs,
  queries: SavedQueryEntry[],
  combined: SavedCombineQueries['queries'],
  owner = 'Combine queries',
) {
  const issue = calculationIssue(input);
  if (issue) return issue;
  const { series, calculations = [] } = input;
  if (series.some((s) => !s.queryId)) return 'Choose a saved query for each source.';
  if (new Set(series.map(seriesKey)).size !== series.length)
    return owner + ' needs a different saved summary or row selection for each series.';
  const sources: Source[] = [];
  for (const { queryId, label, rows } of series) {
    if (rows) {
      const source = combined.find((q) => q.id === queryId);
      if (!source) return owner + ' references a missing Combine events query. Remove or replace that source first.';
      const name = source.name + ' · ' + rowLabel(source.definition, rows);
      if (!label?.trim() && name.length > 100) return 'Use a shorter display name for ' + name + '.';
      sources.push({ label: label?.trim() || name, queryId, rows, definition: source.definition });
    } else {
      const source = queries.find((q) => q.id === queryId);
      if (!source) return owner + ' references a missing summary. Remove or replace that source first.';
      if (!isComparisonSource(source.definition))
        return owner + ' requires “' + source.name + '” to remain a Summary without grouping.';
      sources.push({ label: label?.trim() || source.name, definition: source.definition });
    }
  }
  const labels = [...sources.map((s) => s.label), ...calculations.map(calculationLabel)];
  if (new Set(labels.map((name) => name.toLowerCase())).size !== labels.length)
    return 'Use unique series names in ' + owner + '.';
  return sources;
}

// Keep integer counts exact even above Number.MAX_SAFE_INTEGER. Round ratios once, half up.
function calculate({ left, right, operator }: ComparisonCalculation, counts: string[]) {
  const a = BigInt(counts[left]!);
  const b = BigInt(counts[right]!);
  switch (operator) {
    case 'add':
      return String(a + b);
    case 'subtract':
      return String(a - b);
    case 'multiply':
      return String(a * b);
    case 'percentage':
    case 'divide': {
      if (!b) return null;
      const digits = operator === 'percentage' ? 2 : 5;
      const scale = 10n ** BigInt(digits);
      const rounded = (a * scale * (operator === 'percentage' ? 100n : 1n) + b / 2n) / b;
      const decimal = String(rounded % scale)
        .padStart(digits, '0')
        .replace(/0+$/, '');
      return String(rounded / scale) + (decimal ? '.' + decimal : '');
    }
  }
}

export function comparisonValues(result: EventComparisonResult, { calculations, includeSources }: Inputs) {
  if (!calculations?.length) return result;
  return {
    labels: [...(includeSources ? result.labels : []), ...calculations.map(calculationLabel)],
    rows: result.rows.map(({ bucketStart, counts }) => ({
      bucketStart,
      counts: [...(includeSources ? counts : []), ...calculations.map((c) => calculate(c, counts))],
    })),
  };
}
export type ComparisonValues = ReturnType<typeof comparisonValues>;
