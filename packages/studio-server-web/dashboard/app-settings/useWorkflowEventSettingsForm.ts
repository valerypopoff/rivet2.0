import { workflowEventSettingsResource } from '../appSettingsApi';
import { useSettingsFormResource } from './useSettingsFormResource';

const defaultForm = { enabled: false, retentionDays: '30' };

export function useWorkflowEventSettingsForm(enabled: boolean) {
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
  return {
    ...resource,
    changed:
      resource.form.enabled !== resource.baseline.enabled ||
      resource.form.retentionDays !== resource.baseline.retentionDays,
    controlsDisabled: !resource.loaded || resource.loading || resource.saving,
    revert: () => resource.resetForm(),
    save: () => resource.save({ enabled: resource.form.enabled, retentionDays: Number(resource.form.retentionDays) }),
  };
}
