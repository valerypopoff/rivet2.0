import type { ComponentProps } from 'react';
import {
  allowedStatistics,
  propertyInfo,
  statistics,
  type AnalysisProperty,
  type NamedEntity,
  type Statistic,
} from '../../studio-server-shared/workflow-events-analytics';
import { type AnalysisDraft, type AnalysisFields, measurementError, propertyNames } from './entityAnalytics';
import { encodeEventField } from './workflowEventFields';
import { WorkflowEventSelect } from './WorkflowEventSelect';
import { contributorNames, measurementPhrases, summaryPhrase } from './entityReportText';

function Term({ text, ...props }: ComponentProps<typeof WorkflowEventSelect> & { text?: string }) {
  return (
    <WorkflowEventSelect
      {...props}
      className="analytics-term"
      menuMinWidth={props.searchable ? 288 : 196}
      formatOptionLabel={(option, { context }) =>
        context === 'value' ? <span title={option.label}>{text ?? option.label}</span> : option.label
      }
    />
  );
}

export function EntityMeasurements({
  draft: d,
  fields,
  entities,
  update,
}: {
  draft: AnalysisDraft;
  fields: AnalysisFields;
  entities: NamedEntity[];
  update: (change: Partial<AnalysisDraft>) => void;
}) {
  const fieldOptions = fields.map(({ name: value, label, type }) => ({ value, label, type }));
  const selectedField = fieldOptions.find((o) => o.value === d.input);
  const type = selectedField?.type;
  const { unit, input, usesGaps, kind } = propertyInfo(d.property, type);
  const named = entities.map((e) => ({ value: encodeEventField(e.field), label: e.name }));
  const selected = named.find((o) => o.value === d.entity);
  const entity = contributorNames(selected?.label);
  const many = unit === 'entity' ? entity.many : unit + 's';
  const identifiers = new Set(named.map((o) => o.value));
  const group = fieldOptions.find((o) => o.value === d.breakdown);
  const groupEntity = named.find((o) => o.value === d.breakdown);
  const groupFields = fieldOptions.filter((o) => !identifiers.has(o.value));
  const groupLabels = new Set(['No grouping', ...groupFields.map((o) => o.label)]);
  const subject = unit === 'event' ? 'events' : unit === 'interval' ? 'intervals' : d.entity;

  // Keep the data prefix when shortening a path would make it look like metadata.
  function fieldText(label?: string) {
    const path = label?.replace(/^Data: /, '');
    return fieldOptions.some((o) => o.label === path) ? label : path;
  }

  function selectProperty(property: AnalysisProperty, field = d.input, entity = d.entity) {
    if (property === d.property && field === d.input && entity === d.entity) return;
    const fieldType = fieldOptions.find((o) => o.value === field)?.type;
    const info = propertyInfo(property, fieldType);
    if (info.input === 'none' || (info.input === 'number' && fieldType !== 'number')) field = '';
    const choices = allowedStatistics(property, fieldType);
    // A field-dependent summary can only be resolved once its field is chosen.
    const statistic = d.property === 'events' ? 'average' : d.statistic;
    update({
      property,
      input: field,
      entity,
      statistic: info.kind && !choices.includes(statistic) ? choices[0]! : statistic,
      previousGap: unit === 'entity' && usesGaps ? d.property : d.previousGap,
    });
  }

  function chooseSubject(value: string) {
    if (value === subject) return;
    // Keep the history choice in the draft. Event queries omit it.
    if (value === 'events') selectProperty('events', '');
    else if (value === 'intervals')
      selectProperty('elapsed', '', d.entity || (named.length === 1 ? named[0]!.value : ''));
    else if (unit === 'entity') update({ entity: value });
    else selectProperty(d.property === 'elapsed' ? d.previousGap ?? 'avgGap' : 'count', '', value);
  }

  const [before, action, link] = measurementPhrases[d.property];
  const summaries = allowedStatistics(d.property, type);
  const [verb, summary, beforeName, afterName] = summaries.includes(d.statistic) ? summaryPhrase(d.statistic) : [];
  const countEvents = d.property === 'events';
  const showSummary = !countEvents && kind;
  const per = unit !== 'event' ? ' for each ' : d.property === 'time' ? ' of each ' : ' from each ';
  let error = measurementError(d, type);
  if (unit !== 'event' && !selected) {
    error = named.length
      ? 'Choose an entity to keep event histories separate.'
      : 'Add an entity above to group events into histories.';
  }
  if (d.breakdown && !group) error = 'Choose an available grouping field.';

  return (
    <div className="analytics-sentence" role="group" aria-label="Report sentence">
      <div>
        {d.breakdown && (groupEntity ? 'For each ' : 'For each value of ')}
        <Term
          label="Group results by"
          searchable
          value={d.breakdown}
          text={!d.breakdown ? 'Overall' : groupEntity?.label ?? fieldText(group?.label)}
          placeholder="choose a group"
          onChange={(breakdown) => update({ breakdown })}
          options={[
            { value: '', label: 'No grouping' },
            ...named.map((o) => (groupLabels.has(o.label) ? { ...o, label: o.label + ' (entity)' } : o)),
            ...groupFields,
          ]}
        />
        , {before && before + ' '}
        <Term
          label="What to measure"
          searchable
          value={d.property}
          text={action}
          options={propertyNames
            .filter((p) => propertyInfo(p).unit === unit)
            .map((value) => ({ value, label: propertyInfo(value).label }))}
          onChange={(value) => selectProperty(value as AnalysisProperty)}
        />
        {input !== 'none' && (
          <>
            {' '}
            {link}{' '}
            <Term
              label="Field to measure"
              searchable
              value={d.input}
              text={fieldText(selectedField?.label)}
              placeholder={input === 'number' ? 'choose a numeric field' : 'choose a field'}
              options={input === 'number' ? fieldOptions.filter((o) => o.type === 'number') : fieldOptions}
              onChange={(field) => selectProperty(d.property, field)}
            />
          </>
        )}
        {countEvents ? ' ' : per}
        <Term
          label="One contribution per"
          searchable
          value={subject}
          text={countEvents ? 'events' : unit === 'entity' ? entity.one : unit}
          placeholder="entity"
          onChange={chooseSubject}
          options={[
            ...named.map((o) => (/^(event|interval)$/i.test(o.label) ? { ...o, label: o.label + ' (entity)' } : o)),
            { value: 'intervals', label: 'Interval', isDisabled: !named.length },
            { value: 'events', label: 'Event' },
          ]}
        />
        {unit === 'interval' && (
          <>
            {' '}
            within each{' '}
            <Term
              label="Within each"
              searchable
              value={d.entity}
              text={entity.one}
              placeholder="entity"
              onChange={(entity) => update({ entity })}
              options={named}
            />
          </>
        )}
        {showSummary ? (
          <>
            ,{' '}
            <div className="analytics-summary">
              then {verb && verb + ' '}
              <Term
                label={`Across ${many}, show`}
                value={d.statistic}
                text={summary}
                placeholder="choose a summary"
                onChange={(v) => update({ statistic: v as Statistic })}
                options={summaries.map((value) => ({ value, label: statistics[value] }))}
              />
              {beforeName}
              {summary && (unit === 'entity' && !entity.generic ? <code>{many}</code> : many)}
              {afterName}.
            </div>
          </>
        ) : (
          '.'
        )}
      </div>
      {usesGaps && (
        <>
          <div>
            <Term
              label="Pauses"
              value={d.gapMinutes === null ? 'all' : 'limit'}
              options={[
                { value: 'all', label: 'Include all pauses' },
                { value: 'limit', label: 'Ignore pauses' },
              ]}
              onChange={(v) => update({ gapMinutes: v === 'all' ? null : d.gapMinutes ?? '' })}
            />
            {d.gapMinutes !== null && (
              <>
                {' '}
                of{' '}
                <input
                  aria-label="Ignore pauses of this many minutes or longer"
                  type="number"
                  min="0"
                  step="any"
                  value={d.gapMinutes}
                  onChange={(e) => update({ gapMinutes: e.target.value })}
                />{' '}
                {Number(d.gapMinutes) === 1 ? 'minute' : 'minutes'} or longer
              </>
            )}
            .
          </div>
          <p className="analytics-help">
            Each interval uses the recording times of two consecutive events in the same history.
          </p>
        </>
      )}
      {error && (
        <p className="analytics-help" role="status">
          {error}
        </p>
      )}
    </div>
  );
}
