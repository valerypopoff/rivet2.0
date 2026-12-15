import { performance } from 'node:perf_hooks';
import { setImmediate as yieldToIo } from 'node:timers/promises';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { registerActiveHttpExecution } from '../../active-http-executions.js';
import { recordStudioMetrics } from '../../metrics.js';
import type { PublishedExecutionPermit } from '../../published-execution-admission.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { badRequest, createHttpError } from '../../utils/httpError.js';
import { sendRejectedBodyResponse } from '../../middleware/body-admission.js';
import { createJsonBodyParser } from '../../middleware/body-parsers.js';
import { validateBody } from '../../middleware/validate.js';
import { normalizeStoredEndpointName } from './endpoint-names.js';
import { createManagedCodeRunnerTelemetry } from '../../runtime-libraries/managed-code-runner.js';
import { isTrustedClientRequest, isValidSharedKey } from '../../auth.js';
import { getRequestCorrelationId } from '../../request-correlation.js';
import { parseLatestEndpointSegment } from '@valerypopoff/rivet2-core';
import { readWorkflowEndpointAuthSettingsSync } from '../../workflow-endpoint-auth-settings.js';
import { isWorkflowCapacityCapabilityValid } from '../../workflow-capacity-capability.js';
import { getWorkflowExecutionSources, resolvePublishedExecutionTarget } from './execution-storage.js';
import {
  getWorkflowExecutionRecorderOptions,
  getWorkflowRecordingRuntimeConfig,
  isWorkflowRecordingEnabled,
} from './recordings-config.js';
import { releaseEchoId, releaseEchoPath, releaseEchoTarget } from './release-echo.js';
import type { WorkflowRecordingExecutionIdentity } from '@valerypopoff/rivet-studio-server-shared/workflow-recording-types.js';
import { createHostedProcessor, type HostedProcessorInput } from './hosted-processor.js';
import { ExecutionSession, type ExecutionSessionResult } from './execution-session.js';
import { reportRecordingFailure } from './recording-diagnostics.js';
import { workflowResponsePayload } from './workflow-response.js';
import { executionRunEvidenceInput, beginRunEvidence } from './run-evidence.js';
import {
  type WorkflowExecutionContext,
  type WorkflowExecutionProject,
  getWorkflowRequestHeaders,
  getWorkflowErrorMessage,
  getLatestRemoteDebuggerForExecution,
  enqueueExecutionRecording,
  getGraphNameAtExecution,
} from './web-app-execution.js';
import {
  sendJsonWithDuration,
  sendWorkflowErrorWithDuration,
  shouldCollectCodeRunnerTelemetry,
  setWorkflowExecutionDebugHeaders,
  setCodeRunnerTelemetryHeaders,
  acquirePublishedExecutionPermit,
} from './execution-http-support.js';

/** Server composition selects the isolated session. Explicit library/test
 * callers may use the direct session; requests cannot select an implementation. */
export type WorkflowEndpointSessionFactory = (
  input: HostedProcessorInput,
  readOptions: () => ConstructorParameters<typeof ExecutionSession>[1],
) => Promise<
  | Pick<ExecutionSession, 'run'>
  | {
      runEncoded(
        onForeground: (
          response: { json: string | undefined; durationMs: number; graphSettled?: boolean },
          releaseAdmission?: () => void,
        ) => void,
      ): Promise<Awaited<ReturnType<ExecutionSession['run']>>>;
    }
>;

const WORKFLOW_JSON_BODY_LIMIT_BYTES = 100 * 1024 * 1024;

function hasWorkflowRequestBody(req: Request): boolean {
  const transferEncoding = req.get('transfer-encoding');
  if (transferEncoding) {
    return true;
  }

  const contentLength = req.get('content-length');
  if (contentLength != null) {
    const parsedLength = Number.parseInt(contentLength, 10);
    return !Number.isFinite(parsedLength) || parsedLength > 0;
  }

  return false;
}

function getWorkflowRequestInputs(req: Request): Record<string, { type: 'any'; value: unknown }> {
  if (!hasWorkflowRequestBody(req)) {
    return {};
  }

  return {
    input: {
      type: 'any',
      value: req.body,
    },
  };
}

function getBearerToken(req: Request): string | null {
  const authorization = req.get('authorization');
  if (!authorization) {
    return null;
  }

  const match = authorization.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() || null : null;
}

function getWorkflowExecutionContext(req: Request): WorkflowExecutionContext {
  return {
    headers: {
      type: 'any',
      value: getWorkflowRequestHeaders(req),
    },
  };
}

function requirePublishedWorkflowApiKey(req: Request, options?: { capacityEndpointName?: string }): void {
  const isWorkflowKeyRequired = readWorkflowEndpointAuthSettingsSync().requireBearerAuth;
  if (!isWorkflowKeyRequired) {
    return;
  }

  if (isTrustedClientRequest(req)) {
    return;
  }

  const expectedApiKey = process.env.RIVET_KEY?.trim();
  if (!expectedApiKey) {
    throw createHttpError(500, 'Workflow execution key is required but RIVET_KEY is not configured');
  }

  const providedApiKey = getBearerToken(req);
  const capacityCapabilityValid =
    options?.capacityEndpointName !== undefined &&
    isWorkflowCapacityCapabilityValid({
      token: providedApiKey,
      signingKey: expectedApiKey,
      endpointName: options.capacityEndpointName,
    });
  if (!providedApiKey || (providedApiKey !== expectedApiKey && !capacityCapabilityValid)) {
    throw createHttpError(401, 'Unauthorized');
  }
}

function authorizePublishedWorkflowBeforeBody(req: Request, res: Response, next: NextFunction): void {
  try {
    const endpointName = normalizeStoredEndpointName(String(req.params.endpointName ?? ''));
    if (!endpointName) {
      throw badRequest('Endpoint name is required');
    }
    // Only the immutable published route recognizes a short-lived capacity
    // capability. This must happen before JSON parsing, not merely before run.
    requirePublishedWorkflowApiKey(req, { capacityEndpointName: endpointName });
    next();
  } catch (error) {
    sendRejectedBodyResponse(req, res, () => sendWorkflowErrorWithDuration(res, error, performance.now()));
  }
}

function authorizeLatestWorkflowBeforeBody(req: Request, res: Response, next: NextFunction): void {
  try {
    const { endpointName } = getLatestRequestBinding(req);
    if (!endpointName) {
      throw badRequest('Endpoint name is required');
    }
    requirePublishedWorkflowApiKey(req);
    next();
  } catch (error) {
    sendRejectedBodyResponse(req, res, () => sendWorkflowErrorWithDuration(res, error, performance.now()));
  }
}

function createWorkflowEndpointRecordingIdentity(
  executionProject: WorkflowExecutionProject,
  correlationId: string,
): WorkflowRecordingExecutionIdentity {
  const graphId = executionProject.project.metadata.mainGraphId;
  return {
    surface: 'workflow_endpoint',
    graphId,
    graphName: getGraphNameAtExecution(executionProject, graphId),
    revisionKey: executionProject.revisionKey,
    correlationId,
  };
}

async function executeWorkflowEndpoint(
  executionProject: WorkflowExecutionProject,
  requestStartedAt: number,
  req: Request,
  res: Response,
  options: {
    abortSignal?: AbortSignal;
    permit?: PublishedExecutionPermit;
    enableRemoteDebugger?: boolean;
    endpointName: string;
    runKind: 'published' | 'latest';
    debuggerChannel?: string | null;
  },
  createSession?: WorkflowEndpointSessionFactory,
): Promise<(() => void) | undefined> {
  const { project, datasetProvider, projectVirtualPath } = executionProject;
  const remoteDebugger = getLatestRemoteDebuggerForExecution(options);
  const codeRunnerTelemetry = shouldCollectCodeRunnerTelemetry() ? createManagedCodeRunnerTelemetry() : null;
  const executionIdentity = createWorkflowEndpointRecordingIdentity(executionProject, getRequestCorrelationId(req));
  const input: HostedProcessorInput = {
    project,
    datasetProvider,
    frozenReferences: 'frozenReferences' in executionProject ? executionProject.frozenReferences : undefined,
    projectPath: projectVirtualPath,
    earlyOutputs: true,
    ...(createSession
      ? {
          definitionKey: `${projectVirtualPath}\n${executionProject.revisionKey}`,
          executionScope: options.runKind === 'published' ? 'published' : 'control',
          requestStartedNs: process.hrtime.bigint() - BigInt(Math.round((performance.now() - requestStartedAt) * 1e6)),
        }
      : {}),
    abortSignal: options.abortSignal,
    telemetry: codeRunnerTelemetry,
    recording: isWorkflowRecordingEnabled(),
    correlationId: executionIdentity.correlationId!,
    remoteDebugger,
    context: getWorkflowExecutionContext(req),
    inputs: getWorkflowRequestInputs(req),
  };
  const readSessionOptions = (): ConstructorParameters<typeof ExecutionSession>[1] => ({
    recording: isWorkflowRecordingEnabled(),
    recorderOptions: getWorkflowExecutionRecorderOptions(),
    evidence: executionRunEvidenceInput(executionProject, executionIdentity, options.endpointName, options.runKind),
    beginEvidence: beginRunEvidence,
  });
  let session: Awaited<ReturnType<WorkflowEndpointSessionFactory>>;
  if (createSession) session = await createSession(input, readSessionOptions);
  else {
    const processor = await createHostedProcessor(input);
    session = new ExecutionSession(processor, readSessionOptions());
  }
  const executionStartedAt = performance.now();
  let terminalReply: (() => void) | undefined;
  const publish = (graphSettled: boolean | undefined, send: () => void, releaseAdmission?: () => void) => {
    setWorkflowExecutionDebugHeaders(res, executionProject, performance.now() - executionStartedAt);
    setCodeRunnerTelemetryHeaders(res, codeRunnerTelemetry);
    if (graphSettled && options.permit?.enforced) {
      // A replacement can arrive as soon as the client sees the reply. The
      // hosted worker retains the capture and stays busy until settlement.
      if (!releaseAdmission) {
        terminalReply = send;
        return;
      }
      releaseAdmission();
      options.permit.release();
    }
    send();
  };
  let snapshot: ExecutionSessionResult;
  try {
    snapshot =
      'runEncoded' in session
        ? await session.runEncoded((response, releaseAdmission) => {
            publish(
              response.graphSettled,
              () => {
                if (res.destroyed || res.writableEnded) return;
                res.set('x-duration-ms', String(response.durationMs));
                res.status(200).type('application/json').send(response.json);
              },
              releaseAdmission,
            );
          })
        : await session.run((outputs, graphSettled) => {
            const responsePayload = workflowResponsePayload(outputs);
            publish(graphSettled, () => {
              if (!res.destroyed && !res.writableEnded)
                sendJsonWithDuration(res, 200, responsePayload, requestStartedAt);
            });
          });
  } catch (error) {
    if (!terminalReply && !res.headersSent && !res.writableEnded) throw error;
    // The foreground result is already committed, even if its send is
    // deferred until the execution worker and permit have both been released.
    recordStudioMetrics((metrics) => metrics.recordWorkflowRecordingPersistenceFailure());
    reportRecordingFailure(error, { correlationId: executionIdentity.correlationId, phase: 'cleanup' });
    return terminalReply;
  }
  const failure = snapshot.failure;
  const executionDurationMs = snapshot.durationMs;
  // Let early responses progress before inspecting the settled capture.
  const hasCapture = snapshot.encodedRecording || (snapshot.recorder && !snapshot.recorder.captureDiscarded);
  if (hasCapture && res.writableEnded && !res.destroyed) await yieldToIo();
  enqueueExecutionRecording(executionProject, snapshot, {
    endpointName: options.endpointName,
    runKind: options.runKind,
    executionIdentity,
  });
  if (failure) {
    if (terminalReply || res.headersSent || res.writableEnded || res.destroyed) {
      console.error('Workflow execution failed after foreground output or disconnect:', {
        correlationId: executionIdentity.correlationId,
        endpointName: options.endpointName,
        runKind: options.runKind,
        error: getWorkflowErrorMessage(failure.error),
      });
      return terminalReply;
    }
    setWorkflowExecutionDebugHeaders(res, executionProject, executionDurationMs);
    setCodeRunnerTelemetryHeaders(res, codeRunnerTelemetry);
    throw failure.error;
  }
  return terminalReply;
}

async function handlePublishedWorkflowRequest(
  req: Request,
  res: Response,
  route: 'public' | 'internal' | 'release-echo',
  createSession?: WorkflowEndpointSessionFactory,
): Promise<void> {
  const requestStartedAt = performance.now();

  try {
    const internal = route === 'internal';
    const endpointName =
      route === 'release-echo' ? releaseEchoId : normalizeStoredEndpointName(String(req.params.endpointName ?? ''));
    if (!endpointName) {
      throw badRequest('Endpoint name is required');
    }
    // Public access must reflect the committed policy even before another replica
    // receives its asynchronous cache invalidation notification.
    const target =
      route === 'release-echo'
        ? releaseEchoTarget
        : await resolvePublishedExecutionTarget(endpointName, !internal, res);
    if (!internal && res.destroyed) return;
    if (!target || (!internal && target.endpointAccess === 'internal')) {
      sendJsonWithDuration(res, 404, { error: 'Published workflow not found' }, requestStartedAt);
      return;
    }

    const permit = acquirePublishedExecutionPermit('workflow-endpoint');
    let terminalReply: (() => void) | undefined;
    try {
      const activeExecution = registerActiveHttpExecution();
      try {
        const executionProject = await target.load();
        // Loading can retry after a publication/access change. Never execute a
        // target that disappeared or became private during preparation.
        if (!executionProject || (!internal && executionProject.endpointAccess === 'internal')) {
          sendJsonWithDuration(res, 404, { error: 'Published workflow not found' }, requestStartedAt);
          return;
        }
        activeExecution.signal.throwIfAborted();
        terminalReply = await executeWorkflowEndpoint(
          executionProject,
          requestStartedAt,
          req,
          res,
          {
            abortSignal: activeExecution.signal,
            permit,
            enableRemoteDebugger: false,
            endpointName,
            runKind: 'published',
          },
          createSession,
        );
      } finally {
        activeExecution.release();
      }
    } finally {
      permit.release();
    }
    terminalReply?.();
  } catch (error) {
    if (!res.destroyed) sendWorkflowErrorWithDuration(res, error, requestStartedAt);
  }
}

async function handleLatestWorkflowRequest(
  req: Request,
  res: Response,
  internalRoute: boolean,
  createSession?: WorkflowEndpointSessionFactory,
): Promise<void> {
  const requestStartedAt = performance.now();

  try {
    const { endpointName, channel } = getLatestRequestBinding(req);
    if (!endpointName) {
      throw badRequest('Endpoint name is required');
    }

    const sources = await getWorkflowExecutionSources();
    const executionProject = await sources.loadLatestExecutionProject(endpointName, !internalRoute);
    if (!executionProject || (!internalRoute && executionProject.endpointAccess === 'internal')) {
      sendJsonWithDuration(res, 404, { error: 'Latest workflow not found' }, requestStartedAt);
      return;
    }

    const activeExecution = registerActiveHttpExecution();
    try {
      await executeWorkflowEndpoint(
        executionProject,
        requestStartedAt,
        req,
        res,
        {
          abortSignal: activeExecution.signal,
          enableRemoteDebugger: true,
          debuggerChannel: channel,
          endpointName,
          runKind: 'latest',
        },
        createSession,
      );
    } finally {
      activeExecution.release();
    }
  } catch (error) {
    sendWorkflowErrorWithDuration(res, error, requestStartedAt);
  }
}

const latestRequestBindings = new WeakMap<Request, ReturnType<typeof parseLatestEndpointSegment>>();

function getLatestRequestBinding(req: Request) {
  const existing = latestRequestBindings.get(req);
  if (existing) return existing;
  try {
    const binding = Object.freeze(parseLatestEndpointSegment(String(req.params.endpointName ?? '')));
    latestRequestBindings.set(req, binding);
    return binding;
  } catch {
    throw badRequest('Invalid latest endpoint or debugger channel');
  }
}

export function createWorkflowExecutionRouters(createSession?: WorkflowEndpointSessionFactory) {
  const publishedWorkflowsRouter = Router();
  const internalPublishedWorkflowsRouter = Router();
  const latestWorkflowsRouter = Router();
  const internalLatestWorkflowsRouter = Router();
  publishedWorkflowsRouter.post(
    releaseEchoPath,
    (req, res, next) => {
      // Neither an open endpoint policy nor a trusted network authorizes an operator probe.
      if (!isValidSharedKey(getBearerToken(req))) {
        sendRejectedBodyResponse(req, res, () => res.status(401).json({ error: 'Unauthorized' }));
        return;
      }
      next();
    },
    createJsonBodyParser(() => 128),
    validateBody(z.strictObject({ input: z.templateLiteral(['smoke-', z.uuidv4()]) })),
    asyncHandler(async (req, res) => {
      const recording = getWorkflowRecordingRuntimeConfig();
      // Under a global byte cap even a tiny new recording could evict another workflow's history.
      if (!recording.enabled || recording.maxTotalBytes > 0) {
        throw createHttpError(409, 'Release echo requires recording without a global byte cap');
      }
      await handlePublishedWorkflowRequest(req, res, 'release-echo', createSession);
    }),
  );
  publishedWorkflowsRouter.post(
    '/:endpointName',
    authorizePublishedWorkflowBeforeBody,
    createJsonBodyParser(() => WORKFLOW_JSON_BODY_LIMIT_BYTES),
    asyncHandler(async (req, res) => handlePublishedWorkflowRequest(req, res, 'public', createSession)),
  );
  internalPublishedWorkflowsRouter.post(
    '/:endpointName',
    createJsonBodyParser(() => WORKFLOW_JSON_BODY_LIMIT_BYTES),
    asyncHandler(async (req, res) => handlePublishedWorkflowRequest(req, res, 'internal', createSession)),
  );
  latestWorkflowsRouter.post(
    '/:endpointName',
    authorizeLatestWorkflowBeforeBody,
    createJsonBodyParser(() => WORKFLOW_JSON_BODY_LIMIT_BYTES),
    asyncHandler(async (req, res) => handleLatestWorkflowRequest(req, res, false, createSession)),
  );
  internalLatestWorkflowsRouter.post(
    '/:endpointName',
    createJsonBodyParser(() => WORKFLOW_JSON_BODY_LIMIT_BYTES),
    asyncHandler(async (req, res) => handleLatestWorkflowRequest(req, res, true, createSession)),
  );
  return {
    publishedWorkflowsRouter,
    internalPublishedWorkflowsRouter,
    latestWorkflowsRouter,
    internalLatestWorkflowsRouter,
  };
}
