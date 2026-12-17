import type { RecordingRunScope } from './recording-workflow-scope.js';
import type {
  AttachedData,
  CombinedDataset,
  Project,
  NodeDatasetProvider,
  ProjectBundleManifest,
  ProjectReferenceLoader,
  ResolvedSubgraphProject,
  SubgraphProjectTarget,
  SubgraphProjectLoader,
} from '@valerypopoff/rivet2-node';
import type {
  WorkflowFolderItem,
  WorkflowProjectItem,
  WorkflowProjectReferencesResponse,
  WorkflowProjectPathMove,
  WorkflowReferenceRecoveryScope,
  WorkflowReferenceRecoveryResponse,
  WorkflowReferenceOverview,
  WorkflowBundleReferenceDetails,
  WorkflowEndpointReleaseReview,
  WorkflowHistoryPreview,
  WorkflowProjectDownloadVersion,
  WorkflowPublicationPreconditions,
  WorkflowDraftPublicationPreconditions,
  WorkflowEndpointAccess,
  WorkflowProjectWebAppsResponse,
  WorkflowPublishedVersionRestoreResponse,
  WorkflowPublishedVersionSummary,
  WorkflowPublishedVersionsResponse,
  WorkflowProjectSettingsDraft,
  WorkflowProjectWebAppPublicationDraft,
  WorkflowProjectWebAppAccessDraft,
} from '@valerypopoff/rivet-studio-server-shared/workflow-types.js';
import type {
  WorkflowRecordingExecutionIdentity,
  WorkflowRunCost,
  WorkflowRecordingFilterStatus,
  WorkflowRecordingInputFilter,
  WorkflowRecordingRunsPageResponse,
  WorkflowRecordingRunSummary,
  WorkflowRecordingWorkflowListResponse,
  WorkflowRunStatisticsCatalogResponse,
  WorkflowRunStatisticsQuery,
  WorkflowRunStatisticsResponse,
  WorkflowRunStatisticsView,
} from '@valerypopoff/rivet-studio-server-shared/workflow-recording-types.js';
import type {
  RunEvidenceHandle,
  RunEvidenceRepository,
} from '@valerypopoff/rivet-studio-server-shared/workflow-run-evidence.js';
import type {
  ProjectBundleImportResult,
  ProjectBundleUploadFile,
} from '@valerypopoff/rivet-studio-server-shared/project-bundle-types.js';
import type {
  BundleMergeChoices,
  BundleMergeCommit,
  BundleMergePreview,
  BundleMergeResult,
  WorkflowBundlePreview,
  WorkflowBundleVersion,
} from '@valerypopoff/rivet-studio-server-shared/workflow-bundle-types.js';
import type {
  BundleComparisonChanges,
  BundleComparisonChangesRequest,
  BundleComparisonManifest,
  BundleComparisonPairRequest,
  BundleComparisonPairResult,
} from '@valerypopoff/rivet-studio-server-shared/workflow-bundle-comparison-types.js';
import type {
  WorkflowMutationReceipt,
  WorkflowNamespaceMutation,
} from '@valerypopoff/rivet-studio-server-shared/workflow-namespace-types.js';
import type {
  StructuralCommand,
  StructuralMutation,
} from '@valerypopoff/rivet-studio-server-shared/workflow-mutation-contract.js';

export type WorkflowWebAppAccessPolicy = {
  projectVirtualPath: string;
  uiGraphId: string;
  allowedEmails: string[];
  bindingId: string;
  publishedRevisionKey: string;
};

export type HostedProjectSaveOptions = {
  projectPath: string;
  contents: string;
  datasetsContents: string | null;
  expectedRevisionId?: string | null;
  projectId?: string;
  saveIntent?: 'in-place' | 'save-as';
  structuralMutation?: StructuralMutation;
};
/** Only trusted setup may save without choosing an intent. Save As changes the namespace. */
export type HostedProjectSaveRequest = HostedProjectSaveOptions &
  (
    | { saveIntent: 'in-place'; structuralMutation?: never }
    | { saveIntent: 'save-as'; structuralMutation: StructuralMutation }
  );
export type LoadHostedProjectResult = { contents: string; datasetsContents: string | null; revisionId: string };
export type SaveHostedProjectResult = {
  path: string;
  revisionId: string;
  project: WorkflowProjectItem;
  created: boolean;
};
export type WorkflowExecutionDefinition = {
  project: Project;
  attachedData: AttachedData;
  datasetProvider: NodeDatasetProvider;
  projectVirtualPath: string;
  revisionKey: string;
  endpointAccess?: WorkflowEndpointAccess;
  frozenReferences?: {
    projectReferenceLoader: ProjectReferenceLoader;
    subgraphProjectLoader: SubgraphProjectLoader;
  };
  webAppUiGraphId?: string;
  /** Immutable published binding identity, independent of the executable revision. */
  webAppBindingId?: string;
  /** Process-local invalidation key for the binding's owning workflow. */
  webAppPolicyInvalidationKey?: string;
  debug?: { cacheStatus: 'hit' | 'miss' | 'bypass'; resolveMs: number; materializeMs: number };
};
/** Metadata-only lookup. Loading artifacts and constructing mutable run state is deferred until admission. */
export type WorkflowPublishedExecutionTarget = {
  endpointAccess?: WorkflowEndpointAccess;
  load(): Promise<WorkflowExecutionDefinition | null>;
};
export type WorkflowWebAppPolicy = {
  appId: string;
  revisionId: string;
  relativePath: string;
  uiGraphId: string;
  allowedEmails: string[];
};
export type PersistWorkflowExecutionRecordingOptions = {
  evidenceHandle?: RunEvidenceHandle;
  /** Logical run creation/start time; omitted by older producers. Never a storage key. */
  createdAt?: string;
  sourceProject: Project;
  sourceProjectPath: string;
  executedProject: Project;
  executedAttachedData: AttachedData;
  executedDatasets: CombinedDataset[];
  endpointName: string;
  recordingSerialized: string;
  runKind: 'published' | 'latest' | 'editor';
  status: 'succeeded' | 'failed' | 'suspicious';
  durationMs: number;
  cost?: WorkflowRunCost;
  errorMessage?: string;
  executionIdentity?: WorkflowRecordingExecutionIdentity;
  /** Runs only after durable recording metadata commits. */
  onPersisted?: (recordingId: string) => Promise<void>;
};
export type ProjectCreationCommand = Extract<
  StructuralCommand,
  { operation: 'create-project' | 'copy-project' | 'upload-project' }
>;

type NamespaceChange =
  | { deleted: true; projectId?: string }
  | { folder: WorkflowFolderItem; movedProjectPaths: WorkflowProjectPathMove[] }
  | { project: WorkflowProjectItem; movedProjectPaths: WorkflowProjectPathMove[] };

// The result is the original response of the operation identified by the request hash.
type MutationRecovery<T = unknown> = { state: 'unknown' } | { state: 'committed'; result: T };

/** Serving callers must supply admission for project and folder creation. */
export interface WorkflowProjectRepository {
  createProject(command: ProjectCreationCommand, mutation: StructuralMutation): Promise<WorkflowProjectItem>;
  createWorkflowFolderItem(
    name: string,
    parentRelativePath: string,
    mutation: StructuralMutation,
  ): Promise<WorkflowFolderItem>;
  recoverStructural(operationId: string, hash: string): Promise<MutationRecovery>;
  mutateNamespace(request: WorkflowNamespaceMutation): Promise<NamespaceChange>;
  recoverNamespace(request: WorkflowNamespaceMutation): Promise<MutationRecovery>;
  getTree(): Promise<{ root: string; folders: WorkflowFolderItem[]; projects: WorkflowProjectItem[] }>;
  listProjectPathsForHostedIo(): Promise<string[]>;
  loadHostedProject(projectPath: string): Promise<LoadHostedProjectResult>;
  saveHostedProject(options: HostedProjectSaveRequest): Promise<SaveHostedProjectResult>;
  readHostedText(filePath: string): Promise<string>;
  hostedPathExists(filePath: string): Promise<boolean>;
  resolveManagedRelativeProjectText(relativeFrom: string, projectFilePath: string): Promise<string>;
  readWorkflowProjectDownload(
    relativePath: string,
    version: WorkflowProjectDownloadVersion,
  ): Promise<{ contents: string; fileName: string }>;
}

export type BundleDuplicateOptions = (
  | { automatic: true }
  | { version: WorkflowBundleVersion; fingerprint: string; name: string; parentRelativePath: string }
) & { receipt?: WorkflowMutationReceipt; mutation?: StructuralMutation; relativePath?: string };
export type BundleDuplicateResult = { folder: WorkflowFolderItem; bundleId: string; warnings: string[] };

type BundleExportSnapshot = NonNullable<ProjectBundleManifest['workspace']> & {
  firstProjectPath: string;
  fingerprint: string;
};

/** Serving writes require the same identity and receipt checks as the corresponding HTTP routes. */
export interface WorkflowBundleRepository {
  importFiles(
    parent: string,
    files: ProjectBundleUploadFile[],
    mutation: StructuralMutation,
  ): Promise<ProjectBundleImportResult>;
  create(name: string, parentRelativePath: string, mutation: StructuralMutation): Promise<WorkflowFolderItem>;
  setKind(
    relativePath: string,
    enabled: boolean,
    namespaceId: string,
    mutation: StructuralMutation,
  ): Promise<WorkflowFolderItem>;
  delete(
    id: string,
    confirmation: { name: string; relativePath: string },
    mutation: StructuralMutation,
  ): Promise<{
    deleted: true;
    deletedProjects: { path: string; projectId: string }[];
  }>;
  preview(id: string, version: WorkflowBundleVersion): Promise<WorkflowBundlePreview>;
  exportSnapshot(id: string, version: WorkflowBundleVersion): Promise<BundleExportSnapshot>;
  duplicate(
    id: string,
    options: BundleDuplicateOptions & { relativePath: string; mutation: StructuralMutation },
  ): Promise<BundleDuplicateResult>;
  recoverDuplicate(id: string, options: BundleDuplicateOptions): Promise<MutationRecovery<BundleDuplicateResult>>;
  compareManifest(olderId: string, newerId: string, signal: AbortSignal): Promise<BundleComparisonManifest>;
  comparePair(input: BundleComparisonPairRequest, signal: AbortSignal): Promise<BundleComparisonPairResult>;
  compareChanges(input: BundleComparisonChangesRequest, signal: AbortSignal): Promise<BundleComparisonChanges>;
  mergePreview(
    id: string,
    choices: BundleMergeChoices,
    signal: AbortSignal,
    suggestChanges: boolean,
  ): Promise<BundleMergePreview>;
  merge(id: string, request: BundleMergeCommit, mutation: StructuralMutation): Promise<BundleMergeResult>;
}

export type ProjectReferenceQuery = {
  relativePath?: string;
  expectedProjectId?: string;
  graphIds?: readonly string[];
  signal: AbortSignal;
  /** Monotonic deadline shared with storage acquisition, in performance.now() milliseconds. */
  deadline?: number;
};

export interface WorkflowReferenceRepository {
  readIndexedProjectReferences(query: ProjectReferenceQuery): Promise<WorkflowProjectReferencesResponse>;
  recoverProjectReferences(
    scope: WorkflowReferenceRecoveryScope,
    signal: AbortSignal,
    authorized: () => boolean,
  ): Promise<WorkflowReferenceRecoveryResponse>;
  readWorkflowReferenceOverview(): Promise<WorkflowReferenceOverview>;
  readWorkflowBundleReferenceDetails(bundleId: string): Promise<WorkflowBundleReferenceDetails>;
}

export interface WorkflowPublicationRepository {
  listWorkflowPublishedVersions(relativePath: string): Promise<WorkflowPublishedVersionsResponse>;
  reviewEndpointRelease(
    relativePath: string,
    preconditions: WorkflowDraftPublicationPreconditions,
  ): Promise<WorkflowEndpointReleaseReview>;
  readWorkflowHistoryPreview(
    relativePath: string,
    versionId: string,
    ownerId?: string,
  ): Promise<WorkflowHistoryPreview>;
  readWorkflowPublishedVersionDownload(
    relativePath: string,
    versionId: string,
  ): Promise<{ contents: string | Buffer; fileName: string }>;
  readWorkflowPublishedVersionPreview(
    relativePath: string,
    versionId: string,
    artifactId?: string,
    ownerId?: string,
  ): Promise<{ contents: string; datasetsContents: string | null }>;
  setWorkflowPublishedVersionStar(
    relativePath: string,
    versionId: string,
    isStarred: boolean,
  ): Promise<WorkflowPublishedVersionSummary>;
  setWorkflowPublishedVersionComment(
    relativePath: string,
    versionId: string,
    comment: string,
  ): Promise<WorkflowPublishedVersionSummary>;
  restoreWorkflowPublishedVersion(
    relativePath: string,
    versionId: string,
    preconditions: WorkflowPublicationPreconditions,
  ): Promise<WorkflowPublishedVersionRestoreResponse>;
  publishWorkflowProjectItem(
    relativePath: string,
    settings: WorkflowProjectSettingsDraft,
    preconditions: WorkflowDraftPublicationPreconditions,
  ): Promise<WorkflowProjectItem>;
  updateWorkflowEndpointAccess(
    relativePath: string,
    access: WorkflowEndpointAccess,
    preconditions: WorkflowPublicationPreconditions,
  ): Promise<WorkflowProjectItem>;
  listWorkflowProjectWebApps(relativePath: string): Promise<WorkflowProjectWebAppsResponse>;
  publishWorkflowProjectWebApps(
    relativePath: string,
    publications: WorkflowProjectWebAppPublicationDraft[],
    preconditions: WorkflowDraftPublicationPreconditions,
  ): Promise<WorkflowProjectItem>;
  updateWorkflowProjectWebAppAccess(
    relativePath: string,
    accessUpdates: WorkflowProjectWebAppAccessDraft[],
    preconditions: WorkflowPublicationPreconditions,
  ): Promise<WorkflowProjectItem>;
  unpublishWorkflowProjectWebApp(
    relativePath: string,
    uiGraphId: string,
    preconditions: WorkflowPublicationPreconditions,
  ): Promise<WorkflowProjectItem>;
  unpublishWorkflowProjectItem(
    relativePath: string,
    preconditions: WorkflowPublicationPreconditions,
  ): Promise<WorkflowProjectItem>;
}
export interface WorkflowExecutionSources {
  resolvePublishedExecutionTarget(
    endpointName: string,
    requireFreshPointer?: boolean,
  ): Promise<WorkflowPublishedExecutionTarget | null>;
  loadPublishedExecutionProject(
    endpointName: string,
    requireFreshPointer?: boolean,
  ): Promise<WorkflowExecutionDefinition | null>;
  loadLatestExecutionProject(
    endpointName: string,
    requireFreshPointer?: boolean,
  ): Promise<WorkflowExecutionDefinition | null>;
  loadPublishedWebAppExecutionProject(slug: string): Promise<WorkflowExecutionDefinition | null>;
  loadLatestWebAppExecutionProject(slug: string): Promise<WorkflowExecutionDefinition | null>;
  resolveWebAppAccessPolicy(slug: string): Promise<WorkflowWebAppPolicy | null>;
  createProjectReferenceLoader(): ProjectReferenceLoader;
  loadSubgraphTarget(target: SubgraphProjectTarget): Promise<ResolvedSubgraphProject>;
  validateSubgraphTarget(target: SubgraphProjectTarget): Promise<void>;
}
export type WorkflowRecordingPageQuery = {
  includeEvidence?: boolean;
  workflowId: string;
  page: number;
  pageSize: number;
  statusFilter?: WorkflowRecordingFilterStatus;
  inputFilter?: WorkflowRecordingInputFilter | null;
  inputCursor?: number;
  signal?: AbortSignal;
  inputAfter?: string;
  includeSubgraphRuns?: boolean;
  runScope?: RecordingRunScope;
};

export interface WorkflowRecordingRepository {
  readonly evidence: RunEvidenceRepository;
  getWorkflowRecordingSummary(recordingId: string): Promise<WorkflowRecordingRunSummary>;
  listWorkflowRecordingWorkflows(includeEvidence?: boolean): Promise<WorkflowRecordingWorkflowListResponse>;
  listWorkflowRecordingRunsPage(query: WorkflowRecordingPageQuery): Promise<WorkflowRecordingRunsPageResponse>;
  listWorkflowRunStatisticsCatalog(view: WorkflowRunStatisticsView): Promise<WorkflowRunStatisticsCatalogResponse>;
  getWorkflowRunStatistics(query: WorkflowRunStatisticsQuery): Promise<WorkflowRunStatisticsResponse>;
  readWorkflowRecordingArtifact(
    recordingId: string,
    artifact: 'recording' | 'replay-project' | 'replay-dataset',
  ): Promise<string>;
  deleteWorkflowRecording(recordingId: string): Promise<void>;
  persistWorkflowExecutionRecording(options: PersistWorkflowExecutionRecordingOptions): Promise<string | undefined>;
}
/** One installation, separate domain services. Only composition owns their shared resources. */
export interface WorkflowRepositories {
  readonly bundles: WorkflowBundleRepository;
  readonly projects: WorkflowProjectRepository;
  readonly publications: WorkflowPublicationRepository;
  readonly references: WorkflowReferenceRepository;
  readonly execution: WorkflowExecutionSources;
  readonly recordings: WorkflowRecordingRepository;
}
