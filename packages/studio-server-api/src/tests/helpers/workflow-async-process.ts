import { fork } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Pool } from 'pg';
import { migrateManagedWorkflowSchema } from '../../routes/workflows/managed/schema-migrations.js';
import { startManagedHistoryStorage } from './managed-history-storage.js';
import { runtimeTestEntry } from './runtime-test-entry.js';

type AsyncWorkflowOptions = {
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
  persistedMetadata(): Promise<Record<string, any>[]>;
  close(): Promise<void>;
};
export async function startAsyncWorkflowProcess(options: AsyncWorkflowOptions = {}) {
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
  const owned = options.storage ? undefined : await startManagedHistoryStorage();
  const storage = options.storage ?? {
    storageMode: 'managed',
    databaseMode: 'managed',
    databaseSslMode: 'disable',
    databaseConnectionString: owned!.databaseUrl,
    storageUrl: owned!.objectStorageUrl + '/async-fixture',
    objectStorageBucket: 'async-fixture',
    objectStorageEndpoint: owned!.objectStorageUrl,
    objectStorageRegion: 'us-east-1',
    objectStoragePrefix: 'workflows/',
    objectStorageForcePathStyle: true,
    storageAccessKeyId: 'rivet-history',
    storageAccessKey: 'local-verification-only',
  };
  let closing: Promise<void> | undefined;
  const closeStorage = () => (closing ??= owned?.close() ?? Promise.resolve());
  try {
    if (owned) {
      const pool = new Pool({ connectionString: owned.databaseUrl, connectionTimeoutMillis: 1000 });
      try {
        await migrateManagedWorkflowSchema(pool);
      } finally {
        await pool.end();
      }
    }
    return await startOwnedProcess(root, { ...options, storage }, false, closeStorage);
  } catch (error) {
    await closeStorage();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
    throw error;
  }
}

/** Restart only a root created by this harness; never accept arbitrary host paths. */
async function startOwnedProcess(
  root: string,
  options: AsyncWorkflowOptions,
  resume: boolean,
  closeStorage: () => Promise<void>,
): Promise<AsyncWorkflowProcess> {
  const entry = runtimeTestEntry(
    'tests/helpers/workflow-async-server.mjs',
    import.meta.url.endsWith('.js') ? 'prebuilt' : undefined,
  );
  const compiled = entry.length === 1;
  const maxActiveRuns = options.maxActiveRuns ?? 4;
  const reservation = net.createServer();
  await new Promise<void>((resolve) => reservation.listen(0, '127.0.0.1', resolve));
  const port = (reservation.address() as net.AddressInfo).port;
  await new Promise<void>((resolve) => reservation.close(() => resolve()));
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
          RIVET_LEGACY_RESTORE_INSTALLATION: 'fixture/async',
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
  const child = fork(entry.at(-1)!, [], {
    env,
    execArgv: entry.slice(0, -1),
    silent: true,
  });
  let logs = '';
  child.stdout!.on('data', (chunk) => {
    logs += chunk;
  });
  child.stderr!.on('data', (chunk) => {
    logs += chunk;
  });
  const exited = new Promise<number | null>((resolve) => child.once('exit', resolve));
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
  const command = async <T = unknown>(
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
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      await command('shutdown').catch(() => undefined);
      const timeout = setTimeout(() => child.kill('SIGKILL'), 10_000);
      try {
        await exited;
      } finally {
        clearTimeout(timeout);
      }
    }
  };
  try {
    const info = await new Promise<{ baseUrl: string; projectId: string; projectPath: string; pid: number }>(
      (resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error(`API startup timeout\n${logs}`)), 45_000);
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
      },
    );
    return {
      ...info,
      root,
      command,
      exited,
      async restart() {
        await stop();
        return startOwnedProcess(root, options, true, closeStorage);
      },
      get logs() {
        return logs;
      },
      async persistedMetadata() {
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
      async close() {
        try {
          await stop();
        } finally {
          try {
            await closeStorage();
          } finally {
            await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
          }
        }
      },
    };
  } catch (error) {
    child.kill('SIGKILL');
    await exited;
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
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
