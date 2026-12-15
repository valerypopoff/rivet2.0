import { performance } from 'node:perf_hooks';

import { getApiRuntimeProfile, type ApiRuntimeProfile } from './runtime-profile.js';
import type { RuntimeHealthSnapshot } from './runtime-health.js';

export const METRICS_ENABLED_ENV = 'RIVET_METRICS_ENABLED';

export type MetricsConfig = Readonly<{
  enabled: boolean;
  profile: ApiRuntimeProfile;
}>;

type Labels = Readonly<Record<string, string | number>>;

type MetricSample = Readonly<{
  labels: Labels;
  value: number;
}>;

type HistogramSample = Readonly<{
  buckets: number[];
  count: number;
  labels: Labels;
  sum: number;
}>;

const DURATION_BUCKETS_SECONDS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 120];
const STORAGE_DURATION_BUCKETS_SECONDS = [0.0001, 0.00025, 0.0005, 0.001, 0.0025, ...DURATION_BUCKETS_SECONDS];
const durationBuckets = (name: string) =>
  name.startsWith('rivet_catalog_') || name.startsWith('rivet_parsed_execution_')
    ? STORAGE_DURATION_BUCKETS_SECONDS
    : DURATION_BUCKETS_SECONDS;

export type MetricsHttpRoute =
  | 'api'
  | 'internal_workflow'
  | 'latest_web_app'
  | 'latest_workflow'
  | 'other'
  | 'published_web_app'
  | 'published_workflow';

export type MetricsPublishedExecutionSurface = 'web_app_action' | 'workflow_endpoint' | 'scheduled_run';
export type MetricsHttpBodyAdmissionOutcome =
  | 'capacity_exceeded'
  | 'receive_timeout'
  | 'too_large'
  | 'unsupported_body_encoding'
  | 'unsupported_media_type';
export type MetricsHttpBodyWaitOutcome =
  | 'admitted'
  | 'capacity_exceeded'
  | 'wait_expired'
  | 'receive_timeout'
  | 'cancelled';
export type MetricsBrowserStorageRpcDirection = 'commit' | 'read';
export type MetricsBrowserStorageRpcOutcome =
  | 'cancelled'
  | 'capacity_rejected'
  | 'completed'
  | 'invalid'
  | 'too_large'
  | 'unavailable';
export type MetricsHostedEvaluationSubmissionResult =
  | 'accepted'
  | 'outstanding_capacity_exceeded'
  | 'per_run_capacity_exceeded';
export type MetricsPublishedAdmissionResult = 'accepted' | 'capacity_exceeded' | 'draining';
export type MetricsExecutionPool = 'control' | 'published' | 'shared';
export type MetricsObjectStorageDomain = 'runtime_libraries' | 'workflows';
export type MetricsObjectStorageOperation = 'delete' | 'delete_many' | 'get' | 'head' | 'health' | 'list' | 'put';
export type MetricsManagedReconciliationDomain = 'evaluations' | 'runtime_libraries' | 'workflows';
export type MetricsManagedReconciliationPhase = 'metadata' | 'objects';
export type MetricsManagedEvaluationRetentionMode = 'audit' | 'enforce';
export type MetricsManagedWebAppActionRetentionMode = MetricsManagedEvaluationRetentionMode;
export type MetricsManagedStaleUploadRetentionMode = 'audit' | 'disabled' | 'enforce';
export type MetricsManagedMaintenancePassOutcome = 'completed' | 'failed' | 'lease_lost' | 'not_owner';
export type MetricsManagedObjectDeletionOutboxState = 'blocked' | 'claimed' | 'pending';
export type MetricsManagedObjectDeletionOutboxOutcome = 'blocked' | 'completed' | 'retry';
export type MetricsManagedSettingsSynchronizationOutcome = 'failure' | 'success';
export type MetricsManagedSettingsSynchronizationSource = 'initialization' | 'notification' | 'poll';

export function getMetricsConfig(
  env: NodeJS.ProcessEnv = process.env,
  profile = getApiRuntimeProfile(),
): MetricsConfig {
  const raw = env[METRICS_ENABLED_ENV]?.trim().toLowerCase();
  if (!raw || raw === 'false') return { enabled: false, profile };
  if (raw === 'true') return { enabled: true, profile };
  throw new Error(`${METRICS_ENABLED_ENV} must be true or false when set.`);
}

/**
 * A deliberately small Prometheus text registry. It has no network exporter,
 * keeps label sets finite at every call site, and never throws while recording
 * application work. The scrape route is the only rendering path.
 */
export class StudioMetrics {
  readonly #enabled: boolean;
  readonly #profile: ApiRuntimeProfile;
  readonly #counters = new Map<string, Map<string, MetricSample>>();
  readonly #gauges = new Map<string, Map<string, MetricSample>>();
  readonly #histograms = new Map<string, Map<string, HistogramSample>>();

  constructor(config: MetricsConfig) {
    this.#enabled = config.enabled;
    this.#profile = config.profile;
    this.setGauge('rivet_metrics_enabled', {}, config.enabled ? 1 : 0);
  }

  get enabled(): boolean {
    return this.#enabled;
  }

  recordLatestDebuggerDiagnostic(reason: 'ownership' | 'broadcast' | 'history' | 'unavailable'): void {
    this.incrementCounter('rivet_latest_debugger_diagnostics_total', { reason });
  }

  setHostedExecutionPool(
    pool: MetricsExecutionPool,
    input: {
      target: number;
      workers: number;
      active: number;
      running: number;
      waiting: number;
      leased: number;
      ready: number;
      warming: number;
      retiring: number;
      fenced: number;
      acceptedOperations: number;
    },
  ): void {
    this.setGauge('rivet_hosted_execution_capacity', { pool }, input.target);
    this.setGauge('rivet_hosted_execution_reserved_slots', { pool }, input.active);
    this.setGauge('rivet_hosted_execution_running', { pool }, input.running);
    this.setGauge('rivet_hosted_execution_waiting', { pool }, input.waiting);
    this.setGauge('rivet_hosted_execution_leased_workers', { pool }, input.leased);
    this.setGauge('rivet_hosted_execution_accepted_operations', { pool }, input.acceptedOperations);
    for (const state of ['workers', 'ready', 'warming', 'retiring', 'fenced'] as const)
      this.setGauge('rivet_hosted_execution_workers', { pool, state }, input[state]);
  }

  setHostedExecutionTransport(bytes: number): void {
    this.setGauge('rivet_hosted_execution_outbound_bytes', {}, bytes);
  }

  recordHostedExecutionEvent(
    pool: MetricsExecutionPool,
    event:
      | 'started'
      | 'ready'
      | 'retired'
      | 'startup_failed'
      | 'replacement_failed'
      | 'capacity_rejected'
      | 'wait_expired'
      | 'guardian_lost',
  ): void {
    this.incrementCounter('rivet_hosted_execution_events_total', { pool, event });
  }

  observeHostedExecutionDuration(pool: MetricsExecutionPool, kind: 'startup' | 'wait', durationMs: number): void {
    this.observeHistogram('rivet_hosted_execution_duration_seconds', { pool, kind }, durationMs / 1000);
  }

  recordCatalogEvent(
    event:
      | 'started'
      | 'closed'
      | 'failed'
      | 'count_rejected'
      | 'bytes_rejected'
      | 'cancelled_before_dispatch'
      | 'operation_failed',
  ): void {
    this.incrementCounter('rivet_catalog_worker_events_total', { event });
  }

  recordWorkflowEvent(outcome: 'recorded' | 'rejected' | 'unknown'): void {
    this.incrementCounter('rivet_workflow_event_writes_total', { outcome });
  }

  recordWorkflowEventQuery(outcome: 'completed' | 'failed' | 'cancelled'): void {
    this.incrementCounter('rivet_workflow_event_queries_total', { outcome });
  }

  recordWorkflowEventCompletion(
    outcome: 'recorded' | 'unconfirmed-receipts' | 'full' | 'failed' | 'aborted' | 'owner-changed',
  ): void {
    this.incrementCounter('rivet_workflow_event_completions_total', { outcome });
  }

  recordWorkflowEventRetention(deleted: number, lagSeconds: number): void {
    this.incrementCounter('rivet_workflow_event_retention_deleted_total', {}, deleted);
    this.setMetricValue(this.#gauges, 'rivet_workflow_event_retention_lag_seconds', {}, () => lagSeconds);
  }

  adjustCatalogState(delta: { pending: number; active: number; reservedBytes: number; workers: number }): void {
    if (!this.#enabled) return;
    for (const [name, value] of [
      ['rivet_catalog_worker_pending_operations', delta.pending],
      ['rivet_catalog_worker_active_operations', delta.active],
      ['rivet_catalog_worker_reserved_bytes', delta.reservedBytes],
      ['rivet_catalog_worker_instances', delta.workers],
    ] as const) {
      this.setMetricValue(this.#gauges, name, {}, (current) => Math.max(0, current + value));
    }
  }

  observeCatalogOperation(stage: 'queue' | 'dispatched' | 'startup' | 'shutdown', durationMs: number): void {
    this.observeHistogram('rivet_catalog_worker_duration_seconds', { stage }, Math.max(0, durationMs) / 1000);
  }

  recordParsedExecutionCache(
    event: 'hit' | 'miss' | 'disabled' | 'entry_too_large' | 'total_budget' | 'evicted',
  ): void {
    this.incrementCounter('rivet_parsed_execution_cache_events_total', { event });
  }

  adjustParsedExecutionCache(deltaBytes: number): void {
    if (this.#enabled)
      this.setMetricValue(this.#gauges, 'rivet_parsed_execution_cache_retained_bytes', {}, (value) =>
        Math.max(0, value + deltaBytes),
      );
  }

  observeParsedExecution(stage: 'parse' | 'accounting' | 'clone', durationMs: number): void {
    this.observeHistogram('rivet_parsed_execution_duration_seconds', { stage }, Math.max(0, durationMs) / 1000);
  }

  observeHttpRequest(input: { durationMs: number; method: string; route: MetricsHttpRoute; status: number }): void {
    const labels = {
      method: normalizeHttpMethod(input.method),
      route: input.route,
      status_class: statusClass(input.status),
    };
    this.incrementCounter('rivet_http_requests_total', labels);
    this.observeHistogram('rivet_http_request_duration_seconds', labels, Math.max(0, input.durationMs) / 1_000);
  }

  setRuntimeHealth(liveness: RuntimeHealthSnapshot, readiness: RuntimeHealthSnapshot): void {
    this.setGauge('rivet_runtime_liveness', {}, liveness.ok ? 1 : 0);
    this.setGauge('rivet_runtime_readiness', {}, readiness.ok ? 1 : 0);
    for (const check of readiness.checks) {
      this.setGauge('rivet_runtime_health_check', { check: normalizeHealthCheckName(check.name) }, check.ok ? 1 : 0);
    }
  }

  setPublishedExecutionAdmission(input: {
    activeRuns: number;
    activeRunsBySurface?: Readonly<
      Record<'web-app-action' | 'workflow-endpoint', number> & Partial<Record<'scheduled-run', number>>
    >;
    draining: boolean;
    maxActiveRuns: number;
    mode: 'disabled' | 'enforce' | 'observe';
  }): void {
    this.setGauge('rivet_published_execution_active_runs', {}, input.activeRuns);
    this.setGauge('rivet_published_execution_admission_limit', { mode: input.mode }, input.maxActiveRuns);
    this.setGauge('rivet_published_execution_draining', {}, input.draining ? 1 : 0);
    if (input.activeRunsBySurface) {
      this.setGauge(
        'rivet_published_execution_active_runs_by_surface',
        { surface: 'scheduled_run' },
        input.activeRunsBySurface['scheduled-run'] ?? 0,
      );
      this.setGauge(
        'rivet_published_execution_active_runs_by_surface',
        { surface: 'workflow_endpoint' },
        input.activeRunsBySurface['workflow-endpoint'],
      );
      this.setGauge(
        'rivet_published_execution_active_runs_by_surface',
        { surface: 'web_app_action' },
        input.activeRunsBySurface['web-app-action'],
      );
    }
  }

  recordPublishedExecutionAdmission(
    result: MetricsPublishedAdmissionResult,
    surface: MetricsPublishedExecutionSurface,
  ): void {
    this.incrementCounter('rivet_published_execution_admission_total', { result, surface });
  }

  recordPublishedExecutionInterruptions(surface: MetricsPublishedExecutionSurface, count = 1): void {
    this.incrementCounter('rivet_published_execution_interruptions_total', { surface }, count);
  }

  setHttpBodyAdmission(input: {
    activeParsers: number;
    maxActiveParsers: number;
    maxReservedBytes: number;
    reservedBytes: number;
    retainedBodies: number;
    queuedRequests: number;
    maxQueuedRequests: number;
  }): void {
    this.setGauge('rivet_http_body_admission_active_parsers', {}, input.activeParsers);
    this.setGauge('rivet_http_body_admission_active_parser_limit', {}, input.maxActiveParsers);
    this.setGauge('rivet_http_body_admission_retained_bodies', {}, input.retainedBodies);
    this.setGauge('rivet_http_body_admission_reserved_bytes', {}, input.reservedBytes);
    this.setGauge('rivet_http_body_admission_reserved_bytes_limit', {}, input.maxReservedBytes);
    this.setGauge('rivet_http_body_admission_queued_requests', {}, input.queuedRequests);
    this.setGauge('rivet_http_body_admission_queue_limit', {}, input.maxQueuedRequests);
  }

  recordHttpBodyAdmission(outcome: MetricsHttpBodyAdmissionOutcome): void {
    this.incrementCounter('rivet_http_body_admission_rejections_total', { outcome });
  }

  observeHttpBodyAdmissionWait(durationMs: number, outcome: MetricsHttpBodyWaitOutcome): void {
    this.observeHistogram('rivet_http_body_admission_wait_seconds', { outcome }, durationMs / 1000);
  }

  recordBrowserStorageRpcProtocolNegotiation(version: 'legacy' | '2'): void {
    this.incrementCounter('rivet_web_app_browser_storage_rpc_negotiations_total', { version });
  }

  recordBrowserStorageRpcTransfer(input: {
    byteLength: number;
    direction: MetricsBrowserStorageRpcDirection;
    durationMs: number;
    outcome: MetricsBrowserStorageRpcOutcome;
    retryable: boolean;
  }): void {
    const labels = {
      direction: input.direction,
      outcome: input.outcome,
      retryable: input.retryable ? 'true' : 'false',
    };
    this.incrementCounter('rivet_web_app_browser_storage_rpc_transfers_total', labels);
    this.incrementCounter('rivet_web_app_browser_storage_rpc_transfer_bytes_total', labels, input.byteLength);
    this.incrementCounter('rivet_web_app_browser_storage_rpc_transfer_size_buckets_total', {
      ...labels,
      bucket: browserStorageTransferByteBucket(input.byteLength),
    });
    this.observeHistogram(
      'rivet_web_app_browser_storage_rpc_transfer_duration_seconds',
      labels,
      Math.max(0, input.durationMs) / 1_000,
    );
  }

  recordHostedEvaluationSubmission(result: MetricsHostedEvaluationSubmissionResult): void {
    this.incrementCounter('rivet_hosted_evaluation_submissions_total', { result });
  }

  setHostedEvaluationQueue(input: {
    accepted: number;
    claimed: number;
    maxOutstandingJobs: number;
    queued: number;
  }): void {
    this.setGauge('rivet_hosted_evaluation_jobs_outstanding', { state: 'queued' }, input.queued);
    this.setGauge('rivet_hosted_evaluation_jobs_outstanding', { state: 'claimed' }, input.claimed);
    this.setGauge('rivet_hosted_evaluation_jobs_outstanding', { state: 'accepted' }, input.accepted);
    this.setGauge('rivet_hosted_evaluation_jobs_outstanding_limit', {}, input.maxOutstandingJobs);
  }

  setHostedEvaluationWorkers(input: { activeTrials: number; workerConcurrency: number }): void {
    this.setGauge('rivet_hosted_evaluation_workers_active_trials', {}, input.activeTrials);
    this.setGauge('rivet_hosted_evaluation_workers_concurrency_limit', {}, input.workerConcurrency);
  }
  setWorkflowRecordingPersistence(input: {
    activeWrites: number;
    pendingHandoffs: number;
    maxPendingWrites: number | null;
    pendingWrites: number;
    memory?: { estimatedBytes: number; captures: number; rejections: number; maxBytes: number };
  }): void {
    this.setGauge('rivet_workflow_recording_persistence_queue_depth', {}, input.pendingWrites);
    this.setGauge('rivet_workflow_recording_persistence_pending_handoffs', {}, input.pendingHandoffs);
    this.setGauge('rivet_workflow_recording_persistence_active_writes', {}, input.activeWrites);
    if (input.maxPendingWrites === null) this.#gauges.delete('rivet_workflow_recording_persistence_queue_limit');
    else this.setGauge('rivet_workflow_recording_persistence_queue_limit', {}, input.maxPendingWrites);
    if (input.memory) {
      this.setGauge('rivet_workflow_recording_memory_estimated_bytes', {}, input.memory.estimatedBytes);
      this.setGauge('rivet_workflow_recording_memory_limit_bytes', {}, input.memory.maxBytes);
      this.setGauge('rivet_workflow_recording_captures_retained', {}, input.memory.captures);
      this.setGauge('rivet_workflow_recording_memory_rejections', {}, input.memory.rejections);
    }
  }

  recordWorkflowRecordingPersistenceDrop(): void {
    this.incrementCounter('rivet_workflow_recording_persistence_dropped_total', {});
  }

  recordWorkflowRecordingPersistenceFailure(): void {
    this.incrementCounter('rivet_workflow_recording_persistence_failures_total', {});
  }
  setWorkflowRecordingEvidence(input: {
    pending: number;
    unavailable: number;
    unknown: number;
    pendingBytes: number;
    oldestSeconds: number;
  }): void {
    this.setGauge('rivet_workflow_run_evidence_pending', {}, input.pending);
    this.setGauge('rivet_workflow_run_evidence_unavailable', {}, input.unavailable);
    this.setGauge('rivet_workflow_run_evidence_unknown_outcomes', {}, input.unknown);
    this.setGauge('rivet_workflow_run_evidence_pending_bytes', {}, input.pendingBytes);
    this.setGauge('rivet_workflow_run_evidence_oldest_pending_seconds', {}, input.oldestSeconds);
  }

  recordRecordingInputCacheEvent(
    event: 'hit' | 'miss' | 'shared' | 'load' | 'evicted' | 'expired' | 'oversized',
  ): void {
    this.incrementCounter('rivet_recording_input_cache_events_total', { event });
  }

  observeRecordingInputExtraction(stage: 'decode' | 'parse' | 'queue_transfer', durationMs: number): void {
    this.observeHistogram('rivet_recording_input_extraction_seconds', { stage }, Math.max(0, durationMs) / 1000);
  }

  observeRecordingInputQuery(stage: 'count' | 'candidates' | 'matches', durationMs: number): void {
    this.observeHistogram('rivet_recording_input_query_seconds', { stage }, Math.max(0, durationMs) / 1000);
  }

  setEndpointLookupState(input: { active: number; queued: number }): void {
    this.setGauge('rivet_endpoint_lookups_active', {}, input.active);
    this.setGauge('rivet_endpoint_lookups_queued', {}, input.queued);
  }

  recordEndpointLookupRejection(reason: 'full' | 'expired' | 'draining' | 'disconnected'): void {
    this.incrementCounter('rivet_endpoint_lookup_rejections_total', { reason });
  }

  observeEndpointLookupWait(waitMs: number): void {
    this.observeHistogram('rivet_endpoint_lookup_wait_seconds', {}, waitMs / 1000);
  }

  setPostgresPool(input: { idle: number; pools: number; total: number; waiting: number }): void {
    this.setGauge('rivet_postgres_pool_connections', { state: 'idle' }, input.idle);
    this.setGauge('rivet_postgres_pool_connections', { state: 'total' }, input.total);
    this.setGauge('rivet_postgres_pool_connections', { state: 'waiting' }, input.waiting);
    this.setGauge('rivet_postgres_pool_instances', {}, input.pools);
  }

  observeObjectStorageOperation(input: {
    domain: MetricsObjectStorageDomain;
    durationMs: number;
    operation: MetricsObjectStorageOperation;
    outcome: 'error' | 'success';
  }): void {
    const labels = { domain: input.domain, operation: input.operation, outcome: input.outcome };
    this.incrementCounter('rivet_object_storage_operations_total', labels);
    this.observeHistogram(
      'rivet_object_storage_operation_duration_seconds',
      labels,
      Math.max(0, input.durationMs) / 1_000,
    );
  }

  setRuntimeLibraryJobActive(active: number): void {
    this.setGauge('rivet_runtime_library_jobs_active', {}, active);
  }

  recordRuntimeLibraryJob(outcome: 'failed' | 'succeeded'): void {
    this.incrementCounter('rivet_runtime_library_jobs_total', { outcome });
  }
  setManagedMaintenance(input: { lastAttemptAtMs: number; lastSuccessAtMs: number | null }): void {
    this.setGauge('rivet_managed_maintenance_last_attempt_timestamp_seconds', {}, input.lastAttemptAtMs / 1_000);
    if (input.lastSuccessAtMs != null) {
      this.setGauge('rivet_managed_maintenance_last_success_timestamp_seconds', {}, input.lastSuccessAtMs / 1_000);
    }
  }

  recordManagedMaintenancePass(outcome: MetricsManagedMaintenancePassOutcome): void {
    this.incrementCounter('rivet_managed_maintenance_passes_total', { outcome });
  }

  setManagedObjectDeletionOutbox(input: {
    entries: Readonly<Record<MetricsManagedObjectDeletionOutboxState, number>>;
    oldestAgeSeconds: Readonly<Record<MetricsManagedObjectDeletionOutboxState, number>>;
  }): void {
    for (const state of ['pending', 'claimed', 'blocked'] as const) {
      this.setGauge('rivet_managed_object_deletion_outbox_entries', { state }, input.entries[state]);
      this.setGauge(
        'rivet_managed_object_deletion_outbox_oldest_entry_age_seconds',
        { state },
        input.oldestAgeSeconds[state],
      );
    }
  }

  recordManagedObjectDeletionOutbox(outcome: MetricsManagedObjectDeletionOutboxOutcome): void {
    this.incrementCounter('rivet_managed_object_deletion_outbox_operations_total', { outcome });
  }

  setManagedSettingsSynchronization(input: {
    lastFailureAtMs: number | null;
    lastSuccessAtMs: number | null;
    listenerConnected: boolean;
    pollInFlight: boolean;
  }): void {
    this.setGauge('rivet_managed_settings_listener_connected', {}, input.listenerConnected ? 1 : 0);
    this.setGauge('rivet_managed_settings_poll_in_flight', {}, input.pollInFlight ? 1 : 0);
    if (input.lastSuccessAtMs != null) {
      this.setGauge('rivet_managed_settings_last_success_timestamp_seconds', {}, input.lastSuccessAtMs / 1_000);
    }
    if (input.lastFailureAtMs != null) {
      this.setGauge('rivet_managed_settings_last_failure_timestamp_seconds', {}, input.lastFailureAtMs / 1_000);
    }
  }

  recordManagedSettingsSynchronization(input: {
    outcome: MetricsManagedSettingsSynchronizationOutcome;
    source: MetricsManagedSettingsSynchronizationSource;
  }): void {
    this.incrementCounter('rivet_managed_settings_synchronization_total', input);
  }

  recordManagedReconciliationPage(input: {
    domain: MetricsManagedReconciliationDomain;
    outcome: 'error' | 'skipped' | 'success';
    phase: MetricsManagedReconciliationPhase;
    returnedItems: number;
    /** Object metadata sizes returned by this bounded object-prefix page. */
    scannedObjectBytes: number;
  }): void {
    const { returnedItems, scannedObjectBytes, ...labels } = input;
    this.incrementCounter('rivet_managed_reconciliation_pages_total', labels);
    this.incrementCounter('rivet_managed_reconciliation_returned_items_total', labels, returnedItems);
    this.incrementCounter('rivet_managed_reconciliation_scanned_object_bytes_total', labels, scannedObjectBytes);
  }

  setManagedReconciliationState(input: {
    activeObjectBytes: number;
    completedGeneration: number;
    domain: MetricsManagedReconciliationDomain;
    lastCompletedAtMs: number | null;
    lastCompletedObjectBytes: number;
    lastErrorAtMs: number | null;
    openFindings: number;
  }): void {
    this.setGauge(
      'rivet_managed_reconciliation_completed_generation',
      { domain: input.domain },
      input.completedGeneration,
    );
    this.setGauge('rivet_managed_reconciliation_open_findings', { domain: input.domain }, input.openFindings);
    this.setGauge(
      'rivet_managed_reconciliation_active_object_bytes',
      { domain: input.domain },
      input.activeObjectBytes,
    );
    this.setGauge(
      'rivet_managed_reconciliation_last_completed_object_bytes',
      { domain: input.domain },
      input.lastCompletedObjectBytes,
    );
    if (input.lastCompletedAtMs != null) {
      this.setGauge(
        'rivet_managed_reconciliation_last_completed_timestamp_seconds',
        { domain: input.domain },
        input.lastCompletedAtMs / 1_000,
      );
    }
    if (input.lastErrorAtMs != null) {
      this.setGauge(
        'rivet_managed_reconciliation_last_error_timestamp_seconds',
        { domain: input.domain },
        input.lastErrorAtMs / 1_000,
      );
    }
  }

  /**
   * Evaluation replay artifacts are PostgreSQL-owned today. These bounded
   * lifecycle metrics deliberately carry no project, suite, or recording ids.
   */
  setManagedEvaluationRetention(input: {
    mode: MetricsManagedEvaluationRetentionMode;
    expiredRecordingCandidates: number;
    orphanedSnapshotCandidates: number;
  }): void {
    this.setGauge(
      'rivet_managed_evaluation_retention_candidates',
      { kind: 'expired_recording', mode: input.mode },
      input.expiredRecordingCandidates,
    );
    this.setGauge(
      'rivet_managed_evaluation_retention_candidates',
      { kind: 'orphaned_snapshot', mode: input.mode },
      input.orphanedSnapshotCandidates,
    );
  }

  recordManagedEvaluationRetention(input: {
    mode: MetricsManagedEvaluationRetentionMode;
    expiredRecordings: number;
    orphanedSnapshots: number;
  }): void {
    this.incrementCounter(
      'rivet_managed_evaluation_retention_deleted_total',
      { kind: 'expired_recording', mode: input.mode },
      input.expiredRecordings,
    );
    this.incrementCounter(
      'rivet_managed_evaluation_retention_deleted_total',
      { kind: 'orphaned_snapshot', mode: input.mode },
      input.orphanedSnapshots,
    );
  }

  setManagedWebAppActionRetention(input: { candidates: number; mode: MetricsManagedWebAppActionRetentionMode }): void {
    this.setGauge('rivet_managed_web_app_action_retention_candidates', { mode: input.mode }, input.candidates);
  }

  recordManagedWebAppActionRetention(input: { deleted: number; mode: MetricsManagedWebAppActionRetentionMode }): void {
    this.incrementCounter('rivet_managed_web_app_action_retention_deleted_total', { mode: input.mode }, input.deleted);
  }

  /** Candidate keys stay out of labels; operators inspect them only through the authenticated finding route. */
  setManagedStaleUploadRetention(input: {
    eligibleCandidates: number;
    ineligibleCandidates: number;
    mode: MetricsManagedStaleUploadRetentionMode;
  }): void {
    this.setGauge(
      'rivet_managed_stale_upload_retention_candidates',
      { eligibility: 'eligible', mode: input.mode },
      input.eligibleCandidates,
    );
    this.setGauge(
      'rivet_managed_stale_upload_retention_candidates',
      { eligibility: 'ineligible', mode: input.mode },
      input.ineligibleCandidates,
    );
  }

  recordManagedStaleUploadRetention(input: { mode: MetricsManagedStaleUploadRetentionMode; queued: number }): void {
    this.incrementCounter('rivet_managed_stale_upload_retention_queued_total', { mode: input.mode }, input.queued);
  }

  render(): string {
    if (!this.#enabled) return '';
    try {
      return [
        ...renderMetricFamilies(this.#counters, 'counter'),
        ...renderMetricFamilies(this.#gauges, 'gauge'),
        ...renderHistogramFamilies(this.#histograms),
      ].join('\n');
    } catch {
      // Scraping must not destabilize an otherwise healthy API process.
      return '';
    }
  }

  private incrementCounter(name: string, labels: Labels, amount = 1): void {
    if (!this.#enabled || !Number.isFinite(amount) || amount <= 0) return;
    this.setMetricValue(this.#counters, name, labels, (current) => current + amount);
  }

  private setGauge(name: string, labels: Labels, value: number): void {
    if (!this.#enabled || !Number.isFinite(value)) return;
    this.setMetricValue(this.#gauges, name, labels, () => value);
  }

  private setMetricValue(
    store: Map<string, Map<string, MetricSample>>,
    name: string,
    labels: Labels,
    update: (current: number) => number,
  ): void {
    try {
      const normalizedLabels = this.withProfile(labels);
      const key = labelKey(normalizedLabels);
      const family = store.get(name) ?? new Map<string, MetricSample>();
      const current = family.get(key)?.value ?? 0;
      family.set(key, { labels: normalizedLabels, value: update(current) });
      store.set(name, family);
    } catch {
      // Instrumentation cannot affect the operation it observes.
    }
  }

  private observeHistogram(name: string, labels: Labels, value: number): void {
    if (!this.#enabled || !Number.isFinite(value)) return;
    try {
      const normalizedLabels = this.withProfile(labels);
      const key = labelKey(normalizedLabels);
      const family = this.#histograms.get(name) ?? new Map<string, HistogramSample>();
      const current = family.get(key) ?? {
        buckets: durationBuckets(name).map(() => 0),
        count: 0,
        labels: normalizedLabels,
        sum: 0,
      };
      const buckets = current.buckets.map((count, index) => count + (value <= durationBuckets(name)[index]! ? 1 : 0));
      family.set(key, {
        buckets,
        count: current.count + 1,
        labels: current.labels,
        sum: current.sum + value,
      });
      this.#histograms.set(name, family);
    } catch {
      // Instrumentation cannot affect the operation it observes.
    }
  }

  private withProfile(labels: Labels): Labels {
    return { profile: this.#profile, ...labels };
  }
}

let defaultMetrics: StudioMetrics | undefined;

export function getStudioMetrics(): StudioMetrics {
  defaultMetrics ??= new StudioMetrics(getMetricsConfig());
  return defaultMetrics;
}

export function configureStudioMetrics(
  profile: ApiRuntimeProfile,
  env: NodeJS.ProcessEnv = process.env,
): StudioMetrics {
  const metrics = new StudioMetrics(getMetricsConfig(env, profile));
  defaultMetrics = metrics;
  return metrics;
}

export function resetStudioMetricsForTests(): void {
  defaultMetrics = undefined;
}

/**
 * Records an observation without allowing a telemetry configuration or
 * rendering failure to affect the operation that produced it.
 */
export function recordStudioMetrics(record: (metrics: StudioMetrics) => void): void {
  try {
    record(getStudioMetrics());
  } catch {
    // Metrics must remain strictly observational.
  }
}

export async function observeObjectStorageOperation<T>(
  domain: MetricsObjectStorageDomain,
  operation: MetricsObjectStorageOperation,
  run: () => Promise<T>,
): Promise<T> {
  const startedAt = performance.now();
  try {
    const result = await run();
    recordStudioMetrics((metrics) =>
      metrics.observeObjectStorageOperation({
        domain,
        durationMs: performance.now() - startedAt,
        operation,
        outcome: 'success',
      }),
    );
    return result;
  } catch (error) {
    recordStudioMetrics((metrics) =>
      metrics.observeObjectStorageOperation({
        domain,
        durationMs: performance.now() - startedAt,
        operation,
        outcome: 'error',
      }),
    );
    throw error;
  }
}

function browserStorageTransferByteBucket(byteLength: number): string {
  if (byteLength <= 0) return 'empty';
  if (byteLength <= 1024 * 1024) return 'le_1_mib';
  if (byteLength <= 4 * 1024 * 1024) return 'le_4_mib';
  if (byteLength <= 16 * 1024 * 1024) return 'le_16_mib';
  if (byteLength <= 64 * 1024 * 1024) return 'le_64_mib';
  if (byteLength <= 256 * 1024 * 1024) return 'le_256_mib';
  return 'gt_256_mib';
}

function normalizeHttpMethod(method: string): string {
  const normalized = method.toUpperCase();
  return ['DELETE', 'GET', 'HEAD', 'PATCH', 'POST', 'PUT'].includes(normalized) ? normalized : 'OTHER';
}

function normalizeHealthCheckName(name: string): string {
  return ['app-settings', 'runtime-libraries', 'web-app-actions', 'workflow-storage'].includes(name) ? name : 'other';
}

function statusClass(status: number): string {
  return Number.isInteger(status) && status >= 100 && status <= 599 ? `${Math.floor(status / 100)}xx` : 'other';
}

function labelKey(labels: Labels): string {
  return Object.entries(labels)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => `${key}=${value}`)
    .join('\u0000');
}

function renderMetricFamilies(families: Map<string, Map<string, MetricSample>>, type: 'counter' | 'gauge'): string[] {
  const lines: string[] = [];
  for (const [name, samples] of families) {
    lines.push(`# TYPE ${name} ${type}`);
    for (const sample of samples.values()) {
      lines.push(`${name}${renderLabels(sample.labels)} ${formatMetricNumber(sample.value)}`);
    }
  }
  return lines;
}

function renderHistogramFamilies(families: Map<string, Map<string, HistogramSample>>): string[] {
  const lines: string[] = [];
  for (const [name, samples] of families) {
    lines.push(`# TYPE ${name} histogram`);
    for (const sample of samples.values()) {
      for (let index = 0; index < durationBuckets(name).length; index += 1) {
        lines.push(
          `${name}_bucket${renderLabels({ ...sample.labels, le: durationBuckets(name)[index]! })} ${sample.buckets[index]!}`,
        );
      }
      lines.push(`${name}_bucket${renderLabels({ ...sample.labels, le: '+Inf' })} ${sample.count}`);
      lines.push(`${name}_sum${renderLabels(sample.labels)} ${formatMetricNumber(sample.sum)}`);
      lines.push(`${name}_count${renderLabels(sample.labels)} ${sample.count}`);
    }
  }
  return lines;
}

function renderLabels(labels: Labels): string {
  const entries = Object.entries(labels).sort(([left], [right]) => left.localeCompare(right));
  if (entries.length === 0) return '';
  return `{${entries.map(([key, value]) => `${key}="${escapeLabelValue(String(value))}"`).join(',')}}`;
}

function escapeLabelValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/"/g, '\\"');
}

function formatMetricNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(9)));
}
