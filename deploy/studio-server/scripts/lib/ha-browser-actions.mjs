import assert from 'node:assert/strict';
import { managedGateSignal } from './managed-gate-command.mjs';

/** Browser credentials and endpoint must be ready before allocating resources. */
export function assertHaBrowserGate(gate, baseUrl = gate?.config?.baseUrl) {
  assert.equal(typeof gate?.pods, 'function', 'HA browser probe requires a scoped pod inventory reader');
  assert.equal(typeof gate.authenticateBrowser, 'function', 'HA browser probe requires authentication');
  assert.ok(
    typeof gate.secrets?.rivetKey === 'string' && gate.secrets.rivetKey.trim(),
    'Browser key is not initialized',
  );
  let requested, approved;
  try {
    requested = new URL(baseUrl);
    approved = new URL(gate.config.baseUrl);
  } catch {
    throw Error('Browser requires an approved HTTP(S) origin');
  }
  assert.ok(['http:', 'https:'].includes(requested.protocol) && !requested.username && !requested.password);
  assert.equal(requested.origin, approved.origin, 'Browser credentials must stay on the approved origin');
}

/** Join independent closes before dependent cleanup and diagnostics. Keep the first failure. */
export async function settleHaProbeResources(close, after = [], failure) {
  const results = await Promise.allSettled(close.map((action) => Promise.resolve().then(action)));
  results.push(...(await Promise.allSettled(after.map((action) => Promise.resolve().then(action)))));
  const errors = results.filter((result) => result.status === 'rejected').map((result) => result.reason);
  if (errors.length) {
    throw new AggregateError(
      failure === undefined ? errors : [failure, ...errors],
      'HA probe settlement is unconfirmed',
      { cause: failure ?? errors[0] },
    );
  }
}

/** Stop pending UI commands at the original work cutoff. A closed observer is
 * not proof that remote work settled; the caller still checks its terminal. */
export function bindHaBrowserDeadline(browser, signal = managedGateSignal()) {
  let closing;
  const abort = () => {
    closing ??= Promise.resolve().then(() => browser.close());
    closing.catch(() => {});
  };
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  return async () => {
    signal?.removeEventListener('abort', abort);
    await closing;
  };
}

// Fixed, content-free observations. Never export DOM text, URLs, capabilities
// or Playwright's raw call log from a potentially authenticated browser.
export const HA_BROWSER_STEPS = Object.freeze([
  'resume-accepted-run',
  'verify-retained-result',
  'verify-retained-edit',
  'save-retained-project',
  'reload-saved-legacy-project',
  'start-post-save-run',
  'verify-post-save-run',
]);

export async function observeHaBrowserControls(page) {
  try {
    return await page.locator('body').evaluate(
      () => {
        const frame = document.querySelector('iframe.dashboard-editor-frame');
        const editor = frame?.contentDocument ?? document;
        const button = editor.querySelector('.run-button button');
        const visible = (element) =>
          !!element && element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden';
        const dialogs = (doc) =>
          [...doc.querySelectorAll('[role="dialog"], [aria-modal="true"]')].filter(visible).length;
        const rect = button?.getBoundingClientRect();
        const x = rect ? rect.x + rect.width / 2 : 0,
          y = rect ? rect.y + rect.height / 2 : 0;
        const hit = rect && editor.elementFromPoint(x, y);
        const frameRect = frame?.getBoundingClientRect();
        const outerHit = frameRect && document.elementFromPoint(frameRect.x + x, frameRect.y + y);
        return {
          login: visible(document.querySelector('#gate-key')),
          recordings: [...document.querySelectorAll('button')].some(
            (el) => el.textContent?.trim() === 'Run recordings' && visible(el),
          ),
          statistics: [...document.querySelectorAll('button')].some(
            (el) => el.textContent?.trim() === 'Run statistics' && visible(el),
          ),
          present: !!button,
          visible: visible(button),
          enabled: !!button && !button.disabled,
          busy: button?.getAttribute('aria-busy') === 'true',
          running: !!button?.closest('.run-button.running'),
          receivesPointer: !!button && (button === hit || button.contains(hit)) && (!frame || outerHit === frame),
          outerDialogs: dialogs(document),
          editorDialogs: frame ? dialogs(editor) : 0,
          projectMenu: visible(document.querySelector('.workflow-project-context-menu-with-summary')),
          reconnecting: visible(editor.querySelector('.remote-debugger-button.reconnecting')),
        };
      },
      undefined,
      { timeout: 1000 },
    );
  } catch {
    return { unavailable: true };
  }
}

export async function checkHaBrowserAction(page, step, action) {
  if (!HA_BROWSER_STEPS.includes(step)) throw Error('Unknown HA browser step');
  const signal = managedGateSignal();
  try {
    signal?.throwIfAborted();
    const result = await action();
    signal?.throwIfAborted();
    return result;
  } catch (error) {
    if (error && typeof error === 'object' && Object.isExtensible(error))
      error.haBrowserAction ??= { step, controls: await observeHaBrowserControls(page) };
    throw error; // An uncertain click is never repeated.
  }
}

export function assertHaBrowserOwners(before, current, accepted, next) {
  const owner = (pods, run) => {
    assert.match(run.incarnation, /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/);
    const matches = pods.filter(
      (pod) => pod.metadata.name === run.owner && pod.metadata.labels?.['app.kubernetes.io/component'] === 'backend',
    );
    assert.equal(matches.length, 1, 'The browser owner must be the observed backend');
    assert.ok(matches[0].metadata.uid);
    return matches[0];
  };
  const original = owner(before, accepted),
    replacement = owner(current, next);
  assert.ok(
    !replacement.metadata.deletionTimestamp &&
      replacement.status?.conditions?.some((c) => c.type === 'Ready' && c.status === 'True'),
  );
  if (original.metadata.uid !== replacement.metadata.uid)
    assert.notEqual(accepted.incarnation, next.incarnation, 'A replaced backend cannot reuse the old process route');
  return { originalPodUid: original.metadata.uid, nextPodUid: replacement.metadata.uid };
}
