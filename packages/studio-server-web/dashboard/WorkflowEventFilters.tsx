import type { ComponentProps } from 'react';
import type { WorkflowEventQueryDraft } from './workflowEventsQuery';
import { EventConditions } from './EventConditions';
import { WorkflowEventCustomFields } from './WorkflowEventCustomFields';
import { WorkflowEventSelect } from './WorkflowEventSelect';
import { WorkflowEventsSection } from './WorkflowEventsSection';
import 'react-querybuilder/dist/query-builder.css';

const sources = ['published-endpoint', 'editor-server', 'web-app-action', 'scheduled', 'evaluation'];

type Filters = Pick<WorkflowEventQueryDraft, 'eventName' | 'source' | 'projectId' | 'filters'>;
type Props = ComponentProps<typeof WorkflowEventCustomFields> & {
  draft: Filters;
  eventNames: string[];
  options: ComponentProps<typeof EventConditions>['fields'];
  change: (patch: Partial<Filters>) => void;
};

export function WorkflowEventFilters({ draft, eventNames, options, change, ...custom }: Props) {
  return (
    <>
      <WorkflowEventsSection title="Filters">
        <div className="workflow-events-controls workflow-events-filters">
          <label>
            Source
            <WorkflowEventSelect
              label="Source"
              value={draft.source}
              onChange={(value) => change({ source: value })}
              options={[
                { value: '', label: 'All sources' },
                ...sources.map((source) => ({ value: source, label: source })),
                ...(draft.source && !sources.includes(draft.source)
                  ? [{ value: draft.source, label: draft.source }]
                  : []),
              ]}
            />
          </label>
          <label>
            Event name
            <input
              list="workflow-event-names"
              value={draft.eventName}
              onChange={(e) => change({ eventName: e.target.value })}
              placeholder="All events"
            />
          </label>
          <datalist id="workflow-event-names">
            {eventNames.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
          <label>
            Project ID
            <input
              value={draft.projectId}
              onChange={(e) => change({ projectId: e.target.value })}
              placeholder="All projects"
            />
          </label>
        </div>
      </WorkflowEventsSection>
      <WorkflowEventCustomFields {...custom} />
      <WorkflowEventsSection title="Event conditions" storageLabel="Conditions" className="workflow-events-conditions">
        <EventConditions fields={options} query={draft.filters} onChange={(v) => change({ filters: v })} />
      </WorkflowEventsSection>
    </>
  );
}
