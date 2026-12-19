// The private client bundle is unavailable until login. Leave the ordinary
// sign-in link alone on top-level visits and never message the embedding page.
export const embedLoginScript = `
(() => {
  if (window === window.top) return;
  const base = document.currentScript.dataset.auth;
  const message = document.querySelector('[role=status]');
  const signIn = document.querySelector('.actions a');
  const restart = document.querySelector('.actions button');
  const direct = document.querySelector('.actions .secondary');
  const app = new URL(location.href);
  const chooseAccount = app.searchParams.get('auth_prompt') === 'select_account';
  for (const key of ['auth_error', 'auth_action', 'auth_prompt']) app.searchParams.delete(key);
  direct.href = app.href;
  direct.hidden = false;
  if (!window.isSecureContext) {
    signIn.hidden = true;
    message.textContent = 'Use HTTPS for embedded sign-in, or open this app in a new tab.';
    return;
  }

  let popup;
  let challenge;

  function reset(text) {
    popup?.close();
    popup = null;
    challenge = null;
    restart.hidden = true;
    signIn.hidden = false;
    signIn.textContent = 'Sign in';
    message.textContent = text;
  }
  const failed = () => reset('Sign-in could not finish. Try again or open this app in a new tab.');
  restart.onclick = () => reset('Sign in to open this Rivet web app.');
  function post(path, result) {
    return fetch(base + path, {
      method: 'POST', mode: 'same-origin', redirect: 'error', signal: AbortSignal.timeout?.(15000),
      ...(result && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ result, challenge }) }),
    });
  }

  signIn.onclick = async (event) => {
    event.preventDefault();
    if (popup && !popup.closed) return popup.focus();
    const finish = base + '/finish?challenge=' + challenge;
    const child = window.open(challenge ? finish : 'about:blank', '_blank', 'popup,width=520,height=700');
    if (!child) {
      message.textContent = 'Allow popups to sign in here, or copy the app link into a new tab.';
      return;
    }
    popup = child;
    restart.hidden = false;
    if (challenge) return;
    message.textContent = 'Complete sign-in in the new window.';
    try {
      const response = await post('/prepare');
      if (!response.ok) throw new Error();
      const prepared = await response.json();
      if (popup !== child) return;
      challenge = prepared.challenge;
      signIn.textContent = 'Finish sign-in';
      const url = new URL(base + '/start', location.origin);
      url.searchParams.set('challenge', challenge);
      if (chooseAccount) url.searchParams.set('select_account', '1');
      child.location.replace(url.href);
    } catch {
      if (popup === child) failed();
    }
  };
  window.addEventListener('message', async (event) => {
    if (!popup || event.source !== popup || event.origin !== location.origin ||
        event.data?.type !== 'rivet.embed.login') return;
    if (event.data.pending) {
      popup = null;
      message.textContent = 'Finish in the provider window first. If you closed it, start over.';
      return;
    }
    const result = event.data.result;
    if (typeof result !== 'string' || !result) return failed();
    popup = null;
    restart.hidden = true;
    signIn.hidden = true;
    message.textContent = 'Opening your app…';
    try {
      const response = await post('/session', result);
      if (!response.ok) return failed();
      if (!(await post('/check')).ok) return reset('This browser blocked the embedded session. Open the app in a new tab.');
      location.replace(app.href);
    } catch {
      failed();
    }
  });
})();
`;

export function renderEmbedPopupCompletion(): string {
  return `<!doctype html>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Rivet sign-in</title>
<style>
  body { color-scheme: dark; background: #101114; color: #f4f4f5; font: 16px/1.5 system-ui, sans-serif;
    margin: 0; min-height: 100vh; display: grid; place-items: center; }
  main { max-width: 26rem; padding: 24px; }
  h1 { font-size: 22px; }
</style>
<main>
  <h1>Rivet sign-in</h1>
  <p role="status">Return to the app and select Finish sign-in.</p>
</main>
<script>
(async () => {
  const query = new URL(location.href).searchParams;
  const denied = query.has('auth_error');
  const status = document.querySelector('p');
  if (denied) status.textContent = 'Sign-in failed. Return to the app to try again.';
  if (!window.opener) return;
  const reply = { type: 'rivet.embed.login' };
  if (!denied) {
    try {
      const response = await fetch('claim?challenge=' + encodeURIComponent(query.get('challenge')), {
        method: 'POST', mode: 'same-origin', redirect: 'error', signal: AbortSignal.timeout?.(15000),
      });
      if (response.ok) reply.result = (await response.json()).result;
      if (response.status === 409) reply.pending = true;
    } catch {}
  }
  window.opener.postMessage(reply, location.origin);
  window.close();
})();
</script>`;
}
