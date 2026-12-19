import type { IncomingMessage } from 'node:http';
import { getVerifiedClientAddress } from './auth.js';
import { clientMatchesNetworks, normalizeClientNetwork } from './client-networks.js';
import { isLocalProxyRequest } from './public-request-origin.js';
import { createHttpError } from './utils/httpError.js';

const DUMMY_OAUTH_CODE_PREFIX = 'dummy:';
export const DUMMY_OAUTH_UNAVAILABLE =
  'Dummy OAuth is unavailable here. Open the Rivet development server on localhost or use an external OAuth provider.';

export function isDevelopmentAuthRequest(request: IncomingMessage): boolean {
  // The dev launcher publishes only the proxy on loopback. Docker may report
  // its gateway as the client, so check the browser origin through that proxy.
  if (process.env.RIVET_LOCAL_DEV_SERVER === 'true') return isLocalProxyRequest(request);

  // Other isolated test deployments must supply a verified client policy.
  if (process.env.RIVET_ENABLE_DEVELOPMENT_AUTH !== 'true') return false;
  const address = getVerifiedClientAddress(request);
  if (!address) return false;
  try {
    const networks = (process.env.RIVET_DEVELOPMENT_AUTH_CLIENTS ?? '')
      .split(',')
      .filter(Boolean)
      .map(normalizeClientNetwork);
    return clientMatchesNetworks(address, networks);
  } catch {
    return false;
  }
}

export function getDevelopmentAuthPolicyVersion(): string {
  if (process.env.RIVET_LOCAL_DEV_SERVER === 'true') return 'local-proxy-v1';
  return JSON.stringify([
    'verified-client-v1',
    process.env.RIVET_ENABLE_DEVELOPMENT_AUTH ?? '',
    process.env.RIVET_DEVELOPMENT_AUTH_CLIENTS ?? '',
  ]);
}

export function requireDevelopmentAuthRequest(request: IncomingMessage): void {
  if (!isDevelopmentAuthRequest(request)) throw createHttpError(403, DUMMY_OAUTH_UNAVAILABLE);
}

export function createDummyOAuthCode(email: string): string {
  return DUMMY_OAUTH_CODE_PREFIX + Buffer.from(email.trim().toLowerCase(), 'utf8').toString('base64url');
}

export function readDummyOAuthEmail(request: IncomingMessage, code: string): string {
  requireDevelopmentAuthRequest(request);
  if (!code.startsWith(DUMMY_OAUTH_CODE_PREFIX)) throw createHttpError(401, 'OAuth dummy code is invalid');
  const email = Buffer.from(code.slice(DUMMY_OAUTH_CODE_PREFIX.length), 'base64url').toString('utf8').trim().toLowerCase();
  if (!email) throw createHttpError(401, 'OAuth dummy profile did not include email');
  return email;
}
