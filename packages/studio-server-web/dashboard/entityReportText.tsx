import { propertyInfo, statistics, type ScalarType } from '../../studio-server-shared/workflow-events-analytics';
import { measurementError, type AnalysisDraft } from './entityAnalytics';

type ReportNames = {
  entity?: string;
  group?: string;
  groupIsEntity: boolean;
  field?: string;
  type?: ScalarType;
};

// Preserve acronyms and custom spellings. For non-English or compound names
// we can refer to the IDs without trying to inflect an arbitrary name.
function contributorNames(name: string) {
  if (/^(event|interval)$/i.test(name)) return { one: `${name} ID`, many: `${name} IDs` };
  if (!/^[A-Za-z][a-z]+$/.test(name)) return { one: name, many: /\bID$/.test(name) ? `${name}s` : `${name} IDs` };
  const one = name.toLowerCase();
  if (one.endsWith('s') && !/(ss|us)$/.test(one)) return { one: name, many: `${name} IDs` };
  if (/[^aeiou]y$/.test(one)) return { one, many: one.slice(0, -1) + 'ies' };
  if (/(s|x|z|ch|sh)$/.test(one)) return { one, many: one + 'es' };
  return { one, many: one + 's' };
}

export function reportWording(d: AnalysisDraft, names: ReportNames) {
  const { property, statistic } = d;
  const { unit, label, usesGaps } = propertyInfo(property);
  const entity = contributorNames(names.entity ?? 'entity');
  const { one, many } = unit === 'entity' ? entity : { one: unit, many: unit + 's' };
  const measureLabel = `For each ${one}, take`;
  const statisticLabel = `Across ${many}, show`;
  const field = <strong>{names.field?.replace(/^Data: /, '')}</strong>;
  const verb = (word: string) => (names.group ? word : word[0]!.toUpperCase() + word.slice(1));

  function contribution() {
    switch (property) {
      case 'events':
      case 'count':
        return `${verb('count')} matching events`;
      case 'value':
        return (
          <>
            {verb('take')} {field} from each matching event
          </>
        );
      case 'time':
        return `${verb('take')} the recording time of each matching event`;
      case 'elapsed':
        return (
          <>
            {verb('measure')} the <strong>elapsed time</strong> between consecutive matching events
          </>
        );
      case 'previous':
      case 'current':
        return (
          <>
            {verb('take')} {field} from the <strong>{property === 'previous' ? 'earlier' : 'later'} event</strong> in
            each consecutive pair
          </>
        );
      case 'difference':
        return (
          <>
            {verb('subtract')} the earlier {field} from the later value for each consecutive pair of events
          </>
        );
      case 'changed':
        return (
          <>
            {verb('check')} whether {field} changed between consecutive matching events
          </>
        );
      case 'duration':
        return `${verb('measure')} the time from the first to the last matching event`;
      case 'firstTime':
      case 'lastTime':
        return (
          <>
            {verb('find')} the time of the <strong>{property === 'firstTime' ? 'first' : 'last'} matching event</strong>
          </>
        );
      case 'avgGap':
      case 'minGap':
      case 'maxGap':
      case 'medianGap': {
        const gap = { avgGap: 'average', minGap: 'shortest', maxGap: 'longest', medianGap: 'median' }[property];
        return (
          <>
            {verb('find')} the <strong>{gap} time</strong> between consecutive matching events
          </>
        );
      }
      case 'change':
        return (
          <>
            {verb('subtract')} the first value of {field} from the last
          </>
        );
      case 'distinct':
        return (
          <>
            {verb('count')} distinct values of {field}
          </>
        );
      case 'sum':
        return (
          <>
            {verb('sum')} {field}
          </>
        );
      default:
        return (
          <>
            {verb('find')} the <strong>{label.toLowerCase()}</strong> of {field}
          </>
        );
    }
  }

  function summary() {
    if (property === 'events') return null;
    switch (statistic) {
      case 'count':
        return `, then count the ${many} with a measurement`;
      case 'distinct':
        return (
          <>
            , then count the <strong>distinct results</strong> across {many}
          </>
        );
      case 'distribution':
        return `, then show how many ${many} contributed each value`;
      default:
        return (
          <>
            , then calculate the <strong>{statistics[statistic].toLowerCase()}</strong> across {many}
          </>
        );
    }
  }

  function description() {
    if (d.breakdown && !names.group) return 'Choose an available grouping field.';
    if (unit !== 'event' && !names.entity) return 'Choose an entity to keep event histories separate.';
    const error = measurementError(d, names.type);
    if (error) return error;
    const minutes = Number(d.gapMinutes);
    return (
      <>
        {names.group && (
          <>
            For each {!names.groupIsEntity && 'value of '}
            <strong>{names.groupIsEntity ? names.group : names.group.replace(/^Data: /, '')}</strong>,{' '}
          </>
        )}
        {contribution()}
        {unit !== 'event' && (
          <>
            {unit === 'interval' ? ' within each ' : ' for each '}
            <strong>{entity.one}</strong>
          </>
        )}
        {summary()}.
        {usesGaps && d.gapMinutes && (
          <>
            {' '}
            Ignore gaps of{' '}
            <strong>
              {minutes} {minutes === 1 ? 'minute' : 'minutes'}
            </strong>{' '}
            or longer.
          </>
        )}
        {usesGaps && ' Gaps use recording times and require at least two matching events.'}
      </>
    );
  }

  return { measureLabel, statisticLabel, description: description() };
}
