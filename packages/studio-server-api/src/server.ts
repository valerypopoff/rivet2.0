import 'dotenv/config';
import {
  drainWorkflowEvents,
  drainWorkflowEventAcceptedWork,
  disposeWorkflowEvents,
} from './workflow-events/runtime.js';
import { createServer } from 'node:http';
import type { PoolConfig } from 'pg';
import { createPostgresPool } from './managed-postgres-pool.js';
import { AcceptedWork, ProcessRetirement } from '../../studio-server-shared/process-retirement.js';
import {
  abortActiveHttpExecutions,
  beginActiveHttpExecutionDrain,
  getActiveHttpExecutionCount,
} from './active-http-executions.js';
import {
  getPostgresAppSettingsPoolConfigFromEnv,
  isPostgresAppSettingsBackendEnabled,
} from './app-settings/managed-settings-store.js';
import {
  checkAppSettingsRepositoriesHealth,
  disposeAppSettingsRepositories,
  initializeAppSettingsRepositories,
} from './app-settings/settings-repository.js';
import { assertApiRuntimeProfileStartupPreconditions, createApiApp } from './app.js';
import {
  getDeploymentStorageBootstrapDrift,
  readDeploymentStorageRuntimeSettingsSync,
} from './deployment-storage-settings.js';
import { getScheduledRunScope } from './ha-control-plane.js';
import { initializeDeploymentIdentity } from './deployment-identity.js';
import { installExecutorOwnerRouting, readOwnerRoutingConfig } from './ha-owner-routing.js';
import { getHostedEvaluationsCoordinatorConfig } from './hosted-evaluations-config.js';
import { HostedExecutionRuntime } from './hosted-execution/runtime.js';
import { installHostedExecutionRuntime } from './hosted-execution/serving-runtime.js';
import { assertHousekeepingWorkerOwnership } from './housekeeping-owner.js';
import {
  beginLatestWorkflowRemoteDebuggerDrain,
  disposeLatestWorkflowRemoteDebugger,
  initializeLatestWorkflowRemoteDebugger,
} from './latestWorkflowRemoteDebugger.js';
import { configureStudioMetrics } from './metrics.js';
import { nodeExecutorProxySettingsRepository } from './node-executor-proxy-settings.js';
import { getPublicEndpointLookups } from './public-endpoint-lookups.js';
import { getPublishedExecutionAdmission } from './published-execution-admission.js';
import { bindPublishedExecutionSettings, getHostedPublishedExecutionCapacity } from './published-execution-settings.js';
import { isReleaseMaintenanceActive } from './release-maintenance.js';
import { startResourceMonitoring, stopResourceMonitoring } from './resource-monitoring/runtime.js';
import { createRetirementHttpConnections } from './retirement-http-connections.js';
import { getManagedDbPoolConfig } from './routes/workflows/managed/db.js';
import { projectBundleJobs } from './routes/workflows/project-bundle-jobs.js';
import { disposeWorkflowRecordingInputExtractor } from './routes/workflows/recording-input-extractor.js';
import {
  beginWorkflowStorageRetirement,
  checkWorkflowStorageHealth,
  disposeWorkflowStorage,
  drainWorkflowStorageAcceptedWork,
  getHostedEvaluationCoordinator,
  initializeWorkflowStorage,
} from './routes/workflows/storage-backend.js';
import { getManagedWorkflowStorageConfig, isManagedWorkflowStorageEnabled } from './routes/workflows/storage-config.js';
import { getRuntimeHealthOptionsFromEnv, RuntimeHealthController, type RuntimeHealthCheck } from './runtime-health.js';
import {
  beginRuntimeLibrariesDrain,
  checkRuntimeLibrariesHealth,
  disposeRuntimeLibrariesBackend,
  drainRuntimeLibrariesAcceptedWork,
} from './runtime-libraries/backend.js';
import { reconcileRuntimeLibraries } from './runtime-libraries/startup.js';
import {
  getApiRuntimeProfile,
  isControlPlaneApiProfile,
  isMaintenanceOnlyApiProfile,
  isPublishedExecutionApiProfile,
} from './runtime-profile.js';
import {
  beginScheduledRunsDrain,
  drainScheduledRunsAcceptedWork,
  initializeScheduledRuns,
  stopScheduledRuns,
} from './scheduled-runs/runtime.js';
import { ServerResourceLifecycle, ServerStartupCancelledError } from './server-resource-lifecycle.js';
import { closeHttpServerBeforeDeadline, settleBeforeDeadline } from './shutdown-deadline.js';
import { beginPassiveStreamRetirement, isVmMigrationMaintenanceActive } from './vm-migration-maintenance.js';
import { assertVmMigrationTargetMayServe } from './vm-migration-target-gate.js';
import { initializeWebAppActionWebSockets, type WebAppActionWebSocketRuntime } from './web-app-action-websocket.js';

const PORT = parseInt(process.env.PORT ?? '3100', 10);
const apiRuntimeProfile = getApiRuntimeProfile();
const maintenanceOnly = isMaintenanceOnlyApiProfile(apiRuntimeProfile);
const servesWebApps = !maintenanceOnly && apiRuntimeProfile !== 'evaluation';
const metrics = configureStudioMetrics(apiRuntimeProfile);
const executionRuntime = new HostedExecutionRuntime(apiRuntimeProfile, () => {
  const admission = getPublishedExecutionAdmission().getSnapshot();
  return getHostedPublishedExecutionCapacity(apiRuntimeProfile, admission);
});
installHostedExecutionRuntime(executionRuntime);
let webAppActionWebSockets: WebAppActionWebSocketRuntime | null = null;
let executionPolicy: ReturnType<typeof bindPublishedExecutionSettings> | undefined;
const runtimeHealthChecks: RuntimeHealthCheck[] = [
  {
    name: 'app-settings',
    failureCode: 'app_settings_unavailable',
    check: checkAppSettingsRepositoriesHealth,
  },
  {
    name: 'workflow-storage',
    failureCode: 'workflow_storage_unavailable',
    check: checkWorkflowStorageHealth,
  },
  {
    name: 'runtime-libraries',
    failureCode: 'runtime_libraries_unavailable',
    check: checkRuntimeLibrariesHealth,
  },
];

// The private maintenance worker holds the disk lock on descriptor 3. It
// must never launch the hosted execution pool or accept user runs.
if (!maintenanceOnly) {
  runtimeHealthChecks.push({
    name: 'execution-workers',
    failureCode: 'execution_workers_unavailable',
    async check() {
      executionRuntime.checkHealth();
    },
  });
}
if (servesWebApps) {
  runtimeHealthChecks.push({
    name: 'web-app-actions',
    failureCode: 'web_app_gateway_unavailable',
    async check(context) {
      if (!webAppActionWebSockets) {
        throw new Error('Web-app action gateway is not initialized.');
      }
      await webAppActionWebSockets.checkHealth(context);
    },
  });
}

const runtimeHealth = new RuntimeHealthController(
  apiRuntimeProfile,
  runtimeHealthChecks,
  getRuntimeHealthOptionsFromEnv(),
);
const requestWork = new AcceptedWork();
const retirement =
  process.env.RIVET_ROLLING_RETIREMENT_PROTOCOL === '1'
    ? new ProcessRetirement(
        process.env.RIVET_PROCESS_INCARNATION ?? '',
        () => {
          if (shuttingDown || resources.phase !== 'ready') throw new Error('This process cannot retire safely.');
          requestWork.beginDrain();
          getPublicEndpointLookups().beginDrain();
          beginPassiveStreamRetirement();
          beginWorkflowStorageRetirement();
          runtimeHealth.beginDrain();
          beginLatestWorkflowRemoteDebuggerDrain();
          resources.beginDrain();
        },
        async () => {
          // A disconnected HTTP response is not a completed save/upload/stream handler.
          await requestWork.drain();
          await Promise.all([
            drainScheduledRunsAcceptedWork(),
            drainRuntimeLibrariesAcceptedWork(),
            projectBundleJobs.drainAcceptedWork(),
            waitForActiveRuns(getActiveHttpExecutionCount, Infinity),
            waitForActiveRuns(() => webAppActionWebSockets?.getActiveRunCount() ?? 0, Infinity),
          ]);
          // Stop background producers and flush recordings only after accepted runs finish.
          await webAppActionWebSockets?.drainAcceptedWork();
          await drainWorkflowEventAcceptedWork();
          await drainWorkflowStorageAcceptedWork();
        },
        () => retirementConnections.closeIdleConnections(),
        1,
      )
    : undefined;
const app = createApiApp(apiRuntimeProfile, {
  executionRuntime,
  health: runtimeHealth,
  metrics,
  requestWork,
  ...(retirement
    ? {
        retirement: {
          owner: retirement,
          token: process.env.RIVET_ROLLING_RETIREMENT_TOKEN ?? '',
          readAdmission: () => executionPolicy?.snapshot(),
        },
      }
    : {}),
});
const server = createServer((req, res) => {
  // Withdrawal keeps admission open while routing converges, but does not leave
  // keep-alive connections pinned to an owner that is about to fence admission.
  retirementConnections.observeResponse(res);
  app(req, res);
});
const retirementConnections = createRetirementHttpConnections(server, () => retirement?.isWithdrawing === true);
const ownerRouting = maintenanceOnly ? undefined : readOwnerRoutingConfig();
const disposeOwnerRouting =
  ownerRouting && isControlPlaneApiProfile(apiRuntimeProfile)
    ? installExecutorOwnerRouting(server, ownerRouting)
    : undefined;
// This is the time allowed to receive the complete HTTP request, including a
// JSON body. It does not limit graph execution after the body has arrived.
// Keep it below the normal proxy request timeout so a slow client cannot keep
// an admitted parser reservation indefinitely.
server.requestTimeout = 120_000;

if (!maintenanceOnly && isControlPlaneApiProfile(apiRuntimeProfile) && !isReleaseMaintenanceActive()) {
  initializeLatestWorkflowRemoteDebugger(server);
}
if (isReleaseMaintenanceActive()) server.on('upgrade', (_request, socket) => socket.destroy());

let shuttingDown = false;
let startupPromise: Promise<void> | null = null;
function assertStartupActive(): void {
  resources.assertStartupActive();
}

function readShutdownGraceMs(): number {
  const seconds = Number(process.env.RIVET_SHUTDOWN_GRACE_SECONDS);
  if (!Number.isFinite(seconds) || seconds < 1) return 120_000;
  return Math.min(Math.floor(seconds * 1_000), 3_600_000);
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForActiveRuns(getActiveRunCount: () => number, deadline: number): Promise<boolean> {
  while (getActiveRunCount() > 0) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) return false;
    await wait(Math.min(250, remainingMs));
  }
  return true;
}

async function waitForActiveWebAppRuns(deadline: number): Promise<boolean> {
  return waitForActiveRuns(() => webAppActionWebSockets?.getActiveRunCount() ?? 0, deadline);
}

async function waitForActiveHttpExecutions(deadline: number): Promise<boolean> {
  return waitForActiveRuns(getActiveHttpExecutionCount, deadline);
}

const resources = new ServerResourceLifecycle([
  { name: 'workflow-events', beginDrain: drainWorkflowEvents, dispose: disposeWorkflowEvents },
  { name: 'resource-monitoring', beginDrain: stopResourceMonitoring, dispose: stopResourceMonitoring },
  {
    name: 'hosted-execution',
    beginDrain: () => executionRuntime.beginDrain(),
    dispose: () => executionRuntime.close(),
  },
  {
    name: 'scheduled-runs',
    beginDrain: beginScheduledRunsDrain,
    dispose: () => stopScheduledRuns(0).then(() => undefined),
  },
  { name: 'recording-input-extractor', dispose: disposeWorkflowRecordingInputExtractor },
  {
    name: 'web-app-actions',
    beginDrain: () => webAppActionWebSockets?.drain(),
    async dispose(interrupt) {
      await webAppActionWebSockets?.dispose({ interrupt });
      webAppActionWebSockets = null;
    },
  },
  { name: 'latest-debugger', dispose: disposeLatestWorkflowRemoteDebugger },
  { name: 'bundle-exports', dispose: () => projectBundleJobs.dispose() },
  { name: 'workflow-storage', dispose: disposeWorkflowStorage },
  { name: 'runtime-libraries', beginDrain: beginRuntimeLibrariesDrain, dispose: disposeRuntimeLibrariesBackend },
  {
    name: 'execution-policy',
    dispose() {
      executionPolicy?.dispose();
      executionPolicy = undefined;
    },
  },
  { name: 'app-settings', dispose: disposeAppSettingsRepositories },
  {
    name: 'managed-runtime-sync',
    async dispose() {
      await (
        globalThis as typeof globalThis & { __rivetDisposeManagedRuntimeLibraries?: () => Promise<void> }
      ).__rivetDisposeManagedRuntimeLibraries?.();
    },
  },
]);

async function disposeResources(interrupt: boolean): Promise<void> {
  try {
    await resources.dispose(interrupt);
  } catch (error) {
    console.error('[rivet-api] Resource disposal incomplete; ownership retained:', error);
    process.exitCode = 1;
  } finally {
    disposeOwnerRouting?.();
  }
}

async function listenHttpServer(): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = (): void => {
      server.off('error', onError);
      resolve();
    };

    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(PORT);
  });
}

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;

  shuttingDown = true;
  requestWork.beginDrain();
  getPublicEndpointLookups().beginDrain();
  // Retirement has already settled editor owners; idle relays must not hold HTTP close open.
  if (retirement?.snapshot().state === 'drained') disposeOwnerRouting?.();
  runtimeHealth.beginDrain();
  beginActiveHttpExecutionDrain();
  if (isPublishedExecutionApiProfile(apiRuntimeProfile)) {
    getPublishedExecutionAdmission().beginDrain();
  }
  try {
    resources.beginDrain();
  } catch (error) {
    console.error('[rivet-api] Resource admission fencing failed; cleanup will retry the fence.', error);
    process.exitCode = 1;
  }
  const shutdownGraceMs = readShutdownGraceMs();
  const deadline = Date.now() + shutdownGraceMs;
  const scheduledDrain = stopScheduledRuns(shutdownGraceMs);
  const runtimeLibraryDrain = settleBeforeDeadline(drainRuntimeLibrariesAcceptedWork(), deadline).catch((error) => {
    console.error('[runtime-libraries] Graceful drain could not be confirmed:', error);
    process.exitCode = 1;
  });
  console.log(`[rivet-api] Received ${signal}; draining for up to ${shutdownGraceMs}ms...`);

  if (startupPromise && !server.listening) {
    await settleBeforeDeadline(
      startupPromise.catch(() => undefined),
      deadline,
    );
  }

  const [httpClosed, webAppRunsCompleted, httpRunsCompleted] = await Promise.all([
    closeHttpServerBeforeDeadline(server, requestWork, deadline),
    waitForActiveWebAppRuns(deadline),
    waitForActiveHttpExecutions(deadline),
    scheduledDrain,
    runtimeLibraryDrain,
  ]);

  if (!webAppRunsCompleted) {
    const interruptedWebAppRuns = webAppActionWebSockets?.getActiveRunCount() ?? 0;
    console.warn(
      `[web-app-actions] ${interruptedWebAppRuns} active run(s) exceeded the shutdown grace period and will be interrupted.`,
    );
    metrics.recordPublishedExecutionInterruptions('web_app_action', interruptedWebAppRuns);
  }
  if (!httpRunsCompleted) {
    const activeHttpRuns = getActiveHttpExecutionCount();
    const aborted = abortActiveHttpExecutions();
    metrics.recordPublishedExecutionInterruptions('workflow_endpoint', aborted);
    console.warn(
      `[workflow-executions] ${activeHttpRuns} active HTTP graph run(s) exceeded the shutdown grace period; aborting ${aborted}.`,
    );
    const finalized = await waitForActiveHttpExecutions(Date.now() + 5_000);
    if (!finalized) {
      console.warn(
        `[workflow-executions] ${getActiveHttpExecutionCount()} HTTP graph run(s) did not settle after shutdown abort.`,
      );
    }
  }

  if (!httpClosed) {
    console.warn('[rivet-api] HTTP connections exceeded the shutdown grace period; forcing them closed.');
    server.closeAllConnections?.();
    server.closeIdleConnections?.();
  }

  await disposeResources(!webAppRunsCompleted);
  runtimeHealth.stop();
  process.exitCode ??= 0;
}

process.once('SIGINT', () => {
  void shutdown('SIGINT');
});

process.once('SIGTERM', () => {
  void shutdown('SIGTERM');
});

async function checkServingCatalog(config: PoolConfig) {
  const pool = createPostgresPool(config);
  try {
    await initializeDeploymentIdentity(pool);
    await assertVmMigrationTargetMayServe(pool);
  } finally {
    await pool.end();
  }
}

async function startServer(): Promise<void> {
  try {
    assertHousekeepingWorkerOwnership();
    await resources.initialize(async () => {
      if (!isPostgresAppSettingsBackendEnabled())
        throw new Error('Rivet Server requires PostgreSQL app settings. Local file and SQLite storage are retired.');
      for (const name of ['RIVET_WORKFLOW_STORAGE_BACKEND', 'RIVET_DEPLOYMENT_STORAGE_MODE']) {
        const value = process.env[name]?.trim();
        if (value && value !== 'managed')
          throw new Error(
            name +
              ' selects retired local storage. Configure PostgreSQL and object storage before starting; existing data was not changed.',
          );
      }
      // A paused migration survives a process restart. Disable source recording
      // retention before storage initialization can run its startup cleanup.
      const vmMigrationPaused = isVmMigrationMaintenanceActive();
      if (isPublishedExecutionApiProfile(apiRuntimeProfile)) {
        getPublishedExecutionAdmission();
      }
      // PostgreSQL settings initialization seeds missing rows. An incomplete
      // migration target must fail before that first potential target write.
      const bootstrapDb = getPostgresAppSettingsPoolConfigFromEnv();
      await checkServingCatalog(bootstrapDb);
      await initializeAppSettingsRepositories();
      if (isPublishedExecutionApiProfile(apiRuntimeProfile)) {
        executionPolicy = bindPublishedExecutionSettings(getPublishedExecutionAdmission(), process.env, (value) => {
          void executionRuntime.setPublishedLimit(value).catch(() => {
            console.error('[hosted-execution] Published capacity could not be prepared; readiness remains fenced.');
          });
        });
      }
      assertStartupActive();
      if (isManagedWorkflowStorageEnabled()) {
        // The saved storage row can point at a different catalog than the bootstrap settings.
        const workflowDb = getManagedDbPoolConfig(getManagedWorkflowStorageConfig());
        if (workflowDb.connectionString !== bootstrapDb.connectionString) await checkServingCatalog(workflowDb);
      }
      assertApiRuntimeProfileStartupPreconditions(apiRuntimeProfile);
      let startManagedRuntimeLibraries: (() => Promise<void>) | undefined;
      if (process.env.RIVET_DEPLOYMENT_TOPOLOGY === 'replicated') {
        const storageSettings = readDeploymentStorageRuntimeSettingsSync();
        const mismatchedFields =
          process.env.RIVET_DEPLOYMENT_STORAGE_BUCKET || process.env.RIVET_DEPLOYMENT_STORAGE_URL
            ? getDeploymentStorageBootstrapDrift(storageSettings)
            : [];
        if (mismatchedFields.length > 0) {
          console.warn(
            `[deployment-storage] Helm bootstrap differs from the authoritative PostgreSQL settings row (${mismatchedFields.join(', ')}). The row remains authoritative; reconcile configuration before rollout.`,
          );
        }
        const bootstrap = globalThis as typeof globalThis & {
          __rivetApplyNodeExecutorProxySettings?: (settings: unknown) => Promise<void>;
          __rivetStartManagedRuntimeLibraries?: (settings: unknown) => Promise<void>;
        };
        const start = bootstrap.__rivetStartManagedRuntimeLibraries;
        if (!bootstrap.__rivetApplyNodeExecutorProxySettings || !start) {
          throw new Error('Managed runtime configuration bootstrap is not installed.');
        }
        await bootstrap.__rivetApplyNodeExecutorProxySettings(nodeExecutorProxySettingsRepository.readSync().value);
        startManagedRuntimeLibraries = () => start(storageSettings);
      }
      // On first install the workflow store creates the shared S3 bucket. The
      // bootstrap runtime-library sync only checks for that bucket, so it must
      // not start first on a fresh managed deployment.
      await initializeWorkflowStorage();
      assertStartupActive();
      await startManagedRuntimeLibraries?.();
      // Reconciliation can rewrite the source manifest or migrate a legacy
      // release layout. Keep the frozen runtime-library tree untouched too.
      if (!vmMigrationPaused) await reconcileRuntimeLibraries();
      assertStartupActive();
      if (!maintenanceOnly) await executionRuntime.prepare();
      assertStartupActive();
      if (servesWebApps) {
        webAppActionWebSockets = await initializeWebAppActionWebSockets(server, executionRuntime);
      }
      assertStartupActive();
      await runtimeHealth.start();
      assertStartupActive();
      await listenHttpServer();
      assertStartupActive();
      // Existing schedules may be due immediately. Do not start their execution
      // until runtime-library reconciliation and the rest of startup have finished.
      if (getScheduledRunScope(apiRuntimeProfile) && !isReleaseMaintenanceActive()) await initializeScheduledRuns();
      assertStartupActive();
      if (getHostedEvaluationsCoordinatorConfig().workerEnabled) {
        const coordinator = await getHostedEvaluationCoordinator();
        assertStartupActive();
        coordinator?.start();
      }
      assertStartupActive();
    });
    void startResourceMonitoring(apiRuntimeProfile);
  } catch (error) {
    if (error instanceof ServerStartupCancelledError) {
      await disposeResources(true);
      return;
    }
    console.error('[rivet-api] Startup reconciliation failed:', error);
    runtimeHealth.stop();
    await disposeResources(true);
    process.exitCode = 1;
    return;
  }

  console.log(`[rivet-api] Listening on port ${PORT}`);
  console.log(`[rivet-api] Runtime profile: ${apiRuntimeProfile}`);
  console.log(`[rivet-api] Workspace root: ${process.env.RIVET_WORKSPACE_ROOT ?? '/workspace'}`);
  console.log(`[rivet-api] App data root: ${process.env.RIVET_APP_DATA_ROOT ?? '/data/rivet-app'}`);
  console.log(`[rivet-api] Runtime libraries root: ${process.env.RIVET_RUNTIME_LIBRARIES_ROOT ?? '(not set)'}`);
}

startupPromise = startServer();
