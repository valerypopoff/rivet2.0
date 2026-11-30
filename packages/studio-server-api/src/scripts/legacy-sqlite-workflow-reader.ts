import type {
  WorkflowRecordingRunsPageResponse,
  WorkflowRecordingRunSummary,
} from '@valerypopoff/rivet-studio-server-shared/workflow-recording-types.js';
import type {
  WorkflowFolderItem,
  WorkflowProjectItem,
} from '@valerypopoff/rivet-studio-server-shared/workflow-types.js';
import path from 'node:path';
import { readWorkflowRunCost } from '../../../studio-server-shared/workflow-recording-types.js';
import { getAggregateWorkflowProjectStatus } from '../../../studio-server-shared/workflow-types.js';
import {
  LocalWorkflowCatalog,
  type LocalRecordingMetadata,
  type LocalWorkflowTreeProject,
} from '../local-metadata/workflow-catalog.js';
import { badRequest, conflict, createHttpError } from '../utils/httpError.js';
const parentOf = (relativePath: string) =>
  path.posix.dirname(relativePath) === '.' ? '' : path.posix.dirname(relativePath);

/** Offline import reader. It cannot publish, mutate a project or accept executions. */
export class LegacySqliteWorkflowReader {
  readonly #catalog: LocalWorkflowCatalog;
  readonly #root: string;
  constructor(catalog: LocalWorkflowCatalog, virtualRoot: string) {
    this.#catalog = catalog;
    this.#root = path.resolve(virtualRoot);
  }
  #absolute(value: string): string {
    return path.join(this.#root, ...value.split('/'));
  }
  #treeItem(
    snapshot: Omit<LocalWorkflowTreeProject, 'revisionId' | 'stats'> &
      Partial<Pick<LocalWorkflowTreeProject, 'revisionId' | 'stats'>>,
  ): WorkflowProjectItem {
    const webApps = snapshot.publishedWebApps;
    return {
      id: snapshot.relativePath,
      projectMetadataId: snapshot.workflowId,
      revisionId: snapshot.revisionId,
      name: snapshot.name,
      fileName: snapshot.fileName,
      relativePath: snapshot.relativePath,
      absolutePath: this.#absolute(snapshot.relativePath),
      updatedAt: snapshot.updatedAt,
      settings: {
        endpointName: snapshot.endpointName,
        publishedEndpointName: snapshot.publishedEndpointName,
        endpointAccess: snapshot.endpointAccess,
        status: snapshot.endpointStatus,
        publicationStatus: getAggregateWorkflowProjectStatus(
          snapshot.endpointStatus,
          webApps.map((app) => app.status),
        ),
        publicationVersion: snapshot.publicationVersion,
        lastPublishedAt: snapshot.lastPublishedAt,
        publishedWebApps: webApps.map(({ uiGraphId, uiGraphName, slug, allowedEmails, publishedAt, status }) => ({
          uiGraphId,
          uiGraphName,
          slug,
          allowedEmails,
          publishedAt,
          status,
        })),
      },
      stats: snapshot.stats,
    };
  }
  #folder(value: string): WorkflowFolderItem {
    return {
      id: value,
      name: path.posix.basename(value),
      relativePath: value,
      absolutePath: this.#absolute(value),
      updatedAt: '',
      folders: [],
      projects: [],
    };
  }
  async getTree(): Promise<{ root: string; folders: WorkflowFolderItem[]; projects: WorkflowProjectItem[] }> {
    const projection = await this.#catalog.readTreeProjection();
    const folders = new Map(projection.folders.map((value) => [value, this.#folder(value)]));
    const roots: WorkflowFolderItem[] = [];
    for (const folder of folders.values()) {
      const parent = parentOf(folder.relativePath);
      if (parent && !folders.has(parent)) throw new Error('Local catalog folder parent is missing.');
      if (parent) folders.get(parent)!.folders.push(folder);
      else roots.push(folder);
    }
    const projects: WorkflowProjectItem[] = [];
    for (const project of projection.projects) {
      const item = this.#treeItem(project);
      const parent = parentOf(project.relativePath);
      if (parent && !folders.has(parent)) throw new Error('Local catalog project parent is missing.');
      if (parent) folders.get(parent)!.projects.push(item);
      else projects.push(item);
    }
    if (projection.stamp !== (await this.#catalog.changeStamp()))
      throw conflict('Workflow tree changed while loading. Retry.');
    return { root: this.#root, folders: roots, projects };
  }
  async readWorkflowRecordingArtifact(
    id: string,
    artifact: 'recording' | 'replay-project' | 'replay-dataset',
  ): Promise<string> {
    const contents = await this.#catalog.readRecordingArtifact(id, artifact);
    if (contents === null) throw createHttpError(404, 'Recording artifact not found');
    return contents;
  }
  #recordingSummary(row: LocalRecordingMetadata): WorkflowRecordingRunSummary {
    return {
      hasSubRuns: row.hasSubRuns,
      id: row.recordingId,
      workflowId: row.workflowId,
      sourceProjectName: row.sourceProjectName,
      sourceProjectRelativePath: row.sourceProjectRelativePath,
      createdAt: row.createdAt,
      runKind: row.runKind,
      status: row.status,
      durationMs: row.durationMs,
      cost: readWorkflowRunCost(row.cost),
      endpointNameAtExecution: row.endpointName,
      executionIdentity: row.executionIdentity,
      errorMessage: row.errorMessage ?? undefined,
      hasReplayDataset: row.hasReplayDataset,
      recordingCompressedBytes: row.recordingBytes,
      recordingUncompressedBytes: row.recordingDecodedBytes,
      projectCompressedBytes: row.projectBytes,
      projectUncompressedBytes: row.projectDecodedBytes,
      datasetCompressedBytes: row.datasetBytes,
      datasetUncompressedBytes: row.datasetDecodedBytes,
    };
  }
  async listWorkflowRecordingRunsPage(query: {
    workflowId: string;
    page: number;
    pageSize: number;
  }): Promise<WorkflowRecordingRunsPageResponse> {
    const { workflowId, page, pageSize } = query;
    if (!workflowId || !Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(pageSize) || pageSize < 1)
      throw badRequest('Invalid recording page');
    if (!(await this.#catalog.findProjectPathById(workflowId))) throw createHttpError(404, 'Project not found');
    const size = Math.min(100, pageSize);
    const offset = (page - 1) * size;
    if (!Number.isSafeInteger(offset)) throw badRequest('Invalid recording page');
    // Migration copies every row, including failures and called-project runs.
    // Input search, family projection and UI-only presence aggregation do not belong here.
    const rows = this.#catalog.listRecordingMetadata({ workflowId, runScope: 'all', limit: size, offset });
    const count = this.#catalog.countRecordings(workflowId);
    return {
      workflowId,
      page,
      pageSize: size,
      totalRuns: count,
      statusFilter: 'all',
      inputFilter: null,
      totalRunsExact: true,
      hasMore: offset + rows.length < count,
      runs: rows.map((row) => this.#recordingSummary(row)),
    };
  }
  async listWorkflowRecordingWorkflows() {
    const result = (await this.#catalog.readRecordingWorkflowProjection()).map(({ project, ...summary }) => ({
      ...summary,
      project: this.#treeItem(project),
    }));
    result.sort((left, right) => left.project.relativePath.localeCompare(right.project.relativePath));
    return { workflows: result };
  }
}
