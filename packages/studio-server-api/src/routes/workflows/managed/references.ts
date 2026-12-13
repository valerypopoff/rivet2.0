import type { WorkflowReferenceRepository } from '../data-backend.js';
import { readReferenceRecoveryCapability } from '../reference-recovery-capability.js';
import type { ManagedWorkflowStorageConfig } from '../storage-config.js';
import type { ManagedWorkflowContext } from './context.js';
import { readWorkflowReferenceOverview, readWorkflowBundleReferenceDetails } from './publication-reference-overview.js';
import { readIndexedProjectReferences } from './reference-index.js';

/** Only a serving control process may allocate a recovery worker. Its owner drains it before closing the pool. */
export function createManagedReferences(
  context: ManagedWorkflowContext,
  config: ManagedWorkflowStorageConfig | undefined,
  isOpen: () => boolean,
  initialize: () => Promise<void>,
): WorkflowReferenceRepository & { dispose(): Promise<void> } {
  let recovery: import('./reference-recovery.js').ManagedReferenceRecovery | undefined;
  return {
    async readIndexedProjectReferences(query) {
      await context.initialize();
      return readIndexedProjectReferences(context.pool, query);
    },
    async readWorkflowReferenceOverview() {
      const overview = await readWorkflowReferenceOverview(context);
      return {
        ...overview,
        referenceRecovery: readReferenceRecoveryCapability(!!config && isOpen() && recovery?.isAvailable !== false),
      };
    },
    readWorkflowBundleReferenceDetails(bundleId) {
      return readWorkflowBundleReferenceDetails(context, bundleId);
    },
    async recoverProjectReferences(scope, signal, authorized) {
      const allowed = () => isOpen() && readReferenceRecoveryCapability().available && authorized();
      if (!config || !allowed()) return { scope, status: 'unavailable', sources: [], repaired: 0 };
      await initialize();
      const { ManagedReferenceRecovery } = await import('./reference-recovery.js');
      if (!allowed()) return { scope, status: 'unavailable', sources: [], repaired: 0 };
      recovery ??= new ManagedReferenceRecovery(config);
      return recovery.run(scope, signal, allowed);
    },
    async dispose() {
      await recovery?.dispose();
    },
  };
}
