import path from 'node:path';

const legacyRoot = process.env.RIVET_APP_SETTINGS_LEGACY_ROOT?.trim();

await import('../app.js');
const { COMBINE_QUALIFIED } = await import('../workflow-events/combine-release.js');
const { getApiRuntimeProfile, isControlPlaneApiProfile } = await import('../runtime-profile.js');
if (COMBINE_QUALIFIED && isControlPlaneApiProfile(getApiRuntimeProfile())) {
  const { getSavedCombineRepository } = await import('../workflow-events/combine-settings.js');
  getSavedCombineRepository();
}
const { disposeAppSettingsRepositories, initializeAppSettingsRepositories } = await import(
  '../app-settings/settings-repository.js'
);

try {
  await initializeAppSettingsRepositories();
  console.log(
    '[app-settings] Managed settings are initialized' +
      (legacyRoot ? ` with per-domain legacy fallback from ${path.resolve(legacyRoot)}.` : '.'),
  );
} finally {
  await disposeAppSettingsRepositories();
}
