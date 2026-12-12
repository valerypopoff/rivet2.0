import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomBytes, randomUUID } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { Pool, type PoolClient } from 'pg';
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { createManagedWorkflowSuiteHarness } from './helpers/managed-workflow-suite-harness.js';
import { runtimeTestRepo } from './helpers/runtime-test-entry.js';
import { readDeploymentStorageRuntimeSettingsSync } from '../deployment-storage-settings.js';
import type { DeploymentStorageRuntimeSettings } from '../deployment-storage-settings.js';
import { writeWorkflowEventSettings, workflowEventSettingsRepository } from '../workflow-events/settings.js';
import {
  createWriterFixtureDatabase,
  dropWriterFixtureDatabase,
  type WriterDatabaseReceipt,
} from './helpers/writer-fixture-database.js';

// Actual compiled serve.ts composition, not a test-supplied retirement callback.
const serve = fileURLToPath(new URL('../serve.js', import.meta.url));
assert.ok(serve.includes(`${path.sep}dist${path.sep}`), 'Build the API before this process contract');
const args = process.argv.slice(2);
const fixturePath = args.find((v) => v.startsWith('--fixture-storage='))?.split('=')[1];
const reportPath = args.find((v) => v.startsWith('--report='))?.split('=')[1];
assert.ok(args.every((v) => v.startsWith('--fixture-storage=') || v.startsWith('--report=')));
let external: DeploymentStorageRuntimeSettings | undefined;
let admin: Pool | undefined;
const databaseCreation: WriterDatabaseReceipt = { outcome: 'not-started' };
let databaseCreationMs: number | null = null;
if (fixturePath) {
  assert.equal(process.platform, 'linux');
  assert.equal(fixturePath, '/fixture/storage.json');
  const stat = await fs.lstat(fixturePath);
  assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size <= 8192);
  const fixture = JSON.parse(await fs.readFile(fixturePath, 'utf8'));
  assert.equal(fixture.protocol, 1);
  assert.match(fixture.owner, /^[a-f0-9-]{36}$/);
  assert.equal(fixture.owner, process.env.RIVET_LOCAL_TRANSITION_OWNER);
  assert.equal(fixture.storage.databaseConnectionString, 'postgres://postgres@pg:5432/rivet');
  assert.equal(fixture.storage.objectStorageEndpoint, 'http://objectstore:9000');
  admin = new Pool({
    connectionString: fixture.storage.databaseConnectionString,
    connectionTimeoutMillis: 1000,
    query_timeout: 10000,
  });
  external = {
    ...fixture.storage,
    databaseConnectionString: 'postgres://postgres@pg:5432/rivet_writer',
    objectStorageBucket: 'rivet-writer-fixture',
    storageUrl: 'http://objectstore:9000/rivet-writer-fixture',
  };
}
let suite: Awaited<ReturnType<typeof createManagedWorkflowSuiteHarness>> | undefined;
let pool: Pool | undefined;
let s3: S3Client | undefined;
let child: ReturnType<typeof spawn> | undefined;
let exited: Promise<number | null> | undefined;
let exitObserved = false;
let exitSignal: NodeJS.Signals | null = null;
let coordinatorJoined = false;
let completionLock: PoolClient | undefined;
let logs = '';
let failure: unknown;
let report: Record<string, unknown> | undefined;
let stage = 'database-create';
const end = performance.now() + 90_000;
const until = async (read: () => Promise<boolean>, description: string) => {
  while (!(await read())) {
    assert.ok(performance.now() < end, `Timed out: ${description}`);
    if (child && exitObserved) throw Error(`API exited during ${description}: ${logs.slice(-3000)}`);
    await delay(100);
  }
};
try {
  if (admin) {
    const started = performance.now();
    try {
      await createWriterFixtureDatabase(admin, databaseCreation);
    } finally {
      databaseCreationMs = Math.round(performance.now() - started);
      console.log(
        JSON.stringify({ stage: 'database-create', outcome: databaseCreation.outcome, durationMs: databaseCreationMs }),
      );
    }
  }
  stage = 'fixture-initialize';
  suite = await createManagedWorkflowSuiteHarness(external);
  await suite.initialize();
  await writeWorkflowEventSettings({ enabled: true }, workflowEventSettingsRepository.readSync().revision);
  const settings = readDeploymentStorageRuntimeSettingsSync();
  pool = new Pool({
    connectionString: settings.databaseConnectionString,
    connectionTimeoutMillis: 1000,
    query_timeout: 5000,
  });
  s3 = new S3Client({
    endpoint: settings.objectStorageEndpoint,
    region: settings.objectStorageRegion,
    forcePathStyle: true,
    credentials: { accessKeyId: settings.storageAccessKeyId, secretAccessKey: settings.storageAccessKey },
  });
  const listener = createServer();
  await new Promise<void>((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', resolve);
  });
  const address = listener.address();
  assert.ok(address && typeof address !== 'string');
  const port = address.port;
  await new Promise<void>((resolve) => listener.close(() => resolve()));
  const root = path.join(suite.tempRoot, 'api-process');
  await fs.mkdir(root);
  const database = new URL(settings.databaseConnectionString);
  const token = randomBytes(32).toString('hex'),
    incarnation = randomUUID();
  const allowed = new Set([
    'PATH',
    'PATHEXT',
    'SYSTEMROOT',
    'WINDIR',
    'COMSPEC',
    'TEMP',
    'TMP',
    'HOME',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
  ]);
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => allowed.has(name.toUpperCase()))),
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${pathToFileURL(path.join(runtimeTestRepo, 'packages/studio-server-bootstrap/bootstrap.mjs')).href}`,
    PORT: String(port),
    HOST: '127.0.0.1',
    RIVET_APP_DATA_ROOT: root,
    RIVET_RUNTIME_LIBRARIES_ROOT: path.join(root, 'runtime-libraries'),
    RIVET_MAINTENANCE_ROOT: path.join(root, 'maintenance'),
    RIVET_DEPLOYMENT_TOPOLOGY: 'replicated',
    RIVET_INSTALLATION_ID: 'fixture/writer',
    RIVET_RUNTIME_CONFIG_PROTOCOL: '1',
    RIVET_DEPLOYMENT_DATABASE_MODE: 'managed',
    RIVET_DEPLOYMENT_STORAGE_MODE: 'managed',
    RIVET_DEPLOYMENT_DATABASE_HOST: database.hostname,
    RIVET_DEPLOYMENT_DATABASE_PORT: database.port || '5432',
    RIVET_DEPLOYMENT_DATABASE_NAME: database.pathname.slice(1),
    RIVET_DEPLOYMENT_DATABASE_USERNAME: database.username,
    RIVET_DEPLOYMENT_DATABASE_PASSWORD: database.password,
    RIVET_DEPLOYMENT_DATABASE_SSL_MODE: 'disable',
    RIVET_DEPLOYMENT_DATABASE_CONNECTION_STRING: settings.databaseConnectionString,
    RIVET_DEPLOYMENT_STORAGE_ENDPOINT: settings.objectStorageEndpoint,
    RIVET_DEPLOYMENT_STORAGE_BUCKET: settings.objectStorageBucket,
    RIVET_DEPLOYMENT_STORAGE_PREFIX: settings.objectStoragePrefix,
    RIVET_DEPLOYMENT_STORAGE_REGION: settings.objectStorageRegion,
    RIVET_DEPLOYMENT_STORAGE_FORCE_PATH_STYLE: 'true',
    RIVET_DEPLOYMENT_STORAGE_ACCESS_KEY_ID: settings.storageAccessKeyId,
    RIVET_DEPLOYMENT_STORAGE_ACCESS_KEY: settings.storageAccessKey,
    RIVET_APP_SETTINGS_BACKEND: 'postgres',
    RIVET_APP_SETTINGS_DATABASE_URL: settings.databaseConnectionString,
    RIVET_APP_SETTINGS_ENCRYPTION_KEY: 'isolated-workflow-fixture',
    RIVET_KEY: 'writer-process-fixture',
    RIVET_API_PROFILE: 'control',
    RIVET_HA_DEPLOYMENT: '1',
    RIVET_HA_API_ONLY: '1',
    RIVET_HA_CONTROL_PLANE_MODE: 'singleton',
    RIVET_MANAGED_WORKFLOW_SCHEMA_MODE: 'verify',
    RIVET_MANAGED_MAINTENANCE_ENABLED: 'true',
    RIVET_MANAGED_MAINTENANCE_INTERVAL_MS: '15000',
    RIVET_RUNTIME_LIBRARIES_JOB_WORKER_ENABLED: 'false',
    RIVET_RUNTIME_LIBRARIES_REPLICA_TIER: 'none',
    RIVET_HOSTED_EVALUATIONS_ENABLED: 'false',
    RIVET_ENABLE_LATEST_REMOTE_DEBUGGER: 'false',
    RIVET_ROLLING_RETIREMENT_PROTOCOL: '1',
    RIVET_ROLLING_RETIREMENT_TOKEN: token,
    RIVET_PROCESS_INCARNATION: incarnation,
  };
  stage = 'compiled-migration';
  execFileSync(
    process.execPath,
    [fileURLToPath(new URL('../scripts/migrate-managed-workflow-schema.js', import.meta.url)), 'migrate'],
    {
      cwd: root,
      env,
      timeout: 15_000,
      windowsHide: true,
    },
  );
  const eventSeed = fileURLToPath(new URL('./helpers/writer-settlement-event.js', import.meta.url));
  stage = 'compiled-api-start';
  child = spawn(process.execPath, ['--import', pathToFileURL(eventSeed).href, serve], {
    cwd: root,
    env,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  exited = new Promise((resolve, reject) => {
    child!.once('error', reject);
    child!.once('exit', (code, signal) => {
      exitObserved = true;
      exitSignal = signal;
      resolve(code);
    });
  });
  void exited.catch(() => {});
  child.on('message', (message: { kind?: string }) => {
    if (message.kind === 'writer-coordinator-drained') coordinatorJoined = true;
  });
  for (const stream of [child.stdout, child.stderr])
    stream?.on('data', (data) => {
      logs = (logs + data).slice(-128 * 1024);
    });
  const base = `http://127.0.0.1:${port}`;
  await until(async () => {
    try {
      return (await fetch(base + '/readyz', { signal: AbortSignal.timeout(1000) })).ok;
    } catch {
      return false;
    }
  }, 'compiled API readiness');
  const operationId = randomUUID();
  stage = 'writer-settlement';
  completionLock = await pool.connect();
  await completionLock.query('BEGIN');
  await completionLock.query('LOCK TABLE workflow_event_run_results IN SHARE MODE');
  const eventQueued = new Promise<void>((resolve, reject) => {
    child!.on('message', (message: { kind?: string; runId?: string; error?: string }) => {
      if (message.kind === 'writer-event-queued' && message.runId === operationId) resolve();
      if (message.kind === 'writer-event-failed') reject(Error(message.error));
    });
  });
  child.send({ kind: 'seed-writer-event', runId: operationId });
  await Promise.race([
    eventQueued,
    delay(5000).then(() => {
      throw Error('Event fixture did not acknowledge');
    }),
  ]);
  await until(
    async () =>
      Number(
        (
          await pool!.query(
            "SELECT COUNT(*) FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE 'INSERT INTO public.workflow_event_run_results%'",
          )
        ).rows[0].count,
      ) === 1,
    'real event completion blocked at PostgreSQL',
  );
  const key = `writer-process/${operationId}`;
  await s3.send(
    new PutObjectCommand({
      Bucket: settings.objectStorageBucket,
      Key: settings.objectStoragePrefix + key,
      Body: 'must stay',
    }),
    { abortSignal: AbortSignal.timeout(5000) },
  );
  await pool.query(
    "INSERT INTO managed_object_deletion_outbox(object_key,domain) VALUES ($1,'workflow-recording-deletion')",
    [key],
  );
  const request = await fetch(base + '/internal/process-retirement', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-rivet-retirement-token': token },
    body: JSON.stringify({ protocol: 1, operationId, incarnation }),
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(request.status, 202);
  const status = async () => {
    const status = (await (
      await fetch(base + '/internal/process-retirement', {
        headers: { 'x-rivet-retirement-token': token },
        signal: AbortSignal.timeout(1000),
      })
    ).json()) as { state: string; operationId: string; incarnation: string; writerSettlementProtocol?: number };
    assert.equal(status.operationId, operationId);
    assert.equal(status.incarnation, incarnation);
    assert.equal(status.writerSettlementProtocol, 1);
    assert.notEqual(status.state, 'failed');
    return status;
  };
  const heldUntil = performance.now() + 250;
  do {
    assert.notEqual(
      (await status()).state,
      'drained',
      'Retirement returned while an event completion could still write',
    );
    await delay(20);
  } while (performance.now() < heldUntil);
  assert.equal(
    Number(
      (await pool.query('SELECT COUNT(*) FROM workflow_event_run_results WHERE root_run_id=$1', [operationId])).rows[0]
        .count,
    ),
    0,
  );
  await completionLock.query('COMMIT');
  completionLock.release();
  completionLock = undefined;
  await until(async () => (await status()).state === 'drained', 'compiled API writer settlement');
  await until(async () => coordinatorJoined, 'actual web-app coordinator joined by API retirement');
  assert.equal(
    Number(
      (await pool.query('SELECT COUNT(*) FROM workflow_event_run_results WHERE root_run_id=$1', [operationId])).rows[0]
        .count,
    ),
    1,
  );
  // Cover a full scheduled-maintenance interval after the real HTTP barrier.
  // A weaker callback would leave the due deletion running behind its status.
  const observeUntil = performance.now() + 16_000;
  while (performance.now() < observeUntil) {
    assert.equal(
      (await pool.query('SELECT status FROM managed_object_deletion_outbox WHERE object_key=$1', [key])).rows[0]
        ?.status,
      'pending',
    );
    assert.equal(child.exitCode, null);
    await delay(200);
  }
  assert.equal(
    await (
      await s3.send(
        new GetObjectCommand({ Bucket: settings.objectStorageBucket, Key: settings.objectStoragePrefix + key }),
        { abortSignal: AbortSignal.timeout(5000) },
      )
    ).Body!.transformToString(),
    'must stay',
  );
  console.log(JSON.stringify({ stage: 'compiled-api-writers-settled', observationMs: 16000 }));
  child.kill('SIGTERM');
  await until(async () => exitObserved, 'compiled API shutdown');
  const code = await exited;
  if (process.platform === 'win32') assert.ok(code === 0 || exitSignal === 'SIGTERM');
  else assert.equal(code, 0, logs.slice(-3000));
  child = undefined;
  report = {
    contract: 'api-writer-settlement-v2',
    outcome: 'passed',
    runtime: process.version,
    platform: process.platform,
    observationMs: 16000,
    writerSettlementProtocol: 1,
    processExitConfirmed: true,
    eventCompletionVerified: true,
    cancellationCoordinatorJoined: true,
    databaseCreation: { outcome: databaseCreation.outcome, durationMs: databaseCreationMs },
  };
} catch (error) {
  failure = error;
  console.error(JSON.stringify({ stage, databaseCreation: databaseCreation.outcome, outcome: 'failed' }));
  console.error(error);
} finally {
  const errors: unknown[] = [];
  const close = async (fn: () => unknown) => {
    try {
      await fn();
    } catch (error) {
      errors.push(error);
    }
  };
  await close(async () => {
    if (completionLock) {
      try {
        await completionLock.query('ROLLBACK');
      } finally {
        completionLock.release();
      }
      completionLock = undefined;
    }
  });
  await close(async () => {
    if (child && !exitObserved) {
      child.kill('SIGKILL');
      await exited;
    }
  });
  await close(() => pool?.end());
  s3?.destroy();
  await close(() => suite?.cleanupWorkflowSuite());
  if (admin) {
    await close(() => dropWriterFixtureDatabase(admin!, databaseCreation));
    await close(() => admin!.end());
  }
  if (failure || errors.length)
    throw new AggregateError([...(failure ? [failure] : []), ...errors], 'Writer process verification failed');
}
assert.ok(report);
if (reportPath) await fs.writeFile(reportPath, JSON.stringify(report), { flag: 'wx' });
console.log(JSON.stringify(report));
