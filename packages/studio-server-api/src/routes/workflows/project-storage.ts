import { createHttpError } from '../../utils/httpError.js';
import type { HostedProjectSaveRequest } from './data-backend.js';
import { getWorkflowStorageServices } from './storage-composition.js';

export function getWorkflowProjects() {
  return getWorkflowStorageServices().getRepository('projects');
}

export function requireGuardedNamespaceMutations(): never {
  throw createHttpError(
    428,
    'Refresh Rivet before changing project locations. Identity-guarded namespace mutations are required.',
  );
}

export function getExplicitBundleService() {
  return getWorkflowStorageServices().getRepository('bundles');
}

export async function getWorkflowTree() {
  const projects = await getWorkflowProjects();
  const tree = await projects.getTree();
  return {
    ...tree,
    capabilities: {
      explicitBundles: true,
      namespaceMutations: true,
      bundleMerge: true,
      bundleCompare: true,
    },
  };
}

/** Capture the complete submitted request, including Save As identity, before acquiring storage. */
export async function saveHostedProject(options: HostedProjectSaveRequest) {
  // The file contents are immutable strings. Only the nested receipt can change.
  const submitted = { ...options };
  if (submitted.saveIntent === 'save-as') submitted.structuralMutation = structuredClone(submitted.structuralMutation);
  return (await getWorkflowProjects()).saveHostedProject(submitted);
}
