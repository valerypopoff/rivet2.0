import { Router, type Request, type Response } from 'express';

import { getExpectedUiSessionToken, isTrustedProxyRequest, isValidSharedKey } from '../auth.js';
import {
  SERVER_UI_OAUTH_SESSION_COOKIE_NAME,
  SERVER_UI_OAUTH_STATE_COOKIE_NAME,
  addServerUiOAuthError,
  clearCookie,
  completeServerUiOAuthCallback,
  createCookie,
  createDummyOAuthCode,
  createServerUiOAuthAuthorizationRedirect,
  getServerUiAuthMode,
  getServerUiOAuthDummyEmail,
  getServerUiOAuthCallbackFailureCode,
  isDummyOAuthAllowedForRequest,
  isServerUiAuthRequestAllowed,
  readServerUiOAuthState,
  shouldRedirectServerUiOAuthCallbackFailure,
} from '../server-ui-auth.js';
import {
  addUiAuthErrorToReturnTo,
  escapeHtml,
  removeUiAuthErrorFromReturnTo,
  sanitizeUiAuthReturnTo,
} from '../ui-auth-utils.js';
import { renderAuthShell, renderServerUiAuthPrompt } from './ui-auth-presentation.js';
import { createHttpError } from '../utils/httpError.js';
import { createSmallCredentialBodyParser } from '../middleware/body-parsers.js';

export const uiAuthRouter = Router();
// Sign-in is necessarily unauthenticated, so keep its accepted credentials
// deliberately small instead of inheriting a workflow-sized JSON parser.
const smallCredentialBodyParser = createSmallCredentialBodyParser();
const defaultUiReturnTo = '/';

function isFormPost(contentType: string | undefined): boolean {
  return (contentType ?? '').toLowerCase().startsWith('application/x-www-form-urlencoded');
}

function setNoStoreHeaders(res: Response): void {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
}

function getRequestReturnTo(req: Request): string {
  return sanitizeUiAuthReturnTo(req.get('x-rivet-ui-return-to') ?? req.query.return_to ?? req.body?.return_to);
}

function redirectFormError(res: Response, returnTo: string, authError: string): void {
  res.redirect(303, addUiAuthErrorToReturnTo(returnTo, authError));
}

function renderDummyOAuthPage(state: string): string {
  const email = getServerUiOAuthDummyEmail();
  return renderAuthShell({
    title: 'Dummy OAuth sign in',
    message:
      'This local-only provider creates a normal Rivet server UI OAuth session for testing admin email allowlists.',
    bodyHtml: `<form method="post" action="/__rivet_auth/oauth/dummy">
        <input type="hidden" name="state" value="${escapeHtml(state)}">
        <label for="dummy-email">Email</label>
        <input id="dummy-email" name="email" type="email" value="${escapeHtml(email)}" autocomplete="email" required autofocus>
        <button type="submit">Continue</button>
      </form>`,
  });
}

uiAuthRouter.get('/ui-auth/check', (req, res) => {
  setNoStoreHeaders(res);
  if (!isTrustedProxyRequest(req)) {
    res.status(403).end();
    return;
  }

  res.status(isServerUiAuthRequestAllowed(req) ? 204 : 401).end();
});

uiAuthRouter.get('/ui-auth/prompt', (req, res, next) => {
  try {
    setNoStoreHeaders(res);
    if (!isTrustedProxyRequest(req)) {
      next(createHttpError(403, 'Forbidden'));
      return;
    }

    res
      .status(200)
      .type('html')
      .send(renderServerUiAuthPrompt(getRequestReturnTo(req), 'dashboard'));
  } catch (error) {
    next(error);
  }
});

uiAuthRouter.post('/ui-auth', smallCredentialBodyParser, (req, res, next) => {
  const formPost = isFormPost(req.get('content-type'));
  const formReturnTo = getRequestReturnTo(req);
  setNoStoreHeaders(res);

  if (!isTrustedProxyRequest(req)) {
    if (formPost) {
      redirectFormError(res, formReturnTo, 'forbidden');
      return;
    }
    next(createHttpError(403, 'Forbidden'));
    return;
  }

  if (getServerUiAuthMode() !== 'key') {
    if (formPost) {
      redirectFormError(res, formReturnTo, 'unavailable');
      return;
    }
    next(createHttpError(403, 'Rivet key login is not enabled for the server UI'));
    return;
  }

  const configuredKey = process.env.RIVET_KEY?.trim();
  if (!configuredKey) {
    if (formPost) {
      redirectFormError(res, formReturnTo, 'unavailable');
      return;
    }
    next(createHttpError(500, 'UI access key is not configured'));
    return;
  }

  const providedKey =
    typeof req.body?.key === 'string' ? req.body.key : typeof req.body?.token === 'string' ? req.body.token : '';
  if (!isValidSharedKey(providedKey)) {
    if (formPost) {
      redirectFormError(res, formReturnTo, 'invalid');
      return;
    }
    next(createHttpError(401, 'Invalid access key'));
    return;
  }

  const forwardedProto = req.get('x-forwarded-proto');
  const protocol = forwardedProto?.split(',')[0]?.trim().toLowerCase() || req.protocol || 'http';
  const secureSuffix = protocol === 'https' ? '; Secure' : '';
  const sessionToken = getExpectedUiSessionToken();

  res.setHeader('Set-Cookie', `rivet_ui_token=${sessionToken}; Path=/; HttpOnly; SameSite=Lax${secureSuffix}`);
  if (formPost) {
    res.redirect(303, formReturnTo);
    return;
  }

  res.status(204).end();
});

uiAuthRouter.get('/ui-auth/oauth/start', (req, res, next) => {
  try {
    setNoStoreHeaders(res);
    if (!isTrustedProxyRequest(req)) {
      next(createHttpError(403, 'Forbidden'));
      return;
    }

    const redirect = createServerUiOAuthAuthorizationRedirect(req, getRequestReturnTo(req));
    res.setHeader('Set-Cookie', redirect.cookies);
    res.redirect(302, redirect.location);
  } catch (error) {
    next(error);
  }
});

uiAuthRouter.get('/ui-auth/oauth/dummy', (req, res) => {
  setNoStoreHeaders(res);
  if (!isTrustedProxyRequest(req)) {
    res
      .status(403)
      .type('html')
      .send(
        renderAuthShell({
          title: 'Forbidden',
          message: 'This sign-in route is only available through the trusted Rivet proxy.',
          bodyHtml: '',
        }),
      );
    return;
  }

  if (!isDummyOAuthAllowedForRequest(req)) {
    res
      .status(403)
      .type('html')
      .send(
        renderAuthShell({
          title: 'Forbidden',
          message: 'Dummy OAuth requires deployment opt-in and an allowed development client.',
          bodyHtml: '',
        }),
      );
    return;
  }

  const state = typeof req.query.state === 'string' ? req.query.state : '';
  res.status(200).type('html').send(renderDummyOAuthPage(state));
});

uiAuthRouter.post('/ui-auth/oauth/dummy', smallCredentialBodyParser, (req, res) => {
  setNoStoreHeaders(res);
  if (!isTrustedProxyRequest(req)) {
    res
      .status(403)
      .type('html')
      .send(
        renderAuthShell({
          title: 'Forbidden',
          message: 'This sign-in route is only available through the trusted Rivet proxy.',
          bodyHtml: '',
        }),
      );
    return;
  }

  if (!isDummyOAuthAllowedForRequest(req)) {
    res
      .status(403)
      .type('html')
      .send(
        renderAuthShell({
          title: 'Forbidden',
          message: 'Dummy OAuth requires deployment opt-in and an allowed development client.',
          bodyHtml: '',
        }),
      );
    return;
  }

  const state = typeof req.body?.state === 'string' ? req.body.state : '';
  const email = typeof req.body?.email === 'string' ? req.body.email : '';
  const callbackUrl = new URL('/__rivet_auth/oauth/callback', 'http://rivet.local');
  callbackUrl.searchParams.set('code', createDummyOAuthCode(email));
  callbackUrl.searchParams.set('state', state);
  res.redirect(303, `${callbackUrl.pathname}${callbackUrl.search}`);
});

uiAuthRouter.get('/ui-auth/oauth/callback', async (req, res, next) => {
  try {
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    setNoStoreHeaders(res);
    res.setHeader('Set-Cookie', clearCookie(SERVER_UI_OAUTH_STATE_COOKIE_NAME, req));
    if (!isTrustedProxyRequest(req)) {
      next(createHttpError(403, 'Forbidden'));
      return;
    }

    const statePayload = state ? readServerUiOAuthState(req, state) : null;
    const returnTo = sanitizeUiAuthReturnTo(statePayload?.returnTo);

    if (typeof req.query.error === 'string') {
      res.redirect(303, addServerUiOAuthError(returnTo, 'oauth_denied'));
      return;
    }

    if (!statePayload || !code) {
      res.redirect(303, addServerUiOAuthError(returnTo, 'oauth_state'));
      return;
    }

    let sessionCookie: string;
    try {
      sessionCookie = await completeServerUiOAuthCallback(req, code);
    } catch (error) {
      if (!shouldRedirectServerUiOAuthCallbackFailure(error)) {
        throw error;
      }

      res.redirect(303, addServerUiOAuthError(returnTo, getServerUiOAuthCallbackFailureCode(error)));
      return;
    }

    res.setHeader('Set-Cookie', [clearCookie(SERVER_UI_OAUTH_STATE_COOKIE_NAME, req), sessionCookie]);
    res.redirect(303, returnTo);
  } catch (error) {
    next(error);
  }
});

uiAuthRouter.get('/ui-auth/logout', (req, res) => {
  const returnTo = sanitizeUiAuthReturnTo(req.query.return_to);
  setNoStoreHeaders(res);
  if (!isTrustedProxyRequest(req)) {
    res.status(403).end();
    return;
  }

  res.setHeader('Set-Cookie', [
    clearCookie(SERVER_UI_OAUTH_STATE_COOKIE_NAME, req),
    clearCookie(SERVER_UI_OAUTH_SESSION_COOKIE_NAME, req),
    createCookie('rivet_ui_token', '', req, 0),
  ]);
  res.redirect(303, returnTo || defaultUiReturnTo);
});

export { addUiAuthErrorToReturnTo, removeUiAuthErrorFromReturnTo, sanitizeUiAuthReturnTo };
