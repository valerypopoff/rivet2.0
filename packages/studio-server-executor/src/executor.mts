import { createHash } from 'node:crypto';
import {
  getWorkflowRecordingCreatedAt,
  WORKFLOW_RECORDING_CREATED_AT_HEADER,
} from '../../studio-server-shared/workflow-recording-time.js';
import { type SubgraphProjectRun } from '@valerypopoff/rivet2-node';
import { createEditorWorkflowEventClient } from './workflowEvents.mjs';

import { startAppExecutor } from '../../app-executor/bin/executorHost.mjs';
import { HostedExecutorRecordingEvidence } from './recordingEvidence.mjs';
import { createHttpRivetLLMProfileHealthStore } from '../../studio-server-shared/llmProfileHealthHttpStore.js';
import { createHostedClientAuthorizer } from './clientAuthorization.mjs';
import { resolveHostedExecutorApiUrls } from './internalApiUrls.mjs';
import { createHostedSubgraphProjectLoader } from './subgraphProjectLoader.mjs';

function createProxyAuthenticationHeaders(): HeadersInit {
  const sharedKey = process.env.RIVET_KEY?.trim();
  if (!sharedKey) return {};
  return {
    'x-rivet-proxy-auth': createHash('sha256').update(`${sharedKey}:proxy-auth`).digest('hex'),
    'x-rivet-executor-auth': createHash('sha256').update(`${sharedKey}:executor-internal`).digest('hex'),
  };
}

const { healthServiceUrl, executionEnvironmentServiceUrl } = resolveHostedExecutorApiUrls(process.env);
const healthStore = createHttpRivetLLMProfileHealthStore({
  baseUrl: healthServiceUrl,
  headers: createProxyAuthenticationHeaders,
});

async function readExecutionEnvironment(): Promise<Readonly<Record<string, string>>> {
  const response = await fetch(executionEnvironmentServiceUrl, {
    headers: createProxyAuthenticationHeaders(),
    cache: 'no-store',
  });
  if (!response.ok) {
    throw new Error(`Execution environment service failed (${response.status} ${response.statusText})`);
  }

  const body = (await response.json()) as { environment?: unknown };
  if (!body.environment || typeof body.environment !== 'object' || Array.isArray(body.environment)) {
    throw new Error('Execution environment service returned an invalid response');
  }

  return Object.freeze(
    Object.fromEntries(
      Object.entries(body.environment).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
    ),
  );
}

const subgraphProjectLoader = createHostedSubgraphProjectLoader({
  baseUrl: executionEnvironmentServiceUrl,
  headers: createProxyAuthenticationHeaders,
});
const recordingEvidence = new HostedExecutorRecordingEvidence(
  executionEnvironmentServiceUrl,
  createProxyAuthenticationHeaders,
);
const workflowEvents = createEditorWorkflowEventClient(
  executionEnvironmentServiceUrl,
  () => createProxyAuthenticationHeaders() as Record<string, string>,
);

async function persistSubgraphRun(run: SubgraphProjectRun): Promise<void> {
  try {
    if (!run.resolved.projectContents) throw new Error('Subgraph replay has no saved project snapshot.');
    const response = await fetch(
      new URL('/api/workflows/local-editor-recordings/subgraph-run', executionEnvironmentServiceUrl),
      {
        method: 'POST',
        signal: AbortSignal.timeout(60_000),
        headers: {
          ...createProxyAuthenticationHeaders(),
          'content-type': 'application/json',
          [WORKFLOW_RECORDING_CREATED_AT_HEADER]: run.createdAt ?? getWorkflowRecordingCreatedAt(run.recorder.events),
        },
        body: JSON.stringify({
          projectId: run.target.projectId,
          projectContents: run.resolved.projectContents,
          datasetsContents: run.resolved.datasetsContents,
          recordingSerialized: run.recorder.serialize(),
          graphId: run.graphId,
          revisionKey: run.resolved.revisionKey,
          correlationId: run.correlationId,
          ...(recordingEvidence.handle(run.correlationId)
            ? { rootEvidenceHandle: recordingEvidence.handle(run.correlationId), captureId: run.recorder.recordingId }
            : {}),
          status: run.status,
          durationMs: run.durationMs,
          errorMessage: run.errorMessage,
        }),
      },
    );
    if (!response.ok) throw new Error(`Could not persist Subgraph replay (${response.status}).`);
  } catch (error) {
    await recordingEvidence.childFailed(run.correlationId);
    throw error;
  }
}

void startAppExecutor({
  onShutdown: () => workflowEvents.close(),
  authorizeClient: createHostedClientAuthorizer({
    url: new URL('/ui-auth/check', executionEnvironmentServiceUrl),
    getProxyToken: () => (createProxyAuthenticationHeaders() as Record<string, string>)['x-rivet-proxy-auth'] ?? '',
  }),
  onRunSettled: (input) => recordingEvidence.settled(input),
  createProcessorOptions: async (context) => {
    await recordingEvidence.prepare(context);
    const { llmProfileHealthExecutionCorrelationId, recordSubgraphProjectRuns } = context;
    const events = workflowEvents.createRunService();
    return {
      workflowEventReader: events.read,
      workflowEventSink: events.sink,
      onRootRunCompleted: events.complete,
      executionEnvironment: await readExecutionEnvironment(),
      llmProfileHealthStore: healthStore,
      subgraphProjectLoader,
      onSubgraphProjectRun: recordSubgraphProjectRuns ? persistSubgraphRun : undefined,
      ...(llmProfileHealthExecutionCorrelationId == null ? {} : { llmProfileHealthExecutionCorrelationId }),
    };
  },
}).catch((error) => {
  console.error('[rivet-executor] Failed to start:', error);
  process.exitCode = 1;
});
