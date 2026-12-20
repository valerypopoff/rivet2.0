import { type Request } from 'express';
import { getPublishedWebAppsBasePath } from '../../workflowEndpointPaths.js';
import { getWebAppAuthMode } from '../../web-app-oauth.js';
import { embedLoginScript } from '../../web-app-embed-login.js';
import { escapeHtml, sanitizeUiAuthReturnTo } from '../../ui-auth-utils.js';
import { renderServerUiAuthPrompt } from '../ui-auth-presentation.js';

export const WEB_APP_OAUTH_AUTH_ACTION_QUERY = 'auth_action';

export const WEB_APP_OAUTH_LOGIN_ACTION = 'login';

export const WEB_APP_OAUTH_PROMPT_QUERY = 'auth_prompt';

export function getWebAppRequestReturnTo(req: Request): string {
  return req.originalUrl || req.url || '/';
}

export function getWebAppAuthRetryPath(req: Request): string {
  const parsed = new URL(getWebAppRequestReturnTo(req), 'http://rivet.local');
  parsed.searchParams.delete('auth_error');
  parsed.searchParams.delete(WEB_APP_OAUTH_AUTH_ACTION_QUERY);
  return `${parsed.pathname}${parsed.search}${parsed.hash}` || '/';
}

export function getWebAppCleanReturnTo(req: Request): string {
  const parsed = new URL(getWebAppAuthRetryPath(req), 'http://rivet.local');
  parsed.searchParams.delete(WEB_APP_OAUTH_PROMPT_QUERY);
  return `${parsed.pathname}${parsed.search}${parsed.hash}` || '/';
}

export function getWebAppOAuthLoginPath(req: Request): string {
  const parsed = new URL(getWebAppAuthRetryPath(req), 'http://rivet.local');
  parsed.searchParams.set(WEB_APP_OAUTH_AUTH_ACTION_QUERY, WEB_APP_OAUTH_LOGIN_ACTION);
  return `${parsed.pathname}${parsed.search}${parsed.hash}` || '/';
}

export function getWebAppOAuthLogoutPath(
  returnTo: string,
  options: {
    selectAccount?: boolean;
  } = {},
): string {
  const params = new URLSearchParams({ return_to: returnTo });
  if (options.selectAccount) {
    params.set('select_account', '1');
  }
  return `${getPublishedWebAppsBasePath()}/auth/logout?${params.toString()}`;
}

export function getWebAppCurrentLogoutPath(req: Request): string {
  return getWebAppOAuthLogoutPath(getWebAppCleanReturnTo(req), { selectAccount: true });
}

export function addWebAppOAuthLogoutLink(html: string, logoutPath: string): string {
  const logoutHtml = `<style>
  .rivet-web-app-auth-logout {
    position: fixed;
    top: 12px;
    right: calc(100% - var(--app-width, 100%) + 12px);
    z-index: 2147483647;
    display: inline-flex;
    align-items: center;
    min-height: 28px;
    padding: 0 10px;
    border: 1px solid rgb(255 255 255 / 0.18);
    border-radius: 6px;
    background: rgb(20 20 24 / 0.82);
    color: #f4f4f5;
    font: 600 12px/1 Inter, ui-sans-serif, system-ui, sans-serif;
    text-decoration: none;
    box-shadow: 0 8px 30px rgb(0 0 0 / 0.25);
    backdrop-filter: blur(8px);
  }
  .rivet-web-app-auth-logout:hover { background: rgb(40 42 48 / 0.94); }
</style>
<a id="rivet-web-app-auth-logout" class="rivet-web-app-auth-logout" href="${escapeHtml(logoutPath)}">Sign out</a>
<script>
  {
    const app = document.getElementById('app');
    const link = document.getElementById('rivet-web-app-auth-logout');
    // The viewport can resize without changing the app's usable width.
    new ResizeObserver(([entry]) => {
      link.style.setProperty('--app-width', entry.contentRect.width + 'px');
    }).observe(app);
  }
</script>`;
  const closingBodyIndex = html.toLowerCase().lastIndexOf('</body>');
  return closingBodyIndex >= 0
    ? `${html.slice(0, closingBodyIndex)}${logoutHtml}${html.slice(closingBodyIndex)}`
    : `${html}${logoutHtml}`;
}

export function getWebAppAuthErrorMessage(errorCode: string): string {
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

  return 'OAuth sign-in failed. Try signing in again.';
}

export function renderWebAppAuthStatusHtml(options: {
  title: string;
  message: string;
  code?: string;
  primaryHref: string;
  primaryLabel: string;
  secondaryHref?: string;
  secondaryLabel?: string;
  embedLogin?: boolean;
}): string {
  const secondaryLink =
    options.secondaryHref && options.secondaryLabel
      ? `<a class="secondary" href="${escapeHtml(options.secondaryHref)}">${escapeHtml(options.secondaryLabel)}</a>`
      : '';
  return `<!doctype html>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(options.title)}</title>
<style>
  :root { color-scheme: dark; font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #101114; color: #f4f4f5; }
  main { box-sizing: border-box; width: min(490px, calc(100vw - 32px)); border: 1px solid #333741; border-radius: 8px; background: #1d1f24; padding: 24px; box-shadow: 0 24px 80px rgb(0 0 0 / 0.38); }
  h1 { margin: 0 0 10px; font-size: 20px; line-height: 1.2; }
  p { margin: 0 0 18px; color: #c8c8cf; line-height: 1.5; }
  .actions { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
  a:not([hidden]) { display: inline-flex; align-items: center; min-height: 34px; padding: 0 13px; border-radius: 6px; background: #2f6fed; color: white; font-weight: 650; text-decoration: none; }
  a.secondary { background: transparent; color: #d6d8df; border: 1px solid #3d414b; }
  button { cursor: pointer; padding: 0 8px; min-height: 34px; border: 0; background: transparent; color: #d6d8df; font: inherit; }
  code { color: #d6d8df; }
</style>
<main>
  <h1>${escapeHtml(options.title)}</h1>
  <p role="status">${escapeHtml(options.message)}</p>
  ${options.code ? `<p>Error code: <code>${escapeHtml(options.code)}</code></p>` : ''}
  <div class="actions">
    <a href="${escapeHtml(options.primaryHref)}">${escapeHtml(options.primaryLabel)}</a>
    ${secondaryLink}
    ${
      options.embedLogin
        ? `<button hidden>Start over</button>
    <a class="secondary" hidden target="_blank" rel="noopener noreferrer">Open in new tab</a>`
        : ''
    }
  </div>
</main>`;
}

export function renderWebAppAuthErrorHtml(errorCode: string, retryPath: string, logoutPath: string): string {
  return renderWebAppAuthStatusHtml({
    title: 'Web app sign-in failed',
    message: getWebAppAuthErrorMessage(errorCode),
    code: errorCode || 'oauth_failed',
    primaryHref: retryPath,
    primaryLabel: 'Try again',
    secondaryHref: logoutPath,
    secondaryLabel: 'Sign out',
  });
}

export function renderWebAppLoginRequiredHtml(req: Request): string {
  const prompt = renderWebAppAuthStatusHtml({
    title: 'Sign in required',
    message: 'Sign in to open this Rivet web app.',
    primaryHref: getWebAppOAuthLoginPath(req),
    primaryLabel: 'Sign in',
    embedLogin: true,
  });
  return (
    prompt + `<script data-auth="${escapeHtml(getPublishedWebAppsBasePath())}/auth/embed">${embedLoginScript}</script>`
  );
}

export function renderWebAppUiGatePromptHtml(req: Request): string {
  return renderServerUiAuthPrompt(sanitizeUiAuthReturnTo(getWebAppRequestReturnTo(req)), 'web-app');
}

export function renderWebAppAccessDeniedHtml(email: string, logoutPath: string): string {
  return renderWebAppAuthStatusHtml({
    title: 'Web app access denied',
    message: `You are signed in as ${email}, but this web app does not allow that email.`,
    code: 'oauth_forbidden',
    primaryHref: logoutPath,
    primaryLabel: 'Sign out and choose another account',
  });
}

export function renderWebAppOriginDeniedHtml(req: Request): string {
  const options = {
    title: 'Web app request blocked',
    message: 'The request did not come from the expected Rivet server origin.',
    code: 'origin_forbidden',
    primaryHref: getWebAppAuthRetryPath(req),
    primaryLabel: 'Try again',
  };

  return getWebAppAuthMode() === 'oauth'
    ? renderWebAppAuthStatusHtml({
        ...options,
        secondaryHref: getWebAppCurrentLogoutPath(req),
        secondaryLabel: 'Sign out',
      })
    : renderWebAppAuthStatusHtml(options);
}
