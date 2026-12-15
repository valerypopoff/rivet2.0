import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Pool } from 'pg';
import { expectWebSocketConnectionFailure } from './helpers/websocket-harness.js';
import { S3Client, CreateBucketCommand, DeleteBucketCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import { migrateManagedWorkflowSchema } from '../routes/workflows/managed/schema-migrations.js';
import { parseManagedArtifactDescriptor } from '../routes/workflows/managed/artifact-descriptor.js';
import { isManagedWorkflowArtifactObjectKey } from '../routes/workflows/managed/blob-store.js';
import { startAsyncWorkflowProcess } from './helpers/workflow-async-process.js';
import { listenTestServer } from './helpers/http-server-harness.js';
import { verifyProjectBundleDownload } from './helpers/project-bundle-download-contract.js';
import { verifyClassifierHealthContract } from './helpers/classifier-health-contract.js';
import { PostgresRivetLLMProfileHealthStore } from '../llm-profile-health/managed-store.js';
import { verifyManagedEvaluationHistoryCursorContract } from './helpers/evaluation-history-managed-contract.js';
import { verifyHostedEvaluationProjectionContract } from './helpers/hosted-evaluation-projection-contract.js';
import { verifyHostedEvaluationConcurrencyContract } from './helpers/hosted-evaluation-concurrency-contract.js';
import { verifyHostedEvaluationHttpContract } from './helpers/hosted-evaluation-http-contract.js';
import { verifyWebAppPhysicalOwnershipContract } from './helpers/web-app-physical-ownership-contract.js';
import { verifyWorkflowPublicationContract } from './helpers/workflow-publication-contract.js';
import { ManagedWorkflowBackend } from '../routes/workflows/managed/backend.js';
import { getManagedWorkflowStorageConfigFromSettings } from '../routes/workflows/storage-config.js';
import { deserializeProject, serializeProject } from '@valerypopoff/rivet2-node';
import { projectBundleFixture } from './helpers/project-bundle-fixture.js';
import { verifyExplicitBundleContract } from './helpers/explicit-bundle-contract.js';
import { verifyBundleMergeContract } from './helpers/bundle-merge-contract.js';
import { lockBundleTopology } from '../routes/workflows/managed/topology-lock.js';

// This command creates its own services. It never accepts a deployment URL.
const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8', timeout: 120_000 }).trim();
const owned: string[] = [];
let pool: Pool | undefined;
let s3: S3Client | undefined;
let api: Awaited<ReturnType<typeof startAsyncWorkflowProcess>> | undefined;
let secondApi: Awaited<ReturnType<typeof startAsyncWorkflowProcess>> | undefined;
const pending = new Map<string, http.ServerResponse>();
const tail = await listenTestServer(
  http.createServer((req, res) => {
    pending.set(req.url!, res);
  }),
);
try {
  const launch = (port: number, ...args: string[]) => {
    const id = docker('run', '-d', '--name', `rivet-async-${randomUUID()}`, '-p', `127.0.0.1::${port}`, ...args);
    owned.push(id);
    return Number(
      docker('inspect', '--format', `{{(index (index .NetworkSettings.Ports "${port}/tcp") 0).HostPort}}`, id),
    );
  };
  const dbPort = launch(
    5432,
    '-e',
    'POSTGRES_HOST_AUTH_METHOD=trust',
    '-e',
    'POSTGRES_DB=rivet_async',
    'postgres:16.8-alpine',
  );
  const s3Port = launch(
    9000,
    '-e',
    'MINIO_ROOT_USER=asyncfixture',
    '-e',
    'MINIO_ROOT_PASSWORD=asyncfixturesecret',
    '-e',
    'MINIO_REGION_NAME=eu-west-7',
    process.env.RIVET_ASYNC_TEST_MINIO_IMAGE ||
      'alpine/minio:RELEASE.2025-10-15T17-29-55Z@sha256:cf23643a6cf9ce159c57643ceb88279e431262282428c9e0bf3a7ef1a97e84b4',
    'server',
    '/tmp/minio',
  );
  const databaseConnectionString = `postgres://postgres@127.0.0.1:${dbPort}/rivet_async`;
  pool = new Pool({ connectionString: databaseConnectionString, connectionTimeoutMillis: 1_000 });
  const deadline = Date.now() + 45_000;
  for (;;) {
    try {
      await pool.query('SELECT 1');
      if (!(await fetch(`http://127.0.0.1:${s3Port}/minio/health/ready`, { signal: AbortSignal.timeout(1_000) })).ok)
        throw new Error('MinIO is not ready');
      break;
    } catch (error) {
      if (Date.now() >= deadline) throw error;
      await delay(100);
    }
  }
  await migrateManagedWorkflowSchema(pool);
  await verifyWebAppPhysicalOwnershipContract(pool);
  await verifyManagedEvaluationHistoryCursorContract(pool);
  await verifyHostedEvaluationProjectionContract(pool);
  await verifyHostedEvaluationConcurrencyContract(pool);
  console.log(
    'Hosted Evaluation compact progress: complete evidence, rename, interruption/retry, cancellation and finalization passed.',
  );
  console.log(
    'Managed Evaluation history: microsecond pagination under non-ISO DateStyle and non-UTC time zone passed.',
  );
  await verifyClassifierHealthContract([
    new PostgresRivetLLMProfileHealthStore(pool),
    new PostgresRivetLLMProfileHealthStore(pool),
  ]);
  s3 = new S3Client({
    endpoint: `http://127.0.0.1:${s3Port}`,
    region: 'eu-west-7',
    forcePathStyle: true,
    credentials: { accessKeyId: 'asyncfixture', secretAccessKey: 'asyncfixturesecret' },
  });
  // The mock runtime-config server below precedes the real API; provision its
  // bucket explicitly because it does not enforce the real API's readiness.
  await s3.send(new CreateBucketCommand({ Bucket: 'async-recordings' }));
  const storageSettings = {
    version: 1,
    storageMode: 'managed',
    databaseMode: 'managed',
    databaseSslMode: 'disable',
    databaseConnectionString,
    storageUrl: `http://127.0.0.1:${s3Port}/async-recordings`,
    objectStorageBucket: 'async-recordings',
    objectStorageEndpoint: `http://127.0.0.1:${s3Port}`,
    objectStorageRegion: 'eu-west-7',
    objectStoragePrefix: 'tenant/async-workflows/',
    objectStorageForcePathStyle: true,
    storageAccessKeyId: 'asyncfixture',
    storageAccessKey: 'asyncfixturesecret',
  };
  const settingsRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-managed-settings-'));
  const settingEnv = {
    RIVET_APP_SETTINGS_BACKEND: 'postgres',
    RIVET_DEPLOYMENT_TOPOLOGY: 'replicated',
    RIVET_DEPLOYMENT_STORAGE_SEED_MISSING: '1',
    RIVET_APP_DATA_ROOT: settingsRoot,
    RIVET_KEY: 'async-fixture-settings-key',
    RIVET_APP_SETTINGS_ENCRYPTION_KEY: 'async-fixture-key',
    RIVET_DEPLOYMENT_DATABASE_CONNECTION_STRING: databaseConnectionString,
    RIVET_DEPLOYMENT_DATABASE_SSL_MODE: 'disable',
    RIVET_DEPLOYMENT_STORAGE_MODE: 'managed',
    RIVET_DEPLOYMENT_DATABASE_MODE: 'managed',
    RIVET_DEPLOYMENT_STORAGE_BUCKET: storageSettings.objectStorageBucket,
    RIVET_DEPLOYMENT_STORAGE_ENDPOINT: storageSettings.objectStorageEndpoint,
    RIVET_DEPLOYMENT_STORAGE_REGION: storageSettings.objectStorageRegion,
    RIVET_DEPLOYMENT_STORAGE_PREFIX: storageSettings.objectStoragePrefix,
    RIVET_DEPLOYMENT_STORAGE_FORCE_PATH_STYLE: 'true',
    RIVET_DEPLOYMENT_STORAGE_ACCESS_KEY_ID: storageSettings.storageAccessKeyId,
    RIVET_DEPLOYMENT_STORAGE_ACCESS_KEY: storageSettings.storageAccessKey,
  };
  const originalSettingEnv = Object.fromEntries(Object.keys(settingEnv).map((key) => [key, process.env[key]]));
  Object.assign(process.env, settingEnv);
  const settingsRepository = await import('../app-settings/settings-repository.js');
  const managedSettings = await import('../app-settings/managed-settings-store.js');
  const deploymentSettings = await import('../deployment-storage-settings.js');
  try {
    await settingsRepository.configureAppSettingsBackendForTests(
      managedSettings.createPostgresAppSettingsBackendFromEnv(),
    );
    const seeded = await deploymentSettings.deploymentStorageSettingsRepository.initialize();
    assert.equal(seeded.value.objectStoragePrefix, 'tenant/async-workflows/');
    assert.equal(seeded.value.storageAccessKey, 'asyncfixturesecret');
    assert.equal(
      (await pool.query("SELECT count(*)::int AS count FROM app_settings WHERE setting_key = 'deployment storage'"))
        .rows[0].count,
      1,
    );
    process.env.RIVET_DEPLOYMENT_STORAGE_ACCESS_KEY = 'changed-helm-credential';
    delete process.env.RIVET_DEPLOYMENT_STORAGE_SEED_MISSING;
    await settingsRepository.configureAppSettingsBackendForTests(
      managedSettings.createPostgresAppSettingsBackendFromEnv(),
    );
    const existing = await deploymentSettings.deploymentStorageSettingsRepository.initialize();
    assert.equal(existing.value.storageAccessKey, 'asyncfixturesecret');
    assert.equal(await fs.readdir(settingsRoot).then((files) => files.length), 0);
  } finally {
    await settingsRepository.disposeAppSettingsRepositories();
    for (const [key, value] of Object.entries(originalSettingEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await fs.rm(settingsRoot, { recursive: true, force: true });
  }
  let runtimeConfigAvailable = false;
  let unavailableRuntimeConfigRequests = 0;
  let runtimeProxy = '';
  const runtimeConfig = await listenTestServer(
    http.createServer((req, res) => {
      const expected = (scope: string) => createHash('sha256').update(`async-fixture-key:${scope}`).digest('hex');
      if (
        req.url !== '/internal/executor-runtime-config' ||
        req.headers['x-rivet-proxy-auth'] !== expected('proxy-auth') ||
        req.headers['x-rivet-executor-auth'] !== expected('executor-internal')
      ) {
        res.writeHead(403).end();
        return;
      }
      if (!runtimeConfigAvailable) {
        unavailableRuntimeConfigRequests += 1;
        res.writeHead(503).end();
        return;
      }
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          protocolVersion: 1,
          storage: storageSettings,
          proxy: { httpProxy: '', httpsProxy: runtimeProxy, noProxy: '127.0.0.1' },
        }),
      );
    }),
  );
  const runtimeRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-runtime-settings-'));
  const executorAppDataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-executor-settings-'));
  try {
    const bootstrapUrl = new URL('../../../studio-server-bootstrap/bootstrap.mjs', import.meta.url).href;
    const executorProbe = `
      const proxy = () => process.env.HTTPS_PROXY || 'none';
      console.log('EXECUTOR_READY', proxy());
      let lastProxy = proxy();
      const observer = setInterval(() => {
        if (proxy() === lastProxy) return;
        lastProxy = proxy();
        console.log('EXECUTOR_REFRESHED', lastProxy);
      }, 50);
      process.stdin.on('data', (data) => {
        if (String(data).includes('CHECK')) console.log('EXECUTOR_RETAINED', proxy());
        if (String(data).includes('EXIT')) {
          clearInterval(observer);
          process.exit(0);
        }
      });
    `;
    const child = spawn(process.execPath, ['--import', bootstrapUrl, '-e', executorProbe, 'executor-bundle'], {
      env: {
        ...process.env,
        RIVET_DEPLOYMENT_TOPOLOGY: 'replicated',
        RIVET_RUNTIME_PROCESS_ROLE: 'executor',
        RIVET_EXECUTOR_RUNTIME_CONFIG_URL: `${runtimeConfig.baseUrl}/internal/executor-runtime-config`,
        RIVET_KEY: 'async-fixture-key',
        RIVET_APP_DATA_ROOT: executorAppDataRoot,
        RIVET_RUNTIME_LIBRARIES_ROOT: runtimeRoot,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let output = '';
    child.stdout.on('data', (data) => {
      output += String(data);
    });
    child.stderr.on('data', (data) => {
      output += String(data);
    });
    try {
      const unavailableDeadline = Date.now() + 15_000;
      while (unavailableRuntimeConfigRequests === 0 && Date.now() < unavailableDeadline) await delay(50);
      assert.ok(unavailableRuntimeConfigRequests > 0, output);
      assert.doesNotMatch(output, /EXECUTOR_READY/, 'the executor must not start while the API is unavailable');
      runtimeConfigAvailable = true;
      const readyDeadline = Date.now() + 15_000;
      while (!output.includes('EXECUTOR_READY') && Date.now() < readyDeadline) await delay(50);
      assert.match(output, /EXECUTOR_READY none/);
      runtimeProxy = 'http://proxy-updated.invalid:3128';
      const refreshDeadline = Date.now() + 15_000;
      while (!output.includes('EXECUTOR_REFRESHED http://proxy-updated.invalid:3128') && Date.now() < refreshDeadline)
        await delay(50);
      assert.match(output, /EXECUTOR_REFRESHED http:\/\/proxy-updated\.invalid:3128/);
      const requestsBeforeInterruption = unavailableRuntimeConfigRequests;
      runtimeConfigAvailable = false;
      const interruptionDeadline = Date.now() + 15_000;
      while (unavailableRuntimeConfigRequests === requestsBeforeInterruption && Date.now() < interruptionDeadline)
        await delay(50);
      assert.ok(unavailableRuntimeConfigRequests > requestsBeforeInterruption, output);
      child.stdin.write('CHECK\n');
      const retainedDeadline = Date.now() + 5_000;
      while (!output.includes('EXECUTOR_RETAINED') && Date.now() < retainedDeadline) await delay(50);
      assert.match(output, /EXECUTOR_RETAINED http:\/\/proxy-updated\.invalid:3128/);
      child.stdin.write('EXIT\n');
      const exitCode = child.exitCode ?? (await new Promise<number | null>((resolve) => child.once('exit', resolve)));
      assert.equal(exitCode, 0, output);
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL');
        await new Promise((resolve) => child.once('exit', resolve));
      }
    }
  } finally {
    await runtimeConfig.close();
    const executorAppDataFiles = await fs.readdir(executorAppDataRoot);
    await fs.rm(executorAppDataRoot, { recursive: true, force: true });
    await fs.rm(runtimeRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    assert.equal(executorAppDataFiles.length, 0, 'managed executor must not create settings files');
  }
  // Exercise the real API's first-install path with an absent bucket after
  // the isolated executor bootstrap check has finished.
  await s3.send(new DeleteBucketCommand({ Bucket: 'async-recordings' }));
  api = await startAsyncWorkflowProcess({ storage: storageSettings });
  // Run after the empty-bucket/first-install check. Publication writes immutable
  // objects whose deletion is intentionally deferred, even after project deletion.
  const publicationBackend = new ManagedWorkflowBackend(
    getManagedWorkflowStorageConfigFromSettings({
      ...storageSettings,
      storageMode: 'managed',
      databaseMode: 'managed',
      databaseSslMode: 'disable',
      source: 'default',
      updatedAt: null,
      artifactsHostPath: '',
    }),
    undefined,
    { migrationMode: 'copy' },
  );
  try {
    await publicationBackend.initialize();
    await verifyExplicitBundleContract(publicationBackend, pool, {
      baseUrl: api.baseUrl,
      headers: { 'x-rivet-proxy-auth': createHash('sha256').update('async-fixture-key:proxy-auth').digest('hex') },
    });
    await verifyBundleMergeContract(publicationBackend, pool, {
      baseUrl: api.baseUrl,
      headers: { 'x-rivet-proxy-auth': createHash('sha256').update('async-fixture-key:proxy-auth').digest('hex') },
    });
    await verifyWorkflowPublicationContract(publicationBackend);
    const failedId = randomUUID();
    const failedFolder = `Failed bundle ${failedId}`;
    const fixture = projectBundleFixture();
    const contents = serializeProject(fixture.root.project) as string;
    // Force a second-row uniqueness failure after the folder and first project
    // have been written, exercising real PostgreSQL rollback and S3 cleanup.
    await assert.rejects(
      publicationBackend.bundles.importPrepared('', {
        folderName: failedFolder,
        rootProjectId: failedId,
        projects: [
          { id: failedId, name: 'First', contents, datasetsContents: null },
          { id: failedId, name: 'Second', contents, datasetsContents: null },
        ],
      }),
      /destination changed/,
    );
    assert.equal(
      (await pool.query('SELECT count(*)::int AS count FROM workflow_folders WHERE relative_path = $1', [failedFolder]))
        .rows[0].count,
      0,
    );
    assert.equal(
      (await pool.query('SELECT count(*)::int AS count FROM workflows WHERE workflow_id = $1', [failedId])).rows[0]
        .count,
      0,
    );
    assert.equal(
      (await pool.query('SELECT count(*)::int AS count FROM workflow_revisions WHERE workflow_id = $1', [failedId]))
        .rows[0].count,
      0,
    );
    const parent = await publicationBackend.projects.createWorkflowFolderItem(`Import race ${randomUUID()}`, '');
    const childPath = `${parent.relativePath}/Imported group`;
    const writer = await pool.connect();
    try {
      await writer.query('BEGIN');
      // Model the real import lock order: topology before parent/row locks.
      // Taking the row lock first would deliberately create a deadlock with deletion.
      await lockBundleTopology(writer);
      const writerPid = (await writer.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
      await writer.query('SELECT relative_path FROM workflow_folders WHERE relative_path = $1 FOR KEY SHARE', [
        parent.relativePath,
      ]);
      const deletion = publicationBackend.projects.deleteWorkflowFolderItem(parent.relativePath).then(
        () => undefined,
        (error: unknown) => error,
      );
      const deadline = Date.now() + 3_000;
      while (
        !(await pool.query('SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))', [writerPid]))
          .rowCount
      ) {
        if (Date.now() >= deadline) throw new Error('Folder deletion did not wait for the import parent lock.');
        await delay(10);
      }
      await writer.query(
        'INSERT INTO workflow_folders(relative_path,name,parent_relative_path,updated_at) VALUES ($1,$2,$3,NOW())',
        [childPath, 'Imported group', parent.relativePath],
      );
      await writer.query('COMMIT');
      const error = await deletion;
      assert.ok(error instanceof Error, 'deletion must recheck the imported child after waiting');
      assert.equal((error as Error & { status: number }).status, 409);
    } finally {
      await writer.query('ROLLBACK');
      writer.release();
    }
    await publicationBackend.projects.deleteWorkflowFolderItem(childPath);
    await publicationBackend.projects.deleteWorkflowFolderItem(parent.relativePath);
    console.log(
      'Shared SQL publication contract: PostgreSQL route ownership, reviewed state and endpoint/web-app independence passed.',
    );
  } finally {
    await publicationBackend.dispose();
  }
  await verifyProjectBundleDownload({
    verifyImport: true,
    workflowsBaseUrl: `${api.baseUrl}/api/workflows`,
    projectsBaseUrl: `${api.baseUrl}/api/projects`,
    headers: { 'x-rivet-proxy-auth': createHash('sha256').update('async-fixture-key:proxy-auth').digest('hex') },
  });
  console.log(
    'Managed bundles: snapshots, ZIP resume, atomic import rollback, movable dependencies and execution passed.',
  );
  // Managed exports must not reconstruct project files under the VM's virtual root.
  assert.deepEqual(await fs.readdir(path.join(api.root, 'workflows')), []);
  const exportNamespaces = await fs.readdir(path.join(api.root, 'exports'));
  assert.equal(exportNamespaces.length, 1);
  assert.deepEqual(
    await fs.readdir(path.join(api.root, 'exports', exportNamespaces[0]!)),
    [],
    'completed downloads were disposed',
  );
  const recordedRunIds = new Set<string>();
  for (const [index, route] of ['/workflows', '/internal/workflows', '/workflows-latest'].entries()) {
    const value = `${tail.baseUrl}/${index}`;
    const response: Response = await fetch(`${api.baseUrl}${route}/async-acceptance`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(value),
      signal: AbortSignal.timeout(5_000),
    });
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal(await response.json(), value);
    const end = Date.now() + 10_000;
    while (!pending.has(`/${index}`) && Date.now() < end) await delay(10);
    assert.ok(pending.has(`/${index}`));
    assert.equal((await api.command<{ active: number }>('snapshot')).active, 1);
    assert.equal((await pool.query('SELECT count(*)::int AS count FROM workflow_recordings')).rows[0].count, index);
    pending
      .get(`/${index}`)!
      .writeHead(index === 1 ? 500 : 200)
      .end('managed async finished');
    let page: { runs: Array<{ id: string; status: string }> };
    do {
      page = await api.command('recordings');
      if (Date.now() >= end) throw new Error('Managed recording did not persist');
      if (page.runs.length <= index) await delay(10);
    } while (page.runs.length <= index);
    // Verify this request's recording, not whichever timestamp sorts first.
    // A host clock adjustment must not make us inspect an earlier request.
    const newRuns = page.runs.filter((run) => !recordedRunIds.has(run.id));
    assert.equal(newRuns.length, 1, JSON.stringify(page.runs));
    const recordedRun = newRuns[0]!;
    assert.equal(recordedRun.status, index === 1 ? 'failed' : 'succeeded', JSON.stringify(page.runs));
    recordedRunIds.add(recordedRun.id);
    // Exercise the same API reads used by the recordings modal, not only the
    // internal replay command. Gzip stays an object-storage transport detail.
    const artifactBase: string = `${api.baseUrl}/api/workflows/recordings/${encodeURIComponent(recordedRun.id)}`;
    const artifactHeaders = {
      'x-rivet-proxy-auth': createHash('sha256').update('async-fixture-key:proxy-auth').digest('hex'),
    };
    const recordingResponse: Response = await fetch(`${artifactBase}/recording`, {
      headers: artifactHeaders,
      signal: AbortSignal.timeout(10_000),
    });
    assert.equal(recordingResponse.status, 200, await recordingResponse.clone().text());
    const recordingPayload = JSON.parse(await recordingResponse.text());
    assert.ok(recordingPayload.recording.events.length > 0);
    const projectResponse: Response = await fetch(`${artifactBase}/replay-project`, {
      headers: artifactHeaders,
      signal: AbortSignal.timeout(10_000),
    });
    assert.equal(projectResponse.status, 200, await projectResponse.clone().text());
    const [replayProject] = deserializeProject(await projectResponse.text());
    assert.ok(Object.keys(replayProject.graphs).length > 0);
    const searchUrl = new URL(`${api.baseUrl}/api/workflows/recordings/runs`);
    searchUrl.search = new URLSearchParams({ inputPath: '$', inputOperator: '==', inputValue: value }).toString();
    const searchResponse: Response = await fetch(searchUrl, {
      headers: artifactHeaders,
      signal: AbortSignal.timeout(10_000),
    });
    assert.equal(searchResponse.status, 200, await searchResponse.clone().text());
    const filtered = (await searchResponse.json()) as { runs: Array<{ id: string }> };
    assert.deepEqual(
      filtered.runs.map((run) => run.id),
      [recordedRun.id],
      'input search reads the same compressed artifact',
    );
    assert.equal((await api.command<{ active: number }>('snapshot')).active, 0);
    const replays: Array<{ tails: unknown[] }> = await api.command('replay');
    assert.equal(replays.length, index + 1);
    for (const replay of replays)
      assert.equal(replay.tails.length, 1, 'stored object artifacts replay the async outcome');
  }
  const storedObjects = await s3.send(new ListObjectsV2Command({ Bucket: 'async-recordings' }));
  const keys = storedObjects.Contents?.map((object) => object.Key ?? '') ?? [];
  assert.ok(keys.length > 0);
  const prefix = storageSettings.objectStoragePrefix;
  assert.ok(keys.every((key) => key.startsWith(prefix)));
  const artifactPaths = keys.map((key) => {
    const relativeKey = key.slice(prefix.length);
    assert.ok(isManagedWorkflowArtifactObjectKey(relativeKey), 'stored workflow objects use the recognized grammar');
    assert.ok(parseManagedArtifactDescriptor(relativeKey), 'new artifacts carry immutable integrity descriptors');
    return relativeKey.slice(0, relativeKey.lastIndexOf('.artifact-v1.'));
  });
  const references = await pool.query<{ key: string }>(`
    SELECT key FROM (
      SELECT project_blob_key AS key FROM workflow_revisions
      UNION SELECT dataset_blob_key FROM workflow_revisions
      UNION SELECT recording_blob_key FROM workflow_recordings
      UNION SELECT replay_project_blob_key FROM workflow_recordings
      UNION SELECT replay_dataset_blob_key FROM workflow_recordings
    ) AS referenced WHERE key IS NOT NULL
  `);
  assert.ok(references.rows.length > 0);
  const storedKeys = new Set(keys);
  for (const { key } of references.rows)
    assert.ok(storedKeys.has(`${prefix}${key}`), 'SQL artifact references resolve under the configured S3 prefix');
  assert.ok(
    artifactPaths.some((key) => key.endsWith('/project.rivet-project')),
    'saved and published revisions use the prefix',
  );
  assert.ok(
    artifactPaths.some((key) => key.endsWith('/recording.rivet-recording')),
    'recordings use the prefix',
  );
  assert.ok(
    artifactPaths.some((key) => key.endsWith('/replay.rivet-project')),
    'replay projects use the prefix',
  );

  // A second API process must resolve the first process's published project
  // from PostgreSQL and object storage, including after the first exits.
  // Match the default Helm execution profile: declared worker capacity remains
  // usable even when its separate HTTP admission gate is disabled.
  secondApi = await startAsyncWorkflowProcess({
    apiProfile: 'execution',
    admissionMode: 'disabled',
    endpointName: 'async-acceptance-secondary',
    projectName: 'Async acceptance secondary',
    storage: storageSettings,
  });
  // A foreign origin reaches the origin check only on a mounted web-app socket.
  for (const [base, status] of [
    ['apps', 403],
    ['apps-latest', 404],
  ] as const) {
    const url = `${secondApi.baseUrl.replace(/^http/, 'ws')}/${base}/probe/actions/ws`;
    const failure = await expectWebSocketConnectionFailure(url, { headers: { origin: 'https://foreign.invalid' } });
    assert.equal(failure.statusCode, status, base);
  }
  const firstApi = api;
  const originalProjectId = api.projectId;
  for (let index = 0; index < 2; index++) {
    if (index === 1) {
      await firstApi.close();
      api = undefined;
    }
    const value = `${tail.baseUrl}/cross-process-${index}`;
    const response: Response = await fetch(`${secondApi.baseUrl}/workflows/async-acceptance`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(value),
      signal: AbortSignal.timeout(5_000),
    });
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal(await response.json(), value);
    const end = Date.now() + 10_000;
    while (!pending.has(`/cross-process-${index}`) && Date.now() < end) await delay(10);
    assert.ok(pending.has(`/cross-process-${index}`));
    pending.get(`/cross-process-${index}`)!.writeHead(200).end('finished');
    for (;;) {
      const count = Number(
        (
          await pool.query('SELECT count(*)::int AS count FROM workflow_recordings WHERE workflow_id = $1', [
            originalProjectId,
          ])
        ).rows[0].count,
      );
      if (count === 4 + index) break;
      if (Date.now() >= end) throw new Error('Cross-process recording did not persist under the original project');
      await delay(10);
    }
  }
  console.log(
    'Managed async endpoints: three routes, early replies, retained ownership and persisted success/failure passed.',
  );
  await verifyHostedEvaluationHttpContract(pool, storageSettings);
} finally {
  for (const response of pending.values()) response.end();
  await tail.close();
  await api?.close();
  await secondApi?.close();
  await pool?.end();
  s3?.destroy();
  for (const id of owned.reverse()) docker('rm', '-f', '-v', id);
}
