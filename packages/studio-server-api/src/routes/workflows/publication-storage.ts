import type {
  WorkflowProjectItem,
  WorkflowPublishedVersionRestoreResponse,
} from '@valerypopoff/rivet-studio-server-shared/workflow-types.js';
import { createHttpError } from '../../utils/httpError.js';
import type { WorkflowPublicationRepository } from './data-backend.js';
import type { WorkflowPublicationCommand } from './publication-command.js';
import { getWorkflowStorageServices } from './storage-composition.js';

export async function withWorkflowPublications<T>(
  run: (repository: WorkflowPublicationRepository) => Promise<T>,
): Promise<T> {
  return run(await getWorkflowStorageServices().getRepository('publications'));
}

type RestorePublicationCommand = Extract<WorkflowPublicationCommand, { kind: 'restore-version' }>;
type ProjectPublicationCommand = Exclude<WorkflowPublicationCommand, RestorePublicationCommand>;

export function executeWorkflowPublicationCommand(
  command: RestorePublicationCommand,
): Promise<WorkflowPublishedVersionRestoreResponse>;
export function executeWorkflowPublicationCommand(command: ProjectPublicationCommand): Promise<WorkflowProjectItem>;
export async function executeWorkflowPublicationCommand(
  command: WorkflowPublicationCommand,
): Promise<WorkflowProjectItem | WorkflowPublishedVersionRestoreResponse> {
  // Capture before storage acquisition. An unknown command must never open storage.
  command = structuredClone(command);
  switch (command.kind) {
    case 'publish-endpoint':
      return withWorkflowPublications((publications) =>
        publications.publishWorkflowProjectItem(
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
      return withWorkflowPublications((publications) =>
        publications.publishWorkflowProjectWebApps(command.relativePath, command.publications, command.preconditions),
      );
    case 'restore-version':
      return withWorkflowPublications((publications) =>
        publications.restoreWorkflowPublishedVersion(command.relativePath, command.versionId, command.preconditions),
      );
    case 'unpublish-endpoint':
      return withWorkflowPublications((publications) =>
        publications.unpublishWorkflowProjectItem(command.relativePath, command.preconditions),
      );
    case 'set-endpoint-access':
      return withWorkflowPublications((publications) =>
        publications.updateWorkflowEndpointAccess(command.relativePath, command.access, command.preconditions),
      );
    case 'set-web-app-access':
      return withWorkflowPublications((publications) =>
        publications.updateWorkflowProjectWebAppAccess(
          command.relativePath,
          command.accessUpdates,
          command.preconditions,
        ),
      );
    case 'unpublish-web-app':
      return withWorkflowPublications((publications) =>
        publications.unpublishWorkflowProjectWebApp(command.relativePath, command.uiGraphId, command.preconditions),
      );
    default: {
      const unsupportedCommand: never = command;
      throw createHttpError(400, `Unsupported publication command: ${String(unsupportedCommand)}`);
    }
  }
}
