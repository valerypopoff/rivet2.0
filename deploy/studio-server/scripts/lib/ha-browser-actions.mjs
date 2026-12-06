// Fixed, content-free observations. Never export DOM text, URLs, capabilities
// or Playwright's raw call log from a potentially authenticated browser.
export const HA_BROWSER_STEPS = Object.freeze([
  'resume-accepted-run',
  'verify-retained-result',
  'verify-retained-edit',
  'save-retained-project',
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
  try {
    return await action();
  } catch (error) {
    if (error && typeof error === 'object' && Object.isExtensible(error))
      error.haBrowserAction ??= { step, controls: await observeHaBrowserControls(page) };
    throw error; // An uncertain click is never repeated.
  }
}
