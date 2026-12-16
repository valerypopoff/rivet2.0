import {
  applyHostedRuntimeConfig,
  normalizeHostedRuntimeConfig,
  RIVET_API_BASE_URL,
} from '../../studio-server-shared/hosted-env';
import type {
  ProjectBundleImportResult,
  ProjectBundleUploadFile,
} from '../../studio-server-shared/project-bundle-types';
import {
  WORKFLOW_TREE_CLIENT_ID_HEADER,
  type WorkflowProjectReferencesResponse,
  type WorkflowTreeChangeEvent,
  type WorkflowTreeSyncState,
} from '../../studio-server-shared/workflow-types';
import type {
  WorkflowFolderItem,
  WorkflowProjectDeleteResponse,
  WorkflowProjectDownloadVersion,
  WorkflowMoveResponse,
  WorkflowProjectItem,
  WorkflowPublicationPreconditions,
  WorkflowProjectWebAppAccessDraft,
  WorkflowProjectWebAppPublicationDraft,
  WorkflowProjectWebAppsResponse,
  WorkflowProjectSettingsDraft,
  HostedRouteConfig,
  WorkflowRecordingFilterStatus,
  WorkflowRecordingInputFilter,
  WorkflowRecordingRunsPageResponse,
  WorkflowRecordingWorkflowListResponse,
  WorkflowRunStatisticsCatalogResponse,
  WorkflowRunStatisticsQuery,
  WorkflowRunStatisticsResponse,
  WorkflowRunStatisticsView,
  WorkflowPublishedVersionRestoreResponse,
  WorkflowPublishedVersionCommentResponse,
  WorkflowPublishedVersionStarResponse,
  WorkflowPublishedVersionPreviewResponse,
  WorkflowPublishedVersionSummary,
  WorkflowPublishedVersionsResponse,
  WorkflowTreeResponse,
} from './types';
import { createResponseError, parseJsonResponse, parseTextResponse } from './apiRequest';
import {
  requestNamespaceMutation,
  requestRecoverableMutation,
  requestStructuralMutation,
} from './workflowNamespaceMutations';
import type { WorkflowNamespaceMutation } from '../../studio-server-shared/workflow-namespace-types';
import type { StructuralCommand, StructuralMutation } from '../../studio-server-shared/workflow-mutation-contract';

const API = RIVET_API_BASE_URL;
export async function previewWorkflowBundleMerge(
  sourceBundleId: string,
  choices: import('../../studio-server-shared/workflow-bundle-types').BundleMergeChoices,
  signal: AbortSignal,
  suggestChanges = false,
) {
  return workflowJsonResponse<import('../../studio-server-shared/workflow-bundle-types').BundleMergePreview>(
    await fetch(
      `${API}/workflows/bundles/${encodeURIComponent(sourceBundleId)}/merge/preview${suggestChanges ? '?suggestChanges=1' : ''}`,
      {
        method: 'POST',
        signal,
        headers: { 'Content-Type': 'application/json', 'X-Rivet-Bundle-Intent': '1' },
        body: JSON.stringify(choices),
      },
    ),
  );
}

export function mergeWorkflowBundle(
  sourceBundleId: string,
  request: import('../../studio-server-shared/workflow-bundle-types').BundleMergeCommit,
  sourceNamespaceId: string,
  destinationNamespaceId: string,
) {
  return requestStructuralMutation<import('../../studio-server-shared/workflow-bundle-types').BundleMergeResult>({
    api: API,
    url: `${API}/workflows/bundles/${encodeURIComponent(sourceBundleId)}/merge`,
    command: { operation: 'merge-bundle', input: { sourceBundleId, ...request } },
    input: request,
    preconditions: { expectedSource: { id: sourceNamespaceId }, expectedDestinationId: destinationNamespaceId },
    headers: { 'X-Rivet-Bundle-Intent': '1', ...getWorkflowTreeMutationHeaders() },
  });
}

export async function requestWorkflowBundle<T>(
  path: string,
  input: unknown,
  signal?: AbortSignal,
  guards?: Omit<StructuralMutation, 'operationId' | 'expiresAt'> & { relativePath?: string },
): Promise<T> {
  const body = input as Record<string, unknown>;
  const source =
    guards?.expectedSource ?? (typeof body.namespaceId === 'string' ? { id: body.namespaceId } : undefined);
  if (source || guards?.expectedDestinationId !== undefined) {
    if (signal?.aborted) throw signal.reason;
    const bundleId = path.split('/')[1]!;
    const writeInput = /\/duplicate$/.test(path) ? { ...body, relativePath: guards?.relativePath } : body;
    const command =
      path === '/kind'
        ? { operation: 'bundle-kind', input: writeInput }
        : /\/delete$/.test(path)
          ? { operation: 'delete-bundle', input: { bundleId, ...writeInput } }
          : /\/duplicate$/.test(path)
            ? { operation: 'copy-bundle', input: { bundleId, ...writeInput } }
            : { operation: 'create-bundle', input: writeInput };
    return requestStructuralMutation<T>({
      api: API,
      url: `${API}/workflows/bundles${path}`,
      command: command as StructuralCommand,
      input: writeInput,
      preconditions: {
        ...(source ? { expectedSource: source } : {}),
        ...(guards?.expectedDestinationId !== undefined ? { expectedDestinationId: guards.expectedDestinationId } : {}),
      },
      headers: { 'X-Rivet-Bundle-Intent': '1', ...getWorkflowTreeMutationHeaders() },
    });
  }
  if (/\/duplicate$/.test(path)) {
    if (signal?.aborted) throw signal.reason;
    return requestRecoverableMutation<T>({
      mutateUrl: `${API}/workflows/bundles${path}`,
      recoverUrl: `${API}/workflows/bundles${path}/recover`,
      input: {
        ...(input as object),
        receipt: { operationId: crypto.randomUUID(), expiresAt: new Date(Date.now() + 10 * 60_000).toISOString() },
      },
      headers: { 'X-Rivet-Bundle-Intent': '1', ...getWorkflowTreeMutationHeaders() },
    });
  }
  return workflowJsonResponse<T>(
    await fetch(`${API}/workflows/bundles${path}`, {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
        'X-Rivet-Bundle-Intent': '1',
        ...getWorkflowTreeMutationHeaders(),
      },
      body: JSON.stringify(input),
    }),
  );
}
let workflowTreeClientId: string | null = null;

function createWorkflowTreeClientId(): string {
  const randomUuid = globalThis.crypto?.randomUUID?.();
  return randomUuid ?? `dashboard-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function getWorkflowTreeClientId(): string {
  return (workflowTreeClientId ??= createWorkflowTreeClientId());
}

export function getWorkflowTreeMutationHeaders(): Record<string, string> {
  return {
    [WORKFLOW_TREE_CLIENT_ID_HEADER]: getWorkflowTreeClientId(),
  };
}

const workflowJsonResponse = <T>(response: Response) =>
  parseJsonResponse<T>(response, {
    nonJsonErrorMessage:
      'Workflow API returned HTML instead of JSON. Make sure you are accessing the app through the proxy and that /api/workflows is routed to the API service.',
  });

const hostedProjectJsonResponse = <T>(response: Response) =>
  parseJsonResponse<T>(response, {
    nonJsonErrorMessage:
      'Project API returned HTML instead of JSON. Make sure you are accessing the app through the proxy and that /api/projects is routed to the API service.',
  });

const hostedConfigJsonResponse = <T>(response: Response) =>
  parseJsonResponse<T>(response, {
    nonJsonErrorMessage:
      'Config API returned HTML instead of JSON. Make sure you are accessing the app through the proxy and that /api/config is routed to the API service.',
  });

async function parseBlobResponse(response: Response): Promise<{ blob: Blob; fileName: string | null }> {
  const contentType = response.headers.get('content-type') ?? '';

  if (!response.ok) {
    if (contentType.includes('application/json')) {
      const data = await response.json().catch(() => ({ error: response.statusText }));
      throw createResponseError(response.status, data.error || response.statusText);
    }

    throw createResponseError(response.status, response.statusText);
  }

  if (contentType.includes('text/html')) {
    throw new Error(
      'Workflow download returned HTML instead of a project file. Make sure you are accessing the app through the proxy and that /api/workflows is routed to the API service.',
    );
  }

  return {
    blob: await response.blob(),
    fileName: getContentDispositionFileName(response.headers.get('content-disposition')),
  };
}

function decodeContentDispositionValue(value: string): string {
  if (value.startsWith("UTF-8''")) {
    return decodeURIComponent(value.slice("UTF-8''".length));
  }

  return value;
}

function getContentDispositionFileName(contentDisposition: string | null): string | null {
  if (!contentDisposition) {
    return null;
  }

  const utf8Match = contentDisposition.match(/filename\*=([^;]+)/i);
  if (utf8Match?.[1]) {
    return decodeContentDispositionValue(utf8Match[1].trim());
  }

  const asciiMatch = contentDisposition.match(/filename="([^"]+)"/i);
  if (asciiMatch?.[1]) {
    return asciiMatch[1];
  }

  return null;
}

export function triggerBrowserDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function fetchWorkflowTree(): Promise<WorkflowTreeResponse> {
  const response = await fetch(`${API}/workflows/tree`, {
    cache: 'no-store',
  });
  return workflowJsonResponse<WorkflowTreeResponse>(response);
}

export async function uploadWorkflowBundle(
  folderRelativePath: string,
  files: ProjectBundleUploadFile[],
  expectedDestinationId?: string | null,
) {
  const body = JSON.stringify({ folderRelativePath, files });
  if (new TextEncoder().encode(body).length > 100 * 1024 * 1024)
    throw new Error('Encoded bundle upload exceeds the 100 MiB request limit.');
  if (expectedDestinationId !== undefined)
    return requestStructuralMutation<ProjectBundleImportResult>({
      api: API,
      url: `${API}/workflows/project-bundles/import`,
      command: { operation: 'import-bundle', input: { parentRelativePath: folderRelativePath, files } },
      input: { folderRelativePath, files },
      preconditions: { expectedDestinationId },
      headers: { 'X-Rivet-Bundle-Intent': '1', ...getWorkflowTreeMutationHeaders() },
    });
  const response = await fetch(`${API}/workflows/project-bundles/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Rivet-Bundle-Intent': '1', ...getWorkflowTreeMutationHeaders() },
    body,
  });
  return workflowJsonResponse<ProjectBundleImportResult>(response);
}

function parseWorkflowTreeSyncEvent(
  event: MessageEvent<string>,
): WorkflowTreeSyncState | WorkflowTreeChangeEvent | null {
  try {
    const parsed = JSON.parse(event.data) as Partial<WorkflowTreeChangeEvent>;
    if (
      typeof parsed.epoch !== 'string' ||
      typeof parsed.revision !== 'number' ||
      !Number.isSafeInteger(parsed.revision) ||
      parsed.revision < 0
    ) {
      return null;
    }
    if ('sourceClientId' in parsed && parsed.sourceClientId !== null && typeof parsed.sourceClientId !== 'string') {
      return null;
    }
    return parsed as WorkflowTreeSyncState | WorkflowTreeChangeEvent;
  } catch {
    return null;
  }
}

export function openWorkflowTreeEventStream(options: {
  onState: (state: WorkflowTreeSyncState) => void;
  onChange: (event: WorkflowTreeChangeEvent) => void;
}): EventSource | null {
  if (typeof EventSource === 'undefined') {
    return null;
  }

  const source = new EventSource(`${API}/workflows/tree/events`);
  source.addEventListener('tree-state', (event) => {
    const state = parseWorkflowTreeSyncEvent(event as MessageEvent<string>);
    if (state && !('sourceClientId' in state)) {
      options.onState(state);
    }
  });
  source.addEventListener('tree-changed', (event) => {
    const change = parseWorkflowTreeSyncEvent(event as MessageEvent<string>);
    if (change && 'sourceClientId' in change) {
      options.onChange(change);
    }
  });
  return source;
}

export async function fetchHostedConfig(options: { signal?: AbortSignal } = {}): Promise<Partial<HostedRouteConfig>> {
  const response = await fetch(`${API}/config`, {
    cache: 'no-store',
    signal: options.signal,
  });
  const config = await hostedConfigJsonResponse<Partial<HostedRouteConfig>>(response);
  const normalizedConfig = normalizeHostedRuntimeConfig(config) as Partial<HostedRouteConfig>;
  applyHostedRuntimeConfig(normalizedConfig);
  return normalizedConfig;
}

export async function fetchWorkflowRecordingWorkflows(
  options: { signal?: AbortSignal } = {},
): Promise<WorkflowRecordingWorkflowListResponse> {
  const response = await fetch(`${API}/workflows/recordings/workflows?includeEvidence=true`, {
    cache: 'no-store',
    signal: options.signal,
  });
  return workflowJsonResponse<WorkflowRecordingWorkflowListResponse>(response);
}

export async function fetchWorkflowRecordingRuns(
  workflowId: string,
  options: {
    page: number;
    pageSize: number;
    status: WorkflowRecordingFilterStatus;
    inputFilter?: WorkflowRecordingInputFilter | null;
    inputCursor?: number;
    inputAfter?: string;
    includeSubgraphRuns?: boolean;
    groupByRoot?: boolean;
    signal?: AbortSignal;
  },
): Promise<WorkflowRecordingRunsPageResponse> {
  const query = new URLSearchParams({
    includeEvidence: 'true',
    page: String(options.page),
    pageSize: String(options.pageSize),
    status: options.status,
  });
  if (workflowId && options.includeSubgraphRuns) query.set('includeSubgraphRuns', 'true');
  if (options.groupByRoot) query.set('groupByRoot', 'true');
  if (options.inputFilter) {
    query.set('inputPath', options.inputFilter.path);
    query.set('inputOperator', options.inputFilter.operator);
    query.set('inputValue', options.inputFilter.value);
    if (options.inputCursor != null) {
      query.set('inputCursor', String(options.inputCursor));
    }
    if (options.inputAfter) {
      query.set('inputAfter', options.inputAfter);
    }
  }
  const response = await fetch(
    `${API}/workflows/recordings/${workflowId ? `workflows/${encodeURIComponent(workflowId)}/runs` : 'runs'}?${query}`,
    {
      cache: 'no-store',
      signal: options.signal,
    },
  );
  return workflowJsonResponse<WorkflowRecordingRunsPageResponse>(response);
}

export async function fetchRecordingSubRuns(
  recordingId: string,
  page: number,
  signal: AbortSignal,
  context?: 'all' | 'project',
): Promise<WorkflowRecordingRunsPageResponse> {
  const response = await fetch(
    `${API}/workflows/recordings/${encodeURIComponent(recordingId)}/sub-runs?includeEvidence=true&page=${page}&pageSize=100${context ? `&context=${context}` : ''}`,
    { cache: 'no-store', signal },
  );
  return workflowJsonResponse<WorkflowRecordingRunsPageResponse>(response);
}

export async function fetchWorkflowRunStatisticsCatalog(
  view: WorkflowRunStatisticsView,
  options: { signal?: AbortSignal } = {},
): Promise<WorkflowRunStatisticsCatalogResponse> {
  const query = new URLSearchParams(
    view === 'web_app' ? { surface: 'web_app' } : { surface: 'endpoint', groupBy: view },
  );
  const response = await fetch(`${API}/workflows/run-statistics/targets?${query}`, {
    cache: 'no-store',
    signal: options.signal,
  });
  const catalog = await workflowJsonResponse<WorkflowRunStatisticsCatalogResponse>(response);
  // An older API ignores groupBy and returns projects. Never label a project as a combined history.
  if (view === 'endpoint' && catalog.targets.some(({ target }) =>
    target.surface !== 'endpoint' || !target.endpointName || target.workflowId !== undefined
  )) {
    throw new Error('This server does not support statistics by endpoint yet. Select Projects to view project statistics.');
  }
  return catalog;
}

export async function fetchWorkflowRunStatistics(
  query: WorkflowRunStatisticsQuery,
  options: { signal?: AbortSignal } = {},
): Promise<WorkflowRunStatisticsResponse> {
  const response = await fetch(`${API}/workflows/run-statistics/query`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(query),
    cache: 'no-store',
    signal: options.signal,
  });
  return workflowJsonResponse<WorkflowRunStatisticsResponse>(response);
}

export async function fetchWorkflowRecordingArtifactText(
  recordingId: string,
  artifact: 'recording' | 'replay-project' | 'replay-dataset',
  options: { signal?: AbortSignal } = {},
): Promise<string> {
  const response = await fetch(`${API}/workflows/recordings/${encodeURIComponent(recordingId)}/${artifact}`, {
    cache: 'no-store',
    signal: options.signal,
  });
  return parseTextResponse(response);
}

export async function fetchWorkflowRecordingSummary(
  recordingId: string,
): Promise<import('./types').WorkflowRecordingRunSummary> {
  const response = await fetch(`${API}/workflows/recordings/${encodeURIComponent(recordingId)}/summary`, {
    cache: 'no-store',
    signal: AbortSignal.timeout(5_000),
  });
  const summary = await workflowJsonResponse<import('./types').WorkflowRecordingRunSummary>(response);
  if (summary.id !== recordingId || !['succeeded', 'failed', 'suspicious'].includes(summary.status))
    throw new Error('Recording summary identity or outcome is invalid.');
  return summary;
}

export async function fetchHostedProjectFile(path: string): Promise<{ contents: string }> {
  const response = await fetch(`${API}/projects/load`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path }),
  });

  const data = await hostedProjectJsonResponse<{
    contents: string;
    datasetsContents?: string | null;
    revisionId?: string | null;
  }>(response);

  return {
    contents: data.contents,
  };
}

export async function deleteWorkflowRecording(recordingId: string): Promise<void> {
  const response = await fetch(`${API}/workflows/recordings/${encodeURIComponent(recordingId)}`, {
    method: 'DELETE',
  });
  await workflowJsonResponse<{ deleted: true }>(response);
}

export async function createWorkflowFolder(
  name: string,
  parentRelativePath = '',
  expectedDestinationId?: string | null,
): Promise<WorkflowFolderItem> {
  if (expectedDestinationId !== undefined) {
    const result = await requestStructuralMutation<{ folder: WorkflowFolderItem }>({
      api: API,
      url: `${API}/workflows/folders`,
      command: { operation: 'create-folder', input: { name, parentRelativePath } },
      input: { name, parentRelativePath },
      preconditions: { expectedDestinationId },
      headers: getWorkflowTreeMutationHeaders(),
    });
    return result.folder;
  }
  const response = await fetch(`${API}/workflows/folders`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getWorkflowTreeMutationHeaders() },
    body: JSON.stringify(parentRelativePath ? { name, parentRelativePath } : { name }),
  });

  const data = await workflowJsonResponse<{ folder: WorkflowFolderItem }>(response);
  return data.folder;
}

export async function renameWorkflowFolder(
  relativePath: string,
  newName: string,
  expectedSource?: WorkflowNamespaceMutation['expectedSource'],
): Promise<{ folder: WorkflowFolderItem; movedProjectPaths: WorkflowMoveResponse['movedProjectPaths'] }> {
  if (expectedSource)
    return requestNamespaceMutation({
      api: API,
      headers: getWorkflowTreeMutationHeaders(),
      command: { kind: 'rename', itemType: 'folder', relativePath, name: newName },
      expectedSource,
    });
  const response = await fetch(`${API}/workflows/folders`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...getWorkflowTreeMutationHeaders() },
    body: JSON.stringify({ relativePath, newName }),
  });

  return workflowJsonResponse<{
    folder: WorkflowFolderItem;
    movedProjectPaths: WorkflowMoveResponse['movedProjectPaths'];
  }>(response);
}

export async function deleteWorkflowFolder(
  relativePath: string,
  expectedSource?: WorkflowNamespaceMutation['expectedSource'],
): Promise<void> {
  if (expectedSource) {
    await requestNamespaceMutation({
      api: API,
      headers: getWorkflowTreeMutationHeaders(),
      command: { kind: 'delete', itemType: 'folder', relativePath },
      expectedSource,
    });
    return;
  }
  const response = await fetch(`${API}/workflows/folders`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json', ...getWorkflowTreeMutationHeaders() },
    body: JSON.stringify({ relativePath }),
  });

  await workflowJsonResponse<{ deleted: true }>(response);
}

export async function createWorkflowProject(
  folderRelativePath: string,
  name: string,
  expectedDestinationId?: string | null,
): Promise<WorkflowProjectItem> {
  if (expectedDestinationId !== undefined) {
    const result = await requestStructuralMutation<{ project: WorkflowProjectItem }>({
      api: API,
      url: `${API}/workflows/projects`,
      command: { operation: 'create-project', input: { name, parentRelativePath: folderRelativePath } },
      input: { name, folderRelativePath },
      preconditions: { expectedDestinationId },
      headers: getWorkflowTreeMutationHeaders(),
    });
    return result.project;
  }
  const response = await fetch(`${API}/workflows/projects`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getWorkflowTreeMutationHeaders() },
    body: JSON.stringify({ folderRelativePath, name }),
  });

  const data = await workflowJsonResponse<{ project: WorkflowProjectItem }>(response);
  return data.project;
}

export async function uploadWorkflowProject(
  folderRelativePath: string,
  fileName: string,
  contents: string,
  expectedDestinationId?: string | null,
): Promise<WorkflowProjectItem> {
  if (expectedDestinationId !== undefined) {
    const result = await requestStructuralMutation<{ project: WorkflowProjectItem }>({
      api: API,
      url: `${API}/workflows/projects/upload`,
      command: { operation: 'upload-project', input: { parentRelativePath: folderRelativePath, fileName, contents } },
      input: { folderRelativePath, fileName, contents },
      preconditions: { expectedDestinationId },
      headers: getWorkflowTreeMutationHeaders(),
    });
    return result.project;
  }
  const response = await fetch(`${API}/workflows/projects/upload`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getWorkflowTreeMutationHeaders() },
    body: JSON.stringify({ folderRelativePath, fileName, contents }),
  });

  const data = await workflowJsonResponse<{ project: WorkflowProjectItem }>(response);
  return data.project;
}

export async function renameWorkflowProject(
  relativePath: string,
  newName: string,
  expectedSource?: WorkflowNamespaceMutation['expectedSource'],
): Promise<{ project: WorkflowProjectItem; movedProjectPaths: WorkflowMoveResponse['movedProjectPaths'] }> {
  if (expectedSource)
    return requestNamespaceMutation({
      api: API,
      headers: getWorkflowTreeMutationHeaders(),
      command: { kind: 'rename', itemType: 'project', relativePath, name: newName },
      expectedSource,
    });
  const response = await fetch(`${API}/workflows/projects`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...getWorkflowTreeMutationHeaders() },
    body: JSON.stringify({ relativePath, newName }),
  });

  return workflowJsonResponse<{
    project: WorkflowProjectItem;
    movedProjectPaths: WorkflowMoveResponse['movedProjectPaths'];
  }>(response);
}

export async function duplicateWorkflowProjectVersion(
  relativePath: string,
  version: WorkflowProjectDownloadVersion,
  source?: WorkflowProjectItem,
): Promise<WorkflowProjectItem> {
  if (source?.namespaceProtocol === 1) {
    const result = await requestStructuralMutation<{ project: WorkflowProjectItem }>({
      api: API,
      url: `${API}/workflows/projects/duplicate`,
      command: { operation: 'copy-project', input: { relativePath, version } },
      input: { relativePath, version },
      preconditions: {
        expectedSource: {
          id: source.projectMetadataId!,
          revisionId: source.revisionId,
          publicationVersion: source.settings.publicationVersion,
        },
      },
      headers: getWorkflowTreeMutationHeaders(),
    });
    return result.project;
  }
  const response = await fetch(`${API}/workflows/projects/duplicate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getWorkflowTreeMutationHeaders() },
    body: JSON.stringify({ relativePath, version }),
  });

  const data = await workflowJsonResponse<{ project: WorkflowProjectItem }>(response);
  return data.project;
}

export async function downloadWorkflowProject(
  relativePath: string,
  version: WorkflowProjectDownloadVersion,
): Promise<void> {
  const response = await fetch(`${API}/workflows/projects/download`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ relativePath, version }),
  });

  const { blob, fileName } = await parseBlobResponse(response);
  triggerBrowserDownload(blob, fileName ?? 'project.rivet-project');
}

export async function fetchWorkflowPublishedVersions(relativePath: string): Promise<WorkflowPublishedVersionsResponse> {
  const query = new URLSearchParams({ relativePath });
  const response = await fetch(`${API}/workflows/projects/published-versions?${query}`, {
    cache: 'no-store',
  });
  return workflowJsonResponse<WorkflowPublishedVersionsResponse>(response);
}

export async function downloadWorkflowPublishedVersion(relativePath: string, versionId: string): Promise<void> {
  const response = await fetch(`${API}/workflows/projects/published-versions/download`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ relativePath, versionId }),
  });

  const { blob, fileName } = await parseBlobResponse(response);
  triggerBrowserDownload(blob, fileName ?? 'published-version.rivet-project');
}

export async function fetchWorkflowPublishedVersionPreview(
  relativePath: string,
  versionId: string,
  options: { signal?: AbortSignal; artifactId?: string; ownerId?: string } = {},
): Promise<WorkflowPublishedVersionPreviewResponse> {
  const response = await fetch(`${API}/workflows/projects/published-versions/preview`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ relativePath, versionId, artifactId: options.artifactId, ownerId: options.ownerId }),
    signal: options.signal,
  });

  return workflowJsonResponse<WorkflowPublishedVersionPreviewResponse>(response);
}

export async function fetchWorkflowHistoryPreview(
  relativePath: string,
  versionId: string,
  options: { ownerId?: string; signal?: AbortSignal } = {},
) {
  return workflowJsonResponse<import('../../studio-server-shared/workflow-types').WorkflowHistoryPreview>(
    await fetch(`${API}/workflows/projects/published-versions/preview-tree`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ relativePath, versionId, ownerId: options.ownerId }),
      signal: options.signal,
    }),
  );
}

export async function reviewEndpointRelease(relativePath: string, preconditions: WorkflowPublicationPreconditions) {
  const response = await fetch(`${API}/workflows/projects/endpoint-release-review`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ relativePath, preconditions }),
  });
  const review = await workflowJsonResponse<
    import('../../studio-server-shared/workflow-types').WorkflowEndpointReleaseReview | null
  >(response);
  if (
    review !== null &&
    (typeof review?.token !== 'string' ||
      !review.token ||
      typeof review.missingRollback !== 'boolean' ||
      !Array.isArray(review.projects) ||
      !review.projects.every(
        (project) =>
          typeof project?.projectId === 'string' &&
          typeof project.artifactId === 'string' &&
          typeof project.fromDraft === 'boolean',
      ) ||
      !review.projects.some(
        (project) =>
          project?.projectId === preconditions.expectedProjectId &&
          project.artifactId === preconditions.expectedDraftRevisionId &&
          project.fromDraft === true,
      ))
  ) {
    throw createResponseError(response.status, 'The endpoint release review is incomplete. Review the project again.');
  }
  return review;
}

export async function fetchWorkflowReferenceOverview(signal: AbortSignal) {
  return workflowJsonResponse<import('../../studio-server-shared/workflow-types').WorkflowReferenceOverview | null>(
    await fetch(`${API}/workflows/projects/reference-overview`, { cache: 'no-store', signal }),
  );
}

export async function recoverWorkflowReferences(
  scope: import('../../studio-server-shared/workflow-types').WorkflowReferenceRecoveryScope,
  signal: AbortSignal,
) {
  return workflowJsonResponse<import('../../studio-server-shared/workflow-types').WorkflowReferenceRecoveryResponse>(
    await fetch(`${API}/workflows/projects/reference-recovery`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(scope),
      signal,
    }),
  );
}

export async function fetchCurrentWorkflowPublishedVersion(
  relativePath: string,
): Promise<WorkflowPublishedVersionSummary> {
  const { versions } = await fetchWorkflowPublishedVersions(relativePath);
  const currentVersion = versions.find((version) => version.isCurrent);

  if (!currentVersion) {
    throw new Error('No current published version was found for this project.');
  }

  return currentVersion;
}

export async function setWorkflowPublishedVersionStar(
  relativePath: string,
  versionId: string,
  isStarred: boolean,
): Promise<WorkflowPublishedVersionStarResponse> {
  const response = await fetch(`${API}/workflows/projects/published-versions/star`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ relativePath, versionId, isStarred }),
  });

  return workflowJsonResponse<WorkflowPublishedVersionStarResponse>(response);
}

export async function setWorkflowPublishedVersionComment(
  relativePath: string,
  versionId: string,
  comment: string,
): Promise<WorkflowPublishedVersionCommentResponse> {
  const response = await fetch(`${API}/workflows/projects/published-versions/comment`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ relativePath, versionId, comment }),
  });

  return workflowJsonResponse<WorkflowPublishedVersionCommentResponse>(response);
}

function requirePublicationProject(response: Response, project: WorkflowProjectItem | undefined): WorkflowProjectItem {
  if (
    typeof project?.relativePath !== 'string' ||
    typeof project.settings?.endpointName !== 'string' ||
    !Array.isArray(project.settings.publishedWebApps)
  ) {
    throw createResponseError(response.status, 'The publication response is missing the saved project state.');
  }
  return project;
}

async function readPublicationProjectResponse(response: Response): Promise<WorkflowProjectItem> {
  const data = await workflowJsonResponse<{ project: WorkflowProjectItem }>(response);
  return requirePublicationProject(response, data?.project);
}

export async function restoreWorkflowPublishedVersion(
  relativePath: string,
  versionId: string,
  preconditions: WorkflowPublicationPreconditions,
): Promise<WorkflowPublishedVersionRestoreResponse> {
  const response = await fetch(`${API}/workflows/projects/published-versions/restore`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getWorkflowTreeMutationHeaders() },
    body: JSON.stringify({ relativePath, versionId, preconditions }),
  });

  const data = await workflowJsonResponse<WorkflowPublishedVersionRestoreResponse>(response);
  requirePublicationProject(response, data?.project);
  const version = data?.version;
  if (
    typeof version?.id !== 'string' ||
    !version.id ||
    typeof version.endpointName !== 'string' ||
    typeof version.publishedAt !== 'string' ||
    typeof version.comment !== 'string'
  ) {
    throw createResponseError(response.status, 'The restore response is missing the saved revision.');
  }
  return data;
}

export async function fetchWorkflowProjectWebApps(relativePath: string): Promise<WorkflowProjectWebAppsResponse> {
  const query = new URLSearchParams({ relativePath });
  const response = await fetch(`${API}/workflows/projects/web-apps?${query}`, {
    cache: 'no-store',
  });
  return workflowJsonResponse<WorkflowProjectWebAppsResponse>(response);
}

export async function fetchWorkflowProjectReferences(
  relativePath: string,
  projectId: string | undefined,
  signal: AbortSignal,
): Promise<WorkflowProjectReferencesResponse> {
  const query = new URLSearchParams({ relativePath });
  if (projectId) query.set('projectId', projectId);
  const response = await fetch(`${API}/workflows/projects/references?${query}`, { cache: 'no-store', signal });
  return workflowJsonResponse<WorkflowProjectReferencesResponse>(response);
}

export async function publishWorkflowProjectWebApps(
  relativePath: string,
  publications: WorkflowProjectWebAppPublicationDraft[],
  preconditions: WorkflowPublicationPreconditions,
): Promise<WorkflowProjectItem> {
  const response = await fetch(`${API}/workflows/projects/web-apps/publish`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getWorkflowTreeMutationHeaders() },
    body: JSON.stringify({ relativePath, publications, preconditions }),
  });

  return readPublicationProjectResponse(response);
}

export async function updateWorkflowProjectWebAppAccess(
  relativePath: string,
  accessUpdates: WorkflowProjectWebAppAccessDraft[],
  preconditions: WorkflowPublicationPreconditions,
): Promise<WorkflowProjectItem> {
  const response = await fetch(`${API}/workflows/projects/web-apps/access`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...getWorkflowTreeMutationHeaders() },
    body: JSON.stringify({ relativePath, accessUpdates, preconditions }),
  });

  return readPublicationProjectResponse(response);
}

export async function unpublishWorkflowProjectWebApp(
  relativePath: string,
  uiGraphId: string,
  preconditions: WorkflowPublicationPreconditions,
): Promise<WorkflowProjectItem> {
  const response = await fetch(`${API}/workflows/projects/web-apps/unpublish`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getWorkflowTreeMutationHeaders() },
    body: JSON.stringify({ relativePath, uiGraphId, preconditions }),
  });

  return readPublicationProjectResponse(response);
}

export async function moveWorkflowItem(
  itemType: 'folder' | 'project',
  sourceRelativePath: string,
  destinationFolderRelativePath: string,
  expectedSource?: WorkflowNamespaceMutation['expectedSource'],
  expectedDestinationId?: string | null,
): Promise<WorkflowMoveResponse> {
  if (expectedSource)
    return requestNamespaceMutation({
      api: API,
      headers: getWorkflowTreeMutationHeaders(),
      command: {
        kind: 'move',
        itemType,
        relativePath: sourceRelativePath,
        destinationRelativePath: destinationFolderRelativePath,
      },
      expectedSource,
      expectedDestinationId,
    });
  const response = await fetch(`${API}/workflows/move`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getWorkflowTreeMutationHeaders() },
    body: JSON.stringify({
      itemType,
      sourceRelativePath,
      destinationFolderRelativePath,
    }),
  });

  return workflowJsonResponse<WorkflowMoveResponse>(response);
}

export async function publishWorkflowProject(
  relativePath: string,
  settings: WorkflowProjectSettingsDraft,
  preconditions: WorkflowPublicationPreconditions,
): Promise<WorkflowProjectItem> {
  const response = await fetch(`${API}/workflows/projects/publish`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getWorkflowTreeMutationHeaders() },
    body: JSON.stringify({ relativePath, settings, preconditions }),
  });

  return readPublicationProjectResponse(response);
}

export async function unpublishWorkflowProject(
  relativePath: string,
  preconditions: WorkflowPublicationPreconditions,
): Promise<WorkflowProjectItem> {
  const response = await fetch(`${API}/workflows/projects/unpublish`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getWorkflowTreeMutationHeaders() },
    body: JSON.stringify({ relativePath, preconditions }),
  });

  return readPublicationProjectResponse(response);
}

export async function updateWorkflowEndpointAccess(
  relativePath: string,
  access: 'public' | 'internal',
  preconditions: WorkflowPublicationPreconditions,
): Promise<WorkflowProjectItem> {
  const response = await fetch(`${API}/workflows/projects/endpoint-access`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getWorkflowTreeMutationHeaders() },
    body: JSON.stringify({ relativePath, access, preconditions }),
  });

  return readPublicationProjectResponse(response);
}

export async function deleteWorkflowProject(
  relativePath: string,
  expectedSource?: WorkflowNamespaceMutation['expectedSource'],
): Promise<WorkflowProjectDeleteResponse> {
  if (expectedSource)
    return requestNamespaceMutation({
      api: API,
      headers: getWorkflowTreeMutationHeaders(),
      command: { kind: 'delete', itemType: 'project', relativePath },
      expectedSource,
    });
  const response = await fetch(`${API}/workflows/projects`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json', ...getWorkflowTreeMutationHeaders() },
    body: JSON.stringify({ relativePath }),
  });

  return workflowJsonResponse<WorkflowProjectDeleteResponse>(response);
}
