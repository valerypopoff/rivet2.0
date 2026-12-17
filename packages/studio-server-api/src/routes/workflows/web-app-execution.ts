import type {
  ExecutionRecorder,
  RivetWebAppProcessorOptions,
  UiGraph,
  UiGraphActionComponent,
} from '@valerypopoff/rivet2-node';
import type { IncomingMessage } from 'node:http';

import type { RunEvidenceHandle } from '@valerypopoff/rivet-studio-server-shared/workflow-run-evidence.js';
import { getWorkflowRecordingCreatedAt } from '../../../../studio-server-shared/workflow-recording-time.js';
import type {
  WorkflowRecordingExecutionIdentity,
  WorkflowRunCost,
} from '../../../../studio-server-shared/workflow-recording-types.js';
import { isTrustedClientRequest, isTrustedProxyRequest } from '../../auth.js';
import {
  isLatestWorkflowRemoteDebuggerEnabled,
  maybeGetLatestWorkflowRemoteDebugger,
} from '../../latestWorkflowRemoteDebugger.js';
import { trackLLMProfileHealthRecordingOutcome } from '../../llm-profile-health/recording-outcomes.js';
import { recordStudioMetrics } from '../../metrics.js';
import { getRequestCorrelationId, RIVET_CORRELATION_HEADER } from '../../request-correlation.js';
import { type ManagedCodeRunnerTelemetry } from '../../runtime-libraries/managed-code-runner.js';
import { isServerUiAuthRequestAllowed } from '../../server-ui-auth.js';
import { createHttpError } from '../../utils/httpError.js';
import {
  getPublicWebAppVisitorOwnerKey,
  getWebAppAuthMode,
  getWebAppOAuthSessionOwnerKey,
  readWebAppOAuthSession,
  resolveWebAppOAuthAccess,
} from '../../web-app-oauth.js';
import { getLatestWebAppsBasePath, getPublishedWebAppsBasePath } from '../../workflowEndpointPaths.js';
import { normalizeStoredEndpointName } from './endpoint-names.js';
import { getExecutionErrorMessage, getExecutionOutputStatus } from './execution-session.js';
import { createServingRuntimeOptions } from './hosted-processor.js';
import { reportRecordingFailure, type RecordingDiagnosticContext } from './recording-diagnostics.js';
import { deferEvidenceWork } from './recording-evidence-work.js';
import { EncodedRecordingCapture, isRecordingMemoryCapacityError, recordingMemory } from './recording-memory.js';
import { enqueueWorkflowExecutionRecordingPersistence } from './recording-persistence.js';
import { isWorkflowRecordingEnabled, shouldSnapshotWorkflowRecordingDatasets } from './recordings-config.js';
import { unavailableRunEvidence } from './run-evidence.js';
import { getLLMProfileHealthStore } from './storage-backend.js';
import { persistWorkflowExecutionRecording } from './recording-storage.js';
import { getWorkflowExecutionSources, resolveWebAppAccessPolicy } from './execution-storage.js';
import {
  type WorkflowExecutionDefinition,
  type WorkflowWebAppAccessPolicy as WebAppAccessPolicy,
} from './data-backend.js';
// Shared execution preparation and policy; importing this module registers no HTTP routes.

const WEB_APP_ACTION_PREFLIGHT_TIMEOUT_MS = 15_000;

type WorkflowRequestHeadersContext = Record<string, string>;
export type WorkflowExecutionContext = {
  headers: {
    type: 'any';
    value: WorkflowRequestHeadersContext;
  };
};

export type WorkflowExecutionProject = WorkflowExecutionDefinition;

const WORKFLOW_CONTEXT_HEADER_NAME_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const UNSAFE_WORKFLOW_CONTEXT_HEADER_NAMES = new Set(['__proto__', 'constructor', 'prototype']);
const SENSITIVE_WORKFLOW_CONTEXT_HEADER_NAMES = new Set([
  'authorization',
  'cookie',
  'proxy-authorization',
  'x-forwarded-authorization',
  'x-rivet-proxy-auth',
  'x-rivet-token-free-host',
  'x-rivet-client-ip',
]);

export function isJsonObjectRecord(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeWorkflowContextHeaderName(name: string): string | null {
  const normalizedName = name.trim().toLowerCase();
  if (!normalizedName || UNSAFE_WORKFLOW_CONTEXT_HEADER_NAMES.has(normalizedName)) {
    return null;
  }

  return WORKFLOW_CONTEXT_HEADER_NAME_PATTERN.test(normalizedName) ? normalizedName : null;
}

function normalizeWorkflowContextHeaderValue(value: unknown): string | null {
  if (typeof value === 'string') {
    return value;
  }

  if (Array.isArray(value)) {
    return value.length > 0 && value.every((item) => typeof item === 'string') ? value.join(', ') : null;
  }

  return null;
}

export function normalizeWorkflowRequestHeadersForContext(
  rawHeaders: Record<string, unknown> | null | undefined,
  options?: { excludeHeaderNames?: ReadonlySet<string> },
): WorkflowRequestHeadersContext {
  const headers: WorkflowRequestHeadersContext = {};
  if (!isJsonObjectRecord(rawHeaders)) {
    return headers;
  }

  for (const [rawName, rawValue] of Object.entries(rawHeaders)) {
    const name = normalizeWorkflowContextHeaderName(rawName);
    if (!name) {
      continue;
    }

    if (options?.excludeHeaderNames?.has(name)) {
      continue;
    }

    const value = normalizeWorkflowContextHeaderValue(rawValue);
    if (value == null) {
      continue;
    }

    headers[name] = value;
  }

  return headers;
}

export function getWorkflowRequestHeaders(req: IncomingMessage): WorkflowRequestHeadersContext {
  const headers = normalizeWorkflowRequestHeadersForContext(req.headers, {
    excludeHeaderNames: SENSITIVE_WORKFLOW_CONTEXT_HEADER_NAMES,
  });
  // This ID is generated by Rivet or forwarded only by its authenticated proxy.
  headers[RIVET_CORRELATION_HEADER] = getRequestCorrelationId(req);
  return headers;
}

export const getWorkflowRecordingStatusFromOutputs = getExecutionOutputStatus;

export const getWorkflowErrorMessage = getExecutionErrorMessage;

function getWebAppWorkflowExecutionContext(req: IncomingMessage): WorkflowExecutionContext {
  return {
    headers: {
      type: 'any',
      value: getWorkflowRequestHeaders(req),
    },
  };
}

function getIncomingHeader(req: IncomingMessage, name: string): string {
  const value = req.headers[name.toLowerCase()];
  return Array.isArray(value) ? value[0] ?? '' : value ?? '';
}

function getWebAppSocketRequestOrigin(req: IncomingMessage): string | null {
  const trustedProxy = isTrustedProxyRequest(req);
  const protocol = trustedProxy
    ? getIncomingHeader(req, 'x-forwarded-proto').split(',')[0]?.trim().toLowerCase()
    : (req.socket as { encrypted?: boolean }).encrypted
      ? 'https'
      : 'http';
  const host = trustedProxy
    ? getIncomingHeader(req, 'x-forwarded-host').split(',')[0]?.trim() || getIncomingHeader(req, 'host')
    : getIncomingHeader(req, 'host');
  if (!protocol || !host) return null;
  try {
    return new URL(`${protocol}://${host}`).origin;
  } catch {
    return null;
  }
}

function isWebAppSocketOriginAllowed(req: IncomingMessage): boolean {
  const requestOrigin = getWebAppSocketRequestOrigin(req);
  const origin = getIncomingHeader(req, 'origin').trim();
  if (!requestOrigin || !origin) return false;
  try {
    return new URL(origin).origin === requestOrigin;
  } catch {
    return false;
  }
}

function encodeUrlPathSegment(value: string): string {
  return encodeURIComponent(value).replace(/%2F/gi, '%252F');
}

export type WebAppRouteKind = 'published' | 'latest';

export function matchesWebAppBinding(
  policy: WebAppAccessPolicy | null,
  project: Pick<WorkflowExecutionProject, 'projectVirtualPath' | 'revisionKey' | 'webAppUiGraphId' | 'webAppBindingId'>,
  target: WebAppRouteKind | 'pinned',
): policy is WebAppAccessPolicy {
  // Republishing keeps the app ID. A new public grant must never expose a
  // previous cached revision. Already-open sockets keep their pinned graph.
  return (
    policy != null &&
    (target !== 'published' || policy.publishedRevisionKey === project.revisionKey) &&
    policy.projectVirtualPath === project.projectVirtualPath &&
    policy.uiGraphId === project.webAppUiGraphId &&
    policy.bindingId === project.webAppBindingId
  );
}

export function getWebAppBasePath(routeKind: WebAppRouteKind, slug: string): string {
  const basePath = routeKind === 'published' ? getPublishedWebAppsBasePath() : getLatestWebAppsBasePath();

  return `${basePath}/${encodeUrlPathSegment(slug)}`;
}

export function getLatestRemoteDebuggerForExecution(options?: {
  enableRemoteDebugger?: boolean;
  debuggerChannel?: string | null;
}) {
  return options?.enableRemoteDebugger && isLatestWorkflowRemoteDebuggerEnabled()
    ? maybeGetLatestWorkflowRemoteDebugger(options.debuggerChannel ?? null)
    : undefined;
}

export function resolveWebAppUiGraph(executionProject: WorkflowExecutionProject): UiGraph | null {
  const uiGraphId = executionProject.webAppUiGraphId;

  return uiGraphId
    ? executionProject.project.uiGraphs?.[uiGraphId as keyof typeof executionProject.project.uiGraphs] ?? null
    : null;
}

export type WorkflowExecutionRecordingSnapshot = {
  evidenceHandle?: RunEvidenceHandle;
  evidenceCompletion?: Promise<void>;
  createdAt?: string;
  recorder: ExecutionRecorder | null;
  encodedRecording?: EncodedRecordingCapture;
  status: 'succeeded' | 'failed' | 'suspicious';
  durationMs: number;
  cost?: WorkflowRunCost;
  errorMessage?: string;
};
type RecordingEvidenceAvailability = 'available' | 'disabled' | 'queue-dropped' | 'persistence-failed';

function reportLLMProfileHealthRecordingOutcome(
  executionIdentity: WorkflowRecordingExecutionIdentity | undefined,
  availability: RecordingEvidenceAvailability,
  recordingId?: string,
): Promise<void> {
  const correlationId = executionIdentity?.correlationId;
  if (!correlationId) return Promise.resolve();
  return trackLLMProfileHealthRecordingOutcome(async () => {
    const store = await getLLMProfileHealthStore();
    await store.recordRecordingOutcome({ correlationId, availability, recordingId });
  }).catch((error) => reportRecordingFailure(error, { correlationId, phase: 'notification' }));
}

export function awaitWebAppActionPreflight<T>(
  operation: Promise<T>,
  abortController: AbortController,
  timeoutMs = WEB_APP_ACTION_PREFLIGHT_TIMEOUT_MS,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      abortController.abort();
      reject(
        createHttpError(503, 'Web app action preparation timed out.', {
          expose: true,
          code: 'web_app_action_preflight_timeout',
          retryAfterSeconds: 1,
          closeConnection: true,
        }),
      );
    }, timeoutMs);
    timeout.unref();

    void operation.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        resolve(value);
      },
      (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        reject(error);
      },
    );
  });
}

export type WebAppSocketExecutionResolution =
  | {
      executionProject: WorkflowExecutionProject;
      ownerScope: string;
      /** Fast request/session check used before every incoming socket frame. */
      isAuthorized(): boolean;
      /** Shared lookup key; unlike credentials, the app policy is user-independent. */
      accessPolicyLookupKey: string;
      /** Targeted local mutation/managed LISTEN invalidation key. */
      accessPolicyInvalidationKey: string;
      /** Reads only the current app binding and access list, never project contents. */
      readCurrentAccessPolicy(): Promise<WebAppAccessPolicy | null>;
      /** Combines the opening identity with a freshly read app policy. */
      evaluateCurrentAccessPolicy(policy: WebAppAccessPolicy | null, opening: boolean): WebAppSocketAuthorizationStatus;
      uiGraph: UiGraph;
    }
  | {
      code: string;
      message: string;
      statusCode: number;
    };

/**
 * `revoked` means the credentials that opened the socket are no longer valid.
 * `policy-revoked` means those credentials remain valid, but the current web
 * app binding or its allowlist no longer permits this app. The distinction lets
 * an already accepted action finish using its existing browser-storage RPC
 * channel while preventing every new operation immediately.
 */
export type WebAppSocketAuthorizationStatus = 'authorized' | 'revoked' | 'policy-revoked' | 'unavailable';

/**
 * WebSocket upgrades cannot use the HTML redirect/prompt flow. They share the
 * normal web-app policy, but require a strict Origin header before accepting a
 * browser socket.
 */
export async function resolveWebAppSocketExecution(
  req: IncomingMessage,
  routeKind: WebAppRouteKind,
  rawSlug: string,
  readOpeningPolicy: typeof resolveWebAppAccessPolicy,
): Promise<WebAppSocketExecutionResolution> {
  if (!isWebAppSocketOriginAllowed(req)) {
    return { statusCode: 403, code: 'origin_forbidden', message: 'Cross-origin web app request denied' };
  }

  const mode = getWebAppAuthMode();
  const trustedClient = isTrustedClientRequest(req);
  if (!trustedClient && mode === 'ui-gate' && !isServerUiAuthRequestAllowed(req)) {
    return { statusCode: 401, code: 'ui_gate_required', message: 'Rivet access key required' };
  }

  const slug = normalizeStoredEndpointName(rawSlug);
  if (!slug) {
    return { statusCode: 400, code: 'invalid_slug', message: 'Web app slug is required' };
  }

  const oauthSession = !trustedClient && mode === 'oauth' ? readWebAppOAuthSession(req) : null;
  const anonymous = !trustedClient && mode === 'oauth' && !oauthSession;
  // Don't load a private project for an anonymous visitor. The upgrade and
  // subsequent commands still check the current binding and access policy.
  if (anonymous) {
    let policy: WebAppAccessPolicy | null;
    try {
      policy = routeKind === 'published' ? await readOpeningPolicy(slug) : null;
    } catch {
      return { statusCode: 503, code: 'policy_unavailable', message: 'Service Unavailable' };
    }
    if (!resolveWebAppOAuthAccess(routeKind, null, policy?.allowedEmails)) {
      return { statusCode: 401, code: 'oauth_required', message: 'OAuth login required' };
    }
  }

  const executionProject = await resolveWebAppExecutionDefinition(routeKind, slug);
  if (!executionProject) {
    return {
      statusCode: 404,
      code: 'not_found',
      message: routeKind === 'published' ? 'Published Rivet web app not found' : 'Latest Rivet web app not found',
    };
  }

  const uiGraph = resolveWebAppUiGraph(executionProject);
  if (!uiGraph) {
    return { statusCode: 404, code: 'not_found', message: 'Rivet web app not found' };
  }

  let principal: string = trustedClient ? 'trusted-client' : mode;
  if (anonymous) principal = `public:${getPublicWebAppVisitorOwnerKey(req)}`;
  if (oauthSession) {
    try {
      principal = `oauth:${getWebAppOAuthSessionOwnerKey(oauthSession)}`;
    } catch {
      return { statusCode: 401, code: 'oauth_required', message: 'OAuth login required' };
    }
  }

  const isBaseAuthorized = () => {
    // Keep the identity scope fixed for the life of this socket. A client that
    // later appears trusted must reconnect rather than acquiring a new scope.
    if (isTrustedClientRequest(req) !== trustedClient) return false;
    if (trustedClient) return true;
    const currentMode = getWebAppAuthMode();
    if (currentMode !== mode) return false;
    if (mode === 'ui-gate') return isServerUiAuthRequestAllowed(req);
    if (mode === 'oauth') return anonymous || readWebAppOAuthSession(req) != null;
    return true;
  };

  const readCurrentAccessPolicy = () => resolveWebAppAccessPolicy(slug);
  const evaluateCurrentAccessPolicy = (
    policy: WebAppAccessPolicy | null,
    opening: boolean,
  ): WebAppSocketAuthorizationStatus => {
    if (!isBaseAuthorized()) return 'revoked';
    if (!matchesWebAppBinding(policy, executionProject, opening ? routeKind : 'pinned')) return 'policy-revoked';
    if (trustedClient || mode !== 'oauth') return 'authorized';
    return resolveWebAppOAuthAccess(routeKind, oauthSession, policy.allowedEmails)
      ? 'authorized'
      : 'policy-revoked';
  };
  const accessPolicyInvalidationKey =
    executionProject.webAppPolicyInvalidationKey ?? `web-app:${routeKind}:${executionProject.projectVirtualPath}`;

  return {
    executionProject,
    uiGraph,
    isAuthorized: isBaseAuthorized,
    accessPolicyLookupKey: `${accessPolicyInvalidationKey}\0${slug}`,
    accessPolicyInvalidationKey,
    readCurrentAccessPolicy,
    evaluateCurrentAccessPolicy,
    ownerScope: [principal, routeKind, slug, executionProject.revisionKey].join(':'),
  };
}

/** Definition lookup is shared; HTTP redirects and socket identity lifetimes are not. */
export async function resolveWebAppExecutionDefinition(
  routeKind: WebAppRouteKind,
  slug: string,
): Promise<WorkflowExecutionProject | null> {
  const execution = await getWorkflowExecutionSources();
  return routeKind === 'published'
    ? execution.loadPublishedWebAppExecutionProject(slug)
    : execution.loadLatestWebAppExecutionProject(slug);
}

export function createWebAppSocketFetchRequest(req: IncomingMessage): globalThis.Request {
  const origin = getWebAppSocketRequestOrigin(req) ?? 'http://rivet.local';
  const headers = getWorkflowRequestHeaders(req);
  return new globalThis.Request(new URL(req.url || '/', origin), { headers });
}

export async function createWebAppProcessorOptions(
  executionProject: WorkflowExecutionProject,
  req: IncomingMessage,
  codeRunnerTelemetry: ManagedCodeRunnerTelemetry | null,
  options?: {
    abortSignal?: AbortSignal;
    enableRemoteDebugger?: boolean;
    llmProfileHealthExecutionCorrelationId?: string;
  },
): Promise<RivetWebAppProcessorOptions> {
  const runtime = await createServingRuntimeOptions({
    workflowEventSource: 'web-app-action',
    abortSignal: options?.abortSignal,
    datasetProvider: executionProject.datasetProvider,
    projectPath: executionProject.projectVirtualPath,
    definitionKey: executionProject.revisionKey,
    telemetry: codeRunnerTelemetry,
    correlationId: options?.llmProfileHealthExecutionCorrelationId,
    remoteDebugger: getLatestRemoteDebuggerForExecution(options),
    recording: isWorkflowRecordingEnabled(),
  });
  return { ...runtime, context: getWebAppWorkflowExecutionContext(req) };
}

type ExecutionRecordingOptions = {
  endpointName: string;
  runKind: 'published' | 'latest';
  executionIdentity?: WorkflowRecordingExecutionIdentity;
};

export function enqueueExecutionRecording(
  executionProject: WorkflowExecutionProject,
  recording: WorkflowExecutionRecordingSnapshot,
  options: ExecutionRecordingOptions,
): void {
  const recorder = recording.encodedRecording ?? recording.recorder;
  const { evidenceHandle, evidenceCompletion } = recording;
  if (!recorder) {
    // The session owns the reason when the worker never delivered a capture.
    void reportLLMProfileHealthRecordingOutcome(
      options.executionIdentity,
      evidenceHandle ? 'persistence-failed' : 'disabled',
    );
    return;
  }

  const correlationId = options.executionIdentity?.correlationId;
  let reason: 'capacity' | 'capture_incomplete' = 'capacity';
  let availability: RecordingEvidenceAvailability = 'persistence-failed';
  try {
    if (recordingMemory.retain(recorder, [executionProject.project, executionProject.attachedData])) {
      if (submitExecutionRecording(executionProject, recording, recorder, options)) return;
      availability = 'queue-dropped';
    } else {
      recordStudioMetrics((metrics) => metrics.recordWorkflowRecordingPersistenceDrop());
    }
  } catch (error) {
    reason = 'capture_incomplete';
    recordStudioMetrics((metrics) => metrics.recordWorkflowRecordingPersistenceFailure());
    reportRecordingFailure(error, { correlationId, phase: 'admission' });
  }

  // No transfer took place. Reclaim the charge now, even if storage is down.
  try {
    recordingMemory.discard(recorder);
  } catch (error) {
    reportRecordingFailure(error, { correlationId, phase: 'cleanup' });
  }
  if (evidenceHandle) {
    void deferEvidenceWork(
      async () => {
        await evidenceCompletion?.catch((error) =>
          reportRecordingFailure(error, { correlationId, phase: 'persistence' }),
        );
        await unavailableRunEvidence(evidenceHandle, reason);
      },
      { after: evidenceCompletion },
    );
  } else if (reason === 'capacity') {
    // No evidence row can identify this loss. The queue warning is sampled
    // and deployments can disable the metrics registry.
    reportRecordingFailure(undefined, { correlationId, phase: 'admission' });
  }
  void reportLLMProfileHealthRecordingOutcome(options.executionIdentity, availability);
}

function submitExecutionRecording(
  executionProject: WorkflowExecutionProject,
  recording: WorkflowExecutionRecordingSnapshot,
  recorder: ExecutionRecorder | EncodedRecordingCapture,
  options: ExecutionRecordingOptions,
): boolean {
  const { project, attachedData, datasetProvider, projectVirtualPath } = executionProject;
  // Do not retain the caller's larger session result (outputs/failure/processor).
  const { evidenceHandle, evidenceCompletion, status, durationMs, cost, errorMessage } = recording;
  const createdAt =
    recording.createdAt ??
    (recorder instanceof EncodedRecordingCapture ? recorder.createdAt : getWorkflowRecordingCreatedAt(recorder.events));
  const diagnostic: RecordingDiagnosticContext = {
    projectId: project.metadata.id,
    graphId: options.executionIdentity?.graphId,
    correlationId: options.executionIdentity?.correlationId,
    surface: options.executionIdentity?.surface,
    runKind: options.runKind,
    phase: 'serialization',
  };
  return enqueueWorkflowExecutionRecordingPersistence(
    async () => {
      let captureReason: 'capture_incomplete' | 'serialization_failed' = 'capture_incomplete';
      try {
        await evidenceCompletion;
        const executedDatasets = shouldSnapshotWorkflowRecordingDatasets()
          ? await datasetProvider.exportDatasetsForProject(project.metadata.id).catch((error) => {
              if (evidenceHandle) throw error;
              reportRecordingFailure(error, diagnostic);
              return [];
            })
          : [];
        captureReason = 'serialization_failed';
        const recordingSerialized = recordingMemory.serialize(recorder, [project, attachedData, executedDatasets]);
        diagnostic.phase = 'persistence';
        const recordingId = await persistWorkflowExecutionRecording(
          {
            evidenceHandle,
            createdAt,
            sourceProject: project,
            sourceProjectPath: projectVirtualPath,
            executedProject: project,
            executedAttachedData: attachedData,
            executedDatasets,
            endpointName: options.endpointName,
            recordingSerialized,
            runKind: options.runKind,
            status,
            durationMs,
            cost,
            errorMessage,
            executionIdentity: options.executionIdentity,
            // Durable publication owns availability notification and its recovery.
            onPersisted: evidenceHandle
              ? undefined
              : (recordingId) =>
                  reportLLMProfileHealthRecordingOutcome(options.executionIdentity, 'available', recordingId),
          },
          recorder,
        );
        if (recordingId == null) {
          await reportLLMProfileHealthRecordingOutcome(options.executionIdentity, 'disabled');
        }
      } catch (error) {
        await unavailableRunEvidence(
          evidenceHandle,
          isRecordingMemoryCapacityError(error)
            ? 'capacity'
            : diagnostic.phase === 'serialization'
              ? captureReason
              : 'persistence_failed',
        );
        await reportLLMProfileHealthRecordingOutcome(options.executionIdentity, 'persistence-failed');
        throw error;
      }
    },
    diagnostic,
    recordingMemory.retainedBytes(recorder),
    {
      deferredCapture: 'root',
      publishedEndpoint: options.runKind === 'published' && options.executionIdentity?.surface === 'workflow_endpoint',
      acceptedEvidence: !!evidenceHandle,
      finalize: () => recordingMemory.discard(recorder),
    },
  );
}

export function enqueueWebAppActionRecording(
  executionProject: WorkflowExecutionProject,
  recorder: ExecutionRecorder | EncodedRecordingCapture | null,
  durationMs: number,
  status: 'succeeded' | 'failed' | 'suspicious',
  errorMessage: string | undefined,
  options: {
    endpointName: string;
    runKind: 'published' | 'latest';
    executionIdentity?: WorkflowRecordingExecutionIdentity;
    cost?: WorkflowRunCost;
    evidenceHandle?: RunEvidenceHandle;
    evidenceCompletion?: Promise<void>;
  },
): void {
  enqueueExecutionRecording(
    executionProject,
    {
      recorder: recorder instanceof EncodedRecordingCapture ? null : recorder,
      ...(recorder instanceof EncodedRecordingCapture ? { encodedRecording: recorder } : {}),
      durationMs,
      status,
      errorMessage,
      cost: options.cost,
      evidenceHandle: options.evidenceHandle,
      evidenceCompletion: options.evidenceCompletion,
    },
    options,
  );
}

export function getGraphNameAtExecution(
  executionProject: WorkflowExecutionProject,
  graphId: string | undefined,
): string | undefined {
  return graphId
    ? executionProject.project.graphs[graphId as keyof typeof executionProject.project.graphs]?.metadata?.name
    : undefined;
}

export function createWebAppActionRecordingIdentity(
  executionProject: WorkflowExecutionProject,
  uiGraph: UiGraph,
  component: UiGraphActionComponent,
  webAppSlug: string,
  correlationId: string,
): WorkflowRecordingExecutionIdentity {
  const graphId = component.action.graphId;
  return {
    surface: 'web_app_action',
    graphId,
    graphName: getGraphNameAtExecution(executionProject, graphId),
    revisionKey: executionProject.revisionKey,
    uiGraphId: uiGraph.id,
    uiGraphName: uiGraph.name,
    webAppSlug,
    componentId: component.id,
    componentType: component.type,
    componentLabel: component.type === 'button' ? component.label : 'Chat',
    correlationId,
  };
}
