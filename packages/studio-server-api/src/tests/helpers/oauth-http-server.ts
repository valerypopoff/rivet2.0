import express, { type Request } from 'express';
import { subscribe } from 'node:diagnostics_channel';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';

import { disposeAppSettingsRepositories, runWithAppSettingsSnapshot } from '../../app-settings/settings-repository.js';
import { createApiApp } from '../../app.js';
import { getExpectedProxyAuthToken } from '../../auth.js';
import { captureAppSettingsSnapshot } from '../../middleware/app-settings-snapshot.js';
import { escapeHtml } from '../../ui-auth-utils.js';
import {
  addWebAppOAuthLogoutLink,
  getWebAppCurrentLogoutPath,
  renderWebAppAccessDeniedHtml,
  renderWebAppLoginRequiredHtml,
} from '../../routes/workflows/web-app-auth-presentation.js';
import {
  completeServerUiOAuthCallback,
  createServerUiOAuthAuthorizationRedirect,
  isServerUiAuthRequestAllowed,
  readServerUiOAuthSession,
} from '../../server-ui-auth.js';
import { writeTrustedClientSettings } from '../../trusted-client-settings.js';
import { watchAuthorization } from '../../watch-authorization.js';
import { webAppAuthSettingsRepository, writeWebAppAuthSettings } from '../../web-app-auth-settings.js';
import {
  createWebAppOAuthAuthorizationRedirect,
  readWebAppOAuthSession,
  resolveWebAppOAuthAccess,
} from '../../web-app-oauth.js';
import { listenTestServer } from './http-server-harness.js';
import { createDeferred } from './managed-backend-harness.js';
import { initializeMemoryAppSettings } from './memory-app-settings.js';
import type { OAuthProviderRequest } from './oauth-http-fixture.js';

if (!process.send || !process.env.RIVET_OAUTH_TEST_ROOT) throw new Error('Owned OAuth test child required');
const root = process.env.RIVET_OAUTH_TEST_ROOT;
await fs.mkdir(path.join(root, 'app'), { recursive: true });
await initializeMemoryAppSettings();
await writeTrustedClientSettings({ trustedClients: [] });

type Stage = 'token' | 'profile';
const requests: OAuthProviderRequest[] = [];
const profileLogs: string[] = [];
subscribe('console.warn', (args) => {
  if (Array.isArray(args) && args[0] === '[web-app-oauth] OAuth profile response:') profileLogs.push(args[1]);
});
let behavior: {
  tokenStatus?: number;
  profileStatus?: number;
  disconnect?: Stage;
  missingToken?: boolean;
  missingEmail?: boolean;
  isolateOpener?: boolean;
} = {};
type Deferred = ReturnType<typeof createDeferred<void>>;
let hold: { stage: Stage; entered: Deferred; released: Deferred } | undefined;
let stopWatching: (() => void) | undefined;
let revocations = 0;

async function providerResponse(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const url = new URL(req.url!, 'http://fixture');
  if (url.pathname === '/authorize') {
    res.setHeader('X-Frame-Options', 'DENY');
    if (behavior.isolateOpener) res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('content-type', 'text/html');
    res.end(`<form action="/approve"><label>Email<input name="email" value="admin@example.test"></label>
      <input type="hidden" name="redirect_uri" value="${escapeHtml(url.searchParams.get('redirect_uri')!)}">
      <input type="hidden" name="state" value="${escapeHtml(url.searchParams.get('state')!)}">
      <button>Continue</button></form>`);
    return;
  }
  if (url.pathname === '/approve') {
    const target = new URL(url.searchParams.get('redirect_uri')!);
    if (target.origin !== application.baseUrl) {
      res.writeHead(400).end();
      return;
    }
    target.searchParams.set('state', url.searchParams.get('state')!);
    target.searchParams.set('code', Buffer.from(url.searchParams.get('email')!).toString('base64url'));
    res.writeHead(302, { location: target.toString() }).end();
    return;
  }
  const stage = url.pathname === '/token' ? 'token' : url.pathname === '/profile' ? 'profile' : null;
  if (!stage) {
    res.writeHead(501).end();
    return;
  }
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  const body = Buffer.concat(chunks).toString();
  requests.push({
    stage,
    method: req.method!,
    authorization: req.headers.authorization ?? '',
    accept: req.headers.accept ?? '',
    contentType: req.headers['content-type'] ?? '',
    body,
  });
  const currentHold = hold?.stage === stage ? hold : undefined;
  if (currentHold) {
    currentHold.entered.resolve();
    await currentHold.released.promise;
  }
  if (behavior.disconnect === stage) {
    res.destroy();
    return;
  }
  res.writeHead(behavior[stage === 'token' ? 'tokenStatus' : 'profileStatus'] ?? 200, {
    'content-type': 'application/json',
  });
  if (stage === 'token') {
    res.end(JSON.stringify(behavior.missingToken ? {} : { access_token: new URLSearchParams(body).get('code') }));
  } else {
    const email = Buffer.from((req.headers.authorization ?? '').replace(/^Bearer /, ''), 'base64url').toString();
    res.end(JSON.stringify(behavior.missingEmail ? {} : { account: { email } }));
  }
}

const provider = await listenTestServer(
  http.createServer((req, res) => {
    void providerResponse(req, res).catch(() => res.destroy());
  }),
);
const edge = express();
edge.use((req, _res, next) => {
  req.headers['x-rivet-proxy-auth'] = getExpectedProxyAuthToken();
  req.headers['x-rivet-client-ip'] = '198.51.100.20';
  req.headers['x-forwarded-host'] = req.get('host');
  req.headers['x-forwarded-proto'] = 'http';
  if (req.url === '/__rivet_auth') req.url = '/ui-auth';
  else if (req.url.startsWith('/__rivet_auth/')) req.url = req.url.replace('/__rivet_auth/', '/ui-auth/');
  next();
});
edge.use('/fixture', captureAppSettingsSnapshot);
edge.get('/fixture/parent', (req, res) => {
  const sandbox =
    req.query.sandbox === 'blocked'
      ? 'sandbox="allow-scripts allow-same-origin"'
      : req.query.sandbox === 'popup'
        ? 'sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox"'
        : '';
  res.send(
    `<iframe title="App" ${sandbox} width="600" height="400" src="${application.baseUrl}/fixture/app?storageScope=story-42"></iframe>`,
  );
});
edge.get('/fixture/app', (req, res) => {
  const session = readWebAppOAuthSession(req);
  res.set('Cache-Control', 'no-store');
  if (!session && req.query.auth_action === 'login') {
    const redirect = createWebAppOAuthAuthorizationRedirect(req, req.originalUrl, {
      prompt: req.query.auth_prompt === 'select_account' ? 'select_account' : undefined,
    });
    res.setHeader('Set-Cookie', redirect.cookies);
    res.redirect(302, redirect.location);
    return;
  }
  if (!session) {
    res.status(401).send(renderWebAppLoginRequiredHtml(req));
    return;
  }
  const logout = getWebAppCurrentLogoutPath(req);
  if (!resolveWebAppOAuthAccess('published', session, ['visitor@example.test'])) {
    res.status(403).send(renderWebAppAccessDeniedHtml(session.email, logout));
    return;
  }
  res.send(
    addWebAppOAuthLogoutLink(
      '<!doctype html><body style="margin:0"><div id="app" style="height:100vh;overflow:auto"><h1>Private app</h1></div></body>',
      logout,
    ),
  );
});
edge.get('/fixture/status', (req, res) => {
  const ui = readServerUiOAuthSession(req);
  const visitor = readWebAppOAuthSession(req);
  res.json({
    uiEmail: ui?.email ?? null,
    uiAllowed: isServerUiAuthRequestAllowed(req),
    visitorEmail: visitor?.email ?? null,
    visitorAllowed: resolveWebAppOAuthAccess('published', visitor, ['visitor@example.test']) != null,
  });
});
edge.get('/fixture/ui', (req, res) => {
  const allowed = isServerUiAuthRequestAllowed(req);
  res
    .status(allowed ? 200 : 403)
    .send(
      allowed
        ? '<h1>UI protected</h1><a href="/__rivet_auth/logout?return_to=/fixture/ui">Sign out UI</a>'
        : `<h1>UI denied</h1><a href="/__rivet_auth/oauth/start?return_to=/fixture/ui">Sign in UI</a>`,
    );
});
edge.use(createApiApp('control'));
const application = await listenTestServer(http.createServer(edge));

async function reset(): Promise<void> {
  hold?.released.resolve();
  hold = undefined;
  behavior = {};
  requests.length = 0;
  profileLogs.length = 0;
  stopWatching?.();
  stopWatching = undefined;
  revocations = 0;
  await writeWebAppAuthSettings({
    mode: 'oauth',
    provider: 'external',
    authorizeUrl: provider.baseUrl.replace('127.0.0.1', 'localhost') + '/authorize',
    tokenUrl: `${provider.baseUrl}/token`,
    userUrl: `${provider.baseUrl}/profile`,
    clientId: 'fixture-client',
    clientSecret: 'fixture-client-secret',
    sessionSecret: 'fixture-session-v1',
    callbackUrl: `${application.baseUrl}/apps/auth/callback`,
    scopes: 'email',
    emailClaim: 'account.email',
    clientAuthMethod: 'body',
    serverUiAdminEmails: ['admin@example.test'],
    debugLogProfile: false,
    sessionTtlSeconds: 3600,
  });
}

function fixtureRequest(cookie = ''): Request {
  const headers: Record<string, string> = {
    cookie,
    host: 'fixture.example.test',
    'x-rivet-proxy-auth': getExpectedProxyAuthToken(),
    'x-rivet-client-ip': '198.51.100.20',
    'x-forwarded-proto': 'http',
  };
  return { headers, protocol: 'http', get: (name: string) => headers[name.toLowerCase()] } as Request;
}

async function command(name: string, value: Record<string, unknown> = {}): Promise<unknown> {
  switch (name) {
    case 'reset':
      await reset();
      return null;
    case 'clear-settings':
      await webAppAuthSettingsRepository.update(() => webAppAuthSettingsRepository.descriptor.getDefault());
      return null;
    case 'configure':
      return writeWebAppAuthSettings(value);
    case 'profile-logs':
      return profileLogs;
    case 'behavior':
      behavior = value;
      return null;
    case 'requests':
      return requests;
    case 'hold': {
      hold?.released.resolve();
      if (value.stage !== 'token' && value.stage !== 'profile') throw Error('Invalid held stage');
      hold = { stage: value.stage, entered: createDeferred<void>(), released: createDeferred<void>() };
      return null;
    }
    case 'wait-held':
      if (!hold) throw Error('No held stage');
      await hold.entered.promise;
      return null;
    case 'release':
      hold?.released.resolve();
      return null;
    case 'start': {
      const req = fixtureRequest();
      return value.surface === 'ui'
        ? createServerUiOAuthAuthorizationRedirect(req, '/fixture/ui')
        : createWebAppOAuthAuthorizationRedirect(req, String(value.returnTo ?? '/fixture/app'));
    }
    case 'direct-ui':
      return completeServerUiOAuthCallback(fixtureRequest(), String(value.code));
    case 'watch-ui':
      stopWatching?.();
      stopWatching = runWithAppSettingsSnapshot(() =>
        watchAuthorization(
          () => isServerUiAuthRequestAllowed(fixtureRequest(String(value.cookie))),
          () => {
            revocations++;
          },
        ),
      );
      return null;
    case 'revocations':
      return revocations;
    default:
      throw Error(`Unknown OAuth fixture command: ${name}`);
  }
}

let closing: Promise<void> | undefined;
function close(): Promise<void> {
  return (closing ??= (async () => {
    hold?.released.resolve();
    stopWatching?.();
    const results = await Promise.allSettled([application.close(), provider.close()]);
    results.push(
      await disposeAppSettingsRepositories().then(
        () => ({ status: 'fulfilled' as const, value: undefined }),
        (reason: unknown) => ({ status: 'rejected' as const, reason }),
      ),
    );
    const failures = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
    if (failures.length)
      throw new AggregateError(
        failures.map((result) => result.reason),
        'OAuth fixture cleanup failed',
      );
  })());
}

await reset();
process.on('message', (message: { id: number; command: string; value?: Record<string, unknown> }) => {
  void (async () => {
    try {
      const result = message.command === 'shutdown' ? await close() : await command(message.command, message.value);
      process.send!({ id: message.id, result }, () => {
        if (message.command === 'shutdown') process.disconnect();
      });
    } catch (error) {
      process.send!({ id: message.id, error: error instanceof Error ? error.message : String(error) }, () => {
        if (message.command === 'shutdown') process.disconnect();
      });
    }
  })();
});
process.on('disconnect', () => {
  void close();
});
process.send({ ready: { baseUrl: application.baseUrl } });
