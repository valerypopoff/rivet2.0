export type AppSettingsSource = 'app-settings' | 'default';

export type WorkflowEventSettings = {
  enabled: boolean;
  retentionDays: number;
  updatedAt: string | null;
  source: AppSettingsSource;
};
export type WorkflowEventSettingsDraft = Pick<WorkflowEventSettings, 'enabled' | 'retentionDays'>;

export interface PublishedExecutionSettings {
  maxActiveRunsPerPod: number | null;
  deploymentDefault: number | null;
  effectiveMaxActiveRunsPerPod: number | null;
  source: 'app-settings' | 'deployment';
  mode: 'disabled' | 'observe' | 'enforce';
  editable: boolean;
  updatedAt: string | null;
}

export interface PublishedExecutionSettingsDraft {
  maxActiveRunsPerPod: number | null;
}

/** Process-local observation, not a claim that all replicas have synchronized. */
export interface PublishedExecutionPolicySnapshot {
  protocol: 1;
  installation: string;
  deploymentDefault: number;
  revision: string;
  source: 'app-settings' | 'deployment';
  mode: 'disabled' | 'observe' | 'enforce';
  limit: number;
  active: number;
  draining: boolean;
}

export interface ServerUiSession {
  mode: 'none' | 'key' | 'oauth';
  email: string | null;
}

export type NodeExecutorProxySettingsSource = AppSettingsSource;

export interface NodeExecutorProxySettings {
  httpProxy: string;
  httpsProxy: string;
  noProxy: string;
  updatedAt: string | null;
  source: NodeExecutorProxySettingsSource;
}

export interface NodeExecutorProxySettingsDraft {
  httpProxy?: unknown;
  httpsProxy?: unknown;
  noProxy?: unknown;
}

export interface ExecutorUrlOverrideSettings {
  executorWsUrl: string;
  remoteDebuggerDefaultWs: string;
  updatedAt: string | null;
  source: AppSettingsSource;
}

export interface ExecutorUrlOverrideSettingsDraft {
  executorWsUrl?: unknown;
  remoteDebuggerDefaultWs?: unknown;
}

export interface WorkflowEndpointAuthSettings {
  requireBearerAuth: boolean;
  updatedAt: string | null;
  source: AppSettingsSource;
}

export interface WorkflowEndpointAuthSettingsDraft {
  requireBearerAuth?: unknown;
}

export interface TrustedClientSettings {
  trustedClients: string[];
  legacyTrustedHosts?: string[];
  policyError?: string;
  updatedAt: string | null;
  source: AppSettingsSource;
}

export interface TrustedClientSettingsDraft {
  trustedClients?: unknown;
}

export interface EnvironmentVariableSettingsEntry {
  id: string;
  name: string;
  valueConfigured: boolean;
  browserAccess: boolean;
  overridesPhysicalEnvironment: boolean;
}

export interface EnvironmentVariableSettings {
  variables: EnvironmentVariableSettingsEntry[];
  updatedAt: string | null;
  source: AppSettingsSource;
}

export interface EnvironmentVariableValue {
  id: string;
  value: string;
}

export interface EnvironmentVariableSettingsDraftEntry {
  id?: unknown;
  name?: unknown;
  value?: unknown;
  browserAccess?: unknown;
}

export interface EnvironmentVariableSettingsDraft {
  variables?: unknown;
}

export interface RunRecordingsSettings {
  maxPendingWrites: number;
  maxRunsPerEndpoint: number;
  retentionDays: number;
  updatedAt: string | null;
  source: AppSettingsSource;
}

export interface RunRecordingsSettingsDraft {
  maxPendingWrites?: unknown;
  maxRunsPerEndpoint?: unknown;
  retentionDays?: unknown;
}

export interface RuntimeLimitSettings {
  commandTimeoutSeconds: number;
  maxOutputBytes: number;
  proxyReadTimeoutSeconds: number;
  webAppActionRequestLimitBytes: number;
  dockerWaitTimeoutSeconds: number;
  updatedAt: string | null;
  source: AppSettingsSource;
}

export interface RuntimeLimitSettingsDraft {
  commandTimeoutSeconds?: unknown;
  maxOutputBytes?: unknown;
  proxyReadTimeoutSeconds?: unknown;
  webAppActionRequestLimitBytes?: unknown;
  dockerWaitTimeoutSeconds?: unknown;
}

export interface PublicRouteSettings {
  publishedWorkflowsBasePath: string;
  latestWorkflowsBasePath: string;
  publishedAppsBasePath: string;
  latestAppsBasePath: string;
  updatedAt: string | null;
  source: AppSettingsSource;
}

export interface PublicRouteSettingsDraft {
  publishedWorkflowsBasePath?: unknown;
  latestWorkflowsBasePath?: unknown;
  publishedAppsBasePath?: unknown;
  latestAppsBasePath?: unknown;
}

export type WebAppRouteSettings = Pick<
  PublicRouteSettings,
  'publishedAppsBasePath' | 'latestAppsBasePath' | 'updatedAt' | 'source'
>;

export type WebAppRouteSettingsDraft = Pick<PublicRouteSettingsDraft, 'publishedAppsBasePath' | 'latestAppsBasePath'>;

export type WebAppAuthMode = 'ui-gate' | 'oauth' | 'none';
export type WebAppOAuthProvider = 'external' | 'dummy';
export type WebAppOAuthClientAuthMethod = 'body' | 'basic';
export type DeploymentStorageMode = 'filesystem' | 'managed';
export type DeploymentDatabaseMode = 'local-docker' | 'managed';
export type DeploymentDatabaseSslMode = 'disable' | 'require' | 'verify-full';

export interface WebAppAuthSettings {
  mode: WebAppAuthMode;
  provider: WebAppOAuthProvider;
  dummyEmail: string;
  dummyAllowNonLocalhost: boolean;
  authorizeUrl: string;
  tokenUrl: string;
  userUrl: string;
  clientId: string;
  clientSecretConfigured: boolean;
  callbackUrl: string;
  scopes: string;
  emailClaim: string;
  sessionSecretConfigured: boolean;
  sessionTtlSeconds: number;
  clientAuthMethod: WebAppOAuthClientAuthMethod;
  debugLogProfile: boolean;
  serverUiAdminEmails: string[];
  updatedAt: string | null;
  source: AppSettingsSource;
}

export interface WebAppAuthSettingsDraft {
  mode?: unknown;
  provider?: unknown;
  dummyEmail?: unknown;
  dummyAllowNonLocalhost?: unknown;
  authorizeUrl?: unknown;
  tokenUrl?: unknown;
  userUrl?: unknown;
  clientId?: unknown;
  clientSecret?: unknown;
  callbackUrl?: unknown;
  scopes?: unknown;
  emailClaim?: unknown;
  sessionSecret?: unknown;
  sessionTtlSeconds?: unknown;
  clientAuthMethod?: unknown;
  debugLogProfile?: unknown;
  serverUiAdminEmails?: unknown;
}

export interface DeploymentStorageSettings {
  storageMode: DeploymentStorageMode;
  artifactsHostPath: string;
  databaseMode: DeploymentDatabaseMode;
  databaseSslMode: DeploymentDatabaseSslMode;
  databaseConnectionStringConfigured: boolean;
  storageUrl: string;
  objectStorageBucket: string;
  objectStorageEndpoint: string;
  objectStorageRegion: string;
  objectStoragePrefix: string;
  objectStorageForcePathStyle: boolean;
  deploymentManaged: boolean;
  /** Read-only activation policy; never accepted from a settings draft. */
  storageModeChangeBlockedReason?: string | null;
  storageAccessKeyId: string;
  storageAccessKeyConfigured: boolean;
  updatedAt: string | null;
  source: AppSettingsSource;
}

export interface DeploymentStorageSettingsDraft {
  storageMode?: unknown;
  artifactsHostPath?: unknown;
  databaseMode?: unknown;
  databaseSslMode?: unknown;
  databaseConnectionString?: unknown;
  storageUrl?: unknown;
  objectStorageBucket?: unknown;
  objectStorageEndpoint?: unknown;
  objectStorageRegion?: unknown;
  objectStoragePrefix?: unknown;
  objectStorageForcePathStyle?: unknown;
  storageAccessKeyId?: unknown;
  storageAccessKey?: unknown;
}
