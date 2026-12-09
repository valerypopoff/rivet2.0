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

/** A disposable PostgreSQL/MinIO installation for endpoint contract fixtures.
 * The optional target is reserved for the qualification driver's private Docker network.
 * Never accepts an existing deployment or resets an existing database. */
export async function createManagedWorkflowSuiteHarness(external?: DeploymentStorageRuntimeSettings) {
  const { throwFixtureErrors, onceFixtureCleanup } = await import(
    pathToFileURL(path.join(runtimeTestRepo, 'scripts/ci/local-fixture-diagnostics.mjs')).href
  );
  if (
    external &&
    (new URL(external.databaseConnectionString).hostname !== 'pg' ||
      new URL(external.objectStorageEndpoint).hostname !== 'objectstore')
  )
    throw new Error('Qualification storage must use its private pg/objectstore services.');
  const roots = await createWorkflowTestRoots('rivet-managed-workflows-');
  const env = {
    RIVET_APP_DATA_ROOT: roots.appDataRoot,
    RIVET_WORKFLOWS_ROOT: roots.workflowsRoot,
    RIVET_RUNTIME_LIBRARIES_ROOT: roots.runtimeLibrariesRoot,
    RIVET_MANAGED_WORKFLOW_SCHEMA_MODE: 'verify',
    RIVET_MANAGED_MAINTENANCE_ENABLED: 'false',
  };
  const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  let owned:
    | Awaited<ReturnType<(typeof import('./managed-history-storage.js'))['startManagedHistoryStorage']>>
    | undefined;
  const workflowStorageBackend = createReviewedBackendPublicationFixtures(
    await import('../../routes/workflows/storage-backend.js'),
  );
  const workflowExecution = await import('../../routes/workflows/execution.js');
  await import('../../routes/workflows/index.js');
  await import('../../routes/projects.js');
  const persistence = await import('../../routes/workflows/recording-persistence.js');
  const runtimeLibraries = await import('../../runtime-libraries/backend.js');
  const rivetNode = await import('@valerypopoff/rivet2-node');
  let initialization: Promise<void> | undefined;
  async function initialize() {
    return (initialization ??= (async () => {
      if (!external) owned = await (await import('./managed-history-storage.js')).startManagedHistoryStorage();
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
      });
      const pool = new Pool({ connectionString: settings.databaseConnectionString, connectionTimeoutMillis: 1000 });
      let migrationFailure: unknown;
      try {
        // An externally supplied target must also be a new, empty qualification database.
        if (
          external &&
          (await pool.query("SELECT to_regclass('public.workflow_projects') AS existing")).rows[0].existing
        )
          throw new Error('Qualification storage already contains workflows; refusing to reuse it.');
        await migrateManagedWorkflowSchema(pool);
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
      const s3 = new S3Client({
        endpoint: settings.objectStorageEndpoint,
        region: settings.objectStorageRegion,
        forcePathStyle: true,
        credentials: { accessKeyId: settings.storageAccessKeyId, secretAccessKey: settings.storageAccessKey },
      });
      try {
        await s3.send(new CreateBucketCommand({ Bucket: settings.objectStorageBucket }));
      } finally {
        s3.destroy();
      }
      await configureAppSettingsBackendForTests(
        new PostgresAppSettingsBackend({
          poolConfig: { connectionString: settings.databaseConnectionString, connectionTimeoutMillis: 1000 },
          encryptionSecret: 'isolated-workflow-fixture',
        }),
      );
      await seedDeploymentStorageSettings(settings);
      await initializeAppSettingsRepositories();
      await workflowStorageBackend.initializeWorkflowStorage();
    })().catch(async (error) => {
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
    }));
  }
  const cleanupWorkflowSuite = onceFixtureCleanup(async () => {
    const failures: unknown[] = [];
    const settle = async (cleanup: () => Promise<unknown>) => {
      try {
        await cleanup();
      } catch (error) {
        failures.push(error);
      }
    };
    try {
      await settle(() => persistence.flushWorkflowExecutionRecordingPersistence());
      await settle(() => workflowStorageBackend.disposeWorkflowStorage());
      await settle(() => runtimeLibraries.disposeRuntimeLibrariesBackend());
      await settle(() => configureAppSettingsBackendForTests(null));
    } finally {
      await settle(async () => owned?.close());
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await settle(() => fs.rm(roots.tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
    }
    if (failures.length) throw new AggregateError(failures, 'Managed workflow fixture cleanup failed.');
  });
  return {
    ...roots,
    initialize,
    cleanupWorkflowSuite,
    workflowStorageBackend,
    workflowExecution,
    rivetNode,
    workflowMutations: {
      createWorkflowProjectItem: workflowStorageBackend.createWorkflowProjectItemWithBackend,
      publishWorkflowProjectItem: workflowStorageBackend.publishWorkflowProjectItemWithBackend,
    },
    workflowRecordings: {
      ...persistence,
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
}
