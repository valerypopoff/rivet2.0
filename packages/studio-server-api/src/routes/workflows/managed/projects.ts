import type { StructuralMutation } from '@valerypopoff/rivet-studio-server-shared/workflow-mutation-contract.js';
import type { WorkflowNamespaceMutation } from '@valerypopoff/rivet-studio-server-shared/workflow-namespace-types.js';
import type { ProjectCreationCommand } from '../data-backend.js';
import { createManagedWorkflowCatalogService } from './catalog.js';
import type { ManagedWorkflowContext } from './context.js';
import { mutateManagedNamespace, recoverManagedNamespace } from './namespace-mutations.js';
import { recoverMutationByHash } from './namespace-receipts.js';
import { createManagedProject } from './project-creation.js';
import { createManagedWorkflowRevisionService } from './revisions.js';

export function createManagedProjects(context: ManagedWorkflowContext, initialize: () => Promise<void>) {
  return {
    ...createManagedWorkflowRevisionService({ context }),
    ...createManagedWorkflowCatalogService({ context }),
    createProject: (command: ProjectCreationCommand, mutation: StructuralMutation) =>
      createManagedProject(context, command, mutation),
    async recoverStructural(operationId: string, hash: string) {
      await initialize();
      return recoverMutationByHash(context.pool, operationId, hash);
    },
    mutateNamespace: (request: WorkflowNamespaceMutation) => mutateManagedNamespace(context, request),
    recoverNamespace: (request: WorkflowNamespaceMutation) => recoverManagedNamespace(context, request),
  };
}
