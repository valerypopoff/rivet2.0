import { createPostgresPool } from '../managed-postgres-pool.js';
import { getScheduledRunScope } from '../ha-control-plane.js';
import { getServingHostedExecutionRuntime } from '../hosted-execution/serving-runtime.js';
import { getPublishedExecutionAdmission } from '../published-execution-admission.js';
import { getManagedDbPoolConfig } from '../routes/workflows/managed/db.js';
import { getManagedWorkflowStorageConfig } from '../routes/workflows/storage-config.js';
import { getApiRuntimeProfile } from '../runtime-profile.js';
import { settleBeforeDeadline } from '../shutdown-deadline.js';
import { createHttpError } from '../utils/httpError.js';
import { isVmMigrationMaintenanceActive } from '../vm-migration-maintenance.js';
import { beginScheduledActivity } from './activity.js';
import { runScheduledGraph } from './runner.js';
import type { ScheduledExecutionPermit } from './service.js';
import { ScheduledRunService } from './service.js';
import { ScheduledRunStore } from './store.js';

let service: ScheduledRunService | undefined;
let stopping = false;
let draining = false;
let initialization: Promise<void> | undefined;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let shutdown: Promise<void> | undefined;
function deferInitialization() {
  if (stopping || draining || retryTimer) return;
  retryTimer = setTimeout(() => {
    retryTimer = undefined;
    void initializeScheduledRuns().catch(() => {
      console.error('[scheduled-runs] Deferred initialization failed; scheduling remains unavailable.');
      deferInitialization();
    });
  }, 2000);
  retryTimer.unref();
}
export function assertScheduleWritesAllowed() {
  if (isVmMigrationMaintenanceActive())
    throw createHttpError(409, 'Scheduled runs are paused during storage migration.');
}
export function getScheduledRunService() {
  if (!service)
    throw createHttpError(503, 'Scheduled runs are unavailable while storage is paused or the server is starting.');
  return service;
}
export async function initializeScheduledRuns() {
  if (service || stopping || draining) return;
  if (initialization) return initialization;
  const release = beginScheduledActivity();
  initialization = initializeStore().finally(() => {
    release();
    initialization = undefined;
  });
  return initialization;
}
async function initializeStore() {
  const scope = getScheduledRunScope(getApiRuntimeProfile());
  if (!scope) return;
  const maxConcurrent = Number(process.env.RIVET_SCHEDULED_RUNS_MAX_CONCURRENT ?? '1');
  if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1 || maxConcurrent > 8)
    throw new Error('RIVET_SCHEDULED_RUNS_MAX_CONCURRENT must be 1–8.');
  // No DDL, installation binding or WAL opening on a frozen source. Resume can
  // happen in this process, so arm a small retry rather than requiring a browser.
  try {
    assertScheduleWritesAllowed();
  } catch {
    deferInitialization();
    return;
  }
  const pool = createPostgresPool({
    ...getManagedDbPoolConfig(getManagedWorkflowStorageConfig()),
    max: 2,
    connectionTimeoutMillis: 5000,
    statement_timeout: 10000,
  });
  try {
    await pool.query('SELECT id FROM rivet_schedules LIMIT 0');
    await pool.query('SELECT id FROM rivet_schedule_runs LIMIT 0');
    await pool.query('SELECT id,fingerprint,expires_at,resource_id,json FROM rivet_schedule_requests LIMIT 0');
    await pool.query('SELECT key,value FROM rivet_schedule_installation LIMIT 0');
  } catch (error) {
    await pool.end();
    throw error;
  }
  const store = ScheduledRunStore.postgres(pool);
  if (stopping) {
    await store.close();
    return;
  }
  try {
    assertScheduleWritesAllowed();
  } catch {
    await store.close();
    deferInitialization();
    return;
  }
  const executionRuntime = getServingHostedExecutionRuntime();
  let preferred: 'published' | 'latest' = 'published';
  const publishedPermit = () => {
    const admission = getPublishedExecutionAdmission();
    const snapshot = admission.getSnapshot();
    if (snapshot.draining || (snapshot.mode !== 'disabled' && snapshot.activeRuns >= snapshot.maxActiveRuns - 1))
      return undefined;
    const result = admission.acquire('scheduled-run');
    return result.kind === 'accepted' ? result.permit : undefined;
  };
  const acquireExecution = (): ScheduledExecutionPermit | undefined => {
    const choices =
      scope === 'all' ? ([preferred, preferred === 'published' ? 'latest' : 'published'] as const) : [scope];
    for (const choice of choices) {
      const published = choice === 'published' ? publishedPermit() : undefined;
      if (choice === 'published' && !published) continue;
      let execution;
      try {
        execution = executionRuntime!.tryReserveLease(choice === 'published' ? 'published' : 'control');
      } catch (error) {
        published?.release();
        throw error;
      }
      if (!execution) {
        published?.release();
        continue;
      }
      preferred = choice === 'published' ? 'latest' : 'published';
      return {
        scope: choice,
        execution,
        release() {
          execution.dispose();
          published?.release();
        },
      };
    }
    return undefined;
  };
  service = new ScheduledRunService(
    store,
    (job, owner, signal, execution) => runScheduledGraph(job, store, owner, signal, execution),
    () => {
      try {
        assertScheduleWritesAllowed();
        return true;
      } catch {
        return false;
      }
    },
    maxConcurrent,
    {
      scope,
      ...(executionRuntime
        ? { acquirePermit: acquireExecution }
        : scope === 'published'
          ? {
              acquirePermit: publishedPermit,
            }
          : {}),
    },
  );
  if (draining) service.beginDrain();
  else service.start();
}

export function beginScheduledRunsDrain(): void {
  draining = true;
  clearTimeout(retryTimer);
  retryTimer = undefined;
  service?.beginDrain();
}
export async function drainScheduledRunsAcceptedWork(): Promise<void> {
  beginScheduledRunsDrain();
  await initialization;
  await service?.drainAcceptedWork();
}
export function stopScheduledRuns(graceMs = 30_000): Promise<void> {
  return (shutdown ??= stopOnce(Date.now() + Math.max(0, graceMs)));
}
async function stopOnce(deadline: number) {
  stopping = true;
  clearTimeout(retryTimer);
  retryTimer = undefined;
  await settleBeforeDeadline(initialization?.catch(() => undefined) ?? Promise.resolve(), deadline);
  const old = service;
  service = undefined;
  if (old) await old.stop(Math.max(0, deadline - Date.now()));
}
