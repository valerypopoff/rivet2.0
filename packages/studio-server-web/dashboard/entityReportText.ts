import {
  statistics,
  type AnalysisProperty,
  type Statistic,
} from '../../studio-server-shared/workflow-events-analytics';

// Preserve acronyms and custom spellings. For non-English or compound names
// we can refer to the IDs without trying to inflect an arbitrary name.
export function contributorNames(name?: string) {
  if (!name) return { one: 'entity', many: 'entities', generic: true };
  // A long name already appears in the picker. Avoid repeating it in the summary.
  if (name.length > 32) return { one: name, many: 'these IDs', generic: true };
  if (/^(event|interval)$/i.test(name)) return { one: `${name} ID`, many: `${name} IDs` };
  if (!/^[A-Za-z][a-z]+$/.test(name)) return { one: name, many: /\bID$/.test(name) ? `${name}s` : `${name} IDs` };
  const one = name.toLowerCase();
  if (one.endsWith('s') && !/(ss|us)$/.test(one)) return { one: name, many: `${name} IDs` };
  if (/[^aeiou]y$/.test(one)) return { one, many: one.slice(0, -1) + 'ies' };
  if (/(s|x|z|ch|sh)$/.test(one)) return { one, many: one + 'es' };
  return { one, many: one + 's' };
}

// Only the middle phrase is editable. Keep the surrounding grammar outside the picker.
type Phrase = [before: string, term: string, after?: string];

export const measurementPhrases: Record<AnalysisProperty, Phrase> = {
  count: ['', 'count events'],
  firstTime: ['find the', 'time of the first event'],
  lastTime: ['find the', 'time of the last event'],
  duration: ['measure the', 'time from first to last event'],
  avgGap: ['find the', 'average time between consecutive events'],
  minGap: ['find the', 'shortest time between consecutive events'],
  maxGap: ['find the', 'longest time between consecutive events'],
  medianGap: ['find the', 'median time between consecutive events'],
  first: ['find the', 'first value', 'of'],
  last: ['find the', 'last value', 'of'],
  max: ['find the', 'highest value', 'of'],
  min: ['find the', 'lowest value', 'of'],
  mean: ['find the', 'average value', 'of'],
  median: ['find the', 'median value', 'of'],
  sum: ['find the', 'sum', 'of'],
  change: ['find the', 'change from first to last', 'in'],
  distinct: ['count the', 'distinct values', 'of'],
  frequent: ['find the', 'most frequent value', 'of'],
  elapsed: ['measure the', 'elapsed time'],
  previous: ['take the', 'earlier value', 'of'],
  current: ['take the', 'later value', 'of'],
  difference: ['find the', 'change from earlier to later', 'in'],
  changed: ['check for a', 'change', 'in'],
  events: ['', 'count'],
  value: ['take the', 'value', 'of'],
  time: ['take the', 'recording time'],
};

export function summaryPhrase(
  statistic: Statistic,
): [verb: string, term: string, beforeName: string, afterName?: string] {
  switch (statistic) {
    case 'count':
      return ['', 'count', ' ', ' with a measurement'];
    case 'distinct':
      return ['count the', 'distinct values', ' across '];
    case 'distribution':
      return ['show the', 'distribution', ' across '];
    default:
      return ['calculate the', statistics[statistic].toLowerCase(), ' across '];
  }
}
