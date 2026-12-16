import { fork } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Pool } from 'pg';
import { migrateManagedWorkflowSchema } from '../../routes/workflows/managed/schema-migrations.js';
import { managedHistorySettings, startManagedHistoryStorage } from './managed-history-storage.js';
import { runtimeTestEntry, runtimeTestRepo } from './runtime-test-entry.js';

const { throwFixtureErrors, onceFixtureCleanup } = await import(
  pathToFileURL(path.join(runtimeTestRepo, 'scripts/ci/local-fixture-diagnostics.mjs')).href
);

type AsyncWorkflowOptions = {
  signal?: AbortSignal;
  apiProfile?: 'combined' | 'control' | 'execution';
  admissionMode?: 'enforce' | 'disabled';
  hostedEvaluations?: boolean;
  endpointBearerAuth?: boolean;
  benchmarkHelper?: string;
  liveExecutionPolicy?: boolean;
  resourceMonitoring?: boolean;
  maxActiveRuns?: number;
  httpEchoUrl?: string;
  recordingDurability?: boolean;
  holdRecordingWork?: boolean;
  endpointName?: string;
  projectName?: string;
  graceSeconds?: number;
  storage?: Record<string, unknown>;
  failure?: 'foreground' | 'serialization';
  requireUiAuth?: boolean;
  appSettingsEncryptionKey?: string;
  costProviderUrl?: string;
  projectPayloadBytes?: number;
  workflowMaintenance?: boolean;
};
type AsyncWorkflowProcess = {
  baseUrl: string;
  pid: number;
  projectId: string;
  projectPath: string;
  root: string;
  command<T = unknown>(
    name: string,
    input?: { batches?: { round: number; count: number }[] },
    timeoutMs?: number,
  ): Promise<T>;
  exited: Promise<number | null>;
  logs: string;
  restart(): Promise<AsyncWorkflowProcess>;
  seedRecordingHistory(): Promise<void>;
  persistedMetadata(): Promise<Record<string, any>[]>;
  close(): Promise<void>;
};
export async function startAsyncWorkflowProcess(
  options: AsyncWorkflowOptions = {},
  hooks: {
    startStorage?: typeof startManagedHistoryStorage;
    onRoot?: (root: string) => void;
    spawn?: typeof fork;
  } = {},
) {
  options.signal?.throwIfAborted();
  const maxActiveRuns = options.maxActiveRuns ?? 4;
  if (!Number.isInteger(maxActiveRuns) || maxActiveRuns < 1 || maxActiveRuns > 32)
    throw Error('Invalid fixture concurrency');
  const projectBytes = options.projectPayloadBytes ?? 0;
  if (!Number.isInteger(projectBytes) || projectBytes < 0 || projectBytes > 1024 * 1024)
    throw Error('Invalid fixture project size');
  if (options.httpEchoUrl) {
    const target = new URL(options.httpEchoUrl);
    if (target.protocol !== 'http:' || target.hostname !== '127.0.0.1') throw Error('The echo fixture must be local');
  }
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-async-acceptance-'));
  let owned: Awaited<ReturnType<typeof startManagedHistoryStorage>> | undefined;
  const processState = { settled: true, released: false };
  const removeResources = onceFixtureCleanup(async () => {
    const secondary: unknown[] = [];
    try {
      await owned?.close();
    } catch (error) {
      secondary.push(error);
    }
    try {
      await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch (error) {
      secondary.push(error);
    }
    throwFixtureErrors(undefined, secondary, 'Async fixture resource cleanup failed');
  });
  const releaseResources = () => {
    if (!processState.settled)
      return Promise.reject(Error('Async fixture process exit is unconfirmed; retaining its storage and root'));
    processState.released = true;
    return removeResources();
  };
  try {
    options.signal?.throwIfAborted();
    hooks.onRoot?.(root);
    options.signal?.throwIfAborted();
    owned = options.storage
      ? undefined
      : await (hooks.startStorage ?? startManagedHistoryStorage)({ signal: options.signal });
    options.signal?.throwIfAborted();
    // A file can reuse its disposable MinIO process across isolated API instances.
    const storage = options.storage ?? managedHistorySettings(owned!, `async-fixture-${crypto.randomUUID()}`);
    if (owned) {
      const pool = new Pool({ connectionString: owned.databaseUrl, connectionTimeoutMillis: 1000 });
      let migrationFailure: unknown;
      try {
        options.signal?.throwIfAborted();
        await migrateManagedWorkflowSchema(pool);
        options.signal?.throwIfAborted();
      } catch (error) {
        migrationFailure = error;
      } finally {
        const secondary: unknown[] = [];
        try {
          await pool.end();
        } catch (error) {
          secondary.push(error);
        }
        throwFixtureErrors(migrationFailure, secondary, 'Async fixture schema initialization failed');
      }
    }
    options.signal?.throwIfAborted();
    return await startOwnedProcess(
      root,
      { ...options, storage, ownsStorage: Boolean(owned) },
      false,
      processState,
      releaseResources,
      hooks.spawn,
    );
  } catch (error) {
    const secondary: unknown[] = [];
    if (processState.settled) {
      try {
        await releaseResources();
      } catch (cleanupError) {
        secondary.push(cleanupError);
      }
    }
    throwFixtureErrors(error, secondary, 'Async workflow fixture startup failed');
    throw error;
  }
}

/** Restart only a root created by this harness; never accept arbitrary host paths. */
async function startOwnedProcess(
  root: string,
  options: AsyncWorkflowOptions & { ownsStorage: boolean },
  resume: boolean,
  processState: { settled: boolean; released: boolean },
  releaseResources: () => Promise<void>,
  spawn: typeof fork = fork,
): Promise<AsyncWorkflowProcess> {
  options.signal?.throwIfAborted();
  if (!processState.settled || processState.released) throw Error('Async fixture root is already in use or released');
  const entry = runtimeTestEntry(
    'tests/helpers/workflow-async-server.mjs',
    import.meta.url.endsWith('.js') ? 'prebuilt' : undefined,
  );
  const compiled = entry.length === 1;
  const maxActiveRuns = options.maxActiveRuns ?? 4;
  const reservation = net.createServer();
  await new Promise<void>((resolve, reject) => {
    reservation.once('error', reject);
    reservation.listen(0, '127.0.0.1', resolve);
  });
  const port = (reservation.address() as net.AddressInfo).port;
  await new Promise<void>((resolve) => reservation.close(() => resolve()));
  options.signal?.throwIfAborted();
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('RIVET_')));
  Object.assign(env, {
    PORT: String(port),
    DOTENV_CONFIG_PATH: path.join(root, 'absent.env'),
    RIVET_ASYNC_TEST_ROOT: root,
    ...(resume ? { RIVET_ASYNC_TEST_RESUME: '1' } : {}),
    RIVET_APP_DATA_ROOT: path.join(root, 'app'),
    RIVET_WORKSPACE_ROOT: root,
    RIVET_WORKFLOWS_ROOT: path.join(root, 'workflows'),
    RIVET_WORKFLOW_RECORDINGS_ROOT: path.join(root, 'recordings'),
    RIVET_RUNTIME_LIBRARIES_ROOT: path.join(root, 'libraries'),
    RIVET_PROJECT_BUNDLE_SCRATCH_ROOT: path.join(root, 'exports'),
    RIVET_KEY: 'async-fixture-key',
    RIVET_APP_SETTINGS_ENCRYPTION_KEY: options.appSettingsEncryptionKey ?? 'async-fixture-key',
    RIVET_REQUIRE_UI_GATE_KEY: options.requireUiAuth ? 'true' : 'false',
    RIVET_SERVER_UI_AUTH_MODE: options.requireUiAuth ? 'key' : 'none',
    RIVET_ENABLE_DEVELOPMENT_AUTH: 'false',
    RIVET_API_PROFILE: options.apiProfile ?? 'combined',
    ...(options.hostedEvaluations ? { RIVET_HOSTED_EVALUATIONS_ENABLED: 'true' } : {}),
    ...(options.endpointBearerAuth ? { RIVET_ASYNC_TEST_ENDPOINT_BEARER: '1' } : {}),
    ...(options.benchmarkHelper
      ? { RIVET_ASYNC_TEST_BENCHMARK: 'true', RIVET_ASYNC_TEST_BENCHMARK_HELPER: options.benchmarkHelper }
      : {}),
    RIVET_RECORDINGS_ENABLED: 'true',
    RIVET_RECORDING_DURABILITY_ENABLED: options.recordingDurability ? 'true' : 'false',
    ...(options.workflowMaintenance === false ? { RIVET_MANAGED_MAINTENANCE_ENABLED: 'false' } : {}),
    ...(options.holdRecordingWork ? { RIVET_ASYNC_TEST_HOLD_RECORDING_WORK: 'true' } : {}),
    RIVET_SHUTDOWN_GRACE_SECONDS: String(options.graceSeconds ?? 2),
    RIVET_PUBLISHED_EXECUTION_ADMISSION_MODE: options.admissionMode ?? 'enforce',
    RIVET_PUBLISHED_EXECUTION_MAX_ACTIVE_RUNS: String(maxActiveRuns),
    ...(options.liveExecutionPolicy || options.resourceMonitoring
      ? {
          RIVET_INSTALLATION_ID: 'fixture/async',
          RIVET_DEPLOYMENT_PUBLISHED_EXECUTION_DEFAULTS: JSON.stringify({
            mode: options.admissionMode ?? 'enforce',
            maxActiveRunsPerPod: maxActiveRuns,
          }),
        }
      : {}),
    ...(options.resourceMonitoring
      ? {
          RIVET_DEPLOYMENT_RESOURCE_MONITORING: JSON.stringify({
            enabled: true,
            containerized: false,
            name: 'fixture',
            reportUrl: `http://127.0.0.1:${port}/internal/resource-monitoring`,
          }),
        }
      : {}),
    ...(options.httpEchoUrl ? { RIVET_ASYNC_TEST_HTTP_ECHO_URL: options.httpEchoUrl } : {}),
    ...(options.storage ? { RIVET_ASYNC_TEST_STORAGE: JSON.stringify(options.storage) } : {}),
    ...(options.endpointName ? { RIVET_ASYNC_TEST_ENDPOINT_NAME: options.endpointName } : {}),
    ...(options.projectName ? { RIVET_ASYNC_TEST_PROJECT_NAME: options.projectName } : {}),
    ...(options.failure ? { RIVET_ASYNC_TEST_FAILURE: options.failure } : {}),
    ...(options.costProviderUrl ? { RIVET_ASYNC_TEST_COST_PROVIDER_URL: options.costProviderUrl } : {}),
    ...(options.projectPayloadBytes !== undefined
      ? { RIVET_ASYNC_TEST_PROJECT_BYTES: String(options.projectPayloadBytes) }
      : {}),
  });
  if (options.costProviderUrl) {
    const shim = new URL(
      compiled ? './cost-provider-shim.mjs' : './cost-provider-shim.mts',
      pathToFileURL(entry.at(-1)!),
    );
    env.NODE_OPTIONS = [env.NODE_OPTIONS, `--import=${shim.href}`].filter(Boolean).join(' ');
  }
  if (!processState.settled || processState.released) throw Error('Async fixture root is already in use or released');
  options.signal?.throwIfAborted();
  const child = spawn(entry.at(-1)!, [], {
    env,
    execArgv: entry.slice(0, -1),
    silent: true,
  });
  processState.settled = false;
  let logs = '';
  child.stdout!.on('data', (chunk) => {
    logs += chunk;
  });
  child.stderr!.on('data', (chunk) => {
    logs += chunk;
  });
  const exited = new Promise<number | null>((resolve) => {
    child.once('exit', (code) => {
      processState.settled = true;
      resolve(code);
    });
    // A failed spawn has no process to kill and need not emit exit.
    child.on('error', () => {
      if (!child.pid) {
        processState.settled = true;
        resolve(null);
      }
    });
  });
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  let nextId = 0;
  child.on('message', (message: { id: number; error?: string; result?: unknown }) => {
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    if (message.error) request.reject(new Error(message.error));
    else request.resolve(message.result);
  });
  child.once('exit', () => {
    for (const request of pending.values()) request.reject(new Error(`API exited\n${logs}`));
    pending.clear();
  });
  let retiring = false;
  const sendCommand = async <T = unknown>(
    name: string,
    input?: { batches?: { round: number; count: number }[] },
    timeoutMs = 10_000,
  ): Promise<T> => {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 300_000)
      throw new Error('Invalid fixture command deadline');
    const id = nextId++;
    return await new Promise<T>((resolve, reject) => {
      const timeout = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Timed out: ${name}\n${logs}`));
      }, timeoutMs);
      pending.set(id, {
        resolve(value) {
          clearTimeout(timeout);
          resolve(value as T);
        },
        reject(error) {
          clearTimeout(timeout);
          reject(error);
        },
      });
      const fail = (error: Error | null) => {
        if (error) {
          const request = pending.get(id);
          pending.delete(id);
          request?.reject(error);
        }
      };
      try {
        child.send({ id, command: name, ...input }, fail);
      } catch (error) {
        fail(error as Error);
      }
    });
  };
  const command = async <T = unknown>(
    name: string,
    input?: { batches?: { round: number; count: number }[] },
    timeoutMs?: number,
  ): Promise<T> => {
    options.signal?.throwIfAborted();
    if (retiring) throw Error('Async workflow fixture is closing');
    return sendCommand<T>(name, input, timeoutMs);
  };
  let exitObserved = false;
  void exited.then(() => {
    exitObserved = true;
  });
  const forceStop = async () => {
    if (exitObserved) return;
    let killError: unknown;
    try {
      child.kill('SIGKILL');
    } catch (error) {
      killError = error;
    }
    try {
      await withAsyncDeadline(exited, 'owned async fixture process exit after SIGKILL', 1000);
    } catch (error) {
      throwFixtureErrors(
        error,
        killError === undefined ? [] : [killError],
        'Async fixture process exit is unconfirmed',
      );
    }
  };
  const stop = onceFixtureCleanup(async () => {
    if (exitObserved) return;
    // An exit can race the acknowledgement. The observed exit, not an IPC
    // reply, is what permits removing this process's storage and root.
    await sendCommand('shutdown').catch(() => undefined);
    if (exitObserved) return;
    try {
      await withAsyncDeadline(exited, 'graceful async fixture process exit', 10000);
    } catch {
      await forceStop();
    }
  });
  const closeOnce = onceFixtureCleanup(async () => {
    try {
      await stop();
      await releaseResources();
    } finally {
      options.signal?.removeEventListener('abort', onAbort);
    }
  });
  const close = () => {
    retiring = true;
    return closeOnce();
  };
  let abortStartup: ((reason: unknown) => void) | undefined;
  const onAbort = () => {
    if (abortStartup) abortStartup(options.signal!.reason);
    else close().catch((error: unknown) => console.error('Async fixture cancellation cleanup failed:', error));
  };
  let restarting: Promise<AsyncWorkflowProcess> | undefined;
  try {
    const info = await new Promise<{ baseUrl: string; projectId: string; projectPath: string; pid: number }>(
      (resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error(`API startup timeout\n${logs}`)), 45_000);
        abortStartup = (reason) => {
          clearTimeout(timeout);
          reject(reason);
        };
        child.on(
          'message',
          (message: { ready?: { baseUrl: string; projectId: string; projectPath: string; pid: number } }) => {
            if (message.ready) {
              clearTimeout(timeout);
              resolve(message.ready);
            }
          },
        );
        child.once('error', (error) => {
          clearTimeout(timeout);
          reject(error);
        });
        child.once('exit', (exitCode, signalCode) => {
          clearTimeout(timeout);
          reject(Object.assign(new Error(`API exited during startup\n${logs}`), { exitCode, signalCode }));
        });
        options.signal?.addEventListener('abort', onAbort, { once: true });
        if (options.signal?.aborted) onAbort();
      },
    );
    abortStartup = undefined;
    options.signal?.throwIfAborted();
    return {
      ...info,
      root,
      command,
      exited,
      restart() {
        if (!restarting && retiring) return Promise.reject(Error('Async workflow fixture is closing'));
        retiring = true;
        return (restarting ??= (async () => {
          options.signal?.throwIfAborted();
          await stop();
          // The replacement gets the signal listener. The retired handle must
          // not try to dispose resources now owned by that replacement.
          options.signal?.removeEventListener('abort', onAbort);
          try {
            return await startOwnedProcess(root, options, true, processState, releaseResources, spawn);
          } catch (error) {
            const secondary: unknown[] = [];
            if (processState.settled) {
              try {
                await releaseResources();
              } catch (cleanupError) {
                secondary.push(cleanupError);
              }
            }
            throwFixtureErrors(error, secondary, 'Async fixture restart failed');
            throw error;
          }
        })());
      },
      get logs() {
        return logs;
      },
      /** Metadata only. A listing that tries to read the nonexistent artifacts must fail. */
      async seedRecordingHistory() {
        options.signal?.throwIfAborted();
        if (!options.ownsStorage || !options.projectName) {
          throw Error('Recording history requires a named project in a fixture-owned database');
        }
        if (retiring) throw Error('Async workflow fixture is closing');
        const pool = new Pool({
          connectionString: String(options.storage!.databaseConnectionString),
          connectionTimeoutMillis: 1000,
        });
        try {
          await pool.query(
            `INSERT INTO workflow_recordings(
               recording_id, workflow_id, source_project_name, source_project_relative_path,
               created_at, run_kind, status, duration_ms, endpoint_name_at_execution,
               execution_surface, recording_blob_key, replay_project_blob_key)
             SELECT 'history-' || i, $1, $2, $3, NOW() - i * INTERVAL '1 second',
               'published', 'succeeded', 1, 'history', 'workflow_endpoint', 'unused', 'unused'
             FROM generate_series(1, 10000) AS i`,
            [info.projectId, options.projectName, `${options.projectName}.rivet-project`],
          );
        } finally {
          await pool.end();
        }
      },
      async persistedMetadata() {
        options.signal?.throwIfAborted();
        if (retiring) throw Error('Async workflow fixture is closing');
        const pool = new Pool({
          connectionString: String(options.storage!.databaseConnectionString),
          connectionTimeoutMillis: 1000,
        });
        try {
          return (
            await pool.query('SELECT status FROM workflow_recordings WHERE endpoint_name_at_execution = $1', [
              options.endpointName ?? 'async-acceptance',
            ])
          ).rows;
        } finally {
          await pool.end();
        }
      },
      close,
    };
  } catch (error) {
    options.signal?.removeEventListener('abort', onAbort);
    const secondary: unknown[] = [];
    try {
      await forceStop();
    } catch (cleanupError) {
      secondary.push(cleanupError);
    }
    throwFixtureErrors(error, secondary, 'Async workflow process startup failed');
    throw error;
  }
}

export async function withAsyncDeadline<T>(promise: Promise<T>, label: string, milliseconds = 5_000): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => reject(new Error(`Timed out waiting for ${label}`)), milliseconds);
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}
