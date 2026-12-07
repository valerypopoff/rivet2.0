import { expect, test, type Locator, type Page } from '@playwright/test';

import { authenticateIfNeeded, mockHostedEditorBootstrap, waitForDashboardReady } from './helpers/hostedEditorObserve';
import type {
  WorkflowRecordingFilterStatus,
  WorkflowRecordingInputFilterOperator,
  WorkflowRecordingRunSummary,
  WorkflowRecordingRunsPageResponse,
  WorkflowRecordingWorkflowSummary,
} from '../../studio-server-shared/workflow-recording-types';
import { matchesWorkflowRecordingInputFilter } from '../../studio-server-api/src/routes/workflows/recording-input-filter.js';
import { groupRecordingRuns } from '../dashboard/recording-run-hierarchy';

const recordingCatalogRoute = /\/api\/workflows\/recordings\/workflows(?:\?.*)?$/;

type RecordingRun = WorkflowRecordingRunSummary & {
  input?: Record<string, unknown>;
};

function getReplayProjectId(recordingId: string): string {
  return `${recordingId}-replay-project`;
}

function getReplayGraphId(recordingId: string): string {
  return `${recordingId}-main-graph`;
}

function createSerializedRecording(recordingId: string): string {
  if (recordingId === 'recording-b-inspector') {
    return createResponseInspectorRecording(recordingId);
  }
  if (recordingId === 'recording-a-1') {
    return createFailedLlmOutputRecording(recordingId);
  }

  const timestamp = Date.now();

  return JSON.stringify({
    version: 1,
    recording: {
      recordingId,
      startTs: timestamp,
      finishTs: timestamp,
      events: [
        {
          type: 'start',
          data: {
            projectId: getReplayProjectId(recordingId),
            inputs: {},
            contextValues: {},
            startGraph: getReplayGraphId(recordingId),
          },
          ts: timestamp,
        },
        {
          type: 'done',
          data: { results: { output: 'ok' } },
          ts: timestamp,
        },
      ],
    },
    assets: {},
    strings: {},
  });
}

function createFailedLlmOutputRecording(recordingId: string): string {
  const startedAt = Date.UTC(2026, 3, 8, 9, 45, 0);
  const finishedAt = startedAt + 15_000;
  const graphId = getReplayGraphId(recordingId);
  const execution = {
    graphId,
    graphRunId: `${recordingId}-graph-run`,
    rootRunId: `${recordingId}-root-run`,
  };
  const nodeId = 'replay-llm';
  const processId = 'replay-llm-process';

  return JSON.stringify({
    version: 1,
    recording: {
      recordingId,
      startTs: startedAt,
      finishTs: finishedAt,
      events: [
        {
          type: 'start',
          data: {
            projectId: getReplayProjectId(recordingId),
            inputs: {},
            contextValues: {},
            startGraph: graphId,
            execution,
          },
          ts: startedAt,
        },
        { type: 'graphStart', data: { graphId, inputs: {}, execution }, ts: startedAt },
        { type: 'nodeStart', data: { nodeId, inputs: {}, processId, execution }, ts: startedAt },
        {
          type: 'nodeError',
          data: {
            nodeId,
            error: 'AbortError: Aborted',
            outputs: {
              requestBody: { type: 'object', value: { requestId: 'preserved-failure-request' } },
              llmAttempts: {
                type: 'object[]',
                value: [{ kind: 'request', status: 'aborted', requestId: 'preserved-failure-attempt' }],
              },
            },
            processId,
            durationMs: 15_000,
            execution,
          },
          ts: finishedAt,
        },
        {
          type: 'graphAbort',
          data: { graphId, error: 'AbortError: Aborted', successful: false, execution },
          ts: finishedAt,
        },
        { type: 'done', data: { results: {} }, ts: finishedAt },
      ],
    },
    assets: {},
    strings: {},
  });
}

function createResponseInspectorRecording(recordingId: string): string {
  const startedAt = Date.UTC(2026, 3, 8, 11, 0, 0);
  const finishedAt = startedAt + 95_000;
  const graphId = getReplayGraphId(recordingId);
  const execution = {
    graphId,
    graphRunId: `${recordingId}-graph-run`,
    rootRunId: `${recordingId}-root-run`,
  };
  const nodeId = 'replay-llm';
  const processId = 'replay-llm-process';

  return JSON.stringify({
    version: 1,
    recording: {
      recordingId,
      startTs: startedAt,
      finishTs: finishedAt,
      events: [
        {
          type: 'start',
          data: {
            projectId: getReplayProjectId(recordingId),
            inputs: {},
            contextValues: {},
            startGraph: graphId,
            execution,
          },
          ts: startedAt,
        },
        { type: 'graphStart', data: { graphId, inputs: {}, execution }, ts: startedAt },
        {
          type: 'nodeStart',
          data: { nodeId, inputs: {}, processId, execution },
          ts: startedAt,
        },
        {
          type: 'llmProfileAttempt',
          data: {
            eventId: 'classifier-parse-failure',
            family: 'classifier',
            nodeId,
            processId,
            provider: 'liquid',
            model: 'd1',
            roundIndex: 0,
            profileIndex: 0,
            stage: 'response-validation',
            outcome: 'failure',
            failureKind: 'response-parsing',
            execution,
          },
          ts: startedAt + 20_000,
        },
        {
          type: 'llmProfileAttempt',
          data: {
            eventId: 'classifier-invalid-answer-receipt',
            family: 'classifier',
            nodeId,
            processId,
            provider: 'liquid',
            model: 'd1',
            roundIndex: 0,
            profileIndex: 1,
            attemptIndex: 0,
            stage: 'response-validation',
            outcome: 'failure',
            failureKind: 'response-validation',
            classifierUsage: { inputTokens: 1000, outputTokens: 0 },
            execution,
          },
          ts: startedAt + 21_000,
        },
        ...[
          { stage: 'health-gate', outcome: 'success', healthState: 'closed', profileHealthKey: 'llm-profile-health' },
          { stage: 'request', outcome: 'success', attemptIndex: 0, status: 200 },
          {
            stage: 'health-update',
            outcome: 'success',
            healthState: 'closed',
            healthOutcome: 'healthy',
            profileHealthKey: 'llm-profile-health',
          },
        ].map((attempt, index) => ({
          type: 'llmProfileAttempt',
          data: {
            ...attempt,
            eventId: `llm-profile-${index}`,
            nodeId,
            processId,
            provider: 'openai',
            model: 'gpt-5',
            profileName: 'First fallback',
            profileIndex: 0,
            roundIndex: 0,
            execution,
          },
          ts: startedAt + 22_000 + index,
        })),
        {
          type: 'llmCallFinished',
          data: {
            callId: 'fallback-one',
            attemptIndex: 0,
            profileIndex: 0,
            profileName: 'First fallback',
            nodeId,
            processId,
            provider: 'openai',
            model: 'gpt-5',
            outcome: 'provider-failure',
            pricing: { status: 'unknown' },
            startedAt,
            durationMs: 40_000,
            execution,
          },
          ts: startedAt + 40_000,
        },
        {
          type: 'llmCallFinished',
          data: {
            callId: 'fallback-two',
            attemptIndex: 1,
            profileIndex: 1,
            profileName: 'Second fallback',
            nodeId,
            processId,
            provider: 'openai',
            model: 'gpt-5',
            outcome: 'provider-failure',
            pricing: { status: 'unknown' },
            startedAt: startedAt + 40_000,
            durationMs: 40_000,
            execution,
          },
          ts: startedAt + 80_000,
        },
        {
          type: 'llmCallFinished',
          data: {
            callId: 'successful-response',
            attemptIndex: 2,
            profileIndex: 2,
            profileName: 'Successful fallback',
            nodeId,
            processId,
            provider: 'openai',
            model: 'gpt-5',
            outcome: 'success',
            pricing: { status: 'unknown' },
            startedAt: startedAt + 80_000,
            durationMs: 15_000,
            normalizedUsage: { promptTokens: 9200, completionTokens: 2378, cachedTokens: 0, reasoningTokens: 0 },
            finishReason: 'stop',
            execution,
          },
          ts: finishedAt,
        },
        {
          type: 'nodeFinish',
          data: {
            nodeId,
            outputs: { response: { type: 'string', value: 'Recorded response' } },
            processId,
            durationMs: 95_000,
            execution,
          },
          ts: finishedAt,
        },
        { type: 'graphFinish', data: { graphId, outputs: {}, execution }, ts: finishedAt },
        { type: 'done', data: { results: {} }, ts: finishedAt },
      ],
    },
    assets: {},
    strings: {},
  });
}

function createReplayProject(recordingId: string): string {
  const node =
    recordingId === 'recording-b-inspector' || recordingId === 'recording-a-1'
      ? [
          '        \'[replay-llm]:llmChatV2 "Recorded response"\':',
          '          visualData: 520/300/340/null//',
          '          data:',
          '            configurationMode: inline',
          '            provider: openai',
          '            model: gpt-5',
          '            responseFormat: text',
          '            useToolCalling: false',
          '            autoContinueToolCalls: false',
          '            outputLLMAttempts: true',
          '            outputRequestBody: true',
          '            outputResponseBody: true',
        ]
      : [
          '        \'[replay-node-1]:text "Replay Node"\':',
          '          visualData: 520/300/260/null//',
          '          data:',
          '            text: replay',
        ];

  return [
    'version: 4',
    'data:',
    '  metadata:',
    `    id: ${JSON.stringify(getReplayProjectId(recordingId))}`,
    `    title: ${JSON.stringify(`Replay ${recordingId}`)}`,
    '    description: ""',
    `    mainGraphId: ${JSON.stringify(getReplayGraphId(recordingId))}`,
    '  graphs:',
    `    ${JSON.stringify(getReplayGraphId(recordingId))}:`,
    '      metadata:',
    `        id: ${JSON.stringify(getReplayGraphId(recordingId))}`,
    '        name: "Main Graph"',
    '        description: ""',
    '      nodes:',
    ...node,
    '  plugins: []',
    '  references: []',
    '',
  ].join('\n');
}

async function openAdditionalProjectTab(page: Page, path: string) {
  await page.route('**/api/projects/load', async (route) => {
    const requestPath = (route.request().postDataJSON() as { path?: string }).path;
    if (requestPath !== path) {
      await route.fallback();
      return;
    }

    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        contents: createReplayProject('ordinary-project'),
        datasetsContents: null,
        revisionId: 'ordinary-project-revision',
      }),
    });
  });

  await page.locator('iframe.dashboard-editor-frame').evaluate(
    (frame, command) => {
      const editorWindow = (frame as HTMLIFrameElement).contentWindow;
      if (!editorWindow) {
        throw new Error('Hosted editor frame is unavailable.');
      }

      editorWindow.postMessage(command, window.location.origin);
    },
    {
      type: 'open-project',
      path,
      replaceCurrent: false,
    },
  );
}

function createRunRecordingsFixture(includeResponseInspectorRun = false) {
  const workflows: WorkflowRecordingWorkflowSummary[] = [
    {
      workflowId: 'workflow-a',
      project: {
        id: 'workflow-a',
        name: 'Published Flow',
        fileName: 'Published Flow.rivet-project',
        relativePath: 'Published Flow.rivet-project',
        absolutePath: '/workflows/Published Flow.rivet-project',
        updatedAt: '2026-04-08T10:00:00.000Z',
        settings: {
          status: 'published',
          endpointName: 'published-flow',
          lastPublishedAt: '2026-04-08T09:30:00.000Z',
          publishedWebApps: [],
        },
      },
      latestRunAt: '2026-04-08T09:45:00.000Z',
      totalRuns: 2,
      failedRuns: 1,
      suspiciousRuns: 0,
    },
    {
      workflowId: 'workflow-b',
      project: {
        id: 'workflow-b',
        name: 'Latest Flow',
        fileName: 'Latest Flow.rivet-project',
        relativePath: 'Folder/Latest Flow.rivet-project',
        absolutePath: '/workflows/Folder/Latest Flow.rivet-project',
        updatedAt: '2026-04-08T11:00:00.000Z',
        settings: {
          status: 'unpublished_changes',
          endpointName: 'latest-flow',
          lastPublishedAt: '2026-04-08T08:15:00.000Z',
          publishedWebApps: [],
        },
      },
      latestRunAt: '2026-04-08T11:30:00.000Z',
      totalRuns: 12,
      failedRuns: 2,
      suspiciousRuns: 1,
    },
  ];
  const runsByWorkflow = new Map<string, RecordingRun[]>([
    [
      'workflow-a',
      [
        {
          id: 'recording-a-1',
          workflowId: 'workflow-a',
          createdAt: '2026-04-08T09:45:00.000Z',
          runKind: 'published',
          status: 'failed',
          durationMs: 1400,
          endpointNameAtExecution: 'published-flow',
          errorMessage: 'Boom',
          hasReplayDataset: false,
          recordingCompressedBytes: 10,
          recordingUncompressedBytes: 20,
          projectCompressedBytes: 10,
          projectUncompressedBytes: 20,
          datasetCompressedBytes: 0,
          datasetUncompressedBytes: 0,
          input: { foo: 'bar' },
        },
        {
          id: 'recording-a-2',
          workflowId: 'workflow-a',
          createdAt: '2026-04-08T09:40:00.000Z',
          runKind: 'published',
          status: 'succeeded',
          durationMs: 1200,
          endpointNameAtExecution: 'published-flow',
          hasReplayDataset: false,
          recordingCompressedBytes: 10,
          recordingUncompressedBytes: 20,
          projectCompressedBytes: 10,
          projectUncompressedBytes: 20,
          datasetCompressedBytes: 0,
          datasetUncompressedBytes: 0,
          input: { foo: 'baz' },
        },
      ],
    ],
    [
      'workflow-b',
      Array.from({ length: 12 }, (_, index) => ({
        id: `recording-b-${index + 1}`,
        workflowId: 'workflow-b',
        createdAt: new Date(Date.UTC(2026, 3, 8, 11, 30 - index, 0)).toISOString(),
        runKind: index % 3 === 0 ? 'latest' : 'published',
        status: index === 1 || index === 7 ? 'failed' : index === 4 ? 'suspicious' : 'succeeded',
        durationMs: 900 + index * 10,
        endpointNameAtExecution: 'latest-flow',
        errorMessage: index === 1 || index === 7 ? 'Failure' : undefined,
        hasReplayDataset: false,
        recordingCompressedBytes: 10,
        recordingUncompressedBytes: 20,
        projectCompressedBytes: 10,
        projectUncompressedBytes: 20,
        datasetCompressedBytes: 0,
        datasetUncompressedBytes: 0,
        input: {
          foo: index === 2 || index === 5 ? 'bar' : 'baz',
          score: index,
        },
      })),
    ],
  ]);

  if (includeResponseInspectorRun) {
    const latestRuns = runsByWorkflow.get('workflow-b')!;
    latestRuns.push({
      id: 'recording-b-inspector',
      workflowId: 'workflow-b',
      createdAt: '2026-04-08T10:00:00.000Z',
      runKind: 'latest',
      status: 'succeeded',
      durationMs: 95_000,
      endpointNameAtExecution: 'latest-flow',
      hasReplayDataset: false,
      recordingCompressedBytes: 10,
      recordingUncompressedBytes: 20,
      projectCompressedBytes: 10,
      projectUncompressedBytes: 20,
      datasetCompressedBytes: 0,
      datasetUncompressedBytes: 0,
      input: { foo: 'inspector' },
    });
    const latestWorkflow = workflows.find((workflow) => workflow.workflowId === 'workflow-b')!;
    latestWorkflow.totalRuns = latestRuns.length;
  }

  return { workflows, runsByWorkflow };
}

function applyInputFilter(run: RecordingRun, url: URL): boolean {
  const inputPath = url.searchParams.get('inputPath');
  const inputOperator = url.searchParams.get('inputOperator');
  const inputValue = url.searchParams.get('inputValue') ?? '';
  if (!inputPath || !inputOperator) {
    return true;
  }

  return matchesWorkflowRecordingInputFilter(run.input, {
    path: inputPath,
    operator: inputOperator as WorkflowRecordingInputFilterOperator,
    value: inputValue,
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function installRunRecordingRoutes(
  page: Page,
  options: {
    includeResponseInspectorRun?: boolean;
    subgraphRun?: boolean;
    relatedSubgraphRuns?: boolean;
    latestFlowDurationMs?: number | null;
    latestFlowRunCount?: number;
    publishedFlowRunCount?: number;
    deletionGate?: Promise<void>;
    recordingError?: string;
    recordingGate?: Promise<void>;
    beforeDelete?: (recordingId: string) => Promise<number | void>;
    beforeRuns?: (url: URL) => Promise<void>;
    inputSearchError?: string;
    inputSearchWindowSize?: number;
    relatedSubgraphRunCount?: number;
    relatedSubgraphStatus?: 'succeeded' | 'failed';
    transformSubRunPage?: (response: WorkflowRecordingRunsPageResponse) => WorkflowRecordingRunsPageResponse;
    transformRunsPage?: (response: WorkflowRecordingRunsPageResponse, url: URL) => WorkflowRecordingRunsPageResponse;
    missingSourceProject?: boolean;
    staleCatalog?: boolean;
    unavailableEvidence?: boolean;
    pendingStatus?: 'accepted' | 'running' | 'unknown';
  } = {},
) {
  // Keep mocked recordings tests independent of a live API/key gate. The actual
  // built editor still boots and supplies its normal ready/replay bridge.
  await mockHostedEditorBootstrap(page);
  // Model choices are optional editor bootstrap data, not a live provider call.
  await page.route('**/api/v1/models', (route) => route.fulfill({ json: { data: [] } }));
  await page.route('**/api/app-settings/local-upgrade/setup', (route) => route.fulfill({ json: { eligible: false } }));
  await page.route('**/api/workflows/scheduled-runs/summary', (route) => route.fulfill({ json: { enabledCount: 0 } }));
  await page.route('**/api/workflows/projects/reference-overview', (route) =>
    route.fulfill({ json: { complete: true, bundles: [], endpoints: [] } }),
  );
  await page.route(/\/api\/workflows\/(?:tree|evaluation-runs\/library)\/events$/, (route) =>
    route.fulfill({ contentType: 'text/event-stream', body: 'retry: 60000\n\n' }),
  );
  await page.route('**/api/workflows/tree', (route) =>
    route.fulfill({
      json: {
        root: '/workflows',
        folders: [],
        projects: [],
        sync: { epoch: 'recording-search-test', revision: 0 },
      },
    }),
  );
  const { workflows, runsByWorkflow } = createRunRecordingsFixture(options.includeResponseInspectorRun);
  if (options.unavailableEvidence) {
    const runs = runsByWorkflow.get('workflow-a')!;
    runs[0]!.evidence = { availability: 'unavailable', reason: 'serialization_failed', childCoverage: 'incomplete' };
    runs[1]!.evidence = { availability: 'pending', childCoverage: 'unknown' };
    runs[1]!.status = options.pendingStatus ?? 'unknown';
  }
  const initialWorkflows = workflows.map((workflow) => ({ ...workflow }));
  const initialRuns = [...runsByWorkflow.values()].flat();
  if (options.subgraphRun) {
    const run = runsByWorkflow.get('workflow-a')![0]!;
    run.runKind = 'editor';
    run.endpointNameAtExecution = 'Subgraph: Extract facts';
    run.executionIdentity = {
      surface: 'subgraph_project',
      graphId: 'extract-facts',
      correlationId: 'rvt-related-example-12345',
    };
  }
  if (options.relatedSubgraphRuns) {
    const root = runsByWorkflow.get('workflow-a')![0]!;
    root.executionIdentity = { surface: 'workflow_endpoint', correlationId: 'rvt-root-caller-12345' };
    const child = runsByWorkflow.get('workflow-b')![0]!;
    child.executionIdentity = {
      surface: 'subgraph_project',
      correlationId: 'rvt-root-caller-12345',
      graphName: 'Extract facts',
    };
    child.endpointNameAtExecution = 'Subgraph: Extract facts';
    child.sourceProjectRelativePath = 'Latest Flow.rivet-project';
    child.status = 'failed';
    if (options.relatedSubgraphStatus) child.status = options.relatedSubgraphStatus;
    child.input = { score: 99 };
    for (let index = 1; index < (options.relatedSubgraphRunCount ?? 1); index++) {
      runsByWorkflow.get('workflow-b')!.push({ ...child, id: `related-child-${index}` });
    }
  }
  const recordingFetches: string[] = [];
  const publishedRuns = runsByWorkflow.get('workflow-a')!;
  for (let index = publishedRuns.length; index < (options.publishedFlowRunCount ?? publishedRuns.length); index++) {
    publishedRuns.push({
      ...publishedRuns[0]!,
      id: `published-root-${index}`,
      createdAt: new Date(Date.UTC(2026, 2, 1, 0, -index)).toISOString(),
      executionIdentity: { surface: 'workflow_endpoint', correlationId: `published-key-${index}` },
    });
  }
  const replayProjectFetches: string[] = [];
  const runFetches: string[] = [];
  const latestRuns = runsByWorkflow.get('workflow-b');
  if (latestRuns?.[0] && 'latestFlowDurationMs' in options) {
    // Deliberately allow malformed legacy API timing data in these fixtures.
    latestRuns[0].durationMs = options.latestFlowDurationMs as number;
  }
  if (latestRuns && options.latestFlowRunCount != null) {
    latestRuns.splice(options.latestFlowRunCount);
    for (let index = latestRuns.length; index < options.latestFlowRunCount; index += 1) {
      latestRuns.push({
        id: `recording-b-${index + 1}`,
        workflowId: 'workflow-b',
        createdAt: new Date(Date.UTC(2026, 3, 8, 11, 30 - index, 0)).toISOString(),
        runKind: index % 3 === 0 ? 'latest' : 'published',
        status: 'succeeded',
        durationMs: 900 + index * 10,
        endpointNameAtExecution: 'latest-flow',
        hasReplayDataset: false,
        recordingCompressedBytes: 10,
        recordingUncompressedBytes: 20,
        projectCompressedBytes: 10,
        projectUncompressedBytes: 20,
        datasetCompressedBytes: 0,
        datasetUncompressedBytes: 0,
        input: {
          foo: 'baz',
          score: index,
        },
      });
    }

    const latestWorkflow = workflows.find((workflow) => workflow.workflowId === 'workflow-b');
    if (latestWorkflow) {
      latestWorkflow.totalRuns = latestRuns.length;
      latestWorkflow.failedRuns = latestRuns.filter((run) => run.status === 'failed').length;
      latestWorkflow.suspiciousRuns = latestRuns.filter((run) => run.status === 'suspicious').length;
    }
  }

  await page.addInitScript(() => {
    window.confirm = () => true;
  });

  await page.route('**/api/workflows/recordings/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const parts = url.pathname.split('/').filter(Boolean);

    if (request.method() === 'GET' && url.pathname.endsWith('/workflows')) {
      const allRuns = options.staleCatalog ? initialRuns : [...runsByWorkflow.values()].flat();
      const catalogWorkflows = options.staleCatalog ? initialWorkflows : workflows;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          workflows: options.missingSourceProject
            ? catalogWorkflows.filter((workflow) => workflow.workflowId !== 'workflow-a')
            : catalogWorkflows,
          totals: {
            totalRuns: allRuns.length,
            failedRuns: allRuns.filter((run) => run.status === 'failed').length,
            suspiciousRuns: allRuns.filter((run) => run.status === 'suspicious').length,
          },
        }),
      });
      return;
    }

    if (request.method() === 'GET' && parts.at(-1) === 'sub-runs') {
      runFetches.push(request.url());
      await options.beforeRuns?.(url);
      const allRuns = [...runsByWorkflow.values()].flat();
      const root = allRuns.find(
        (run) =>
          run.id === decodeURIComponent(parts.at(-2)!) &&
          (url.searchParams.has('context')
            ? run.executionIdentity?.surface === 'subgraph_project'
            : run.executionIdentity?.surface !== 'subgraph_project'),
      );
      const children = root?.executionIdentity?.correlationId
        ? allRuns.filter(
            (run) =>
              run.executionIdentity?.surface === 'subgraph_project' &&
              run.executionIdentity.correlationId === root.executionIdentity!.correlationId &&
              (url.searchParams.get('context') !== 'project' || run.workflowId === root.workflowId),
          )
        : [];
      const pageNumber = Number(url.searchParams.get('page') ?? '1');
      const pageSize = Number(url.searchParams.get('pageSize') ?? '100');
      const response: WorkflowRecordingRunsPageResponse = {
        workflowId: root?.id ?? '',
        page: pageNumber,
        pageSize,
        statusFilter: 'all',
        totalRuns: children.length,
        hasMore: pageNumber * pageSize < children.length,
        runs: children.slice((pageNumber - 1) * pageSize, pageNumber * pageSize),
      };
      await route.fulfill({
        json: options.transformSubRunPage?.(response) ?? response,
      });
      return;
    }
    if (request.method() === 'GET' && parts.includes('runs')) {
      runFetches.push(request.url());
      await options.beforeRuns?.(url);
      if (url.searchParams.has('inputPath') && options.inputSearchError) {
        await route.fulfill({ status: 500, json: { error: options.inputSearchError } });
        return;
      }
      const workflowId = url.pathname.endsWith('/recordings/runs') ? '' : parts[parts.length - 2]!;
      const status = (url.searchParams.get('status') ?? 'all') as WorkflowRecordingFilterStatus;
      const pageNumber = Number(url.searchParams.get('page') ?? '1');
      const pageSize = Number(url.searchParams.get('pageSize') ?? '20');
      const inputCursor = Number(url.searchParams.get('inputCursor') ?? '0');
      const inputAfter = url.searchParams.get('inputAfter');
      const hasInputFilter = url.searchParams.has('inputPath');
      const allRuns = [...runsByWorkflow.values()].flat();
      const rootKeys = new Set(
        allRuns
          .filter((run) => run.workflowId === workflowId && run.executionIdentity?.surface !== 'subgraph_project')
          .map((run) => run.executionIdentity?.correlationId)
          .filter(Boolean),
      );
      const sourceRuns = allRuns
        .filter((run) => !hasInputFilter || !run.evidence || run.evidence.availability === 'available')
        .filter((run) => !hasInputFilter || run.executionIdentity?.surface !== 'subgraph_project')
        .filter(
          (run) =>
            !workflowId ||
            run.workflowId === workflowId ||
            (!hasInputFilter &&
              url.searchParams.get('includeSubgraphRuns') === 'true' &&
              run.executionIdentity?.surface === 'subgraph_project' &&
              rootKeys.has(run.executionIdentity.correlationId)),
        )
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
      const filteredRuns =
        status === 'failed'
          ? sourceRuns.filter((run) => run.status === 'failed' || run.status === 'suspicious')
          : sourceRuns;
      const opaqueOffset = inputAfter?.startsWith('fixture:') ? Number(inputAfter.slice('fixture:'.length)) : undefined;
      const offset =
        hasInputFilter && Number.isFinite(opaqueOffset)
          ? opaqueOffset!
          : hasInputFilter
            ? inputCursor
            : (pageNumber - 1) * pageSize;
      const paginationRuns =
        !hasInputFilter && url.searchParams.get('groupByRoot') === 'true'
          ? groupRecordingRuns(filteredRuns)
              .map((family) => family.root ?? { ...family.children[0]!, familyContext: true as const })
              .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
          : filteredRuns;
      const candidateRuns = paginationRuns.slice(
        offset,
        offset + (hasInputFilter ? Math.min(pageSize, options.inputSearchWindowSize ?? pageSize) : pageSize),
      );
      const pageRuns = hasInputFilter ? candidateRuns.filter((run) => applyInputFilter(run, url)) : candidateRuns;
      const nextInputCursor = offset + candidateRuns.length;
      const hasMore = hasInputFilter && nextInputCursor < filteredRuns.length;

      const response: WorkflowRecordingRunsPageResponse = {
        workflowId,
        ...((workflowId && options.relatedSubgraphRuns && !hasInputFilter) ||
        (hasInputFilter && !inputAfter && inputCursor === 0)
          ? {
              scopeCounts: {
                totalRuns: sourceRuns.length,
                failedRuns: sourceRuns.filter((run) => run.status === 'failed').length,
                suspiciousRuns: sourceRuns.filter((run) => run.status === 'suspicious').length,
              },
            }
          : {}),
        page: pageNumber,
        pageSize,
        totalRuns: hasInputFilter ? pageRuns.length : paginationRuns.length,
        totalRunsExact: !hasInputFilter || !hasMore,
        hasMore,
        nextInputCursor: hasMore ? nextInputCursor : undefined,
        inputSearchAnalyzedRuns: hasInputFilter ? nextInputCursor : undefined,
        unsearchableRuns:
          hasInputFilter && options.unavailableEvidence && !inputAfter && inputCursor === 0 ? 2 : undefined,
        nextInputAfter: hasMore ? `fixture:${nextInputCursor}` : undefined,
        statusFilter: status,
        runs: pageRuns,
      };
      await route.fulfill({ json: options.transformRunsPage?.(response, url) ?? response });
      return;
    }

    if (request.method() === 'DELETE' && parts.length >= 4) {
      await options.deletionGate;
      const recordingId = decodeURIComponent(parts[3]!);
      const failureStatus = await options.beforeDelete?.(recordingId);
      if (failureStatus) {
        await route.fulfill({ status: failureStatus, json: { error: 'Delayed deletion failed' } });
        return;
      }
      for (const [workflowId, runs] of runsByWorkflow.entries()) {
        const nextRuns = runs.filter((run) => run.id !== recordingId);
        if (nextRuns.length === runs.length) {
          continue;
        }

        runsByWorkflow.set(workflowId, nextRuns);
        const workflow = workflows.find((entry) => entry.workflowId === workflowId);
        if (workflow && nextRuns.length === 0) {
          workflows.splice(workflows.indexOf(workflow), 1);
        } else if (workflow) {
          workflow.totalRuns = nextRuns.length;
          workflow.failedRuns = nextRuns.filter((run) => run.status === 'failed').length;
          workflow.suspiciousRuns = nextRuns.filter((run) => run.status === 'suspicious').length;
          workflow.latestRunAt = nextRuns[0]?.createdAt;
        }
        break;
      }

      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ deleted: true }),
      });
      return;
    }

    if (request.method() === 'GET' && parts.length >= 5 && parts[4] === 'recording') {
      const recordingId = decodeURIComponent(parts[3]!);
      recordingFetches.push(recordingId);
      await options.recordingGate;
      if (options.recordingError) {
        await route.fulfill({ status: 404, json: { error: options.recordingError } });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'text/plain; charset=utf-8',
        body: createSerializedRecording(recordingId),
      });
      return;
    }

    if (request.method() === 'GET' && parts.length >= 5 && parts[4] === 'replay-project') {
      const recordingId = decodeURIComponent(parts[3]!);
      replayProjectFetches.push(recordingId);
      await route.fulfill({
        status: 200,
        contentType: 'text/plain; charset=utf-8',
        body: createReplayProject(recordingId),
      });
      return;
    }

    if (request.method() === 'GET' && parts.length >= 5 && parts[4] === 'replay-dataset') {
      await route.fulfill({
        status: 404,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'No replay dataset' }),
      });
      return;
    }

    await route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({
        error: `Unexpected recordings request in Playwright fixture: ${request.method()} ${url.pathname}`,
      }),
    });
  });

  return { recordingFetches, replayProjectFetches, runFetches };
}

async function openRunRecordings(page: Page) {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await authenticateIfNeeded(page);
  await waitForDashboardReady(page);

  await page.getByRole('button', { name: 'Run recordings' }).click();
  const modal = page.getByTestId('run-recordings-modal');
  await expect(modal).toBeVisible();
  return modal;
}

async function openLatestFlowRecordings(page: Page, expectedLatestFlowRecordingCount = 12) {
  const modal = await openRunRecordings(page);

  await modal.locator('.run-recordings-select__control').click();
  await expect(
    page
      .locator('.run-recordings-select__option', { hasText: 'Published Flow' })
      .locator('.run-recordings-select-option-count'),
  ).toHaveText('2 runs in this project');
  const latestFlowOption = page.locator('.run-recordings-select__option', { hasText: 'Latest Flow' });
  await expect(latestFlowOption.locator('.run-recordings-select-option-count')).toHaveText(
    `${expectedLatestFlowRecordingCount} run${expectedLatestFlowRecordingCount === 1 ? '' : 's'} in this project`,
  );
  await latestFlowOption.click();
  await expect(modal.locator('.run-recordings-workflow-name')).toHaveText('Latest Flow');

  return modal;
}

async function choosePageSizeTen(modal: Locator, expectedTotalPages = 2) {
  await modal.getByRole('button', { name: /^All/ }).click();
  await modal.getByRole('button', { name: '10', exact: true }).click();
  await expect(modal.locator('.run-recordings-page-status')).toHaveText(`Page 1 of ${expectedTotalPages}`);
}

function responseGate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

function holdInputContinuations() {
  const gate = responseGate();
  return {
    release: gate.release,
    beforeRuns: async (url: URL) => {
      if (url.searchParams.has('inputAfter')) await gate.promise;
    },
  };
}

async function selectPublishedFlow(page: Page, modal: Locator) {
  await modal.locator('.run-recordings-selector-section .run-recordings-select__control').click();
  await page.locator('.run-recordings-select__option', { hasText: 'Published Flow' }).click();
  await expect(modal.locator('.run-recordings-workflow-name')).toHaveText('Published Flow');
}

async function deleteFirstRun(page: Page, modal: Locator) {
  const first = modal.locator('.run-recordings-run').first();
  const started = page.waitForRequest((request) => request.method() === 'DELETE');
  await deleteRecording(page, first);
  return started;
}

async function openRecordingActions(page: Page, card: Locator) {
  await card.getByRole('button', { name: 'Recording actions', exact: true }).click();
  const menu = page.getByRole('menu', { name: 'Recording actions', exact: true });
  await expect(menu).toBeVisible();
  return menu;
}

async function deleteRecording(page: Page, card: Locator) {
  const menu = await openRecordingActions(page, card);
  await menu.getByRole('menuitem', { name: 'Delete', exact: true }).click();
}

async function showRecordingDiagnostics(page: Page, card: Locator) {
  const menu = await openRecordingActions(page, card);
  await menu.getByRole('menuitem', { name: 'Show diagnostic details', exact: true }).click();
}

async function expectRecordingActionsDisabled(modal: Locator) {
  const triggers = modal.getByRole('button', { name: 'Recording actions', exact: true });
  await expect(triggers.first()).toBeDisabled();
  for (const trigger of await triggers.all()) await expect(trigger).toBeDisabled();
}

async function expectRecordingHeaderLayout(card: Locator) {
  await expect
    .poll(() =>
      card.evaluate((element) => {
        const header = element.querySelector('.run-recordings-run-header')!.getBoundingClientRect();
        const title = element.querySelector('.run-recordings-run-title')!.getBoundingClientRect();
        const timestamp = element.querySelector('.run-recordings-run-timestamp')!;
        const timestampRange = document.createRange();
        timestampRange.selectNodeContents(timestamp);
        const firstTimestampLine = timestampRange.getClientRects()[0]!;
        const status = element
          .querySelector('.run-recordings-run-title > .run-recordings-badge')
          ?.getBoundingClientRect();
        const duration = element.querySelector('.run-recordings-run-duration')!.getBoundingClientRect();
        const actions = element.querySelector('.run-recordings-actions-trigger')!.getBoundingClientRect();
        const card = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        const actionsContainer = element.querySelector<HTMLElement>('.run-recordings-run-actions')!;
        const previousDisplay = actionsContainer.style.display;
        actionsContainer.style.display = 'none';
        const heightWithoutActions = element.getBoundingClientRect().height;
        actionsContainer.style.display = previousDisplay;
        const intersectsActions = (rect: DOMRect) =>
          rect.left < actions.right &&
          rect.right > actions.left &&
          rect.top < actions.bottom &&
          rect.bottom > actions.top;
        const values = Array.from(element.querySelectorAll('.run-recordings-run-endpoint-value'));
        const controls = Array.from(
          element.querySelectorAll('.run-recordings-family-toggle, .run-recordings-diagnostic-copy'),
        );
        return {
          topRight: Math.abs(duration.top - header.top) <= 1 && Math.abs(duration.right - header.right) <= 1,
          besideTitle: title.right <= duration.left,
          statusBeforeTimestamp:
            element.classList.contains('succeeded') ||
            (!!status &&
              Math.abs(status.left - header.left) <= 1 &&
              status.right <= firstTimestampLine.left &&
              status.top < firstTimestampLine.bottom &&
              status.bottom > firstTimestampLine.top),
          actionsBelowHeader: actions.top >= header.bottom,
          actionsBottomRight:
            actions.right <= card.right &&
            card.right - actions.right <= parseFloat(style.paddingRight) + 1 &&
            actions.bottom <= card.bottom &&
            card.bottom - actions.bottom <= parseFloat(style.paddingBottom) + 1,
          noAddedHeight: Math.abs(card.height - heightWithoutActions) <= 1,
          contentClear: values.every((value) =>
            Array.from(value.getClientRects()).every((rect) => !intersectsActions(rect)),
          ),
          controlsClear: controls.every((control) => !intersectsActions(control.getBoundingClientRect())),
          fitsCard: element.scrollWidth <= element.clientWidth,
        };
      }),
    )
    .toEqual({
      topRight: true,
      besideTitle: true,
      statusBeforeTimestamp: true,
      actionsBelowHeader: true,
      actionsBottomRight: true,
      noAddedHeight: true,
      contentClear: true,
      controlsClear: true,
      fitsCard: true,
    });
}

test.describe('Run recordings modal', () => {
  // Each case owns its page, routes, fixtures and browser storage. Allow CI's
  // second worker to run cases instead of idling behind this large file.
  test.describe.configure({ mode: 'parallel' });

  for (const [pendingStatus, statusLabel] of [
    ['accepted', 'Accepted'],
    ['running', 'Running'],
    ['unknown', 'Outcome unknown'],
  ] as const) {
    test(`shows unavailable run evidence without offering an unusable replay (${pendingStatus})`, async ({ page }) => {
      const { recordingFetches } = await installRunRecordingRoutes(page, { unavailableEvidence: true, pendingStatus });
      const modal = await openRunRecordings(page);
      await selectPublishedFlow(page, modal);
      await expect(modal.getByText('Recording unavailable · Replay serialization failed')).toBeVisible();
      await expect(modal.getByText('Recording pending', { exact: true })).toBeVisible();
      await expect(modal.getByText(statusLabel, { exact: true })).toBeVisible();
      const unavailable = modal.locator('.run-recordings-run').filter({ hasText: 'Replay serialization failed' });
      await expect(unavailable.locator('.run-recordings-run-open-button')).toBeDisabled();
      const menu = await openRecordingActions(page, unavailable);
      await expect(menu.getByRole('menuitem', { name: 'Delete', exact: true })).toBeEnabled();
      await menu.press('Escape');
      await expect(unavailable.getByText('Some called-project recordings could not be confirmed.')).toBeVisible();
      const pending = modal.locator('[data-recording-id="recording-a-2"]');
      await expectRecordingHeaderLayout(pending);
      await page.setViewportSize({ width: 390, height: 720 });
      await pending.locator('.run-recordings-run-duration').scrollIntoViewIfNeeded();
      await expectRecordingHeaderLayout(pending);
      expect(recordingFetches).toHaveLength(0);
    });
  }

  test('keeps the unsearchable-attempt warning across input search continuations', async ({ page }) => {
    const { runFetches } = await installRunRecordingRoutes(page, {
      unavailableEvidence: true,
      inputSearchWindowSize: 2,
    });
    const modal = await openRunRecordings(page);
    await modal.getByRole('button', { name: 'Filter by input', exact: true }).click();
    await modal.getByLabel('Input JSON path').fill('$.foo');
    await modal.getByLabel('Value', { exact: true }).fill('bar');
    await modal.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(modal).toContainText('Search complete');
    await expect(
      modal.getByText('2 run attempts could not be searched because their recording payload is unavailable.'),
    ).toBeVisible();
    expect(runFetches.filter((url) => new URL(url).searchParams.has('inputPath')).length).toBeGreaterThan(1);
  });

  test('keeps the recordings requests idle until a session opens', async ({ page }) => {
    const unexpectedApiRequests: string[] = [];
    await page.route(
      (url) => url.pathname.startsWith('/api/'),
      (route) => {
        unexpectedApiRequests.push(new URL(route.request().url()).pathname);
        return route.abort('blockedbyclient');
      },
    );
    const { runFetches } = await installRunRecordingRoutes(page);
    let catalogLoads = 0;
    page.on('request', (request) => {
      if (new URL(request.url()).pathname.endsWith('/recordings/workflows')) catalogLoads++;
    });
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await authenticateIfNeeded(page);
    await waitForDashboardReady(page);
    expect(catalogLoads).toBe(0);
    expect(runFetches).toHaveLength(0);
    await page.getByRole('button', { name: 'Run recordings', exact: true }).click();
    const modal = page.getByTestId('run-recordings-modal');
    await expect(modal.locator('.run-recordings-run').first()).toBeVisible();
    await expect.poll(() => catalogLoads).toBe(1);
    expect(runFetches).toHaveLength(1);
    await modal.getByLabel('Close run recordings').click();
    expect(unexpectedApiRequests).toEqual([]);
  });

  test('keeps an explicitly inspected project usable after deleting its last recording', async ({ page }) => {
    await installRunRecordingRoutes(page, { latestFlowRunCount: 1 });
    const project = createRunRecordingsFixture().workflows.find(
      (workflow) => workflow.workflowId === 'workflow-b',
    )!.project;
    await page.route('**/api/workflows/tree', (route) =>
      route.fulfill({
        json: { root: '/workflows', folders: [], projects: [project] },
      }),
    );
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await authenticateIfNeeded(page);
    await waitForDashboardReady(page);
    await page.locator('.project-row', { hasText: project.name }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Inspect recordings', exact: true }).click();
    const modal = page.getByTestId('run-recordings-modal');
    await expect(modal.locator('.run-recordings-run')).toHaveCount(1);
    await deleteFirstRun(page, modal);
    await expect(modal.locator('.run-recordings-select__single-value')).toHaveText(project.name);
    await expect(modal.locator('.run-recordings-runs-title')).toHaveText('0 Runs');
    await expect(modal.getByText('No recorded runs yet.', { exact: true })).toBeVisible();
    await modal.getByRole('button', { name: 'Filter by input', exact: true }).click();
    await expect(modal.getByRole('button', { name: 'Apply', exact: true })).toBeEnabled();
  });

  test('filters while catalog and initial browsing are pending without restarting on catalog arrival', async ({
    page,
  }) => {
    const catalog = responseGate();
    const browsing = responseGate();
    let catalogLoads = 0;
    let catalogFinished = false;
    let browsingFinished = false;
    const { runFetches } = await installRunRecordingRoutes(page, {
      beforeRuns: async (url) => {
        if (!url.searchParams.has('inputPath')) {
          await browsing.promise;
          browsingFinished = true;
        }
      },
    });
    await page.route(recordingCatalogRoute, async (route) => {
      catalogLoads++;
      await catalog.promise;
      const workflows = createRunRecordingsFixture().workflows;
      await route.fulfill({
        json: {
          workflows,
          totals: { totalRuns: 14, failedRuns: 3, suspiciousRuns: 1 },
        },
      });
      catalogFinished = true;
    });
    try {
      const modal = await openRunRecordings(page);
      await expect(modal.getByRole('combobox', { name: 'Project', exact: true })).toBeVisible();
      await expect(modal.locator('.run-recordings-runs-title')).toHaveText('Runs');
      await expect(modal.getByText('No recorded runs yet.', { exact: true })).toHaveCount(0);
      await modal.getByRole('button', { name: 'Filter by input', exact: true }).click();
      await modal.getByLabel('Input JSON path').fill('$.foo');
      const value = modal.getByLabel('Value', { exact: true });
      await value.fill('bar');
      await expect(modal.getByRole('button', { name: 'Apply', exact: true })).toBeEnabled();
      await modal.getByRole('button', { name: 'Apply', exact: true }).click();
      await expect(modal).toContainText('Search complete, 3 matches found');
      expect(catalogFinished).toBe(false);
      expect(browsingFinished).toBe(false);
      const requestCount = runFetches.length;
      await value.fill('an unsubmitted edit');
      catalog.release();
      await expect.poll(() => catalogFinished).toBe(true);
      await expect(modal).toContainText('Search complete, 3 matches found');
      await expect(value).toHaveValue('an unsubmitted edit');
      await expect(value).toBeFocused();
      browsing.release();
      await expect.poll(() => browsingFinished).toBe(true);
      expect(catalogLoads).toBe(1);
      expect(runFetches.length).toBe(requestCount);
      await expect(modal).toContainText('Search complete, 3 matches found');
    } finally {
      catalog.release();
      browsing.release();
    }
  });

  test('catalog failure and retry do not block or reset an independent search', async ({ page }) => {
    const { runFetches } = await installRunRecordingRoutes(page);
    let catalogLoads = 0;
    await page.route(recordingCatalogRoute, async (route) => {
      if (++catalogLoads === 1) await route.fulfill({ status: 503, json: { error: 'Catalog unavailable' } });
      else await route.fallback();
    });
    const modal = await openRunRecordings(page);
    await expect(modal.getByRole('alert')).toContainText('Could not load projects');
    await modal.getByRole('button', { name: 'Filter by input', exact: true }).click();
    await modal.getByLabel('Input JSON path').fill('$.foo');
    await modal.getByLabel('Value', { exact: true }).fill('bar');
    await modal.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(modal).toContainText('Search complete, 3 matches found');
    const requestsBeforeRetry = runFetches.length;
    await modal.getByRole('button', { name: 'Retry loading projects', exact: true }).click();
    await expect(modal.getByRole('alert')).toHaveCount(0);
    await expect(modal).toContainText('Search complete, 3 matches found');
    await expect(modal.getByLabel('Value', { exact: true })).toHaveValue('bar');
    expect(catalogLoads).toBe(2);
    expect(runFetches.length).toBe(requestsBeforeRetry);
  });

  test('keeps the Project picker editable while its catalog loads', async ({ page }) => {
    await installRunRecordingRoutes(page);
    const catalog = responseGate();
    await page.route(recordingCatalogRoute, async (route) => {
      await catalog.promise;
      const workflows = createRunRecordingsFixture().workflows;
      const template = workflows[0]!;
      await route.fulfill({
        json: {
          workflows: [
            ...workflows,
            ...Array.from({ length: 10 }, (_, index) => ({
              ...template,
              workflowId: `extra-${index}`,
              project: { ...template.project, id: `extra-${index}`, name: `Extra project ${index}` },
              totalRuns: 0,
              failedRuns: 0,
              suspiciousRuns: 0,
            })),
          ],
          totals: { totalRuns: 14, failedRuns: 3, suspiciousRuns: 1 },
        },
      });
    });
    try {
      const modal = await openRunRecordings(page);
      const picker = modal.getByRole('combobox', { name: 'Project', exact: true });
      await expect(picker).toBeEditable({ timeout: 2000 });
      await modal.locator('.run-recordings-select__control').click();
      await picker.fill('Latest');
      catalog.release();
      const latest = modal.locator('.run-recordings-select__option', { hasText: 'Latest Flow' });
      await expect(latest).toBeVisible();
      await expect(picker).toHaveValue('Latest');
      await expect(picker).toBeFocused();
      await expect(modal.locator('.run-recordings-select__option', { hasText: 'Published Flow' })).toHaveCount(0);
      await latest.click();
      await expect(modal.locator('.run-recordings-workflow-name')).toHaveText('Latest Flow');
    } finally {
      catalog.release();
    }
  });

  test('unknown counts never imply zero available runs or completed progress', async ({ page }) => {
    await installRunRecordingRoutes(page);
    const catalog = responseGate();
    const finish = responseGate();
    let continuationStarted = false;
    await page.route(recordingCatalogRoute, async (route) => {
      await catalog.promise;
      await route.fallback();
    });
    await page.route('**/api/workflows/recordings/runs?*', async (route) => {
      const url = new URL(route.request().url());
      if (!url.searchParams.has('inputPath')) return route.fallback();
      const continuation = Number(url.searchParams.get('inputCursor')) > 0;
      if (continuation) {
        continuationStarted = true;
        await finish.promise;
      }
      await route.fulfill({
        json: {
          workflowId: '',
          page: 1,
          pageSize: 20,
          statusFilter: 'all',
          totalRuns: 0,
          hasMore: !continuation,
          runs: [],
          ...(!continuation ? { nextInputCursor: 3, inputSearchAnalyzedRuns: 3 } : {}),
        },
      });
    });
    try {
      const modal = await openRunRecordings(page);
      await modal.getByRole('button', { name: 'Filter by input', exact: true }).click();
      await modal.getByLabel('Input JSON path').fill('$.foo');
      await modal.getByLabel('Value', { exact: true }).fill('bar');
      await modal.getByRole('button', { name: 'Apply', exact: true }).click();
      await expect.poll(() => continuationStarted).toBe(true);
      await expect(modal).toContainText('Analyzed 3 runs; total not yet available');
      await expect(modal.getByRole('progressbar', { name: 'Input search progress' })).toHaveCount(0);
      await expect(modal.getByText('No available runs to analyze (100%)', { exact: true })).toHaveCount(0);
      finish.release();
      await expect(modal).toContainText('Search complete, 0 matches found');
      await expect(modal).toContainText('Analyzed 3 runs; total not yet available');
      await expect(modal.getByRole('progressbar', { name: 'Input search progress' })).toHaveCount(0);
    } finally {
      finish.release();
      catalog.release();
    }
  });

  test('a late opening catalog cannot restore counts after a confirmed deletion', async ({ page }) => {
    await installRunRecordingRoutes(page);
    const openingCatalog = responseGate();
    const stale = createRunRecordingsFixture().workflows;
    let catalogLoads = 0;
    let staleFinished = false;
    await page.route(recordingCatalogRoute, async (route) => {
      if (++catalogLoads !== 1) return route.fallback();
      await openingCatalog.promise;
      await route.fulfill({ json: { workflows: stale, totals: { totalRuns: 14, failedRuns: 3, suspiciousRuns: 1 } } });
      staleFinished = true;
    });
    try {
      const modal = await openRunRecordings(page);
      await modal.getByRole('button', { name: 'Filter by input', exact: true }).click();
      await modal.getByLabel('Input JSON path').fill('$.foo');
      await modal.getByLabel('Value', { exact: true }).fill('bar');
      await modal.getByRole('button', { name: 'Apply', exact: true }).click();
      await expect(modal).toContainText('Search complete, 3 matches found');
      await deleteFirstRun(page, modal);
      await expect(modal).toContainText('Search complete, 2 matches found');
      await expect(modal.locator('.run-recordings-runs-title')).toHaveText('13 Runs');
      openingCatalog.release();
      await expect.poll(() => staleFinished).toBe(true);
      await modal.locator('.run-recordings-selector-section .run-recordings-select__control').click();
      await expect(page.locator('.run-recordings-select__option').filter({ hasText: /^Any/ })).toContainText('13 runs');
      await expect(modal.locator('.run-recordings-runs-title')).toHaveText('13 Runs');
      expect(catalogLoads).toBe(2);
    } finally {
      openingCatalog.release();
    }
  });

  test('dismissing and reopening preserves both a pending search and its completed results', async ({ page }) => {
    const search = responseGate();
    const catalog = responseGate();
    let filteredRequests = 0;
    await installRunRecordingRoutes(page, {
      beforeRuns: async (url) => {
        if (url.searchParams.has('inputPath')) {
          filteredRequests++;
          await search.promise;
        }
      },
    });
    await page.route(recordingCatalogRoute, async (route) => {
      await catalog.promise;
      await route.fallback();
    });
    try {
      const modal = await openRunRecordings(page);
      await modal.getByRole('button', { name: 'Filter by input', exact: true }).click();
      await modal.getByLabel('Input JSON path').fill('$.foo');
      await modal.getByLabel('Value', { exact: true }).fill('bar');
      await modal.getByRole('button', { name: 'Apply', exact: true }).click();
      await expect.poll(() => filteredRequests).toBe(1);
      await page.keyboard.press('Escape');
      await expect(modal).toBeHidden();
      search.release();
      await expect(page.getByText('Found: 3', { exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'Run recordings', exact: true }).click();
      await expect(modal).toContainText('Search complete, 3 matches found');
      expect(filteredRequests).toBe(1);
      await page.keyboard.press('Escape');
      await expect(modal).toBeHidden();
      await page.getByRole('button', { name: 'Run recordings', exact: true }).click();
      await expect(modal).toContainText('Search complete, 3 matches found');
      await expect(modal.getByLabel('Value', { exact: true })).toHaveValue('bar');
      expect(filteredRequests).toBe(1);
    } finally {
      search.release();
      catalog.release();
    }
  });

  for (const empty of [false, true]) {
    test(`Inspect recordings selects the tree project${empty ? ' without recordings' : ''}`, async ({ page }) => {
      const { runFetches } = await installRunRecordingRoutes(page);
      const catalog = responseGate();
      let holdCatalog = false;
      await page.route(recordingCatalogRoute, async (route) => {
        if (holdCatalog) await catalog.promise;
        await route.fallback();
      });
      const projects = createRunRecordingsFixture().workflows.map((workflow) => workflow.project);
      const project = empty
        ? {
            ...projects[0]!,
            id: 'empty-project',
            name: 'Empty project',
            fileName: 'Empty project.rivet-project',
            relativePath: 'Empty project.rivet-project',
            absolutePath: '/workflows/Empty project.rivet-project',
          }
        : projects[0]!;
      await page.route('**/api/workflows/tree', (route) =>
        route.fulfill({
          json: { root: '/workflows', folders: [], projects: empty ? [...projects, project] : projects },
        }),
      );
      const modal = await openLatestFlowRecordings(page);
      await modal.getByRole('button', { name: /^Bad only/ }).click();
      await page.keyboard.press('Escape');
      await expect(modal).toBeHidden();
      await page.locator('.project-row', { hasText: project.name }).click({ button: 'right' });
      const menu = page.getByRole('menu', { name: `Actions for ${project.name}` });
      await expect(menu.getByRole('menuitem').nth(0)).toHaveText('Rename project');
      const inspect = menu.getByRole('menuitem', { name: 'Inspect recordings', exact: true });
      await expect(inspect).toHaveText('Inspect recordings');
      await expect(inspect.locator('svg')).toHaveCount(1);
      const loaded = page.waitForRequest((request) => {
        const url = new URL(request.url());
        return (
          url.pathname.endsWith(`/recordings/workflows/${project.id}/runs`) && url.searchParams.get('status') === 'all'
        );
      });
      holdCatalog = true;
      const requestsBeforeInspect = runFetches.length;
      try {
        if (empty) {
          await inspect.focus();
          await page.keyboard.press('Enter');
        } else {
          await inspect.click();
        }
        await expect(modal.getByRole('combobox', { name: 'Project', exact: true })).toBeVisible();
        await expect(modal.locator('.run-recordings-select__single-value')).toHaveText(project.name);
        await loaded;
        expect(runFetches.slice(requestsBeforeInspect)).toHaveLength(1);
        expect(new URL(runFetches.at(-1)!).pathname).toContain(`/workflows/${project.id}/runs`);
      } finally {
        catalog.release();
      }
      await loaded;
      await expect(menu).toBeHidden();
      await expect(modal.getByRole('combobox', { name: 'Project', exact: true })).toBeVisible();
      await modal.locator('label[for="run-recordings-workflow-select"]').click();
      await expect(modal.getByRole('combobox', { name: 'Project', exact: true })).toBeFocused();
      await expect(modal.locator('.run-recordings-selector-section .run-recordings-select__single-value')).toHaveText(
        project.name,
      );
      await expect(modal.locator('.run-recordings-runs-title')).toHaveText(empty ? '0 Runs' : '2 Runs');
      await modal.getByLabel('Close run recordings').click();
      await page.getByRole('button', { name: 'Run recordings' }).click();
      await expect(modal.locator('.run-recordings-selector-section .run-recordings-select__single-value')).toHaveText(
        'Any',
      );
    });
  }

  test('refresh keeps the changed project after Inspect recordings', async ({ page }) => {
    const { runFetches } = await installRunRecordingRoutes(page);
    const { workflows } = createRunRecordingsFixture();
    const inspected = workflows[0]!.project;
    const selected = workflows[1]!.project;
    await page.route('**/api/workflows/tree', (route) =>
      route.fulfill({ json: { root: '/workflows', folders: [], projects: [inspected] } }),
    );
    const catalog = responseGate();
    let holdCatalog = false;
    await page.route(recordingCatalogRoute, async (route) => {
      if (holdCatalog) await catalog.promise;
      await route.fallback();
    });

    await page.goto('/');
    await authenticateIfNeeded(page);
    await waitForDashboardReady(page);
    await page.locator('.project-row', { hasText: inspected.name }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Inspect recordings', exact: true }).click();
    const modal = page.getByTestId('run-recordings-modal');
    const projectName = modal.locator('.run-recordings-select__single-value');
    await expect(projectName).toHaveText(inspected.name);
    await modal.locator('.run-recordings-select__control').click();
    await page.locator('.run-recordings-select__option', { hasText: selected.name }).click();
    await expect(modal.locator('.run-recordings-runs-title')).toHaveText('12 Runs');
    const selectedRunsPath = `/api/workflows/recordings/workflows/${selected.id}/runs`;
    await expect.poll(() => runFetches.at(-1) ?? '').toContain(`${selectedRunsPath}?`);

    const requestsBeforeRefresh = runFetches.length;
    holdCatalog = true;
    try {
      const catalogStarted = page.waitForRequest(recordingCatalogRoute);
      await modal.getByRole('button', { name: 'Refresh run recordings', exact: true }).click();
      await catalogStarted;
      await expect(projectName).toHaveText(selected.name, { timeout: 5_000 });
      const catalogFinished = page.waitForResponse(recordingCatalogRoute);
      catalog.release();
      await catalogFinished;
      await expect(modal.locator('.run-recordings-runs-title')).toHaveText('12 Runs');
      await expect(projectName).toHaveText(selected.name);
      await expect
        .poll(() => runFetches.slice(requestsBeforeRefresh).map((url) => new URL(url).pathname))
        .toEqual([selectedRunsPath]);
    } finally {
      catalog.release();
    }
  });

  test('refresh resets filters and replaces an in-flight input search in the current project', async ({
    page,
  }, testInfo) => {
    const search = responseGate();
    let catalogLoads = 0;
    page.on('request', (request) => {
      if (new URL(request.url()).pathname.endsWith('/recordings/workflows')) catalogLoads += 1;
    });
    await installRunRecordingRoutes(page, {
      beforeRuns: async (url) => {
        if (url.searchParams.has('inputPath')) await search.promise;
      },
    });
    try {
      const modal = await openLatestFlowRecordings(page);
      const refresh = modal.getByRole('button', { name: 'Refresh run recordings', exact: true });
      await expect(refresh).toHaveText('');
      await expect(refresh.locator('svg')).toHaveCount(1);
      const titleBounds = await modal.locator('.run-recordings-title').boundingBox();
      const refreshBounds = await refresh.boundingBox();
      expect(refreshBounds!.x).toBeGreaterThan(titleBounds!.x + titleBounds!.width);
      expect(
        Math.abs(refreshBounds!.y + refreshBounds!.height / 2 - titleBounds!.y - titleBounds!.height / 2),
      ).toBeLessThan(1);
      await choosePageSizeTen(modal);
      await modal.getByRole('button', { name: 'Next', exact: true }).click();
      await expect(modal.locator('.run-recordings-page-status')).toHaveText('Page 2 of 2');
      await modal.getByRole('button', { name: /^Bad only/ }).click();
      await modal.getByRole('button', { name: 'Filter by input', exact: true }).click();
      await modal.getByRole('combobox', { name: 'Input JSON path' }).fill('$.foo');
      await modal.getByLabel('Value', { exact: true }).fill('bar');
      const searchStarted = page.waitForRequest((request) => new URL(request.url()).searchParams.has('inputPath'));
      await modal.getByRole('button', { name: 'Apply', exact: true }).click();
      await searchStarted;
      const previousLoads = catalogLoads;
      const dialogElement = await modal.elementHandle();
      const backdropElement = await page.getByTestId('run-recordings-modal--blanket').elementHandle();
      await refresh.click();
      await expect.poll(() => catalogLoads).toBe(previousLoads + 1);
      expect(await dialogElement!.evaluate((element) => element.isConnected)).toBe(true);
      expect(await backdropElement!.evaluate((element) => element.isConnected)).toBe(true);
      await expect(refresh).toBeFocused();
      await expect(modal.locator('.run-recordings-select__single-value')).toHaveText('Latest Flow');
      await expect(modal.getByRole('button', { name: '20', exact: true })).toHaveAttribute('aria-pressed', 'true');
      await expect(modal.getByRole('button', { name: /^All/ })).toHaveAttribute('aria-pressed', 'true');
      await expect(modal.locator('.run-recordings-page-status')).toHaveCount(0);
      await expect(modal.locator('.run-recordings-runs-title')).toHaveText('12 Runs');
      await expect(modal.getByRole('combobox', { name: 'Input JSON path' })).toHaveCount(0);
      search.release();
      await expect(modal.locator('.run-recordings-input-search-status')).toHaveCount(0);
      await expect(modal.locator('.run-recordings-runs-title')).toHaveText('12 Runs');
      await page.screenshot({ path: testInfo.outputPath('refreshed.png') });
    } finally {
      search.release();
    }
  });

  test('refresh during catalog loading starts a new read and ignores the older response', async ({ page }) => {
    await installRunRecordingRoutes(page);
    const firstLoad = responseGate();
    let catalogLoads = 0;
    await page.route(recordingCatalogRoute, async (route) => {
      const attempt = ++catalogLoads;
      if (attempt === 1) await firstLoad.promise;
      const { workflows } = createRunRecordingsFixture();
      workflows[0]!.project.name = attempt === 1 ? 'Stale catalog' : 'Fresh catalog';
      await route.fulfill({ json: { workflows } });
    });
    try {
      await page.goto('/');
      await authenticateIfNeeded(page);
      await waitForDashboardReady(page);
      await page.getByRole('button', { name: 'Run recordings', exact: true }).click();
      const modal = page.getByRole('dialog');
      await expect.poll(() => catalogLoads).toBe(1);
      await modal.getByRole('button', { name: 'Refresh run recordings', exact: true }).click();
      await expect.poll(() => catalogLoads).toBe(2);
      await expect(modal.locator('.run-recordings-runs-title')).toHaveText('14 Runs');
      firstLoad.release();
      await modal.locator('.run-recordings-select__control').click();
      await expect(page.locator('.run-recordings-select__option', { hasText: 'Fresh catalog' })).toBeVisible();
      await expect(page.locator('.run-recordings-select__option', { hasText: 'Stale catalog' })).toHaveCount(0);
    } finally {
      firstLoad.release();
    }
  });

  test('uses the live endpoint name instead of an unpublished draft rename', async ({ page }) => {
    await installRunRecordingRoutes(page);
    const { workflows } = createRunRecordingsFixture();
    workflows[1]!.project.settings.endpointName = 'renamed-draft';
    workflows[1]!.project.settings.publishedEndpointName = 'still-live';
    await page.route(recordingCatalogRoute, (route) => route.fulfill({ json: { workflows } }));
    const modal = await openLatestFlowRecordings(page);
    await expect(modal.locator('.run-recordings-workflow-field-wide')).toContainText('/workflows/still-live');
    await expect(modal.locator('.run-recordings-workflow-field-wide')).not.toContainText('renamed-draft');
    await modal.locator('.run-recordings-selector-section .run-recordings-select__control').click();
    const option = page.locator('.run-recordings-select__option', { hasText: 'Latest Flow' });
    await expect(option).toContainText('/workflows/still-live');
    await expect(option).not.toContainText('renamed-draft');
  });

  test('shows saved duration at the top right with compact keyboard-accessible recording actions', async ({ page }) => {
    const { recordingFetches } = await installRunRecordingRoutes(page, {
      latestFlowDurationMs: 95432.1,
      transformRunsPage: (response) => ({
        ...response,
        runs: response.runs.map((run) => ({
          ...run,
          endpointNameAtExecution: 'a-long-workflow-endpoint-name-that-wraps-on-narrow-cards-without-obscuring-actions',
        })),
      }),
    });
    const modal = await openLatestFlowRecordings(page);
    const card = modal.locator('.run-recordings-run').first();
    await expect(card).toHaveClass(/\bsucceeded\b/);
    await expect(modal.locator('.run-recordings-badge.succeeded')).toHaveCount(0);
    const failedCard = modal.locator('.run-recordings-run.failed').first();
    await expect(failedCard.locator('.run-recordings-badge.failed')).toBeVisible();
    await expectRecordingHeaderLayout(failedCard);
    await expect(card.locator('.run-recordings-run-duration')).toHaveText('1m 35.43s');
    await expectRecordingHeaderLayout(card);
    const actions = card.getByRole('button', { name: 'Recording actions', exact: true });
    await expect(actions).toBeVisible();
    await expect(card.getByText('Diagnostic details', { exact: true })).toHaveCount(0);
    await actions.focus();
    await actions.press('Enter');
    const menu = page.getByRole('menu', { name: 'Recording actions', exact: true });
    const items = menu.getByRole('menuitem');
    await expect(items).toHaveText(['Show diagnostic details', 'Delete']);
    await expect(items.first()).toBeFocused();
    await items.first().press('ArrowDown');
    await expect(items.last()).toBeFocused();
    await expect(items.last()).toHaveCSS('color', 'rgb(255, 155, 165)');
    await items.last().press('Escape');
    await expect(menu).toBeHidden();
    await expect(actions).toBeFocused();
    await expect(modal).toBeVisible();
    await actions.click();
    await modal.locator('.run-recordings-runs-title').click();
    await expect(menu).toBeHidden();
    await page.setViewportSize({ width: 390, height: 720 });
    await card.locator('.run-recordings-run-duration').scrollIntoViewIfNeeded();
    await expect(card.locator('.run-recordings-run-duration')).toBeInViewport();
    await expectRecordingHeaderLayout(card);
    await failedCard.locator('.run-recordings-run-duration').scrollIntoViewIfNeeded();
    await expectRecordingHeaderLayout(failedCard);
    await actions.scrollIntoViewIfNeeded();
    await actions.click();
    await expect(items.first()).toBeInViewport();
    await expect(items.last()).toBeInViewport();
    await menu.press('Escape');
    await modal.getByRole('button', { name: /^Bad only/ }).click();
    const noResultCard = modal.locator('.run-recordings-run.suspicious').first();
    await expect(noResultCard.locator('.run-recordings-badge.suspicious')).toHaveText('No final result');
    await expect(noResultCard).toContainText('The run ended without a confirmed final result.');
    await noResultCard.locator('.run-recordings-run-duration').scrollIntoViewIfNeeded();
    await expectRecordingHeaderLayout(noResultCard);
    await page.screenshot({ path: test.info().outputPath('run-duration-narrow.png') });
    expect(recordingFetches).toEqual([]);
  });

  test('a fresh session defaults to Any after closing a workflow-specific view', async ({ page }) => {
    await installRunRecordingRoutes(page);
    const modal = await openLatestFlowRecordings(page);
    await modal.getByLabel('Close run recordings').click();
    await expect(modal).toBeHidden();
    await page.getByRole('button', { name: 'Run recordings' }).click();
    await expect(modal.locator('.run-recordings-selector-section .run-recordings-select__single-value')).toHaveText(
      'Any',
    );
    await expect(modal.locator('.run-recordings-workflow-summary')).toHaveCount(0);
    await expect(modal.locator('.run-recordings-runs-title')).toHaveText('14 Runs');
  });

  test('Any remains available when no workflows have recordings', async ({ page }) => {
    await installRunRecordingRoutes(page);
    await page.route('**/api/workflows/recordings/**', async (route) => {
      const url = new URL(route.request().url());
      await route.fulfill({
        json: url.pathname.endsWith('/workflows')
          ? { workflows: [] }
          : {
              workflowId: '',
              page: 1,
              pageSize: 20,
              totalRuns: 0,
              totalRunsExact: true,
              hasMore: false,
              statusFilter: 'all',
              runs: [],
            },
      });
    });
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await authenticateIfNeeded(page);
    await waitForDashboardReady(page);
    await page.getByRole('button', { name: 'Run recordings' }).click();
    const modal = page.getByTestId('run-recordings-modal');
    await expect(modal.locator('.run-recordings-workflow-summary')).toHaveCount(0);
    await modal.locator('.run-recordings-select__control').click();
    await expect(page.locator('.run-recordings-select__option')).toHaveCount(1);
    await expect(page.locator('.run-recordings-select__option').first()).toContainText('Any');
    await page.locator('.run-recordings-select__option').first().click();
    await modal.getByRole('button', { name: /^Bad only/ }).click();
    await expect(modal.locator('.run-recordings-run')).toHaveCount(0);
  });

  test('Any is first and filters, paginates and deletes runs across workflows', async ({ page }) => {
    await installRunRecordingRoutes(page);
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await authenticateIfNeeded(page);
    await waitForDashboardReady(page);
    await page.getByRole('button', { name: 'Run recordings' }).click();
    const modal = page.getByTestId('run-recordings-modal');
    await expect(modal.locator('.run-recordings-workflow-summary')).toHaveCount(0);
    await expect(modal.locator('.run-recordings-runs-title')).toHaveText('14 Runs');
    await expect(modal.locator('.run-recordings-run').first()).toBeVisible();
    await expect(modal.locator('.run-recordings-details')).toHaveCSS('grid-template-rows', /^[\d.]+px$/);
    await modal.locator('.run-recordings-select__control').click();
    await expect(page.locator('.run-recordings-select__option').first()).toContainText('Any');
    const selectedOption = page.locator('.run-recordings-select__option--is-selected');
    await expect(selectedOption).toHaveCSS('box-shadow', 'none');
    const hoveredOption = page.locator('.run-recordings-select__option').nth(1);
    await hoveredOption.hover();
    await expect(hoveredOption).toHaveCSS('box-shadow', 'none');
    await expect(hoveredOption).toHaveCSS('background-color', 'rgba(255, 255, 255, 0.08)');
    await expect(selectedOption).toHaveCSS('background-color', 'rgba(255, 255, 255, 0.08)');
    await page.locator('.run-recordings-select__option').first().click();
    await choosePageSizeTen(modal);
    await modal.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(modal.locator('.run-recordings-run')).toHaveCount(4);
    await modal.getByRole('button', { name: /^Bad only/ }).click();
    await expect(modal.locator('.run-recordings-run')).toHaveCount(4);
    await modal.getByRole('button', { name: /^All/ }).click();
    await modal.getByRole('button', { name: 'Filter by input', exact: true }).click();
    await modal.getByPlaceholder('$.foo').fill('$.foo');
    await modal.getByPlaceholder('bar', { exact: true }).fill('bar');
    await modal.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(modal).toContainText('Search complete, 3 matches found');
    await deleteFirstRun(page, modal);
    await expect(modal).toContainText('Search complete, 2 matches found');
    await selectPublishedFlow(page, modal);
    await expect(modal.locator('.run-recordings-workflow-summary')).toBeVisible();
    await expect(modal.locator('.run-recordings-workflow-summary')).toContainText('Endpoint');
    await expect(modal.locator('.run-recordings-workflow-summary')).toContainText('Project path');
    await modal.locator('.run-recordings-selector-section .run-recordings-select__control').click();
    await page.locator('.run-recordings-select__option').first().click();
    await expect(modal.locator('.run-recordings-workflow-summary')).toHaveCount(0);
    await expect(modal).toContainText('Search complete, 2 matches found');
  });

  test('Any counts and searches retained runs whose project is missing from the tree', async ({ page }) => {
    await installRunRecordingRoutes(page, { missingSourceProject: true });
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await authenticateIfNeeded(page);
    await waitForDashboardReady(page);
    await page.getByRole('button', { name: 'Run recordings' }).click();
    const modal = page.getByTestId('run-recordings-modal');
    await expect(modal.getByRole('button', { name: /^All/ })).toContainText('14');
    await expect(modal.getByRole('button', { name: /^Bad only/ })).toContainText('4');
    await modal.getByRole('button', { name: 'Filter by input', exact: true }).click();
    await modal.getByPlaceholder('$.foo').fill('$.foo');
    await modal.getByPlaceholder('bar', { exact: true }).fill('bar');
    await modal.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(modal).toContainText('Search complete, 3 matches found');
    await expect(modal).toContainText('14 of 14');
    await deleteFirstRun(page, modal);
    await expect(modal.getByRole('button', { name: /^All/ })).toContainText('13');
    await expect(modal).toContainText('13 of 13');
  });

  test('keeps the Project picker in the header and filters in a responsive left panel', async ({ page }) => {
    await installRunRecordingRoutes(page);
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await authenticateIfNeeded(page);
    await waitForDashboardReady(page);
    await page.getByRole('button', { name: 'Run recordings', exact: true }).click();
    const modal = page.getByTestId('run-recordings-modal');
    const header = modal.locator('.run-recordings-header-row');
    const sidebar = modal.getByRole('complementary', { name: 'Recording filters' });
    const footer = modal.locator('.run-recordings-footer');
    await expect(header.getByRole('combobox', { name: 'Project', exact: true })).toBeVisible();
    await expect(
      modal.getByText('Choose Any or a project, filter its run history, and open any recording in the editor.'),
    ).toHaveCount(0);
    await expect(sidebar.getByRole('group', { name: 'Filter runs', exact: true })).toBeVisible();
    await expect(footer.getByRole('group', { name: 'Runs per page', exact: true })).toBeInViewport({ ratio: 1 });
    await expect(sidebar.getByRole('group', { name: 'Runs per page', exact: true })).toHaveCount(0);
    await choosePageSizeTen(modal);
    await expect(footer.getByRole('navigation', { name: 'Recording pages' })).toBeInViewport({ ratio: 1 });
    await modal.screenshot({ path: test.info().outputPath('run-recordings-sidebar-closed.png') });
    await sidebar.getByRole('button', { name: 'Filter by input', exact: true }).click();
    await expect(sidebar.getByRole('button', { name: 'Filter by input', exact: true })).toHaveCount(0);
    const filter = sidebar.getByRole('form', { name: 'Filter by input' });
    await expect(filter.getByRole('heading', { name: 'Filter by input' })).toBeVisible();
    await expect(filter.getByRole('button', { name: 'Close input filter' })).toBeVisible();
    await expect(sidebar.getByLabel('Input JSON path')).toBeVisible();
    await expect(sidebar.getByRole('button', { name: 'Apply', exact: true })).toBeVisible();
    const layout = () =>
      modal.evaluate((element) => {
        const label = element.querySelector('label[for="run-recordings-workflow-select"]')!.getBoundingClientRect();
        const control = element
          .querySelector('.run-recordings-selector-section .run-recordings-select__control')!
          .getBoundingClientRect();
        const title = element.querySelector('.run-recordings-title')!.getBoundingClientRect();
        const header = element.querySelector('.run-recordings-header-row')!.getBoundingClientRect();
        const filters = element.querySelector('.run-recordings-sidebar')!;
        const filtersRect = filters.getBoundingClientRect();
        const results = element.querySelector('.run-recordings-runs-panel')!.getBoundingClientRect();
        const footerElement = element.querySelector('.run-recordings-footer')!;
        const footer = footerElement.getBoundingClientRect();
        const footerStyle = getComputedStyle(footerElement);
        const listElement = element.querySelector('.run-recordings-list')!;
        const list = listElement.getBoundingClientRect();
        const card = listElement.querySelector('.run-recordings-run')!.getBoundingClientRect();
        const pagination = footerElement.querySelector('.run-recordings-pagination-footer')!.getBoundingClientRect();
        const pageSize = footerElement.querySelector('.run-recordings-page-size')!.getBoundingClientRect();
        return {
          inlinePicker:
            label.right < control.left && Math.abs(label.top + label.height / 2 - control.top - control.height / 2) < 1,
          belowTitle: control.top >= title.bottom + 8,
          aboveDivider: control.bottom <= header.bottom - 10,
          besideResults: filtersRect.right + 8 <= results.left,
          aboveResults: filtersRect.bottom <= results.top,
          filtersFit: filters.scrollWidth <= filters.clientWidth,
          footerAtBottom: Math.abs(footer.bottom - element.getBoundingClientRect().bottom) < 2,
          footerControlsAligned:
            Math.abs(pageSize.left - footer.left - parseFloat(footerStyle.paddingLeft)) < 1 &&
            Math.abs(pagination.right - footer.right + parseFloat(footerStyle.paddingRight)) < 1,
          footerFits: footerElement.scrollWidth <= footerElement.clientWidth,
          listHasVerticalSpace: list.top - header.bottom >= 8 && footer.top - list.bottom >= 8,
          scrollbarSeparated: list.left + listElement.clientWidth - card.right >= 6,
        };
      });
    await expect.poll(layout).toMatchObject({
      inlinePicker: true,
      belowTitle: true,
      aboveDivider: true,
      besideResults: true,
      filtersFit: true,
      footerAtBottom: true,
      footerControlsAligned: true,
      footerFits: true,
      listHasVerticalSpace: true,
      scrollbarSeparated: true,
    });
    const list = modal.locator('.run-recordings-list');
    await list.hover();
    await page.mouse.wheel(0, 2000);
    await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    await expect(footer.getByRole('navigation', { name: 'Recording pages' })).toBeInViewport({ ratio: 1 });
    await expect
      .poll(layout)
      .toMatchObject({ listHasVerticalSpace: true, scrollbarSeparated: true, footerAtBottom: true });
    await expect
      .poll(() =>
        list.evaluate((element) => {
          element.scrollTop = element.scrollHeight;
          const cards = element.querySelectorAll('.run-recordings-run');
          const lastCard = cards[cards.length - 1];
          const footer = element
            .closest('[data-testid="run-recordings-modal"]')!
            .querySelector('.run-recordings-footer')!;
          return footer.getBoundingClientRect().top - (lastCard?.getBoundingClientRect().bottom ?? Infinity);
        }),
      )
      .toBeGreaterThanOrEqual(8);
    await modal.screenshot({ path: test.info().outputPath('run-recordings-list-bottom.png') });
    await list.evaluate((element) => {
      element.scrollTop = 0;
    });
    await modal.screenshot({ path: test.info().outputPath('run-recordings-sidebar.png') });
    await header.getByRole('combobox', { name: 'Project', exact: true }).fill('Latest Flow');
    await page.locator('.run-recordings-select__option').filter({ hasText: 'Latest Flow' }).click();
    await expect(sidebar.locator('.run-recordings-workflow-summary')).toBeVisible();
    await expect(modal.locator('.run-recordings-run').first()).toBeVisible();
    await page.setViewportSize({ width: 390, height: 800 });
    await expect.poll(layout).toMatchObject({
      inlinePicker: true,
      belowTitle: true,
      aboveDivider: true,
      aboveResults: true,
      filtersFit: true,
      footerAtBottom: true,
      footerControlsAligned: true,
      footerFits: true,
    });
    await expect(footer.getByRole('group', { name: 'Runs per page', exact: true })).toBeInViewport({ ratio: 1 });
    await header.scrollIntoViewIfNeeded();
    await modal.screenshot({ path: test.info().outputPath('run-recordings-sidebar-narrow.png') });
  });

  test('closing the input filter cancels its search and restores the unfiltered list', async ({ page }) => {
    const continuation = responseGate();
    await installRunRecordingRoutes(page, {
      latestFlowRunCount: 30,
      beforeRuns: async (url) => {
        if (url.searchParams.has('inputAfter')) await continuation.promise;
      },
    });
    const modal = await openLatestFlowRecordings(page, 30);
    await choosePageSizeTen(modal, 3);
    const openFilter = modal.getByRole('button', { name: 'Filter by input', exact: true });
    await openFilter.focus();
    await openFilter.press('Enter');
    await expect(modal.getByRole('button', { name: 'Close input filter' })).toBeFocused();
    await modal.getByLabel('Input JSON path').fill('$.foo');
    await modal.getByLabel('Value', { exact: true }).fill('bar');
    try {
      await modal.getByRole('button', { name: 'Apply', exact: true }).click();
      await expect(modal.getByRole('button', { name: 'Stop search' })).toBeVisible();
      await modal.getByRole('button', { name: 'Close input filter' }).press('Enter');
      await expect(modal.getByRole('form', { name: 'Filter by input' })).toHaveCount(0);
      await expect(openFilter).toBeFocused();
      await expect(modal.locator('.run-recordings-page-status')).toHaveText('Page 1 of 3');
      await expect(modal.locator('[data-recording-id="recording-b-1"]')).toBeVisible();
    } finally {
      continuation.release();
    }
    await openFilter.click();
    await expect(modal.getByLabel('Input JSON path')).toHaveValue('$.foo');
    await expect(modal.getByLabel('Value', { exact: true })).toHaveValue('bar');
    await expect(modal.locator('.run-recordings-input-search-status')).toHaveCount(0);
  });

  test('workflow details and recording controls remain reachable on a narrow screen', async ({ page }) => {
    await page.setViewportSize({ width: 700, height: 800 });
    await installRunRecordingRoutes(page);
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await authenticateIfNeeded(page);
    await waitForDashboardReady(page);
    await page.getByRole('button', { name: 'Run recordings' }).click();
    const modal = page.getByTestId('run-recordings-modal');
    const scrollModal = async (delta: number) => {
      await modal.locator('.run-recordings-content').hover({ position: { x: 10, y: 10 } });
      await page.mouse.wheel(0, delta);
    };
    const pageSize = modal.getByRole('group', { name: 'Runs per page' });
    await expect(pageSize).toBeInViewport({ ratio: 1 });
    await expect(modal.locator('.run-recordings-workflow-summary')).toHaveCount(0);
    await choosePageSizeTen(modal);
    await scrollModal(2000);
    await expect(modal.locator('.run-recordings-pagination-footer')).toBeInViewport({ ratio: 1 });
    await expect(pageSize).toBeInViewport({ ratio: 1 });
    await scrollModal(-2000);
    await modal.locator('.run-recordings-selector-section .run-recordings-select__control').click();
    await page.locator('.run-recordings-select__option', { hasText: 'Latest Flow' }).click();
    await expect(modal.locator('.run-recordings-workflow-summary')).toBeVisible();
    await scrollModal(2000);
    await expect(modal.locator('.run-recordings-pagination-footer')).toBeInViewport({ ratio: 1 });
    await scrollModal(-2000);
    await modal.getByRole('button', { name: 'Filter by input' }).click();
    await scrollModal(400);
    await expect(modal.getByRole('button', { name: 'Apply', exact: true })).toBeInViewport({ ratio: 1 });
    await scrollModal(2000);
    await expect(modal.locator('.run-recordings-pagination-footer')).toBeInViewport({ ratio: 1 });
    await scrollModal(-2000);
    await modal.locator('.run-recordings-selector-section .run-recordings-select__control').click();
    await page.locator('.run-recordings-select__option').first().click();
    await expect(modal.locator('.run-recordings-workflow-summary')).toHaveCount(0);
    await scrollModal(2000);
    await expect(modal.locator('.run-recordings-pagination-footer')).toBeInViewport({ ratio: 1 });
  });

  test('stale catalog counts do not pull Any pagination back to an earlier page', async ({ page }) => {
    await installRunRecordingRoutes(page, { latestFlowRunCount: 30, staleCatalog: true });
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await authenticateIfNeeded(page);
    await waitForDashboardReady(page);
    await page.getByRole('button', { name: 'Run recordings' }).click();
    const modal = page.getByTestId('run-recordings-modal');
    await choosePageSizeTen(modal, 4);
    await modal.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(modal.locator('.run-recordings-page-status')).toHaveText('Page 2 of 4');
    await modal.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(modal.locator('.run-recordings-page-status')).toHaveText('Page 3 of 4');
    await modal.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(modal.locator('.run-recordings-page-status')).toHaveText('Page 4 of 4');
    await expect(modal.locator('.run-recordings-run')).toHaveCount(2);
  });

  for (const runCount of [5, 30]) {
    test(`stale catalog counts do not falsify search progress after ${runCount} workflow runs`, async ({ page }) => {
      await installRunRecordingRoutes(page, { latestFlowRunCount: runCount, staleCatalog: true });
      await page.goto('/', { waitUntil: 'domcontentloaded' });
      await authenticateIfNeeded(page);
      await waitForDashboardReady(page);
      await page.getByRole('button', { name: 'Run recordings' }).click();
      const modal = page.getByTestId('run-recordings-modal');
      await modal.getByRole('button', { name: 'Filter by input' }).click();
      await modal.getByLabel('Input JSON path').fill('$.foo');
      await modal.getByLabel('Value').fill('bar');
      await modal.getByRole('button', { name: 'Apply' }).click();
      await expect(modal.locator('.run-recordings-input-search-status')).toContainText('Search complete');
      await expect(modal.getByRole('progressbar')).toHaveAttribute(
        'aria-valuetext',
        `Analyzed ${runCount + 2} of ${runCount + 2} available runs (100%)`,
      );
    });
  }

  test('remembers applied input paths without duplicates and supports selection and permanent deletion', async ({
    page,
  }, testInfo) => {
    await installRunRecordingRoutes(page);
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await authenticateIfNeeded(page);
    await waitForDashboardReady(page);
    await page.getByRole('button', { name: 'Run recordings' }).click();
    const modal = page.getByTestId('run-recordings-modal');
    await modal.getByRole('button', { name: 'Filter by input' }).click();
    const path = modal.getByRole('combobox', { name: 'Input JSON path' });
    const apply = modal.getByRole('button', { name: 'Apply', exact: true });
    const history = modal.getByRole('dialog', { name: 'Saved input JSON paths' });
    await path.fill('not-a-path');
    await apply.click();
    await expect(modal.locator('.run-recordings-input-filter-error')).toHaveText('JSON path must start with $');
    await path.click();
    await expect(history).toHaveCount(0);
    await modal.getByLabel('Value', { exact: true }).fill('bar');
    for (const value of [' $.foo ', '$.foo', '$.missing']) {
      await path.fill(value);
      await apply.click();
      await expect(modal.locator('.run-recordings-input-search-status')).toContainText('Search complete');
    }
    await path.click();
    await expect(history.locator('.run-recordings-input-path-select')).toHaveText(['$.missing', '$.foo']);
    await page.screenshot({ path: testInfo.outputPath('input-path-history.png') });
    await history.getByRole('button', { name: '$.foo', exact: true }).click();
    await expect(path).toHaveValue('$.foo');
    await expect(history).toHaveCount(0);
    // Choosing a suggestion only edits the draft; it does not start another search.
    await expect(modal.locator('.run-recordings-input-search-status')).toContainText('0 matches found');
    await path.press('ArrowDown');
    await expect(history.getByRole('button', { name: '$.missing', exact: true })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(path).toBeFocused();
    await expect(history).toHaveCount(0);
    await path.click();
    await history.getByRole('button', { name: 'Delete saved path $.missing', exact: true }).click();
    await expect(path).toHaveValue('$.foo');
    await expect(history.locator('.run-recordings-input-path-select')).toHaveText(['$.foo']);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForDashboardReady(page);
    await page.getByRole('button', { name: 'Run recordings' }).click();
    await modal.getByRole('button', { name: 'Filter by input' }).click();
    await path.click();
    await expect(history.locator('.run-recordings-input-path-select')).toHaveText(['$.foo']);
    await selectPublishedFlow(page, modal);
    await path.click();
    await expect(history.locator('.run-recordings-input-path-select')).toHaveText(['$.foo']);
    await history.getByRole('button', { name: 'Delete saved path $.foo', exact: true }).click();
    await expect(history).toHaveCount(0);
    await expect(path).toBeFocused();
  });

  test('input path history remains usable when browser storage writes are denied', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('rivet.run-recordings.input-path-history.v1', JSON.stringify(['$.old']));
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (
          key === 'rivet.run-recordings.input-path-history.v1' &&
          localStorage.getItem('history-write-enabled') !== '1'
        ) {
          throw new Error('Storage denied');
        }
        original.call(this, key, value);
      };
    });
    await installRunRecordingRoutes(page);
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await authenticateIfNeeded(page);
    await waitForDashboardReady(page);
    await page.getByRole('button', { name: 'Run recordings' }).click();
    const modal = page.getByTestId('run-recordings-modal');
    await modal.getByRole('button', { name: 'Filter by input' }).click();
    const path = modal.getByRole('combobox', { name: 'Input JSON path' });
    await path.fill('$.foo');
    await modal.getByLabel('Value', { exact: true }).fill('bar');
    await modal.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(modal.locator('.run-recordings-input-search-status')).toContainText('Search complete');
    await path.click();
    const history = modal.getByRole('dialog', { name: 'Saved input JSON paths' });
    await expect(history.locator('.run-recordings-input-path-select')).toHaveText(['$.foo', '$.old']);
    await expect(history.getByRole('button', { name: '$.foo', exact: true })).toBeVisible();
    await history.getByRole('button', { name: 'Delete saved path $.foo', exact: true }).click();
    await history.getByRole('button', { name: 'Delete saved path $.old', exact: true }).click();
    await expect(history).toHaveCount(0);
    await modal.getByLabel('Value', { exact: true }).click();
    await path.click();
    await expect(history).toHaveCount(0);
    await expect(path).toHaveValue('$.foo');
    await modal.getByLabel('Close run recordings').click();
    await page.getByRole('button', { name: 'Run recordings' }).click();
    await modal.getByRole('button', { name: 'Filter by input' }).click();
    await path.click();
    await expect(history).toHaveCount(0);
    await page.evaluate(() => localStorage.setItem('history-write-enabled', '1'));
    await modal.getByLabel('Value', { exact: true }).click();
    await path.click();
    await expect(history).toHaveCount(0);
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem('rivet.run-recordings.input-path-history.v1')))
      .toBe('[]');
  });

  test('pending input path edits preserve unrelated changes from another browser tab', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('rivet.run-recordings.input-path-history.v1', JSON.stringify(['$.base']));
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (
          key === 'rivet.run-recordings.input-path-history.v1' &&
          localStorage.getItem('history-write-enabled') !== '1'
        ) {
          throw new Error('Storage denied');
        }
        original.call(this, key, value);
      };
    });
    const openFilter = async (target: Page) => {
      await installRunRecordingRoutes(target);
      await target.goto('/', { waitUntil: 'domcontentloaded' });
      await authenticateIfNeeded(target);
      await waitForDashboardReady(target);
      await target.getByRole('button', { name: 'Run recordings' }).click();
      const modal = target.getByTestId('run-recordings-modal');
      await modal.getByRole('button', { name: 'Filter by input' }).click();
      await modal.getByLabel('Value', { exact: true }).fill('bar');
      return modal;
    };
    const modal = await openFilter(page);
    const path = modal.getByRole('combobox', { name: 'Input JSON path' });
    await path.fill('$.foo');
    await modal.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(modal.locator('.run-recordings-input-search-status')).toContainText('Search complete');
    const other = await page.context().newPage();
    try {
      const otherModal = await openFilter(other);
      const otherPath = otherModal.getByRole('combobox', { name: 'Input JSON path' });
      await otherPath.fill('$.remote');
      await otherModal.getByRole('button', { name: 'Apply', exact: true }).click();
      await expect(otherModal.locator('.run-recordings-input-search-status')).toContainText('Search complete');
      await otherPath.click();
      await otherModal.getByRole('button', { name: 'Delete saved path $.base', exact: true }).click();
      await path.click();
      const history = modal.getByRole('dialog', { name: 'Saved input JSON paths' });
      await expect(history.locator('.run-recordings-input-path-select')).toHaveText(['$.foo', '$.remote']);
      await page.evaluate(() => localStorage.setItem('history-write-enabled', '1'));
      await modal.getByLabel('Value', { exact: true }).click();
      await path.click();
      await expect
        .poll(() => other.evaluate(() => localStorage.getItem('rivet.run-recordings.input-path-history.v1')))
        .toBe('["$.foo","$.remote"]');
    } finally {
      await other.close();
    }
  });

  test('long input path history can be focused and scrolled without dismissing the dropdown', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem(
        'rivet.run-recordings.input-path-history.v1',
        JSON.stringify(Array.from({ length: 40 }, (_, index) => `$.field_${index}`)),
      );
    });
    await installRunRecordingRoutes(page);
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await authenticateIfNeeded(page);
    await waitForDashboardReady(page);
    await page.getByRole('button', { name: 'Run recordings' }).click();
    const modal = page.getByTestId('run-recordings-modal');
    await modal.getByRole('button', { name: 'Filter by input' }).click();
    const path = modal.getByRole('combobox', { name: 'Input JSON path' });
    await path.click();
    const history = modal.getByRole('dialog', { name: 'Saved input JSON paths' });
    await history.click({ position: { x: 2, y: 2 } });
    await expect(history).toBeFocused();
    await history.hover();
    await page.mouse.wheel(0, 2000);
    const lastPath = history.getByRole('button', { name: '$.field_39', exact: true });
    await expect(lastPath).toBeInViewport();
    await lastPath.click();
    await expect(path).toHaveValue('$.field_39');
    await expect(history).toHaveCount(0);
  });

  test('a failed deletion stops an interrupted input search without losing its results', async ({ page }) => {
    const continuation = responseGate();
    await installRunRecordingRoutes(page, {
      latestFlowRunCount: 30,
      beforeRuns: async (url) => {
        if (url.searchParams.has('inputAfter')) await continuation.promise;
      },
      beforeDelete: async () => 500,
    });
    const modal = await openLatestFlowRecordings(page, 30);
    await choosePageSizeTen(modal, 3);
    await modal.getByRole('button', { name: 'Filter by input' }).click();
    await modal.getByLabel('Input JSON path').fill('$.foo');
    await modal.getByLabel('Value').fill('bar');
    await modal.getByRole('button', { name: 'Apply' }).click();
    try {
      await expect(modal.getByRole('button', { name: 'Stop search' })).toBeVisible();
      await expect(modal.locator('.run-recordings-run')).toHaveCount(2);
      await deleteFirstRun(page, modal);
      await expect(modal.locator('.run-recordings-error')).toContainText('Delayed deletion failed');
      await expect(modal.locator('.run-recordings-input-search-status')).toContainText(
        'Search stopped, 2 matches found',
      );
      await expect(modal.getByRole('button', { name: 'Stop search' })).toHaveCount(0);
      await expect(modal.locator('.run-recordings-run')).toHaveCount(2);
      await expect(modal.getByRole('button', { name: 'Apply' })).toBeEnabled();
      await expect(modal.locator('.run-recordings-runs-title')).toHaveText('30 Runs');
    } finally {
      continuation.release();
    }
  });

  test('called-project diagnostics are collapsed and copy the execution correlation ID without opening playback', async ({
    page,
  }) => {
    const { recordingFetches } = await installRunRecordingRoutes(page, {
      subgraphRun: true,
      transformSubRunPage: (response) => ({
        ...response,
        runs: response.runs.map((run) => ({
          ...run,
          sourceProjectRelativePath: 'Folder/Called project.rivet-project',
        })),
      }),
    });
    const modal = await openLatestFlowRecordings(page);
    await selectPublishedFlow(page, modal);
    await expect(modal.locator('.run-recordings-family-context')).toContainText('Primary run is not identified');
    await modal.getByRole('button', { name: 'Show sub-runs', exact: true }).click();
    const run = modal.locator('.run-recordings-sub-run');
    await expect(run).toContainText('Subgraph · Local editor');
    await expect(run.locator('.run-recordings-run-endpoint').filter({ hasText: 'Called graph:' })).toContainText(
      'Called graph: Extract facts',
    );
    const details = run.getByRole('region', { name: 'Diagnostic details', exact: true });
    const path = details.getByText('Path: Folder/Called project', { exact: true });
    const correlation = details.getByText('rvt-related-example-12345', { exact: true });
    const copy = details.getByRole('button', { name: 'Copy execution correlation ID', exact: true });
    await expect(details).toHaveCount(0);
    await expect(path).toBeHidden();
    await expect(correlation).toBeHidden();
    await expect(copy).toBeHidden();
    await showRecordingDiagnostics(page, run);
    await expect(path).toBeVisible();
    await expect(correlation).toBeVisible();
    await expect(details).toContainText('Execution correlation ID: rvt-related-example-12345');
    await expect(copy).toHaveText('Copy');

    // Keep clipboard ownership within this page so parallel browser tests do
    // not race over the operating system's clipboard.
    await page.evaluate(() => {
      let copied = '';
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (value: string) => {
            copied = value;
          },
          readText: async () => copied,
        },
      });
    });
    await copy.click();
    await expect(details.getByRole('status')).toHaveText('Copied');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('rvt-related-example-12345');

    // Denied Clipboard API access must be recoverable, including on HTTP
    // deployments where the API is absent altogether.
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async () => {
            throw new Error('Clipboard denied');
          },
        },
      });
      document.execCommand = () => false;
    });
    await copy.click();
    await expect(details.getByRole('status')).toHaveText('Could not copy. Select and copy the ID manually.');
    await expect(copy).toBeFocused();
    await expect(page.locator('textarea')).toHaveCount(0);
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
      document.execCommand = (command: string) => {
        const input = document.activeElement;
        return (
          command === 'copy' && input instanceof HTMLTextAreaElement && input.value === 'rvt-related-example-12345'
        );
      };
    });
    await copy.press('Space');
    await expect(details.getByRole('status')).toHaveText('Copied');
    await expect(copy).toBeFocused();
    await expect(page.locator('textarea')).toHaveCount(0);
    const menu = await openRecordingActions(page, run);
    await menu.getByRole('menuitem', { name: 'Hide diagnostic details', exact: true }).click();
    await expect(details).toHaveCount(0);
    await expect(path).toBeHidden();
    await expect(copy).toBeHidden();
    await expect(run).toBeVisible();
    expect(recordingFetches).toEqual([]);
  });

  test('a context group uses its child anchor even when one ambiguous primary shares the page', async ({ page }) => {
    const { runFetches } = await installRunRecordingRoutes(page, { relatedSubgraphRuns: true });
    const fixture = createRunRecordingsFixture();
    const root = fixture.runsByWorkflow.get('workflow-a')![0]!;
    const child = fixture.runsByWorkflow.get('workflow-b')![0]!;
    root.executionIdentity = { surface: 'workflow_endpoint', correlationId: 'rvt-root-caller-12345' };
    child.executionIdentity = { surface: 'subgraph_project', correlationId: 'rvt-root-caller-12345' };
    // The other primary is outside this page. The API's global ambiguity check
    // keeps this child context separate from the one primary visible here.
    await page.route('**/api/workflows/recordings/workflows/workflow-a/runs?*', (route) =>
      route.fulfill({
        json: {
          workflowId: 'workflow-a',
          page: 1,
          pageSize: 20,
          totalRuns: 2,
          hasMore: false,
          statusFilter: 'all',
          runs: [root, { ...child, familyContext: true }],
        },
      }),
    );
    const modal = await openLatestFlowRecordings(page);
    await selectPublishedFlow(page, modal);
    await expect(modal.locator('.run-recordings-family-context')).toHaveCount(1);
    await modal.getByRole('button', { name: 'Show sub-runs', exact: true }).click();
    await expect(modal.getByRole('button', { name: 'Hide 1 sub-run', exact: true })).toBeVisible();
    await expect(modal.locator('.run-recordings-sub-run')).toHaveCount(1);
    const requests = runFetches.map((url) => new URL(url)).filter((url) => url.pathname.endsWith('/sub-runs'));
    expect(requests).toHaveLength(1);
    expect(requests[0]!.pathname).toContain('/recording-b-1/sub-runs');
    expect(requests[0]!.searchParams.get('context')).toBe('all');
  });

  for (const hasSubRuns of [false, true, undefined]) {
    test(`root disclosure respects retained child presence: ${String(hasSubRuns)}`, async ({ page }) => {
      const { runFetches, recordingFetches } = await installRunRecordingRoutes(page, { relatedSubgraphRuns: true });
      const fixture = createRunRecordingsFixture();
      const root = fixture.runsByWorkflow.get('workflow-a')![0]!;
      await page.route('**/api/workflows/recordings/workflows/workflow-a/runs?*', (route) =>
        route.fulfill({
          json: {
            workflowId: 'workflow-a',
            page: 1,
            pageSize: 20,
            totalRuns: 1,
            hasMore: false,
            statusFilter: 'all',
            runs: [
              {
                ...root,
                hasSubRuns,
                executionIdentity: { surface: 'workflow_endpoint', correlationId: 'rvt-root-caller-12345' },
              },
            ],
          },
        }),
      );
      const modal = await openLatestFlowRecordings(page);
      await selectPublishedFlow(page, modal);
      const row = modal.locator('[data-recording-id="recording-a-1"]');
      await expect(row).toBeVisible();
      const toggle = row.getByRole('button', { name: 'Show sub-runs', exact: true });
      if (hasSubRuns === false) {
        await expect(toggle).toHaveCount(0);
        expect(runFetches.filter((url) => url.includes('/sub-runs?'))).toEqual([]);
      } else {
        await toggle.click();
        await expect(row.getByRole('button', { name: 'Hide 1 sub-run', exact: true })).toBeVisible();
      }
      expect(recordingFetches).toEqual([]);
    });
  }

  test('an empty lazy discovery removes the root disclosure on older servers', async ({ page }) => {
    await installRunRecordingRoutes(page, { relatedSubgraphRuns: true });
    await page.route('**/api/workflows/recordings/recording-a-1/sub-runs?*', (route) =>
      route.fulfill({
        json: {
          workflowId: 'recording-a-1',
          page: 1,
          pageSize: 100,
          totalRuns: 0,
          hasMore: false,
          statusFilter: 'all',
          runs: [],
        },
      }),
    );
    const modal = await openLatestFlowRecordings(page);
    await selectPublishedFlow(page, modal);
    const root = modal.locator('[data-recording-id="recording-a-1"]');
    await root.getByRole('button', { name: 'Show sub-runs', exact: true }).click();
    await expect(root.locator('.run-recordings-family-toggle')).toHaveCount(0);
    await expect(root.locator('.run-recordings-run-open-button')).toBeEnabled();
  });

  test('root recordings unfold linked sub-runs without opening the primary replay', async ({ page }) => {
    const { recordingFetches } = await installRunRecordingRoutes(page, { relatedSubgraphRuns: true });
    const modal = await openLatestFlowRecordings(page);
    await selectPublishedFlow(page, modal);
    const root = modal.locator('[data-recording-id="recording-a-1"]');
    const child = modal.locator('[data-recording-id="recording-b-1"]');
    await expect(root).not.toContainText('Execution correlation ID:');
    await expect(root.getByRole('button', { name: 'Copy execution correlation ID', includeHidden: true })).toHaveCount(
      0,
    );
    const rootDetails = root.getByRole('region', { name: 'Diagnostic details', exact: true });
    await expect(rootDetails.getByText('Path: Unknown', { exact: true })).toBeHidden();
    await expect(modal).not.toContainText('Recording scope');
    await expect(modal).not.toContainText('This project and related called-project Subgraph runs');
    const toggle = root.getByRole('button', { name: 'Show sub-runs', exact: true });
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(child).toHaveCount(0);
    await toggle.focus();
    await toggle.press('Enter');
    await expect(root.getByRole('button', { name: 'Hide 1 sub-run' })).toHaveAttribute('aria-expanded', 'true');
    await expect(child).toHaveClass(/run-recordings-sub-run/);
    await expect(child.locator('.run-recordings-run-title')).not.toContainText('Sub-run');
    await expect(modal.getByRole('group', { name: 'Sub-run sorting' })).toHaveCount(0);
    await expect(child.getByText('rvt-root-caller-12345', { exact: true })).toBeHidden();
    await showRecordingDiagnostics(page, root);
    await expect(rootDetails.getByText('Path: Unknown', { exact: true })).toBeVisible();
    await showRecordingDiagnostics(page, child);
    await expect(child.getByText('rvt-root-caller-12345', { exact: true })).toBeVisible();
    await expect
      .poll(() =>
        modal.evaluate((element) => {
          const rootBox = element.querySelector('[data-recording-id="recording-a-1"]')!.getBoundingClientRect();
          const childBox = element.querySelector('[data-recording-id="recording-b-1"]')!.getBoundingClientRect();
          const line = element.querySelector('.run-recordings-sub-run-connector')!.getBoundingClientRect();
          const nextPrimary = element.querySelector('[data-recording-id="recording-a-2"]')!.getBoundingClientRect();
          return {
            lineAlignedToParent: Math.abs(line.left - rootBox.left) <= 1,
            onlyConnectorGutter: Math.abs(childBox.left - line.left - 14) <= 1,
            belowRoot: childBox.y > rootBox.bottom,
            familyGap: Math.abs(nextPrimary.top - childBox.bottom - 32) <= 1,
            lineEndsAtCard: Math.abs(line.bottom - childBox.bottom) <= 1,
          };
        }),
      )
      .toEqual({
        lineAlignedToParent: true,
        onlyConnectorGutter: true,
        belowRoot: true,
        familyGap: true,
        lineEndsAtCard: true,
      });
    expect(recordingFetches).toEqual([]);
    await root.getByRole('button', { name: 'Hide 1 sub-run' }).press('Space');
    await expect(child).toHaveCount(0);
    await root.getByRole('button', { name: 'Show 1 sub-run' }).click();
    await child.locator('.run-recordings-run-open-button').click();
    await expect(modal).toBeHidden();
    expect(recordingFetches).toEqual(['recording-b-1']);
    await page.getByRole('button', { name: 'Run recordings', exact: true }).click();
    await expect(modal).toBeVisible();
    await expect(child).toBeVisible();
    await expect(root.getByRole('button', { name: 'Hide 1 sub-run' })).toHaveAttribute('aria-expanded', 'true');
    await modal.getByLabel('Close run recordings').click();
    await page.getByRole('button', { name: 'Run recordings', exact: true }).click();
    await modal.locator('.run-recordings-selector-section .run-recordings-select__control').click();
    await page.locator('.run-recordings-select__option', { hasText: 'Published Flow' }).click();
    await expect(root.getByRole('button', { name: 'Show sub-runs' })).toHaveAttribute('aria-expanded', 'false');
    await expect(child).toHaveCount(0);
  });

  test('run cards split project details and retain family sorting until the recordings session resets', async ({
    page,
  }) => {
    const { runFetches, recordingFetches } = await installRunRecordingRoutes(page, {
      relatedSubgraphRuns: true,
      relatedSubgraphRunCount: 103,
      transformRunsPage: (response) => ({
        ...response,
        runs: response.runs.map((run) => ({
          ...run,
          sourceProjectName: 'Root display title',
          sourceProjectRelativePath: 'Folder/Root file.rivet-project',
        })),
      }),
      transformSubRunPage: (response) => ({
        ...response,
        runs: response.runs.map((run) => {
          const index = run.id === 'recording-b-1' ? 0 : Number(run.id.replace('related-child-', ''));
          return {
            ...run,
            createdAt: new Date(Date.UTC(2026, 9, 19, 10, 0, 103 - index)).toISOString(),
            sourceProjectName: index === 0 ? 'Alpha project' : index === 102 ? 'Zulu project' : 'Middle project',
            sourceProjectRelativePath: index === 0 ? 'z/First.rivet-project' : 'a/Other.rivet-project',
          };
        }),
      }),
    });
    const modal = await openLatestFlowRecordings(page);
    await selectPublishedFlow(page, modal);
    const root = modal.locator('[data-recording-id="recording-a-1"]');
    await expect(root).toContainText('Project name: Root display title');
    await expect(root.getByText('Path: Folder/Root file', { exact: true })).toBeHidden();
    await expect(root).not.toContainText('.rivet-project');
    await expect(modal.locator('.run-recordings-workflow-summary')).not.toContainText('.rivet-project');
    await expect(modal.getByRole('group', { name: 'Sub-run sorting' })).toHaveCount(0);
    await root.getByRole('button', { name: 'Show sub-runs', exact: true }).click();
    await expect(root.getByRole('button', { name: 'Hide 103 sub-runs', exact: true })).toBeVisible();
    const sortRow = modal.locator('.run-recordings-sub-run-sort');
    const sort = sortRow.getByRole('group', { name: 'Sub-run sorting' });
    const chronological = sort.getByRole('button', { name: 'Chronological', exact: true });
    const alphabetical = sort.getByRole('button', { name: 'Project name (A–Z)', exact: true });
    const firstChild = modal.locator('.run-recordings-sub-run').first();
    await expect(root.getByRole('group', { name: 'Sub-run sorting' })).toHaveCount(0);
    await expect(sortRow.getByText('Sub-run sorting', { exact: true })).toBeVisible();
    await expect
      .poll(() =>
        sortRow.evaluate((element) => {
          const list = element.closest('.run-recordings-list')!;
          const parent = list.querySelector('[data-recording-id="recording-a-1"]')!.getBoundingClientRect();
          const child = list.querySelector('.run-recordings-sub-run')!.getBoundingClientRect();
          const header = element.getBoundingClientRect();
          const label = element.querySelector('.run-recordings-sub-run-sort-label')!.getBoundingClientRect();
          const control = element.querySelector('.segmented-control')!.getBoundingClientRect();
          const lines = list.querySelectorAll('.run-recordings-sub-run-connector');
          const firstLine = lines[0]!.getBoundingClientRect();
          const nextLine = lines[1]!.getBoundingClientRect();
          return {
            outsideParent: header.top >= parent.bottom,
            aboveChildren: header.bottom <= child.top,
            aligned: Math.abs(header.left - child.left) <= 1,
            lineAlignedToParent: Math.abs(firstLine.left - parent.left) <= 1,
            compactLabel: control.left - label.right >= 0 && control.left - label.right <= 9,
            noHeaderLine: !element
              .closest('.run-recordings-list-row')!
              .querySelector('.run-recordings-sub-run-connector'),
            continuousLine: Math.abs(firstLine.bottom - nextLine.top) <= 1,
            uniformLine: firstLine.width === 2 && nextLine.width === 2,
          };
        }),
      )
      .toEqual({
        outsideParent: true,
        aboveChildren: true,
        aligned: true,
        lineAlignedToParent: true,
        compactLabel: true,
        noHeaderLine: true,
        continuousLine: true,
        uniformLine: true,
      });
    await expect(chronological).toHaveAttribute('aria-pressed', 'true');
    await expect(firstChild).toHaveAttribute('data-recording-id', 'related-child-102');
    await expect(firstChild).toContainText('Project name: Zulu project');
    await expectRecordingHeaderLayout(firstChild);
    await showRecordingDiagnostics(page, firstChild);
    await expect(firstChild.getByText('Path: a/Other', { exact: true })).toBeVisible();
    await expect(firstChild).not.toContainText('.rivet-project');
    await alphabetical.click();
    await expect(alphabetical).toHaveAttribute('aria-pressed', 'true');
    await expect(firstChild).toHaveAttribute('data-recording-id', 'recording-b-1');
    await expect(firstChild).toContainText('Project name: Alpha project');
    await expect(firstChild.getByText('Path: z/First', { exact: true })).toBeHidden();
    await page.screenshot({ path: test.info().outputPath('sub-run-project-sort.png') });
    const viewport = modal.locator('.run-recordings-list');
    await expect
      .poll(() =>
        viewport.evaluate((list) => {
          list.scrollTop = list.scrollHeight;
          const last = Array.from(list.querySelectorAll('.run-recordings-sub-run')).at(-1);
          if (!last) return null;
          const row = last.getBoundingClientRect();
          const bounds = list.getBoundingClientRect();
          const line = last
            .closest('.run-recordings-list-row')!
            .querySelector('.run-recordings-sub-run-connector')!
            .getBoundingClientRect();
          return {
            id: last.getAttribute('data-recording-id'),
            visible: row.top < bounds.bottom && row.bottom > bounds.top,
            lineStopsAtCard: Math.abs(line.bottom - row.bottom) <= 1,
          };
        }),
      )
      .toEqual({ id: 'related-child-102', visible: true, lineStopsAtCard: true });
    await viewport.evaluate((list) => {
      list.scrollTop = 0;
    });
    await root.getByRole('button', { name: 'Hide 103 sub-runs', exact: true }).click();
    await expect(sort).toHaveCount(0);
    await root.getByRole('button', { name: 'Show 103 sub-runs', exact: true }).click();
    await expect(alphabetical).toHaveAttribute('aria-pressed', 'true');
    await expect(firstChild).toHaveAttribute('data-recording-id', 'recording-b-1');
    const requestsBeforeDismiss = [...runFetches];
    await page.keyboard.press('Escape');
    await expect(modal).toBeHidden();
    await page.getByRole('button', { name: 'Run recordings', exact: true }).click();
    await expect(root.getByRole('button', { name: 'Hide 103 sub-runs', exact: true })).toBeVisible();
    await expect(alphabetical).toHaveAttribute('aria-pressed', 'true');
    await expect(firstChild).toHaveAttribute('data-recording-id', 'recording-b-1');
    expect(runFetches).toEqual(requestsBeforeDismiss);
    await chronological.press('Space');
    await expect(chronological).toHaveAttribute('aria-pressed', 'true');
    await expect(firstChild).toHaveAttribute('data-recording-id', 'related-child-102');
    await page.setViewportSize({ width: 390, height: 720 });
    await alphabetical.scrollIntoViewIfNeeded();
    await expect(chronological).toBeInViewport();
    await expect(alphabetical).toBeInViewport();
    await alphabetical.click();
    await expect(alphabetical).toHaveAttribute('aria-pressed', 'true');
    await showRecordingDiagnostics(page, firstChild);
    await expect(firstChild.getByText('Path: z/First', { exact: true })).toBeVisible();
    await expectRecordingHeaderLayout(firstChild);
    expect(await root.evaluate((card) => card.scrollWidth <= card.clientWidth)).toBe(true);
    expect(await firstChild.evaluate((card) => card.scrollWidth <= card.clientWidth)).toBe(true);
    await page.screenshot({ path: test.info().outputPath('sub-run-project-sort-narrow.png') });
    expect(runFetches.filter((url) => url.includes('/sub-runs?'))).toHaveLength(2);
    await modal.getByLabel('Close run recordings').click();
    await expect(modal).toBeHidden();
    await page.getByRole('button', { name: 'Run recordings', exact: true }).click();
    await selectPublishedFlow(page, modal);
    await root.getByRole('button', { name: 'Show sub-runs', exact: true }).click();
    await expect(root.getByRole('button', { name: 'Hide 103 sub-runs', exact: true })).toBeVisible();
    await expect(chronological).toHaveAttribute('aria-pressed', 'true');
    await expect(firstChild).toHaveAttribute('data-recording-id', 'related-child-102');
    expect(recordingFetches).toEqual([]);
  });

  for (const badOnly of [false, true]) {
    test(`sub-runs are oldest-first across pages with interleaved failures${badOnly ? ' under bad-only input search' : ''}`, async ({
      page,
    }) => {
      const { runFetches, recordingFetches } = await installRunRecordingRoutes(page, {
        relatedSubgraphRuns: true,
        relatedSubgraphRunCount: 103,
        transformSubRunPage: (response) => ({
          ...response,
          // Simulate newest-first API pages. The oldest three rows are on the
          // second page, and a failed row belongs between two successful rows.
          runs: response.runs.map((run) => {
            const index = run.id === 'recording-b-1' ? 0 : Number(run.id.replace('related-child-', ''));
            return {
              ...run,
              createdAt: new Date(Date.UTC(2026, 9, 19, 10, 0, 103 - index)).toISOString(),
              status: index % 2 ? 'failed' : 'succeeded',
            };
          }),
        }),
      });
      const modal = await openLatestFlowRecordings(page);
      await selectPublishedFlow(page, modal);
      if (badOnly) {
        await modal.getByRole('button', { name: /^Bad only/ }).click();
        await modal.getByRole('button', { name: 'Filter by input', exact: true }).click();
        await modal.getByRole('combobox', { name: 'Input JSON path' }).fill('$.foo');
        await modal.getByLabel('Value', { exact: true }).fill('bar');
        await modal.getByRole('button', { name: 'Apply', exact: true }).click();
        await expect(modal.locator('.run-recordings-input-search-status')).toContainText(
          'Search complete, 1 match found',
        );
      }
      await modal.getByRole('button', { name: 'Show sub-runs', exact: true }).click();
      await expect(modal.getByRole('button', { name: 'Hide 103 sub-runs', exact: true })).toBeVisible();
      const children = modal.locator('.run-recordings-sub-run');
      await expect
        .poll(async () =>
          (await children.evaluateAll((rows) => rows.map((row) => row.getAttribute('data-recording-id')))).slice(0, 3),
        )
        .toEqual(['related-child-102', 'related-child-101', 'related-child-100']);
      await expect(children.nth(0)).toHaveClass(/\bsucceeded\b/);
      await expect(children.nth(1)).toContainText('Failed');
      await expect(children.nth(2)).toHaveClass(/\bsucceeded\b/);
      const childRequests = runFetches.filter((url) => url.includes('/sub-runs?'));
      expect(childRequests).toHaveLength(2);
      expect(childRequests.every((url) => !new URL(url).searchParams.has('statusFilter'))).toBe(true);
      expect(recordingFetches).toEqual([]);
      const viewport = modal.locator('.run-recordings-list');
      // Scroll and check the visible tail together as newly measured rows resize the list.
      await expect
        .poll(() =>
          viewport.evaluate((list) => {
            list.scrollTop = list.scrollHeight;
            const lastChild = Array.from(list.querySelectorAll('.run-recordings-sub-run')).at(-1);
            if (!lastChild) return null;
            const row = lastChild.getBoundingClientRect();
            const bounds = list.getBoundingClientRect();
            return row.top < bounds.bottom && row.bottom > bounds.top
              ? lastChild.getAttribute('data-recording-id')
              : null;
          }),
        )
        .toBe('recording-b-1');
    });
  }

  test('root input matches load every child page regardless of input and bad-only status', async ({ page }) => {
    const { runFetches } = await installRunRecordingRoutes(page, {
      relatedSubgraphRuns: true,
      relatedSubgraphRunCount: 103,
      relatedSubgraphStatus: 'succeeded',
    });
    const modal = await openLatestFlowRecordings(page);
    await selectPublishedFlow(page, modal);
    await modal.getByRole('button', { name: /^Bad only/ }).click();
    await modal.getByRole('button', { name: 'Filter by input', exact: true }).click();
    await modal.getByRole('combobox', { name: 'Input JSON path' }).fill('$.foo');
    await modal.getByLabel('Value', { exact: true }).fill('bar');
    await modal.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(modal.locator('.run-recordings-input-search-status')).toContainText('Search complete, 1 match found');
    await modal.getByRole('button', { name: 'Show sub-runs', exact: true }).click();
    await expect(modal.getByRole('button', { name: 'Hide 103 sub-runs', exact: true })).toBeVisible();
    await expect(modal.locator('[data-recording-id="recording-b-1"]')).toHaveClass(/\bsucceeded\b/);
    await expect(modal.locator('.run-recordings-input-search-status')).toContainText('Search complete, 1 match found');
    expect(runFetches.filter((url) => url.includes('/sub-runs?')).length).toBe(2);
  });

  test('a late child response cannot enter a replacement root filter', async ({ page }) => {
    const gate = responseGate();
    await installRunRecordingRoutes(page, {
      relatedSubgraphRuns: true,
      beforeRuns: async (url) => {
        if (url.pathname.endsWith('/sub-runs')) await gate.promise;
      },
    });
    try {
      const modal = await openLatestFlowRecordings(page);
      await selectPublishedFlow(page, modal);
      await modal.getByRole('button', { name: 'Filter by input', exact: true }).click();
      await modal.getByRole('combobox', { name: 'Input JSON path' }).fill('$.foo');
      await modal.getByLabel('Value', { exact: true }).fill('bar');
      await modal.getByRole('button', { name: 'Apply', exact: true }).click();
      await modal.getByRole('button', { name: 'Show sub-runs', exact: true }).click();
      await expect(modal.getByRole('button', { name: 'Loading sub-runs...', exact: true })).toBeVisible();
      await modal.getByLabel('Value', { exact: true }).fill('baz');
      await modal.getByRole('button', { name: 'Apply', exact: true }).click();
      await expect(modal.locator('[data-recording-id="recording-a-2"]')).toBeVisible();
      gate.release();
      await expect(modal.locator('[data-recording-id="recording-b-1"]')).toHaveCount(0);
      await expect(modal.locator('.run-recordings-family-context')).toHaveCount(0);
      await expect(modal.locator('.run-recordings-input-search-status')).toContainText(
        'Search complete, 1 match found',
      );
    } finally {
      gate.release();
    }
  });

  test('refresh reloads the same child root without accepting the aborted attempt', async ({ page }) => {
    const oldLoad = responseGate();
    const newLoad = responseGate();
    let attempts = 0;
    let oldHandlerReleased = false;
    await installRunRecordingRoutes(page, {
      relatedSubgraphRuns: true,
      beforeRuns: async (url) => {
        if (!url.pathname.endsWith('/recording-a-1/sub-runs')) return;
        if (++attempts === 1) {
          await oldLoad.promise;
          oldHandlerReleased = true;
        } else {
          await newLoad.promise;
        }
      },
    });
    try {
      const modal = await openLatestFlowRecordings(page);
      await selectPublishedFlow(page, modal);
      await modal.getByRole('button', { name: 'Show sub-runs', exact: true }).click();
      await expect(modal.getByRole('button', { name: 'Loading sub-runs...', exact: true })).toBeVisible();
      const aborted = page.waitForEvent('requestfailed', (request) =>
        new URL(request.url()).pathname.endsWith('/recording-a-1/sub-runs'),
      );
      await modal.getByRole('button', { name: 'Refresh run recordings', exact: true }).click();
      await aborted;
      await modal.getByRole('button', { name: 'Show sub-runs', exact: true }).click();
      await expect.poll(() => attempts).toBe(2);
      oldLoad.release();
      await expect.poll(() => oldHandlerReleased).toBe(true);
      await expect(modal.getByRole('button', { name: 'Loading sub-runs...', exact: true })).toBeVisible();
      await expect(modal.locator('[data-recording-id="recording-b-1"]')).toHaveCount(0);
      await expect(modal.getByRole('alert')).toHaveCount(0);
      newLoad.release();
      await expect(modal.getByRole('button', { name: 'Hide 1 sub-run', exact: true })).toBeVisible();
      await expect(modal.locator('[data-recording-id="recording-b-1"]')).toBeVisible();
      expect(attempts).toBe(2);
    } finally {
      oldLoad.release();
      newLoad.release();
    }
  });

  test('failed child loading can retry without changing root matches or requiring a second expansion', async ({
    page,
  }) => {
    await installRunRecordingRoutes(page, { relatedSubgraphRuns: true });
    let attempts = 0;
    await page.route('**/api/workflows/recordings/recording-a-1/sub-runs?*', async (route) => {
      if (++attempts === 1) await route.fulfill({ status: 503, json: { error: 'Child browse unavailable' } });
      else await route.fallback();
    });
    const modal = await openLatestFlowRecordings(page);
    await selectPublishedFlow(page, modal);
    await modal.getByRole('button', { name: 'Filter by input', exact: true }).click();
    await modal.getByRole('combobox', { name: 'Input JSON path' }).fill('$.foo');
    await modal.getByLabel('Value', { exact: true }).fill('bar');
    await modal.getByRole('button', { name: 'Apply', exact: true }).click();
    await modal.getByRole('button', { name: 'Show sub-runs', exact: true }).click();
    await expect(modal).toContainText('Could not load sub-runs: Child browse unavailable');
    await modal.getByRole('button', { name: 'Retry loading sub-runs', exact: true }).click();
    await expect(modal.locator('[data-recording-id="recording-b-1"]')).toBeVisible();
    await expect(modal.getByRole('button', { name: 'Hide 1 sub-run', exact: true })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    await expect(modal.locator('.run-recordings-input-search-status')).toContainText('Search complete, 1 match found');
  });

  for (const failure of ['repeated page', 'changed count', 'incomplete page', 'unrelated child'] as const) {
    test(`inconsistent sub-run pagination is retryable: ${failure}`, async ({ page }) => {
      let firstPage: WorkflowRecordingRunsPageResponse;
      let corrupt = true;
      const { runFetches } = await installRunRecordingRoutes(page, {
        relatedSubgraphRuns: true,
        relatedSubgraphRunCount: 103,
        transformSubRunPage: (response) => {
          if (response.page === 1) firstPage = response;
          if (!corrupt || response.page === 1) return response;
          if (failure === 'repeated page') return { ...response, runs: firstPage.runs, hasMore: true };
          if (failure === 'changed count') return { ...response, totalRuns: 102 };
          if (failure === 'incomplete page') return { ...response, runs: response.runs.slice(0, 1) };
          return {
            ...response,
            runs: response.runs.map((run) => ({
              ...run,
              executionIdentity: { ...run.executionIdentity!, correlationId: 'unrelated-root' },
            })),
          };
        },
      });
      const modal = await openLatestFlowRecordings(page);
      await selectPublishedFlow(page, modal);
      await modal.getByRole('button', { name: 'Filter by input', exact: true }).click();
      await modal.getByRole('combobox', { name: 'Input JSON path' }).fill('$.foo');
      await modal.getByLabel('Value', { exact: true }).fill('bar');
      await modal.getByRole('button', { name: 'Apply', exact: true }).click();
      await modal.getByRole('button', { name: 'Show sub-runs', exact: true }).click();
      await expect(modal.getByRole('alert')).toContainText('Could not load sub-runs:');
      await expect(modal.locator('[data-recording-id="recording-b-1"]')).toHaveCount(0);
      await expect(modal.locator('.run-recordings-input-search-status')).toContainText(
        'Search complete, 1 match found',
      );
      expect(runFetches.filter((url) => url.includes('/sub-runs?'))).toHaveLength(2);
      corrupt = false;
      await modal.getByRole('button', { name: 'Retry loading sub-runs', exact: true }).click();
      await expect(modal.getByRole('button', { name: 'Hide 103 sub-runs', exact: true })).toBeVisible();
      await expect(modal.getByRole('alert')).toHaveCount(0);
    });
  }

  test('sub-run success and retry preserve a stopped root-search error', async ({ page }) => {
    await installRunRecordingRoutes(page, { relatedSubgraphRuns: true, inputSearchWindowSize: 1 });
    await page.route('**/api/workflows/recordings/workflows/workflow-a/runs?*', async (route) => {
      if (new URL(route.request().url()).searchParams.has('inputAfter')) {
        await route.fulfill({ status: 503, json: { error: 'Root search interrupted' } });
      } else await route.fallback();
    });
    let attempts = 0;
    await page.route('**/api/workflows/recordings/recording-a-1/sub-runs?*', async (route) => {
      if (++attempts === 1) await route.fulfill({ status: 503, json: { error: 'Child browse unavailable' } });
      else await route.fallback();
    });
    const modal = await openLatestFlowRecordings(page);
    await selectPublishedFlow(page, modal);
    await modal.getByRole('button', { name: 'Filter by input', exact: true }).click();
    await modal.getByRole('combobox', { name: 'Input JSON path' }).fill('$.foo');
    await modal.getByLabel('Value', { exact: true }).fill('bar');
    await modal.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(modal.getByRole('alert')).toContainText('Root search interrupted');
    await modal.getByRole('button', { name: 'Show sub-runs', exact: true }).click();
    await expect(modal.getByRole('alert').filter({ hasText: 'Child browse unavailable' })).toBeVisible();
    await expect(modal.getByRole('alert').filter({ hasText: 'Root search interrupted' })).toBeVisible();
    await modal.getByRole('button', { name: 'Retry loading sub-runs', exact: true }).click();
    await expect(modal.locator('[data-recording-id="recording-b-1"]')).toBeVisible();
    await expect(modal.getByRole('alert')).toHaveCount(1);
    await expect(modal.getByRole('alert')).toContainText('Root search interrupted');
  });

  test('an expanded root keeps unfiltered children when search appends older roots', async ({ page }) => {
    const continuation = responseGate();
    await installRunRecordingRoutes(page, {
      relatedSubgraphRuns: true,
      inputSearchWindowSize: 1,
      beforeRuns: async (url) => {
        if (url.searchParams.has('inputPath') && url.searchParams.has('inputAfter')) await continuation.promise;
      },
    });
    try {
      const modal = await openLatestFlowRecordings(page);
      await selectPublishedFlow(page, modal);
      await modal.getByRole('button', { name: 'Filter by input', exact: true }).click();
      await modal.getByRole('combobox', { name: 'Input JSON path' }).fill('$');
      await modal.locator('.run-recordings-input-filter-operator .run-recordings-select__control').click();
      await page
        .locator('.run-recordings-select__option')
        .filter({ hasText: /^exists$/ })
        .click();
      await modal.getByRole('button', { name: 'Apply', exact: true }).click();
      await expect(modal.locator('.run-recordings-family-context')).toHaveCount(0);
      await modal.getByRole('button', { name: 'Show sub-runs', exact: true }).click();
      await expect(modal.locator('[data-recording-id="recording-b-1"]')).toBeVisible();
      continuation.release();
      await expect(modal.locator('.run-recordings-input-search-status')).toContainText(
        'Search complete, 2 matches found',
      );
      await expect(modal.locator('.run-recordings-family-context')).toHaveCount(0);
      await expect(
        modal
          .locator('[data-recording-id="recording-a-1"]')
          .getByRole('button', { name: 'Hide 1 sub-run', exact: true }),
      ).toHaveAttribute('aria-expanded', 'true');
      await expect(modal.locator('[data-recording-id="recording-b-1"]')).toBeVisible();
    } finally {
      continuation.release();
    }
  });

  test('a family stays with its primary page instead of appearing as a page-split context', async ({ page }) => {
    await installRunRecordingRoutes(page, { relatedSubgraphRuns: true });
    const modal = await openLatestFlowRecordings(page);
    await modal.locator('.run-recordings-selector-section .run-recordings-select__control').click();
    await page.locator('.run-recordings-select__option').filter({ hasText: /^Any/ }).click();
    await choosePageSizeTen(modal);
    await expect(modal.locator('.run-recordings-family-context')).toHaveCount(0);
    await expect(modal.locator('[data-recording-id="recording-b-1"]')).toHaveCount(0);
    await modal.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(modal.locator('.run-recordings-page-status')).toHaveText('Page 2 of 2');
    await expect(modal.locator('[data-recording-id="recording-a-1"]')).toBeVisible();
    await expect(modal.locator('.run-recordings-family-context')).toHaveCount(0);
    await modal.getByRole('button', { name: 'Show sub-runs', exact: true }).click();
    await expect(modal.locator('[data-recording-id="recording-b-1"]')).toBeVisible();
    await modal.getByRole('button', { name: 'Previous', exact: true }).click();
    await expect(modal.locator('[data-recording-id="recording-b-1"]')).toHaveCount(0);
    await modal.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(modal.getByRole('button', { name: 'Show sub-runs', exact: true })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
  });

  test('twenty primary runs keep all 151 descendants without consuming page slots', async ({ page }) => {
    const { runFetches, recordingFetches } = await installRunRecordingRoutes(page, {
      relatedSubgraphRuns: true,
      relatedSubgraphRunCount: 151,
      publishedFlowRunCount: 25,
    });
    const modal = await openLatestFlowRecordings(page);
    const firstPage = page.waitForResponse(
      (response) => response.url().includes('/workflow-a/runs?') && response.request().method() === 'GET',
    );
    await selectPublishedFlow(page, modal);
    const payload = await (await firstPage).json();
    expect(payload.totalRuns).toBe(25);
    expect(payload.runs).toHaveLength(20);
    expect(payload.runs.every((run: RecordingRun) => run.executionIdentity?.surface !== 'subgraph_project')).toBe(true);
    await expect(modal.locator('.run-recordings-page-status')).toHaveText('Page 1 of 2');
    const root = modal.locator('[data-recording-id="recording-a-1"]');
    await root.getByRole('button', { name: 'Show sub-runs', exact: true }).click();
    await expect(root.getByRole('button', { name: 'Hide 151 sub-runs', exact: true })).toBeVisible();
    await expect(modal.locator('.run-recordings-page-status')).toHaveText('Page 1 of 2');
    expect(runFetches.filter((url) => url.includes('/recording-a-1/sub-runs?'))).toHaveLength(2);
    expect(recordingFetches).toEqual([]);
    const nextPage = page.waitForResponse(
      (response) =>
        response.url().includes('/workflow-a/runs?') && new URL(response.url()).searchParams.get('page') === '2',
    );
    await modal.getByRole('button', { name: 'Next', exact: true }).click();
    expect((await (await nextPage).json()).runs).toHaveLength(5);
    await expect(modal.locator('.run-recordings-page-status')).toHaveText('Page 2 of 2');
    await choosePageSizeTen(modal, 3);
    expect(
      runFetches
        .filter((url) => url.includes('/workflow-a/runs?'))
        .every((url) => new URL(url).searchParams.get('groupByRoot') === 'true'),
    ).toBe(true);
  });

  test('caller recordings include linked cross-project children with counts, input filtering and deletion', async ({
    page,
  }) => {
    const { runFetches } = await installRunRecordingRoutes(page, { relatedSubgraphRuns: true });
    const modal = await openLatestFlowRecordings(page);
    await selectPublishedFlow(page, modal);
    await expect(modal.locator('.run-recordings-runs-title')).toHaveText('3 Runs');
    await expect(modal.getByRole('button', { name: 'Bad only (2)', exact: true })).toBeVisible();
    const child = modal.locator('.run-recordings-run').filter({ hasText: 'Called graph: Extract facts' });
    await expect(child).toHaveCount(0);
    await modal.getByRole('button', { name: 'Show sub-runs', exact: true }).click();
    await expect(child).toHaveCount(1);
    await expect(child).toContainText('Project name: Latest Flow');
    await showRecordingDiagnostics(page, child);
    await expect(child).toContainText('Path: Latest Flow');
    await expect(child).not.toContainText('.rivet-project');
    await expect(child).toContainText('Subgraph · Latest');
    await expect(child).toContainText('Execution correlation ID: rvt-root-caller-12345');
    expect(runFetches.some((url) => url.includes('workflow-a/runs') && url.includes('includeSubgraphRuns=true'))).toBe(
      true,
    );
    await modal.getByRole('button', { name: 'Bad only (2)', exact: true }).click();
    await modal.getByRole('button', { name: 'Show sub-runs', exact: true }).click();
    await expect(modal.locator('.run-recordings-run')).toHaveCount(2);
    await expect(child).toBeVisible();
    await modal.getByRole('button', { name: 'Filter by input', exact: true }).click();
    await modal.getByRole('combobox', { name: 'Input JSON path' }).fill('$.score');
    await modal.getByLabel('Value', { exact: true }).fill('99');
    await modal.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(modal.locator('.run-recordings-input-search-status')).toContainText(
      'Search complete, 0 matches found',
    );
    await expect(child).toHaveCount(0);
    await modal.getByRole('combobox', { name: 'Input JSON path' }).fill('$.foo');
    await modal.getByLabel('Value', { exact: true }).fill('bar');
    await modal.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(modal.locator('.run-recordings-input-search-status')).toContainText('Search complete, 1 match found');
    await expect(modal.locator('.run-recordings-family-context')).toHaveCount(0);
    await modal.getByRole('button', { name: 'Show sub-runs', exact: true }).click();
    await expect(modal.locator('.run-recordings-run')).toHaveCount(2);
    await expect(child).toBeVisible();
    // The menu action stays usable when the trigger scrolls into view.
    await deleteRecording(page, child);
    await expect(modal.locator('.run-recordings-runs-title')).toHaveText('2 Runs');
    await expect(modal.getByRole('button', { name: 'Bad only (1)', exact: true })).toBeVisible();
    await expect(child).toHaveCount(0);
    await expect(modal.locator('.run-recordings-input-search-status')).toContainText('Search complete, 1 match found');
    await expect(modal.locator('[data-recording-id="recording-a-1"] .run-recordings-family-toggle')).toHaveCount(0);
    await modal.getByRole('button', { name: 'Clear', exact: true }).click();
    await expect(modal.locator('.run-recordings-run')).toHaveCount(1);
  });

  test('deleting a root refreshes filtered caller membership without deleting its child recording', async ({
    page,
  }) => {
    await installRunRecordingRoutes(page, { relatedSubgraphRuns: true });
    const modal = await openLatestFlowRecordings(page);
    await selectPublishedFlow(page, modal);
    await modal.getByRole('button', { name: 'Filter by input', exact: true }).click();
    await modal.getByRole('combobox', { name: 'Input JSON path' }).fill('$');
    await modal.locator('.run-recordings-input-filter-operator .run-recordings-select__control').click();
    await page
      .locator('.run-recordings-select__option')
      .filter({ hasText: /^exists$/ })
      .click();
    await modal.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(modal.locator('.run-recordings-input-search-status')).toContainText(
      'Search complete, 2 matches found',
    );
    await modal.getByRole('button', { name: 'Show sub-runs', exact: true }).click();
    const child = modal.locator('.run-recordings-run').filter({ hasText: 'Called graph: Extract facts' });
    await expect(child).toHaveCount(1);
    const root = modal.locator('[data-recording-id="recording-a-1"]');
    await deleteRecording(page, root);
    await expect(modal.locator('.run-recordings-input-search-status')).toContainText('Search complete, 1 match found');
    await expect(modal.locator('.run-recordings-runs-title')).toHaveText('1 Run');
    await expect(modal.locator('.run-recordings-run')).toHaveCount(1);
    await expect(child).toHaveCount(0);
    await modal.locator('.run-recordings-selector-section .run-recordings-select__control').click();
    await page.locator('.run-recordings-select__option').filter({ hasText: /^Any/ }).click();
    await expect(modal.locator('.run-recordings-input-search-status')).toContainText(
      'Search complete, 12 matches found',
    );
    await expect(child).toHaveCount(0);
    await modal.getByRole('button', { name: 'Clear', exact: true }).click();
    await modal.getByRole('button', { name: 'Show sub-runs', exact: true }).click();
    await expect(child).toHaveCount(1);
  });

  test('a confirmed root deletion clears obsolete unfiltered children even when catalog refresh fails', async ({
    page,
  }) => {
    await installRunRecordingRoutes(page, { relatedSubgraphRuns: true });
    const modal = await openLatestFlowRecordings(page);
    await selectPublishedFlow(page, modal);
    await modal.getByRole('button', { name: 'Show sub-runs', exact: true }).click();
    const child = modal.locator('.run-recordings-run').filter({ hasText: 'Called graph: Extract facts' });
    await expect(child).toHaveCount(1);
    await page.route(recordingCatalogRoute, (route) =>
      route.fulfill({ status: 503, json: { error: 'Catalog refresh unavailable' } }),
    );
    const root = modal.locator('[data-recording-id="recording-a-1"]');
    await deleteRecording(page, root);
    await expect(modal).toContainText('Recording deleted, but refreshing the list failed: Catalog refresh unavailable');
    await expect(root).toHaveCount(0);
    await expect(child).toHaveCount(0);
    // The child still belongs to Any; only this caller's cached scope was retired.
    await modal.locator('.run-recordings-selector-section .run-recordings-select__control').click();
    await page.locator('.run-recordings-select__option').filter({ hasText: /^Any/ }).click();
    await modal.getByRole('button', { name: 'Show sub-runs', exact: true }).click();
    await expect(child).toHaveCount(1);
  });

  test('a confirmed child deletion remains visible as successful when refreshing its scope fails', async ({ page }) => {
    await installRunRecordingRoutes(page, { relatedSubgraphRuns: true });
    const modal = await openLatestFlowRecordings(page);
    await selectPublishedFlow(page, modal);
    await modal.getByRole('button', { name: 'Filter by input', exact: true }).click();
    await modal.getByRole('combobox', { name: 'Input JSON path' }).fill('$.foo');
    await modal.getByLabel('Value', { exact: true }).fill('bar');
    await modal.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(modal.locator('.run-recordings-input-search-status')).toContainText('Search complete, 1 match found');
    await modal.getByRole('button', { name: 'Show sub-runs', exact: true }).click();
    const child = modal.locator('[data-recording-id="recording-b-1"]');
    await expect(child).toBeVisible();
    await page.route(recordingCatalogRoute, (route) =>
      route.fulfill({ status: 503, json: { error: 'Scope refresh unavailable' } }),
    );
    await deleteRecording(page, child);
    await expect(child).toHaveCount(0);
    await expect(modal.locator('.run-recordings-run')).toHaveCount(1);
    await expect(modal).toContainText('Recording deleted, but refreshing the list failed: Scope refresh unavailable');
    await expect(modal.locator('.run-recordings-runs-title')).toHaveText('2 Runs');
    await expect(modal.getByRole('button', { name: 'Bad only (1)', exact: true })).toBeVisible();
    await expect(modal.getByRole('button', { name: 'Apply', exact: true })).toBeEnabled();
  });

  test('Any counts acknowledge a confirmed deletion even when catalog refresh fails', async ({ page }) => {
    await installRunRecordingRoutes(page);
    const modal = await openLatestFlowRecordings(page);
    await modal.locator('.run-recordings-selector-section .run-recordings-select__control').click();
    await page.locator('.run-recordings-select__option').filter({ hasText: /^Any/ }).click();
    const rows = modal.locator('.run-recordings-run');
    await expect(rows.first()).toBeVisible();
    await expect(modal.locator('.run-recordings-runs-title')).toHaveText('14 Runs');
    const deletedTitle = await rows.first().locator('.run-recordings-run-title').innerText();
    await page.route(recordingCatalogRoute, (route) =>
      route.fulfill({ status: 503, json: { error: 'Catalog refresh unavailable' } }),
    );
    await deleteFirstRun(page, modal);
    await expect(modal).toContainText('Recording deleted, but refreshing the list failed: Catalog refresh unavailable');
    await expect(rows.filter({ hasText: deletedTitle })).toHaveCount(0);
    await expect(modal.locator('.run-recordings-runs-title')).toHaveText('13 Runs');
    await modal.locator('.run-recordings-selector-section .run-recordings-select__control').click();
    await expect(
      page
        .locator('.run-recordings-select__option')
        .filter({ hasText: /^Any/ })
        .locator('.run-recordings-select-option-count'),
    ).toHaveText('13 runs');
  });

  test('deletions are serialized within a view and an older deletion cannot clear a newer one', async ({ page }) => {
    const oldDeletion = responseGate();
    const newDeletion = responseGate();
    const deletions: string[] = [];
    await installRunRecordingRoutes(page, {
      beforeDelete: async (id) => {
        deletions.push(id);
        await (id.startsWith('recording-b') ? oldDeletion.promise : newDeletion.promise);
      },
    });
    const modal = await openLatestFlowRecordings(page);
    await deleteFirstRun(page, modal);
    try {
      await expectRecordingActionsDisabled(modal);
      expect(deletions).toHaveLength(1);
      await expect(modal.getByRole('button', { name: 'Refresh run recordings', exact: true })).toBeDisabled();
      await selectPublishedFlow(page, modal);
      await expect(modal.locator('.run-recordings-run')).toHaveCount(2);
      await deleteFirstRun(page, modal);
      const oldResponse = page.waitForResponse(
        (response) => response.request().method() === 'DELETE' && response.url().includes('recording-b'),
      );
      oldDeletion.release();
      await oldResponse;
      await delay(200);
      await expectRecordingActionsDisabled(modal);
      newDeletion.release();
      await expect(modal.locator('.run-recordings-run')).toHaveCount(1);
      await expect(modal.getByRole('button', { name: 'Recording actions', exact: true })).toBeEnabled();
      expect(deletions).toHaveLength(2);
    } finally {
      oldDeletion.release();
      newDeletion.release();
    }
  });

  for (const transition of ['switch workflow', 'close and reopen'] as const) {
    test(`a late failed deletion cannot affect a new view after ${transition}`, async ({ page }) => {
      const deletion = responseGate();
      const loading = responseGate();
      let holdPublishedRuns = false;
      await installRunRecordingRoutes(page, {
        beforeDelete: async () => {
          await deletion.promise;
          return 500;
        },
        beforeRuns: async (url) => {
          if (holdPublishedRuns && url.pathname.includes('workflow-a/runs')) await loading.promise;
        },
      });
      const modal = await openLatestFlowRecordings(page);
      await deleteFirstRun(page, modal);
      try {
        holdPublishedRuns = true;
        const replacement = page.waitForRequest((request) => request.url().includes('workflow-a/runs'));
        if (transition === 'close and reopen') {
          await modal.getByLabel('Close run recordings').click();
          await expect(modal).toBeHidden();
          await page.getByRole('button', { name: 'Run recordings' }).click();
          // Explicit close starts a fresh session on Any. Select the workflow
          // whose replacement request this race fixture deliberately holds.
          await selectPublishedFlow(page, modal);
        } else {
          await selectPublishedFlow(page, modal);
        }
        await replacement;
        await expect(modal.getByText('Loading runs...', { exact: true })).toBeVisible();
        const deleted = page.waitForResponse((response) => response.request().method() === 'DELETE');
        deletion.release();
        await deleted;
        await delay(200);
        await expect(modal.locator('.run-recordings-error')).toHaveCount(0);
        await expect(modal.getByText('Loading runs...', { exact: true })).toBeVisible();
        loading.release();
        await expect(modal.locator('.run-recordings-run')).toHaveCount(2);
        await expect(modal.locator('.run-recordings-workflow-name')).toHaveText('Published Flow');
      } finally {
        deletion.release();
        loading.release();
      }
    });
  }

  for (const refreshFails of [false, true]) {
    test(`an old deletion catalog refresh cannot finish a newer deletion: ${refreshFails ? 'failure' : 'success'}`, async ({
      page,
    }) => {
      const oldCatalog = responseGate();
      const newDeletion = responseGate();
      const { runFetches } = await installRunRecordingRoutes(page, {
        beforeDelete: async (id) => {
          if (id.startsWith('recording-a')) await newDeletion.promise;
        },
      });
      let catalogLoads = 0;
      await page.route(recordingCatalogRoute, async (route) => {
        if (++catalogLoads !== 2) return route.fallback();
        await oldCatalog.promise;
        if (refreshFails) await route.fulfill({ status: 503, json: { error: 'Old catalog refresh failed' } });
        else await route.fallback();
      });
      try {
        const modal = await openLatestFlowRecordings(page);
        await deleteFirstRun(page, modal);
        await expect.poll(() => catalogLoads).toBe(2);
        await expect(modal.locator('[data-recording-id="recording-b-1"]')).toHaveCount(0);
        await selectPublishedFlow(page, modal);
        await expect(modal.locator('.run-recordings-run')).toHaveCount(2);
        await deleteFirstRun(page, modal);
        const oldScopeReads = runFetches.filter((url) => new URL(url).pathname.endsWith('/workflow-b/runs')).length;
        const response = page.waitForResponse((reply) => recordingCatalogRoute.test(reply.url()));
        oldCatalog.release();
        await (await response).finished();
        // Delivery and a browser render boundary, not just route-handler completion.
        await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
        await expect(modal.locator('.run-recordings-error')).toHaveCount(0);
        await expect(modal.locator('.run-recordings-run')).toHaveCount(2);
        await expectRecordingActionsDisabled(modal);
        expect(runFetches.filter((url) => new URL(url).pathname.endsWith('/workflow-b/runs'))).toHaveLength(
          oldScopeReads,
        );
        newDeletion.release();
        await expect(modal.locator('.run-recordings-run')).toHaveCount(1);
        await expect(modal.getByRole('button', { name: 'Recording actions', exact: true })).toBeEnabled();
        await expect(modal.locator('.run-recordings-error')).toHaveCount(0);
      } finally {
        oldCatalog.release();
        newDeletion.release();
      }
    });
  }

  test('deleting the final recording returns to Any', async ({ page }) => {
    await installRunRecordingRoutes(page, { latestFlowRunCount: 1 });
    const modal = await openLatestFlowRecordings(page, 1);
    await deleteFirstRun(page, modal);
    await expect(modal.locator('.run-recordings-workflow-summary')).toHaveCount(0);
    await expect(modal.locator('.run-recordings-run')).toHaveCount(2);
    await expect(modal.locator('.run-recordings-error')).toHaveCount(0);
  });

  test('malformed artifact errors stop the search without claiming there were no matches', async ({ page }) => {
    await installRunRecordingRoutes(page, {
      inputSearchError: 'Malformed recording artifact: expected valid JSON with a recording object.',
    });
    const modal = await openLatestFlowRecordings(page);
    await modal.getByRole('button', { name: 'Filter by input' }).click();
    await modal.getByLabel('Input JSON path').fill('$.foo');
    await modal.getByLabel('Value').fill('bar');
    await modal.getByRole('button', { name: 'Apply' }).click();
    await expect(modal.locator('.run-recordings-error')).toContainText('Malformed recording artifact');
    await expect(modal.locator('.run-recordings-input-search-status')).toContainText('Search stopped');
    await expect(modal.getByText('No runs match this input filter.', { exact: true })).toHaveCount(0);
    await expect(modal.getByText('Search stopped. Results may be incomplete.', { exact: true })).toBeVisible();
    await expect(modal.getByRole('button', { name: 'Apply' })).toBeEnabled();
  });

  test('deleting the final row of a page loads the preceding page once', async ({ page }) => {
    const { runFetches } = await installRunRecordingRoutes(page, { latestFlowRunCount: 21 });
    const modal = await openLatestFlowRecordings(page, 21);
    await choosePageSizeTen(modal, 3);
    await modal.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(modal.locator('.run-recordings-page-status')).toHaveText('Page 2 of 3');
    await modal.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(modal.locator('.run-recordings-run')).toHaveCount(1);
    const precedingPageRequests = () =>
      runFetches.filter((url) => new URL(url).searchParams.get('page') === '2').length;
    const before = precedingPageRequests();
    const lastRun = modal.locator('.run-recordings-run');
    await deleteRecording(page, lastRun);
    await expect(modal.locator('.run-recordings-page-status')).toHaveText('Page 2 of 2');
    await expect(modal.locator('.run-recordings-run').first()).toBeVisible();
    expect(precedingPageRequests() - before).toBe(1);
  });

  for (const deletionFails of [false, true]) {
    test(`a delayed ${deletionFails ? 'failed' : 'successful'} deletion cannot stop a replacement input search`, async ({
      page,
    }) => {
      const continuation = holdInputContinuations();
      let releaseDeletion!: () => void;
      const deletionGate = new Promise<void>((resolve) => {
        releaseDeletion = resolve;
      });
      await installRunRecordingRoutes(page, {
        latestFlowRunCount: 30,
        beforeRuns: async (url) => {
          if (url.searchParams.get('inputPath') === '$.missing') await continuation.beforeRuns(url);
        },
        deletionGate,
        beforeDelete: async () => (deletionFails ? 500 : undefined),
      });
      const modal = await openLatestFlowRecordings(page, 30);
      await choosePageSizeTen(modal, 3);
      await modal.getByRole('button', { name: 'Filter by input' }).click();
      await modal.getByLabel('Input JSON path').fill('$.missing');
      const operatorControl = modal.locator('.run-recordings-input-filter-operator .run-recordings-select__control');
      await operatorControl.click();
      await page.locator('.run-recordings-select__option').filter({ hasText: /^!=$/ }).click();
      await modal.getByLabel('Value').fill('bar');
      await modal.getByRole('button', { name: 'Apply' }).click();
      await expect(modal.getByRole('button', { name: 'Stop search' })).toBeVisible();
      const first = modal.locator('.run-recordings-run').first();
      const deletionStarted = page.waitForRequest((request) => request.method() === 'DELETE');
      await deleteRecording(page, first);
      await deletionStarted;
      try {
        await modal.getByRole('button', { name: 'Clear', exact: true }).click();
        await expect(modal.getByRole('button', { name: 'Apply' })).toBeEnabled();
        await modal.getByLabel('Input JSON path').fill('$.foo');
        await operatorControl.click();
        await page.locator('.run-recordings-select__option').filter({ hasText: /^==$/ }).click();
        await modal.getByLabel('Value').fill('bar');
        await modal.getByRole('button', { name: 'Apply' }).click();
        const status = modal.locator('.run-recordings-input-search-status');
        await expect(status).toContainText('Search complete, 2 matches found');
        const deleted = page.waitForResponse((response) => response.request().method() === 'DELETE');
        releaseDeletion();
        await deleted;
        // Flush the response's state updates, including a possible metadata fetch.
        await delay(200);
        await expect(status).toContainText('Search complete, 2 matches found');
        await expect(modal.locator('.run-recordings-run')).toHaveCount(2);
        await expect(modal.locator('.run-recordings-error')).toHaveCount(0);
      } finally {
        releaseDeletion();
        continuation.release();
      }
    });
  }

  test('progressive results preserve scrolling and a stopped batch cannot overwrite a new search', async ({ page }) => {
    const firstPage = responseGate();
    const latePage = responseGate();
    const { runFetches } = await installRunRecordingRoutes(page, {
      latestFlowRunCount: 240,
      beforeRuns: async (url) => {
        if (url.searchParams.get('inputCursor') === '20') await firstPage.promise;
        if (url.searchParams.get('inputCursor') === '120') await latePage.promise;
      },
    });
    try {
      const modal = await openLatestFlowRecordings(page, 240);
      await modal.getByRole('button', { name: 'Filter by input' }).click();
      await modal.getByLabel('Input JSON path').fill('$.missing');
      await modal.locator('.run-recordings-input-filter-operator .run-recordings-select__control').click();
      await page.locator('.run-recordings-select__option').filter({ hasText: /^!=$/ }).click();
      await modal.getByLabel('Value').fill('bar');
      await modal.getByRole('button', { name: 'Apply' }).click();
      const list = modal.locator('.run-recordings-list');
      await expect(list).toBeVisible();
      await expect.poll(() => runFetches.filter((url) => url.includes('inputCursor=20')).length).toBeGreaterThan(0);
      await list.evaluate((element) => {
        element.scrollTop = 350;
      });
      await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBe(350);
      firstPage.release();
      await expect.poll(() => runFetches.filter((url) => url.includes('inputCursor=120')).length).toBeGreaterThan(0);
      const searchRequests = runFetches.map((url) => new URL(url)).filter((url) => url.searchParams.has('inputPath'));
      expect(searchRequests[0]!.searchParams.get('pageSize')).toBe('20');
      expect(searchRequests.slice(1).every((url) => url.searchParams.get('pageSize') === '100')).toBe(true);
      await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBe(350);
      const aborted = page.waitForEvent(
        'requestfailed',
        (request) => new URL(request.url()).searchParams.get('inputCursor') === '120',
      );
      await modal.getByRole('button', { name: 'Stop search' }).click();
      await aborted;
      latePage.release();
      await modal.getByLabel('Input JSON path').fill('$.foo');
      await modal.locator('.run-recordings-input-filter-operator .run-recordings-select__control').click();
      await page.locator('.run-recordings-select__option').filter({ hasText: /^==$/ }).click();
      await expect(modal.getByRole('button', { name: 'Apply' })).toBeEnabled();
      await modal.getByRole('button', { name: 'Apply' }).click();
      await expect(modal.locator('.run-recordings-input-search-status')).toContainText('Search complete');
      await expect(modal.locator('.run-recordings-run')).toHaveCount(2);
      await page.setViewportSize({ width: 1100, height: 850 });
      await expect(modal.locator('.run-recordings-run').last()).toBeVisible();
      await deleteRecording(page, modal.locator('.run-recordings-run').first());
      await expect(modal.locator('.run-recordings-run')).toHaveCount(1);
    } finally {
      firstPage.release();
      latePage.release();
    }
  });

  test('immediate count-free continuations preserve root-only totals', async ({ page }) => {
    const { runFetches } = await installRunRecordingRoutes(page, {
      relatedSubgraphRuns: true,
      inputSearchWindowSize: 1,
    });
    const modal = await openLatestFlowRecordings(page);
    await expect(modal.getByRole('button', { name: 'All (12)', exact: true })).toBeVisible();
    await modal.getByRole('button', { name: 'Filter by input', exact: true }).click();
    await modal.getByLabel('Input JSON path').fill('$');
    await modal.locator('.run-recordings-input-filter-operator .run-recordings-select__control').click();
    await page
      .locator('.run-recordings-select__option')
      .filter({ hasText: /^exists$/ })
      .click();
    await modal.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(modal.locator('.run-recordings-input-search-status')).toContainText(
      'Search complete, 11 matches found',
    );
    await expect(modal.getByRole('button', { name: 'All (11)', exact: true })).toBeVisible();
    await expect(modal.getByRole('progressbar', { name: 'Input search progress' })).toHaveAttribute(
      'aria-valuetext',
      'Analyzed 11 of 11 available runs (100%)',
    );
    expect(runFetches.some((url) => new URL(url).searchParams.has('inputAfter'))).toBe(true);
  });

  for (const scenario of ['completed search', 'catalog failure', 'pending continuation'] as const) {
    test(`child deletion preserves cached root-only counts after count-free continuations: ${scenario}`, async ({
      page,
    }) => {
      const continuation = responseGate();
      let lastBatchStarted = false;
      let lastHandlerReleased = false;
      const pendingSearch = scenario === 'pending continuation';
      const { runFetches } = await installRunRecordingRoutes(page, {
        relatedSubgraphRuns: true,
        relatedSubgraphRunCount: 3,
        inputSearchWindowSize: 1,
        beforeRuns: async (url) => {
          if (pendingSearch && url.searchParams.has('inputPath') && url.searchParams.get('inputCursor') === '12') {
            lastBatchStarted = true;
            await continuation.promise;
            lastHandlerReleased = true;
          }
        },
      });
      try {
        const modal = await openRunRecordings(page);
        await modal.getByRole('button', { name: 'Filter by input', exact: true }).click();
        await modal.getByLabel('Input JSON path').fill('$.foo');
        await modal.getByLabel('Value', { exact: true }).fill('bar');
        await modal.getByRole('button', { name: 'Apply', exact: true }).click();
        if (pendingSearch) await expect.poll(() => lastBatchStarted).toBe(true);
        else
          await expect(modal.locator('.run-recordings-input-search-status')).toContainText(
            'Search complete, 3 matches found',
          );
        await expect(modal.getByRole('button', { name: 'All (13)', exact: true })).toBeVisible();
        const badRunsLabel = await modal.getByRole('button', { name: /^Bad only/ }).innerText();
        await modal.getByRole('button', { name: 'Show sub-runs', exact: true }).click();
        await expect(modal.getByRole('button', { name: 'Hide 3 sub-runs', exact: true })).toBeVisible();
        if (scenario === 'catalog failure') {
          await page.route(recordingCatalogRoute, (route) =>
            route.fulfill({ status: 503, json: { error: 'Catalog refresh unavailable' } }),
          );
        }
        const child = modal.locator('[data-recording-id="recording-b-1"]');
        await child.hover();
        const aborted = pendingSearch
          ? page.waitForEvent('requestfailed', (request) => {
              const url = new URL(request.url());
              return url.searchParams.has('inputPath') && url.searchParams.get('inputCursor') === '12';
            })
          : null;
        const refreshedCatalog = page.waitForResponse((response) => recordingCatalogRoute.test(response.url()));
        await deleteRecording(page, child);
        if (aborted) await aborted;
        await (await refreshedCatalog).finished();
        await expect(child).toHaveCount(0);
        await expect(modal.getByRole('button', { name: 'Apply', exact: true })).toBeEnabled();
        continuation.release();
        if (pendingSearch) await expect.poll(() => lastHandlerReleased).toBe(true);
        await expect(modal.getByRole('button', { name: 'All (13)', exact: true })).toBeVisible();
        await expect(modal.getByRole('button', { name: badRunsLabel, exact: true })).toBeVisible();
        await expect(modal.locator('.run-recordings-runs-title')).toHaveText('13 Runs');
        await expect(modal.locator('.run-recordings-input-search-status')).toContainText(
          `Search ${pendingSearch ? 'stopped' : 'complete'}, 3 matches found`,
        );
        await expect(modal.getByRole('progressbar', { name: 'Input search progress' })).toHaveAttribute(
          'aria-valuenow',
          pendingSearch ? '12' : '13',
        );
        if (scenario === 'catalog failure') {
          await expect(modal.locator('.run-recordings-error')).toHaveText(
            'Recording deleted, but refreshing the list failed: Catalog refresh unavailable',
          );
        } else await expect(modal.locator('.run-recordings-error')).toHaveCount(0);
        expect(runFetches.filter((url) => new URL(url).searchParams.has('inputPath'))).toHaveLength(13);
        await modal.locator('.run-recordings-selector-section .run-recordings-select__control').click();
        await expect(page.locator('.run-recordings-select__option').filter({ hasText: /^Any/ })).toContainText(
          '15 runs',
        );
      } finally {
        continuation.release();
      }
    });
  }

  for (const continuation of [
    'repeated opaque token',
    'cyclic opaque token',
    'missing numeric cursor',
    'non-advancing numeric cursor',
  ] as const) {
    test(`input search rejects a ${continuation} without losing partial matches`, async ({ page }) => {
      let batches = 0;
      const expectedBatches = continuation === 'cyclic opaque token' ? 3 : 2;
      await installRunRecordingRoutes(page, {
        inputSearchWindowSize: 1,
        transformRunsPage: (response, url) => {
          if (!url.searchParams.has('inputPath')) return response;
          if (++batches > expectedBatches) return { ...response, hasMore: false, runs: [] };
          if (continuation === 'cyclic opaque token') {
            return { ...response, hasMore: true, nextInputAfter: batches === 2 ? 'fixture:2' : 'fixture:1' };
          }
          return {
            ...response,
            hasMore: true,
            nextInputAfter: continuation === 'repeated opaque token' ? 'same-token' : undefined,
            nextInputCursor: batches === 1 ? 1 : continuation === 'missing numeric cursor' ? undefined : 1,
          };
        },
      });
      const modal = await openLatestFlowRecordings(page);
      await modal.getByRole('button', { name: 'Filter by input', exact: true }).click();
      await modal.getByLabel('Input JSON path').fill('$.foo');
      await modal.getByLabel('Value', { exact: true }).fill('baz');
      await modal.getByRole('button', { name: 'Apply', exact: true }).click();
      await expect(modal.locator('.run-recordings-error')).toHaveText(
        'Recording input search returned a continuation that did not advance.',
      );
      await expect(modal.locator('.run-recordings-input-search-status')).toContainText('Search stopped');
      await expect(modal.locator('.run-recordings-run')).toHaveCount(2);
      await expect(modal.getByRole('progressbar', { name: 'Input search progress' })).toHaveAttribute(
        'aria-valuenow',
        String(expectedBatches),
      );
      await expect(modal.getByRole('button', { name: 'Apply', exact: true })).toBeEnabled();
      expect(batches).toBe(expectedBatches);
    });
  }

  test('input search deduplicates repeated recordings across advancing batches', async ({ page }) => {
    let batches = 0;
    let firstRun: WorkflowRecordingRunSummary;
    await installRunRecordingRoutes(page, {
      inputSearchWindowSize: 1,
      transformRunsPage: (response, url) => {
        if (!url.searchParams.has('inputPath')) return response;
        if (++batches === 1) {
          firstRun = response.runs[0]!;
          return response;
        }
        return { ...response, runs: [firstRun, ...response.runs], hasMore: false };
      },
    });
    const modal = await openLatestFlowRecordings(page);
    await modal.getByRole('button', { name: 'Filter by input', exact: true }).click();
    await modal.getByLabel('Input JSON path').fill('$.foo');
    await modal.getByLabel('Value', { exact: true }).fill('baz');
    await modal.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(modal.locator('.run-recordings-input-search-status')).toContainText(
      'Search complete, 2 matches found',
    );
    await expect(modal.locator('[data-recording-id="recording-b-1"]')).toHaveCount(1);
    await expect(modal.locator('[data-recording-id="recording-b-2"]')).toHaveCount(1);
    await expect(modal.getByRole('alert')).toHaveCount(0);
    expect(batches).toBe(2);
  });

  test('reports how many available runs an input search has analyzed', async ({ page }) => {
    const continuation = holdInputContinuations();
    await installRunRecordingRoutes(page, { latestFlowRunCount: 30, beforeRuns: continuation.beforeRuns });
    try {
      const modal = await openLatestFlowRecordings(page, 30);
      await choosePageSizeTen(modal, 3);

      await modal.getByRole('button', { name: 'Filter by input' }).click();
      await modal.getByLabel('Input JSON path').fill('$.missing');
      await modal.locator('.run-recordings-input-filter-operator .run-recordings-select__control').click();
      await page.locator('.run-recordings-select__option').filter({ hasText: /^!=$/ }).click();
      await modal.getByLabel('Value').fill('bar');
      await modal.getByRole('button', { name: 'Apply' }).click();

      const progress = modal.getByRole('progressbar', { name: 'Input search progress' });
      await expect(progress).toHaveAttribute('aria-valuetext', 'Analyzed 10 of 30 available runs (33%)');
      await expect(progress).toHaveAttribute('aria-valuenow', '10');
      await expect(progress).toHaveAttribute('aria-valuemax', '30');
      continuation.release();
      await expect(modal.locator('.run-recordings-input-search-status')).toContainText('Search complete');
      await expect(progress).toHaveAttribute('aria-valuetext', 'Analyzed 30 of 30 available runs (100%)');
      await expect(progress).toHaveAttribute('aria-valuenow', '30');
    } finally {
      continuation.release();
    }
  });

  test('keeps the last analyzed-run progress after stopping a search', async ({ page }) => {
    const continuation = holdInputContinuations();
    const { runFetches } = await installRunRecordingRoutes(page, {
      latestFlowRunCount: 30,
      beforeRuns: continuation.beforeRuns,
    });
    try {
      const modal = await openLatestFlowRecordings(page, 30);
      await choosePageSizeTen(modal, 3);

      await modal.getByRole('button', { name: 'Filter by input' }).click();
      await modal.getByLabel('Input JSON path').fill('$.missing');
      await modal.locator('.run-recordings-input-filter-operator .run-recordings-select__control').click();
      await page.locator('.run-recordings-select__option').filter({ hasText: /^!=$/ }).click();
      await modal.getByLabel('Value').fill('bar');
      await modal.getByRole('button', { name: 'Apply' }).click();

      const progress = modal.getByRole('progressbar', { name: 'Input search progress' });
      await expect(progress).toHaveAttribute('aria-valuetext', 'Analyzed 10 of 30 available runs (33%)');
      await expect.poll(() => runFetches.some((url) => new URL(url).searchParams.has('inputAfter'))).toBe(true);
      const aborted = page.waitForEvent('requestfailed', (request) =>
        new URL(request.url()).searchParams.has('inputAfter'),
      );
      await modal.getByRole('button', { name: 'Stop search' }).click();
      await aborted;
      continuation.release();
      await expect(modal.locator('.run-recordings-input-search-status')).toContainText('Search stopped');
      await expect(progress).toHaveAttribute('aria-valuetext', 'Analyzed 10 of 30 available runs (33%)');
    } finally {
      continuation.release();
    }
  });

  test('filters and paginates runs with the operator menu outside modal clipping', async ({ page }) => {
    const { runFetches } = await installRunRecordingRoutes(page);
    const modal = await openLatestFlowRecordings(page);
    const runFilter = modal.getByRole('group', { name: 'Filter runs' });
    await expect(runFilter).toHaveClass(/segmented-control/);
    await expect(runFilter.getByRole('button').first()).toHaveCSS('height', '28px');
    await expect(runFilter.getByRole('button').first()).toHaveAttribute('aria-pressed', 'true');
    await expect(
      modal
        .locator('.run-recordings-run')
        .first()
        .locator('.run-recordings-run-endpoint')
        .filter({ hasText: 'Endpoint at execution:' }),
    ).toHaveText('Endpoint at execution: latest-flow');

    await modal.getByRole('button', { name: /Bad only/ }).click();
    await expect(modal.locator('.run-recordings-run')).toHaveCount(3);

    await choosePageSizeTen(modal);

    await modal.getByRole('button', { name: 'Filter by input' }).click();
    await modal.getByLabel('Input JSON path').fill('$.foo');
    const operatorControl = modal.locator('.run-recordings-input-filter-operator .run-recordings-select__control');
    await expect(operatorControl).toBeVisible();
    await operatorControl.click();
    await expect(page.locator('body > .run-recordings-select__menu-portal .run-recordings-select__menu')).toBeVisible();
    await page.locator('.run-recordings-select__option').filter({ hasText: /^==$/ }).click();
    await modal.getByLabel('Value').fill('bar');
    await modal.getByRole('button', { name: 'Apply' }).click();
    await expect(modal.locator('.run-recordings-run')).toHaveCount(2);
    await expect(
      modal.locator('.run-recordings-run-endpoint').filter({ hasText: 'Endpoint at execution:' }),
    ).toHaveText(['Endpoint at execution: latest-flow', 'Endpoint at execution: latest-flow']);
    await expect(modal.locator('.run-recordings-input-search-status')).toContainText('Search complete');
    const filteredRunsRequest = new URL(runFetches.at(-1)!);
    expect(filteredRunsRequest.searchParams.get('inputPath')).toBe('$.foo');
    expect(filteredRunsRequest.searchParams.get('inputOperator')).toBe('==');
    expect(filteredRunsRequest.searchParams.get('inputValue')).toBe('bar');
    expect(runFetches.some((requestUrl) => new URL(requestUrl).searchParams.get('inputAfter') === 'fixture:10')).toBe(
      true,
    );

    await modal.getByRole('button', { name: 'Clear' }).click();
    await expect(modal.locator('.run-recordings-page-status')).toHaveText('Page 1 of 2');

    await modal.getByLabel('Input JSON path').fill('$');
    await operatorControl.click();
    await page
      .locator('.run-recordings-select__option')
      .filter({ hasText: /^contains$/ })
      .click();
    await modal.getByLabel('Value').fill("'bar'");
    await modal.getByRole('button', { name: 'Apply' }).click();
    await expect(modal.locator('.run-recordings-run')).toHaveCount(2);
    await expect(modal.locator('.run-recordings-input-search-status')).toContainText('Search complete');
    const rootContainsRequest = new URL(runFetches.at(-1)!);
    expect(rootContainsRequest.searchParams.get('inputPath')).toBe('$');
    expect(rootContainsRequest.searchParams.get('inputOperator')).toBe('contains');
    expect(rootContainsRequest.searchParams.get('inputValue')).toBe("'bar'");

    await modal.getByRole('button', { name: 'Clear' }).click();
    await expect(modal.locator('.run-recordings-page-status')).toHaveText('Page 1 of 2');

    await modal.getByLabel('Input JSON path').fill('$.missing');
    await expect(modal.getByRole('dialog', { name: 'Saved input JSON paths' })).toHaveCount(0);
    await operatorControl.click();
    await page.locator('.run-recordings-select__option').filter({ hasText: /^!=$/ }).click();
    await modal.getByLabel('Value').fill('bar');
    await modal.getByRole('button', { name: 'Apply' }).click();
    await expect(modal.locator('.run-recordings-input-search-status')).toContainText('12 matches found');
    await expect(modal.locator('.run-recordings-input-search-status')).toContainText('Search complete');
    await expect
      .poll(
        () =>
          runFetches.filter((requestUrl) => {
            const request = new URL(requestUrl);
            return (
              request.searchParams.get('inputPath') === '$.missing' &&
              request.searchParams.get('inputOperator') === '!='
            );
          }).length,
      )
      .toBeGreaterThan(1);
    const missingNotEqualsRequest = new URL(runFetches.at(-1)!);
    expect(missingNotEqualsRequest.searchParams.get('inputPath')).toBe('$.missing');
    expect(missingNotEqualsRequest.searchParams.get('inputOperator')).toBe('!=');
    expect(missingNotEqualsRequest.searchParams.get('inputValue')).toBe('bar');

    await operatorControl.click();
    await page.locator('.run-recordings-select__option').filter({ hasText: /^==$/ }).click();
    await modal.getByLabel('Value').fill('undefined');
    await modal.getByRole('button', { name: 'Apply' }).click();
    await expect(modal.locator('.run-recordings-input-search-status')).toContainText('12 matches found');
    await expect(modal.locator('.run-recordings-input-search-status')).toContainText('Search complete');
    const missingEqualsUndefinedRequest = new URL(runFetches.at(-1)!);
    expect(missingEqualsUndefinedRequest.searchParams.get('inputPath')).toBe('$.missing');
    expect(missingEqualsUndefinedRequest.searchParams.get('inputOperator')).toBe('==');
    expect(missingEqualsUndefinedRequest.searchParams.get('inputValue')).toBe('undefined');
  });

  test('deletes a run and opens replay through serialized recorder APIs', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('recoil-persist', JSON.stringify({ defaultExecutor: 'nodejs' }));
    });
    const { recordingFetches, replayProjectFetches, runFetches } = await installRunRecordingRoutes(page);
    const modal = await openLatestFlowRecordings(page);
    await choosePageSizeTen(modal);

    const firstRun = modal.locator('.run-recordings-run').first();
    await deleteRecording(page, firstRun);
    await expect(modal.locator('.run-recordings-page-status')).toHaveText('Page 1 of 2');
    await expect(modal.locator('.run-recordings-run').first()).toBeVisible();

    await modal.locator('.run-recordings-run').first().locator('.run-recordings-run-open-button').click();
    await expect.poll(() => recordingFetches.length).toBe(1);
    expect(recordingFetches[0]).toBe('recording-b-2');
    await expect.poll(() => replayProjectFetches.length).toBe(1);
    expect(replayProjectFetches[0]).toBe('recording-b-2');
    await expect(page.locator('.dashboard-empty-state')).toBeHidden();
    await expect(page.locator('.Toastify__toast', { hasText: 'Failed to open project' })).toHaveCount(0);
    const editorFrame = page.frameLocator('iframe.dashboard-editor-frame');
    await expect(editorFrame.getByRole('button', { name: 'Play Recording', exact: true })).toBeVisible();
    await expect(editorFrame.getByRole('button', { name: 'Unload Recording', exact: true })).toHaveCount(0);
    await expect(editorFrame.locator('.recording-border')).toBeVisible();
    await editorFrame.locator('.more-menu').click();
    await expect(editorFrame.getByText('Not used during recording playback', { exact: true })).toBeVisible();
    await expect(editorFrame.getByRole('group', { name: 'Executor mode' })).toHaveCount(0);
    await editorFrame.locator('.more-menu').click();

    await openAdditionalProjectTab(page, '/workflows/Ordinary project.rivet-project');
    const ordinaryProjectTab = editorFrame.locator('.project').filter({ hasText: 'Ordinary project' });
    await expect(ordinaryProjectTab).toHaveClass(/active/);
    await expect(editorFrame.locator('.recording-border')).toHaveCount(0);
    await expect(editorFrame.getByRole('button', { name: 'Play Recording', exact: true })).toHaveCount(0);
    await expect(editorFrame.getByRole('button', { name: 'Unload Recording', exact: true })).toHaveCount(0);

    await editorFrame.locator('.project').filter({ hasText: 'Replay recording-b-2' }).click();
    await expect(editorFrame.locator('.recording-border')).toBeVisible();
    await expect(editorFrame.getByRole('button', { name: 'Play Recording', exact: true })).toBeVisible();
    await expect(editorFrame.getByRole('button', { name: 'Unload Recording', exact: true })).toHaveCount(0);

    const replayTab = editorFrame.locator('.project').filter({ hasText: 'Replay recording-b-2' });
    await replayTab.hover();
    await replayTab.locator('.close-project').click();
    await expect(replayTab).toHaveCount(0);
    await expect(ordinaryProjectTab).toHaveClass(/active/);
    await expect(editorFrame.getByRole('button', { name: 'Play Recording', exact: true })).toHaveCount(0);
    await editorFrame.locator('.more-menu').click();
    const executorMode = editorFrame.getByRole('group', { name: 'Executor mode' });
    await expect(executorMode).toBeVisible();
    await expect(executorMode.getByRole('button', { name: 'Node', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await editorFrame.locator('.more-menu').click();
    // A file loaded over an ordinary project still supports returning to live mode.
    for (const frame of page.frames()) {
      await frame.evaluate((recording) => {
        Object.defineProperty(window, 'showOpenFilePicker', {
          configurable: true,
          value: async () => [
            {
              name: 'overlay.rivet-recording',
              getFile: async () => new File([recording], 'overlay.rivet-recording'),
            },
          ],
        });
      }, createSerializedRecording('recording-b-2'));
    }
    await editorFrame.locator('.more-menu').click();
    await editorFrame.getByRole('button', { name: 'Load Recording', exact: true }).click();
    const unload = editorFrame.getByRole('button', { name: 'Unload Recording', exact: true });
    await expect(unload).toBeVisible();
    // Keep the incidental close control moving until its toast expires. The
    // load-error contract must not depend on winning an actionability race.
    await editorFrame.locator('head').evaluate((head) => {
      const style = document.createElement('style');
      style.textContent =
        '@keyframes recording-toast-motion { from { transform: translateX(0); } to { transform: translateX(12px); } }' +
        '.Toastify__close-button { animation: recording-toast-motion 333ms linear infinite alternate !important; }';
      head.append(style);
    });
    for (const failure of ['read', 'parse', 'cancel'] as const) {
      for (const frame of page.frames()) {
        await frame.evaluate((mode) => {
          Object.defineProperty(window, 'showOpenFilePicker', {
            configurable: true,
            value: async () => {
              if (mode === 'cancel') throw new DOMException('User cancelled', 'AbortError');
              return [
                {
                  name: 'failed.rivet-recording',
                  getFile: async () => {
                    if (mode === 'read') throw new Error('Could not read selected recording');
                    return new File(['{invalid recording JSON'], 'failed.rivet-recording');
                  },
                },
              ];
            },
          });
        }, failure);
      }
      await editorFrame.locator('.more-menu').click();
      await editorFrame.getByRole('button', { name: 'Load Recording', exact: true }).click();
      if (failure !== 'cancel') {
        const notification = editorFrame
          .locator('.Toastify__toast--error')
          .filter({ hasText: 'Failed to load recording' });
        await expect(notification).toBeVisible();
        if (failure === 'read') await expect(notification).toContainText('Could not read selected recording');
        // The toast expires on its own; its moving close button can disappear
        // between the visibility assertion and Playwright's actionability check.
        await expect(notification).toHaveCount(0);
      }
      await expect(unload).toBeVisible();
    }
    await unload.click();
    await expect(editorFrame.locator('.Toastify__toast--error')).toHaveCount(0);
    await expect(unload).toHaveCount(0);
    await expect(editorFrame.getByRole('button', { name: 'Play Recording', exact: true })).toHaveCount(0);
    await expect(ordinaryProjectTab).toHaveClass(/active/);
    await expect(modal).toBeHidden();
    await expect(page.getByText('Found: 11')).toBeVisible();

    const runFetchCountAfterReplayOpen = runFetches.length;
    await page.getByRole('button', { name: 'Run recordings' }).click();
    await expect(modal).toBeVisible();
    await expect(modal.locator('.run-recordings-page-status')).toHaveText('Page 1 of 2');
    await expect(modal.locator('.run-recordings-run').first()).toBeVisible();
    expect(runFetches.length).toBe(runFetchCountAfterReplayOpen);

    await modal.getByLabel('Close run recordings').click();
    await expect(modal).toBeHidden();
    await expect(page.getByText(/^Found:/)).toHaveCount(0);
  });

  test('keeps the recordings dialog open with progress while a replay loads', async ({ page }) => {
    const recordingGate = responseGate();
    const { recordingFetches, replayProjectFetches } = await installRunRecordingRoutes(page, {
      recordingGate: recordingGate.promise,
    });
    const modal = await openLatestFlowRecordings(page);
    const run = modal.locator('.run-recordings-run').first();
    const otherRun = modal.locator('.run-recordings-run').nth(1);

    await run.locator('.run-recordings-run-open-button').click();
    await expect.poll(() => recordingFetches).toEqual(['recording-b-1']);
    await expect(modal).toBeVisible();
    await expect(modal.locator('.run-recordings-shell')).toHaveAttribute('aria-busy', 'true');
    await expect(modal.getByRole('button', { name: 'Refresh run recordings', exact: true })).toBeDisabled();
    await expect(run.locator('.run-recordings-run-open-button')).toBeDisabled();
    await expect(run.getByRole('button', { name: 'Recording actions', exact: true })).toBeDisabled();
    await expect(run.getByRole('status')).toHaveText('Opening…');
    await expect(otherRun.getByText('Opening…', { exact: true })).toHaveCount(0);
    await expect(otherRun.locator('.run-recordings-run-open-button')).toBeDisabled();
    await expect(otherRun.getByRole('button', { name: 'Recording actions', exact: true })).toBeDisabled();

    recordingGate.release();
    await expect.poll(() => replayProjectFetches).toEqual(['recording-b-1']);
    await expect(modal).toBeHidden();
    await expect(
      page.frameLocator('iframe.dashboard-editor-frame').getByRole('button', { name: 'Play Recording', exact: true }),
    ).toBeVisible();
  });

  test('keeps the recordings dialog open and restores its controls when opening fails', async ({ page }) => {
    const { recordingFetches } = await installRunRecordingRoutes(page, {
      recordingError: 'The recording is no longer available.',
    });
    const modal = await openLatestFlowRecordings(page);
    const run = modal.locator('.run-recordings-run').first();

    await run.locator('.run-recordings-run-open-button').click();
    await expect.poll(() => recordingFetches).toEqual(['recording-b-1']);
    await expect(modal).toBeVisible();
    await expect(modal.locator('.run-recordings-error')).toContainText('The recording is no longer available.');
    await expect(modal.locator('.run-recordings-shell')).toHaveAttribute('aria-busy', 'false');
    await expect(run.locator('.run-recordings-run-open-button')).toBeEnabled();
    await expect(run.getByRole('button', { name: 'Recording actions', exact: true })).toBeEnabled();
  });

  test('shows recorded LLM response duration instead of accelerated replay time', async ({ page }, testInfo) => {
    const { recordingFetches, replayProjectFetches } = await installRunRecordingRoutes(page, {
      includeResponseInspectorRun: true,
    });
    const modal = await openLatestFlowRecordings(page, 13);

    const inspectorRun = modal.locator('.run-recordings-run').filter({
      has: page.locator('.run-recordings-run-duration', { hasText: '1m 35.00s' }),
    });
    await expect
      .poll(async () => {
        await modal.locator('.run-recordings-list').evaluate((element) => {
          element.scrollTop = element.scrollHeight;
        });
        return inspectorRun.count();
      })
      .toBe(1);
    await expect(inspectorRun).toHaveCount(1);
    await inspectorRun.locator('.run-recordings-run-open-button').click();
    await expect.poll(() => recordingFetches).toEqual(['recording-b-inspector']);
    await expect.poll(() => replayProjectFetches).toEqual(['recording-b-inspector']);

    const editorFrame = page.frameLocator('iframe.dashboard-editor-frame');
    // Loading and playing are separate actions. The HA journey must use this
    // same control rather than expect execution results immediately on open.
    await expect(editorFrame.getByRole('button', { name: 'Play Recording', exact: true })).toBeVisible();
    await expect(editorFrame.locator('.response-inspector-button')).toHaveCount(0);
    await editorFrame.getByRole('button', { name: 'Play Recording', exact: true }).click();
    const inspectorButton = editorFrame.locator('.response-inspector-button');
    await expect(inspectorButton).toBeVisible();
    await inspectorButton.click();

    await expect(editorFrame.getByText('Response inspector', { exact: true })).toBeVisible();
    await expect(editorFrame.getByText('Profile fallbacks', { exact: true })).toBeVisible();
    await expect(editorFrame.getByText('Profile attempts (4)', { exact: true })).toBeVisible();
    await expect(editorFrame.getByText('Tool calls (0)', { exact: true })).toBeVisible();
    const modelCalls = editorFrame.locator('details').filter({
      has: editorFrame.locator('summary', { hasText: /^Model calls \(3\)$/ }),
    });
    const successfulCall = modelCalls.locator('article').filter({ hasText: 'Successful fallback' });
    await expect(successfulCall.locator(':scope > *')).toHaveText([
      'Profile: Successful fallback',
      'openai, model gpt-5',
      'round 1, attempt 3: success',
      '15.0 sec · 9,200 in, 2,378 out, 0 cached, 0 reasoning · cost unknown',
      'Finish reason: stop',
    ]);
    await expect(successfulCall.locator('code')).toHaveText(['Successful fallback', 'gpt-5']);
    await expect(modelCalls.locator('.rivet-agent-response-inspector-outcome-failure')).toHaveText([
      'provider-failure', 'provider-failure',
    ]);
    await expect(modelCalls.locator('.rivet-agent-response-inspector-outcome-success')).toHaveText('success');
    await modelCalls.screenshot({ path: testInfo.outputPath('response-inspector-model-outcomes.png') });
    await expect(editorFrame.getByText('liquid, model d1', { exact: true })).toHaveCount(2);
    await expect(editorFrame.getByText('response validation: failure, response parsing', { exact: true })).toBeVisible();
    const profileAttempts = editorFrame.locator('details').filter({
      has: editorFrame.locator('summary', { hasText: /^Profile attempts \(4\)$/ }),
    });
    const profile = profileAttempts.locator('article').filter({ hasText: 'First fallback' });
    await expect(profile.locator('code')).toHaveText(['First fallback', 'gpt-5']);
    await expect(profile.getByText('Round 1', { exact: true })).toHaveCount(1);
    await expect(profile.locator('strong')).toHaveText(['reliability check', 'request', 'reliability update']);
    await expect(profile).toContainText('reliability check: success, profile available');
    await expect(profile).toContainText('request: attempt 1, success, HTTP 200');
    await expect(profile).toContainText('reliability update: recorded success, profile available');
    await expect(profile.locator('.rivet-agent-response-inspector-outcome-success')).toHaveCount(3);
    await expect(profileAttempts.locator('.rivet-agent-response-inspector-outcome-failure')).toHaveText('failure');
    await expect(
      editorFrame.getByText(
        'response validation: attempt 1, failure, duration unavailable, 1000 input / 0 output tokens, cost unknown',
        { exact: true },
      ),
    ).toBeVisible();
    await expect(editorFrame.getByText('95.0 sec', { exact: true })).toBeVisible();
    await expect(editorFrame.getByText('0.00 sec', { exact: true })).toHaveCount(0);
    await expect(editorFrame.getByText(/^15\.0 sec/)).toBeVisible();

    await editorFrame.getByRole('button', { name: 'Close modal', exact: true }).click();
    await editorFrame.getByRole('button', { name: 'Open Run Activity', exact: true }).click();
    await expect(editorFrame.locator('[aria-label="Run Activity"]')).toContainText('Completed / 1m 35.00s');
  });

  test('keeps captured LLM failure outputs visible alongside a replayed error', async ({ page }) => {
    const { recordingFetches, replayProjectFetches } = await installRunRecordingRoutes(page);
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await authenticateIfNeeded(page);
    await waitForDashboardReady(page);

    await page.getByRole('button', { name: 'Run recordings' }).click();
    const modal = page.getByTestId('run-recordings-modal');
    await expect(modal).toBeVisible();
    await modal.locator('.run-recordings-select__control').click();
    await page.locator('.run-recordings-select__option', { hasText: 'Published Flow' }).click();
    await expect(modal.locator('.run-recordings-workflow-name')).toHaveText('Published Flow');

    const failedRun = modal.locator('.run-recordings-run').filter({
      has: page.locator('.run-recordings-badge.failed', { hasText: 'Failed' }),
    });
    await expect(failedRun).toHaveCount(1);
    await failedRun.locator('.run-recordings-run-open-button').click();
    await expect.poll(() => recordingFetches).toEqual(['recording-a-1']);
    await expect.poll(() => replayProjectFetches).toEqual(['recording-a-1']);

    const editorFrame = page.frameLocator('iframe.dashboard-editor-frame');
    await editorFrame.getByRole('button', { name: 'Play Recording', exact: true }).click();
    const failedNodeOutput = editorFrame.locator('.node[data-nodeid="replay-llm"] .node-output');
    await expect(failedNodeOutput).toContainText('AbortError: Aborted');
    await expect(failedNodeOutput).toContainText('preserved-failure-request');
    await failedNodeOutput.hover();
    await failedNodeOutput.locator('.expand-button').click();
    const fullscreenOutput = editorFrame.getByTestId('fullscreen-output-modal');
    await expect(fullscreenOutput).toContainText('AbortError: Aborted');
    await expect(fullscreenOutput).toContainText('preserved-failure-request');
    await expect(fullscreenOutput).toContainText('preserved-failure-attempt');
  });

  for (const diagnosticFormat of ['current', 'legacy'] as const) {
    test(`shows ${diagnosticFormat} Decision AI failure reason and enabled request/response bodies in node and full output replay`, async ({
      page,
    }) => {
      await installRunRecordingRoutes(page);
      const firstProfileName = diagnosticFormat === 'current' ? 'Classifier Profile' : 'Some classifier profile';
      const firstProfileLabel = diagnosticFormat === 'current' ? 'Decision AI Profile' : firstProfileName;
      const recordedFailure =
        'ClassifierProfileExhaustedError: Classifier profile chain exhausted.\n1. Some classifier profile (perplexity/pplx-decider-v1.1-27b): failed — Perplexity rejected the request (HTTP 400); 2 provider attempts\n2. Another classifier profile (perplexity/pplx-decider-v1.1-27b): failed — Perplexity rejected the request (HTTP 400).\n\nAttempt details:\nProfile 1 (Some classifier profile), http attempt 1 failure (HTTP 503): Perplexity rejected the request (HTTP 503).\nProfile 1 (Some classifier profile), http attempt 2 failure (HTTP 400): Perplexity rejected the request (HTTP 400).\nProfile 2 (Another classifier profile), http attempt 1 failure (HTTP 400): Perplexity rejected the request (HTTP 400).';
      const failure =
        diagnosticFormat === 'legacy'
          ? recordedFailure
          : recordedFailure
              .replaceAll('Some classifier profile', firstProfileLabel)
              .replace(
                'ClassifierProfileExhaustedError: Classifier profile chain exhausted.',
                'DecisionAIProfileExhaustedError: Decision AI profile chain exhausted.',
              );
      await page.route('**/api/workflows/recordings/recording-a-1/recording', async (route) => {
        const recording = JSON.parse(createFailedLlmOutputRecording('recording-a-1'));
        const event = recording.recording.events.find((item: any) => item.type === 'nodeError');
        event.data.error = failure;
        const requests = [
          { profileIndex: 0, profileName: firstProfileName, attemptIndex: 0, status: 503 },
          { profileIndex: 0, profileName: firstProfileName, attemptIndex: 1, status: 400 },
          { profileIndex: 1, profileName: 'Another classifier profile', attemptIndex: 0, status: 400 },
        ].map((request, index) => ({
          type: 'llmProfileAttempt',
          ts: event.ts - 3 + index,
          data: {
            ...request,
            execution: event.data.execution,
            nodeId: event.data.nodeId,
            processId: event.data.processId,
            eventId: `classifier-request-${index}`,
            family: 'classifier',
            roundIndex: 0,
            provider: 'perplexity',
            model: 'pplx-decider-v1.1-27b',
            stage: 'request',
            outcome: 'failure',
            failureKind: 'http',
            error: `Perplexity rejected the request (HTTP ${request.status}).`,
          },
        }));
        // Older debugger transports may redeliver the same request without
        // additive classifier fields. Both inspector and journal must retain
        // the observed identity and report three requests, not two or four.
        const legacyRedelivery = {
          ...requests[0]!,
          data: {
            execution: event.data.execution,
            nodeId: event.data.nodeId,
            processId: event.data.processId,
            eventId: requests[0]!.data.eventId,
            roundIndex: 0,
            provider: 'perplexity',
            model: 'pplx-decider-v1.1-27b',
            stage: 'request',
            outcome: 'failure',
          },
        };
        recording.recording.events.splice(3, 0, ...requests, legacyRedelivery);
        event.data.outputs = {
          requestBody: {
            type: 'object',
            value: { model: 'pplx-decider-v1.1-27b', state: 'captured-classifier-evidence' },
          },
          responseBody: { type: 'object', value: { error: { message: 'classifier-model-unavailable' } } },
        };
        await route.fulfill({ contentType: 'text/plain', body: JSON.stringify(recording) });
      });
      await page.route('**/api/workflows/recordings/recording-a-1/replay-project', (route) =>
        route.fulfill({
          contentType: 'text/plain',
          body: createReplayProject('recording-a-1')
            .replace(':llmChatV2', ':classifierEvaluate')
            .replace('provider: openai', 'provider: perplexity')
            .replace('model: gpt-5', 'model: pplx-decider-v1.1-27b'),
        }),
      );
      await page.goto('/', { waitUntil: 'domcontentloaded' });
      await authenticateIfNeeded(page);
      await waitForDashboardReady(page);
      await page.getByRole('button', { name: 'Run recordings' }).click();
      const modal = page.getByTestId('run-recordings-modal');
      await modal.locator('.run-recordings-select__control').click();
      await page.locator('.run-recordings-select__option', { hasText: 'Published Flow' }).click();
      const failedRun = modal
        .locator('.run-recordings-run')
        .filter({ has: page.locator('.run-recordings-badge.failed', { hasText: 'Failed' }) });
      await failedRun.locator('.run-recordings-run-open-button').click();
      const editor = page.frameLocator('iframe.dashboard-editor-frame');
      await editor.getByRole('button', { name: 'Play Recording', exact: true }).click();
      const output = editor.locator('.node[data-nodeid="replay-llm"] .node-output');
      await expect(output).toContainText(
        diagnosticFormat === 'legacy' ? 'ClassifierProfileExhaustedError' : 'DecisionAIProfileExhaustedError',
      );
      await expect(output).toContainText('HTTP 400');
      await expect(output).toContainText('HTTP 503');
      await expect(output).toContainText(`Profile 1 (${firstProfileLabel}), http attempt 1 failure`);
      await expect(output).toContainText('Profile 2 (Another classifier profile), http attempt 1 failure');
      await expect(output).toContainText('captured-classifier-evidence');
      await output.hover();
      await output.locator('.response-inspector-button').click();
      const inspector = editor.locator('.rivet-agent-response-inspector-content');
      await expect(inspector).toContainText('Decision AI requests');
      await expect(inspector).toContainText(`Profile ${firstProfileLabel}`);
      await expect(inspector).toContainText('Profile Another classifier profile');
      const requests = inspector.locator('details').filter({
        has: editor.locator('summary', { hasText: /^Decision AI requests$/ }),
      });
      const primaryProfile = requests.locator('article').filter({ hasText: firstProfileLabel });
      await expect(primaryProfile).toHaveCount(1);
      await expect(primaryProfile.locator('strong')).toHaveText(['request', 'request']);
      await expect(inspector).toContainText('HTTP 503');
      await expect(inspector).toContainText('HTTP 400');
      await expect(inspector).toContainText('usage not reported');
      await expect(inspector).toContainText('cost unknown');
      await expect(
        inspector
          .locator('dt')
          .filter({ hasText: /^Decision AI requests$/ })
          .locator('..'),
      ).toContainText('3');
      await expect(
        inspector
          .locator('dt')
          .filter({ hasText: /^Provider request retries$/ })
          .locator('..'),
      ).toContainText('1');
      await expect(
        inspector
          .locator('dt')
          .filter({ hasText: /^Profile fallbacks$/ })
          .locator('..'),
      ).toContainText('1');
      await expect(inspector).not.toContainText('round');
      await expect(inspector).not.toContainText('Tool calls');
      await expect(inspector).not.toContainText('captured-classifier-evidence');
      await editor.getByRole('button', { name: 'Close modal', exact: true }).click();
      await output.hover();
      await output.locator('.expand-button').click();
      const fullscreen = editor.getByTestId('fullscreen-output-modal');
      await expect(fullscreen).toContainText('HTTP 400');
      await expect(fullscreen).toContainText('Attempt details:');
      await expect(fullscreen).toContainText(`Profile 1 (${firstProfileLabel}), http attempt 2 failure`);
      await expect(fullscreen).toContainText('Profile 2 (Another classifier profile), http attempt 1 failure');
      await expect(fullscreen).toContainText('HTTP 503');
      await expect(fullscreen).toContainText('captured-classifier-evidence');
      await expect(fullscreen).toContainText('classifier-model-unavailable');
      await fullscreen.locator('.response-inspector-button').click();
      await expect(inspector).toContainText('Profile Another classifier profile');
      await editor.getByRole('button', { name: 'Close modal', exact: true }).last().click();
      await expect(inspector).not.toBeVisible();
      await expect(fullscreen).toHaveAttribute('data-modal-stack', '0');
      await fullscreen.focus();
      await page.keyboard.press('Escape');
      await expect(fullscreen).not.toBeVisible();
      await editor.getByRole('button', { name: 'Open Run Activity', exact: true }).click();
      const drawer = editor.locator('[aria-label="Run Activity"]');
      await expect(drawer).toContainText('3 Decision AI requests');
      const row = drawer.locator('.run-activity-row').filter({ hasText: 'Recorded response' });
      await row.locator('.run-activity-row-toggle').click();
      await expect(row).toContainText('Decision AI requests');
      await expect(row).toContainText(`Profile: ${firstProfileLabel}`);
      await expect(row).toContainText('HTTP 503');
      await expect(row).toContainText('usage not reported');
      await expect(row).toContainText('cost unknown');
      await drawer.getByRole('button', { name: 'Show Run Activity filters' }).click();
      const search = drawer.getByRole('searchbox', { name: 'Search Run Activity by node title or metadata' });
      await search.fill(firstProfileLabel);
      await expect(row).toBeVisible();
      await search.fill('');
      await row.getByRole('button', { name: 'Inspect response', exact: true }).click();
      await expect(inspector).toContainText('Profile Another classifier profile');
    });
  }

  test('classifier success inspector and model activity show suspension, fallback, usage and unreached profiles', async ({
    page,
  }) => {
    await installRunRecordingRoutes(page);
    await page.route('**/api/workflows/recordings/recording-a-1/recording', async (route) => {
      const recording = JSON.parse(createFailedLlmOutputRecording('recording-a-1'));
      const finish = recording.recording.events.find((event: any) => event.type === 'nodeError');
      finish.type = 'nodeFinish';
      delete finish.data.error;
      finish.data.outputs = {
        answers: { type: 'object', value: { answer: true } },
        usage: { type: 'object', value: { inputTokens: 1000, outputTokens: 8 } },
      };
      const terminal = recording.recording.events.find((event: any) => event.type === 'graphAbort');
      terminal.type = 'graphFinish';
      delete terminal.data.error;
      delete terminal.data.successful;
      terminal.data.outputs = {};
      const base = {
        execution: finish.data.execution,
        nodeId: finish.data.nodeId,
        processId: finish.data.processId,
        family: 'classifier',
        roundIndex: 0,
        provider: 'perplexity',
        model: 'pplx-decider-v1.1-27b',
      };
      const decisions = [
        {
          ...base,
          eventId: 'suspended',
          profileIndex: 0,
          profileName: 'Suspended classifier',
          stage: 'health-gate',
          outcome: 'skipped',
          healthDisposition: 'deny',
          healthState: 'open',
        },
        {
          ...base,
          eventId: 'winner',
          profileIndex: 1,
          profileName: 'Fast backup',
          stage: 'request',
          attemptIndex: 0,
          outcome: 'success',
          status: 200,
          classifierUsage: { inputTokens: 1000, outputTokens: 8, estimatedCostUsd: 0.00004 },
        },
        {
          ...base,
          eventId: 'unused',
          profileIndex: 2,
          profileName: 'Unused classifier',
          stage: 'configuration',
          outcome: 'skipped',
          skipReason: 'unreached',
        },
      ];
      recording.recording.events.splice(
        3,
        0,
        ...decisions.map((data, index) => ({ type: 'llmProfileAttempt', data, ts: finish.ts - 3 + index })),
      );
      await route.fulfill({ contentType: 'text/plain', body: JSON.stringify(recording) });
    });
    await page.route('**/api/workflows/recordings/recording-a-1/replay-project', (route) =>
      route.fulfill({
        contentType: 'text/plain',
        body: createReplayProject('recording-a-1')
          .replace(':llmChatV2', ':classifierEvaluate')
          .replace('provider: openai', 'provider: perplexity')
          .replace('model: gpt-5', 'model: pplx-decider-v1.1-27b'),
      }),
    );
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await authenticateIfNeeded(page);
    await waitForDashboardReady(page);
    await page.getByRole('button', { name: 'Run recordings' }).click();
    const modal = page.getByTestId('run-recordings-modal');
    await modal.locator('.run-recordings-select__control').click();
    await page.locator('.run-recordings-select__option', { hasText: 'Published Flow' }).click();
    await modal
      .locator('.run-recordings-run')
      .filter({ has: page.locator('.run-recordings-badge.failed') })
      .locator('.run-recordings-run-open-button')
      .click();
    const editor = page.frameLocator('iframe.dashboard-editor-frame');
    await editor.getByRole('button', { name: 'Play Recording', exact: true }).click();
    const output = editor.locator('.node[data-nodeid="replay-llm"] .node-output');
    await output.hover();
    await output.locator('.response-inspector-button').click();
    const inspector = editor.locator('.rivet-agent-response-inspector-content');
    await expect(inspector).toContainText('completed');
    await expect(inspector).toContainText('15.0 sec');
    await expect(inspector).toContainText('Profile Fast backup');
    await expect(inspector).toContainText('profile suspended, skipped');
    await expect(inspector).toContainText('not reached');
    await expect(inspector).toContainText('1,000');
    await expect(inspector).toContainText('$0.000040');
    await expect(inspector).not.toContainText('round');
    await expect(
      inspector
        .locator('dt')
        .filter({ hasText: /^Decision AI requests$/ })
        .locator('..'),
    ).toContainText('1');
    await expect(
      inspector
        .locator('dt')
        .filter({ hasText: /^Profile fallbacks$/ })
        .locator('..'),
    ).toContainText('1');
    await editor.getByRole('button', { name: 'Close modal', exact: true }).click();
    await editor.getByRole('button', { name: 'Open Run Activity', exact: true }).click();
    const drawer = editor.locator('[aria-label="Run Activity"]');
    await expect(drawer).toContainText('1 Decision AI request');
    await expect(drawer).toContainText('1000 in / 8 out tokens');
    await expect(drawer).toContainText('$0.000040');
    await drawer.getByRole('button', { name: 'Show Run Activity filters' }).click();
    await drawer.getByRole('button', { name: 'Models and tools', exact: true }).click();
    await drawer.getByRole('searchbox', { name: 'Search Run Activity by node title or metadata' }).fill('Fast backup');
    const row = drawer.locator('.run-activity-row');
    await expect(row).toHaveCount(1);
    await row.locator('.run-activity-row-toggle').click();
    await expect(row).toContainText('Profile: Fast backup');
    await row.getByRole('button', { name: 'Inspect response', exact: true }).click();
    await expect(inspector).toContainText('Profile Fast backup');
  });

  test('shows canceled classifier requests as interrupted without a provider failure category', async ({ page }) => {
    await installRunRecordingRoutes(page);
    await page.route('**/api/workflows/recordings/recording-a-1/recording', async (route) => {
      const recording = JSON.parse(createFailedLlmOutputRecording('recording-a-1'));
      const nodeStart = recording.recording.events.find((item: any) => item.type === 'nodeStart');
      recording.recording.events.splice(3, 0, {
        type: 'llmProfileAttempt',
        ts: nodeStart.ts + 1,
        data: {
          ...nodeStart.data,
          eventId: 'classifier-request-aborted',
          family: 'classifier',
          profileIndex: 0,
          attemptIndex: 0,
          roundIndex: 0,
          stage: 'request',
          outcome: 'aborted',
          provider: 'perplexity',
          model: 'pplx-decider-v1.1-27b',
          error: 'Perplexity request was canceled.',
        },
      });
      await route.fulfill({ contentType: 'text/plain', body: JSON.stringify(recording) });
    });
    await page.route('**/api/workflows/recordings/recording-a-1/replay-project', (route) =>
      route.fulfill({
        contentType: 'text/plain',
        body: createReplayProject('recording-a-1')
          .replace(':llmChatV2', ':classifierEvaluate')
          .replace('provider: openai', 'provider: perplexity')
          .replace('model: gpt-5', 'model: pplx-decider-v1.1-27b'),
      }),
    );
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await authenticateIfNeeded(page);
    await waitForDashboardReady(page);
    await page.getByRole('button', { name: 'Run recordings' }).click();
    const modal = page.getByTestId('run-recordings-modal');
    await modal.locator('.run-recordings-select__control').click();
    await page.locator('.run-recordings-select__option', { hasText: 'Published Flow' }).click();
    const failedRun = modal
      .locator('.run-recordings-run')
      .filter({ has: page.locator('.run-recordings-badge.failed', { hasText: 'Failed' }) });
    await failedRun.locator('.run-recordings-run-open-button').click();
    const editor = page.frameLocator('iframe.dashboard-editor-frame');
    await editor.getByRole('button', { name: 'Play Recording', exact: true }).click();
    await editor.getByRole('button', { name: 'Open Run Activity', exact: true }).click();
    const drawer = editor.locator('[aria-label="Run Activity"]');
    const row = drawer.locator('.run-activity-row').filter({ hasText: 'Recorded response' });
    await row.locator('.run-activity-row-toggle').click();
    const attempt = row.locator('.run-activity-child').filter({ hasText: 'Perplexity request was canceled.' });
    await expect(attempt).toBeVisible();
    await expect(attempt.locator('.status-interrupted')).toBeVisible();
    await expect(attempt).not.toContainText('transport');
    await expect(attempt).not.toContainText('configuration');
  });

  test('saves the loaded recording artifact after playback instead of a replay timeline', async ({ page }) => {
    await page.addInitScript(() => {
      const exportState = {
        cancelNextSave: false,
        fallbackDownloads: 0,
        savedFiles: [] as Array<{ suggestedName: string; content: string }>,
      };
      Object.defineProperty(window, 'showSaveFilePicker', {
        configurable: true,
        value: async ({ suggestedName }: { suggestedName: string }) => {
          if (exportState.cancelNextSave) {
            exportState.cancelNextSave = false;
            throw new DOMException('The user aborted a request.', 'AbortError');
          }

          return {
            createWritable: async () => ({
              write: async (content: string) => {
                exportState.savedFiles.push({ suggestedName, content });
              },
              close: async () => {},
            }),
          };
        },
      });
      const originalAnchorClick = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function click() {
        if (this.download.endsWith('.rivet-recording')) {
          exportState.fallbackDownloads += 1;
          return;
        }
        originalAnchorClick.call(this);
      };
      (window as typeof window & { __rivetRecordingExportState?: typeof exportState }).__rivetRecordingExportState =
        exportState;
    });
    await installRunRecordingRoutes(page, { includeResponseInspectorRun: true });
    const modal = await openLatestFlowRecordings(page, 13);
    const inspectorRun = modal.locator('.run-recordings-run').filter({
      has: page.locator('.run-recordings-run-duration', { hasText: '1m 35.00s' }),
    });
    await expect
      .poll(async () => {
        await modal.locator('.run-recordings-list').evaluate((element) => {
          element.scrollTop = element.scrollHeight;
        });
        return inspectorRun.count();
      })
      .toBe(1);
    await inspectorRun.locator('.run-recordings-run-open-button').click();

    const editorFrame = page.frameLocator('iframe.dashboard-editor-frame');
    const editorElement = page.locator('iframe.dashboard-editor-frame');
    const recordingExportState = () =>
      editorElement.evaluate((frame) => {
        const editorWindow = (frame as HTMLIFrameElement).contentWindow as
          | (Window & {
              __rivetRecordingExportState?: {
                cancelNextSave: boolean;
                fallbackDownloads: number;
                savedFiles: Array<{ content: string }>;
              };
            })
          | null;
        return editorWindow?.__rivetRecordingExportState;
      });

    await expect(editorFrame.getByRole('button', { name: 'Save Recording', exact: true })).toHaveCount(0);
    await editorFrame.locator('button.more-menu').click();
    await editorFrame.getByRole('button', { name: 'Export recording', exact: true }).click();
    await expect.poll(async () => (await recordingExportState())?.savedFiles.length).toBe(1);
    const savedBeforePlayback = (await recordingExportState())?.savedFiles[0]?.content;
    const firstRecording = JSON.parse(savedBeforePlayback!) as {
      recording: { startTs: number; finishTs: number; events: Array<{ type: string; data: { durationMs?: number } }> };
    };
    expect(firstRecording.recording.finishTs - firstRecording.recording.startTs).toBe(95_000);
    expect(firstRecording.recording.events.find((event) => event.type === 'nodeFinish')?.data.durationMs).toBe(95_000);

    await editorFrame.getByRole('button', { name: 'Play Recording', exact: true }).click();
    await expect(editorFrame.locator('.response-inspector-button')).toBeVisible();
    await expect(editorFrame.getByRole('button', { name: 'Save Recording', exact: true })).toHaveCount(0);
    await editorFrame.locator('button.more-menu').click();
    await editorFrame.getByRole('button', { name: 'Export recording', exact: true }).click();
    await expect.poll(async () => (await recordingExportState())?.savedFiles.length).toBe(2);
    expect((await recordingExportState())?.savedFiles[1]?.content).toBe(savedBeforePlayback);

    await editorElement.evaluate((frame) => {
      const editorWindow = (frame as HTMLIFrameElement).contentWindow as
        | (Window & { __rivetRecordingExportState?: { cancelNextSave: boolean } })
        | null;
      if (editorWindow?.__rivetRecordingExportState) {
        editorWindow.__rivetRecordingExportState.cancelNextSave = true;
      }
    });
    await editorFrame.locator('button.more-menu').click();
    await editorFrame.getByRole('button', { name: 'Export recording', exact: true }).click();
    await expect
      .poll(async () => await recordingExportState())
      .toMatchObject({
        fallbackDownloads: 0,
        savedFiles: [{ content: savedBeforePlayback }, { content: savedBeforePlayback }],
      });
  });

  test('stops an active input search when the modal closes', async ({ page }) => {
    const continuation = holdInputContinuations();
    const { runFetches } = await installRunRecordingRoutes(page, {
      latestFlowRunCount: 30,
      beforeRuns: continuation.beforeRuns,
    });
    try {
      const modal = await openLatestFlowRecordings(page, 30);
      await choosePageSizeTen(modal, 3);

      await modal.getByRole('button', { name: 'Filter by input' }).click();
      await modal.getByLabel('Input JSON path').fill('$.missing');
      await modal.locator('.run-recordings-input-filter-operator .run-recordings-select__control').click();
      await page.locator('.run-recordings-select__option').filter({ hasText: /^!=$/ }).click();
      await modal.getByLabel('Value').fill('bar');
      await modal.getByRole('button', { name: 'Apply' }).click();
      await expect(modal.locator('.run-recordings-input-search-status')).toContainText('10 matches found');
      await expect(modal.getByRole('button', { name: 'Stop search' })).toBeVisible();
      await expect.poll(() => runFetches.some((url) => new URL(url).searchParams.has('inputAfter'))).toBe(true);

      const requestCountAtClose = runFetches.length;
      const aborted = page.waitForEvent('requestfailed', (request) =>
        new URL(request.url()).searchParams.has('inputAfter'),
      );
      await modal.getByLabel('Close run recordings').click();
      await aborted;
      continuation.release();
      await expect(modal).toBeHidden();
      await expect(page.getByText(/^Found:/)).toHaveCount(0);
      expect(runFetches.length).toBe(requestCountAtClose);
    } finally {
      continuation.release();
    }
  });
});
