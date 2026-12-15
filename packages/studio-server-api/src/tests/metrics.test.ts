import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';

import { createApiApp } from '../app.js';
import {
  getMetricsConfig,
  observeObjectStorageOperation,
  resetStudioMetricsForTests,
  StudioMetrics,
} from '../metrics.js';

void test('execution metrics retain finite pool labels and current ownership counts', () => {
  const metrics = new StudioMetrics({ enabled: true, profile: 'control' });
  const state = {
    target: 16,
    workers: 10,
    active: 6,
    running: 1,
    waiting: 2,
    leased: 3,
    ready: 1,
    warming: 2,
    retiring: 4,
    fenced: 3,
    acceptedOperations: 5,
  };
  metrics.setHostedExecutionPool('control', state);
  metrics.setHostedExecutionTransport(256);
  metrics.recordHostedExecutionEvent('control', 'capacity_rejected');
  const busy = new Set(metrics.render().split('\n'));
  for (const expected of [
    'rivet_hosted_execution_capacity{pool="control",profile="control"} 16',
    'rivet_hosted_execution_reserved_slots{pool="control",profile="control"} 6',
    'rivet_hosted_execution_running{pool="control",profile="control"} 1',
    'rivet_hosted_execution_waiting{pool="control",profile="control"} 2',
    'rivet_hosted_execution_leased_workers{pool="control",profile="control"} 3',
    'rivet_hosted_execution_accepted_operations{pool="control",profile="control"} 5',
    'rivet_hosted_execution_workers{pool="control",profile="control",state="workers"} 10',
    'rivet_hosted_execution_workers{pool="control",profile="control",state="ready"} 1',
    'rivet_hosted_execution_workers{pool="control",profile="control",state="warming"} 2',
    'rivet_hosted_execution_workers{pool="control",profile="control",state="retiring"} 4',
    'rivet_hosted_execution_workers{pool="control",profile="control",state="fenced"} 3',
  ])
    assert.ok(busy.has(expected), expected);
  metrics.setHostedExecutionPool('control', {
    ...state,
    workers: 1,
    active: 0,
    running: 0,
    waiting: 0,
    leased: 0,
    ready: 1,
    warming: 0,
    retiring: 0,
    fenced: 0,
    acceptedOperations: 0,
  });
  metrics.setHostedExecutionTransport(0);
  const text = metrics.render();
  assert.match(text, /rivet_hosted_execution_workers\{pool="control",profile="control",state="workers"\} 1/);
  for (const retiredState of ['warming', 'retiring', 'fenced'])
    assert.ok(
      text.includes(`rivet_hosted_execution_workers{pool="control",profile="control",state="${retiredState}"} 0\n`),
    );
  assert.match(text, /rivet_hosted_execution_accepted_operations\{pool="control",profile="control"\} 0/);
  assert.match(text, /rivet_hosted_execution_outbound_bytes\{profile="control"\} 0/);
  assert.match(
    text,
    /rivet_hosted_execution_events_total\{event="capacity_rejected",pool="control",profile="control"\} 1/,
  );
  const disabled = new StudioMetrics({ enabled: false, profile: 'control' });
  disabled.setHostedExecutionPool('control', state);
  disabled.recordHostedExecutionEvent('control', 'started');
  assert.doesNotMatch(disabled.render(), /rivet_hosted_execution/);
});

void test('latest debugger counters expose finite reasons without execution identities', () => {
  const metrics = new StudioMetrics({ enabled: true, profile: 'control' });
  metrics.recordLatestDebuggerDiagnostic('history');
  metrics.recordLatestDebuggerDiagnostic('history');
  assert.match(metrics.render(), /rivet_latest_debugger_diagnostics_total\{profile="control",reason="history"\} 2/);
  const disabled = new StudioMetrics({ enabled: false, profile: 'control' });
  disabled.recordLatestDebuggerDiagnostic('broadcast');
  assert.doesNotMatch(disabled.render(), /rivet_latest_debugger_diagnostics_total/);
});

void test('catalog and parsed metrics have submillisecond buckets and aggregate owner accounting', () => {
  const metrics = new StudioMetrics({ enabled: true, profile: 'control' });
  metrics.adjustCatalogState({ pending: 2, active: 1, reservedBytes: 10, workers: 1 });
  metrics.adjustCatalogState({ pending: 1, active: 1, reservedBytes: 5, workers: 1 });
  metrics.observeCatalogOperation('queue', 0.2);
  metrics.observeParsedExecution('clone', 0.05);
  metrics.recordCatalogEvent('count_rejected');
  assert.match(metrics.render(), /rivet_catalog_worker_pending_operations\{profile="control"\} 3/);
  assert.match(
    metrics.render(),
    /rivet_catalog_worker_duration_seconds_bucket\{le="0.00025",profile="control",stage="queue"\} 1/,
  );
  metrics.adjustCatalogState({ pending: -3, active: -2, reservedBytes: -15, workers: -2 });
  assert.match(metrics.render(), /rivet_catalog_worker_instances\{profile="control"\} 0/);
});

void test('recording search metrics use bounded payload-free labels', () => {
  const metrics = new StudioMetrics(getMetricsConfig({ RIVET_METRICS_ENABLED: 'true' }));
  metrics.recordRecordingInputCacheEvent('hit');
  metrics.recordRecordingInputCacheEvent('oversized');
  metrics.observeRecordingInputExtraction('decode', 25);
  metrics.observeRecordingInputExtraction('parse', 50);
  metrics.observeRecordingInputQuery('count', 12);
  metrics.observeRecordingInputQuery('candidates', 25);
  metrics.observeRecordingInputQuery('matches', 5);
  const rendered = metrics.render();
  assert.match(rendered, /rivet_recording_input_cache_events_total\{[^\n]*event="hit"[^\n]*\} 1/);
  assert.match(rendered, /rivet_recording_input_extraction_seconds_sum\{[^\n]*stage="parse"[^\n]*\} 0\.05/);
  assert.match(rendered, /rivet_recording_input_query_seconds_sum\{[^\n]*stage="candidates"[^\n]*\} 0\.025/);
});

async function startMetricsServer(metrics: StudioMetrics) {
  const app = createApiApp('execution', {
    health: {
      getLiveness: () => ({ ok: true, profile: 'execution', state: 'ready', checkedAt: null, checks: [] }),
      getReadiness: () => ({
        ok: true,
        profile: 'execution',
        state: 'ready',
        checkedAt: null,
        checks: [{ checkedAt: '2026-08-29T00:00:00.000Z', durationMs: 1, name: 'workflow-storage', ok: true }],
      }),
    },
    metrics,
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');

  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

void test('metrics registry renders only finite, fixed-label metric families', () => {
  const metrics = new StudioMetrics({ enabled: true, profile: 'execution' });
  metrics.observeHttpRequest({ durationMs: 125, method: 'POST', route: 'published_workflow', status: 429 });
  metrics.observeHttpRequest({ durationMs: 250, method: 'TRACE', route: 'other', status: 799 });
  metrics.setPublishedExecutionAdmission({
    activeRuns: 2,
    activeRunsBySurface: { 'web-app-action': 1, 'workflow-endpoint': 1 },
    draining: false,
    maxActiveRuns: 4,
    mode: 'enforce',
  });
  metrics.recordPublishedExecutionAdmission('capacity_exceeded', 'workflow_endpoint');
  metrics.setHttpBodyAdmission({
    activeParsers: 2,
    maxActiveParsers: 4,
    maxReservedBytes: 1024,
    reservedBytes: 512,
    retainedBodies: 1,
    queuedRequests: 3,
    maxQueuedRequests: 64,
  });
  metrics.observeHttpBodyAdmissionWait(100, 'admitted');
  metrics.recordHttpBodyAdmission('capacity_exceeded');
  metrics.recordHostedEvaluationSubmission('accepted');
  metrics.recordHostedEvaluationSubmission('outstanding_capacity_exceeded');
  metrics.recordBrowserStorageRpcProtocolNegotiation('2');
  metrics.recordBrowserStorageRpcProtocolNegotiation('legacy');
  metrics.recordBrowserStorageRpcTransfer({
    byteLength: 5 * 1024 * 1024,
    direction: 'read',
    durationMs: 250,
    outcome: 'completed',
    retryable: false,
  });
  metrics.setHostedEvaluationQueue({ accepted: 1, claimed: 2, maxOutstandingJobs: 24, queued: 3 });
  metrics.setHostedEvaluationWorkers({ activeTrials: 2, workerConcurrency: 4 });
  metrics.setManagedMaintenance({ lastAttemptAtMs: 1_000, lastSuccessAtMs: 900 });
  metrics.recordManagedMaintenancePass('completed');
  metrics.setManagedObjectDeletionOutbox({
    entries: { blocked: 1, claimed: 2, pending: 3 },
    oldestAgeSeconds: { blocked: 12, claimed: 8, pending: 4 },
  });
  metrics.recordManagedObjectDeletionOutbox('blocked');
  metrics.setManagedSettingsSynchronization({
    lastFailureAtMs: 800,
    lastSuccessAtMs: 1_000,
    listenerConnected: true,
    pollInFlight: false,
  });
  metrics.recordManagedSettingsSynchronization({ outcome: 'success', source: 'poll' });
  metrics.recordManagedReconciliationPage({
    domain: 'runtime_libraries',
    outcome: 'success',
    phase: 'objects',
    returnedItems: 4,
    scannedObjectBytes: 5_120,
  });
  metrics.setManagedReconciliationState({
    activeObjectBytes: 64,
    completedGeneration: 2,
    domain: 'runtime_libraries',
    lastCompletedAtMs: 900,
    lastCompletedObjectBytes: 4_096,
    lastErrorAtMs: 800,
    openFindings: 3,
  });
  metrics.setManagedEvaluationRetention({
    expiredRecordingCandidates: 2,
    mode: 'audit',
    orphanedSnapshotCandidates: 1,
  });
  metrics.recordManagedEvaluationRetention({
    expiredRecordings: 2,
    mode: 'enforce',
    orphanedSnapshots: 1,
  });
  metrics.setManagedWebAppActionRetention({
    candidates: 3,
    mode: 'audit',
  });
  metrics.recordManagedWebAppActionRetention({
    deleted: 2,
    mode: 'enforce',
  });

  const rendered = metrics.render();
  assert.match(
    rendered,
    /rivet_http_requests_total\{method="POST",profile="execution",route="published_workflow",status_class="4xx"\} 1/,
  );
  assert.match(
    rendered,
    /rivet_http_requests_total\{method="OTHER",profile="execution",route="other",status_class="other"\} 1/,
  );
  assert.match(rendered, /rivet_published_execution_active_runs\{profile="execution"\} 2/);
  assert.match(rendered, /rivet_http_body_admission_active_parsers\{profile="execution"\} 2/);
  assert.match(rendered, /rivet_http_body_admission_retained_bodies\{profile="execution"\} 1/);
  assert.match(rendered, /rivet_http_body_admission_reserved_bytes\{profile="execution"\} 512/);
  assert.match(rendered, /rivet_http_body_admission_queued_requests\{profile="execution"\} 3/);
  assert.match(rendered, /rivet_http_body_admission_queue_limit\{profile="execution"\} 64/);
  assert.match(rendered, /rivet_http_body_admission_wait_seconds_count\{outcome="admitted",profile="execution"\} 1/);
  assert.match(
    rendered,
    /rivet_http_body_admission_rejections_total\{outcome="capacity_exceeded",profile="execution"\} 1/,
  );
  assert.match(
    rendered,
    /rivet_published_execution_admission_total\{profile="execution",result="capacity_exceeded",surface="workflow_endpoint"\} 1/,
  );
  assert.match(rendered, /rivet_hosted_evaluation_submissions_total\{profile="execution",result="accepted"\} 1/);
  assert.match(
    rendered,
    /rivet_hosted_evaluation_submissions_total\{profile="execution",result="outstanding_capacity_exceeded"\} 1/,
  );
  assert.match(rendered, /rivet_web_app_browser_storage_rpc_negotiations_total\{profile="execution",version="2"\} 1/);
  assert.match(
    rendered,
    /rivet_web_app_browser_storage_rpc_negotiations_total\{profile="execution",version="legacy"\} 1/,
  );
  assert.match(
    rendered,
    /rivet_web_app_browser_storage_rpc_transfers_total\{direction="read",outcome="completed",profile="execution",retryable="false"\} 1/,
  );
  assert.match(
    rendered,
    /rivet_web_app_browser_storage_rpc_transfer_size_buckets_total\{bucket="le_16_mib",direction="read",outcome="completed",profile="execution",retryable="false"\} 1/,
  );
  assert.match(rendered, /rivet_hosted_evaluation_jobs_outstanding\{profile="execution",state="queued"\} 3/);
  assert.match(rendered, /rivet_hosted_evaluation_jobs_outstanding_limit\{profile="execution"\} 24/);
  assert.match(rendered, /rivet_hosted_evaluation_workers_active_trials\{profile="execution"\} 2/);
  assert.match(rendered, /rivet_hosted_evaluation_workers_concurrency_limit\{profile="execution"\} 4/);
  assert.match(
    rendered,
    /rivet_managed_reconciliation_pages_total\{domain="runtime_libraries",outcome="success",phase="objects",profile="execution"\} 1/,
  );
  assert.match(
    rendered,
    /rivet_managed_reconciliation_open_findings\{domain="runtime_libraries",profile="execution"\} 3/,
  );
  assert.match(rendered, /rivet_managed_maintenance_passes_total\{outcome="completed",profile="execution"\} 1/);
  assert.match(rendered, /rivet_managed_maintenance_last_attempt_timestamp_seconds\{profile="execution"\} 1/);
  assert.match(rendered, /rivet_managed_maintenance_last_success_timestamp_seconds\{profile="execution"\} 0\.9/);
  assert.match(rendered, /rivet_managed_object_deletion_outbox_entries\{profile="execution",state="blocked"\} 1/);
  assert.match(
    rendered,
    /rivet_managed_object_deletion_outbox_oldest_entry_age_seconds\{profile="execution",state="pending"\} 4/,
  );
  assert.match(
    rendered,
    /rivet_managed_object_deletion_outbox_operations_total\{outcome="blocked",profile="execution"\} 1/,
  );
  assert.match(rendered, /rivet_managed_settings_listener_connected\{profile="execution"\} 1/);
  assert.match(
    rendered,
    /rivet_managed_settings_synchronization_total\{outcome="success",profile="execution",source="poll"\} 1/,
  );
  assert.match(
    rendered,
    /rivet_managed_reconciliation_returned_items_total\{domain="runtime_libraries",outcome="success",phase="objects",profile="execution"\} 4/,
  );
  assert.match(
    rendered,
    /rivet_managed_reconciliation_scanned_object_bytes_total\{domain="runtime_libraries",outcome="success",phase="objects",profile="execution"\} 5120/,
  );
  assert.match(
    rendered,
    /rivet_managed_reconciliation_active_object_bytes\{domain="runtime_libraries",profile="execution"\} 64/,
  );
  assert.match(
    rendered,
    /rivet_managed_reconciliation_last_completed_object_bytes\{domain="runtime_libraries",profile="execution"\} 4096/,
  );
  assert.match(
    rendered,
    /rivet_managed_reconciliation_last_completed_timestamp_seconds\{domain="runtime_libraries",profile="execution"\} 0\.9/,
  );
  assert.match(
    rendered,
    /rivet_managed_evaluation_retention_candidates\{kind="expired_recording",mode="audit",profile="execution"\} 2/,
  );
  assert.match(
    rendered,
    /rivet_managed_evaluation_retention_deleted_total\{kind="orphaned_snapshot",mode="enforce",profile="execution"\} 1/,
  );
  assert.match(rendered, /rivet_managed_web_app_action_retention_candidates\{mode="audit",profile="execution"\} 3/);
  assert.match(
    rendered,
    /rivet_managed_web_app_action_retention_deleted_total\{mode="enforce",profile="execution"\} 2/,
  );
  assert.doesNotMatch(rendered, /workflow name|prompt|secret|http:\/\//i);
});

void test('metrics config accepts only an explicit boolean switch', () => {
  assert.deepEqual(getMetricsConfig({ RIVET_METRICS_ENABLED: 'true' }, 'execution'), {
    enabled: true,
    profile: 'execution',
  });
  assert.deepEqual(getMetricsConfig({ RIVET_METRICS_ENABLED: 'false' }, 'control'), {
    enabled: false,
    profile: 'control',
  });
  assert.throws(
    () => getMetricsConfig({ RIVET_METRICS_ENABLED: 'yes' }, 'execution'),
    /RIVET_METRICS_ENABLED must be true or false/,
  );
});

void test('recording queue counts remain visible when its policy is absent without retaining a stale limit', () => {
  const metrics = new StudioMetrics({ enabled: true, profile: 'execution' });
  metrics.setWorkflowRecordingPersistence({
    activeWrites: 0,
    pendingWrites: 0,
    pendingHandoffs: 0,
    maxPendingWrites: 3,
  });
  assert.match(metrics.render(), /rivet_workflow_recording_persistence_queue_limit\{profile="execution"\} 3/);
  metrics.setWorkflowRecordingPersistence({
    activeWrites: 1,
    pendingWrites: 2,
    pendingHandoffs: 4,
    maxPendingWrites: null,
    memory: { estimatedBytes: 123, captures: 2, rejections: 3, maxBytes: 456 },
  });
  const rendered = metrics.render();
  assert.match(rendered, /rivet_workflow_recording_persistence_queue_depth\{profile="execution"\} 2/);
  assert.match(rendered, /rivet_workflow_recording_persistence_pending_handoffs\{profile="execution"\} 4/);
  assert.match(rendered, /rivet_workflow_recording_persistence_active_writes\{profile="execution"\} 1/);
  assert.doesNotMatch(rendered, /rivet_workflow_recording_persistence_queue_limit/);
  assert.match(rendered, /rivet_workflow_recording_memory_estimated_bytes\{profile="execution"\} 123/);
  assert.match(rendered, /rivet_workflow_recording_memory_rejections\{profile="execution"\} 3/);
});

void test('enabled metrics endpoint is pull-only and does not instrument its own scrape', async () => {
  const metrics = new StudioMetrics({ enabled: true, profile: 'execution' });
  const server = await startMetricsServer(metrics);
  try {
    const unknown = await fetch(`${server.baseUrl}/unknown`);
    assert.equal(unknown.status, 404);

    const health = await fetch(`${server.baseUrl}/readyz`);
    assert.equal(health.status, 200);

    const scrape = await fetch(`${server.baseUrl}/metrics`);
    assert.equal(scrape.status, 200);
    assert.equal(scrape.headers.get('cache-control'), 'no-store');
    assert.match(scrape.headers.get('content-type') ?? '', /^text\/plain;/);
    assert.match(scrape.headers.get('content-type') ?? '', /version=0\.0\.4/);
    const body = await scrape.text();
    assert.match(body, /rivet_runtime_liveness\{profile="execution"\} 1/);
    assert.match(body, /rivet_runtime_readiness\{profile="execution"\} 1/);
    assert.match(body, /rivet_runtime_health_check\{check="workflow-storage",profile="execution"\} 1/);
    assert.match(
      body,
      /rivet_http_requests_total\{method="GET",profile="execution",route="other",status_class="4xx"\} 1/,
    );
    assert.doesNotMatch(body, /route="metrics"|route="other",status_class="2xx"/);
  } finally {
    await server.close();
  }
});

void test('one unavailable scrape source does not suppress other process-local gauges', async () => {
  const metrics = new StudioMetrics({ enabled: true, profile: 'execution' });
  const app = createApiApp('execution', {
    health: {
      getLiveness: () => {
        throw new Error('health is still starting');
      },
      getReadiness: () => {
        throw new Error('health is still starting');
      },
    },
    metrics,
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');

  try {
    const response = await fetch(`http://127.0.0.1:${address.port}/metrics`);
    assert.equal(response.status, 200);
    const body = await response.text();
    assert.match(body, /rivet_postgres_pool_instances\{profile="execution"\} 0/);
    assert.match(body, /rivet_workflow_recording_persistence_queue_depth\{profile="execution"\} 0/);
    assert.doesNotMatch(body, /health is still starting/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

void test('disabled metrics do not add a scrape route', async () => {
  const metrics = new StudioMetrics({ enabled: false, profile: 'execution' });
  const server = await startMetricsServer(metrics);
  try {
    const response = await fetch(`${server.baseUrl}/metrics`);
    assert.equal(response.status, 404);
  } finally {
    await server.close();
  }
});

void test('telemetry configuration failures cannot change the object-storage operation being observed', async () => {
  const previous = process.env.RIVET_METRICS_ENABLED;
  process.env.RIVET_METRICS_ENABLED = 'invalid';
  resetStudioMetricsForTests();
  try {
    assert.equal(await observeObjectStorageOperation('workflows', 'get', async () => 'stored value'), 'stored value');
    await assert.rejects(
      observeObjectStorageOperation('workflows', 'get', async () => {
        throw new Error('storage failure');
      }),
      /storage failure/,
    );
  } finally {
    if (previous == null) {
      delete process.env.RIVET_METRICS_ENABLED;
    } else {
      process.env.RIVET_METRICS_ENABLED = previous;
    }
    resetStudioMetricsForTests();
  }
});
