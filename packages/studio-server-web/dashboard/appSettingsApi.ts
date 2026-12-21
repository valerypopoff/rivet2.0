import { RIVET_API_BASE_URL } from '../../studio-server-shared/hosted-env';
import type {
  DeploymentStorageSettings,
  DeploymentStorageSettingsDraft,
  EnvironmentVariableSettings,
  EnvironmentVariableSettingsDraft,
  EnvironmentVariableValue,
  ExecutorUrlOverrideSettings,
  ExecutorUrlOverrideSettingsDraft,
  NodeExecutorProxySettings,
  NodeExecutorProxySettingsDraft,
  PublicRouteSettings,
  PublicRouteSettingsDraft,
  PublishedExecutionSettings,
  PublishedExecutionSettingsDraft,
  RunRecordingsSettings,
  RunRecordingsSettingsDraft,
  RuntimeLimitSettings,
  RuntimeLimitSettingsDraft,
  ServerUiSession,
  TrustedClientSettings,
  TrustedClientSettingsDraft,
  WebAppAuthSettings,
  WebAppAuthSettingsDraft,
  WorkflowEndpointAuthSettings,
  WorkflowEndpointAuthSettingsDraft,
  WorkflowEventSettings,
  WorkflowEventSettingsDraft,
} from '../../studio-server-shared/app-settings-types';
import { parseJsonResponse } from './apiRequest';
import type {
  SavedWorkflowEventQueries,
  WorkflowEventVariables,
} from '../../studio-server-shared/workflow-events-types';
import type { AnalysisLibrary } from '../../studio-server-shared/workflow-events-analytics';

export type { PublishedExecutionSettings };

const API = `${RIVET_API_BASE_URL}/app-settings`;

export async function readServerUiSession(signal?: AbortSignal): Promise<ServerUiSession> {
  return appSettingsJsonResponse(await fetch(`${API}/server-ui-session`, { cache: 'no-store', signal }));
}

export async function readCurrentTrustedClient(): Promise<{ clientAddress: string | null; trusted: boolean }> {
  return appSettingsJsonResponse(await fetch(`${API}/trusted-clients/current-request`, { cache: 'no-store' }));
}

export type AppSettingsResourceResult<T> = {
  revision: string | null;
  settings: T;
};

export type AppSettingsResource<TSettings, TDraft> = {
  read(): Promise<AppSettingsResourceResult<TSettings>>;
  update(draft: TDraft, revision?: string | null): Promise<AppSettingsResourceResult<TSettings>>;
};

const appSettingsJsonResponse = <T>(response: Response) =>
  parseJsonResponse<T>(response, {
    nonJsonErrorMessage:
      'App settings API returned HTML instead of JSON. Make sure you are accessing the app through the proxy and that /api/app-settings is routed to the API service.',
  });

function createAppSettingsResource<TSettings, TDraft>(path: string): AppSettingsResource<TSettings, TDraft> {
  const readResponse = async (response: Response): Promise<AppSettingsResourceResult<TSettings>> => ({
    revision: response.headers.get('etag'),
    settings: await appSettingsJsonResponse<TSettings>(response),
  });

  return {
    async read() {
      return readResponse(await fetch(`${API}/${path}`, { cache: 'no-store' }));
    },
    async update(draft, revision) {
      return readResponse(
        await fetch(`${API}/${path}`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            ...(revision ? { 'If-Match': revision } : {}),
          },
          body: JSON.stringify(draft),
        }),
      );
    },
  };
}

export const nodeExecutorProxySettingsResource = createAppSettingsResource<
  NodeExecutorProxySettings,
  NodeExecutorProxySettingsDraft
>('node-executor-proxy');
export const environmentVariableSettingsResource = createAppSettingsResource<
  EnvironmentVariableSettings,
  EnvironmentVariableSettingsDraft
>('environment-variables');

export async function readEnvironmentVariableValue(
  id: string,
  signal?: AbortSignal,
): Promise<EnvironmentVariableValue> {
  return appSettingsJsonResponse<EnvironmentVariableValue>(
    await fetch(`${API}/environment-variables/${encodeURIComponent(id)}/value`, { cache: 'no-store', signal }),
  );
}
export const executorUrlOverrideSettingsResource = createAppSettingsResource<
  ExecutorUrlOverrideSettings,
  ExecutorUrlOverrideSettingsDraft
>('executor-url-overrides');
export const runRecordingsSettingsResource = createAppSettingsResource<
  RunRecordingsSettings,
  RunRecordingsSettingsDraft
>('run-recordings');
export const workflowEventSettingsResource = createAppSettingsResource<
  WorkflowEventSettings,
  WorkflowEventSettingsDraft
>('workflow-events');
export const analysisLibraryResource = createAppSettingsResource<AnalysisLibrary, AnalysisLibrary>(
  'workflow-event-analytics',
);
export const eventVariablesResource = createAppSettingsResource<WorkflowEventVariables, WorkflowEventVariables>(
  'workflow-event-variables',
);
export const savedCombineResource = createAppSettingsResource<
  import('../../studio-server-shared/workflow-events-combine').SavedCombineQueries,
  import('../../studio-server-shared/workflow-events-combine').SavedCombineQueries
>('workflow-event-combinations');
export const savedWorkflowEventQueriesResource = createAppSettingsResource<
  SavedWorkflowEventQueries,
  SavedWorkflowEventQueries
>('workflow-event-queries');
export const runtimeLimitSettingsResource = createAppSettingsResource<RuntimeLimitSettings, RuntimeLimitSettingsDraft>(
  'runtime-limits',
);

const executionResource = createAppSettingsResource<PublishedExecutionSettings, PublishedExecutionSettingsDraft>(
  'published-execution',
);
export const publishedExecutionSettingsResource: typeof executionResource = {
  read: executionResource.read,
  async update(draft, revision) {
    try {
      return await executionResource.update(draft, revision);
    } catch (error) {
      const status = (error as { status?: number }).status;
      if (status !== undefined && status < 500) throw error;
      // A committed state-setting write may have lost its acknowledgement.
      // Confirm the desired state; never replay the PUT automatically.
      try {
        const result = await executionResource.read();
        if (result.settings.maxActiveRunsPerPod === draft.maxActiveRunsPerPod) return result;
      } catch {
        /* Keep the original write error when observation is unavailable. */
      }
      throw error;
    }
  },
};
export const trustedClientSettingsResource = createAppSettingsResource<
  TrustedClientSettings,
  TrustedClientSettingsDraft
>('trusted-clients');
export const deploymentStorageSettingsResource = createAppSettingsResource<
  DeploymentStorageSettings,
  DeploymentStorageSettingsDraft
>('deployment-storage');
export const publicRouteSettingsResource = createAppSettingsResource<PublicRouteSettings, PublicRouteSettingsDraft>(
  'public-routes',
);
export const workflowEndpointAuthSettingsResource = createAppSettingsResource<
  WorkflowEndpointAuthSettings,
  WorkflowEndpointAuthSettingsDraft
>('workflow-endpoint-auth');
export const webAppAuthSettingsResource = createAppSettingsResource<WebAppAuthSettings, WebAppAuthSettingsDraft>(
  'web-app-auth',
);
