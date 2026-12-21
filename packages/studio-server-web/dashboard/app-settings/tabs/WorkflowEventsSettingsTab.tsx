import { useState } from 'react';
import { eventTimeZoneOptions, readEventTimeZone, saveEventTimeZone } from '../../workflowEventTimeZone';
import { WorkflowEventSelect } from '../../WorkflowEventSelect';
import { ModeButton, ModeGroup } from '../SettingsControls';
import TextField from '@atlaskit/textfield';
import type { useWorkflowEventSettingsForm } from '../useWorkflowEventSettingsForm';

export function WorkflowEventsSettingsTab({ events }: { events: ReturnType<typeof useWorkflowEventSettingsForm> }) {
  const [zone, setZone] = useState(readEventTimeZone);
  const [storageError, setStorageError] = useState(false);
  function select(enabled: boolean) {
    events.setForm((current) => ({ ...current, enabled }));
    events.clearFeedback();
  }
  return (
    <div className="project-settings-tab-panel" role="tabpanel">
      <section className="app-settings-section" aria-label="Workflow events">
        <div className="app-settings-field" aria-busy={events.controlsDisabled}>
          <span className="app-settings-field-label">Event recording</span>
          <ModeGroup label="Event recording">
            <ModeButton active={!events.form.enabled} disabled={events.controlsDisabled} onClick={() => select(false)}>
              Disabled
            </ModeButton>
            <ModeButton active={events.form.enabled} disabled={events.controlsDisabled} onClick={() => select(true)}>
              Enabled
            </ModeButton>
          </ModeGroup>
          <span className="app-settings-field-help">
            Allow Record workflow event nodes in Server-executed workflows to save structured events. Save to apply this
            setting across the server without restarting.
          </span>
          <span className="app-settings-field-help">
            Disabling stops new events. Previously stored events remain available in Workflow events until their
            retention period expires. Workflow execution continues when event recording is disabled.
          </span>
        </div>
        <label className="app-settings-field">
          <span className="app-settings-field-label">Days retained</span>
          <TextField
            aria-label="Days retained"
            type="number"
            min={1}
            max={3650}
            step={1}
            value={events.form.retentionDays}
            isDisabled={events.controlsDisabled}
            onChange={(event) => {
              const retentionDays = event.currentTarget.value;
              events.setForm((current) => ({ ...current, retentionDays }));
              events.clearFeedback();
            }}
          />
          <span className="app-settings-field-help">
            Keep events for 1–3650 days. Save to apply without restarting. Reducing this value allows older events to be
            deleted by background cleanup, even when event recording is disabled.
          </span>
        </label>
      </section>
      <section className="app-settings-section" aria-label="Viewing analytics">
        <div className="app-settings-field">
          <span className="app-settings-field-label">Analytics time zone</span>
          <WorkflowEventSelect
            label="Analytics time zone"
            options={eventTimeZoneOptions}
            value={zone}
            searchable
            onChange={(value) => {
              try {
                saveEventTimeZone(value);
                setZone(value);
                setStorageError(false);
              } catch {
                setStorageError(true);
              }
            }}
          />
          <span className="app-settings-field-help">
            Applies immediately in this browser to dates, results and time splits in Workflow events. Automatic uses
            local dates, UTC timestamps and each query’s saved time zone. Stored events are unchanged.
          </span>
          {storageError && <span role="alert">This browser could not save the time zone.</span>}
        </div>
      </section>
    </div>
  );
}
