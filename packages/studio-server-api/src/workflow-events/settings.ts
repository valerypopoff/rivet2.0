import path from 'node:path';
import type { WorkflowEventSettings } from '@valerypopoff/rivet-studio-server-shared/app-settings-types.js';
import { requireSettingsRecord } from '../app-settings/schema.js';
import { VersionedSettingsRepository, runOutsideAppSettingsSnapshot } from '../app-settings/settings-repository.js';
import { badRequest, createHttpError } from '../utils/httpError.js';
import { legacyWorkflowEventRetentionDays } from './config.js';

const validRetention = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 3650;

export const workflowEventSettingsRepository = new VersionedSettingsRepository<WorkflowEventSettings>({
  key: 'workflow events',
  currentVersion: 2,
  migrations: { 1: (stored) => ({ ...stored, retentionDays: legacyWorkflowEventRetentionDays() }) },
  optionalRestore: true,
  capturePerRequest: false,
  getPath: () =>
    path.join(
      process.env.RIVET_APP_DATA_ROOT?.trim() || path.resolve(process.cwd(), '../../.data/rivet-app'),
      'settings/workflow-events.json',
    ),
  getDefault: () => ({
    enabled: false,
    retentionDays: legacyWorkflowEventRetentionDays(),
    updatedAt: null,
    source: 'default',
  }),
  parseStored: (stored) => {
    if (typeof stored.enabled !== 'boolean') throw new TypeError('Invalid saved workflow event setting.');
    if (!validRetention(stored.retentionDays)) throw new TypeError('Event retention must be 1–3650 whole days.');
    if (
      stored.updatedAt != null &&
      (typeof stored.updatedAt !== 'string' || !Number.isFinite(Date.parse(stored.updatedAt)))
    )
      throw new TypeError('Invalid workflow event setting update time.');
    return {
      enabled: stored.enabled,
      retentionDays: stored.retentionDays,
      updatedAt: typeof stored.updatedAt === 'string' ? stored.updatedAt : null,
      source: 'app-settings',
    };
  },
  serialize: ({ enabled, retentionDays, updatedAt }) => ({ enabled, retentionDays, updatedAt }),
});

export async function readWorkflowEventSettings(): Promise<WorkflowEventSettings> {
  return (await workflowEventSettingsRepository.read()).value;
}

/** Live cached policy, not the opening request's snapshot. No database read per node. */
export function isWorkflowEventRecordingEnabled(): boolean {
  return readLiveWorkflowEventSettings().enabled;
}

export function readLiveWorkflowEventSettings(): Readonly<WorkflowEventSettings> {
  return runOutsideAppSettingsSnapshot(() => workflowEventSettingsRepository.readSync().value);
}

export async function writeWorkflowEventSettings(
  draft: unknown,
  expectedRevision?: string,
): Promise<WorkflowEventSettings> {
  if (!expectedRevision) throw createHttpError(428, 'Reload workflow event settings before saving.');
  const value = requireSettingsRecord(draft, 'Workflow event settings must be an object.');
  if (
    Object.keys(value).some((key) => key !== 'enabled' && key !== 'retentionDays') ||
    typeof value.enabled !== 'boolean'
  )
    throw badRequest('Provide the enabled boolean and retentionDays.');
  const hasRetention = Object.hasOwn(value, 'retentionDays');
  if (hasRetention && !validRetention(value.retentionDays))
    throw badRequest('Event retention must be 1–3650 whole days.');
  const enabled = value.enabled;
  return (
    await workflowEventSettingsRepository.update(
      (current) => ({
        enabled,
        // Older clients may still save only the recording switch.
        retentionDays: hasRetention ? (value.retentionDays as number) : current.retentionDays,
        updatedAt: new Date().toISOString(),
        source: 'app-settings',
      }),
      expectedRevision,
    )
  ).value;
}
