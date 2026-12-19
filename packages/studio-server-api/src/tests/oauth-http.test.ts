import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import test from 'node:test';
import { readSignedOAuthPayload, signOAuthPayload } from '../oauth-browser-state.js';
import {
  startOAuthFixtureProcess,
  startOAuthHttpFixture,
  oauthCallback,
  oauthCookie,
  type OAuthProviderRequest,
  type OAuthRedirect,
  type OAuthStatus,
} from './helpers/oauth-http-fixture.js';

let fixture: Awaited<ReturnType<typeof startOAuthHttpFixture>>;
test.before(async () => {
  fixture = await startOAuthHttpFixture();
});
test.beforeEach(async () => {
  await fixture.command('reset');
});
test.after(async () => {
  if (fixture) {
    await Promise.all([fixture.close(), fixture.close()]);
    await assert.rejects(fs.stat(fixture.root), { code: 'ENOENT' });
  }
});
const stateName = (surface: 'ui' | 'visitor') =>
  surface === 'ui' ? 'rivet_ui_oauth_state' : 'rivet_web_app_oauth_state';
const sessionName = (surface: 'ui' | 'visitor') =>
  surface === 'ui' ? 'rivet_ui_oauth_session' : 'rivet_web_app_oauth_session';

function request(url: string, options: RequestInit = {}) {
  return fetch(new URL(url, fixture.baseUrl), { ...options, signal: AbortSignal.timeout(15_000) });
}

const sessionSecret = () => 'fixture-session-v1';

async function sessionStatus(cookie: string): Promise<OAuthStatus> {
  const response = await request('/fixture/status', { headers: { cookie } });
  assert.equal(response.status, 200);
  return response.json();
}

async function changeDuringExchange<T>(
  stage: 'token' | 'profile',
  start: () => Promise<T>,
  change: Record<string, unknown>,
): Promise<T> {
  await fixture.command('hold', { stage });
  const pending = start();
  const settled = pending.catch(() => undefined);
  try {
    await fixture.command('wait-held');
    await fixture.command('configure', change);
  } finally {
    await Promise.all([fixture.command('release'), settled]);
  }
  return pending;
}

const clearedState = (surface: 'ui' | 'visitor') => `${stateName(surface)}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;

async function callback(surface: 'ui' | 'visitor', email = 'admin@example.test', redirect?: OAuthRedirect) {
  const authorization = redirect ?? (await fixture.command<OAuthRedirect>('start', { surface }));
  const response = await request(oauthCallback(fixture.baseUrl, surface, authorization, email), {
    headers: { cookie: oauthCookie(authorization.cookies, stateName(surface)) },
    redirect: 'manual',
  });
  await response.text();
  return response;
}

test('selecting an external provider closes both dummy forms on the dev server', async () => {
  for (const path of ['/apps/auth/dummy', '/__rivet_auth/oauth/dummy']) {
    for (const method of ['GET', 'POST']) {
      const response = await request(path, { method, redirect: 'manual' });
      assert.equal(response.status, 403, method + ' ' + path);
      assert.match(response.headers.get('cache-control') ?? '', /no-store/);
      await response.text();
    }
  }
});

for (const surface of ['ui', 'visitor'] as const) {
  for (const clientAuthMethod of ['body', 'basic']) {
    test(`${surface} callback uses ${clientAuthMethod} credentials and normalizes the session`, async () => {
      await fixture.command('configure', { clientAuthMethod });
      const email = surface === 'ui' ? ' Admin@Example.Test ' : ' Visitor@Example.Test ';
      const code = Buffer.from(email).toString('base64url');
      const returnTo = surface === 'ui' ? '/fixture/ui' : '/fixture/app?x=1#top';
      const auth = await fixture.command<OAuthRedirect>('start', { surface, returnTo });
      const response = await callback(surface, email, auth);
      assert.equal(response.status, 303);
      assert.equal(response.headers.get('location'), returnTo);
      assert.equal(response.headers.get('cache-control'), 'no-store, no-cache, must-revalidate');
      const cookie = oauthCookie(response.headers.getSetCookie(), sessionName(surface));
      const status = await sessionStatus(cookie);
      assert.equal(
        surface === 'ui' ? status.uiEmail : status.visitorEmail,
        surface === 'ui' ? 'admin@example.test' : 'visitor@example.test',
      );
      assert.equal(surface === 'ui' ? status.uiAllowed : status.visitorAllowed, true);
      const requests = await fixture.command<OAuthProviderRequest[]>('requests');
      assert.deepEqual(
        requests.map((request) => [request.stage, request.method]),
        [
          ['token', 'POST'],
          ['profile', 'GET'],
        ],
      );
      const body = new URLSearchParams(requests[0]!.body);
      assert.equal(requests[0]!.contentType, 'application/x-www-form-urlencoded');
      assert.equal(requests[0]!.accept, 'application/json');
      assert.equal(requests[1]!.accept, 'application/json');
      assert.deepEqual(
        [...body],
        [
          ['grant_type', 'authorization_code'],
          ['code', code],
          [
            'redirect_uri',
            `${fixture.baseUrl}${surface === 'ui' ? '/__rivet_auth/oauth/callback' : '/apps/auth/callback'}`,
          ],
          ...(clientAuthMethod === 'body'
            ? [
                ['client_id', 'fixture-client'],
                ['client_secret', 'fixture-client-secret'],
              ]
            : []),
        ],
      );
      assert.equal(
        requests[0]!.authorization,
        clientAuthMethod === 'basic'
          ? `Basic ${Buffer.from('fixture-client:fixture-client-secret').toString('base64')}`
          : '',
      );
      assert.equal(requests[1]!.authorization, `Bearer ${code}`);
      assert.equal(requests[1]!.body, '');
    });
  }

  test(`${surface} mounted callback holds its request settings while the next request rejects its old cookie`, async () => {
    const redirect = await fixture.command<OAuthRedirect>('start', { surface });
    const state = readSignedOAuthPayload(new URL(redirect.location).searchParams.get('state'), sessionSecret);
    assert.ok(state?.settingsVersion);
    const completed = await changeDuringExchange('profile', () => callback(surface, 'admin@example.test', redirect), {
      sessionSecret: 'fixture-session-v2',
    });
    assert.equal(completed.status, 303);
    const cookie = oauthCookie(completed.headers.getSetCookie(), sessionName(surface));
    const value = cookie.slice(cookie.indexOf('=') + 1);
    assert.equal(readSignedOAuthPayload(value, sessionSecret)?.settingsVersion, state.settingsVersion);
    const status = await sessionStatus(cookie);
    assert.equal(surface === 'ui' ? status.uiEmail : status.visitorEmail, null);
    assert.deepEqual(
      (await fixture.command<OAuthProviderRequest[]>('requests')).map((request) => request.stage),
      ['token', 'profile'],
    );
  });

  test(`${surface} invalid initial state makes no provider call and preserves state clearing`, async () => {
    const response = await request(
      `${surface === 'ui' ? '/ui-auth/oauth/callback' : '/apps/auth/callback'}?code=bad&state=bad`,
      { redirect: 'manual' },
    );
    await response.text();
    assert.equal(response.status, 303);
    assert.equal(response.headers.get('location'), '/?auth_error=oauth_state');
    assert.deepEqual(response.headers.getSetCookie(), [clearedState(surface)]);
    assert.deepEqual(await fixture.command('requests'), []);
  });

  test(`${surface} compares the signed return path with its own state cookie policy`, async () => {
    const redirect = await fixture.command<OAuthRedirect>('start', { surface });
    const state = new URL(redirect.location).searchParams.get('state')!;
    const payload = readSignedOAuthPayload(state, sessionSecret);
    assert.ok(payload);
    const changedCookie = signOAuthPayload({ ...payload, returnTo: '/different' }, sessionSecret);
    const response = await request(oauthCallback(fixture.baseUrl, surface, redirect, 'admin@example.test'), {
      headers: { cookie: `${stateName(surface)}=${changedCookie}` },
      redirect: 'manual',
    });
    await response.text();
    assert.equal(response.status, 303);
    assert.equal(response.headers.get('location'), surface === 'ui' ? '/?auth_error=oauth_state' : '/fixture/app');
    assert.equal((await fixture.command<OAuthProviderRequest[]>('requests')).length, surface === 'ui' ? 0 : 2);
  });

  for (const [behavior, expectedCode, expectedStages] of [
    [{ tokenStatus: 503 }, 'oauth_token', ['token']],
    [{ missingToken: true }, 'oauth_token', ['token']],
    [{ disconnect: 'token' }, 'oauth_failed', ['token']],
    [{ disconnect: 'profile' }, 'oauth_failed', ['token', 'profile']],
    [{ profileStatus: 503 }, 'oauth_failed', ['token', 'profile']],
    [{ missingEmail: true }, 'oauth_profile', ['token', 'profile']],
  ] as const) {
    test(`${surface} maps ${JSON.stringify(behavior)} to ${expectedCode}`, async () => {
      await fixture.command('behavior', behavior);
      const response = await callback(surface);
      assert.equal(response.status, 303);
      assert.equal(
        response.headers.get('location'),
        `/fixture/${surface === 'ui' ? 'ui' : 'app'}?auth_error=${expectedCode}`,
      );
      assert.equal(response.headers.get('cache-control'), 'no-store, no-cache, must-revalidate');
      assert.deepEqual(response.headers.getSetCookie(), [clearedState(surface)]);
      assert.deepEqual(
        (await fixture.command<OAuthProviderRequest[]>('requests')).map((entry) => entry.stage),
        expectedStages,
      );
    });
  }
}

test('fixture rejects an unserializable command without retaining its deadline', async () => {
  const timers = () => process.getActiveResourcesInfo().filter((kind) => kind === 'Timeout').length;
  const before = timers();
  await assert.rejects(fixture.command('configure', { unsupported: 1n }), TypeError);
  assert.equal(timers(), before);
  assert.deepEqual(await fixture.command('requests'), []);
});

test('fixture cleanup rejects an unexpected child exit and still removes its owned root', async () => {
  const crashed = await startOAuthFixtureProcess([
    '-e',
    "process.once('message', () => process.exit(1)); process.send({ ready: { baseUrl: 'unused' } });",
  ]);
  try {
    await assert.rejects(crashed.command('crash'), /OAuth fixture exited/);
    await Promise.all([
      assert.rejects(crashed.close(), /OAuth fixture exited/),
      assert.rejects(crashed.close(), /OAuth fixture exited/),
    ]);
    await assert.rejects(fs.stat(crashed.root), { code: 'ENOENT' });
  } finally {
    await crashed.close().catch(() => undefined);
  }
});

test('fixture startup failure preserves its diagnostics and removes its owned root', async () => {
  const roots = async () =>
    (await fs.readdir(os.tmpdir())).filter((name) => name.startsWith(`rivet-oauth-${process.pid}-`)).sort();
  const before = await roots();
  await assert.rejects(
    startOAuthFixtureProcess(['--oauth-fixture-invalid-option']),
    /OAuth fixture startup exited[\s\S]*oauth-fixture-invalid-option/,
  );
  assert.deepEqual(await roots(), before);
});

test('a web app using the server UI gate retries admin OAuth and returns to the original draft', async () => {
  await fixture.command('configure', { mode: 'ui-gate' });
  const draft = '/apps-latest/reader?storageScope=chapter-42';
  const prompt = await request(draft + '&auth_error=oauth_forbidden');
  assert.equal(prompt.status, 401);
  const html = await prompt.text();
  assert.match(html, /Your email is not allowed/);
  const start = '/__rivet_auth/oauth/start?return_to=' + encodeURIComponent(draft);
  assert.ok(html.includes(`href="${start}"`));

  const redirect = await request(start, { redirect: 'manual' });
  assert.equal(redirect.status, 302);
  const accepted = await callback('ui', 'admin@example.test', {
    location: redirect.headers.get('location')!,
    cookies: redirect.headers.getSetCookie(),
  });
  assert.equal(accepted.headers.get('location'), draft);
  const cookie = oauthCookie(accepted.headers.getSetCookie(), sessionName('ui'));
  assert.equal((await sessionStatus(cookie)).uiAllowed, true);
});

test('UI admission checks the current admin list after provider reads', async () => {
  const denied = await callback('ui', 'denied@example.test');
  assert.match(denied.headers.get('location')!, /oauth_forbidden$/);
  assert.equal((await fixture.command<OAuthProviderRequest[]>('requests')).length, 2);
  await fixture.command('configure', { serverUiAdminEmails: [] });
  assert.match((await callback('ui')).headers.get('location')!, /oauth_forbidden$/);
});

test('UI revocation observes settings changes outside the opening snapshot', async () => {
  const accepted = await callback('ui');
  await fixture.command('watch-ui', { cookie: oauthCookie(accepted.headers.getSetCookie(), sessionName('ui')) });
  assert.equal(await fixture.command('revocations'), 0);
  await fixture.command('configure', { sessionSecret: 'fixture-session-v2' });
  assert.equal(await fixture.command('revocations'), 1);
});

const completeUi = () =>
  fixture.command<string>('direct-ui', { code: Buffer.from('admin@example.test').toString('base64url') });

test('direct UI completion re-reads the claim after token exchange', async () => {
  await assert.rejects(
    changeDuringExchange('token', completeUi, { emailClaim: 'account.changed' }),
    /OAuth profile did not include account.changed/,
  );
});

test('direct UI completion stops before sending a token to a replacement profile endpoint', async () => {
  const { userUrl } = await fixture.command<{ userUrl: string }>('configure');
  await assert.rejects(
    changeDuringExchange('token', completeUi, { userUrl: userUrl + '?replacement=1' }),
    /OAuth provider changed during sign-in/,
  );
  assert.deepEqual((await fixture.command<OAuthProviderRequest[]>('requests')).map((r) => r.stage), ['token']);
});

test('direct UI completion signs with the current secret outside a request snapshot', async () => {
  const cookie = await changeDuringExchange('profile', completeUi, { sessionSecret: 'fixture-session-v2' });
  assert.equal((await sessionStatus(oauthCookie(cookie, sessionName('ui')))).uiEmail, 'admin@example.test');
});

test('session fingerprints stay compatible and cannot cross surfaces or omit a version', async () => {
  await fixture.command('configure', {
    authorizeUrl: 'https://oauth.example.test/authorize',
    tokenUrl: 'https://oauth.example.test/token',
    userUrl: 'https://oauth.example.test/profile',
    callbackUrl: 'http://127.0.0.1/apps/auth/callback',
  });
  // Fixed fingerprints make changes to settings serialization or secret selection visible.
  const expiresAt = 4_102_444_800_000;
  const ui = signOAuthPayload(
    {
      email: 'admin@example.test',
      expiresAt,
      settingsVersion: 'h9IPrLS4e6Fis-YPXT-Sufe0fIpcaGM3Emuq5aTOCbo',
    },
    sessionSecret,
  );
  const visitor = signOAuthPayload(
    {
      email: 'visitor@example.test',
      expiresAt,
      settingsVersion: 'TtVoSwqHNe-1r_giU9b5bjXdfGSU8Y8fB22S9hEH0do',
    },
    sessionSecret,
  );
  const sessions = (admin: string, app: string) =>
    sessionStatus(`${sessionName('ui')}=${admin}; ${sessionName('visitor')}=${app}`);
  assert.deepEqual(await sessions(ui, visitor), {
    uiEmail: 'admin@example.test',
    uiAllowed: true,
    visitorEmail: 'visitor@example.test',
    visitorAllowed: true,
  });
  const denied = { uiEmail: null, uiAllowed: false, visitorEmail: null, visitorAllowed: false };
  assert.deepEqual(await sessions(visitor, ui), denied);
  const legacy = signOAuthPayload({ email: 'admin@example.test', expiresAt }, sessionSecret);
  assert.deepEqual(await sessions(legacy, legacy), denied);
});

for (const [name, change] of [
  ['changing scopes', { scopes: 'email profile' }],
  ['rotating only the client secret', { clientSecret: 'new-client-secret' }],
  ['disabling visitor OAuth', { mode: 'ui-gate' }],
] as const) {
  test(`${name} invalidates both visitor sessions and pending callbacks`, async () => {
    const active = await callback('visitor', 'visitor@example.test');
    const cookie = oauthCookie(active.headers.getSetCookie(), sessionName('visitor'));
    assert.equal((await sessionStatus(cookie)).visitorAllowed, true);
    const pending = await fixture.command<OAuthRedirect>('start', { surface: 'visitor' });
    await fixture.command('configure', change);
    assert.equal((await sessionStatus(cookie)).visitorEmail, null);
    const stale = await callback('visitor', 'visitor@example.test', pending);
    assert.equal(stale.status, 303);
    assert.equal(stale.headers.get('location'), '/fixture/app?auth_error=oauth_state');
    assert.deepEqual(stale.headers.getSetCookie(), [clearedState('visitor')]);
    assert.equal((await fixture.command<OAuthProviderRequest[]>('requests')).length, 2);
  });
}

test('visitor profile logging requires explicit opt-in and preserves the raw claim', async () => {
  const email = 'Visitor@Example.Test';
  await callback('visitor', email);
  assert.deepEqual(await fixture.command('profile-logs'), []);
  await fixture.command('configure', { debugLogProfile: true });
  await callback('visitor', email);
  assert.deepEqual(await fixture.command('profile-logs'), [JSON.stringify({ account: { email } })]);
});

test('visitor logout expires both direct cookies and only returns to a clean local path', async () => {
  for (const [returnTo, selectAccount, expected] of [
    ['/apps/my-tool?x=1', false, '/apps/my-tool?x=1'],
    ['https://other.example.test/apps/my-tool', false, '/'],
    [
      '/apps/my-tool?x=1&auth_action=login&auth_prompt=select_account&auth_error=oauth_failed#top',
      true,
      '/apps/my-tool?x=1&auth_prompt=select_account#top',
    ],
  ] as const) {
    const query = new URLSearchParams({ return_to: returnTo });
    if (selectAccount) query.set('select_account', '1');
    const response = await request('/apps/auth/logout?' + query, { redirect: 'manual' });
    assert.equal(response.status, 303);
    assert.equal(response.headers.get('location'), expected);
    const cookies = response.headers.getSetCookie();
    for (const name of [stateName('visitor'), sessionName('visitor')]) {
      assert.ok(
        cookies.some((cookie) => cookie.startsWith(name + '=;') && cookie.includes('Max-Age=0')),
        name,
      );
    }
  }
});

test('stale cookies are cleared even if the visitor signing settings have been removed', async () => {
  await fixture.command('clear-settings');
  const response = await request('/apps/auth/callback?code=abc&state=stale.payload', {
    headers: { cookie: 'rivet_web_app_oauth_state=stale.cookie' },
    redirect: 'manual',
  });
  assert.equal(response.headers.get('location'), '/?auth_error=oauth_state');
  assert.deepEqual(response.headers.getSetCookie(), [clearedState('visitor')]);
  assert.deepEqual(await fixture.command('requests'), []);
});

test('an error without state preserves the direct return path and any pending login', async () => {
  const direct = await fixture.command<OAuthRedirect>('start', {
    surface: 'visitor',
    returnTo: '/fixture/app?x=1#top',
  });
  const pending = '__Host-rivet_web_app_popup_' + 'a'.repeat(43) + '=pending';
  const cookie = oauthCookie(direct.cookies, stateName('visitor')) + '; ' + pending;
  const denied = await request('/apps/auth/callback?error=invalid_scope', { headers: { cookie }, redirect: 'manual' });
  assert.equal(denied.status, 303);
  assert.equal(denied.headers.get('location'), '/fixture/app?x=1&auth_error=oauth_denied#top');
  assert.equal(denied.headers.get('set-cookie'), null);
  const popup = await request('/apps/auth/callback?error=invalid_scope', {
    headers: { cookie: pending },
    redirect: 'manual',
  });
  assert.equal(popup.headers.get('location'), '/apps/auth/embed/finish?auth_error=oauth_denied');
  assert.equal(popup.headers.get('set-cookie'), null);
});

test('new sign-ins trim abandoned attempts without expiring other cookie types', async () => {
  for (const kind of ['popup', 'verifier']) {
    const names = [...'abcde'].map((id) => '__Host-rivet_web_app_' + kind + '_' + id.repeat(43));
    const cookie = [...names, '__Host-rivet_web_app_session', 'rivet_web_app_oauth_state']
      .map((name) => name + '=value')
      .join('; ');
    const response =
      kind === 'popup'
        ? await request('/apps/auth/embed/start?challenge=' + 'x'.repeat(43), {
            headers: { cookie },
            redirect: 'manual',
          })
        : await request('/apps/auth/embed/prepare', { method: 'POST', headers: { cookie, origin: fixture.baseUrl } });
    const updates = response.headers.getSetCookie();
    const expired = updates.filter((value) => value.includes('Max-Age=0'));
    assert.deepEqual(
      expired.map((value) => value.split('=')[0]),
      names.slice(0, 2),
    );
    assert.equal(updates.length, 3);
  }
});

async function prepareEmbeddedLogin() {
  const prepare = await request('/apps/auth/embed/prepare', { method: 'POST', headers: { origin: fixture.baseUrl } });
  assert.equal(prepare.status, 200);
  const { challenge } = await prepare.json();
  const verifier = oauthCookie(prepare.headers.getSetCookie(), '__Host-rivet_web_app_verifier_' + challenge);
  assert.match(prepare.headers.get('set-cookie')!, /HttpOnly; Secure; SameSite=None; Partitioned/);
  return { challenge, verifier };
}

function redeemEmbeddedLogin(cookie: string, { result, challenge }: { result: string; challenge: string }) {
  return request('/apps/auth/embed/session', {
    method: 'POST',
    headers: { cookie, origin: fixture.baseUrl, 'content-type': 'application/json' },
    body: JSON.stringify({ result, challenge }),
  });
}

test('embedded login rejects foreign origins and malformed popup starts', async () => {
  for (const route of ['prepare', 'claim', 'session', 'check']) {
    for (const origin of [undefined, 'null', 'https://parent.example']) {
      const response = await request('/apps/auth/embed/' + route, {
        method: 'POST',
        headers: origin ? { origin } : {},
      });
      assert.equal(response.status, 403, route);
      assert.equal(response.headers.get('set-cookie'), null);
      assert.equal(response.headers.get('access-control-allow-origin'), null);
    }
  }
  assert.equal((await request('/apps/auth/embed/start?challenge=invalid')).status, 400);
  const foreign = await request('/apps/auth/embed/start?challenge=' + 'a'.repeat(43), {
    headers: { 'Sec-Fetch-Site': 'cross-site' },
    redirect: 'manual',
  });
  assert.equal(foreign.status, 403);
  assert.equal(foreign.headers.get('set-cookie'), null);
  assert.deepEqual(await fixture.command('requests'), []);
});

test('only the initiating frame can redeem a finished popup and settings changes revoke the result', async () => {
  const { challenge, verifier } = await prepareEmbeddedLogin();
  const start = await request('/apps/auth/embed/start?challenge=' + challenge, { redirect: 'manual' });
  const popupCookies = start.headers.getSetCookie();
  assert.equal(start.status, 302);
  const callbackUrl = oauthCallback(
    fixture.baseUrl,
    'visitor',
    { location: start.headers.get('location')!, cookies: popupCookies },
    'visitor@example.test',
  );
  const popupName = '__Host-rivet_web_app_popup_' + challenge;
  const state = oauthCookie(popupCookies, popupName);
  const claimUrl = '/apps/auth/embed/claim?challenge=' + challenge;
  const claimResult = (cookie = '') =>
    request(claimUrl, { method: 'POST', headers: { origin: fixture.baseUrl, cookie } });
  const early = await claimResult(state);
  assert.equal(early.status, 409);
  assert.equal(early.headers.get('set-cookie'), null);
  const completed = await request(callbackUrl, { headers: { cookie: state }, redirect: 'manual' });
  assert.equal(completed.headers.get('location'), '/apps/auth/embed/finish?challenge=' + challenge);
  assert.doesNotMatch(completed.headers.get('set-cookie')!, /rivet_web_app_oauth_session=/);
  const cookie = oauthCookie(completed.headers.getSetCookie(), popupName);
  const stale = await request(callbackUrl, { headers: { cookie }, redirect: 'manual' });
  assert.match(stale.headers.get('location')!, /auth_error=oauth_state/);
  assert.equal(stale.headers.get('set-cookie'), null);
  const missing = await claimResult();
  assert.equal(missing.status, 401);
  assert.equal(missing.headers.get('set-cookie'), null);
  const claim = await claimResult(cookie);
  assert.equal(claim.status, 200);
  assert.equal(claim.headers.get('cache-control'), 'no-store');
  assert.match(claim.headers.get('set-cookie')!, /Max-Age=0/);
  const first = { challenge, result: (await claim.json()).result };
  const second = await prepareEmbeddedLogin();
  const wrongProof = second.verifier.replace(second.challenge, challenge);
  for (const [cookie, result] of [
    ['', first],
    [wrongProof, first],
    [verifier, { ...first, challenge: second.challenge }],
    [verifier, { ...first, result: first.result + 'x' }],
  ] as const) {
    const denied = await redeemEmbeddedLogin(cookie, result);
    assert.equal(denied.status, 401);
    assert.equal(denied.headers.get('set-cookie'), null);
  }
  const redeemed = await redeemEmbeddedLogin(verifier, first);
  assert.equal(redeemed.status, 204);
  const cookies = redeemed.headers.getSetCookie();
  const cleared = cookies.find((cookie) => cookie.startsWith('__Host-rivet_web_app_verifier_' + challenge + '=;'));
  assert.match(cleared ?? '', /Partitioned; Max-Age=0/);
  const session = oauthCookie(cookies, '__Host-rivet_web_app_session');
  assert.match(cookies.find((cookie) => cookie.startsWith(session))!, /HttpOnly; Secure; SameSite=None; Partitioned/);
  assert.deepEqual(await sessionStatus(session), {
    visitorEmail: 'visitor@example.test',
    visitorAllowed: true,
    uiEmail: null,
    uiAllowed: false,
  });
  for (const cookie of [
    'rivet_web_app_oauth_session=' + first.result,
    '__Host-rivet_web_app_session=' + first.result,
    session.replace('__Host-rivet_web_app_session', 'rivet_web_app_oauth_session'),
  ]) {
    assert.equal((await sessionStatus(cookie)).visitorAllowed, false);
  }
  assert.equal((await redeemEmbeddedLogin(session, first)).status, 401);
  await fixture.command('configure', { scopes: 'email profile' });
  assert.equal((await sessionStatus(session)).visitorAllowed, false);
  assert.equal((await redeemEmbeddedLogin(verifier, first)).status, 401);
});
