import type { TestContext } from 'node:test';
import { JSDOM } from 'jsdom';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

export function createRendererTest(t: TestContext, url = 'https://example.test/app') {
  const dom = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true, url });
  const { window } = dom;
  // React DOM loads before JSDOM and selects its legacy input event fallback.
  for (const control of [window.HTMLInputElement, window.HTMLTextAreaElement]) {
    Object.assign(control.prototype, { attachEvent: () => undefined, detachEvent: () => undefined });
  }

  const previous = new Map<string, PropertyDescriptor | undefined>();
  function setGlobal(key: string, value: unknown) {
    if (!previous.has(key)) previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  setGlobal('window', window);
  setGlobal('document', window.document);
  setGlobal('HTMLElement', window.HTMLElement);
  setGlobal('navigator', window.navigator);
  setGlobal('IS_REACT_ACT_ENVIRONMENT', true);

  const rootElement = window.document.getElementById('root')!;
  const root = createRoot(rootElement);
  t.after(async () => {
    try {
      await act(async () => root.unmount());
    } finally {
      window.close();
      for (const [key, descriptor] of previous) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    }
  });
  return { dom, root, rootElement, setGlobal };
}
