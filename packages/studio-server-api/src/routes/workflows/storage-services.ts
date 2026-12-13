import type { HostedEvaluationCoordinator } from '../../evaluation-runs/hosted-coordinator.js';
import type { RivetStudioEvaluationStore } from '../../evaluation-runs/store.js';
import type { RivetStudioLLMProfileHealthStore } from '../../llm-profile-health/store.js';
import type { RuntimeHealthCheckContext } from '../../runtime-health.js';
import { createHttpError } from '../../utils/httpError.js';
import type { WorkflowRepositories } from './data-backend.js';
import type {
  ManagedReconciliationFindingDetail,
  ManagedReconciliationFindingDetailQuery,
} from './managed/reconciliation.js';

export interface ManagedWorkflowResources extends WorkflowRepositories {
  // Only the resource owner exposes the direct catalog operations used by imports and fixtures.
  readonly projects: ReturnType<typeof import('./managed/projects.js').createManagedProjects>;
  dispose(): Promise<void>;
  initialize(): Promise<void>;
  drain(): Promise<void>;
  beginRetirement(): void;
  drainAcceptedWork(): Promise<void>;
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
  #draining?: Promise<void>;
  #disposing?: Promise<void>;
  constructor(readonly dependencies: WorkflowStorageServiceDependencies) {}
  get phase() {
    return this.#phase;
  }
  beginRetirement(): void {
    this.#retiring = true;
    this.#managedInstance?.beginRetirement();
  }
  async drainAcceptedWork(): Promise<void> {
    this.beginRetirement();
    const managed = await this.#managed;
    await managed?.drainAcceptedWork();
  }

  #requireOpen(): void {
    if (this.#phase !== 'open') throw createHttpError(503, 'Workflow services are shutting down.');
  }

  getManaged(): Promise<ManagedWorkflowResources> {
    // Accepted writes may still use the existing stores while persistence drains.
    if (this.#phase === 'draining' && this.#managed) return this.#managed;
    this.#requireOpen();
    // Publish the shared promise before construction. Drain may start in this same turn.
    return (this.#managed ??= Promise.resolve().then(() => this.#openManaged()));
  }

  async #openManaged(): Promise<ManagedWorkflowResources> {
    try {
      this.#requireOpen();
      const managed = this.dependencies.createManaged();
      this.#managedInstance = managed;
      if (this.#retiring) managed.beginRetirement();
      await managed.initialize();
      return managed;
    } catch (error) {
      // Never replace an owner whose worker/pool has not demonstrably stopped.
      try {
        if (this.#managedInstance) await this.#managedInstance.dispose();
      } catch (cleanupError) {
        throw new AggregateError([error, cleanupError], 'Workflow initialization and cleanup failed.');
      }
      this.#managed = undefined;
      this.#managedInstance = undefined;
      throw error;
    }
  }

  async getRepository<K extends keyof WorkflowRepositories>(kind: K): Promise<WorkflowRepositories[K]> {
    return (await this.getManaged())[kind];
  }

  initialize(): Promise<void> {
    this.#requireOpen();
    return this.getManaged().then(() => this.#requireOpen());
  }

  drain(): Promise<void> {
    if (this.#draining) return this.#draining;
    this.#phase = 'draining';
    return (this.#draining = (async () => {
      const managedDraining = this.#managedInstance?.drain();
      void managedDraining?.catch(() => undefined);
      await this.#managed?.catch(() => undefined);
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
