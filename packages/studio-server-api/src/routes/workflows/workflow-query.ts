import fs from 'node:fs/promises';
import path from 'node:path';

import { PROJECT_EXTENSION } from './fs-helpers.js';
import { getWorkflowProjectIndexDataFromFileCached } from './project-stats.js';
import { getWorkflowProjectSettings } from './publication.js';
import type { WorkflowFolderItem, WorkflowProjectItem } from './types.js';

export async function listWorkflowFolders(root: string): Promise<WorkflowFolderItem[]> {
  const entries = await fs.readdir(root, { withFileTypes: true });
  return Promise.all(
    entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((entry) => getWorkflowFolder(root, path.join(root, entry.name))),
  );
}

async function getWorkflowFolder(root: string, folderPath: string): Promise<WorkflowFolderItem> {
  const stats = await fs.stat(folderPath);
  const entries = await fs.readdir(folderPath, { withFileTypes: true });
  const folders = await Promise.all(
    entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((entry) => getWorkflowFolder(root, path.join(folderPath, entry.name))),
  );
  const projects = await Promise.all(
    entries
      .filter((entry) => entry.isFile() && entry.name.endsWith(PROJECT_EXTENSION))
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((entry) => getWorkflowProject(root, path.join(folderPath, entry.name))),
  );

  return {
    id: path.relative(root, folderPath).replace(/\\/g, '/'),
    name: path.basename(folderPath),
    relativePath: path.relative(root, folderPath).replace(/\\/g, '/'),
    absolutePath: folderPath,
    updatedAt: stats.mtime.toISOString(),
    folders,
    projects,
  };
}

export async function getWorkflowProject(
  root: string,
  filePath: string,
  options: {
    includeAggregatePublicationStatus?: boolean;
    includeStats?: boolean;
  } = {},
): Promise<WorkflowProjectItem> {
  const stats = await fs.stat(filePath);
  const relativePath = path.relative(root, filePath).replace(/\\/g, '/');
  const fileName = path.basename(filePath);
  const projectName = fileName.slice(0, -PROJECT_EXTENSION.length);
  const settings = await getWorkflowProjectSettings(filePath, projectName, {
    includeAggregatePublicationStatus: options.includeAggregatePublicationStatus,
    root,
  });
  const projectIndexData = await getWorkflowProjectIndexDataFromFileCached(filePath);

  return {
    id: relativePath,
    ...(projectIndexData.projectMetadataId ? { projectMetadataId: projectIndexData.projectMetadataId } : {}),
    revisionId: projectIndexData.revisionId,
    name: projectName,
    fileName,
    relativePath,
    absolutePath: filePath,
    updatedAt: stats.mtime.toISOString(),
    settings,
    ...(options.includeStats === false ? {} : { stats: projectIndexData.stats }),
  };
}
