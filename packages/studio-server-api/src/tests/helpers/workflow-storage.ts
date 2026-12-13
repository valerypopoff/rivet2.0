import { randomUUID } from 'node:crypto';
import type { WorkflowProjectWebAppPublicationDraft } from '@valerypopoff/rivet-studio-server-shared/workflow-types.js';
import type { HostedProjectSaveOptions } from '../../routes/workflows/data-backend.js';
import { getExplicitBundleService } from '../../routes/workflows/project-storage.js';
import { getWorkflowStorageServices } from '../../routes/workflows/storage-composition.js';
import {
  executeWorkflowPublicationCommand,
  withWorkflowPublications,
} from '../../routes/workflows/publication-storage.js';
import { getWorkflowRecordingReader } from '../../routes/workflows/recording-storage.js';

export { initializeWorkflowStorage, disposeWorkflowStorage } from '../../routes/workflows/storage-backend.js';
export { getWorkflowStorageBackendMode } from '../../routes/workflows/storage-config.js';
export { getWorkflowTree } from '../../routes/workflows/project-storage.js';
export { listWorkflowRecordingRunsPage } from '../../routes/workflows/recording-storage.js';
export { flushWorkflowExecutionRecordingPersistence } from '../../routes/workflows/recording-persistence.js';

export async function createFixtureBundle(name: string) {
  const bundles = await getExplicitBundleService();
  return bundles.create(name, '', {
    operationId: randomUUID(),
    expiresAt: new Date(Date.now() + 600_000).toISOString(),
    expectedDestinationId: null,
  });
}

// Test setup needs direct catalog commands. HTTP callers always use guarded namespace mutations.
export async function getFixtureProjects() {
  return (await getWorkflowStorageServices().getManaged()).projects;
}
export async function createWorkflowProjectItem(folder: string, name: string) {
  return (await getFixtureProjects()).createWorkflowProjectItem(folder, name);
}
export async function deleteWorkflowProjectItem(path: string) {
  return (await getFixtureProjects()).deleteWorkflowProjectItem(path);
}
export async function loadHostedProject(path: string) {
  return (await getFixtureProjects()).loadHostedProject(path);
}
export async function saveHostedProject(options: HostedProjectSaveOptions) {
  return (await getFixtureProjects()).saveHostedProject(options);
}

// Read a fresh version for each setup write. Stale-review tests submit their own commands.
async function review(relativePath: string) {
  const snapshot = await withWorkflowPublications((repo) => repo.listWorkflowProjectWebApps(relativePath));
  return {
    expectedProjectId: snapshot.projectId,
    expectedPublicationVersion: snapshot.publicationVersion,
    expectedDraftRevisionId: snapshot.draftRevisionId,
  };
}

export async function publishWorkflowProjectItem(relativePath: string, { endpointName }: { endpointName: string }) {
  return executeWorkflowPublicationCommand({
    kind: 'publish-endpoint',
    relativePath,
    endpointName,
    preconditions: await review(relativePath),
  });
}

export async function publishWorkflowProjectWebApps(
  relativePath: string,
  publications: WorkflowProjectWebAppPublicationDraft[],
) {
  return executeWorkflowPublicationCommand({
    kind: 'publish-web-apps',
    relativePath,
    publications,
    preconditions: await review(relativePath),
  });
}

export async function unpublishWorkflowProjectItem(relativePath: string) {
  return executeWorkflowPublicationCommand({
    kind: 'unpublish-endpoint',
    relativePath,
    preconditions: await review(relativePath),
  });
}

export async function unpublishWorkflowProjectWebApp(relativePath: string, uiGraphId: string) {
  return executeWorkflowPublicationCommand({
    kind: 'unpublish-web-app',
    relativePath,
    uiGraphId,
    preconditions: await review(relativePath),
  });
}

export async function listWorkflowRecordingWorkflows(includeEvidence = false) {
  return (await getWorkflowRecordingReader()).listWorkflowRecordingWorkflows(includeEvidence);
}
export async function readWorkflowRecordingArtifact(
  id: string,
  artifact: 'recording' | 'replay-project' | 'replay-dataset',
) {
  return (await getWorkflowRecordingReader()).readWorkflowRecordingArtifact(id, artifact);
}
