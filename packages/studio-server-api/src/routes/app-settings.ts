import { Router, type Request, type Response } from 'express';
import type { RuntimeLimitSettingsDraft, ServerUiSession } from '../../../studio-server-shared/app-settings-types.js';
import { getVerifiedClientAddress, isTrustedClientRequest } from '../auth.js';
import {
  deploymentStorageSettingsRepository,
  readDeploymentStorageSettings,
  writeDeploymentStorageSettings,
} from '../deployment-storage-settings.js';
import {
  environmentVariableSettingsRepository,
  readEnvironmentVariableSettings,
  readEnvironmentVariableValue,
  writeEnvironmentVariableSettings,
} from '../environment-variable-settings.js';
import {
  executorUrlOverrideSettingsRepository,
  readExecutorUrlOverrideSettings,
  writeExecutorUrlOverrideSettings,
} from '../executor-url-override-settings.js';
import { createControlPlaneJsonBodyParser, createJsonBodyParser } from '../middleware/body-parsers.js';
import {
  nodeExecutorProxySettingsRepository,
  readNodeExecutorProxySettings,
  writeNodeExecutorProxySettings,
} from '../node-executor-proxy-settings.js';
import {
  publicRouteSettingsRepository,
  readPublicRouteSettings,
  readWebAppRouteSettings,
  writePublicRouteSettings,
  writeWebAppRouteSettings,
} from '../public-route-settings.js';
import {
  publishedExecutionSettingsRepository,
  readPublishedExecutionSettings,
  writePublishedExecutionSettings,
} from '../published-execution-settings.js';
import {
  readRuntimeLimitSettings,
  runtimeLimitSettingsRepository,
  writeRuntimeLimitSettings,
} from '../runtime-limit-settings.js';
import { getServerUiAuthMode, isServerUiOAuthSessionAllowed, readServerUiOAuthSession } from '../server-ui-auth.js';
import {
  readTrustedClientSettings,
  trustedClientSettingsRepository,
  writeTrustedClientSettings,
} from '../trusted-client-settings.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { createHttpError } from '../utils/httpError.js';
import {
  readWorkflowEventSettings,
  writeWorkflowEventSettings,
  workflowEventSettingsRepository,
} from '../workflow-events/settings.js';
import {
  readSavedWorkflowEventQueries,
  writeSavedWorkflowEventQueries,
  checkComparisonReferences,
  savedWorkflowEventQueriesRepository,
} from '../workflow-events/saved-queries.js';
import {
  readWebAppAuthSettings,
  webAppAuthSettingsRepository,
  writeWebAppAuthSettings,
} from '../web-app-auth-settings.js';
import {
  readWorkflowEndpointAuthSettings,
  workflowEndpointAuthSettingsRepository,
  writeWorkflowEndpointAuthSettings,
} from '../workflow-endpoint-auth-settings.js';
import {
  readRunRecordingsSettings,
  runRecordingsSettingsRepository,
  writeRunRecordingsSettings,
} from './workflows/recordings-config.js';

export { readNodeExecutorProxySettings, writeNodeExecutorProxySettings } from '../node-executor-proxy-settings.js';
export { readRunRecordingsSettings, writeRunRecordingsSettings } from './workflows/recordings-config.js';

import { getSavedCombineRepository, parseSavedCombine } from '../workflow-events/combine-settings.js';
import { analysisRepository, parseAnalysisLibrary } from '../workflow-events/analytics-settings.js';
import {
  checkVariableEdit,
  eventVariablesRepository,
  parseEventVariables,
  savedVariableDependencies,
} from '../workflow-events/variables.js';
import { COMBINE_QUALIFIED } from '../workflow-events/combine-release.js';
export const appSettingsRouter = Router();
appSettingsRouter.get('/server-ui-session', (req, res) => {
  const mode = getServerUiAuthMode();
  const session = mode === 'oauth' ? readServerUiOAuthSession(req) : null;
  res.set('Cache-Control', 'no-store').json({
    mode,
    email: session && isServerUiOAuthSessionAllowed(session) ? session.email : null,
  } satisfies ServerUiSession);
});
appSettingsRouter.get('/trusted-clients/current-request', (req, res) => {
  res.set('Cache-Control', 'no-store').json({
    clientAddress: getVerifiedClientAddress(req),
    trusted: isTrustedClientRequest(req),
  });
});
const jsonBody = createControlPlaneJsonBodyParser();

type NodeExecutorProxySettingsReloader = () => Promise<unknown> | unknown;

type NodeExecutorProxySettingsGlobal = typeof globalThis & {
  __rivetReloadNodeExecutorProxySettings?: NodeExecutorProxySettingsReloader;
};

type SettingsRepositoryHandle = {
  readSync(): { revision: string };
};

type SettingsReader = () => Promise<unknown>;
type SettingsWriter = (draft: unknown, expectedRevision?: string) => Promise<unknown>;

function getExpectedRevision(req: Request): string | undefined {
  const ifMatch = req.get('if-match')?.trim();
  if (!ifMatch || ifMatch === '*') {
    return undefined;
  }
  return ifMatch.replace(/^W\//, '').replace(/^"|"$/g, '');
}

function sendSettingsResponse(res: Response, repository: SettingsRepositoryHandle, settings: unknown): void {
  res.set('ETag', `"${repository.readSync().revision}"`);
  res.json(settings);
}

function registerSettingsResource(
  options: {
    path: string;
    repository: SettingsRepositoryHandle;
    read: SettingsReader;
    write: SettingsWriter;
    normalizeDraft?: (draft: unknown) => unknown;
    afterWrite?: () => Promise<void>;
    maxBytes?: number;
  },
  router = appSettingsRouter,
): void {
  router.get(options.path, async (_req, res, next) => {
    try {
      sendSettingsResponse(res, options.repository, await options.read());
    } catch (error) {
      next(error);
    }
  });

  const writeHandler = asyncHandler(async (req, res) => {
    const draft = options.normalizeDraft?.(req.body) ?? req.body;
    const settings = await options.write(draft, getExpectedRevision(req));
    await options.afterWrite?.();
    sendSettingsResponse(res, options.repository, settings);
  });

  const body = options.maxBytes ? createJsonBodyParser(() => options.maxBytes!) : jsonBody;
  router.put(options.path, body, writeHandler);
  router.patch(options.path, body, writeHandler);
}

export function createCombineSettingsRouter() {
  const router = Router();
  const repo = getSavedCombineRepository();
  registerSettingsResource(
    {
      path: '/workflow-event-combinations',
      repository: repo,
      read: async () => (await repo.read()).value,
      write: async (draft, revision) => {
        if (!revision) throw createHttpError(428, 'Reload saved queries before saving.');
        const value = parseSavedCombine(draft);
        const dependencies = await savedVariableDependencies(value.queries.map(({ definition }) => definition));
        const saved = await savedWorkflowEventQueriesRepository.readDependency();
        checkComparisonReferences(saved.value, value.queries);
        dependencies.push(saved.dependency);
        return (await repo.update(() => value, revision, dependencies)).value;
      },
      maxBytes: 256 * 1024,
    },
    router,
  );
  return router;
}

registerSettingsResource({
  path: '/workflow-events',
  repository: workflowEventSettingsRepository,
  read: readWorkflowEventSettings,
  write: writeWorkflowEventSettings,
});

registerSettingsResource({
  path: '/workflow-event-analytics',
  repository: analysisRepository,
  read: async () => (await analysisRepository.read()).value,
  write: async (draft, revision) => {
    if (!revision) throw createHttpError(428, 'Reload entity analytics before saving.');
    const library = parseAnalysisLibrary(draft);
    const dependencies = await savedVariableDependencies(library.reports.map(({ query }) => query));
    return (await analysisRepository.update(() => library, revision, dependencies)).value;
  },
  maxBytes: 256 * 1024,
});

registerSettingsResource({
  path: '/workflow-event-variables',
  repository: eventVariablesRepository,
  read: async () => (await eventVariablesRepository.read()).value,
  write: async (draft, revision) => {
    if (!revision) throw createHttpError(428, 'Reload workflow event variables before saving.');
    const library = parseEventVariables(draft);
    const [events, analytics, combine] = await Promise.all([
      savedWorkflowEventQueriesRepository.readDependency(),
      analysisRepository.readDependency(),
      COMBINE_QUALIFIED ? getSavedCombineRepository().readDependency() : undefined,
    ]);
    for (const { name, definition } of events.value.queries)
      if ('query' in definition) checkVariableEdit(library, definition.query, `Query “${name}”`);
    for (const { name, query } of analytics.value.reports) checkVariableEdit(library, query, `Report “${name}”`);
    const dependencies = [events.dependency, analytics.dependency];
    if (combine) {
      for (const { name, definition } of combine.value.queries)
        checkVariableEdit(library, definition, `Combine query “${name}”`);
      dependencies.push(combine.dependency);
    }
    return (await eventVariablesRepository.update(() => library, revision, dependencies)).value;
  },
  maxBytes: 256 * 1024,
});

registerSettingsResource({
  path: '/workflow-event-queries',
  repository: savedWorkflowEventQueriesRepository,
  read: readSavedWorkflowEventQueries,
  write: writeSavedWorkflowEventQueries,
  maxBytes: 256 * 1024,
});

registerSettingsResource({
  path: '/published-execution',
  repository: publishedExecutionSettingsRepository,
  read: readPublishedExecutionSettings,
  write: writePublishedExecutionSettings,
});

function normalizeRuntimeLimitSettingsDraft(value: unknown): RuntimeLimitSettingsDraft {
  const raw = value && typeof value === 'object' ? (value as RuntimeLimitSettingsDraft) : {};
  const draft: RuntimeLimitSettingsDraft = {};

  for (const key of [
    'commandTimeoutSeconds',
    'maxOutputBytes',
    'proxyReadTimeoutSeconds',
    'webAppActionRequestLimitBytes',
    'dockerWaitTimeoutSeconds',
  ] as const) {
    if (Object.prototype.hasOwnProperty.call(raw, key)) {
      draft[key] = raw[key];
    }
  }

  return draft;
}

async function reloadNodeExecutorProxySettingsInCurrentProcess(): Promise<void> {
  const reloader = (globalThis as NodeExecutorProxySettingsGlobal).__rivetReloadNodeExecutorProxySettings;
  if (!reloader) {
    return;
  }

  try {
    await reloader();
  } catch (error) {
    console.error('[app-settings] Failed to apply Node executor proxy settings in the current process:', error);
  }
}

registerSettingsResource({
  path: '/environment-variables',
  repository: environmentVariableSettingsRepository,
  read: readEnvironmentVariableSettings,
  write: writeEnvironmentVariableSettings,
});
appSettingsRouter.get('/environment-variables/:id/value', async (req, res, next) => {
  try {
    const value = await readEnvironmentVariableValue(req.params.id);
    if (value === undefined) {
      throw createHttpError(404, 'Environment variable not found');
    }
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.json({ id: req.params.id, value });
  } catch (error) {
    next(error);
  }
});
registerSettingsResource({
  path: '/node-executor-proxy',
  repository: nodeExecutorProxySettingsRepository,
  read: readNodeExecutorProxySettings,
  write: writeNodeExecutorProxySettings,
  afterWrite: reloadNodeExecutorProxySettingsInCurrentProcess,
});
registerSettingsResource({
  path: '/executor-url-overrides',
  repository: executorUrlOverrideSettingsRepository,
  read: readExecutorUrlOverrideSettings,
  write: writeExecutorUrlOverrideSettings,
});
registerSettingsResource({
  path: '/run-recordings',
  repository: runRecordingsSettingsRepository,
  read: readRunRecordingsSettings,
  write: writeRunRecordingsSettings,
});
registerSettingsResource({
  path: '/runtime-limits',
  repository: runtimeLimitSettingsRepository,
  read: readRuntimeLimitSettings,
  write: writeRuntimeLimitSettings,
  normalizeDraft: normalizeRuntimeLimitSettingsDraft,
});
registerSettingsResource({
  path: '/trusted-clients',
  repository: trustedClientSettingsRepository,
  read: readTrustedClientSettings,
  write: writeTrustedClientSettings,
});
registerSettingsResource({
  path: '/deployment-storage',
  repository: deploymentStorageSettingsRepository,
  read: readDeploymentStorageSettings,
  write: writeDeploymentStorageSettings,
});
registerSettingsResource({
  path: '/web-app-routes',
  repository: publicRouteSettingsRepository,
  read: readWebAppRouteSettings,
  write: writeWebAppRouteSettings,
});
registerSettingsResource({
  path: '/public-routes',
  repository: publicRouteSettingsRepository,
  read: readPublicRouteSettings,
  write: writePublicRouteSettings,
});
registerSettingsResource({
  path: '/workflow-endpoint-auth',
  repository: workflowEndpointAuthSettingsRepository,
  read: readWorkflowEndpointAuthSettings,
  write: writeWorkflowEndpointAuthSettings,
});
registerSettingsResource({
  path: '/web-app-auth',
  repository: webAppAuthSettingsRepository,
  read: readWebAppAuthSettings,
  write: writeWebAppAuthSettings,
});
