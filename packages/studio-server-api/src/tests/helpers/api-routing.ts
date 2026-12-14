import assert from 'node:assert/strict';
import http from 'node:http';
import { createApiApp } from '../../app.js';
import { getExpectedProxyAuthToken, getExpectedUiSessionToken } from '../../auth.js';
import type { ApiRuntimeProfile } from '../../runtime-profile.js';
import { listenTestServer } from './http-server-harness.js';

// Clear before the settings backend seeds its first route snapshot.
export const apiRoutingEnvKeys = [
  'RIVET_API_PROFILE',
  'RIVET_HA_CONTROL_PLANE_MODE',
  'RIVET_HA_MAINTENANCE',
  'RIVET_SERVER_UI_AUTH_MODE',
  'RIVET_REQUIRE_UI_GATE_KEY',
  'RIVET_PUBLISHED_WORKFLOWS_BASE_PATH',
  'RIVET_LATEST_WORKFLOWS_BASE_PATH',
  'RIVET_PUBLISHED_APPS_BASE_PATH',
  'RIVET_LATEST_APPS_BASE_PATH',
  'RIVET_WEB_APPS_BASE_PATH',
  'RIVET_LATEST_WEB_APPS_BASE_PATH',
] as const;

export async function startServer(
  profile: ApiRuntimeProfile = 'control',
  options?: Parameters<typeof createApiApp>[1],
) {
  const server = http.createServer(createApiApp(profile, options));
  return { server, ...(await listenTestServer(server)) };
}

export function trustedProxyHeaders() {
  return { 'x-rivet-proxy-auth': getExpectedProxyAuthToken() };
}

export function operatorSessionHeaders() {
  return { ...trustedProxyHeaders(), cookie: `rivet_ui_token=${getExpectedUiSessionToken()}` };
}

export async function putSettings(baseUrl: string, resource: string, draft: Record<string, unknown>) {
  const response = await fetch(`${baseUrl}/api/app-settings/${resource}`, {
    method: 'PUT',
    headers: { ...trustedProxyHeaders(), 'content-type': 'application/json' },
    body: JSON.stringify(draft),
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(response.status, 200, resource);
  const saved = (await response.json()) as Record<string, unknown>;
  assert.equal(saved.source, 'app-settings', resource);
  return saved;
}

/** A mounted route reports a timed domain error. Only an unmatched route returns the generic 404. */
export async function assertRoute404(
  url: string,
  method: 'GET' | 'POST',
  domainError?: string,
  headers?: Record<string, string>,
) {
  const response = await fetch(url, {
    method,
    redirect: 'manual',
    signal: AbortSignal.timeout(5000),
    headers: method === 'POST' ? { ...headers, 'content-type': 'application/json' } : headers,
    body: method === 'POST' ? '{}' : undefined,
  });
  const label = `${method} ${url}`;
  assert.equal(response.status, 404, label);
  const body = await response.json();
  const duration = response.headers.get('x-duration-ms');
  if (domainError === undefined) {
    assert.equal(duration, null, label);
    assert.deepEqual(body, { error: 'Not found' }, label);
  } else {
    assert.match(duration ?? '', /^\d+$/, label);
    assert.equal(body.error, domainError, label);
    assert.equal(body.durationMs, Number(duration), label);
  }
}
