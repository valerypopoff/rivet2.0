import type { IncomingMessage } from 'node:http';
import { isTrustedClientRequest } from '../../auth.js';
import { isServerUiAuthRequestAllowed } from '../../server-ui-auth.js';
import {
  getWebAppAuthMode,
  readWebAppOAuthSession,
  resolveWebAppOAuthAccess,
  type WebAppOAuthSession,
} from '../../web-app-oauth.js';
import { getWorkflowExecutionSources, resolveWebAppAccessPolicy } from './execution-storage.js';
import type { WorkflowExecutionDefinition, WorkflowWebAppAccessPolicy as WebAppAccessPolicy } from './data-backend.js';

export type WebAppRouteKind = 'published' | 'latest';

export function matchesWebAppBinding(
  policy: WebAppAccessPolicy | null,
  project: Pick<
    WorkflowExecutionDefinition,
    'projectVirtualPath' | 'revisionKey' | 'webAppUiGraphId' | 'webAppBindingId'
  >,
  target: WebAppRouteKind | 'pinned',
): policy is WebAppAccessPolicy {
  // Republishing keeps the app ID. A new public grant must never expose a
  // previous cached revision. Already-open sockets keep their pinned graph.
  return (
    policy != null &&
    (target !== 'published' || policy.publishedRevisionKey === project.revisionKey) &&
    policy.projectVirtualPath === project.projectVirtualPath &&
    policy.uiGraphId === project.webAppUiGraphId &&
    policy.bindingId === project.webAppBindingId
  );
}

export type WebAppIdentity =
  | { kind: 'trusted' | 'none' | 'ui-gate'; session?: never }
  | { kind: 'oauth'; session: WebAppOAuthSession | null };

/** A missing UI credential stops admission. An anonymous OAuth visitor may still open a public app. */
export function readWebAppIdentity(req: IncomingMessage, mode = getWebAppAuthMode()): WebAppIdentity | null {
  if (isTrustedClientRequest(req)) return { kind: 'trusted' };
  if (mode === 'ui-gate' && !isServerUiAuthRequestAllowed(req)) return null;
  return mode === 'oauth' ? { kind: mode, session: readWebAppOAuthSession(req) } : { kind: mode };
}

/** Keep uploads and sockets bound to the identity they opened with. */
export function isWebAppIdentityCurrent(req: IncomingMessage, identity: WebAppIdentity): boolean {
  const current = readWebAppIdentity(req);
  return (
    current?.kind === identity.kind &&
    current.session?.email === identity.session?.email &&
    current.session?.settingsVersion === identity.session?.settingsVersion
  );
}

export type ResolvedWebApp = {
  identity: WebAppIdentity;
  routeKind: WebAppRouteKind;
  slug: string;
  executionProject: WorkflowExecutionDefinition;
  publicAccess: boolean;
};

/** Check OAuth before loading project contents. Anonymous visitors cannot distinguish missing and private apps. */
export async function resolveWebAppForRequest(
  identity: WebAppIdentity,
  routeKind: WebAppRouteKind,
  slug: string,
  readPolicy: typeof resolveWebAppAccessPolicy,
  signal?: AbortSignal,
): Promise<ResolvedWebApp | 'denied' | 'missing'> {
  let policy: WebAppAccessPolicy | null = null;
  let publicAccess = false;
  if (identity.kind === 'oauth') {
    if (!identity.session && routeKind === 'latest') return 'denied';
    policy = await readPolicy(slug);
    if (!policy) return identity.session ? 'missing' : 'denied';
    const permission = resolveWebAppOAuthAccess(routeKind, identity.session, policy.allowedEmails);
    if (!permission) return 'denied';
    publicAccess = permission === 'public';
  }

  signal?.throwIfAborted();
  const execution = await getWorkflowExecutionSources();
  const project = await (routeKind === 'published'
    ? execution.loadPublishedWebAppExecutionProject(slug)
    : execution.loadLatestWebAppExecutionProject(slug));
  // A cached execution pointer can predate the live grant.
  if (!project || (policy && !matchesWebAppBinding(policy, project, routeKind))) return 'missing';
  return { identity, routeKind, slug, executionProject: project, publicAccess };
}

/** Run with current settings after the policy read. Only an established socket may use a pinned revision. */
export function recheckWebAppAccess(
  req: IncomingMessage,
  resolved: ResolvedWebApp,
  policy: WebAppAccessPolicy | null,
  target: 'opening' | 'pinned',
): 'revoked' | 'policy-revoked' | 'public' | 'member' | 'unrestricted' {
  const { identity, executionProject, routeKind } = resolved;
  if (!isWebAppIdentityCurrent(req, identity)) return 'revoked';
  if (!matchesWebAppBinding(policy, executionProject, target === 'opening' ? routeKind : 'pinned'))
    return 'policy-revoked';
  if (identity.kind !== 'oauth') return 'unrestricted';
  return resolveWebAppOAuthAccess(routeKind, identity.session, policy.allowedEmails) ?? 'policy-revoked';
}
