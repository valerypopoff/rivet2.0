import type { JSDOM } from 'jsdom';

// React DOM loads before JSDOM in these tests and selects its legacy input event fallback.
export function enableReactInputFocus({ window }: JSDOM): void {
  for (const control of [window.HTMLInputElement, window.HTMLTextAreaElement]) {
    Object.assign(control.prototype, { attachEvent: () => undefined, detachEvent: () => undefined });
  }
}
