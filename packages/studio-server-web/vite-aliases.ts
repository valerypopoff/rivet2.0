import { resolve } from 'node:path';

export function createTauriShimAliases(shimDir: string) {
  return [
    { find: '@tauri-apps/api/app', replacement: resolve(shimDir, 'tauri-noop-shims.ts') },
    { find: '@tauri-apps/plugin-dialog', replacement: resolve(shimDir, 'tauri-apps-api-dialog.ts') },
    { find: '@tauri-apps/plugin-fs', replacement: resolve(shimDir, 'tauri-apps-api-fs.ts') },
    { find: '@tauri-apps/plugin-global-shortcut', replacement: resolve(shimDir, 'tauri-noop-shims.ts') },
    { find: '@tauri-apps/plugin-http', replacement: resolve(shimDir, 'tauri-apps-api-http.ts') },
    { find: '@tauri-apps/api/path', replacement: resolve(shimDir, 'tauri-apps-api-path.ts') },
    { find: '@tauri-apps/plugin-process', replacement: resolve(shimDir, 'tauri-noop-shims.ts') },
    { find: '@tauri-apps/plugin-shell', replacement: resolve(shimDir, 'tauri-apps-api-shell.ts') },
    { find: '@tauri-apps/api/core', replacement: resolve(shimDir, 'tauri-apps-api-tauri.ts') },
    { find: '@tauri-apps/api/window', replacement: resolve(shimDir, 'tauri-apps-api-window.ts') },
    { find: '@tauri-apps/api/webviewWindow', replacement: resolve(shimDir, 'tauri-apps-api-window.ts') },
    { find: '@tauri-apps/api', replacement: resolve(shimDir, 'tauri-apps-api.ts') },
  ];
}

export function createModuleOverrideAliases(overrideDir: string) {
  return [
    { find: /^\.\.?\/(?:.*\/)?tauri(\.js|\.ts)?$/, replacement: resolve(overrideDir, 'utils/tauri.ts') },
    {
      find: /^\.\.?\/(?:.*\/)?TauriNativeApi(\.js|\.ts)?$/,
      replacement: resolve(overrideDir, 'model/native/TauriNativeApi.ts'),
    },
  ];
}

type ResolvePackageFile = (packageName: string, relativePath: string) => string;

export function createBrowserSubpathAliases(
  webDir: string,
  resolvePackageFile: ResolvePackageFile = (packageName, relativePath) =>
    resolve(webDir, 'node_modules', packageName, relativePath),
) {
  return [
    { find: /^assemblyai$/, replacement: resolvePackageFile('assemblyai', 'dist/browser.mjs') },
    { find: /^@google\/genai$/, replacement: resolvePackageFile('@google/genai', 'dist/web/index.mjs') },
    { find: /^@google-cloud\/vertexai$/, replacement: resolve(webDir, 'shims/google-cloud-vertexai.ts') },
    { find: /^jsonpath-plus$/, replacement: resolvePackageFile('jsonpath-plus', 'dist/index-browser-esm.js') },
    { find: /^nanoid$/, replacement: resolvePackageFile('nanoid', 'index.browser.js') },
    { find: /^nanoid\/non-secure$/, replacement: resolvePackageFile('nanoid', 'non-secure/index.js') },
    // Rivet core uses Zod 4 APIs. zod@3.25+ ships that compatibility entrypoint
    // alongside its legacy default export, so always select the V4 surface here.
    { find: /^zod$/, replacement: resolvePackageFile('zod', 'v4/index.js') },
    { find: /^yaml$/, replacement: resolvePackageFile('yaml', 'browser/index.js') },
    { find: /^yaml\/util$/, replacement: resolvePackageFile('yaml', 'browser/dist/util.js') },
  ];
}
