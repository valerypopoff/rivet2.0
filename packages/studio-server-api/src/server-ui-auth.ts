import { createHmac, randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Request } from 'express';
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

import { isTrustedClientRequest, isTrustedUiSessionRequest } from './auth.js';
import { addUiAuthErrorToReturnTo, sanitizeUiAuthReturnTo } from './ui-auth-utils.js';
import { readWebAppAuthSettingsSync, requireSecureOAuthUrl } from './web-app-auth-settings.js';
import { createHttpError } from './utils/httpError.js';
import {
  getDevelopmentAuthPolicyVersion,
  isDevelopmentAuthRequest,
  readDummyOAuthEmail,
  requireDevelopmentAuthRequest,
} from './development-auth.js';

export type ServerUiAuthMode = 'none' | 'key' | 'oauth';

type ServerUiOAuthStatePayload = SignedPayload & {
  nonce: string;
  returnTo: string;
  settingsVersion: string;
};

type ServerUiOAuthStateCookiePayload = SignedPayload & {
  nonce: string;
  returnTo?: string;
  settingsVersion: string;
};

type ServerUiOAuthSession = SignedPayload & {
  email: string;
  settingsVersion: string;
};

export const SERVER_UI_OAUTH_STATE_COOKIE_NAME = 'rivet_ui_oauth_state';
export const SERVER_UI_OAUTH_SESSION_COOKIE_NAME = 'rivet_ui_oauth_session';

const DEFAULT_SESSION_TTL_SECONDS = 24 * 60 * 60;
const STATE_TTL_SECONDS = 10 * 60;

function normalizeString(value: string | undefined): string {
  return value?.trim() ?? '';
}

function normalizeBoolean(value: string | undefined, fallback = false): boolean {
  const normalized = normalizeString(value).toLowerCase();
  if (!normalized) {
    return fallback;
  }

  if (['1', 'true', 'yes', 'on'].includes(normalized)) {
    return true;
  }

  if (['0', 'false', 'no', 'off'].includes(normalized)) {
    return false;
  }

  return fallback;
}

function normalizeAuthMode(value: string | undefined): ServerUiAuthMode | null {
  const normalized = normalizeString(value).toLowerCase();
  if (!normalized) {
    return null;
  }

  if (['none', 'no-gate', 'nogate', 'off', 'false', '0'].includes(normalized)) {
    return 'none';
  }

  if (['key', 'rivet-key', 'rivet_key', 'ui-gate', 'uigate'].includes(normalized)) {
    return 'key';
  }

  return normalized === 'oauth' ? 'oauth' : null;
}

function getEnv(name: string): string {
  return normalizeString(process.env[name]);
}

export function getServerUiAuthMode(): ServerUiAuthMode {
  const explicitMode = normalizeAuthMode(process.env.RIVET_SERVER_UI_AUTH_MODE);
  if (explicitMode) {
    return explicitMode;
  }

  return normalizeBoolean(process.env.RIVET_REQUIRE_UI_GATE_KEY) ? 'key' : 'none';
}

function getRequiredServerUiOAuthConfig(): OAuthProviderConfig {
  if (getServerUiAuthMode() !== 'oauth') {
    throw createHttpError(401, 'OAuth server UI auth is not enabled');
  }

  const settings = readWebAppAuthSettingsSync();
  if (settings.provider === 'dummy') {
    return { provider: 'dummy' };
  }

  const authorizeUrl = settings.authorizeUrl;
  const tokenUrl = settings.tokenUrl;
  const userUrl = settings.userUrl;
  const clientId = settings.clientId;
  const clientSecret = settings.clientSecret;

  if (!authorizeUrl || !tokenUrl || !userUrl || !clientId || !clientSecret) {
    throw createHttpError(
      500,
      'OAuth is enabled for the server UI but saved OAuth provider settings are incomplete',
    );
  }
  requireSecureOAuthUrl('Server UI OAuth authorization URL', authorizeUrl);
  requireSecureOAuthUrl('Server UI OAuth token URL', tokenUrl);
  requireSecureOAuthUrl('Server UI OAuth profile URL', userUrl);

  return {
    provider: 'external',
    authorizeUrl,
    tokenUrl,
    userUrl,
    clientId,
    clientSecret,
    clientAuthMethod: settings.clientAuthMethod,
    emailClaim: settings.emailClaim || 'email',
    scopes: settings.scopes || 'email',
  };
}

function getSigningSecret(): string {
  const settings = readWebAppAuthSettingsSync();
  const secret = settings.sessionSecret || settings.clientSecret || getEnv('RIVET_KEY');
  if (!secret) {
    throw createHttpError(500, 'OAuth is enabled for the server UI but no session signing secret is configured');
  }

  return secret;
}

function getAdminEmails(): Set<string> {
  return new Set(readWebAppAuthSettingsSync().serverUiAdminEmails);
}

function signPayload(value: SignedPayload): string {
  return signOAuthPayload(value, getSigningSecret);
}

function readSignedPayload<T extends SignedPayload>(value: string | null): T | null {
  return readSignedOAuthPayload<T>(value, getSigningSecret);
}

export function getServerUiOAuthSettingsVersion(): string {
  const settings = readWebAppAuthSettingsSync();
  const signingSecret = getSigningSecret();
  const clientSecret = settings.clientSecret;
  const sessionSecret = settings.sessionSecret;

  return createHmac('sha256', signingSecret)
    .update(JSON.stringify({
      mode: getServerUiAuthMode(),
      provider: settings.provider,
      ...(settings.provider === 'dummy' ? { developmentPolicy: getDevelopmentAuthPolicyVersion() } : {}),
      dummyEmail: settings.dummyEmail,
      dummyAllowNonLocalhost: settings.dummyAllowNonLocalhost,
      authorizeUrl: settings.authorizeUrl,
      tokenUrl: settings.tokenUrl,
      userUrl: settings.userUrl,
      clientId: settings.clientId,
      clientSecretFingerprint: clientSecret ? createHmac('sha256', signingSecret).update(clientSecret).digest('base64url') : '',
      scopes: settings.scopes,
      emailClaim: settings.emailClaim,
      sessionSecretFingerprint: sessionSecret ? createHmac('sha256', signingSecret).update(sessionSecret).digest('base64url') : '',
      sessionTtlSeconds: settings.sessionTtlSeconds,
      clientAuthMethod: settings.clientAuthMethod,
      adminEmails: [...getAdminEmails()].sort(),
    }))
    .digest('base64url');
}

export function readCookie(req: Request | IncomingMessage, name: string): string | null {
  return readOAuthCookie(req, name);
}

function getForwardedProtocol(req: Request): string {
  return req.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase() || req.protocol || 'http';
}

function getForwardedHost(req: Request): string {
  return req.get('x-forwarded-host')?.split(',')[0]?.trim() || req.get('host') || 'localhost';
}

function getRequestOrigin(req: Request): string {
  return `${getForwardedProtocol(req)}://${getForwardedHost(req)}`;
}

function getCookieSecuritySuffix(req: Request): string {
  return getForwardedProtocol(req) === 'https' ? '; Secure' : '';
}

export function createCookie(name: string, value: string, req: Request, maxAgeSeconds: number): string {
  return createOAuthCookie(name, value, maxAgeSeconds, getCookieSecuritySuffix(req));
}

export function clearCookie(name: string, req: Request): string {
  return createOAuthCookie(name, '', 0, getCookieSecuritySuffix(req));
}

function getCallbackUrl(req: Request): string {
  return `${getRequestOrigin(req)}/__rivet_auth/oauth/callback`;
}

export function createServerUiOAuthAuthorizationRedirect(req: Request, returnTo: string): {
  location: string;
  cookies: string[];
} {
  const config = getRequiredServerUiOAuthConfig();
  const nonce = randomBytes(24).toString('base64url');
  const sanitizedReturnTo = sanitizeUiAuthReturnTo(returnTo);
  const expiresAt = Date.now() + STATE_TTL_SECONDS * 1000;
  const settingsVersion = getServerUiOAuthSettingsVersion();
  const state = signPayload({ nonce, returnTo: sanitizedReturnTo, settingsVersion, expiresAt } satisfies ServerUiOAuthStatePayload);
  const stateCookie = signPayload({ nonce, returnTo: sanitizedReturnTo, settingsVersion, expiresAt });

  if (config.provider === 'dummy') {
    requireDevelopmentAuthRequest(req);
    const authorizeUrl = new URL(`${getRequestOrigin(req)}/__rivet_auth/oauth/dummy`);
    authorizeUrl.searchParams.set('state', state);
    return {
      location: authorizeUrl.toString(),
      cookies: [createCookie(SERVER_UI_OAUTH_STATE_COOKIE_NAME, stateCookie, req, STATE_TTL_SECONDS)],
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

  return {
    location: authorizeUrl.toString(),
    cookies: [createCookie(SERVER_UI_OAUTH_STATE_COOKIE_NAME, stateCookie, req, STATE_TTL_SECONDS)],
  };
}

export function readServerUiOAuthSession(req: Request | IncomingMessage): ServerUiOAuthSession | null {
  if (readWebAppAuthSettingsSync().provider === 'dummy' && !isDevelopmentAuthRequest(req)) return null;
  const payload = readSignedPayload<ServerUiOAuthSession>(readCookie(req, SERVER_UI_OAUTH_SESSION_COOKIE_NAME));
  if (!payload || typeof payload.email !== 'string') {
    return null;
  }

  let expectedSettingsVersion: string;
  try {
    expectedSettingsVersion = getServerUiOAuthSettingsVersion();
  } catch {
    return null;
  }

  if (payload.settingsVersion !== expectedSettingsVersion) {
    return null;
  }

  const email = payload.email.trim().toLowerCase();
  return email ? { email, expiresAt: payload.expiresAt, settingsVersion: payload.settingsVersion } : null;
}

export function readServerUiOAuthState(req: Request, state: string): ServerUiOAuthStatePayload | null {
  const statePayload = readSignedPayload<ServerUiOAuthStatePayload>(state);
  const stateCookie = readSignedPayload<ServerUiOAuthStateCookiePayload>(
    readCookie(req, SERVER_UI_OAUTH_STATE_COOKIE_NAME),
  );

  if (
    !statePayload ||
    !stateCookie ||
    statePayload.nonce !== stateCookie.nonce ||
    statePayload.returnTo !== stateCookie.returnTo
  ) {
    return null;
  }

  let expectedSettingsVersion: string;
  try {
    expectedSettingsVersion = getServerUiOAuthSettingsVersion();
  } catch {
    return null;
  }

  if (
    statePayload.settingsVersion !== stateCookie.settingsVersion ||
    statePayload.settingsVersion !== expectedSettingsVersion
  ) {
    return null;
  }

  return statePayload;
}

export function isServerUiOAuthSessionAllowed(session: ServerUiOAuthSession | null): boolean {
  if (!session) {
    return false;
  }

  const allowed = getAdminEmails();
  return allowed.size > 0 && allowed.has(session.email);
}

export function isServerUiAuthRequestAllowed(req: Request | IncomingMessage): boolean {
  if (isTrustedClientRequest(req)) {
    return true;
  }

  const mode = getServerUiAuthMode();
  if (mode === 'none') {
    return true;
  }

  if (mode === 'key') {
    return isTrustedUiSessionRequest(req);
  }

  return isServerUiOAuthSessionAllowed(readServerUiOAuthSession(req));
}

async function resolveOAuthEmail(req: Request, code: string): Promise<string> {
  const config = getRequiredServerUiOAuthConfig();
  if (config.provider === 'dummy') return readDummyOAuthEmail(req, code);

  const accessToken = await exchangeOAuthCode(config, code, getCallbackUrl(req));
  // Direct callers can observe settings changes while waiting for the token.
  // Read the current claim, but never send the token to a replacement endpoint.
  const current = getRequiredServerUiOAuthConfig();
  if (current.provider !== 'external' || current.userUrl !== config.userUrl) {
    throw createHttpError(401, 'OAuth provider changed during sign-in');
  }
  const profile = await fetchOAuthProfile(current.userUrl, accessToken);
  if (readWebAppAuthSettingsSync().debugLogProfile) {
    console.warn('[server-ui-oauth] OAuth profile response:', JSON.stringify(profile));
  }

  return readOAuthProfileEmail(profile, current.emailClaim);
}

export function getServerUiOAuthCallbackFailureCode(error: unknown): string {
  if (error instanceof Error && error.message.includes('profile did not include')) {
    return 'oauth_profile';
  }
  if (error instanceof Error && error.message.includes('token')) {
    return 'oauth_token';
  }
  if ((error as { status?: unknown } | null)?.status === 403) {
    return 'oauth_forbidden';
  }

  return 'oauth_failed';
}

export function shouldRedirectServerUiOAuthCallbackFailure(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status !== 'number' || status < 500;
}

export function isDummyOAuthAllowedForRequest(req: Request): boolean {
  return (
    getServerUiAuthMode() === 'oauth' && readWebAppAuthSettingsSync().provider === 'dummy' && isDevelopmentAuthRequest(req)
  );
}

export function getServerUiOAuthDummyEmail(): string {
  return readWebAppAuthSettingsSync().dummyEmail;
}

export async function completeServerUiOAuthCallback(req: Request, code: string): Promise<string> {
  const email = await resolveOAuthEmail(req, code);
  const settingsVersion = getServerUiOAuthSettingsVersion();
  if (!isServerUiOAuthSessionAllowed({ email, expiresAt: Date.now() + 1000, settingsVersion })) {
    throw createHttpError(403, 'OAuth user is not allowed to open the Rivet server UI');
  }

  const ttlSeconds = readWebAppAuthSettingsSync().sessionTtlSeconds || DEFAULT_SESSION_TTL_SECONDS;
  return createCookie(
    SERVER_UI_OAUTH_SESSION_COOKIE_NAME,
    signPayload({ email, expiresAt: Date.now() + ttlSeconds * 1000, settingsVersion }),
    req,
    ttlSeconds,
  );
}

export function getServerUiAuthErrorMessage(errorCode: string): string {
  if (errorCode === 'invalid') {
    return 'Access key was rejected. Try again.';
  }
  if (errorCode === 'forbidden' || errorCode === 'unavailable') {
    return 'Unable to authenticate right now.';
  }
  if (errorCode === 'oauth_profile') {
    return 'OAuth sign-in succeeded, but the profile response did not include the configured email claim.';
  }
  if (errorCode === 'oauth_token') {
    return 'OAuth sign-in could not exchange the authorization code for an access token.';
  }
  if (errorCode === 'oauth_state') {
    return 'The OAuth sign-in session expired. Try signing in again.';
  }
  if (errorCode === 'oauth_denied') {
    return 'The OAuth provider rejected the sign-in request.';
  }
  if (errorCode === 'oauth_forbidden') {
    return 'Your email is not allowed to open this Rivet server UI.';
  }

  return errorCode ? 'OAuth sign-in failed. Try signing in again.' : '';
}

export function getServerUiOAuthStartPath(returnTo: string): string {
  const url = new URL('/__rivet_auth/oauth/start', 'http://rivet.local');
  url.searchParams.set('return_to', sanitizeUiAuthReturnTo(returnTo));
  return `${url.pathname}${url.search}`;
}

export function addServerUiOAuthError(returnTo: string, errorCode: string): string {
  return addUiAuthErrorToReturnTo(returnTo, errorCode);
}
