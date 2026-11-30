import type { ProjectReferenceLoader, ResolvedSubgraphProject, SubgraphProjectTarget } from '@valerypopoff/rivet2-node';
import type { ServerResponse } from 'node:http';
import type {
  WorkflowRecordingRunsPageResponse,
  WorkflowRecordingRunSummary,
  WorkflowRecordingWorkflowListResponse,
  WorkflowRunStatisticsCatalogResponse,
  WorkflowRunStatisticsQuery,
  WorkflowRunStatisticsResponse,
  WorkflowRunStatisticsSurface,
} from '../../../../studio-server-shared/workflow-recording-types.js';
import type {
  WorkflowFolderItem,
  WorkflowProjectDownloadVersion,
  WorkflowProjectItem,
  WorkflowProjectPathMove,
  WorkflowProjectWebAppsResponse,
  WorkflowPublishedVersionRestoreResponse,
  WorkflowPublishedVersionsResponse,
  WorkflowPublishedVersionSummary,
} from '../../../../studio-server-shared/workflow-types.js';
import type { HostedEvaluationCoordinator } from '../../evaluation-runs/hosted-coordinator.js';
import type { RivetStudioEvaluationStore } from '../../evaluation-runs/store.js';
import type { RivetStudioLLMProfileHealthStore } from '../../llm-profile-health/store.js';
import { getPublicEndpointLookups } from '../../public-endpoint-lookups.js';
import type { RuntimeHealthCheckContext } from '../../runtime-health.js';
import { createHttpError } from '../../utils/httpError.js';
import type {
  HostedProjectStorageSaveOptions,
  HostedProjectStorageLoadResult as LoadHostedProjectResult,
  PersistWorkflowExecutionRecordingOptions,
  HostedProjectStorageSaveResult as SaveHostedProjectResult,
  WorkflowWebAppAccessPolicy as WebAppAccessPolicy,
  WorkflowExecutionDefinition,
  WorkflowPublicationRepository,
  WorkflowPublishedExecutionTarget,
  WorkflowRecordingPageQuery,
  WorkflowRepositories,
} from './data-backend.js';
import type { ManagedReconciliationFindingDetailQuery } from './managed/reconciliation.js';
import type { ProjectReferenceQuery } from './managed/reference-index.js';
import { REFERENCE_QUERY_TIMEOUT_MS } from './managed/reference-query.js';
import type { WorkflowPublicationCommand } from './publication-command.js';
import { recordingMemory, type RecordingCapture } from './recording-memory.js';
import {
  disposeWorkflowRecordingQueuePolicy,
  initializeWorkflowRecordingQueuePolicy,
} from './recording-persistence.js';
import { shouldSnapshotWorkflowRecordingDatasets } from './recordings-config.js';
import {
  disposeWorkflowStorageServices,
  getWorkflowStorageServices,
  peekWorkflowStorageServices,
} from './storage-composition.js';
import { getWorkflowStorageBackendMode } from './storage-config.js';
import { getManagedWorkflowProjectVirtualPath } from './virtual-paths.js';
export type { HostedProjectSaveIntent, WorkflowWebAppAccessPolicy as WebAppAccessPolicy } from './data-backend.js';

type ExecutionProjectResult = WorkflowExecutionDefinition;

const getManagedBackend = () => getWorkflowStorageServices().getManaged();
export const usesManagedNamespace = () => true;
export async function mutateStructuralWithBackend(
  command: import('../../../../studio-server-shared/workflow-mutation-contract.js').StructuralCommand,
  mutation: import('../../../../studio-server-shared/workflow-mutation-contract.js').StructuralMutation,
) {
  return (await getManagedBackend()).mutateStructural(command, mutation);
}
export async function recoverStructuralWithBackend(operationId: string, hash: string) {
  return (await getManagedBackend()).recoverStructural(operationId, hash);
}
export function requireGuardedNamespaceMutations(): void {
  throw createHttpError(
    428,
    'Refresh Rivet before changing project locations. Identity-guarded namespace mutations are required.',
  );
}
export async function mutateWorkflowNamespaceWithBackend(
  request: import('../../../../studio-server-shared/workflow-namespace-types.js').WorkflowNamespaceMutation,
) {
  return (await getManagedBackend()).mutateNamespace(request);
}
export async function recoverWorkflowNamespaceWithBackend(
  request: import('../../../../studio-server-shared/workflow-namespace-types.js').WorkflowNamespaceMutation,
) {
  return (await getManagedBackend()).recoverNamespace(request);
}
export async function getExplicitBundleService() {
  const services = getWorkflowStorageServices();
  return (await services.getManaged()).bundles;
}

function withWorkflowPublicationRepository<T>(
  run: (repository: WorkflowPublicationRepository) => Promise<T>,
): Promise<T> {
  return delegate('publications', run);
}

export async function listManagedReconciliationFindingDetailsWithBackend(
  query: ManagedReconciliationFindingDetailQuery,
) {
  return (await getManagedBackend()).listManagedReconciliationFindingDetails(query);
}

async function delegate<T, K extends keyof WorkflowRepositories>(
  repository: K,
  managedFn: (backend: WorkflowRepositories[K]) => Promise<T>,
): Promise<T> {
  return managedFn(await getWorkflowStorageServices().getRepository(repository));
}

let indexedReferenceChecks = 0;
export async function readIndexedProjectReferencesWithBackend(query: ProjectReferenceQuery) {
  query.signal.throwIfAborted();
  if (indexedReferenceChecks >= 2) throw createHttpError(503, 'Reference checks are busy. Try again shortly.');
  indexedReferenceChecks++;
  const deadline = Date.now() + REFERENCE_QUERY_TIMEOUT_MS;
  const bounded = AbortSignal.any([query.signal, AbortSignal.timeout(REFERENCE_QUERY_TIMEOUT_MS)]);
  // Include shared backend initialization in the request budget. Its lifecycle
  // remains owned by storage services even if this caller stops waiting.
  const work = delegate('projects', async (backend) => {
    bounded.throwIfAborted();
    if (!backend.readIndexedProjectReferences) throw createHttpError(503, 'Indexed reference checking is unavailable.');
    return backend.readIndexedProjectReferences({ ...query, signal: bounded });
  }).finally(() => {
    indexedReferenceChecks--;
  });
  let abort: () => void = () => {};
  try {
    const result = await new Promise<Awaited<typeof work>>((resolve, reject) => {
      abort = () => reject(bounded.reason);
      bounded.addEventListener('abort', abort, { once: true });
      work.then(resolve, reject);
      if (bounded.aborted) abort();
    });
    query.signal.throwIfAborted();
    if (Date.now() >= deadline) throw createHttpError(503, 'Reference checking timed out. Try again shortly.');
    return result;
  } catch (error) {
    query.signal.throwIfAborted();
    if (bounded.aborted) throw createHttpError(503, 'Reference checking timed out. Try again shortly.');
    throw error;
  } finally {
    bounded.removeEventListener('abort', abort);
  }
}

export async function checkWorkflowStorageHealth(context?: RuntimeHealthCheckContext): Promise<void> {
  await (await getManagedBackend()).checkHealth(context);
}

export async function initializeWorkflowStorage(): Promise<void> {
  await initializeWorkflowRecordingQueuePolicy();
  await getWorkflowStorageServices().initialize();
}

export async function getWorkflowTree() {
  const tree = await delegate('projects', async (backend) => backend.getTree());
  return {
    ...tree,
    capabilities: {
      explicitBundles: usesManagedNamespace(),
      namespaceMutations: usesManagedNamespace(),
      bundleMerge: usesManagedNamespace(),
      bundleCompare: usesManagedNamespace(),
    },
  };
}

export async function listHostedProjectPaths(): Promise<string[]> {
  return delegate('projects', async (backend) => backend.listProjectPathsForHostedIo());
}

export async function loadHostedProject(projectPath: string): Promise<LoadHostedProjectResult> {
  return delegate<LoadHostedProjectResult, 'projects'>('projects', async (backend) =>
    backend.loadHostedProject(projectPath),
  );
}

export async function saveHostedProject(options: HostedProjectStorageSaveOptions): Promise<SaveHostedProjectResult> {
  // Capture before backend acquisition or writer waits so persistence, revision
  // checks and derived statistics describe the same submitted bytes.
  options = structuredClone(options);
  return delegate<SaveHostedProjectResult, 'projects'>('projects', async (backend) =>
    backend.saveHostedProject(options),
  );
}

export async function readManagedHostedText(filePath: string): Promise<string> {
  return (await getWorkflowStorageServices().getRepository('projects')).readHostedText(filePath);
}

export async function managedHostedPathExists(filePath: string): Promise<boolean> {
  return (await getWorkflowStorageServices().getRepository('projects')).hostedPathExists(filePath);
}

export async function readManagedHostedRelativeProject(relativeFrom: string, projectFilePath: string): Promise<string> {
  return (await getWorkflowStorageServices().getRepository('projects')).resolveManagedRelativeProjectText(
    relativeFrom,
    projectFilePath,
  );
}

export async function listWorkflowRecordingWorkflowsWithBackend(
  includeEvidence = false,
): Promise<WorkflowRecordingWorkflowListResponse> {
  return delegate('recordings', async (backend) => backend.listWorkflowRecordingWorkflows(includeEvidence));
}

export async function listWorkflowRecordingRunsPageWithBackend(
  query: WorkflowRecordingPageQuery,
): Promise<WorkflowRecordingRunsPageResponse> {
  const {
    workflowId,
    page,
    pageSize,
    statusFilter = 'all',
    inputCursor = 0,
    signal,
    inputAfter,
    includeSubgraphRuns = false,
  } = query;
  const inputFilter = query.inputFilter ? structuredClone(query.inputFilter) : null;
  const runScope = query.runScope ?? (inputFilter ? 'roots' : 'all');
  return delegate('recordings', async (backend) =>
    backend.listWorkflowRecordingRunsPage({
      includeEvidence: query.includeEvidence,
      workflowId,
      page,
      pageSize,
      statusFilter,
      inputFilter,
      inputCursor,
      signal,
      inputAfter,
      includeSubgraphRuns,
      runScope,
    }),
  );
}

export async function getLLMProfileHealthStore(): Promise<RivetStudioLLMProfileHealthStore> {
  return getWorkflowStorageServices().getProfileHealth();
}

export async function getEvaluationStore(): Promise<RivetStudioEvaluationStore> {
  return getWorkflowStorageServices().getEvaluations();
}

/** Returns the durable hosted-Evaluations scheduler only in managed storage mode. */
export async function getHostedEvaluationCoordinator(): Promise<HostedEvaluationCoordinator | null> {
  return (await getManagedBackend()).getHostedEvaluationCoordinator();
}

export async function listWorkflowRunStatisticsCatalogWithBackend(
  surface: WorkflowRunStatisticsSurface,
): Promise<WorkflowRunStatisticsCatalogResponse> {
  return delegate('recordings', async (backend) => backend.listWorkflowRunStatisticsCatalog(surface));
}

export async function getWorkflowRunStatisticsWithBackend(
  query: WorkflowRunStatisticsQuery,
): Promise<WorkflowRunStatisticsResponse> {
  return delegate('recordings', async (backend) => backend.getWorkflowRunStatistics(query));
}

export async function disposeWorkflowStorage(): Promise<void> {
  await disposeWorkflowStorageServices();
  disposeWorkflowRecordingQueuePolicy();
}

export async function drainWorkflowStorageAcceptedWork(): Promise<void> {
  await peekWorkflowStorageServices()?.drainAcceptedWork();
  await peekWorkflowStorageServices()?.drain();
}
export function beginWorkflowStorageRetirement(): void {
  peekWorkflowStorageServices()?.beginRetirement();
}

export async function readWorkflowRecordingArtifactWithBackend(
  recordingId: string,
  artifact: 'recording' | 'replay-project' | 'replay-dataset',
): Promise<string> {
  return delegate('recordings', async (backend) => backend.readWorkflowRecordingArtifact(recordingId, artifact));
}

export async function getWorkflowRecordingSummaryWithBackend(
  recordingId: string,
): Promise<WorkflowRecordingRunSummary> {
  return delegate('recordings', async (backend) => backend.getWorkflowRecordingSummary(recordingId));
}

export async function deleteWorkflowRecordingWithBackend(recordingId: string): Promise<void> {
  await delegate('recordings', async (backend) => backend.deleteWorkflowRecording(recordingId));
  // Explicit operator deletion deliberately overrides an active suspension's
  // temporary retention hold. The recording is already gone if the health-store
  // status update is temporarily unavailable, so do not turn a successful delete
  // into a false API failure.
  try {
    await (await getLLMProfileHealthStore()).markRecordingDeleted(recordingId);
  } catch (error) {
    console.error('[llm-profile-health] Failed to mark deleted recording evidence:', error);
  }
}

export async function moveWorkflowItemWithBackend(
  itemType: 'project' | 'folder',
  sourceRelativePath: string,
  destinationFolderRelativePath: string,
): Promise<{
  folder?: WorkflowFolderItem;
  project?: WorkflowProjectItem;
  movedProjectPaths: WorkflowProjectPathMove[];
}> {
  return delegate<Awaited<ReturnType<typeof moveWorkflowItemWithBackend>>, 'projects'>('projects', async (backend) =>
    itemType === 'project'
      ? backend.moveWorkflowProject(sourceRelativePath, destinationFolderRelativePath)
      : backend.moveWorkflowFolder(sourceRelativePath, destinationFolderRelativePath),
  );
}

export async function createWorkflowFolderItemWithBackend(name: string, parentRelativePath: string) {
  return delegate('projects', async (backend) => backend.createWorkflowFolderItem(name, parentRelativePath));
}

export async function renameWorkflowFolderItemWithBackend(relativePath: string, newName: string) {
  return delegate('projects', async (backend) => backend.renameWorkflowFolderItem(relativePath, newName));
}

export async function deleteWorkflowFolderItemWithBackend(relativePath: string) {
  return delegate('projects', async (backend) => backend.deleteWorkflowFolderItem(relativePath));
}

export async function createWorkflowProjectItemWithBackend(folderRelativePath: string, name: string) {
  return delegate('projects', async (backend) => backend.createWorkflowProjectItem(folderRelativePath, name));
}

export async function renameWorkflowProjectItemWithBackend(relativePath: string, newName: string) {
  return delegate('projects', async (backend) => backend.renameWorkflowProjectItem(relativePath, newName));
}

export async function duplicateWorkflowProjectItemWithBackend(
  relativePath: string,
  version: WorkflowProjectDownloadVersion,
) {
  return delegate('projects', async (backend) => backend.duplicateWorkflowProjectItem(relativePath, version));
}

export async function uploadWorkflowProjectItemWithBackend(
  folderRelativePath: string,
  fileName: string,
  contents: string,
) {
  return delegate('projects', async (backend) =>
    backend.uploadWorkflowProjectItem(folderRelativePath, fileName, contents),
  );
}

export async function readWorkflowProjectDownloadWithBackend(
  relativePath: string,
  version: WorkflowProjectDownloadVersion,
) {
  return delegate('projects', async (backend) => backend.readWorkflowProjectDownload(relativePath, version));
}

export async function readWorkflowProjectReferenceSnapshotsWithBackend(relativePath: string) {
  return delegate('projects', async (backend) => backend.readWorkflowProjectReferenceSnapshots(relativePath));
}

export async function listWorkflowProjectReferenceCatalogWithBackend() {
  return delegate('projects', async (backend) => backend.listWorkflowProjectReferenceCatalog());
}

export async function listWorkflowPublishedVersionsWithBackend(
  relativePath: string,
): Promise<WorkflowPublishedVersionsResponse> {
  return withWorkflowPublicationRepository((backend) => backend.listWorkflowPublishedVersions(relativePath));
}

export async function readWorkflowPublishedVersionDownloadWithBackend(relativePath: string, versionId: string) {
  return withWorkflowPublicationRepository((backend) =>
    backend.readWorkflowPublishedVersionDownload(relativePath, versionId),
  );
}

export async function readWorkflowPublishedVersionPreviewWithBackend(
  relativePath: string,
  versionId: string,
  artifactId?: string,
  ownerId?: string,
) {
  return withWorkflowPublicationRepository((backend) =>
    backend.readWorkflowPublishedVersionPreview(relativePath, versionId, artifactId, ownerId),
  );
}

export async function readWorkflowReferenceOverviewWithBackend() {
  return withWorkflowPublicationRepository(async (backend) => backend.readWorkflowReferenceOverview?.() ?? null);
}

export async function recoverWorkflowReferencesWithBackend(
  scope: import('../../../../studio-server-shared/workflow-types.js').WorkflowReferenceRecoveryScope,
  signal: AbortSignal,
  authorized: () => boolean,
) {
  return withWorkflowPublicationRepository(
    async (backend) =>
      backend.recoverProjectReferences?.(scope, signal, authorized) ?? {
        scope,
        status: 'unavailable' as const,
        sources: [],
        repaired: 0,
      },
  );
}

export async function readWorkflowBundleReferenceDetailsWithBackend(bundleId: string) {
  return withWorkflowPublicationRepository(
    async (backend) => backend.readWorkflowBundleReferenceDetails?.(bundleId) ?? null,
  );
}

export async function readWorkflowHistoryPreviewWithBackend(relativePath: string, versionId: string, ownerId?: string) {
  return withWorkflowPublicationRepository(async (backend) => {
    if (backend.readWorkflowHistoryPreview) return backend.readWorkflowHistoryPreview(relativePath, versionId, ownerId);
    const { versions } = await backend.listWorkflowPublishedVersions(relativePath);
    const selected = versions.find((row) => row.id === versionId && (!ownerId || row.projectId === ownerId));
    if (!selected) throw createHttpError(404, 'Published revision not found.');
    return {
      coverage: 'project-only' as const,
      rootArtifactId: versionId,
      endpointName: selected.endpointName,
      publishedAt: selected.publishedAt,
      projects: [
        {
          artifactId: versionId,
          projectId: selected.projectId,
          name: selected.projectName,
          relativePath,
          savedAt: selected.publishedAt,
        },
      ],
      references: [],
    };
  });
}

export async function reviewEndpointReleaseWithBackend(
  relativePath: string,
  preconditions: Extract<WorkflowPublicationCommand, { kind: 'publish-endpoint' }>['preconditions'],
) {
  return withWorkflowPublicationRepository(
    async (backend) => backend.reviewEndpointRelease?.(relativePath, preconditions) ?? null,
  );
}

export async function setWorkflowPublishedVersionStarWithBackend(
  relativePath: string,
  versionId: string,
  isStarred: boolean,
): Promise<WorkflowPublishedVersionSummary> {
  return withWorkflowPublicationRepository((backend) =>
    backend.setWorkflowPublishedVersionStar(relativePath, versionId, isStarred),
  );
}

export async function setWorkflowPublishedVersionCommentWithBackend(
  relativePath: string,
  versionId: string,
  comment: string,
): Promise<WorkflowPublishedVersionSummary> {
  return withWorkflowPublicationRepository((backend) =>
    backend.setWorkflowPublishedVersionComment(relativePath, versionId, comment),
  );
}

export async function listWorkflowProjectWebAppsWithBackend(
  relativePath: string,
): Promise<WorkflowProjectWebAppsResponse> {
  return withWorkflowPublicationRepository((backend) => backend.listWorkflowProjectWebApps(relativePath));
}

type RestorePublicationCommand = Extract<WorkflowPublicationCommand, { kind: 'restore-version' }>;
type ProjectPublicationCommand = Exclude<WorkflowPublicationCommand, RestorePublicationCommand>;

export function executeWorkflowPublicationCommandWithBackend(
  command: RestorePublicationCommand,
): Promise<WorkflowPublishedVersionRestoreResponse>;
export function executeWorkflowPublicationCommandWithBackend(
  command: ProjectPublicationCommand,
): Promise<WorkflowProjectItem>;
export async function executeWorkflowPublicationCommandWithBackend(
  command: WorkflowPublicationCommand,
): Promise<WorkflowProjectItem | WorkflowPublishedVersionRestoreResponse> {
  // Capture reviewed state before adapter acquisition or a filesystem writer
  // wait. A caller changing its object cannot authorize a different command.
  command = structuredClone(command);
  switch (command.kind) {
    case 'publish-endpoint':
      return withWorkflowPublicationRepository((backend) =>
        backend.publishWorkflowProjectItem(
          command.relativePath,
          {
            endpointName: command.endpointName,
            releaseReviewToken: command.releaseReviewToken,
            acknowledgeMissingRollback: command.acknowledgeMissingRollback,
          },
          command.preconditions,
        ),
      );
    case 'publish-web-apps':
      return withWorkflowPublicationRepository((backend) =>
        backend.publishWorkflowProjectWebApps(command.relativePath, command.publications, command.preconditions),
      );
    case 'restore-version':
      return withWorkflowPublicationRepository((backend) =>
        backend.restoreWorkflowPublishedVersion(command.relativePath, command.versionId, command.preconditions),
      );
    case 'unpublish-endpoint':
      return withWorkflowPublicationRepository((backend) =>
        backend.unpublishWorkflowProjectItem(command.relativePath, command.preconditions),
      );
    case 'set-endpoint-access':
      return withWorkflowPublicationRepository((backend) =>
        backend.updateWorkflowEndpointAccess(command.relativePath, command.access, command.preconditions),
      );
    case 'set-web-app-access':
      return withWorkflowPublicationRepository((backend) =>
        backend.updateWorkflowProjectWebAppAccess(command.relativePath, command.accessUpdates, command.preconditions),
      );
    case 'unpublish-web-app':
      return withWorkflowPublicationRepository((backend) =>
        backend.unpublishWorkflowProjectWebApp(command.relativePath, command.uiGraphId, command.preconditions),
      );
    default: {
      const unsupportedCommand: never = command;
      throw createHttpError(400, `Unsupported publication command: ${String(unsupportedCommand)}`);
    }
  }
}

export async function deleteWorkflowProjectItemWithBackend(relativePath: string) {
  return delegate('projects', async (backend) => backend.deleteWorkflowProjectItem(relativePath));
}

export async function resolvePublishedExecutionTarget(
  endpointName: string,
  requireFreshPointer = false,
  client?: ServerResponse,
): Promise<WorkflowPublishedExecutionTarget | null> {
  const services = getWorkflowStorageServices();
  const resolve = async () =>
    (await services.getRepository('execution')).resolvePublishedExecutionTarget(endpointName, requireFreshPointer);
  return requireFreshPointer && client ? getPublicEndpointLookups().resolve(client, resolve) : resolve();
}

export async function resolvePublishedExecutionProject(
  endpointName: string,
  requireFreshPointer = false,
): Promise<ExecutionProjectResult | null> {
  return (await getWorkflowStorageServices().getRepository('execution')).loadPublishedExecutionProject(
    endpointName,
    requireFreshPointer,
  );
}

export async function resolvePublishedWebAppExecutionProject(slug: string): Promise<ExecutionProjectResult | null> {
  return (await getWorkflowStorageServices().getRepository('execution')).loadPublishedWebAppExecutionProject(slug);
}

export async function resolveLatestWebAppExecutionProject(slug: string): Promise<ExecutionProjectResult | null> {
  return (await getWorkflowStorageServices().getRepository('execution')).loadLatestWebAppExecutionProject(slug);
}

/** Reads the current app binding and allowlist without loading project data. */
export async function resolveWebAppAccessPolicy(
  slug: string,
  expectedProjectVirtualPath?: string,
): Promise<WebAppAccessPolicy | null> {
  const policy = await (await getManagedBackend()).resolveWebAppAccessPolicy(slug);
  return policy == null
    ? null
    : {
        projectVirtualPath: getManagedWorkflowProjectVirtualPath(policy.relativePath),
        uiGraphId: policy.uiGraphId,
        allowedEmails: policy.allowedEmails,
        bindingId: `managed:${policy.appId}`,
      };
}

export async function resolveLatestExecutionProject(
  endpointName: string,
  requireFreshPointer = false,
): Promise<ExecutionProjectResult | null> {
  return (await getWorkflowStorageServices().getRepository('execution')).loadLatestExecutionProject(
    endpointName,
    requireFreshPointer,
  );
}

export async function createExecutionProjectReferenceLoader(projectPath: string) {
  return delegate<ProjectReferenceLoader, 'execution'>('execution', async (backend) =>
    backend.createProjectReferenceLoader(),
  );
}

export function createExecutionSubgraphProjectLoader() {
  return {
    async validateTarget(target: SubgraphProjectTarget): Promise<void> {
      await delegate('execution', async (backend) => backend.validateSubgraphTarget?.(target));
    },
    async loadTarget(target: SubgraphProjectTarget): Promise<ResolvedSubgraphProject> {
      return delegate('execution', async (backend) => backend.loadSubgraphTarget(target));
    },
  };
}

export async function persistWorkflowExecutionRecordingWithBackend(
  options: PersistWorkflowExecutionRecordingOptions,
  retainedCapture?: RecordingCapture,
): Promise<string | undefined> {
  // Every recording surface, including editor uploads and called-project runs,
  // must honor the same server-side dataset retention policy.
  const permittedOptions = shouldSnapshotWorkflowRecordingDatasets() ? options : { ...options, executedDatasets: [] };
  return await recordingMemory.prepared(
    [
      permittedOptions.recordingSerialized,
      permittedOptions.sourceProject,
      permittedOptions.executedProject,
      permittedOptions.executedAttachedData,
      permittedOptions.executedDatasets,
    ],
    async () => {
      return await (
        await getWorkflowStorageServices().getRepository('recordings')
      ).persistWorkflowExecutionRecording(permittedOptions);
    },
    retainedCapture,
  );
}

export function getWorkflowStorageMode() {
  return getWorkflowStorageBackendMode();
}
