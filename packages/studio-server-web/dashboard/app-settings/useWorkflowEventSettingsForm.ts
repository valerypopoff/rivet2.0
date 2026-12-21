import { useState } from 'react';
import { workflowEventSettingsResource } from '../appSettingsApi';
import { readEventTimeZone, saveEventTimeZone } from '../workflowEventTimeZone';
import { useSettingsFormResource } from './useSettingsFormResource';

const defaultForm = { enabled: false, retentionDays: '30' };

export function useWorkflowEventSettingsForm(enabled: boolean) {
  const [savedZone, setSavedZone] = useState(readEventTimeZone);
  const [zone, setZone] = useState(savedZone);
  const resource = useSettingsFormResource({
    enabled,
    defaultForm,
    resource: workflowEventSettingsResource,
    toForm: (settings) => {
      if (typeof settings.enabled !== 'boolean') throw new Error('Invalid workflow event settings response.');
      if (settings.retentionDays === undefined)
        throw new Error('Event retention requires an updated API server. Update the server and reload Settings.');
      if (!Number.isInteger(settings.retentionDays) || settings.retentionDays < 1 || settings.retentionDays > 3650)
        throw new Error('Invalid workflow event retention setting.');
      return { enabled: settings.enabled, retentionDays: String(settings.retentionDays) };
    },
  });
  const serverChanged =
    resource.form.enabled !== resource.baseline.enabled ||
    resource.form.retentionDays !== resource.baseline.retentionDays;
  return {
    ...resource,
    zone,
    setZone,
    changed: serverChanged || zone !== savedZone,
    controlsDisabled: !resource.loaded || resource.loading || resource.saving,
    revert: () => {
      if (resource.loaded) resource.resetForm();
      setZone(savedZone);
    },
    save: async () => {
      if (serverChanged) {
        const { enabled, retentionDays } = resource.form;
        const saved = await resource.save({ enabled, retentionDays: Number(retentionDays) });
        if (!saved) return undefined;
      }
      if (zone !== savedZone) {
        try {
          saveEventTimeZone(zone);
        } catch {
          const prefix = serverChanged ? 'Server settings saved. ' : '';
          throw new Error(prefix + 'This browser could not save the analytics time zone.');
        }
        setSavedZone(zone);
      }
      return true;
    },
  };
}
