import {
  allowedStatistics,
  propertyInfo,
  statistics,
  type AnalysisProperty,
  type NamedEntity,
  type ScalarType,
  type Statistic,
} from '../../studio-server-shared/workflow-events-analytics';
import { type AnalysisDraft, type AnalysisFields, propertyNames } from './entityAnalytics';
import { encodeEventField } from './workflowEventsQuery';
import { WorkflowEventSelect } from './WorkflowEventSelect';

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
  const types = new Map(fields.map((f) => [f.name, f.type]));
  const type = types.get(d.input);
  const { unit, input, usesGaps } = propertyInfo(d.property, type);
  const named = entities.map((e) => ({ value: encodeEventField(e.field), label: e.name }));
  const selected = named.find((o) => o.value === d.entity);
  const options = fields.map((f) => ({ value: f.name, label: f.label }));
  const identifiers = new Set(named.map((o) => o.value));
  const subjects = unit === 'event' ? 'events' : unit === 'interval' ? 'intervals' : d.entity;

  const measures = (t: ScalarType | undefined) =>
    propertyNames.filter((key) => {
      const p = propertyInfo(key);
      return p.unit === unit && p.input !== 'none' && (p.input === 'any' || t === 'number');
    });
  const selectProperty = (property: AnalysisProperty, field = '', entity = d.entity) => {
    const choices = allowedStatistics(property, types.get(field));
    const keepStatistic = choices.includes(d.statistic) && d.property !== 'events';
    update({
      property,
      input: field,
      entity,
      statistic: keepStatistic ? d.statistic : choices[0]!,
      gapMinutes: propertyInfo(property).usesGaps ? d.gapMinutes : '',
    });
  };
  const chooseSubject = (value: string) => {
    if (value === subjects) return;
    if (value === 'events') selectProperty('events', '', '');
    else if (value === 'intervals') selectProperty('elapsed', '', selected?.value ?? named[0]?.value ?? '');
    else if (unit === 'entity') update({ entity: value });
    else selectProperty('count', '', value);
  };
  const chooseProperty = (value: string) => {
    if (types.has(value)) {
      const available = measures(types.get(value));
      selectProperty(available.includes(d.property) ? d.property : available[0]!, value);
    } else selectProperty(value as AnalysisProperty);
  };
  const propertyOption = (key: AnalysisProperty) => ({ value: key, label: propertyInfo(key).label });
  return (
    <>
      <div className="workflow-events-controls analytics-measures">
        <label>
          Analyze
          <WorkflowEventSelect
            label="Analyze"
            value={subjects}
            onChange={chooseSubject}
            options={[
              { value: 'events', label: 'Events' },
              ...named,
              { value: 'intervals', label: 'Intervals', isDisabled: !named.length },
            ]}
          />
        </label>
        {unit === 'interval' && (
          <label>
            Within
            <WorkflowEventSelect
              label="Within"
              value={d.entity}
              onChange={(entity) => update({ entity })}
              options={named}
            />
          </label>
        )}
        <label>
          Property
          <WorkflowEventSelect
            label="Property"
            searchable
            value={input === 'none' ? d.property : d.input}
            onChange={chooseProperty}
            options={[
              ...propertyNames
                .filter((key) => propertyInfo(key).unit === unit && propertyInfo(key).input === 'none')
                .map(propertyOption),
              ...options,
            ]}
          />
        </label>
        {input !== 'none' && unit !== 'event' && (
          <label>
            Measure
            <WorkflowEventSelect
              label="Measure"
              value={d.property}
              onChange={(v) => selectProperty(v as AnalysisProperty, d.input)}
              options={measures(type).map(propertyOption)}
            />
          </label>
        )}
        {d.property !== 'events' && (
          <label>
            Show
            <WorkflowEventSelect
              label="Show"
              value={d.statistic}
              onChange={(v) => update({ statistic: v as Statistic })}
              options={allowedStatistics(d.property, type).map((value) => ({ value, label: statistics[value] }))}
            />
          </label>
        )}
        <label>
          Break down by
          <WorkflowEventSelect
            label="Break down by"
            searchable
            value={d.breakdown}
            onChange={(breakdown) => update({ breakdown })}
            options={[
              { value: '', label: 'No breakdown' },
              ...named,
              ...options.filter((o) => !identifiers.has(o.value)),
            ]}
          />
        </label>
      </div>
      {usesGaps && (
        <div className="workflow-events-controls">
          <label>
            Ignore pauses of this many minutes or longer
            <input
              type="number"
              min="0"
              step="any"
              placeholder="Include all pauses"
              value={d.gapMinutes}
              onChange={(e) => update({ gapMinutes: e.target.value })}
            />
          </label>
        </div>
      )}
      <p className="analytics-help">
        {unit === 'event'
          ? 'Each matching event contributes once.'
          : unit === 'interval'
            ? `Each consecutive pair of matching events within the same ${selected?.label ?? 'entity'} contributes once.`
            : `Each ${selected?.label ?? 'entity'} contributes one value${usesGaps ? ' calculated from its own intervals' : ''}.`}
        {d.breakdown && ' Each group is analyzed separately.'}
        {usesGaps && ' Gaps use event recording times. Histories with fewer than two events have no gaps.'}
      </p>
    </>
  );
}
