import { createHash, createHmac, randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { Router, type NextFunction, type Request, type Response } from 'express';
import type { WebAppAuthMode } from '../../studio-server-shared/app-settings-types.js';
import { WEB_APP_PUBLIC_ACCESS } from '../../studio-server-shared/workflow-types.js';
import {
  createDummyOAuthCode,
  DUMMY_OAUTH_UNAVAILABLE,
  getDevelopmentAuthPolicyVersion,
  isDevelopmentAuthRequest,
  readDummyOAuthEmail,
  requireDevelopmentAuthRequest,
} from './development-auth.js';
import { createSmallCredentialBodyParser } from './middleware/body-parsers.js';
import {
  signOAuthPayload,
  readSignedOAuthPayload,
  readOAuthCookie,
  createOAuthCookie,
  type ExpiringOAuthPayload as SignedPayload,
} from './oauth-browser-state.js';
import {
  exchangeOAuthCode,
  fetchOAuthProfile,
  readOAuthProfileEmail,
  type OAuthProviderConfig,
} from './oauth-provider-client.js';
import { getPublicRequestOrigin } from './public-request-origin.js';
import { addUiAuthErrorToReturnTo, escapeHtml, sanitizeUiAuthReturnTo } from './ui-auth-utils.js';
import { createHttpError } from './utils/httpError.js';
import { readWebAppAuthSettingsSync, requireSecureOAuthUrl } from './web-app-auth-settings.js';
import { renderEmbedPopupCompletion } from './web-app-embed-login.js';
import * as embedOAuth from './web-app-embed-oauth.js';
import { getPublishedWebAppsBasePath } from './workflowEndpointPaths.js';

const OAUTH_STATE_COOKIE_NAME = 'rivet_web_app_oauth_state';
const OAUTH_SESSION_COOKIE_NAME = 'rivet_web_app_oauth_session';
const PUBLIC_VISITOR_COOKIE_NAME = 'rivet_web_app_visitor';
const DEFAULT_SESSION_TTL_SECONDS = 24 * 60 * 60;
const STATE_TTL_SECONDS = 10 * 60;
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
  embed?: embedOAuth.Login;
};

export function getWebAppAuthMode(): WebAppAuthMode {
  return readWebAppAuthSettingsSync().mode;
}

function getRequiredOauthConfig(): OAuthProviderConfig {
  const settings = readWebAppAuthSettingsSync();
  if (settings.mode !== 'oauth') {
    throw createHttpError(401, 'OAuth web-app auth is not enabled');
  }

  if (settings.provider === 'dummy') {
    return { provider: 'dummy' };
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

function getRequestOrigin(req: Request): string {
  const origin = getPublicRequestOrigin(req);
  if (!origin) throw createHttpError(400, 'Invalid web app origin');
  return origin;
}

function getCookieSecuritySuffix(req: Request): string {
  return getRequestOrigin(req).startsWith('https://') ? '; Secure' : '';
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
    embed?: embedOAuth.Login;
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
    ...(options.embed ? { embed: options.embed } : {}),
  } satisfies OAuthStatePayload);
  const cookies = options.embed
    ? embedOAuth.createStateCookies(req, options.embed, state, STATE_TTL_SECONDS)
    : [createCookie(OAUTH_STATE_COOKIE_NAME, state, req, STATE_TTL_SECONDS)];

  if (config.provider === 'dummy') {
    requireDevelopmentAuthRequest(req);
    const authorizeUrl = new URL(`${getRequestOrigin(req)}${getPublishedWebAppsBasePath()}/auth/dummy`);
    authorizeUrl.searchParams.set('state', state);

    return { location: authorizeUrl.toString(), cookies };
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

  return { location: authorizeUrl.toString(), cookies };
}

export function readWebAppOAuthSession(req: Request | IncomingMessage): WebAppOAuthSession | null {
  if (readWebAppAuthSettingsSync().provider === 'dummy' && !isDevelopmentAuthRequest(req)) return null;
  const payload =
    readSignedPayload<WebAppOAuthSession>(readOAuthCookie(req, OAUTH_SESSION_COOKIE_NAME)) ??
    embedOAuth.readSession(req, getSigningSecret);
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
  const value = readOAuthCookie(req, PUBLIC_VISITOR_COOKIE_NAME);
  return value && /^[A-Za-z0-9_-]{43}$/.test(value) ? value : null;
}

export function ensurePublicWebAppVisitor(req: Request, res: Response): void {
  if (readPublicVisitorId(req)) return;
  res.cookie(PUBLIC_VISITOR_COOKIE_NAME, randomBytes(32).toString('base64url'), {
    path: getPublishedWebAppsBasePath(),
    httpOnly: true,
    sameSite: 'lax',
    secure: getRequestOrigin(req).startsWith('https://'),
  });
}

export function getPublicWebAppVisitorOwnerKey(req: IncomingMessage): string {
  // A cookieless client may still use the app, with an isolated scope per connection.
  return createHash('sha256')
    .update(readPublicVisitorId(req) ?? randomBytes(32))
    .digest('base64url');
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

async function resolveOAuthEmail(req: Request, code: string): Promise<string> {
  const config = getRequiredOauthConfig();
  if (config.provider === 'dummy') return readDummyOAuthEmail(req, code);

  const accessToken = await exchangeOAuthCode(config, code, getCallbackUrl(req));
  const profile = await fetchOAuthProfile(config.userUrl, accessToken);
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

webAppOAuthRouter.use('/auth/embed', (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  res.set('Referrer-Policy', 'same-origin');
  res.set('Content-Security-Policy', "frame-ancestors 'none'; base-uri 'none'");
  // CORS exceptions for the rest of the API do not extend to this handoff.
  res.removeHeader('Access-Control-Allow-Origin');
  const settings = readWebAppAuthSettingsSync();
  if (
    settings.mode !== 'oauth' ||
    settings.invalidWebAppAuth ||
    (settings.provider === 'dummy' && !isDevelopmentAuthRequest(req))
  ) {
    res.sendStatus(403);
    return;
  }
  let origin: string;
  try {
    origin = getRequestOrigin(req);
    requireSecureOAuthUrl('Web app origin', origin);
  } catch {
    res.sendStatus(403);
    return;
  }
  if (req.method === 'POST' && req.get('origin') !== origin) {
    res.sendStatus(403);
    return;
  }
  next();
});

webAppOAuthRouter.post('/auth/embed/prepare', (req, res) => embedOAuth.prepareLogin(req, res, STATE_TTL_SECONDS));

function popupFinishPath() {
  return getPublishedWebAppsBasePath() + '/auth/embed/finish';
}

webAppOAuthRouter.get('/auth/embed/start', (req, res) => {
  const site = req.get('Sec-Fetch-Site');
  if (site && site !== 'same-origin' && site !== 'none') {
    res.sendStatus(403);
    return;
  }
  const embed = embedOAuth.readLogin(req);
  if (!embed) {
    res.sendStatus(400);
    return;
  }
  const redirect = createWebAppOAuthAuthorizationRedirect(req, popupFinishPath() + '?challenge=' + embed.challenge, {
    embed,
    prompt: req.query.select_account === '1' ? WEB_APP_OAUTH_SELECT_ACCOUNT_PROMPT : undefined,
  });
  res.setHeader('Set-Cookie', redirect.cookies);
  res.redirect(302, redirect.location);
});

webAppOAuthRouter.get('/auth/embed/finish', (_req, res) => res.type('html').send(renderEmbedPopupCompletion()));
webAppOAuthRouter.post('/auth/embed/claim', (req, res) => embedOAuth.claimResult(req, res, getSigningSecret));
webAppOAuthRouter.post('/auth/embed/session', smallCredentialBodyParser, (req, res) => {
  embedOAuth.redeemResult(req, res, getSigningSecret, getOAuthSettingsSessionVersion(), (session, lifetime) =>
    createCookie(OAUTH_SESSION_COOKIE_NAME, signPayload(session), req, lifetime),
  );
});
webAppOAuthRouter.post('/auth/embed/check', (req, res) => {
  res.sendStatus(readWebAppOAuthSession(req) ? 204 : 401);
});

function requireDummyOAuth(req: Request, res: Response, next: NextFunction): void {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  const settings = readWebAppAuthSettingsSync();
  if (
    settings.mode === 'oauth' &&
    settings.provider === 'dummy' &&
    !settings.invalidWebAppAuth &&
    isDevelopmentAuthRequest(req)
  ) {
    next();
    return;
  }
  res
    .status(403)
    .type('html')
    .send(`<!doctype html><meta charset="utf-8"><title>Forbidden</title><body>${escapeHtml(DUMMY_OAUTH_UNAVAILABLE)}</body>`);
}

function renderDummyOAuthPage(state: string): string {
  const email = readWebAppAuthSettingsSync().dummyEmail;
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

webAppOAuthRouter.get('/auth/dummy', requireDummyOAuth, (req, res) => {
  const state = typeof req.query.state === 'string' ? req.query.state : '';
  res.status(200).type('html').send(renderDummyOAuthPage(state));
});

webAppOAuthRouter.post('/auth/dummy', smallCredentialBodyParser, requireDummyOAuth, (req, res) => {
  const state = typeof req.body?.state === 'string' ? req.body.state : '';
  const email = typeof req.body?.email === 'string' ? req.body.email : '';
  const callbackUrl = new URL(`${getPublishedWebAppsBasePath()}/auth/callback`, getRequestOrigin(req));
  callbackUrl.searchParams.set('code', createDummyOAuthCode(email));
  callbackUrl.searchParams.set('state', state);
  res.redirect(303, `${callbackUrl.pathname}${callbackUrl.search}`);
});

webAppOAuthRouter.get('/auth/callback', async (req, res, next) => {
  try {
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const statePayload = readSignedPayload<OAuthStatePayload>(state);
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    const popup = statePayload?.embed && embedOAuth.readPopupCookie(req, statePayload.embed.challenge);
    const stateCookie = readSignedPayload<OAuthStatePayload>(
      popup ? popup.value : readOAuthCookie(req, OAUTH_STATE_COOKIE_NAME),
    );
    const expiredState = popup?.clear ?? clearCookie(OAUTH_STATE_COOKIE_NAME, req);
    // An error without state can still use the original direct return path.
    // Never discard another attempt or a result waiting for the opener.
    const ambiguous = !statePayload && embedOAuth.hasPendingPopup(req);
    const fallbackReturnTo = statePayload?.returnTo ?? stateCookie?.returnTo ?? (ambiguous ? popupFinishPath() : '/');
    const matchingState = statePayload?.nonce && statePayload.nonce === stateCookie?.nonce;
    if (matchingState || (!popup && !ambiguous && (!stateCookie || !statePayload))) {
      res.setHeader('Set-Cookie', expiredState);
    }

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
      !matchingState ||
      statePayload.settingsVersion !== stateCookie.settingsVersion ||
      statePayload.settingsVersion !== currentSettingsVersion
    ) {
      res.redirect(303, addUiAuthErrorToReturnTo(fallbackReturnTo, 'oauth_state'));
      return;
    }

    let email: string;
    try {
      email = await resolveOAuthEmail(req, code);
    } catch (error) {
      if (!shouldRedirectOAuthCallbackFailure(error)) {
        throw error;
      }

      res.redirect(303, addUiAuthErrorToReturnTo(fallbackReturnTo, getOAuthCallbackFailureCode(error)));
      return;
    }

    const ttlSeconds = Math.max(60, readWebAppAuthSettingsSync().sessionTtlSeconds || DEFAULT_SESSION_TTL_SECONDS);
    const session = { email, expiresAt: Date.now() + ttlSeconds * 1000, settingsVersion: currentSettingsVersion };
    const sessionCookie = statePayload.embed
      ? embedOAuth.createResultCookie(statePayload.embed, session, getSigningSecret)
      : createCookie(OAUTH_SESSION_COOKIE_NAME, signPayload(session), req, ttlSeconds);
    res.setHeader('Set-Cookie', statePayload.embed ? [sessionCookie] : [expiredState, sessionCookie]);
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
  const cookies = embedOAuth.clearCookies(req);
  // A cross-site logout should expire only the current partition. The
  // browser does not send either ordinary Lax cookie in that context.
  if (
    !cookies.length ||
    readOAuthCookie(req, OAUTH_SESSION_COOKIE_NAME) ||
    readOAuthCookie(req, OAUTH_STATE_COOKIE_NAME)
  ) {
    cookies.push(clearCookie(OAUTH_STATE_COOKIE_NAME, req), clearCookie(OAUTH_SESSION_COOKIE_NAME, req));
  }
  res.setHeader('Set-Cookie', cookies);
  res.redirect(303, finalRedirectPath);
});
