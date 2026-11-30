import type { ProjectBundleImportResult } from '../../../../studio-server-shared/project-bundle-types.js';
import type { HostedEvaluationCoordinator } from '../../evaluation-runs/hosted-coordinator.js';
import type { RivetStudioEvaluationStore } from '../../evaluation-runs/store.js';
import type { RivetStudioLLMProfileHealthStore } from '../../llm-profile-health/store.js';
import type { RuntimeHealthCheckContext } from '../../runtime-health.js';
import { createHttpError } from '../../utils/httpError.js';
import type { WorkflowDataBackend, WorkflowRepositories } from './data-backend.js';
import type {
  ManagedReconciliationFindingDetail,
  ManagedReconciliationFindingDetailQuery,
} from './managed/reconciliation.js';
import type { PreparedProjectBundleImport } from './project-bundle-import.js';
type Disposable = { dispose(): Promise<void> };
export interface ManagedWorkflowResources extends WorkflowDataBackend, Disposable {
  mutateStructural(
    command: import('../../../../studio-server-shared/workflow-mutation-contract.js').StructuralCommand,
    mutation: import('../../../../studio-server-shared/workflow-mutation-contract.js').StructuralMutation,
  ): Promise<unknown>;
  recoverStructural(operationId: string, hash: string): Promise<unknown>;
  mutateNamespace(
    request: import('../../../../studio-server-shared/workflow-namespace-types.js').WorkflowNamespaceMutation,
  ): Promise<unknown>;
  recoverNamespace(
    request: import('../../../../studio-server-shared/workflow-namespace-types.js').WorkflowNamespaceMutation,
  ): Promise<unknown>;
  readonly bundles: ReturnType<typeof import('./managed/bundles.js').createManagedBundleService>;
  importProjectBundle(parent: string, bundle: PreparedProjectBundleImport): Promise<ProjectBundleImportResult>;
  initialize(): Promise<void>;
  drain(): Promise<void>;
  beginRetirement?(): void;
  drainAcceptedWork?(): Promise<void>;
  checkHealth(context?: RuntimeHealthCheckContext): Promise<void>;
  getLLMProfileHealthStore(): Promise<RivetStudioLLMProfileHealthStore>;
  getEvaluationStore(): Promise<RivetStudioEvaluationStore>;
  getHostedEvaluationCoordinator(): Promise<HostedEvaluationCoordinator>;
  listManagedReconciliationFindingDetails(
    query: ManagedReconciliationFindingDetailQuery,
  ): Promise<{ findings: ManagedReconciliationFindingDetail[]; offset: number; pageSize: number }>;
}
export type WorkflowStorageServiceDependencies = {
  createManaged(): ManagedWorkflowResources;
  flushRecordings(): Promise<void>;
  flushRecordingOutcomes(): Promise<void>;
};

/** One PostgreSQL/object-storage owner retains initialization and accepted work through shutdown. */
export class WorkflowStorageServices {
  #retiring = false;
  #phase: 'open' | 'draining' | 'closed' = 'open';
  #managed?: Promise<ManagedWorkflowResources>;
  #managedInstance?: ManagedWorkflowResources;
  #initializing?: Promise<void>;
  #draining?: Promise<void>;
  #disposing?: Promise<void>;
  readonly mode = 'managed' as const;
  constructor(readonly dependencies: WorkflowStorageServiceDependencies) {}
  get phase() {
    return this.#phase;
  }
  beginRetirement(): void {
    this.#retiring = true;
    this.#managedInstance?.beginRetirement?.();
  }
  async drainAcceptedWork(): Promise<void> {
    this.beginRetirement();
    await this.#initializing;
    await this.#managed;
    if (this.#managedInstance) {
      if (!this.#managedInstance.drainAcceptedWork) throw new Error('Managed accepted-work drain is unavailable');
      await this.#managedInstance.drainAcceptedWork();
    }
  }
  #allow(existing: unknown): void {
    if (this.#phase === 'closed' || (this.#phase === 'draining' && !existing))
      throw createHttpError(503, 'Workflow services are shutting down.');
  }
  async getProfileHealth(): Promise<RivetStudioLLMProfileHealthStore> {
    return (await this.getManaged()).getLLMProfileHealthStore();
  }
  async getEvaluations(): Promise<RivetStudioEvaluationStore> {
    return (await this.getManaged()).getEvaluationStore();
  }
  getManaged(): Promise<ManagedWorkflowResources> {
    this.#allow(this.#managed);
    return (this.#managed ??= this.#open(
      () => {
        this.#managedInstance = this.dependencies.createManaged();
        if (this.#retiring) this.#managedInstance.beginRetirement?.();
        return this.#managedInstance;
      },
      () => {
        this.#managed = undefined;
        this.#managedInstance = undefined;
      },
    ));
  }
  async #open<T extends Disposable & { initialize(): void | Promise<void> }>(
    create: () => T,
    clear: () => void,
  ): Promise<T> {
    return Promise.resolve().then(async () => {
      let resource: T;
      try {
        this.#allow(undefined);
        resource = create();
      } catch (error) {
        clear();
        throw error;
      }
      try {
        await resource.initialize();
        return resource;
      } catch (error) {
        // Never replace an owner whose worker/pool has not demonstrably stopped.
        try {
          await resource.dispose();
        } catch (cleanupError) {
          throw new AggregateError([error, cleanupError], 'Workflow initialization and cleanup failed.');
        }
        clear();
        throw error;
      }
    });
  }
  async getData(): Promise<WorkflowDataBackend> {
    return this.getManaged();
  }
  async getRepository<K extends keyof WorkflowRepositories>(_kind: K): Promise<WorkflowRepositories[K]> {
    return this.getData();
  }
  initialize(): Promise<void> {
    this.#allow(undefined);
    return (this.#initializing ??= (async () => {
      await this.getData();
      if (this.#phase !== 'open') throw createHttpError(503, 'Workflow services are shutting down.');
    })().catch((error) => {
      if (this.#phase === 'open') this.#initializing = undefined;
      throw error;
    }));
  }
  drain(): Promise<void> {
    if (this.#draining) return this.#draining;
    this.#phase = 'draining';
    return (this.#draining = (async () => {
      const managedDraining = this.#managedInstance?.drain();
      void managedDraining?.catch(() => undefined);
      await this.#initializing?.catch(() => undefined);
      await Promise.allSettled([this.#managed]);
      await managedDraining;
      await this.dependencies.flushRecordings();
      await this.dependencies.flushRecordingOutcomes();
    })());
  }
  dispose(): Promise<void> {
    return (this.#disposing ??= (async () => {
      await this.drain();
      await this.#managedInstance?.dispose();
      this.#phase = 'closed';
    })());
  }
}
