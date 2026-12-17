import { createHash, createHmac, randomBytes } from 'node:crypto';
import { WEB_APP_PUBLIC_ACCESS } from '../../studio-server-shared/workflow-types.js';
import { getDevelopmentAuthPolicyVersion, isDevelopmentAuthRequest } from './development-auth.js';
import type { IncomingMessage } from 'node:http';
import { Router, type Request, type Response } from 'express';
import {
  signOAuthPayload,
  readSignedOAuthPayload,
  readOAuthCookie,
  createOAuthCookie,
  type ExpiringOAuthPayload as SignedPayload,
} from './oauth-browser-state.js';
import {
  requestOAuthToken,
  requestOAuthProfile,
  readOAuthProviderJsonResponse,
  readOAuthAccessToken,
  readOAuthProfileEmail,
} from './oauth-provider-client.js';
import { createSmallCredentialBodyParser } from './middleware/body-parsers.js';

import { getPublishedWebAppsBasePath } from './workflowEndpointPaths.js';
import { createHttpError } from './utils/httpError.js';
import { addUiAuthErrorToReturnTo, sanitizeUiAuthReturnTo } from './ui-auth-utils.js';
import { isTrustedProxyRequest } from './auth.js';
import { readWebAppAuthSettingsSync, requireSecureOAuthUrl } from './web-app-auth-settings.js';
import type { WebAppAuthMode } from '../../studio-server-shared/app-settings-types.js';

const OAUTH_STATE_COOKIE_NAME = 'rivet_web_app_oauth_state';
const OAUTH_SESSION_COOKIE_NAME = 'rivet_web_app_oauth_session';
const PUBLIC_VISITOR_COOKIE_NAME = 'rivet_web_app_visitor';
const DEFAULT_SESSION_TTL_SECONDS = 24 * 60 * 60;
const STATE_TTL_SECONDS = 10 * 60;
const DUMMY_OAUTH_CODE_PREFIX = 'dummy:';
export const WEB_APP_OAUTH_SELECT_ACCOUNT_PROMPT = 'select_account';

export type WebAppOAuthSession = {
  email: string;
  expiresAt: number;
  settingsVersion: string;
};

type OAuthStatePayload = SignedPayload & {
  nonce: string;
  returnTo: string;
  settingsVersion: string;
};

type OAuthStateCookiePayload = SignedPayload & {
  nonce: string;
  returnTo?: string;
  settingsVersion: string;
};

type OAuthConfig =
  | {
      provider: 'dummy';
      email: string;
    }
  | {
      provider: 'external';
      authorizeUrl: string;
      tokenUrl: string;
      userUrl: string;
      clientId: string;
      clientSecret: string;
      clientAuthMethod: 'basic' | 'body';
      emailClaim: string;
      scopes: string;
    };

function isDummyOAuthProvider(): boolean {
  const settings = readWebAppAuthSettingsSync();
  return settings.mode === 'oauth' && settings.provider === 'dummy';
}

export function getWebAppAuthMode(): WebAppAuthMode {
  return readWebAppAuthSettingsSync().mode;
}

function getRequiredOauthConfig(): OAuthConfig {
  const settings = readWebAppAuthSettingsSync();
  if (settings.mode !== 'oauth') {
    throw createHttpError(401, 'OAuth web-app auth is not enabled');
  }

  if (settings.provider === 'dummy') {
    return {
      provider: 'dummy',
      email: settings.dummyEmail || 'local@example.test',
    };
  }

  const authorizeUrl = settings.authorizeUrl;
  const tokenUrl = settings.tokenUrl;
  const userUrl = settings.userUrl;
  const clientId = settings.clientId;
  const clientSecret = settings.clientSecret;

  if (!authorizeUrl || !tokenUrl || !userUrl || !clientId || !clientSecret) {
    throw createHttpError(500, 'OAuth is enabled but OAuth provider settings are incomplete');
  }
  requireSecureOAuthUrl('Authorization URL', authorizeUrl);
  requireSecureOAuthUrl('Token URL', tokenUrl);
  requireSecureOAuthUrl('Profile URL', userUrl);

  return {
    authorizeUrl,
    tokenUrl,
    userUrl,
    clientId,
    clientSecret,
    provider: 'external',
    clientAuthMethod: settings.clientAuthMethod,
    emailClaim: settings.emailClaim || 'email',
    scopes: settings.scopes || 'email',
  };
}

function getSigningSecret(): string {
  const settings = readWebAppAuthSettingsSync();
  const secret = settings.sessionSecret || settings.clientSecret;
  if (!secret) {
    throw createHttpError(500, 'OAuth is enabled but no OAuth session signing secret is configured');
  }

  return secret;
}

function signPayload(value: SignedPayload): string {
  return signOAuthPayload(value, getSigningSecret);
}

function readSignedPayload<T extends SignedPayload>(value: string | null): T | null {
  return readSignedOAuthPayload<T>(value, getSigningSecret);
}

function getOAuthSettingsSessionVersion(): string {
  const settings = readWebAppAuthSettingsSync();
  const signingSecret = getSigningSecret();
  const clientSecretFingerprint = settings.clientSecret
    ? createHmac('sha256', signingSecret).update(settings.clientSecret).digest('base64url')
    : '';

  return createHmac('sha256', signingSecret)
    .update(
      JSON.stringify({
        mode: settings.mode,
        provider: settings.provider,
        ...(settings.provider === 'dummy' ? { developmentPolicy: getDevelopmentAuthPolicyVersion() } : {}),
        dummyEmail: settings.dummyEmail,
        dummyAllowNonLocalhost: settings.dummyAllowNonLocalhost,
        authorizeUrl: settings.authorizeUrl,
        tokenUrl: settings.tokenUrl,
        userUrl: settings.userUrl,
        clientId: settings.clientId,
        clientSecretFingerprint,
        callbackUrl: settings.callbackUrl,
        scopes: settings.scopes,
        emailClaim: settings.emailClaim,
        sessionTtlSeconds: settings.sessionTtlSeconds,
        clientAuthMethod: settings.clientAuthMethod,
      }),
    )
    .digest('base64url');
}

function readCookie(req: Request | IncomingMessage, name: string): string | null {
  return readOAuthCookie(req, name);
}

function getForwardedProtocol(req: Request): string {
  if (!isTrustedProxyRequest(req)) {
    return req.protocol || 'http';
  }

  return req.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase() || req.protocol || 'http';
}

function getForwardedHost(req: Request): string {
  if (!isTrustedProxyRequest(req)) {
    return req.get('host') || 'localhost';
  }

  return req.get('x-forwarded-host')?.split(',')[0]?.trim() || req.get('host') || 'localhost';
}

function getRequestOrigin(req: Request): string {
  return `${getForwardedProtocol(req)}://${getForwardedHost(req)}`;
}

function getCookieSecuritySuffix(req: Request): string {
  return getForwardedProtocol(req) === 'https' ? '; Secure' : '';
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function createCookie(name: string, value: string, req: Request, maxAgeSeconds: number): string {
  return createOAuthCookie(name, value, maxAgeSeconds, getCookieSecuritySuffix(req));
}

function clearCookie(name: string, req: Request): string {
  return createOAuthCookie(name, '', 0, getCookieSecuritySuffix(req));
}

function getCallbackUrl(req: Request): string {
  const configuredCallbackUrl = readWebAppAuthSettingsSync().callbackUrl;
  if (configuredCallbackUrl) {
    requireSecureOAuthUrl('Callback URL', configuredCallbackUrl);
    return configuredCallbackUrl;
  }

  return `${getRequestOrigin(req)}${getPublishedWebAppsBasePath()}/auth/callback`;
}

function addSelectAccountPromptToReturnPath(returnTo: string): string {
  const parsed = new URL(returnTo, 'http://rivet.local');
  parsed.searchParams.set('auth_prompt', WEB_APP_OAUTH_SELECT_ACCOUNT_PROMPT);
  return `${parsed.pathname}${parsed.search}${parsed.hash}` || '/';
}

function sanitizeOAuthReturnTo(returnTo: string): string {
  const parsed = new URL(sanitizeUiAuthReturnTo(returnTo), 'http://rivet.local');
  parsed.searchParams.delete('auth_error');
  parsed.searchParams.delete('auth_action');
  parsed.searchParams.delete('auth_prompt');
  return `${parsed.pathname}${parsed.search}${parsed.hash}` || '/';
}

export function createWebAppOAuthAuthorizationRedirect(
  req: Request,
  returnTo: string,
  options: {
    prompt?: typeof WEB_APP_OAUTH_SELECT_ACCOUNT_PROMPT;
  } = {},
): {
  location: string;
  cookies: string[];
} {
  const config = getRequiredOauthConfig();
  const nonce = randomBytes(24).toString('base64url');
  const sanitizedReturnTo = sanitizeOAuthReturnTo(returnTo);
  const expiresAt = Date.now() + STATE_TTL_SECONDS * 1000;
  const settingsVersion = getOAuthSettingsSessionVersion();
  const state = signPayload({
    nonce,
    returnTo: sanitizedReturnTo,
    settingsVersion,
    expiresAt,
  } satisfies OAuthStatePayload);
  const stateCookie = signPayload({
    nonce,
    returnTo: sanitizedReturnTo,
    settingsVersion,
    expiresAt,
  } satisfies OAuthStateCookiePayload);

  if (config.provider === 'dummy') {
    if (!isDummyOAuthAllowedForRequest(req)) {
      throw createHttpError(403, 'Dummy OAuth requires deployment opt-in and an allowed development client');
    }

    const authorizeUrl = new URL(`${getRequestOrigin(req)}${getPublishedWebAppsBasePath()}/auth/dummy`);
    authorizeUrl.searchParams.set('state', state);

    return {
      location: authorizeUrl.toString(),
      cookies: [createCookie(OAUTH_STATE_COOKIE_NAME, stateCookie, req, STATE_TTL_SECONDS)],
    };
  }

  const authorizeUrl = new URL(config.authorizeUrl);
  authorizeUrl.searchParams.set('response_type', 'code');
  authorizeUrl.searchParams.set('client_id', config.clientId);
  authorizeUrl.searchParams.set('redirect_uri', getCallbackUrl(req));

  authorizeUrl.searchParams.set('state', state);
  if (config.scopes) {
    authorizeUrl.searchParams.set('scope', config.scopes);
  }
  if (options.prompt === WEB_APP_OAUTH_SELECT_ACCOUNT_PROMPT) {
    authorizeUrl.searchParams.set('prompt', WEB_APP_OAUTH_SELECT_ACCOUNT_PROMPT);
  }

  return {
    location: authorizeUrl.toString(),
    cookies: [createCookie(OAUTH_STATE_COOKIE_NAME, stateCookie, req, STATE_TTL_SECONDS)],
  };
}

export function readWebAppOAuthSession(req: Request | IncomingMessage): WebAppOAuthSession | null {
  if (readWebAppAuthSettingsSync().provider === 'dummy' && !isDevelopmentAuthRequest(req)) return null;
  const payload = readSignedPayload<WebAppOAuthSession>(readCookie(req, OAUTH_SESSION_COOKIE_NAME));
  if (!payload || typeof payload.email !== 'string') {
    return null;
  }

  let expectedSettingsVersion: string;
  try {
    expectedSettingsVersion = getOAuthSettingsSessionVersion();
  } catch {
    return null;
  }

  if (payload.settingsVersion !== expectedSettingsVersion) {
    return null;
  }

  const email = payload.email.trim().toLowerCase();
  return email ? { email, expiresAt: payload.expiresAt, settingsVersion: payload.settingsVersion } : null;
}

/**
 * A stable, non-PII OAuth principal for run ownership. It intentionally uses
 * the same rotating session secret as the signed browser session.
 */
export function getWebAppOAuthSessionOwnerKey(session: WebAppOAuthSession): string {
  return createHmac('sha256', getSigningSecret()).update(`web-app-owner:${session.email}`).digest('base64url');
}

// This random identifier scopes run replay and cancellation. It grants no access.
function readPublicVisitorId(req: IncomingMessage): string | null {
  const value = readCookie(req, PUBLIC_VISITOR_COOKIE_NAME);
  return value && /^[A-Za-z0-9_-]{43}$/.test(value) ? value : null;
}

export function ensurePublicWebAppVisitor(req: Request, res: Response): void {
  if (readPublicVisitorId(req)) return;
  res.cookie(PUBLIC_VISITOR_COOKIE_NAME, randomBytes(32).toString('base64url'), {
    path: getPublishedWebAppsBasePath(),
    httpOnly: true,
    sameSite: 'lax',
    secure: getForwardedProtocol(req) === 'https',
  });
}

export function getPublicWebAppVisitorOwnerKey(req: IncomingMessage): string {
  // A cookieless client may still use the app, with an isolated scope per connection.
  return createHash('sha256').update(readPublicVisitorId(req) ?? randomBytes(32)).digest('base64url');
}

export function resolveWebAppOAuthAccess(
  routeKind: 'published' | 'latest',
  session: WebAppOAuthSession | null,
  allowedEmails: readonly string[] = [],
): 'public' | 'member' | null {
  const settings = readWebAppAuthSettingsSync();
  if (settings.mode !== 'oauth' || settings.invalidWebAppAuth) return null;
  if (routeKind === 'published' && allowedEmails.includes(WEB_APP_PUBLIC_ACCESS)) return 'public';
  if (!session?.email || session.email === WEB_APP_PUBLIC_ACCESS) return null;
  return allowedEmails.some((email) => email.trim().toLowerCase() === session.email) ? 'member' : null;
}

async function exchangeCodeForToken(req: Request, code: string): Promise<string> {
  const config = getRequiredOauthConfig();
  if (config.provider === 'dummy') {
    if (!isDummyOAuthAllowedForRequest(req)) {
      throw createHttpError(403, 'Dummy OAuth requires deployment opt-in and an allowed development client');
    }

    if (!code.startsWith(DUMMY_OAUTH_CODE_PREFIX)) {
      throw createHttpError(401, 'OAuth dummy code is invalid');
    }

    return code;
  }

  const response = await requestOAuthToken(config, code, getCallbackUrl(req));
  const payload = await readOAuthProviderJsonResponse(response, 'token exchange');
  return readOAuthAccessToken(payload);
}

async function fetchOAuthUserEmail(accessToken: string): Promise<string> {
  const config = getRequiredOauthConfig();
  if (config.provider === 'dummy') {
    const encodedEmail = accessToken.slice(DUMMY_OAUTH_CODE_PREFIX.length);
    const email = Buffer.from(encodedEmail, 'base64url').toString('utf8').trim().toLowerCase();
    if (!email) {
      throw createHttpError(401, 'OAuth dummy profile did not include email');
    }

    return email;
  }

  const response = await requestOAuthProfile(config.userUrl, accessToken);
  const profile = await readOAuthProviderJsonResponse(response, 'profile request');
  if (readWebAppAuthSettingsSync().debugLogProfile) {
    console.warn('[web-app-oauth] OAuth profile response:', JSON.stringify(profile));
  }

  return readOAuthProfileEmail(profile, config.emailClaim);
}

function getOAuthCallbackFailureCode(error: unknown): string {
  if (error instanceof Error && error.message.includes('not enabled')) {
    return 'oauth_state';
  }

  if (error instanceof Error && error.message.includes('profile did not include')) {
    return 'oauth_profile';
  }

  if (error instanceof Error && error.message.includes('token')) {
    return 'oauth_token';
  }

  return 'oauth_failed';
}

function shouldRedirectOAuthCallbackFailure(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status !== 'number' || status < 500;
}

export const webAppOAuthRouter = Router();
const smallCredentialBodyParser = createSmallCredentialBodyParser();

function isDummyOAuthAllowedForRequest(req: Request): boolean {
  if (!isDummyOAuthProvider()) {
    return false;
  }

  return isDevelopmentAuthRequest(req);
}

function createDummyOAuthCode(email: string): string {
  return `${DUMMY_OAUTH_CODE_PREFIX}${Buffer.from(email.trim().toLowerCase(), 'utf8').toString('base64url')}`;
}

function renderDummyOAuthPage(state: string): string {
  const config = getRequiredOauthConfig();
  const email = config.provider === 'dummy' ? config.email : 'local@example.test';
  const action = `${getPublishedWebAppsBasePath()}/auth/dummy`;
  return `<!doctype html>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Dummy OAuth sign in</title>
<style>
  :root { color-scheme: dark; font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #101114; color: #f4f4f5; }
  main { width: min(440px, calc(100vw - 32px)); border: 1px solid #333741; border-radius: 8px; background: #1d1f24; padding: 24px; box-shadow: 0 24px 80px rgb(0 0 0 / 0.38); }
  h1 { margin: 0 0 10px; font-size: 20px; line-height: 1.2; }
  p { margin: 0 0 18px; color: #c8c8cf; line-height: 1.5; }
  label { display: grid; gap: 8px; color: #d6d8df; font-size: 13px; font-weight: 650; }
  input { box-sizing: border-box; width: 100%; min-height: 38px; border: 1px solid #3d414b; border-radius: 6px; background: #272a31; color: #f4f4f5; padding: 0 11px; font: inherit; }
  button { display: inline-flex; align-items: center; justify-content: center; min-height: 34px; margin-top: 14px; padding: 0 13px; border: 0; border-radius: 6px; background: #2f6fed; color: white; font: 650 14px/1 Inter, ui-sans-serif, system-ui, sans-serif; cursor: pointer; }
  code { color: #d6d8df; }
</style>
<main>
  <h1>Dummy OAuth sign in</h1>
  <p>This local-only provider creates a normal Rivet web-app OAuth session for testing allowlists.</p>
  <form method="post" action="${escapeHtml(action)}">
    <input type="hidden" name="state" value="${escapeHtml(state)}">
    <label>
      Email
      <input name="email" type="email" value="${escapeHtml(email)}" autocomplete="email" required autofocus>
    </label>
    <button type="submit">Continue</button>
  </form>
</main>`;
}

webAppOAuthRouter.get('/auth/dummy', (req, res) => {
  if (!isDummyOAuthAllowedForRequest(req)) {
    res
      .status(403)
      .type('html')
      .send(
        '<!doctype html><meta charset="utf-8"><title>Forbidden</title><body>Dummy OAuth requires deployment opt-in and an allowed development client.</body>',
      );
    return;
  }

  const state = typeof req.query.state === 'string' ? req.query.state : '';
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.status(200).type('html').send(renderDummyOAuthPage(state));
});

webAppOAuthRouter.post('/auth/dummy', smallCredentialBodyParser, (req, res) => {
  if (!isDummyOAuthAllowedForRequest(req)) {
    res
      .status(403)
      .type('html')
      .send(
        '<!doctype html><meta charset="utf-8"><title>Forbidden</title><body>Dummy OAuth requires deployment opt-in and an allowed development client.</body>',
      );
    return;
  }

  const state = typeof req.body?.state === 'string' ? req.body.state : '';
  const email = typeof req.body?.email === 'string' ? req.body.email : '';
  const callbackUrl = new URL(`${getPublishedWebAppsBasePath()}/auth/callback`, getRequestOrigin(req));
  callbackUrl.searchParams.set('code', createDummyOAuthCode(email));
  callbackUrl.searchParams.set('state', state);
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.redirect(303, `${callbackUrl.pathname}${callbackUrl.search}`);
});

webAppOAuthRouter.get('/auth/callback', async (req, res, next) => {
  try {
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const statePayload = readSignedPayload<OAuthStatePayload>(state);
    const stateCookie = readSignedPayload<OAuthStateCookiePayload>(readCookie(req, OAUTH_STATE_COOKIE_NAME));
    const fallbackReturnTo = sanitizeUiAuthReturnTo(statePayload?.returnTo ?? stateCookie?.returnTo);
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Set-Cookie', clearCookie(OAUTH_STATE_COOKIE_NAME, req));

    if (typeof req.query.error === 'string') {
      res.redirect(303, addUiAuthErrorToReturnTo(fallbackReturnTo, 'oauth_denied'));
      return;
    }

    let currentSettingsVersion: string;
    try {
      currentSettingsVersion = getOAuthSettingsSessionVersion();
    } catch {
      res.redirect(303, addUiAuthErrorToReturnTo(fallbackReturnTo, 'oauth_state'));
      return;
    }

    if (
      !code ||
      !statePayload ||
      !stateCookie ||
      statePayload.nonce !== stateCookie.nonce ||
      statePayload.settingsVersion !== stateCookie.settingsVersion ||
      statePayload.settingsVersion !== currentSettingsVersion
    ) {
      res.redirect(303, addUiAuthErrorToReturnTo(fallbackReturnTo, 'oauth_state'));
      return;
    }

    let email: string;
    try {
      const accessToken = await exchangeCodeForToken(req, code);
      email = await fetchOAuthUserEmail(accessToken);
    } catch (error) {
      if (!shouldRedirectOAuthCallbackFailure(error)) {
        throw error;
      }

      res.redirect(303, addUiAuthErrorToReturnTo(fallbackReturnTo, getOAuthCallbackFailureCode(error)));
      return;
    }

    const ttlSeconds = Math.max(60, readWebAppAuthSettingsSync().sessionTtlSeconds || DEFAULT_SESSION_TTL_SECONDS);
    const sessionCookie = createCookie(
      OAUTH_SESSION_COOKIE_NAME,
      signPayload({
        email,
        expiresAt: Date.now() + ttlSeconds * 1000,
        settingsVersion: getOAuthSettingsSessionVersion(),
      }),
      req,
      ttlSeconds,
    );
    res.setHeader('Set-Cookie', [clearCookie(OAUTH_STATE_COOKIE_NAME, req), sessionCookie]);
    res.redirect(303, sanitizeUiAuthReturnTo(statePayload.returnTo));
  } catch (error) {
    next(error);
  }
});

webAppOAuthRouter.get('/auth/logout', (req, res) => {
  const returnTo = typeof req.query.return_to === 'string' ? req.query.return_to : getPublishedWebAppsBasePath();
  const sanitizedReturnTo = sanitizeOAuthReturnTo(returnTo);
  const finalRedirectPath =
    req.query.select_account === '1' ? addSelectAccountPromptToReturnPath(sanitizedReturnTo) : sanitizedReturnTo;
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Set-Cookie', [clearCookie(OAUTH_STATE_COOKIE_NAME, req), clearCookie(OAUTH_SESSION_COOKIE_NAME, req)]);
  res.redirect(303, finalRedirectPath);
});
