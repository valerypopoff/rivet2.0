import type { ResolvedSubgraphProject, SubgraphProjectTarget } from '@valerypopoff/rivet2-node';
import type { ServerResponse } from 'node:http';
import { getPublicEndpointLookups } from '../../public-endpoint-lookups.js';
import type { WorkflowWebAppAccessPolicy, WorkflowPublishedExecutionTarget } from './data-backend.js';
import { getWorkflowStorageServices } from './storage-composition.js';
import { getManagedWorkflowProjectVirtualPath } from './virtual-paths.js';

export function getWorkflowExecutionSources() {
  return getWorkflowStorageServices().getRepository('execution');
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

/** Reads the current app binding and allowlist without loading project data. */
export async function resolveWebAppAccessPolicy(slug: string): Promise<WorkflowWebAppAccessPolicy | null> {
  const sources = await getWorkflowExecutionSources();
  const policy = await sources.resolveWebAppAccessPolicy(slug);
  return policy == null
    ? null
    : {
        projectVirtualPath: getManagedWorkflowProjectVirtualPath(policy.relativePath),
        uiGraphId: policy.uiGraphId,
        allowedEmails: policy.allowedEmails,
        bindingId: `managed:${policy.appId}`,
        publishedRevisionKey: `managed:${policy.revisionId}`,
      };
}

export async function createExecutionProjectReferenceLoader() {
  return (await getWorkflowExecutionSources()).createProjectReferenceLoader();
}

export function createExecutionSubgraphProjectLoader() {
  return {
    async validateTarget(target: SubgraphProjectTarget): Promise<void> {
      const sources = await getWorkflowExecutionSources();
      await sources.validateSubgraphTarget(target);
    },
    async loadTarget(target: SubgraphProjectTarget): Promise<ResolvedSubgraphProject> {
      return (await getWorkflowExecutionSources()).loadSubgraphTarget(target);
    },
  };
}
