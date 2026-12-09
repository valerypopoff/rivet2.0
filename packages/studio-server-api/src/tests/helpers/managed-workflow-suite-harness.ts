import { CreateBucketCommand, S3Client } from '@aws-sdk/client-s3';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Pool } from 'pg';
import { PostgresAppSettingsBackend } from '../../app-settings/managed-settings-store.js';
import {
  configureAppSettingsBackendForTests,
  initializeAppSettingsRepositories,
} from '../../app-settings/settings-repository.js';
import type { DeploymentStorageRuntimeSettings } from '../../deployment-storage-settings.js';
import { migrateManagedWorkflowSchema } from '../../routes/workflows/managed/schema-migrations.js';
import { createReviewedBackendPublicationFixtures } from './reviewed-publication.js';
import { seedDeploymentStorageSettings } from './seed-deployment-storage.js';
import { createWorkflowTestRoots } from './workflow-fixtures.js';
import { runtimeTestRepo } from './runtime-test-entry.js';
import { waitForManagedStorage } from './managed-storage-readiness.js';

async function loadManagedSuiteRuntime() {
  const workflowStorageBackend = createReviewedBackendPublicationFixtures(
    await import('../../routes/workflows/storage-backend.js'),
  );
  const workflowExecution = await import('../../routes/workflows/execution.js');
  await import('../../routes/workflows/index.js');
  await import('../../routes/projects.js');
  const persistence = await import('../../routes/workflows/recording-persistence.js');
  const runtimeLibraries = await import('../../runtime-libraries/backend.js');
  const rivetNode = await import('@valerypopoff/rivet2-node');
  return { workflowStorageBackend, workflowExecution, persistence, runtimeLibraries, rivetNode };
}

type ApplicationRuntime = Awaited<ReturnType<typeof loadManagedSuiteRuntime>>;
export type ManagedFixtureRuntime = {
  workflowStorageBackend: Pick<
    ApplicationRuntime['workflowStorageBackend'],
    | 'initializeWorkflowStorage'
    | 'disposeWorkflowStorage'
    | 'createWorkflowProjectItemWithBackend'
    | 'publishWorkflowProjectItemWithBackend'
    | 'listWorkflowRecordingWorkflowsWithBackend'
    | 'listWorkflowRecordingRunsPageWithBackend'
    | 'readWorkflowRecordingArtifactWithBackend'
  >;
  workflowExecution: object;
  persistence: Pick<ApplicationRuntime['persistence'], 'flushWorkflowExecutionRecordingPersistence'>;
  runtimeLibraries: Pick<ApplicationRuntime['runtimeLibraries'], 'disposeRuntimeLibrariesBackend'>;
  rivetNode: object;
};
export type ManagedSuiteOptions<Runtime extends ManagedFixtureRuntime = ApplicationRuntime> = {
  signal?: AbortSignal;
  startStorage?: typeof import('./managed-history-storage.js').startManagedHistoryStorage;
  loadRuntime?: () => Promise<Runtime>;
  onRoots?: (roots: Awaited<ReturnType<typeof createWorkflowTestRoots>>) => void;
};

let activeSuiteOwner: symbol | undefined;

/** Real callers retain the complete runtime API; lifecycle tests may inject a smaller explicit runtime. */
export function createManagedWorkflowSuiteHarness(
  external?: DeploymentStorageRuntimeSettings,
  hooks?: ManagedSuiteOptions,
): ReturnType<typeof createOwnedManagedSuite<ApplicationRuntime>>;
export function createManagedWorkflowSuiteHarness<Runtime extends ManagedFixtureRuntime>(
  external: DeploymentStorageRuntimeSettings | undefined,
  hooks: ManagedSuiteOptions<Runtime> & { loadRuntime: () => Promise<Runtime> },
): ReturnType<typeof createOwnedManagedSuite<Runtime>>;
export function createManagedWorkflowSuiteHarness(
  external?: DeploymentStorageRuntimeSettings,
  hooks: ManagedSuiteOptions<ManagedFixtureRuntime> = {},
) {
  return createOwnedManagedSuite(external, hooks, hooks.loadRuntime ?? loadManagedSuiteRuntime);
}

/** A disposable fixture owner; never adopts existing deployment storage. */
async function createOwnedManagedSuite<Runtime extends ManagedFixtureRuntime>(
  external: DeploymentStorageRuntimeSettings | undefined,
  hooks: ManagedSuiteOptions<Runtime>,
  loadRuntime: () => Promise<Runtime>,
) {
  hooks.signal?.throwIfAborted();
  const { throwFixtureErrors, onceFixtureCleanup } = await import(
    pathToFileURL(path.join(runtimeTestRepo, 'scripts/ci/local-fixture-diagnostics.mjs')).href
  );
  hooks.signal?.throwIfAborted();
  if (
    external &&
    (new URL(external.databaseConnectionString).hostname !== 'pg' ||
      new URL(external.objectStorageEndpoint).hostname !== 'objectstore')
  )
    throw Error('Qualification storage must use its private pg/objectstore services.');
  if (activeSuiteOwner) throw Error('Managed workflow fixture already has an active owner');
  const owner = Symbol('managed-workflow-suite');
  activeSuiteOwner = owner;
  const cancellation = new AbortController();
  const assertOwner = () => {
    if (activeSuiteOwner !== owner) throw Error('Managed workflow fixture ownership changed');
  };
  const assertOpen = () => {
    cancellation.signal.throwIfAborted();
    assertOwner();
  };
  const timings: { setupMs?: number; runtimeLoadMs?: number; initializationMs?: number; cleanupMs?: number } = {};
  let roots: Awaited<ReturnType<typeof createWorkflowTestRoots>> | undefined;
  let previous: Record<string, string | undefined> | undefined;
  let runtime: Runtime | undefined;
  let owned: Awaited<ReturnType<typeof import('./managed-history-storage.js').startManagedHistoryStorage>> | undefined;
  let setupWork: Promise<void> | undefined;
  let work: Promise<void> | undefined;
  let initialization: Promise<void> | undefined;
  const requireRuntime = () => {
    if (!runtime) throw Error('Managed fixture runtime is not loaded');
    return runtime;
  };
  const restoreRoots = onceFixtureCleanup(async () => {
    assertOwner();
    if (previous)
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    if (roots) await fs.rm(roots.tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  async function initialize() {
    assertOpen();
    const { workflowStorageBackend } = requireRuntime();
    if (initialization) return initialization;
    const started = performance.now();
    work = Promise.resolve().then(async () => {
      if (!external) {
        const start = hooks.startStorage ?? (await import('./managed-history-storage.js')).startManagedHistoryStorage;
        assertOpen();
        owned = await start({ signal: cancellation.signal });
      }
      assertOpen();
      const settings =
        external ??
        ({
          storageMode: 'managed',
          databaseMode: 'managed',
          databaseSslMode: 'disable',
          databaseConnectionString: owned!.databaseUrl,
          storageUrl: owned!.objectStorageUrl + '/rivet-fixture',
          objectStorageBucket: 'rivet-fixture',
          objectStorageEndpoint: owned!.objectStorageUrl,
          objectStorageRegion: 'us-east-1',
          objectStoragePrefix: 'workflows/',
          objectStorageForcePathStyle: true,
          storageAccessKeyId: 'rivet-history',
          storageAccessKey: 'local-verification-only',
          artifactsHostPath: '',
          updatedAt: null,
          source: 'app-settings',
        } satisfies DeploymentStorageRuntimeSettings);
      await waitForManagedStorage({
        databaseUrl: settings.databaseConnectionString,
        objectStorageUrl: settings.objectStorageEndpoint,
        timeoutMs: 30000,
        signal: cancellation.signal,
      });
      assertOpen();
      const pool = new Pool({ connectionString: settings.databaseConnectionString, connectionTimeoutMillis: 1000 });
      let migrationFailure: unknown;
      try {
        // An externally supplied target must also be a new, empty qualification database.
        if (
          external &&
          (await pool.query("SELECT to_regclass('public.workflow_projects') AS existing")).rows[0].existing
        )
          throw new Error('Qualification storage already contains workflows; refusing to reuse it.');
        assertOpen();
        await migrateManagedWorkflowSchema(pool);
        assertOpen();
      } catch (error) {
        migrationFailure = error;
      } finally {
        const errors: unknown[] = [];
        try {
          await pool.end();
        } catch (error) {
          errors.push(error);
        }
        throwFixtureErrors(migrationFailure, errors, 'Fixture schema initialization failed');
      }
      assertOpen();
      const s3 = new S3Client({
        endpoint: settings.objectStorageEndpoint,
        region: settings.objectStorageRegion,
        forcePathStyle: true,
        credentials: { accessKeyId: settings.storageAccessKeyId, secretAccessKey: settings.storageAccessKey },
      });
      try {
        await s3.send(new CreateBucketCommand({ Bucket: settings.objectStorageBucket }), {
          abortSignal: cancellation.signal,
        });
        assertOpen();
      } finally {
        s3.destroy();
      }
      assertOpen();
      await configureAppSettingsBackendForTests(
        new PostgresAppSettingsBackend({
          poolConfig: { connectionString: settings.databaseConnectionString, connectionTimeoutMillis: 1000 },
          encryptionSecret: 'isolated-workflow-fixture',
        }),
      );
      assertOpen();
      await seedDeploymentStorageSettings(settings);
      assertOpen();
      await initializeAppSettingsRepositories();
      assertOpen();
      await workflowStorageBackend.initializeWorkflowStorage();
      assertOpen();
    });
    work = work.finally(() => {
      timings.initializationMs = performance.now() - started;
      if (!hooks.loadRuntime) console.log(JSON.stringify({ stage: 'managed-suite-initialization-timing', ...timings }));
    });
    initialization = work.catch(async (error) => {
      console.error('Managed suite initialization failed:', error);
      const errors: unknown[] = [];
      if (owned) {
        try {
          console.error(JSON.stringify({ stage: 'managed-suite-initialize', diagnostics: await owned.diagnose() }));
        } catch (diagnosticError) {
          errors.push(diagnosticError);
        }
      }
      try {
        await cleanupWorkflowSuite();
      } catch (cleanupError) {
        errors.push(cleanupError);
      }
      throwFixtureErrors(error, errors, 'Managed suite initialization failed');
      throw error;
    });
    return initialization;
  }
  const cleanupOnce = onceFixtureCleanup(async () => {
    const started = performance.now();
    const end = started + 60000;
    const expiry = new AbortController();
    const expire = () => expiry.abort(Error('Managed fixture cleanup deadline expired; settlement is unconfirmed'));
    const timer = setTimeout(expire, 60000);
    const failures: unknown[] = [];
    let confirmed = false;
    const bounded = async (cleanup: () => Promise<unknown>) => {
      const check = () => {
        if (performance.now() >= end) expire();
        expiry.signal.throwIfAborted();
      };
      check();
      let abort!: () => void;
      const stopped = new Promise<never>((_resolve, reject) => {
        abort = () => reject(expiry.signal.reason);
        expiry.signal.addEventListener('abort', abort, { once: true });
      });
      try {
        await Promise.race([
          Promise.resolve().then(() => {
            check();
            return cleanup();
          }),
          stopped,
        ]);
        check();
      } finally {
        expiry.signal.removeEventListener('abort', abort);
      }
    };
    try {
      // Join raw setup/work only. Their callers may themselves be waiting for cleanup.
      await bounded(() => setupWork?.catch(() => {}) ?? Promise.resolve());
      await bounded(() => work?.catch(() => {}) ?? Promise.resolve());
      if (runtime) {
        for (const cleanup of [
          () => requireRuntime().persistence.flushWorkflowExecutionRecordingPersistence(),
          () => requireRuntime().workflowStorageBackend.disposeWorkflowStorage(),
          () => requireRuntime().runtimeLibraries.disposeRuntimeLibrariesBackend(),
          () => configureAppSettingsBackendForTests(null),
        ]) {
          try {
            await bounded(cleanup);
          } catch (error) {
            failures.push(error);
            if (expiry.signal.aborted) break;
          }
        }
      }
      if (failures.length) throw new AggregateError(failures, 'Managed fixture writers did not settle.');
      for (const cleanup of [() => owned?.close({ deadline: end }) ?? Promise.resolve(), restoreRoots]) {
        try {
          await bounded(cleanup);
        } catch (error) {
          failures.push(error);
        }
      }
      if (failures.length) throw new AggregateError(failures, 'Managed workflow fixture cleanup failed.');
      assertOwner();
      activeSuiteOwner = undefined;
      confirmed = true;
    } finally {
      clearTimeout(timer);
      hooks.signal?.removeEventListener('abort', onAbort);
      timings.cleanupMs = performance.now() - started;
      if (!hooks.loadRuntime)
        console.log(JSON.stringify({ stage: 'managed-suite-cleanup-timing', confirmed, ...timings }));
    }
  });
  const cleanupWorkflowSuite = () => {
    cancellation.abort(Error('Managed workflow fixture is closing'));
    return cleanupOnce();
  };
  const onAbort = () => {
    cancellation.abort(hooks.signal!.reason);
    cleanupOnce().catch((error: unknown) => console.error('Managed suite cancellation cleanup failed:', error));
  };
  setupWork = Promise.resolve().then(async () => {
    const started = performance.now();
    try {
      assertOpen();
      roots = await createWorkflowTestRoots('rivet-managed-workflows-');
      const env = {
        RIVET_APP_DATA_ROOT: roots.appDataRoot,
        RIVET_WORKFLOWS_ROOT: roots.workflowsRoot,
        RIVET_RUNTIME_LIBRARIES_ROOT: roots.runtimeLibrariesRoot,
        RIVET_MANAGED_WORKFLOW_SCHEMA_MODE: 'verify',
        RIVET_MANAGED_MAINTENANCE_ENABLED: 'false',
      };
      previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
      hooks.onRoots?.(roots);
      assertOpen();
      Object.assign(process.env, env);
      const loading = performance.now();
      try {
        runtime = await loadRuntime();
      } finally {
        timings.runtimeLoadMs = performance.now() - loading;
      }
      assertOpen();
    } finally {
      timings.setupMs = performance.now() - started;
      if (!hooks.loadRuntime) console.log(JSON.stringify({ stage: 'managed-suite-setup', ...timings }));
    }
  });
  hooks.signal?.addEventListener('abort', onAbort, { once: true });
  if (hooks.signal?.aborted) onAbort();
  try {
    await setupWork;
    assertOpen();
    if (!roots) throw Error('Managed fixture roots are unavailable');
    const readyRoots = roots;
    const loaded = requireRuntime();
    const { workflowStorageBackend } = loaded;
    const runtimePersistence: Runtime['persistence'] = loaded.persistence;
    const exposed: Pick<Runtime, 'workflowStorageBackend' | 'workflowExecution' | 'rivetNode'> = {
      workflowStorageBackend: loaded.workflowStorageBackend,
      workflowExecution: loaded.workflowExecution,
      rivetNode: loaded.rivetNode,
    };
    return {
      ...readyRoots,
      ...exposed,
      timings,
      initialize,
      cleanupWorkflowSuite,
      workflowMutations: {
        createWorkflowProjectItem: workflowStorageBackend.createWorkflowProjectItemWithBackend,
        publishWorkflowProjectItem: workflowStorageBackend.publishWorkflowProjectItemWithBackend,
      },
      workflowRecordings: {
        ...runtimePersistence,
        listWorkflowRecordingWorkflows: (_root: string) =>
          workflowStorageBackend.listWorkflowRecordingWorkflowsWithBackend(),
        listWorkflowRecordingRunsPage: (
          _root: string,
          workflowId: string,
          page: number,
          pageSize: number,
          statusFilter: 'all' | 'failed' = 'all',
          inputFilter:
            | import('@valerypopoff/rivet-studio-server-shared/workflow-recording-types.js').WorkflowRecordingInputFilter
            | null = null,
          inputCursor = 0,
          signal?: AbortSignal,
          inputAfter?: string,
          includeSubgraphRuns = false,
        ) =>
          workflowStorageBackend.listWorkflowRecordingRunsPageWithBackend({
            workflowId,
            page,
            pageSize,
            statusFilter,
            inputFilter,
            inputCursor,
            signal,
            inputAfter,
            includeSubgraphRuns,
          }),
        readWorkflowRecordingArtifact: (
          _root: string,
          id: string,
          kind: 'recording' | 'replay-project' | 'replay-dataset',
        ) => workflowStorageBackend.readWorkflowRecordingArtifactWithBackend(id, kind),
      },
    };
  } catch (error) {
    const secondary: unknown[] = [];
    try {
      await cleanupWorkflowSuite();
    } catch (cleanupError) {
      secondary.push(cleanupError);
    }
    throwFixtureErrors(error, secondary, 'Managed suite construction failed');
    throw error;
  }
}
