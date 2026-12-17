import { WEB_APP_PUBLIC_ACCESS } from '../../studio-server-shared/workflow-types';
import type { WorkflowProjectItem, WorkflowProjectStatus, WorkflowProjectWebAppSummary } from './types';

export const ENDPOINT_NAME_PATTERN = /^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/;

const WORKFLOW_PROJECT_STATUS_LABELS: Record<WorkflowProjectStatus, string> = {
  unpublished: 'Unpublished',
  published: 'Published',
  unpublished_changes: 'Unpublished changes',
};

export function getWorkflowProjectStatusLabel(status: WorkflowProjectStatus): string {
  return WORKFLOW_PROJECT_STATUS_LABELS[status];
}

export function isWorkflowProjectFullyUnpublished(project: WorkflowProjectItem): boolean {
  return project.settings.status === 'unpublished' && (project.settings.publishedWebApps?.length ?? 0) === 0;
}

export function validateEndpointName(endpointName: string, duplicateProjectFileName: string | null): string | null {
  const trimmedEndpointName = endpointName.trim();
  if (!trimmedEndpointName) {
    return 'Endpoint name is required to publish.';
  }

  if (!ENDPOINT_NAME_PATTERN.test(trimmedEndpointName)) {
    return 'Endpoint name must contain only letters, numbers, and hyphens.';
  }

  if (duplicateProjectFileName) {
    return `Endpoint name is already used by ${duplicateProjectFileName}.`;
  }

  return null;
}

export function formatLastPublishedAtLabel(
  status: WorkflowProjectStatus,
  lastPublishedAt: string | null | undefined,
): string | null {
  if (status === 'unpublished' || !lastPublishedAt) {
    return null;
  }

  const publishedAtDate = new Date(lastPublishedAt);
  if (Number.isNaN(publishedAtDate.getTime())) {
    return null;
  }

  return `Last published on ${new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(publishedAtDate)}`;
}

export function parseWebAppAllowedEmailDraft(value: string): string[] {
  const seen = new Set<string>();
  const emails: string[] = [];
  for (const rawEmail of value.split(/[\n,;]/)) {
    const email = rawEmail.trim().toLowerCase();
    if (!email || seen.has(email)) {
      continue;
    }

    seen.add(email);
    emails.push(email);
  }

  return emails;
}

export function webAppAccessFields(allowedEmails: readonly string[] = []) {
  return {
    emails: allowedEmails.filter((email) => email !== WEB_APP_PUBLIC_ACCESS).join('\n'),
    publicAccess: allowedEmails.includes(WEB_APP_PUBLIC_ACCESS),
  };
}

export function webAppAccessForm(webApp: WorkflowProjectWebAppSummary, emails: string, publicAccess: boolean) {
  const saved = webAppAccessFields(webApp.allowedEmails);
  const parsed = parseWebAppAllowedEmailDraft(emails);
  const invalid = parsed.find((email) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email));
  const error = invalid === WEB_APP_PUBLIC_ACCESS
    ? 'Remove *@* and use the Allow public access checkbox instead.'
    : invalid ? `Invalid email: ${invalid}` : null;
  return {
    emails,
    publicAccess,
    error,
    changed: publicAccess !== saved.publicAccess || parsed.join('\n') !== saved.emails,
    update: { uiGraphId: webApp.uiGraphId, allowedEmails: publicAccess ? [...parsed, WEB_APP_PUBLIC_ACCESS] : parsed },
  };
}

export function carryEditedWebAppDrafts<T extends string | boolean>(
  drafts: Record<string, T>,
  previousServerValues: Record<string, T>,
  nextServerValues: Record<string, T>,
  normalize: (value: T) => T = (value) => value,
): Record<string, T> {
  return Object.fromEntries(
    Object.entries(nextServerValues).map(([id, value]) => [
      id,
      // Carry only values the user edited, including an unchecked public access box.
      Object.hasOwn(previousServerValues, id) && Object.hasOwn(drafts, id) && normalize(drafts[id]!) !== previousServerValues[id]
        ? drafts[id]!
        : value,
    ]),
  );
}
