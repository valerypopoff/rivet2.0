import type { Dirent } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { loadProjectFromString } from '@valerypopoff/rivet2-node';
import { WORKFLOW_PUBLISHED_VERSION_COMMENT_MAX_LENGTH } from '../../../../studio-server-shared/workflow-types.js';
import { createHttpError } from '../../utils/httpError.js';
import { readMigrationSourceUtf8 } from '../../scripts/migration-source-utf8.js';
import { withLocalSourceBudget } from '../../local-metadata/source-budget.js';
import { LocalUpgradeDiagnosticError } from '../../local-metadata/upgrade-diagnostics.js';
import {
  getPublishedSnapshotsRoot,
  getPublishedWorkflowSnapshotDatasetPath,
  getPublishedWorkflowSnapshotMetadataPath,
  getPublishedWorkflowSnapshotPath,
  getWorkflowProjectSettingsPath,
  PROJECT_EXTENSION,
} from './fs-helpers.js';
import { readStoredWorkflowProjectSettings } from './publication.js';
import type { StoredWorkflowProjectSettings } from './types.js';

/** Legacy history is read only during offline import. Serving history lives in managed/publication.ts. */
type StoredPublishedVersionMetadata = {
  version: 1;
  id: string;
  projectId: string;
  projectName: string;
  relativePath: string;
  endpointName: string;
  publishedAt: string;
  stateHash: string;
  isStarred: boolean;
  comment: string;
};

function normalizeStoredPublishedVersionMetadata(value: unknown): StoredPublishedVersionMetadata | null {
  const raw = value as Partial<StoredPublishedVersionMetadata> | null;
  if (!raw || raw.version !== 1) {
    return null;
  }

  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  const projectId = typeof raw.projectId === 'string' ? raw.projectId.trim() : '';
  const projectName = typeof raw.projectName === 'string' ? raw.projectName.trim() : '';
  const relativePath = typeof raw.relativePath === 'string' ? raw.relativePath.trim() : '';
  const endpointName = typeof raw.endpointName === 'string' ? raw.endpointName.trim() : '';
  const publishedAt = typeof raw.publishedAt === 'string' ? raw.publishedAt.trim() : '';
  const stateHash = typeof raw.stateHash === 'string' ? raw.stateHash.trim() : '';
  if (
    (raw.isStarred !== undefined && typeof raw.isStarred !== 'boolean') ||
    (raw.comment !== undefined && typeof raw.comment !== 'string')
  )
    return null;
  const isStarred = raw.isStarred === true;
  const comment = normalizePublishedVersionCommentForStorage(raw.comment);

  if (!id || !projectId || !projectName || !relativePath || !endpointName || !publishedAt || !stateHash) {
    return null;
  }

  return {
    version: 1,
    id,
    projectId,
    projectName,
    relativePath,
    endpointName,
    publishedAt,
    stateHash,
    isStarred,
    comment,
  };
}

function normalizePublishedVersionCommentForStorage(value: unknown): string {
  if (typeof value !== 'string') {
    return '';
  }

  return value.trim().slice(0, WORKFLOW_PUBLISHED_VERSION_COMMENT_MAX_LENGTH);
}

async function readWorkflowProjectMetadataId(projectPath: string): Promise<string> {
  const contents = await withLocalSourceBudget(() => readMigrationSourceUtf8(projectPath));
  const project = loadProjectFromString(contents, { logErrors: false });
  if (!project.metadata.id) throw createHttpError(400, 'Project is missing metadata.id');
  return project.metadata.id;
}

function parsePublishedVersionMetadata(snapshotId: string, metadataText: string): StoredPublishedVersionMetadata {
  try {
    const metadata = normalizeStoredPublishedVersionMetadata(JSON.parse(metadataText));
    if (!metadata || metadata.id !== snapshotId) {
      throw new Error('Invalid published-version metadata');
    }
    return metadata;
  } catch (error) {
    throw new Error(`Corrupt published-version metadata for ${snapshotId}; operator repair is required`, {
      cause: error,
    });
  }
}

// Older exports can retain the active snapshot without a matching history sidecar.
async function createLegacyCurrentPublishedVersionRecord(options: {
  root: string;
  projectPath: string;
  projectId: string;
  projectName: string;
  settings: StoredWorkflowProjectSettings;
  snapshotId: string;
}): Promise<StoredPublishedVersionMetadata> {
  const { snapshotId } = options;
  const snapshotPath = getPublishedWorkflowSnapshotPath(options.root, snapshotId);
  try {
    const snapshotProject = loadProjectFromString(await readMigrationSourceUtf8(snapshotPath), { logErrors: false });
    if (snapshotProject.metadata.id !== options.projectId)
      throw new LocalUpgradeDiagnosticError('publication-owner-mismatch');

    const endpointName = options.settings.publishedEndpointName || options.settings.endpointName;
    if (!endpointName) throw new LocalUpgradeDiagnosticError('publication-history-invalid');

    const snapshotStats = await fs.stat(snapshotPath);
    return {
      version: 1,
      id: snapshotId,
      projectId: options.projectId,
      projectName: options.projectName,
      relativePath: path.relative(options.root, options.projectPath).replace(/\\/g, '/'),
      endpointName,
      publishedAt: options.settings.lastPublishedAt ?? snapshotStats.mtime.toISOString(),
      stateHash: options.settings.publishedStateHash ?? 'legacy',
      isStarred: false,
      comment: '',
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new LocalUpgradeDiagnosticError('publication-snapshot-missing', undefined, error);
    }

    throw error;
  }
}

async function listPublishedVersionRecords(
  root: string,
  projectId: string,
  currentSnapshotId: string | null,
): Promise<StoredPublishedVersionMetadata[]> {
  const publishedRoot = getPublishedSnapshotsRoot(root);
  let entries: Dirent[];

  try {
    entries = await fs.readdir(publishedRoot, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return [];
    }

    throw error;
  }

  const records: StoredPublishedVersionMetadata[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) {
      continue;
    }

    const snapshotId = entry.name.slice(0, -'.json'.length);
    const text = await withLocalSourceBudget(() =>
      readMigrationSourceUtf8(getPublishedWorkflowSnapshotMetadataPath(root, snapshotId)),
    );
    const metadata = parsePublishedVersionMetadata(snapshotId, text);
    if (snapshotId === currentSnapshotId && metadata.projectId !== projectId) {
      throw new Error(`Published-version metadata for ${snapshotId} belongs to a different project`);
    }
    if (metadata.projectId !== projectId) continue;

    const stat = await fs.lstat(getPublishedWorkflowSnapshotPath(root, snapshotId)).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT')
        throw new LocalUpgradeDiagnosticError('publication-snapshot-missing', undefined, error);
      throw error;
    });
    if (!stat.isFile() || stat.isSymbolicLink()) throw new LocalUpgradeDiagnosticError('unsupported-source-entry');
    records.push(metadata);
  }

  return records;
}

async function listPublishedVersionRecordsForProject(
  root: string,
  projectPath: string,
  sourceSnapshot?: { projectId: string; settings: StoredWorkflowProjectSettings },
): Promise<StoredPublishedVersionMetadata[]> {
  const projectId = sourceSnapshot?.projectId ?? (await readWorkflowProjectMetadataId(projectPath));
  const projectName = path.basename(projectPath, PROJECT_EXTENSION);
  const checkedText = !sourceSnapshot
    ? await withLocalSourceBudget(() => readMigrationSourceUtf8(getWorkflowProjectSettingsPath(projectPath))).catch(
        (error: unknown) => {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
          throw error;
        },
      )
    : undefined;
  const settings =
    sourceSnapshot?.settings ?? (await readStoredWorkflowProjectSettings(projectPath, projectName, checkedText));
  const records = await listPublishedVersionRecords(root, projectId, settings.publishedSnapshotId);

  if (settings.publishedSnapshotId && !records.some((record) => record.id === settings.publishedSnapshotId)) {
    records.push(
      await createLegacyCurrentPublishedVersionRecord({
        root,
        projectPath,
        projectId,
        projectName,
        settings,
        snapshotId: settings.publishedSnapshotId,
      }),
    );
  }

  return records;
}

/** Validate all history, including noncurrent versions, before copying any data. */
export async function validateFilesystemPublishedVersionArchiveForMigration(root: string): Promise<Set<string>> {
  const publishedRoot = getPublishedSnapshotsRoot(root);
  const rootStat = await fs.lstat(publishedRoot).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  });
  if (rootStat && (!rootStat.isDirectory() || rootStat.isSymbolicLink())) {
    throw new Error('Published-version archive root must be a regular directory');
  }
  const projectIds = new Set<string>();
  const entries = await fs.readdir(publishedRoot, { withFileTypes: true }).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [] as Dirent[];
    throw error;
  });
  for (const entry of entries) {
    if (!entry.name.endsWith('.json')) continue;
    if (!entry.isFile()) throw new Error(`Published-version metadata is not a regular file: ${entry.name}`);
    const metadataText = await withLocalSourceBudget(() =>
      readMigrationSourceUtf8(path.join(publishedRoot, entry.name)),
    );
    const metadata = parsePublishedVersionMetadata(entry.name.slice(0, -'.json'.length), metadataText);
    const snapshotPath = getPublishedWorkflowSnapshotPath(root, metadata.id);
    const snapshotStat = await fs.lstat(snapshotPath).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    });
    if (!snapshotStat) {
      throw new Error(`Published-version snapshot is missing: ${metadata.id}`);
    }
    if (!snapshotStat.isFile() || snapshotStat.isSymbolicLink()) {
      throw new Error(`Published-version snapshot must be a regular file: ${metadata.id}`);
    }
    // Validate bytes under a per-document budget before parsing a graph.
    const contents = await withLocalSourceBudget(() => readMigrationSourceUtf8(snapshotPath));
    const snapshotProject = loadProjectFromString(contents, { logErrors: false });
    if (snapshotProject.metadata.id !== metadata.projectId)
      throw new LocalUpgradeDiagnosticError('publication-owner-mismatch');
    projectIds.add(metadata.projectId);
  }
  return projectIds;
}

export async function readFilesystemPublishedVersionsForMigration(
  root: string,
  projectPath: string,
  sourceSnapshot?: { projectId: string; settings: StoredWorkflowProjectSettings },
): Promise<
  Array<{
    versionId: string;
    endpointName: string;
    publishedAt: string;
    isStarred: boolean;
    comment: string;
    contents: string;
    datasetsContents: string | null;
  }>
> {
  return withLocalSourceBudget(
    async () => {
      const records = await listPublishedVersionRecordsForProject(root, projectPath, sourceSnapshot);
      const result = [];
      for (const record of records)
        result.push({
          versionId: record.id,
          endpointName: record.endpointName,
          publishedAt: record.publishedAt,
          isStarred: record.isStarred,
          comment: record.comment,
          contents: await readMigrationSourceUtf8(getPublishedWorkflowSnapshotPath(root, record.id)),
          datasetsContents: await (async () => {
            const datasetPath = getPublishedWorkflowSnapshotDatasetPath(root, record.id);
            const datasetStat = await fs.lstat(datasetPath).catch((error: unknown) => {
              if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
              throw error;
            });
            if (!datasetStat) return null;
            if (!datasetStat.isFile() || datasetStat.isSymbolicLink()) {
              throw new Error(`Published-version dataset must be a regular file: ${record.id}`);
            }
            return readMigrationSourceUtf8(datasetPath);
          })(),
        });
      return result;
    },
    { reuse: true },
  );
}
