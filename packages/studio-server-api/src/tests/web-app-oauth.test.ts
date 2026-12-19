import type { Request } from 'express';
import assert from 'node:assert/strict';
import test from 'node:test';

import { getExpectedProxyAuthToken } from '../auth.js';
import { readSignedOAuthPayload } from '../oauth-browser-state.js';
import { writeWebAppAuthSettings } from '../web-app-auth-settings.js';
import {
  createWebAppOAuthAuthorizationRedirect,
  resolveWebAppOAuthAccess,
  WEB_APP_OAUTH_SELECT_ACCOUNT_PROMPT,
} from '../web-app-oauth.js';
import { withMemoryAppSettings } from './helpers/memory-app-settings.js';
import { withScopedEnv } from './helpers/runtime-library-harness.js';

const external = {
  mode: 'oauth',
  provider: 'external',
  authorizeUrl: 'https://oauth.example.test/authorize',
  tokenUrl: 'https://oauth.example.test/token',
  userUrl: 'https://oauth.example.test/profile',
  clientId: 'client-id',
  clientSecret: 'client-secret',
};

function request(extra: Record<string, string> = {}) {
  const headers: Record<string, string> = {
    host: 'api.internal:80',
    'x-rivet-proxy-auth': getExpectedProxyAuthToken(),
    'x-rivet-client-ip': '127.0.0.1',
    'x-forwarded-host': 'apps.example.test:9443, internal',
    'x-forwarded-proto': 'https, http',
    ...extra,
  };
  return { headers, protocol: 'http', get: (name: string) => headers[name.toLowerCase()] } as Request;
}

function withProxy(run: () => Promise<void>) {
  const env = {
    RIVET_KEY: 'web-app-oauth-test-key',
    RIVET_PUBLISHED_APPS_BASE_PATH: '/apps',
    RIVET_LOCAL_DEV_SERVER: 'true',
    RIVET_ENABLE_DEVELOPMENT_AUTH: undefined,
    RIVET_DEVELOPMENT_AUTH_CLIENTS: undefined,
  };
  return withScopedEnv(Object.keys(env), env, () => withMemoryAppSettings(run));
}

test('visitor redirects bind the sanitized return path to the state cookie and honor callback precedence', () =>
  withProxy(async () => {
    await writeWebAppAuthSettings(external);
    const redirect = createWebAppOAuthAuthorizationRedirect(request(), 'https://other.example.test/apps/owned');
    const location = new URL(redirect.location);
    assert.equal(location.origin + location.pathname, external.authorizeUrl);
    assert.equal(location.searchParams.get('response_type'), 'code');
    assert.equal(location.searchParams.get('client_id'), external.clientId);
    assert.equal(location.searchParams.get('redirect_uri'), 'https://apps.example.test:9443/apps/auth/callback');
    const state = location.searchParams.get('state')!;
    assert.equal(readSignedOAuthPayload(state, () => external.clientSecret)?.returnTo, '/');
    assert.equal(redirect.cookies[0]!.split(';')[0], 'rivet_web_app_oauth_state=' + state);
    assert.match(redirect.cookies[0]!, /; Secure$/);

    const callbackUrl = 'https://rivet.example.test/apps/auth/callback';
    await writeWebAppAuthSettings({ callbackUrl });
    const retry = createWebAppOAuthAuthorizationRedirect(
      request(),
      '/apps/my-tool?x=1&auth_prompt=select_account&auth_action=login&auth_error=oauth_failed#top',
      { prompt: WEB_APP_OAUTH_SELECT_ACCOUNT_PROMPT },
    );
    const params = new URL(retry.location).searchParams;
    assert.equal(params.get('redirect_uri'), callbackUrl);
    assert.equal(params.get('prompt'), 'select_account');
    const payload = readSignedOAuthPayload(params.get('state'), () => external.clientSecret);
    assert.equal(payload?.returnTo, '/apps/my-tool?x=1#top');
  }));

test('provider URLs require HTTPS except on loopback', () =>
  withProxy(async () => {
    await assert.rejects(
      writeWebAppAuthSettings({ ...external, authorizeUrl: 'http://oauth.example.test/authorize' }),
      /Authorization URL must use https unless it targets localhost/,
    );
    await writeWebAppAuthSettings({
      ...external,
      authorizeUrl: 'http://localhost:9080/authorize',
      tokenUrl: 'http://127.0.0.1:9080/token',
      userUrl: 'http://[::1]:9080/profile',
    });
    const local = request({ 'x-forwarded-host': 'localhost:8081', 'x-forwarded-proto': 'http' });
    const auth = createWebAppOAuthAuthorizationRedirect(local, '/apps/my-tool');
    assert.equal(new URL(auth.location).searchParams.get('redirect_uri'), 'http://localhost:8081/apps/auth/callback');
    assert.doesNotMatch(auth.cookies[0]!, /Secure/);
  }));

test('dev dummy OAuth follows the loopback proxy origin even when Docker reports its gateway', () =>
  withProxy(async () => {
    await writeWebAppAuthSettings({ mode: 'oauth', provider: 'dummy', sessionSecret: 'test-secret' });
    const login = (host: string, extra: Record<string, string> = {}) =>
      createWebAppOAuthAuthorizationRedirect(
        request({ 'x-forwarded-host': host, 'x-forwarded-proto': 'http', 'x-rivet-client-ip': '172.18.0.1', ...extra }),
        '/apps/my-tool',
      );
    for (const host of ['localhost:8081', '127.0.0.1:8081', '[::1]:8081']) {
      const url = new URL(login(host).location);
      assert.equal(url.origin + url.pathname, `http://${host}/apps/auth/dummy`);
      assert.deepEqual([...url.searchParams.keys()], ['state']);
    }
    assert.throws(() => login('localhost.example.test'), { status: 403 });
    assert.throws(() => login('localhost', { host: 'localhost', 'x-rivet-proxy-auth': '' }), { status: 403 });
    delete process.env.RIVET_LOCAL_DEV_SERVER;
    assert.throws(() => login('localhost'), { status: 403 });
  }));

test('only published apps can grant public access and the public marker is never a member email', () =>
  withMemoryAppSettings(async () => {
    await writeWebAppAuthSettings(external);
    const session = { email: 'user@example.com', expiresAt: Date.now() + 60_000, settingsVersion: 'v1' };
    const emails = ['*@*', 'USER@example.com'];
    assert.equal(resolveWebAppOAuthAccess('published', null, []), null);
    assert.equal(resolveWebAppOAuthAccess('published', null, ['*@example.com']), null);
    assert.equal(resolveWebAppOAuthAccess('published', null, emails), 'public');
    assert.equal(resolveWebAppOAuthAccess('latest', null, emails), null);
    assert.equal(resolveWebAppOAuthAccess('published', session, ['other@example.com']), null);
    assert.equal(resolveWebAppOAuthAccess('published', session, ['USER@example.com']), 'member');
    assert.equal(resolveWebAppOAuthAccess('published', session, ['*@*']), 'public');
    assert.equal(resolveWebAppOAuthAccess('latest', session, ['*@*']), null);
    assert.equal(resolveWebAppOAuthAccess('latest', session, emails), 'member');
    assert.equal(resolveWebAppOAuthAccess('latest', { ...session, email: '*@*' }, emails), null);
  }));
