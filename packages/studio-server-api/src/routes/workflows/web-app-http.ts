import { readFile } from 'node:fs/promises';
import { dashboardSelection, readDashboard } from '../../workflow-events/dashboard.js';
import { getWorkflowEventStore } from '../../workflow-events/runtime.js';
import {
  WEB_APP_OAUTH_AUTH_ACTION_QUERY,
  WEB_APP_OAUTH_LOGIN_ACTION,
  WEB_APP_OAUTH_PROMPT_QUERY,
  getWebAppAuthRetryPath,
  getWebAppCleanReturnTo,
  getWebAppCurrentLogoutPath,
  renderWebAppAuthErrorHtml,
  renderWebAppLoginRequiredHtml,
  renderWebAppUiGatePromptHtml,
  renderWebAppAccessDeniedHtml,
  renderWebAppOriginDeniedHtml,
} from './web-app-auth-presentation.js';
import { performance } from 'node:perf_hooks';
import { Router, type Request, type Response } from 'express';
import {
  createProcessor,
  createRivetStoredValueSnapshotStore,
  assertRivetWebAppActionBindings,
  jsonValueToDataValue,
  renderRivetWebAppHtml,
  resolveRivetWebAppActionContext,
  webAppUserInputPolicy,
  RivetWebAppActionHttpError,
  type LooseDataValue,
  type RivetWebAppActionResult,
  type UiGraph,
  type NodeCreateProcessorOptions,
} from '@valerypopoff/rivet2-node';
import { registerActiveHttpExecution } from '../../active-http-executions.js';
import { runOutsideAppSettingsSnapshot } from '../../app-settings/settings-repository.js';
import { PublishedExecutionAdmissionError } from '../../published-execution-admission.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { badRequest, createHttpError } from '../../utils/httpError.js';
import { closeResponseConnectionAfterFlush, sendRejectedBodyResponse } from '../../middleware/body-admission.js';
import { createJsonBodyParser } from '../../middleware/body-parsers.js';
import { normalizeStoredEndpointName } from './endpoint-names.js';
import {
  createManagedCodeRunnerTelemetry,
  type ManagedCodeRunnerTelemetry,
} from '../../runtime-libraries/managed-code-runner.js';
import { escapeHtml } from '../../ui-auth-utils.js';
import { hasSameRequestOrigin } from '../../public-request-origin.js';
import { getRequestCorrelationId } from '../../request-correlation.js';
import {
  createWebAppOAuthAuthorizationRedirect,
  ensurePublicWebAppVisitor,
  getWebAppAuthMode,
  readWebAppOAuthSession,
  WEB_APP_OAUTH_SELECT_ACCOUNT_PROMPT,
} from '../../web-app-oauth.js';
import { readRuntimeLimitSettingsSync } from '../../runtime-limit-settings.js';
import { getWorkflowExecutionRecorderOptions, isWorkflowRecordingEnabled } from './recordings-config.js';
import type { WorkflowRecordingExecutionIdentity } from '@valerypopoff/rivet-studio-server-shared/workflow-recording-types.js';
import { ExecutionSession } from './execution-session.js';
import { webAppHttpResult, type WebAppHttpAction } from './web-app-http-result.js';
import { resolveWebAppAccessPolicy } from './execution-storage.js';
import {
  readWebAppIdentity,
  recheckWebAppAccess,
  resolveWebAppForRequest,
  type ResolvedWebApp,
  type WebAppIdentity,
  type WebAppRouteKind,
} from './web-app-access.js';
import type { HostedExecutionRuntime } from '../../hosted-execution/runtime.js';
import type { ExecutionReservation } from '../../hosted-execution/supervisor.js';
import { runIsolatedWebAppHttp } from '../../hosted-execution/web-app.js';
import { HostedExecutionCapacityError } from '../../hosted-execution/capacity-error.js';
import { executionRunEvidenceInput, beginRunEvidence } from './run-evidence.js';
import {
  type WorkflowExecutionProject,
  isJsonObjectRecord,
  getWorkflowErrorMessage,
  getWebAppBasePath,
  resolveWebAppUiGraph,
  type WorkflowExecutionRecordingSnapshot,
  awaitWebAppActionPreflight,
  createWebAppProcessorOptions,
  enqueueExecutionRecording,
  createWebAppActionRecordingIdentity,
} from './web-app-execution.js';
import {
  sendJsonWithDuration,
  sendWorkflowErrorWithDuration,
  shouldCollectCodeRunnerTelemetry,
  setWorkflowExecutionDebugHeaders,
  setCodeRunnerTelemetryHeaders,
  acquirePublishedExecutionPermit,
} from './execution-http-support.js';

const MAX_CONCURRENT_WEB_APP_ACTION_PREFLIGHTS = 16;

let activeWebAppActionPreflights = 0;

type WebAppRequestKind = 'html' | 'json' | 'action';

function getWebAppAuthError(req: Request): string {
  return typeof req.query.auth_error === 'string' ? req.query.auth_error : '';
}

function addWebAppOAuthLogoutLink(html: string, logoutPath: string): string {
  const logoutHtml = `<style>
  .rivet-web-app-auth-logout { position: fixed; top: 12px; right: 12px; z-index: 2147483647; display: inline-flex; align-items: center; min-height: 28px; padding: 0 10px; border: 1px solid rgb(255 255 255 / 0.18); border-radius: 6px; background: rgb(20 20 24 / 0.82); color: #f4f4f5; font: 600 12px/1 Inter, ui-sans-serif, system-ui, sans-serif; text-decoration: none; box-shadow: 0 8px 30px rgb(0 0 0 / 0.25); backdrop-filter: blur(8px); }
  .rivet-web-app-auth-logout:hover { background: rgb(40 42 48 / 0.94); }
</style>
<a id="rivet-web-app-auth-logout" class="rivet-web-app-auth-logout" href="${escapeHtml(logoutPath)}">Sign out</a>`;
  const closingBodyIndex = html.toLowerCase().lastIndexOf('</body>');
  return closingBodyIndex >= 0
    ? `${html.slice(0, closingBodyIndex)}${logoutHtml}${html.slice(closingBodyIndex)}`
    : `${html}${logoutHtml}`;
}

function sendWebAppAuthJsonError(
  res: Response,
  requestStartedAt: number,
  statusCode: number,
  message: string,
  code: string,
): void {
  sendJsonWithDuration(res, statusCode, { error: message, code }, requestStartedAt);
}

function startWebAppOAuthLogin(req: Request, res: Response): void {
  const redirect = createWebAppOAuthAuthorizationRedirect(
    req,
    getWebAppCleanReturnTo(req),
    req.query[WEB_APP_OAUTH_PROMPT_QUERY] === WEB_APP_OAUTH_SELECT_ACCOUNT_PROMPT
      ? { prompt: WEB_APP_OAUTH_SELECT_ACCOUNT_PROMPT }
      : {},
  );
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Set-Cookie', redirect.cookies);
  res.redirect(302, redirect.location);
}

function isWebAppOAuthLoginRequest(req: Request): boolean {
  return req.query[WEB_APP_OAUTH_AUTH_ACTION_QUERY] === WEB_APP_OAUTH_LOGIN_ACTION;
}

function isWebAppBrowserRequestOriginAllowed(req: Request, requestKind: WebAppRequestKind): boolean {
  if (req.headers.origin != null) return hasSameRequestOrigin(req);
  const fetchSite = req.get('sec-fetch-site')?.trim().toLowerCase();
  return requestKind === 'html' || fetchSite !== 'cross-site';
}

function sendWebAppRejection(req: Request, res: Response, requestKind: WebAppRequestKind, send: () => void): void {
  if (requestKind === 'action') {
    sendRejectedBodyResponse(req, res, send);
  } else send();
}

function authorizeWebAppRequestBeforeResolve(
  req: Request,
  res: Response,
  requestStartedAt: number,
  requestKind: WebAppRequestKind,
): WebAppIdentity | null {
  const mode = getWebAppAuthMode();
  // Trusted clients still need a valid browser origin on protected routes.
  if (mode !== 'none' && !isWebAppBrowserRequestOriginAllowed(req, requestKind)) {
    if (requestKind === 'html') {
      sendHtmlWithDuration(res, 403, renderWebAppOriginDeniedHtml(req), requestStartedAt);
    } else {
      sendWebAppRejection(req, res, requestKind, () =>
        sendWebAppAuthJsonError(res, requestStartedAt, 403, 'Cross-origin web app request denied', 'origin_forbidden'),
      );
    }
    return null;
  }

  const identity = readWebAppIdentity(req, mode);
  if (identity) return identity;
  if (requestKind === 'html') {
    sendHtmlWithDuration(res, 401, renderWebAppUiGatePromptHtml(req), requestStartedAt);
    return null;
  }
  // The parser has not consumed the rejected action body.
  if (requestKind === 'action') closeResponseConnectionAfterFlush(res, req);
  throw createHttpError(401, 'Unauthorized');
}

function sendWebAppOAuthRejection(
  req: Request,
  res: Response,
  requestStartedAt: number,
  requestKind: WebAppRequestKind,
  email?: string,
): void {
  if (requestKind !== 'html') {
    sendWebAppRejection(req, res, requestKind, () => {
      if (email) sendWebAppAuthJsonError(res, requestStartedAt, 403, 'Forbidden', 'oauth_forbidden');
      else sendWebAppAuthJsonError(res, requestStartedAt, 401, 'OAuth login required', 'oauth_required');
    });
    return;
  }

  if (email) {
    sendHtmlWithDuration(
      res,
      403,
      renderWebAppAccessDeniedHtml(email, getWebAppCurrentLogoutPath(req)),
      requestStartedAt,
    );
    return;
  }

  const authError = getWebAppAuthError(req);
  if (authError) {
    sendHtmlWithDuration(
      res,
      401,
      renderWebAppAuthErrorHtml(authError, getWebAppAuthRetryPath(req), getWebAppCurrentLogoutPath(req)),
      requestStartedAt,
    );
  } else if (isWebAppOAuthLoginRequest(req)) {
    startWebAppOAuthLogin(req, res);
  } else {
    sendHtmlWithDuration(res, 401, renderWebAppLoginRequiredHtml(req), requestStartedAt);
  }
}

function sendHtmlWithDuration(res: Response, statusCode: number, html: string, requestStartedAt: number): void {
  const durationMs = Math.max(0, Math.round(performance.now() - requestStartedAt));
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.set('Pragma', 'no-cache');
  res.set('x-duration-ms', String(durationMs));
  res.status(statusCode).type('html').send(html);
}

function sendWebAppActionErrorWithDuration(res: Response, error: unknown, requestStartedAt: number): void {
  const admission = error instanceof PublishedExecutionAdmissionError || error instanceof HostedExecutionCapacityError;
  const status = error instanceof RivetWebAppActionHttpError || admission ? error.status : 500;
  if (status >= 500 && !admission) {
    console.error('Rivet web app action failed:', error);
  }
  if (admission) {
    res.set('Retry-After', String(error.retryAfterSeconds));
  }
  const message =
    status >= 500 && !(error instanceof RivetWebAppActionHttpError || admission)
      ? 'Internal server error'
      : getWorkflowErrorMessage(error);
  const code = error instanceof RivetWebAppActionHttpError || admission ? error.code : undefined;
  sendJsonWithDuration(
    res,
    status,
    {
      error: message,
      ...(code ? { code } : {}),
    },
    requestStartedAt,
  );
}

function getWebAppActionComponentId(body: Record<string, unknown>): string {
  const componentId = body.componentId;
  if (typeof componentId !== 'string' || !componentId) {
    throw new RivetWebAppActionHttpError('Invalid componentId.', 400);
  }

  return componentId;
}

function getOptionalWebAppActionRevisionKey(body: Record<string, unknown>): string | undefined {
  const revisionKey = body.revisionKey;
  if (revisionKey == null) {
    return undefined;
  }

  if (typeof revisionKey !== 'string') {
    throw new RivetWebAppActionHttpError('Invalid revisionKey.', 400);
  }

  return revisionKey;
}

type WebAppActionExecutionSnapshot = WorkflowExecutionRecordingSnapshot & {
  result?: RivetWebAppActionResult;
  executionError?: unknown;
  executionIdentity: WorkflowRecordingExecutionIdentity;
  response?: { json: string | undefined; durationMs: number };
};

function getWebAppActionState(body: Record<string, unknown>): Record<string, unknown> {
  const state = body.state;
  if (state == null) {
    return {};
  }

  if (isJsonObjectRecord(state)) {
    return state;
  }

  throw new RivetWebAppActionHttpError('Invalid action state.', 400);
}

function getWebAppActionStorage(body: Record<string, unknown>): Record<string, unknown> {
  const storage = body.storage;
  if (storage == null) {
    return {};
  }

  if (isJsonObjectRecord(storage)) {
    return storage;
  }

  throw new RivetWebAppActionHttpError('Invalid action storage.', 400);
}

async function runRecordedWebAppAction(
  executionProject: WorkflowExecutionProject,
  uiGraph: UiGraph,
  req: Request,
  codeRunnerTelemetry: ManagedCodeRunnerTelemetry | null,
  options: {
    abortSignal?: AbortSignal;
    enableRemoteDebugger?: boolean;
    webAppSlug: string;
    publicAccess: boolean;
    runKind: 'published' | 'latest';
    requestStartedAt: number;
  },
  reservation?: ExecutionReservation,
): Promise<WebAppActionExecutionSnapshot> {
  const context = resolveRivetWebAppActionContext({
    uiGraph,
    componentId: getWebAppActionComponentId(req.body),
    revisionKey: executionProject.revisionKey,
    requestRevisionKey: getOptionalWebAppActionRevisionKey(req.body),
    state: getWebAppActionState(req.body),
  });
  assertRivetWebAppActionBindings(executionProject.project, context);
  const { component, actionInput: rawInputs } = context;
  const actionStorage = getWebAppActionStorage(req.body);
  const executionIdentity = createWebAppActionRecordingIdentity(
    executionProject,
    uiGraph,
    component,
    options.webAppSlug,
    getRequestCorrelationId(req),
  );

  const processorOptions = await createWebAppProcessorOptions(executionProject, req, codeRunnerTelemetry, {
    abortSignal: options.abortSignal,
    enableRemoteDebugger: options.enableRemoteDebugger,
    llmProfileHealthExecutionCorrelationId: executionIdentity.correlationId,
  });
  const httpAction: WebAppHttpAction = {
    component,
    includeOutputs: !options.publicAccess,
    ...(component.type === 'chat' ? { chatState: context.state } : {}),
    ...(processorOptions.storedValueStore ? {} : { browserStorage: actionStorage }),
  };
  const inputs = (processorOptions.inputs ??
    Object.fromEntries(Object.entries(rawInputs).map(([key, value]) => [key, jsonValueToDataValue(value)]))) as Record<
    string,
    LooseDataValue
  >;
  if (reservation) {
    const runtime = processorOptions as NodeCreateProcessorOptions;
    const recording = isWorkflowRecordingEnabled();
    const recorderOptions = getWorkflowExecutionRecorderOptions();
    const snapshot = await runIsolatedWebAppHttp({
      reservation,
      definition: {
        key: `${executionProject.projectVirtualPath}\n${executionProject.revisionKey}`,
        project: executionProject.project,
        projectPath: executionProject.projectVirtualPath,
      },
      request: {
        purpose: 'web-app-http',
        graph: component.action.graphId,
        httpAction,
        inputs,
        context: runtime.context ?? {},
        environment: runtime.executionEnvironment,
        recording,
        recordingOptions: {
          includeTrace: recorderOptions.includeTrace,
          includePartialOutputs: recorderOptions.includePartialOutputs,
        },
        telemetry: !!codeRunnerTelemetry,
        correlationId: executionIdentity.correlationId!,
        requestStartedNs:
          process.hrtime.bigint() - BigInt(Math.round((performance.now() - options.requestStartedAt) * 1e6)),
      },
      runtime,
      signal: options.abortSignal,
      observe(outcome) {
        if (codeRunnerTelemetry && outcome.telemetry) Object.assign(codeRunnerTelemetry, outcome.telemetry);
      },
      options: {
        recording,
        recorderOptions,
        evidence: executionRunEvidenceInput(executionProject, executionIdentity, options.webAppSlug, options.runKind),
        beginEvidence: beginRunEvidence,
      },
    });
    return { ...snapshot, executionError: snapshot.failure?.error, executionIdentity };
  }
  const browserStoredValues = processorOptions.storedValueStore
    ? undefined
    : createRivetStoredValueSnapshotStore(actionStorage);
  const processor = createProcessor(executionProject.project, {
    ...processorOptions,
    allowUserInput: webAppUserInputPolicy(processorOptions),
    abortSignal: options.abortSignal,
    graph: component.action.graphId,
    inputs,
    storedValueStore: processorOptions.storedValueStore ?? browserStoredValues!.store,
  });
  const session = new ExecutionSession(processor, {
    recording: isWorkflowRecordingEnabled(),
    recorderOptions: getWorkflowExecutionRecorderOptions(),
    evidence: executionRunEvidenceInput(executionProject, executionIdentity, options.webAppSlug, options.runKind),
    beginEvidence: beginRunEvidence,
  });
  let result: RivetWebAppActionResult | undefined;
  const snapshot = await session.run((outputs) => {
    result = webAppHttpResult(httpAction, outputs, browserStoredValues?.getPatch() ?? {});
  });
  return {
    ...snapshot,
    // Response mapping can fail after the graph succeeded. Keep the graph's
    // status consistent with its evidence while returning the action error.
    errorMessage:
      snapshot.errorMessage ?? (snapshot.failure ? getWorkflowErrorMessage(snapshot.failure.error) : undefined),
    result,
    executionError: snapshot.failure?.error,
    executionIdentity,
  };
}

async function resolveWebAppExecutionProject(
  req: Request,
  requestStartedAt: number,
  res: Response,
  routeKind: WebAppRouteKind,
  requestKind: WebAppRequestKind,
  identity: WebAppIdentity,
  signal?: AbortSignal,
): Promise<ResolvedWebApp | null> {
  if (signal?.aborted) return null;
  const slug = normalizeStoredEndpointName(String(req.params.slug ?? ''));
  if (!slug) {
    throw badRequest('Web app slug is required');
  }

  const resolved = await resolveWebAppForRequest(identity, routeKind, slug, resolveWebAppAccessPolicy, signal);
  if (signal?.aborted) return null;
  if (resolved === 'denied') {
    sendWebAppOAuthRejection(req, res, requestStartedAt, requestKind, identity.session?.email);
    return null;
  }
  if (resolved === 'missing') {
    sendWebAppRejection(req, res, requestKind, () =>
      sendJsonWithDuration(
        res,
        404,
        { error: routeKind === 'published' ? 'Published Rivet web app not found' : 'Latest Rivet web app not found' },
        requestStartedAt,
      ),
    );
    return null;
  }

  return resolved;
}

type PreparedWebAppAction = {
  bodyLimitBytes: number;
  requestStartedAt: number;
  resolved: ResolvedWebApp;
  uiGraph: UiGraph;
};

const preparedWebAppActions = new WeakMap<Request, PreparedWebAppAction>();

function getPreparedWebAppActionBodyLimit(req: Request): number {
  const prepared = preparedWebAppActions.get(req);
  if (!prepared) {
    throw createHttpError(500, 'Web app action authorization was not prepared.');
  }
  return prepared.bodyLimitBytes;
}

async function runWebAppActionPreflight<T>(
  operation: () => Promise<T>,
  controller = new AbortController(),
): Promise<T> {
  if (activeWebAppActionPreflights >= MAX_CONCURRENT_WEB_APP_ACTION_PREFLIGHTS) {
    throw createHttpError(503, 'Web app action preparation is temporarily exhausted.', {
      expose: true,
      code: 'web_app_action_preflight_capacity_exhausted',
      retryAfterSeconds: 1,
      closeConnection: true,
    });
  }

  activeWebAppActionPreflights += 1;
  // The underlying read owns the slot even if the client times out.
  const pending = Promise.resolve()
    .then(operation)
    .finally(() => {
      activeWebAppActionPreflights -= 1;
    });
  return awaitWebAppActionPreflight(pending, controller);
}

function prepareWebAppActionBeforeBody(routeKind: WebAppRouteKind) {
  return asyncHandler(async (req, res, next) => {
    const requestStartedAt = performance.now();
    const identity = authorizeWebAppRequestBeforeResolve(req, res, requestStartedAt, 'action');
    if (!identity) return;

    // Capture the setting before project resolution and reuse it for parsing.
    // An action must not be authorized against one request snapshot and parsed
    // against a later limit if Settings changes while its preflight is running.
    const bodyLimitBytes = readRuntimeLimitSettingsSync().webAppActionRequestLimitBytes;

    const preflightAbortController = new AbortController();
    let responseClosed = false;
    const markResponseClosed = () => {
      responseClosed = true;
      preflightAbortController.abort();
    };
    res.once('close', markResponseClosed);

    try {
      const resolved = await runWebAppActionPreflight(
        () =>
          resolveWebAppExecutionProject(
            req,
            requestStartedAt,
            res,
            routeKind,
            'action',
            identity,
            preflightAbortController.signal,
          ),
        preflightAbortController,
      );
      if (responseClosed || res.destroyed) {
        return;
      }
      if (!resolved) {
        return;
      }

      const uiGraph = resolveWebAppUiGraph(resolved.executionProject);
      if (responseClosed || res.destroyed) {
        return;
      }
      if (!uiGraph) {
        sendRejectedBodyResponse(req, res, () =>
          sendJsonWithDuration(res, 404, { error: 'Rivet web app not found' }, requestStartedAt),
        );
        return;
      }

      preparedWebAppActions.set(req, { bodyLimitBytes, requestStartedAt, resolved, uiGraph });
      const clearPreparedAction = () => preparedWebAppActions.delete(req);
      res.once('finish', clearPreparedAction);
      res.once('close', clearPreparedAction);
      next();
    } catch (error) {
      // Any exception here happens before the action parser has consumed the
      // body. Route-specific denials send their own response above; unexpected
      // preparation failures still need the same non-reusable connection
      // boundary before the application error handler formats them.
      closeResponseConnectionAfterFlush(res, req);
      throw error;
    } finally {
      res.off('close', markResponseClosed);
    }
  });
}

function resolveBrowserUiGraph(resolved: ResolvedWebApp): UiGraph | null {
  const graph = resolveWebAppUiGraph(resolved.executionProject);
  if (!graph || !resolved.publicAccess) return graph;
  // Literal inputs are supplied by the server. The renderer only reads state bindings.
  return {
    ...graph,
    components: graph.components.map((component) => {
      if (component.type !== 'button' || !component.action.inputs) return component;
      const inputs = Object.fromEntries(
        Object.entries(component.action.inputs).filter(([, binding]) => binding.type === 'state'),
      );
      return { ...component, action: { ...component.action, inputs } };
    }),
  };
}

async function handleWebAppPageRequest(
  req: Request,
  res: Response,
  routeKind: WebAppRouteKind,
  format: 'html' | 'json',
): Promise<void> {
  const requestStartedAt = performance.now();
  // A shared cache must not serve a previously public graph after access changes.
  res.set('Cache-Control', 'no-store');

  try {
    const identity = authorizeWebAppRequestBeforeResolve(req, res, requestStartedAt, format);
    if (!identity) return;
    const resolved = await resolveWebAppExecutionProject(req, requestStartedAt, res, routeKind, format, identity);
    if (!resolved) return;

    const uiGraph = resolveBrowserUiGraph(resolved);
    if (format === 'json') {
      sendJsonWithDuration(res, uiGraph ? 200 : 404, uiGraph ?? { error: 'Rivet web app not found' }, requestStartedAt);
      return;
    }
    if (!uiGraph) {
      sendHtmlWithDuration(
        res,
        404,
        '<!doctype html><meta charset="utf-8"><title>Rivet web app</title><body>Rivet web app not found</body>',
        requestStartedAt,
      );
      return;
    }

    const html = renderRivetWebAppHtml(uiGraph, {
      workflowEventDashboardPath: `${getWebAppBasePath(routeKind, resolved.slug)}/dashboard`,
      actionTransport: {
        type: 'websocket',
        socketPath: `${getWebAppBasePath(routeKind, resolved.slug)}/actions/ws`,
      },
      revisionKey: resolved.executionProject.revisionKey,
    });
    const signedIn =
      !!identity.session ||
      (identity.kind === 'trusted' && getWebAppAuthMode() === 'oauth' && readWebAppOAuthSession(req) != null);
    if (resolved.publicAccess && !signedIn) ensurePublicWebAppVisitor(req, res);
    sendHtmlWithDuration(
      res,
      200,
      signedIn ? addWebAppOAuthLogoutLink(html, getWebAppCurrentLogoutPath(req)) : html,
      requestStartedAt,
    );
  } catch (error) {
    sendWorkflowErrorWithDuration(res, error, requestStartedAt, { hideInternalErrors: routeKind === 'published' });
  }
}

async function recheckPreparedWebAppRequest(req: Request, res: Response) {
  const prepared = preparedWebAppActions.get(req);
  if (!prepared) {
    throw createHttpError(500, 'Web app action authorization was not prepared.');
  }
  const requestStartedAt = prepared.requestStartedAt;
  const { resolved } = prepared;
  // An upload can outlive the grant that admitted it. Check again before
  // allocating an execution slot, without reloading the project or body.
  const { identity, slug } = resolved;
  const policy = await runWebAppActionPreflight(() => resolveWebAppAccessPolicy(slug));
  if (res.destroyed) return;
  const permission = runOutsideAppSettingsSnapshot(() => recheckWebAppAccess(req, resolved, policy, 'opening'));
  if (permission === 'revoked') {
    if (identity.kind === 'oauth') sendWebAppOAuthRejection(req, res, requestStartedAt, 'json');
    else
      sendWebAppAuthJsonError(res, requestStartedAt, 401, 'Web app access changed. Reload the app.', 'access_revoked');
    return;
  }
  if (permission === 'policy-revoked') {
    if (identity.kind === 'oauth') {
      sendWebAppOAuthRejection(req, res, requestStartedAt, 'json', identity.session?.email);
    } else {
      sendJsonWithDuration(res, 404, { error: 'Rivet web app not found' }, requestStartedAt);
    }
    return;
  }
  const publicAccess = resolved.publicAccess || permission === 'public';
  return { ...prepared, publicAccess };
}

async function handleDashboardRequest(req: Request, res: Response) {
  res.set('Cache-Control', 'no-store');
  const checked = await recheckPreparedWebAppRequest(req, res);
  if (!checked) return;
  const selection = dashboardSelection(req.body, checked.uiGraph, checked.resolved.executionProject.revisionKey);
  const controller = new AbortController();
  const abort = () => controller.abort();
  res.once('close', abort);
  try {
    const store = getWorkflowEventStore();
    const result = await readDashboard(selection, store, controller.signal, () => {
      if (getWorkflowEventStore() !== store) throw createHttpError(503, 'Workflow event storage changed.');
    });
    if (!res.destroyed) res.json(result);
  } catch (error) {
    // Keep saved filters, database diagnostics and editor-only metadata private.
    if (!res.destroyed) {
      const status = error && typeof error === 'object' && 'status' in error ? error.status : undefined;
      res
        .status(status === 404 || status === 400 || status === 429 ? status : 503)
        .json({ error: 'Dashboard results unavailable.' });
    }
  } finally {
    res.off('close', abort);
  }
}

async function handleWebAppActionRequest(
  req: Request,
  res: Response,
  executionRuntime?: HostedExecutionRuntime,
): Promise<void> {
  const checked = await recheckPreparedWebAppRequest(req, res);
  if (!checked) return;
  const { resolved, uiGraph, requestStartedAt, publicAccess } = checked;
  const { routeKind } = resolved;
  let codeRunnerTelemetry: ManagedCodeRunnerTelemetry | null = null;

  try {
    if (!isJsonObjectRecord(req.body)) {
      throw new RivetWebAppActionHttpError('Invalid action request body.', 400);
    }

    codeRunnerTelemetry = shouldCollectCodeRunnerTelemetry() ? createManagedCodeRunnerTelemetry() : null;

    const permit = routeKind === 'published' ? acquirePublishedExecutionPermit('web-app-action') : null;
    const activeExecution = registerActiveHttpExecution();
    let execution: WebAppActionExecutionSnapshot;
    let reservation: ExecutionReservation | undefined;
    try {
      reservation = executionRuntime?.reserve(routeKind === 'published' ? 'published' : 'control');
      execution = await runRecordedWebAppAction(
        resolved.executionProject,
        uiGraph,
        req,
        codeRunnerTelemetry,
        {
          abortSignal: activeExecution.signal,
          enableRemoteDebugger: routeKind === 'latest',
          webAppSlug: resolved.slug,
          publicAccess,
          runKind: routeKind,
          requestStartedAt,
        },
        reservation,
      );
    } finally {
      reservation?.dispose();
      activeExecution.release();
      permit?.release();
    }
    enqueueExecutionRecording(resolved.executionProject, execution, {
      endpointName: getWebAppBasePath(routeKind, resolved.slug),
      runKind: routeKind,
      executionIdentity: execution.executionIdentity,
    });

    setWorkflowExecutionDebugHeaders(res, resolved.executionProject, execution.durationMs);
    setCodeRunnerTelemetryHeaders(res, codeRunnerTelemetry);
    if (execution.executionError) {
      sendWebAppActionErrorWithDuration(res, execution.executionError, requestStartedAt);
      return;
    }

    if (execution.response) {
      res.set('x-duration-ms', String(execution.response.durationMs));
      res.status(200).type('application/json').send(execution.response.json);
    } else sendJsonWithDuration(res, 200, execution.result, requestStartedAt);
  } catch (error) {
    setCodeRunnerTelemetryHeaders(res, codeRunnerTelemetry);
    sendWebAppActionErrorWithDuration(res, error, requestStartedAt);
  } finally {
    preparedWebAppActions.delete(req);
  }
}

// Source-mode servers have no compiled assets. Keep esbuild out of the built server.
let dashboardClient: Promise<string> | undefined;
async function loadDashboardClient(): Promise<string> {
  if (import.meta.url.endsWith('.ts')) {
    const { buildDashboard } = await import(new URL('../../../scripts/build-dashboard.mjs', import.meta.url).href);
    return buildDashboard();
  }
  return readFile(new URL('../../workflow-events/dashboard-client.js', import.meta.url), 'utf8');
}

function mountWebAppRoutes(router: Router, kind: WebAppRouteKind, runtime?: HostedExecutionRuntime): void {
  router.get(
    '/:slug/app.json',
    asyncHandler(async (req, res) => {
      await handleWebAppPageRequest(req, res, kind, 'json');
    }),
  );
  router.get(
    '/:slug/dashboard.js',
    asyncHandler(async (_req, res) => {
      // Static code only. Data access always goes through the authorized POST below.
      dashboardClient ??= loadDashboardClient().catch((error) => {
        dashboardClient = undefined;
        throw error;
      });
      res
        .type('application/javascript')
        .set('Cache-Control', 'no-cache')
        .send(await dashboardClient);
    }),
  );
  router.post(
    '/:slug/dashboard',
    prepareWebAppActionBeforeBody(kind),
    createJsonBodyParser(() => 8192),
    asyncHandler(handleDashboardRequest),
  );
  router.post(
    '/:slug/actions/run',
    prepareWebAppActionBeforeBody(kind),
    createJsonBodyParser(getPreparedWebAppActionBodyLimit),
    asyncHandler(async (req, res) => {
      await handleWebAppActionRequest(req, res, runtime);
    }),
  );
  router.get(
    '/:slug',
    asyncHandler(async (req, res) => {
      await handleWebAppPageRequest(req, res, kind, 'html');
    }),
  );
}

export function createWebAppRouters(runtime?: HostedExecutionRuntime) {
  const publishedWebAppsRouter = Router(),
    latestWebAppsRouter = Router();
  mountWebAppRoutes(publishedWebAppsRouter, 'published', runtime);
  mountWebAppRoutes(latestWebAppsRouter, 'latest', runtime);
  return { publishedWebAppsRouter, latestWebAppsRouter };
}
