import {
  isWebAppEmail,
  normalizeWebAppAllowedEmails,
  WEB_APP_AUTH_SLUG,
  WEB_APP_PUBLIC_ACCESS,
} from '../../studio-server-shared/workflow-types';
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

type WebAppSlugSource = Pick<WorkflowProjectWebAppSummary, 'uiGraphId' | 'name' | 'publishedSlug'>;

function slugify(value: string): string {
  return value
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
}

export function createInitialWebAppSlugDrafts(webApps: readonly WebAppSlugSource[]): Record<string, string> {
  // Allocate suggestions only after reserving every saved URL, regardless of row order.
  const taken = new Set([WEB_APP_AUTH_SLUG]);
  for (const app of webApps) {
    if (app.publishedSlug) taken.add(app.publishedSlug.toLowerCase());
  }
  return Object.fromEntries(
    webApps.map(({ uiGraphId, name, publishedSlug }) => {
      if (publishedSlug) return [uiGraphId, publishedSlug];
      const base = slugify(name) || slugify(uiGraphId) || 'web-app';
      let slug = base;
      for (let suffix = 2; taken.has(slug); suffix += 1) slug = `${base}-${suffix}`;
      taken.add(slug);
      return [uiGraphId, slug];
    }),
  );
}

export function validateWebAppSlugs(
  webApps: readonly WorkflowProjectWebAppSummary[],
  drafts: Record<string, string>,
): Record<string, string> {
  const errors: Record<string, string> = Object.create(null);
  const owners = new Map<string, WorkflowProjectWebAppSummary>();
  for (const app of webApps) {
    if (app.publishedSlug) owners.set(app.publishedSlug.toLowerCase(), app);
  }
  for (const app of webApps) {
    if (app.isMissingFromProject) continue;
    const id = app.uiGraphId;
    const slug = (drafts[id] ?? '').trim().toLowerCase();
    const owner = owners.get(slug);
    if (!slug) errors[id] = 'Web app URL slug is required.';
    else if (!ENDPOINT_NAME_PATTERN.test(slug))
      errors[id] = 'URL slug must contain only letters, numbers, and hyphens.';
    else if (slug === WEB_APP_AUTH_SLUG) errors[id] = 'The URL slug "auth" is reserved for sign-in.';
    else if (owner && owner.uiGraphId !== id) errors[id] = `URL slug is already used by ${owner.name}.`;
    else owners.set(slug, app);
  }
  return errors;
}

export function webAppAccessFields(allowedEmails: readonly string[] = []) {
  return {
    emails: allowedEmails.filter((email) => email !== WEB_APP_PUBLIC_ACCESS).join('\n'),
    publicAccess: allowedEmails.includes(WEB_APP_PUBLIC_ACCESS),
  };
}

export function webAppAccessForm(webApp: WorkflowProjectWebAppSummary, emails: string, publicAccess: boolean) {
  const saved = webAppAccessFields(webApp.allowedEmails);
  const parsed = normalizeWebAppAllowedEmails(emails);
  const invalid = parsed.find((email) => !isWebAppEmail(email));
  const error =
    invalid === WEB_APP_PUBLIC_ACCESS
      ? 'Remove *@* and use the Allow public access checkbox instead.'
      : invalid
        ? `Invalid email: ${invalid}`
        : null;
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
      Object.hasOwn(previousServerValues, id) &&
      Object.hasOwn(drafts, id) &&
      normalize(drafts[id]!) !== previousServerValues[id]
        ? drafts[id]!
        : value,
    ]),
  );
}
