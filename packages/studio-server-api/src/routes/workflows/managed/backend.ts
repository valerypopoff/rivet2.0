import { createManagedBundleService } from './bundles.js';
import { createManagedProjects } from './projects.js';
import type { WorkflowPublicationRepository } from '../data-backend.js';
import type { ManagedWorkflowResources } from '../storage-services.js';
import { createManagedReferences } from './references.js';
import type { RuntimeHealthCheckContext } from '../../../runtime-health.js';
import type { ManagedWorkflowStorageConfig } from '../storage-config.js';
import type { ManagedWorkflowOperations, ManagedWorkflowOperationsFactory } from './operations.js';
import type { ManagedWorkflowBlobStore } from './blob-store.js';
import {
  listManagedReconciliationFindingDetails,
  type ManagedReconciliationFindingDetailQuery,
} from './reconciliation.js';
import { createManagedWorkflowContext } from './context.js';
import { ManagedWorkflowExecutionService } from './execution-service.js';
import { createManagedWorkflowPublicationService } from './publication.js';
import { createManagedRecordingRepository } from './recordings.js';
import { flushEvidenceWork } from '../recording-evidence-work.js';
import { readManagedWorkflowMigrationSnapshot } from './migration-snapshot.js';
import type { ManagedWorkflowMigrationSnapshot } from './types.js';

export class ManagedWorkflowBackend implements ManagedWorkflowResources {
  readonly bundles;
  readonly projects;
  readonly publications: WorkflowPublicationRepository;
  readonly references;
  readonly recordings;
  readonly execution;
  readonly #context;
  #operations?: ManagedWorkflowOperations;
  readonly #createOperations?: ManagedWorkflowOperationsFactory;
  #retiring = false;
  readonly #runBackgroundTasks: boolean;
  #phase: 'open' | 'draining' | 'closed' = 'open';
  #initializing?: Promise<void>;
  #draining?: Promise<void>;
  #disposing?: Promise<void>;

  constructor(
    config: ManagedWorkflowStorageConfig,
    blobStore?: ManagedWorkflowBlobStore,
    options?: {
      migrationMode?: 'copy' | 'verify';
      createOperations?: ManagedWorkflowOperationsFactory;
      recordingUploads?: boolean;
    },
  ) {
    this.#runBackgroundTasks = options?.migrationMode === undefined;
    const context = createManagedWorkflowContext(config, blobStore, options);
    this.#context = context;
    const initialize = () => this.initialize();
    this.bundles = createManagedBundleService(context);
    this.execution = new ManagedWorkflowExecutionService({ context, initialize });
    this.projects = createManagedProjects(context, initialize);
    this.publications = createManagedWorkflowPublicationService({ context });
    this.references = createManagedReferences(
      context,
      blobStore === undefined && this.#runBackgroundTasks ? { ...config } : undefined,
      () => this.#phase === 'open' && !this.#retiring,
      initialize,
    );
    this.recordings = createManagedRecordingRepository(context, initialize);
    this.#createOperations = options?.createOperations;
  }

  async #getOperations(): Promise<ManagedWorkflowOperations> {
    if (!this.#createOperations) throw new Error('Operational stores are unavailable outside serving composition.');
    await this.initialize();
    if (!this.#operations || this.#phase === 'closed') throw new Error('Managed workflow storage is shutting down.');
    return this.#operations;
  }

  async initialize(): Promise<void> {
    if (this.#phase === 'closed' || (this.#phase === 'draining' && !this.#initializing)) {
      throw new Error('Managed workflow storage is shutting down.');
    }
    // Migration verification must not run startup retention or start a
    // scheduler against an offline destination being compared byte-for-byte.
    return (this.#initializing ??= (async () => {
      // Only initialization creates producers. Retained loaders use this owner's
      // public execution methods, including their shutdown checks.
      if (this.#createOperations) {
        const execution = this.execution;
        this.#operations = this.#createOperations({
          pool: this.#context.pool,
          backgroundTasks: this.#runBackgroundTasks,
          sources: {
            createProjectReferenceLoader: () => execution.createProjectReferenceLoader(),
            loadSubgraphTarget: (target) => execution.loadSubgraphTarget(target),
            validateSubgraphTarget: (target) => execution.validateSubgraphTarget(target),
          },
        });
        if (this.#retiring) this.#operations.coordinator?.beginRetirement();
      }
      if (this.#runBackgroundTasks) await this.recordings.initialize();
      else await this.#context.initialize();
      // The server starts workers after runtime libraries are ready. Opening
      // storage for startup, health or an HTTP request must not execute graphs.
    })());
  }

  async dispose(): Promise<void> {
    return (this.#disposing ??= (async () => {
      await this.drain();
      this.#phase = 'closed';
      await this.#context.dispose();
    })());
  }

  async drain(): Promise<void> {
    if (this.#phase === 'open') this.#phase = 'draining';
    return (this.#draining ??= (async () => {
      const initialized = await this.#initializing?.then(
        () => true,
        () => false,
      );
      // Initialization may create these producers. Stop and join them only
      // after it settles, while keeping their pools/stores alive for reads.
      await this.references.dispose();
      await this.#operations?.coordinator?.stop();
      await this.#context.maintenance.dispose();
      // A queued registration can be awaiting this very initialization. Only a
      // ready serving backend can have handed its evidence store to that queue.
      if (initialized && this.#runBackgroundTasks) await flushEvidenceWork();
      await this.recordings.evidence.dispose();
    })());
  }
  beginRetirement(): void {
    this.#retiring = true;
    this.#operations?.coordinator?.beginRetirement();
  }
  async drainAcceptedWork(): Promise<void> {
    await this.#operations?.coordinator?.drainAcceptedWork();
  }

  async checkHealth(context?: RuntimeHealthCheckContext): Promise<void> {
    await this.#context.checkHealth(context);
  }

  async readWorkflowMigrationSnapshot(relativePath: string): Promise<ManagedWorkflowMigrationSnapshot | null> {
    return readManagedWorkflowMigrationSnapshot(this.#context, relativePath);
  }

  async getLLMProfileHealthStore() {
    return (await this.#getOperations()).profileHealth;
  }

  async listManagedReconciliationFindingDetails(query: ManagedReconciliationFindingDetailQuery) {
    await this.initialize();
    return listManagedReconciliationFindingDetails(this.#context.pool, query);
  }

  async getEvaluationStore() {
    return (await this.#getOperations()).evaluations;
  }

  async getHostedEvaluationCoordinator() {
    if (!this.#createOperations) {
      throw new Error('Hosted Evaluation coordination is unavailable in migration mode.');
    }
    const { coordinator } = await this.#getOperations();
    if (!coordinator) throw new Error('Hosted Evaluation coordination is unavailable in migration mode.');
    return coordinator;
  }
}
