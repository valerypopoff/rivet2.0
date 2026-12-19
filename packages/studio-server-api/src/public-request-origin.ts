import type { IncomingMessage } from 'node:http';
import { isTrustedProxyRequest } from './auth.js';

function first(value: string | string[] | undefined): string | undefined {
  return (Array.isArray(value) ? value[0] : value)?.split(',', 1)[0]?.trim();
}

/** HTTP handlers and raw WebSocket upgrades must agree on the browser-facing origin. */
function parseRequestOrigin(req: IncomingMessage, trusted: boolean): URL | null {
  const host = (trusted && first(req.headers['x-forwarded-host'])) || req.headers.host;
  const forwarded = trusted ? first(req.headers['x-forwarded-proto']) : undefined;
  // Express supplies a protocol for HTTP requests. A proxied raw upgrade
  // needs the original protocol explicitly, even on a plaintext backend.
  let protocol = forwarded?.toLowerCase();
  if (!protocol) {
    if ('protocol' in req && typeof req.protocol === 'string') protocol = req.protocol;
    else if (!trusted) protocol = (req.socket as { encrypted?: boolean }).encrypted ? 'https' : 'http';
  }
  if (!host || (protocol !== 'https' && protocol !== 'http') || /[\s/\\?#@,]/.test(host)) return null;
  try {
    return new URL(`${protocol}://${host}`);
  } catch {
    return null;
  }
}

export function getPublicRequestOrigin(req: IncomingMessage): string | null {
  return parseRequestOrigin(req, isTrustedProxyRequest(req))?.origin ?? null;
}

export function isLocalhostUrl(url: URL): boolean {
  return ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
}

export function isLocalProxyRequest(req: IncomingMessage): boolean {
  if (!isTrustedProxyRequest(req)) return false;
  const url = parseRequestOrigin(req, true);
  return url !== null && isLocalhostUrl(url);
}

export function hasSameRequestOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin?.trim();
  return !!origin && origin === getPublicRequestOrigin(req);
}
