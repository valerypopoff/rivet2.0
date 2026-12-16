import '../app.js';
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
  if (process.env.RIVET_APP_SETTINGS_LEGACY_ROOT?.trim()) {
    console.warn(
      '[app-settings] Initialization does not import RIVET_APP_SETTINGS_LEGACY_ROOT. Transfer legacy settings with the previous importer before upgrading.',
    );
  }
  await initializeAppSettingsRepositories();
  console.log('[app-settings] Managed settings are initialized.');
} finally {
  await disposeAppSettingsRepositories();
}
