import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const tauriRoot = join(repoRoot, 'packages', 'app', 'src-tauri');
const config = JSON.parse(readFileSync(join(tauriRoot, 'tauri.conf.json'), 'utf8'));
const mainSource = readFileSync(join(tauriRoot, 'src', 'main.rs'), 'utf8');
const mainWindow = config.app?.windows?.[0];
const capabilities = JSON.parse(readFileSync(join(tauriRoot, 'capabilities', 'desktop.json'), 'utf8'));
const failures = [];

if (mainWindow?.minWidth !== 800 || mainWindow?.minHeight !== 600) {
  failures.push('the desktop main window minimum size must remain 800x600');
}
if (!/configure_windows_frameless_window\(app\)/.test(mainSource)) {
  failures.push('Windows must configure the custom frameless main window');
}

const macMenu = /#\[cfg\(target_os = "macos"\)\]\s+fn create_macos_menu\([^\n]+\{(?<body>[\s\S]*?)\n\}/.exec(mainSource)
  ?.groups?.body;
if (!macMenu || !/\.text\("quit", "Exit"\)/.test(macMenu)) {
  failures.push('macOS system menu must keep the Exit item');
}
if (!macMenu || !/SubmenuBuilder::new\(app, "Edit"/.test(macMenu)) {
  failures.push('macOS system menu must keep a native Edit submenu for focused text editors');
}
for (const item of ['undo', 'redo', 'cut', 'copy', 'paste', 'select_all']) {
  if (!macMenu || !new RegExp(`\\.${item}\\(\\)`).test(macMenu)) {
    failures.push(`macOS Edit menu must keep native ${item}`);
  }
}
if (macMenu && /"File"|"Run"|"Debug"|"Help"|"Window"/.test(macMenu)) {
  failures.push('macOS workflow commands belong in the in-app Menu, not the system menu');
}

if (!config.app?.windows?.every((window) => window.useHttpsScheme === true)) {
  failures.push('Windows must retain the v1 HTTPS origin and existing browser storage');
}
if (capabilities.local !== true || capabilities.remote !== undefined) {
  failures.push('Desktop native capabilities must remain limited to local application content');
}
if (config.plugins?.http?.scopeRedirects !== true) {
  failures.push('Native HTTP redirects must stay within the configured URL scope');
}
const shellScopes = ['shell:allow-execute', 'shell:allow-spawn'].map(
  (identifier) => capabilities.permissions.find((permission) => permission.identifier === identifier)?.allow,
);
if (!shellScopes[0] || JSON.stringify(shellScopes[0]) !== JSON.stringify(shellScopes[1])) {
  failures.push('Execute and spawn must retain the same reviewed command scopes');
}
if (config.bundle?.createUpdaterArtifacts !== 'v1Compatible') {
  failures.push('Signed updater builds must preserve v1-compatible artifacts');
}
const prebuilt = JSON.parse(readFileSync(join(repoRoot, '.github', 'desktop-prebuilt.conf.json'), 'utf8'));
if (prebuilt.bundle?.createUpdaterArtifacts !== false) {
  failures.push('Installer-only builds must not require updater signing secrets');
}

if (failures.length > 0) {
  console.error('Desktop shell contract check failed:');
  for (const failure of failures) console.error(`- ${failure}`);
  process.exitCode = 1;
} else {
  console.log('Desktop shell window and macOS menu contracts are valid.');
}
