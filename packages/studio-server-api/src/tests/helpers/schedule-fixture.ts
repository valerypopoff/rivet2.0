import type { ScheduledRunDraft } from '@valerypopoff/rivet-studio-server-shared/scheduled-run-types.js';

export const initial = Date.parse('2026-01-01T00:00:00Z');

export const draft = (overrides: Partial<ScheduledRunDraft> = {}): ScheduledRunDraft => ({
  name: 'Daily work',
  description: '',
  projectId: 'project-a',
  version: 'latest',
  enabled: true,
  timeZone: 'UTC',
  schedule: { kind: 'interval', minutes: 1, anchor: new Date(initial + 60_000).toISOString() },
  record: true,
  timeoutMinutes: 5,
  missed: 'skip',
  ...overrides,
});
