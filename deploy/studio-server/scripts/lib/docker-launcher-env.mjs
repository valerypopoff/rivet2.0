const deploymentStorage = 'local-storage or external-storage deployment configuration';

export const retiredEnvReplacements = {
  RIVET_STORAGE_BACKEND: deploymentStorage,
  RIVET_WORKFLOWS_STORAGE_BACKEND: deploymentStorage,
  RIVET_DATABASE_URL: deploymentStorage,
  RIVET_WORKFLOWS_DATABASE_MODE: deploymentStorage,
  RIVET_WORKFLOWS_DATABASE_URL: deploymentStorage,
  RIVET_WORKFLOWS_DATABASE_CONNECTION_STRING: deploymentStorage,
  RIVET_WORKFLOWS_DATABASE_SSL_MODE: deploymentStorage,
  RIVET_OBJECT_STORAGE_BUCKET: deploymentStorage,
  RIVET_OBJECT_STORAGE_REGION: deploymentStorage,
  RIVET_OBJECT_STORAGE_ENDPOINT: deploymentStorage,
  RIVET_OBJECT_STORAGE_ACCESS_KEY_ID: deploymentStorage,
  RIVET_OBJECT_STORAGE_SECRET_ACCESS_KEY: deploymentStorage,
  RIVET_STORAGE_SECRET_ACCESS_KEY: deploymentStorage,
  RIVET_OBJECT_STORAGE_PREFIX: deploymentStorage,
  RIVET_OBJECT_STORAGE_FORCE_PATH_STYLE: deploymentStorage,
  RIVET_WORKFLOWS_STORAGE_URL: deploymentStorage,
  RIVET_WORKFLOWS_STORAGE_BUCKET: deploymentStorage,
  RIVET_WORKFLOWS_STORAGE_REGION: deploymentStorage,
  RIVET_WORKFLOWS_STORAGE_ENDPOINT: deploymentStorage,
  RIVET_WORKFLOWS_STORAGE_ACCESS_KEY_ID: deploymentStorage,
  RIVET_WORKFLOWS_STORAGE_SECRET_ACCESS_KEY: deploymentStorage,
  RIVET_WORKFLOWS_STORAGE_ACCESS_KEY: deploymentStorage,
  RIVET_WORKFLOWS_STORAGE_PREFIX: deploymentStorage,
  RIVET_WORKFLOWS_STORAGE_FORCE_PATH_STYLE: deploymentStorage,
  RIVET_PROXY_READ_TIMEOUT: 'Settings -> Workflow endpoints',
  RIVET_REQUIRE_WORKFLOW_KEY: 'Settings -> Workflow endpoints',
  RIVET_UI_TOKEN_FREE_HOSTS: 'Settings -> General',
  RIVET_COMMAND_TIMEOUT: 'Settings -> General',
  RIVET_MAX_OUTPUT: 'Settings -> General',
  RIVET_DOCKER_WAIT_TIMEOUT: 'Settings -> Docker',
  RIVET_RUNTIME_LIBS_SYNC_POLL_INTERVAL_MS: 'RIVET_RUNTIME_LIBRARIES_SYNC_POLL_INTERVAL_MS',
};

export function listActiveRetiredEnv(env) {
  return Object.entries(retiredEnvReplacements)
    .filter(([name]) => String(env[name] ?? '').trim())
    .map(([name, replacement]) => `${name} -> ${replacement}`);
}

export function assertNoRetiredEnv(env, options = {}) {
  const activeRetired = listActiveRetiredEnv(env);

  if (activeRetired.length === 0) {
    return;
  }

  const launcherName = options.launcherName ?? 'docker-launcher';
  const envFileLabel = options.envFileLabel ?? '.env';

  throw new Error(
    `[${launcherName}] Retired environment variable(s) detected in ${envFileLabel}: ${activeRetired.join(', ')}. ` +
    'Remove the retired variables and use the replacements listed above.',
  );
}

export function dropAmbientNodeOptionsForDocker(env, fileEnv = {}) {
  // Yarn PnP injects host-only NODE_OPTIONS when scripts run through `yarn`.
  // Do not pass those Windows/macOS preload paths into Linux Docker containers.
  if (!Object.prototype.hasOwnProperty.call(fileEnv, 'NODE_OPTIONS')) {
    delete env.NODE_OPTIONS;
  }

  return env;
}
