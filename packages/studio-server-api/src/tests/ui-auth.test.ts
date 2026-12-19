import express, { type Request } from 'express';
import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { listenTestServer } from './helpers/http-server-harness.js';
import { withMemoryAppSettings } from './helpers/memory-app-settings.js';
import { oauthCookie } from './helpers/oauth-http-fixture.js';
import { withScopedEnv } from './helpers/runtime-library-harness.js';

import { getExpectedProxyAuthToken, getExpectedUiSessionToken } from '../auth.js';
import { readSignedOAuthPayload } from '../oauth-browser-state.js';
import { requireOperatorAuth } from '../middleware/auth.js';
import { appSettingsRouter } from '../routes/app-settings.js';
import { uiAuthRouter } from '../routes/ui-auth.js';
import { createServerUiOAuthAuthorizationRedirect, getServerUiAuthMode } from '../server-ui-auth.js';
import { writeTrustedClientSettings } from '../trusted-client-settings.js';
import { addUiAuthErrorToReturnTo, removeUiAuthErrorFromReturnTo, sanitizeUiAuthReturnTo } from '../ui-auth-utils.js';
import { writeWebAppAuthSettings } from '../web-app-auth-settings.js';
import { createWebAppOAuthAuthorizationRedirect } from '../web-app-oauth.js';

const SERVER_UI_AUTH_ENV_KEYS = [
  'RIVET_ENABLE_DEVELOPMENT_AUTH',
  'RIVET_DEVELOPMENT_AUTH_CLIENTS',
  'RIVET_KEY',
  'RIVET_REQUIRE_UI_GATE_KEY',
  'RIVET_SERVER_UI_AUTH_MODE',
  'RIVET_SERVER_UI_OAUTH_PROVIDER',
  'RIVET_SERVER_UI_OAUTH_ADMIN_EMAILS',
  'RIVET_SERVER_UI_OAUTH_SESSION_SECRET',
] as const;

function withServerUiAuthEnv(
  values: Partial<Record<(typeof SERVER_UI_AUTH_ENV_KEYS)[number], string>>,
  run: () => Promise<void>,
) {
  return withScopedEnv(
    SERVER_UI_AUTH_ENV_KEYS,
    {
      RIVET_KEY: 'server-ui-auth-test-key',
      RIVET_ENABLE_DEVELOPMENT_AUTH: 'true',
      RIVET_DEVELOPMENT_AUTH_CLIENTS: '127.0.0.1',
      ...values,
    },
    () => withMemoryAppSettings(run),
  );
}

async function writeDummyServerUiOAuthSettings(adminEmails: string[]): Promise<void> {
  await writeWebAppAuthSettings({
    mode: 'ui-gate',
    provider: 'dummy',
    dummyEmail: 'admin@example.test',
    sessionSecret: 'server-ui-session-secret',
    serverUiAdminEmails: adminEmails,
  });
}

async function withUiAuthServer(run: (baseUrl: string) => Promise<void>): Promise<void> {
  const app = express();
  app.set('env', 'test');
  app.use('/api/app-settings', requireOperatorAuth, appSettingsRouter);
  app.use('/', uiAuthRouter);
  const server = await listenTestServer(http.createServer(app));
  try {
    await run(server.baseUrl);
  } finally {
    await server.close();
  }
}

function trustedProxyHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    'x-rivet-client-ip': '127.0.0.1',
    ...extra,
    'x-rivet-proxy-auth': getExpectedProxyAuthToken(),
    'x-forwarded-host': '127.0.0.1',
    'x-forwarded-proto': 'http',
  };
}

test('UI auth return paths preserve local app routes', () => {
  assert.equal(sanitizeUiAuthReturnTo('/'), '/');
  assert.equal(sanitizeUiAuthReturnTo('/apps/test-web-app/'), '/apps/test-web-app/');
  assert.equal(
    sanitizeUiAuthReturnTo('/apps/test-web-app/?question=hello#result'),
    '/apps/test-web-app/?question=hello#result',
  );
});

test('UI auth return paths reject external or malformed redirects', () => {
  for (const candidate of [
    undefined,
    '',
    'apps/test-web-app/',
    '//evil.test/apps/test-web-app/',
    'https://evil.test/apps/test-web-app/',
    '/apps/test-web-app/\nSet-Cookie: bad=1',
    '/apps\\test-web-app',
  ]) {
    assert.equal(sanitizeUiAuthReturnTo(candidate), '/');
  }
});

test('UI auth form errors return to the original page with auth_error added', () => {
  assert.equal(
    addUiAuthErrorToReturnTo('/apps/test-web-app/?question=hello#result', 'invalid'),
    '/apps/test-web-app/?question=hello&auth_error=invalid#result',
  );
  assert.equal(addUiAuthErrorToReturnTo('/?editor', 'forbidden'), '/?editor=&auth_error=forbidden');
  assert.equal(addUiAuthErrorToReturnTo('https://evil.test/', 'invalid'), '/?auth_error=invalid');
});

test('UI auth retry links strip stale auth_error from return paths', () => {
  assert.equal(
    removeUiAuthErrorFromReturnTo('/apps/test-web-app/?question=hello&auth_error=invalid#result'),
    '/apps/test-web-app/?question=hello#result',
  );
  assert.equal(removeUiAuthErrorFromReturnTo('/?auth_error=oauth_denied'), '/');
  assert.equal(removeUiAuthErrorFromReturnTo('https://evil.test/?auth_error=invalid'), '/');
});

test('explicit UI auth mode takes precedence over the legacy key flag', async () => {
  await withScopedEnv(['RIVET_REQUIRE_UI_GATE_KEY', 'RIVET_SERVER_UI_AUTH_MODE'], {}, () => {
    assert.equal(getServerUiAuthMode(), 'none');
    process.env.RIVET_REQUIRE_UI_GATE_KEY = 'true';
    assert.equal(getServerUiAuthMode(), 'key');
    process.env.RIVET_SERVER_UI_AUTH_MODE = 'oauth';
    assert.equal(getServerUiAuthMode(), 'oauth');
  });
});

test('switching to OAuth rejects a previous key session even when provider setup is incomplete', async () => {
  await withServerUiAuthEnv({ RIVET_SERVER_UI_AUTH_MODE: 'key', RIVET_ENABLE_DEVELOPMENT_AUTH: 'false' }, async () => {
    await writeWebAppAuthSettings({ provider: 'external', serverUiAdminEmails: [] });
    await withUiAuthServer(async (baseUrl) => {
      assert.equal((await fetch(baseUrl + '/ui-auth/check', { headers: trustedProxyHeaders() })).status, 401);
      const headers = trustedProxyHeaders({ cookie: `rivet_ui_token=${getExpectedUiSessionToken()}` });
      assert.equal((await fetch(`${baseUrl}/ui-auth/check`, { headers })).status, 204);
      process.env.RIVET_SERVER_UI_AUTH_MODE = 'oauth';
      assert.equal((await fetch(`${baseUrl}/ui-auth/check`, { headers })).status, 401);
      assert.equal((await fetch(`${baseUrl}/api/app-settings/server-ui-session`, { headers })).status, 403);
      const start = await fetch(`${baseUrl}/ui-auth/oauth/start`, { headers, redirect: 'manual' });
      assert.equal(start.status, 500);
      assert.ok(!(start.headers.get('set-cookie') ?? '').includes('rivet_ui_oauth_session='));
      // An operator can restart in key mode to finish setup without replacing keys or storage.
      process.env.RIVET_SERVER_UI_AUTH_MODE = 'key';
      assert.equal((await fetch(`${baseUrl}/ui-auth/check`, { headers })).status, 204);
    });
  });
});

test('key and OAuth prompts display the error and retry with a clean return path', async () => {
  await withServerUiAuthEnv({ RIVET_SERVER_UI_AUTH_MODE: 'key' }, async () => {
    await withUiAuthServer(async (baseUrl) => {
      const prompt = async (error: string) => {
        const response = await fetch(baseUrl + '/ui-auth/prompt', {
          headers: trustedProxyHeaders({ 'x-rivet-ui-return-to': '/apps/example?auth_error=' + error }),
        });
        assert.equal(response.status, 200);
        return response.text();
      };

      const key = await prompt('invalid');
      assert.match(key, /Access key was rejected/);
      assert.match(key, /name="return_to" type="hidden" value="\/apps\/example"/);
      assert.doesNotMatch(key, /auth_error=invalid/);

      process.env.RIVET_SERVER_UI_AUTH_MODE = 'oauth';
      await writeDummyServerUiOAuthSettings(['admin@example.test']);
      const oauth = await prompt('oauth_denied');
      assert.match(oauth, /OAuth provider rejected/);
      assert.match(oauth, /\/__rivet_auth\/oauth\/start\?return_to=%2Fapps%2Fexample"/);
      assert.doesNotMatch(oauth, /auth_error=oauth_denied/);
    });
  });
});

test('OAuth signing-secret precedence preserves the UI-only key fallback', async () => {
  const assertStateSignature = (redirect: { location: string }, secret: string) => {
    const state = new URL(redirect.location).searchParams.get('state');
    assert.ok(readSignedOAuthPayload(state, () => secret));
  };
  for (const { settings, secret, visitorAllowed } of [
    {
      settings: { sessionSecret: 'session-secret', clientSecret: 'client-secret' },
      secret: 'session-secret',
      visitorAllowed: true,
    },
    { settings: { clientSecret: 'client-secret' }, secret: 'client-secret', visitorAllowed: true },
    { settings: {}, secret: 'key-secret', visitorAllowed: false },
  ]) {
    await withServerUiAuthEnv({ RIVET_SERVER_UI_AUTH_MODE: 'oauth', RIVET_KEY: 'key-secret' }, async () => {
      await writeWebAppAuthSettings({
        mode: visitorAllowed ? 'oauth' : 'ui-gate',
        provider: visitorAllowed ? 'external' : 'dummy',
        authorizeUrl: 'https://oauth.example.test/authorize',
        tokenUrl: 'https://oauth.example.test/token',
        userUrl: 'https://oauth.example.test/profile',
        clientId: 'signing-policy-test',
        ...settings,
      });
      const headers = trustedProxyHeaders();
      headers['x-forwarded-proto'] = 'https, http';
      const req = {
        get: (name: string) => headers[name.toLowerCase()],
        headers,
        protocol: 'http',
        socket: { remoteAddress: '127.0.0.1' },
      } as unknown as Request;
      const ui = createServerUiOAuthAuthorizationRedirect(req, '/projects');
      assertStateSignature(ui, secret);
      assert.match(ui.cookies[0]!, /; Secure$/);
      if (visitorAllowed) {
        assertStateSignature(createWebAppOAuthAuthorizationRedirect(req, '/apps/tool'), secret);
      } else {
        await assert.rejects(writeWebAppAuthSettings({ mode: 'oauth' }), {
          status: 400,
          message: 'Session signing secret is required when OAuth web-app auth is enabled',
        });
      }
    });
  }
});

async function signInDummyAdmin(baseUrl: string, email: string) {
  const headers = trustedProxyHeaders();
  const start = await fetch(baseUrl + '/ui-auth/oauth/start?return_to=%2Fprojects', { headers, redirect: 'manual' });
  assert.equal(start.status, 302);
  const provider = new URL(start.headers.get('location')!);
  assert.equal(provider.pathname, '/__rivet_auth/oauth/dummy');
  const state = provider.searchParams.get('state');
  assert.ok(state);
  const dummy = await fetch(baseUrl + '/ui-auth/oauth/dummy', {
    method: 'POST',
    headers,
    body: new URLSearchParams({ state, email }),
    redirect: 'manual',
  });
  assert.equal(dummy.status, 303);
  const location = dummy.headers.get('location')!;
  assert.match(location, /^\/__rivet_auth\/oauth\/callback\?/);
  const cookie = oauthCookie(start.headers.getSetCookie(), 'rivet_ui_oauth_state');
  const callback = await fetch(baseUrl + location.replace('/__rivet_auth', '/ui-auth'), {
    headers: { ...headers, cookie },
    redirect: 'manual',
  });
  assert.equal(callback.status, 303);
  return callback;
}

test('dummy UI OAuth uses saved admins, clears cookies on logout and revokes access on removal', async () => {
  await withServerUiAuthEnv(
    {
      RIVET_SERVER_UI_AUTH_MODE: 'oauth',
      RIVET_SERVER_UI_OAUTH_PROVIDER: 'external',
      RIVET_SERVER_UI_OAUTH_ADMIN_EMAILS: 'other@example.test',
      RIVET_SERVER_UI_OAUTH_SESSION_SECRET: 'retired-secret',
    },
    async () => {
      await writeDummyServerUiOAuthSettings(['admin@example.test']);
      await withUiAuthServer(async (baseUrl) => {
        const denied = await signInDummyAdmin(baseUrl, 'other@example.test');
        assert.equal(denied.headers.get('location'), '/projects?auth_error=oauth_forbidden');
        assert.doesNotMatch(denied.headers.get('set-cookie') ?? '', /rivet_ui_oauth_session=/);

        const allowed = await signInDummyAdmin(baseUrl, 'admin@example.test');
        assert.equal(allowed.headers.get('location'), '/projects');
        const cookie = oauthCookie(allowed.headers.getSetCookie(), 'rivet_ui_oauth_session');
        const headers = trustedProxyHeaders({ cookie });
        const check = baseUrl + '/ui-auth/check';
        const sessionUrl = baseUrl + '/api/app-settings/server-ui-session';
        assert.equal((await fetch(check, { headers })).status, 204);

        const session = await fetch(sessionUrl, { headers });
        assert.equal(session.status, 200);
        assert.equal(session.headers.get('cache-control'), 'no-store');
        assert.deepEqual(await session.json(), { mode: 'oauth', email: 'admin@example.test' });
        const logout = await fetch(baseUrl + '/ui-auth/logout?return_to=%2F', { headers, redirect: 'manual' });
        assert.equal(logout.status, 303);
        assert.equal(logout.headers.get('location'), '/');
        for (const name of ['rivet_ui_oauth_session', 'rivet_ui_oauth_state', 'rivet_ui_token']) {
          assert.ok(
            logout.headers.getSetCookie().some((value) => value.startsWith(name + '=;') && value.includes('Max-Age=0')),
            name,
          );
        }
        assert.equal((await fetch(sessionUrl, { headers: trustedProxyHeaders() })).status, 403);

        await writeDummyServerUiOAuthSettings(['someone-else@example.test']);
        assert.equal((await fetch(check, { headers })).status, 401);
        await writeTrustedClientSettings({ trustedClients: ['127.0.0.1'] });
        const bypass = await fetch(sessionUrl, { headers });
        assert.equal(bypass.status, 200);
        assert.deepEqual(await bypass.json(), { mode: 'oauth', email: null });
      });
    },
  );
});

test('server UI session projection does not mistake trusted-client bypass or key login for OAuth', async () => {
  await withServerUiAuthEnv({}, async () => {
    await writeDummyServerUiOAuthSettings(['admin@example.test']);
    await writeTrustedClientSettings({ trustedClients: ['127.0.0.1'] });
    await withUiAuthServer(async (baseUrl) => {
      for (const mode of ['none', 'key', 'oauth'] as const) {
        process.env.RIVET_SERVER_UI_AUTH_MODE = mode;
        const response = await fetch(`${baseUrl}/api/app-settings/server-ui-session`, {
          headers: trustedProxyHeaders({ cookie: 'rivet_ui_oauth_session=forged' }),
        });
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), { mode, email: null });
        if (mode === 'key') {
          const keySession = await fetch(`${baseUrl}/api/app-settings/server-ui-session`, {
            headers: trustedProxyHeaders({
              'x-rivet-client-ip': '192.0.2.10',
              cookie: `rivet_ui_token=${getExpectedUiSessionToken()}`,
            }),
          });
          assert.equal(keySession.status, 200);
          assert.deepEqual(await keySession.json(), { mode: 'key', email: null });
        }
        const untrusted = await fetch(`${baseUrl}/api/app-settings/server-ui-session`);
        assert.equal(untrusted.status, 403);
      }
    });
  });
});
