import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { Pool } from 'pg';
import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { deserializeProject, serializeProject } from '@valerypopoff/rivet2-node';
import { ManagedWorkflowBackend } from '../routes/workflows/managed/backend.js';
import { createManagedWorkflowContext } from '../routes/workflows/managed/context.js';
import { createManagedRecordingRetentionTask } from '../routes/workflows/managed/recording-retention.js';
import { getWorkflowRecordingConfig } from '../routes/workflows/recordings-config.js';
import { migrateManagedWorkflowSchema } from '../routes/workflows/managed/schema-migrations.js';
import { createPostgresRivetWebAppRunStore } from '../web-app-action-run-store.js';
import { findManagedWorkflowObjectReferences } from '../routes/workflows/managed/workflow-object-references.js';
import { createManagedWorkflowMaintenance } from '../routes/workflows/managed/maintenance.js';
import { PostgresAppSettingsBackend } from '../app-settings/managed-settings-store.js';
import {
  createRevisionBlobKey,
  createRecordingBlobKey,
  createRecordingTraceGenerationKey,
  createRecordingProjectSnapshotKey,
} from '../routes/workflows/managed/blob-store.js';
import { prepareManagedTextArtifact } from '../routes/workflows/managed/artifact-descriptor.js';
import { startManagedHistoryStorage, managedHistoryDockerLabels } from './helpers/managed-history-storage.js';
import { runtimeTestRepo } from './helpers/runtime-test-entry.js';
import { assertManagedWriterSettlement } from './helpers/managed-writer-settlement.js';
import type { ManagedWorkflowStorageConfig } from '../routes/workflows/storage-config.js';

// Real persistence and normal publication/deletion; the separate reader process
// uses exactly the isolation names required by the qualification inspector.
const { readStagingDataProvenance, assertStagingDataProvenance, captureStagingDataProvenance, provenanceBytesHash } =
  await import(
    pathToFileURL(path.join(runtimeTestRepo, 'deploy/studio-server/scripts/lib/staging-data-provenance.mjs')).href
  );
const { checkedRetainedDataHistory } = await import(
  pathToFileURL(path.join(runtimeTestRepo, 'deploy/studio-server/scripts/lib/retained-data-history.mjs')).href
);
const { stagingArtifactIdentity } = await import(
  pathToFileURL(path.join(runtimeTestRepo, 'deploy/studio-server/scripts/lib/staging-object-ownership.mjs')).href
);
const { removeOwnedFixtureFolder } = await import(
  pathToFileURL(path.join(runtimeTestRepo, 'deploy/studio-server/scripts/lib/retained-staging-cleanup.mjs')).href
);
const { retained } = await import(
  pathToFileURL(path.join(runtimeTestRepo, 'deploy/studio-server/scripts/test-fixtures/retained-staging.mjs')).href
);
const { CI_RETAINED_MAX_TRAFFIC_SAMPLES } = await import(
  pathToFileURL(path.join(runtimeTestRepo, 'deploy/studio-server/scripts/lib/ci-retained-validation.mjs')).href
);
const { stagingProvenanceFixture } = await import(
  pathToFileURL(path.join(runtimeTestRepo, 'deploy/studio-server/scripts/test-fixtures/staging-provenance.mjs')).href
);
const { actor } = await import(
  pathToFileURL(path.join(runtimeTestRepo, 'deploy/studio-server/scripts/test-fixtures/reusable-staging.mjs')).href
);
const { verifyResetData, resetDataDifference } = await import(
  pathToFileURL(path.join(runtimeTestRepo, 'deploy/studio-server/scripts/lib/retained-staging-maintenance.mjs')).href
);
const { planRetainedReuse, executeRetainedReuse, assertPreserved, assertRecoverySnapshot } = await import(
  pathToFileURL(path.join(runtimeTestRepo, 'deploy/studio-server/scripts/lib/retained-staging-reuse-maintenance.mjs'))
    .href
);
const { maintenanceJournal } = await import(
  pathToFileURL(path.join(runtimeTestRepo, 'deploy/studio-server/scripts/maintain-retained-staging.mjs')).href
);
const { stagingVmDeletionFixture } = await import(
  pathToFileURL(path.join(runtimeTestRepo, 'deploy/studio-server/scripts/test-fixtures/staging-vm-deletion.mjs')).href
);
const { proveStagingWriterExit } = await import(
  pathToFileURL(path.join(runtimeTestRepo, 'deploy/studio-server/scripts/lib/staging-actor-observation.mjs')).href
);
const { qualificationHash } = await import(
  pathToFileURL(path.join(runtimeTestRepo, 'deploy/studio-server/scripts/lib/runtime-qualification-execution.mjs')).href
);
const { inspectRetainedReuse, verifyRetainedReuse, RetainedReuseContext } = await import(
  pathToFileURL(path.join(runtimeTestRepo, 'deploy/studio-server/scripts/maintain-retained-staging-reuse.mjs')).href
);
const { assertRetainedPreparationOrigin, retainedReuseCompletion } = await import(
  pathToFileURL(path.join(runtimeTestRepo, 'deploy/studio-server/scripts/lib/retained-staging-reuse.mjs')).href
);
const { QUALIFICATION_RETENTION_LIMITS } = await import(
  pathToFileURL(path.join(runtimeTestRepo, 'deploy/studio-server/scripts/qualification/provider-settings.mjs')).href
);
const { runLocalCommand } = await import(
  pathToFileURL(path.join(runtimeTestRepo, 'scripts/ci/local-command.mjs')).href
);
const { throwFixtureErrors } = await import(
  pathToFileURL(path.join(runtimeTestRepo, 'scripts/ci/local-fixture-diagnostics.mjs')).href
);
const token = randomUUID();
const network = `rivet-provenance-${token}`;
const readerName = `rivet-provenance-reader-${token}`;
const readerImage =
  process.env.RIVET_PROVENANCE_NODE_IMAGE ||
  'node:24.22.1-alpine@sha256:06d7adf3e0ef61a13f1d28682726366f97a15aa1888c934d3ecec86c33918b53';
const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-provenance-'));
// The local Kubernetes fixture shares this event loop. Synchronous Docker
// reads can expire its idle sockets while preventing their close callbacks.
const docker = async (...args: string[]) => {
  const result = await runLocalCommand('docker', args, {
    capture: true,
    timeoutMs: 120_000,
    maxOutputBytes: 3 * 1024 * 1024,
  });
  assert.equal(result.exitCode, 0, 'Owned fixture Docker command failed');
  return result.stdout.trim();
};
const testEnv = {
  RIVET_APP_DATA_ROOT: directory,
  RIVET_MANAGED_MAINTENANCE_ENABLED: 'false',
  RIVET_MANAGED_WORKFLOW_SCHEMA_MODE: 'verify',
};
const previousEnv = Object.fromEntries(Object.keys(testEnv).map((key) => [key, process.env[key]]));
Object.assign(process.env, testEnv);
let storage: Awaited<ReturnType<typeof startManagedHistoryStorage>> | undefined;
const backends: ManagedWorkflowBackend[] = [];
let pool: Pool | undefined;
let s3: S3Client | undefined;
let networkCreated = false;
const fixtureCleanup: Array<() => unknown> = [];
const diagnosticErrors: unknown[] = [];
let failure: unknown;
let stage = 'storage-setup';
try {
  storage = await startManagedHistoryStorage();
  await docker(
    'network',
    'create',
    '--label',
    `rivet.provenance.operation=${token}`,
    ...managedHistoryDockerLabels(),
    network,
  );
  networkCreated = true;
  assert.equal(storage.containerIds.length, 2);
  for (const [index, alias] of ['release-gate-postgres', 'release-gate-minio'].entries())
    await docker('network', 'connect', '--alias', alias, network, storage.containerIds[index]!);
  const admin = new Pool({ connectionString: storage.databaseUrl });
  try {
    await admin.query('CREATE DATABASE rivet');
  } finally {
    await admin.end();
  }
  const databaseUrl = storage.databaseUrl.replace(/\/rivet_history$/, '/rivet');
  pool = new Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 1000 });
  await migrateManagedWorkflowSchema(pool);
  const settings = new PostgresAppSettingsBackend({
    poolConfig: { connectionString: databaseUrl },
    encryptionSecret: 'local-provenance-only',
  });
  fixtureCleanup.push(() => settings.dispose());
  await settings.initialize();
  const settingValue = { enabled: true };
  const initialSetting = await settings.write({
    key: 'provenance-fixture',
    schemaVersion: 1,
    expectedRevision: null,
    value: settingValue,
  });
  assert.ok(initialSetting);
  s3 = new S3Client({
    endpoint: storage.objectStorageUrl,
    region: 'us-east-1',
    forcePathStyle: true,
    credentials: { accessKeyId: 'rivet-history', secretAccessKey: 'local-verification-only' },
  });
  await s3.send(new CreateBucketCommand({ Bucket: 'rivet-release-gate' }));
  const config: ManagedWorkflowStorageConfig = {
    databaseMode: 'managed',
    databaseUrl,
    databaseSslMode: 'disable',
    objectStorageBucket: 'rivet-release-gate',
    objectStorageEndpoint: storage.objectStorageUrl,
    objectStorageRegion: 'us-east-1',
    objectStorageForcePathStyle: true,
    objectStoragePrefix: 'workflows/',
    objectStorageAccessKeyId: 'rivet-history',
    objectStorageSecretAccessKey: 'local-verification-only',
  };
  const assetPrefix = 'workflows/web-assets/' + createHash('sha256').update('provenance-fixture').digest('hex') + '/';
  await assertManagedWriterSettlement(config, pool, s3);
  const oldRoot = path.join(directory, 'old-web'),
    newRoot = path.join(directory, 'new-web');
  for (const [root, version] of [
    [oldRoot, 'old'],
    [newRoot, 'new'],
  ]) {
    await fs.mkdir(root);
    await fs.writeFile(path.join(root, 'index.html'), `<html><head></head><body>${version}</body></html>`);
    await fs.writeFile(path.join(root, 'app.js'), `export const version = '${version}';`);
    await fs.writeFile(path.join(root, 'shared.js'), 'export const shared = true;');
  }
  // Both the production publisher and serialized inspector run in the pinned
  // Linux runtime. Windows and Linux gzip encoders need not produce the same
  // bytes. Metadata observations use the production reader; the publisher is
  // invoked only by the explicit setup steps below.
  await build({
    stdin: {
      contents: `import { BuildAssets, describeBuild } from './assets.mjs';
      import { createAssetStore } from './s3.mjs';
      import { gunzipSync } from 'node:zlib';
      const store = createAssetStore();
      try {
        const assets = new BuildAssets('/app/dist', store);
        if (process.argv[2] === 'publish') {
          await assets.initialize();
          console.log(JSON.stringify({ id: assets.current.id, files: assets.current.files }));
        } else {
          assets.current = await describeBuild('/app/dist');
          const file = await assets.file(process.argv[3], 'app.js');
          console.log(JSON.stringify({ text: gunzipSync(await file.stored.bytes()).toString() }));
        }
      } finally { store.dispose(); }`,
      resolveDir: path.join(runtimeTestRepo, 'packages/studio-server-web/production'),
      sourcefile: 'web-fixture.mjs',
      loader: 'js',
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    outfile: path.join(directory, 'web-fixture.mjs'),
    banner: {
      js: "import { createRequire as createBundledRequire } from 'node:module'; const require = createBundledRequire(import.meta.url);",
    },
  });
  const runWeb = async (mode: string, root: string, ...args: string[]) =>
    JSON.parse(
      await docker(
        'run',
        '--rm',
        '--name',
        readerName,
        '--label',
        `rivet.provenance.operation=${token}`,
        ...managedHistoryDockerLabels(),
        '--network',
        network,
        '--mount',
        `type=bind,source=${directory},target=/fixture,readonly`,
        '--mount',
        `type=bind,source=${root},target=/app/dist,readonly`,
        '-e',
        'RIVET_DEPLOYMENT_STORAGE_ENDPOINT=http://release-gate-minio:9000',
        '-e',
        'RIVET_DEPLOYMENT_STORAGE_BUCKET=rivet-release-gate',
        '-e',
        'RIVET_WEB_ASSETS_INSTALLATION=provenance-fixture',
        '-e',
        'RIVET_DEPLOYMENT_STORAGE_REGION=us-east-1',
        '-e',
        'RIVET_DEPLOYMENT_STORAGE_FORCE_PATH_STYLE=true',
        '-e',
        'RIVET_DEPLOYMENT_STORAGE_ACCESS_KEY_ID=rivet-history',
        '-e',
        'RIVET_DEPLOYMENT_STORAGE_ACCESS_KEY=local-verification-only',
        '--entrypoint',
        'node',
        readerImage,
        '/fixture/web-fixture.mjs',
        mode,
        ...args,
      ),
    );
  const oldWeb = await runWeb('publish', oldRoot);
  let selectedWebRoot = oldRoot;
  // The exact production node -e command resolves these normal Node modules.
  // No alternate collector, patched loader or reconstructed snapshot is used.
  for (const [name, exportNames] of [
    ['pg', 'Client'],
    ['@aws-sdk/client-s3', 'S3Client, ListObjectsV2Command, ListBucketsCommand'],
  ] as const) {
    const dependency = path.join(directory, 'node_modules', name);
    await fs.mkdir(dependency, { recursive: true });
    await fs.writeFile(path.join(dependency, 'package.json'), JSON.stringify({ main: 'index.cjs' }));
    await build({
      stdin: {
        contents: 'export { ' + exportNames + ' } from ' + JSON.stringify(name) + ';',
        resolveDir: path.join(runtimeTestRepo, 'packages/studio-server-api'),
        sourcefile: 'reader-dependency.mjs',
        loader: 'js',
      },
      bundle: true,
      platform: 'node',
      format: 'cjs',
      target: 'node24',
      outfile: path.join(dependency, 'index.cjs'),
      external: ['pg-native'],
    });
  }
  const executeMetadataCommand = async (
    _target: string,
    command: string[],
    options: { container: string; maxOutputBytes?: number; onStderr?: (chunk: Buffer) => void },
  ) => {
    const result = await runLocalCommand(
      'docker',
      [
        'run',
        '--rm',
        '--name',
        readerName,
        '--label',
        'rivet.provenance.operation=' + token,
        ...managedHistoryDockerLabels(),
        '--network',
        options.container === 'backend' ? network : 'none',
        '--mount',
        'type=bind,source=' + directory + ',target=/fixture,readonly',
        ...(options.container === 'web'
          ? ['--mount', 'type=bind,source=' + selectedWebRoot + ',target=/app/dist,readonly']
          : []),
        '--workdir',
        '/fixture',
        '-e',
        'RIVET_DEPLOYMENT_DATABASE_HOST=release-gate-postgres',
        '-e',
        'RIVET_DEPLOYMENT_DATABASE_NAME=rivet',
        '-e',
        'RIVET_DEPLOYMENT_DATABASE_USERNAME=postgres',
        '-e',
        'RIVET_DEPLOYMENT_STORAGE_ENDPOINT=http://release-gate-minio:9000',
        '-e',
        'RIVET_DEPLOYMENT_STORAGE_BUCKET=rivet-release-gate',
        '-e',
        'RIVET_DEPLOYMENT_STORAGE_REGION=us-east-1',
        '-e',
        'RIVET_DEPLOYMENT_STORAGE_ACCESS_KEY_ID=rivet-history',
        '-e',
        'RIVET_DEPLOYMENT_STORAGE_ACCESS_KEY=local-verification-only',
        '-e',
        'RIVET_WEB_ASSETS_INSTALLATION=provenance-fixture',
        '--entrypoint',
        command[0]!,
        readerImage,
        ...command.slice(1),
      ],
      {
        capture: true,
        timeoutMs: 120_000,
        maxOutputBytes: options.maxOutputBytes ?? 1024 * 1024,
        onOutput: (chunk: Buffer, stream: string) => {
          if (stream === 'stderr') options.onStderr?.(chunk);
        },
      },
    );
    assert.equal(result.exitCode, 0, 'Owned ' + options.container + ' metadata process failed');
    return result.stdout;
  };
  const readerWarnings: Buffer[] = [];
  await executeMetadataCommand(
    'fixture-stderr-control',
    ['node', '-e', "process.stderr.write('reader-warning-control')"],
    {
      container: 'web',
      onStderr: (chunk) => readerWarnings.push(chunk),
    },
  );
  assert.equal(
    Buffer.concat(readerWarnings).toString(),
    'reader-warning-control',
    'Fixture must forward reader stderr',
  );
  const newBackend = async () => {
    const backend = new ManagedWorkflowBackend(config, undefined, { migrationMode: 'verify' });
    backends.push(backend);
    await backend.initialize();
    return backend;
  };
  const backend = await newBackend();
  // Reproduce the retained staging failure with real telemetry volume. These
  // observations already have no ownership/preservation authority; collection
  // must not read them into the protected-data row or byte budgets.
  await pool.query(`INSERT INTO resource_monitoring_minutes
    (installation,incarnation,bucket_at,revision,samples,summary)
    SELECT 'provenance-observation-fixture','fixture',n,1,'[]'::jsonb,'{}'::jsonb
    FROM generate_series(1,10001) AS n`);
  // Real scanners can populate this before the next retained recovery. These
  // diagnostic keys must never become artifact ownership or cleanup authority.
  await pool.query(`INSERT INTO managed_reconciliation_findings
    (domain,kind,subject_key,last_observed_generation)
    VALUES
      ('workflows','unreferenced-object-candidate','provenance-finding/retained-one',1),
      ('workflows','missing-referenced-object','provenance-finding/retained-two',1),
      ('evaluations','recording-without-run','provenance-finding/retained-three',1)`);
  const registry = await retained({ after: (fn: () => unknown) => fixtureCleanup.push(fn) });
  // Image identities are owned fixture inputs, not inferred by the reader stub.
  const imageInputs = {
    previous: {
      images: {
        web: { repository: 'registry.test/web', digest: 'sha256:' + 'a'.repeat(64) },
        api: { repository: 'registry.test/api', digest: 'sha256:' + 'a'.repeat(64) },
      },
    },
    candidate: {
      images: {
        web: { repository: 'registry.test/web', digest: 'sha256:' + 'b'.repeat(64) },
        api: { repository: 'registry.test/api', digest: 'sha256:' + 'b'.repeat(64) },
      },
    },
  };
  const makeOwner = (id: string, predecessor?: string) => registry.make(id, predecessor, imageInputs);
  const state = makeOwner('rivet-q-123-1');
  registry.publishJanitorHealth();
  await state.arm(actor);
  await state.namespace({ create: true });
  const initialScope = (await state.read()).record;
  const imageReference = (image: { repository: string; digest: string }) => image.repository + '@' + image.digest;
  const metadataTransport = stagingProvenanceFixture({
    namespace: initialScope.namespace,
    namespaceUid: initialScope.namespaceUid,
    release: initialScope.release,
    webImage: imageReference(state.operation.previous.images.web),
    backendImage: imageReference(state.operation.previous.images.api),
    exec: executeMetadataCommand,
  });
  const readState = (owner: { read(): Promise<unknown>; namespace(): Promise<unknown> } = state) =>
    readStagingDataProvenance({
      read: () => owner.read(),
      namespace: () => owner.namespace(),
      api: metadataTransport.api,
    });
  const operationId = state.operation.operationId;
  const folder = await backend.createWorkflowFolderItem(operationId, '');
  const created = await backend.createWorkflowProjectItem(folder.relativePath, 'History');
  const original = await backend.loadHostedProject(created.absolutePath);
  // Compare the qualification parser with actual application key producers,
  // including legacy names and both maintenance generation forms.
  for (const key of [
    createRevisionBlobKey(created.id, randomUUID(), 'project'),
    createRevisionBlobKey(created.id, randomUUID(), 'dataset'),
    createRecordingBlobKey(created.id, Date.now() + '-' + randomUUID(), 'recording'),
    createRecordingBlobKey(created.id, randomUUID(), 'replay-project'),
    createRecordingBlobKey(created.id, randomUUID(), 'replay-dataset'),
    createRecordingTraceGenerationKey(created.id, randomUUID()),
    createRecordingProjectSnapshotKey(created.id),
  ]) {
    if (!key.includes('/recording-project-snapshots/'))
      assert.equal(stagingArtifactIdentity('workflows/' + key)?.project, created.id);
    for (const encoding of ['identity', 'gzip', 'br'] as const) {
      const prepared = await prepareManagedTextArtifact(key, 'fixture contents', encoding);
      assert.equal(stagingArtifactIdentity('workflows/' + prepared.descriptor.key)?.project, created.id);
    }
  }
  const [project] = deserializeProject(
    await fs.readFile(
      path.join(runtimeTestRepo, 'deploy/studio-server/scripts/fixtures/managed-release-gate.rivet-project'),
      'utf8',
    ),
  );
  project.metadata.id = created.id as typeof project.metadata.id;
  await backend.saveHostedProject({
    projectPath: created.absolutePath,
    contents: serializeProject(project) as string,
    datasetsContents: null,
    expectedRevisionId: original.revisionId,
  });
  const reviewed = async () => {
    const value = await backend.listWorkflowProjectWebApps(created.relativePath);
    return {
      expectedProjectId: value.projectId,
      expectedDraftRevisionId: value.draftRevisionId,
      expectedPublicationVersion: value.publicationVersion,
    };
  };
  await backend.publishWorkflowProjectWebApps(
    created.relativePath,
    [{ uiGraphId: 'release-gate-web-app', slug: 'reused-provenance-app' }],
    await reviewed(),
  );
  const published = await backend.listWorkflowProjectWebApps(created.relativePath);
  const actionId = randomUUID(),
    leaseId = randomUUID(),
    requestId = randomUUID();
  const actions = createPostgresRivetWebAppRunStore(pool);
  const action = await actions.createRun({
    componentId: 'release-gate-run-button',
    createdAt: Date.now(),
    hostId: 'provenance-fixture',
    leaseId,
    leaseDurationMs: 60_000,
    requestId,
    runId: actionId,
    ownerScope: `oauth:synthetic:published:reused-provenance-app:managed:${published.draftRevisionId}`,
  });
  assert.equal(action.created, true);
  await actions.appendEvent(actionId, leaseId, { type: 'action.accepted', requestId, runId: actionId });
  await actions.appendEvent(actionId, leaseId, {
    type: 'action.completed',
    requestId,
    runId: actionId,
    statePatch: {},
    storagePatch: {},
  });
  const persistRecording = async (fixture: string) => {
    const handle = await backend.evidence.begin({
      projectId: created.id,
      sourceProjectName: 'History',
      sourceProjectRelativePath: created.relativePath,
      endpointName: 'history',
      runKind: 'published',
      executionIdentity: { surface: 'workflow_endpoint', graphId: project.metadata.mainGraphId! },
    });
    await backend.evidence.outcome(handle, { state: 'succeeded', durationMs: 1 });
    await backend.evidence.persist(
      {
        sourceProject: project,
        sourceProjectPath: created.absolutePath,
        executedProject: project,
        executedAttachedData: {},
        executedDatasets: [],
        endpointName: 'history',
        recordingSerialized: JSON.stringify({ fixture }),
        runKind: 'published',
        status: 'succeeded',
        durationMs: 1,
        executionIdentity: { surface: 'workflow_endpoint', graphId: project.metadata.mainGraphId! },
      },
      handle,
    );
    return handle;
  };
  // Real retention is allowed only before the reviewed preservation reference.
  stage = 'retention-contract';
  const retentionContext = createManagedWorkflowContext(config, undefined, { migrationMode: 'verify' });
  fixtureCleanup.push(() => retentionContext.dispose());
  await retentionContext.initialize();
  let endpointLimit = 2;
  const retentionWorker = createManagedWorkflowMaintenance({
    pool: retentionContext.pool,
    blobStore: retentionContext.blobStore,
    config: { enabled: true, intervalMs: 3_600_000, leaseMs: 60_000, batchSize: 100 },
  });
  fixtureCleanup.push(() => retentionWorker.dispose());
  const retentionTask = createManagedRecordingRetentionTask({
    context: { ...retentionContext, maintenance: retentionWorker },
    getRecordingConfig: () => ({
      ...getWorkflowRecordingConfig(),
      ...QUALIFICATION_RETENTION_LIMITS,
      maxRunsPerEndpoint: endpointLimit,
      maxTotalBytes: 0,
    }),
  });
  let retentionPasses = 0;
  retentionWorker.registerTask('workflow-recording-retention', async (lease) => {
    await retentionTask(lease);
    retentionPasses++;
  });
  const runMaintenance = async () => {
    const previous = retentionPasses;
    await retentionWorker.runNow();
    assert.equal(retentionPasses, previous + 1, 'The real retention task must execute, not skip lease admission');
  };
  const retentionOldest = await persistRecording('retention-negative-oldest');
  await pool.query("UPDATE workflow_recordings SET created_at=NOW()-INTERVAL '1 minute' WHERE recording_id=$1", [
    retentionOldest.id,
  ]);
  const retentionBaseline = await readState();
  const retentionLater = [
    await persistRecording('retention-negative-newer'),
    await persistRecording('retention-negative-newest'),
  ];
  await runMaintenance();
  const afterRetention = await readState();
  assert.equal(
    afterRetention.tables.workflow_recordings.some(
      (row: { recording_id: string }) => row.recording_id === retentionOldest.id,
    ),
    false,
  );
  assert.throws(() => assertPreserved(retentionBaseline, afterRetention), /Preserved workflow_recordings/);
  const retentionChanges = assertPreserved(retentionBaseline, afterRetention, { allowCompletedRetention: true });
  assert.deepEqual(retentionChanges, {
    recordings: 1,
    projectSnapshots: 0,
    evidenceUpdates: 1,
    legacyEvidenceUpdates: 0,
  });
  const legacyBaseline = structuredClone(retentionBaseline);
  for (const row of legacyBaseline.tables.workflow_run_evidence) delete row.retentionHash;
  assert.equal(
    assertPreserved(legacyBaseline, afterRetention, { allowCompletedRetention: true }).legacyEvidenceUpdates,
    1,
  );
  const unrelatedEdit = structuredClone(afterRetention);
  const deletedEvidence = unrelatedEdit.tables.workflow_run_evidence.find(
    (row: { run_id: string }) => row.run_id === retentionOldest.id,
  );
  deletedEvidence.retentionHash = '0'.repeat(64);
  assert.throws(() => assertPreserved(retentionBaseline, unrelatedEdit, { allowCompletedRetention: true }), {
    code: 'ERR_ASSERTION',
  });
  assert.ok(
    (
      await pool.query(
        "SELECT 1 FROM managed_object_deletion_outbox WHERE domain='workflow-recording-retention' LIMIT 1",
      )
    ).rowCount,
  );
  for (const item of retentionLater) await backend.deleteWorkflowRecording(item.id);
  endpointLimit = QUALIFICATION_RETENTION_LIMITS.maxRunsPerEndpoint;
  await runMaintenance();
  const handle = await persistRecording('complete');
  const protectedBeforeTraffic = await readState();
  // Prove the whole lifecycle's maximum continuity volume, not just one run.
  // Refuse accidental growth before allocating an unbounded storage fixture.
  const volumeRuns = CI_RETAINED_MAX_TRAFFIC_SAMPLES;
  assert.ok(Number.isSafeInteger(volumeRuns) && volumeRuns > 0 && volumeRuns <= 1000);
  let nextVolumeRun = 1;
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      while (nextVolumeRun < volumeRuns) {
        const index = nextVolumeRun++;
        await persistRecording('volume-' + index);
      }
    }),
  );
  // Growing traffic used to exceed the default per-endpoint cap. The admitted
  // policy keeps the oldest protected recording, without stopping other tasks.
  await runMaintenance();
  const protectedAfterTraffic = await readState();
  assertPreserved(protectedBeforeTraffic, protectedAfterTraffic);
  assert.equal(protectedAfterTraffic.tables.workflow_recordings.length, volumeRuns);
  const expendable = await persistRecording('retire-before-capture');
  await backend.deleteWorkflowRecording(expendable.id);
  const rejectedProject = structuredClone(project);
  rejectedProject.metadata.description = 'Changed content from a stale editor';
  await assert.rejects(
    backend.saveHostedProject({
      projectPath: created.absolutePath,
      contents: serializeProject(rejectedProject) as string,
      datasetsContents: null,
      expectedRevisionId: original.revisionId,
      saveIntent: 'in-place',
    }),
    /Project has changed since it was opened/,
  );
  const retired = (
    await pool.query<{ object_key: string; domain: string }>(
      'SELECT object_key,domain FROM managed_object_deletion_outbox ORDER BY object_key',
    )
  ).rows;
  assert.ok(retired.some((row) => row.domain === 'workflow-precommit-blob-cleanup'));
  assert.ok(retired.some((row) => row.domain === 'workflow-recording-deletion'));
  assert.equal(
    (
      await findManagedWorkflowObjectReferences(
        pool,
        retired.map((row) => row.object_key),
      )
    ).size,
    0,
  );
  await state.change((record: Record<string, unknown>) =>
    Object.assign(record, {
      closed: true,
      acceptedWorkSettled: true,
      phase: 'settled',
      fixtureFolder: { namespaceId: folder.namespaceId, relativePath: folder.relativePath },
      fixtureCreations: [
        {
          kind: 'project',
          requestId: randomUUID(),
          receipt: {
            id: created.id,
            revisionId: published.draftRevisionId,
            relativePath: created.relativePath,
          },
        },
      ],
    }),
  );
  const record = (await state.read()).record;
  assert.equal(checkedRetainedDataHistory(record), null);
  const before = await readState();
  assert.deepEqual(before.tables.resource_monitoring_minutes, []);
  assert.deepEqual(before.tables.managed_reconciliation_findings, []);
  const oldAssets = before.webAssets;
  console.log(JSON.stringify({ stage: 'before-first-capture', retiredObjects: retired.length, liveReferences: 0 }));
  assertStagingDataProvenance(before, record, before);
  stage = 'provenance-baseline';
  assert.deepEqual(await captureStagingDataProvenance(state, directory, 'baseline', readState, { required: true }), {
    outcome: 'captured',
    phase: 'baseline',
  });
  const oldFileKey = assetPrefix + oldWeb.files.find((file: { name: string }) => file.name === 'app.js').sha256 + '.gz';
  const oldBytes = await (
    await s3.send(new GetObjectCommand({ Bucket: 'rivet-release-gate', Key: oldFileKey }))
  ).Body!.transformToByteArray();
  await runWeb('publish', newRoot);
  selectedWebRoot = newRoot;
  metadataTransport.web.spec.containers[0].image = imageReference(state.operation.candidate.images.web);
  const newAssets = (await readState()).webAssets;
  assert.ok(
    oldAssets.some((old: { key: string }) => !newAssets.some((current: { key: string }) => current.key === old.key)),
  );
  const unrelatedKey = assetPrefix + 'f'.repeat(64) + '.gz';
  await s3.send(new PutObjectCommand({ Bucket: 'rivet-release-gate', Key: unrelatedKey, Body: 'unowned fixture' }));
  try {
    const foreignAsset = await readState();
    await assert.rejects(
      async () => assertStagingDataProvenance(foreignAsset, (await state.read()).record, before),
      /Unreferenced staging object/,
    );
  } finally {
    await s3.send(new DeleteObjectCommand({ Bucket: 'rivet-release-gate', Key: unrelatedKey }));
  }
  // A settings write may refresh revision/encryption metadata without changing
  // its value. Fixture deletion neither owns nor removes this global record.
  const refreshedSetting = await settings.write({
    key: 'provenance-fixture',
    schemaVersion: 1,
    expectedRevision: initialSetting.revision,
    value: settingValue,
  });
  assert.deepEqual(refreshedSetting?.value, initialSetting.value);
  const settingsChanged = await readState();
  const settingsRecord = (await state.read()).record;
  assert.throws(
    () => assertStagingDataProvenance(settingsChanged, settingsRecord, before),
    /Changed app_settings configuration/,
  );
  const recordingKey = (
    await pool.query('SELECT recording_blob_key FROM workflow_recordings WHERE recording_id=$1', [handle.id])
  ).rows[0].recording_blob_key;
  const originalBytes = await (
    await s3.send(new GetObjectCommand({ Bucket: 'rivet-release-gate', Key: 'workflows/' + recordingKey }))
  ).Body!.transformToByteArray();
  assert.ok(originalBytes.length);
  let cleanupBackend = backend;
  const cleanupGate = {
    config: { baseUrl: 'https://synthetic.invalid', artifactsDir: directory },
    readStagingDataProvenance: readState,
    requestWorkflow: async (_base: string, route: string, options?: { body: string }) => {
      if (route === '/api/workflows/tree') return cleanupBackend.getTree();
      if (route.startsWith('/api/workflows/projects/web-apps?'))
        return cleanupBackend.listWorkflowProjectWebApps(
          new URL(route, 'https://synthetic.invalid').searchParams.get('relativePath')!,
        );
      const input = JSON.parse(options!.body);
      if (route === '/api/workflows/projects/web-apps/unpublish')
        return cleanupBackend.unpublishWorkflowProjectWebApp(input.relativePath, input.uiGraphId, input.preconditions);
      if (route === '/api/workflows/projects/unpublish')
        return cleanupBackend.unpublishWorkflowProjectItem(input.relativePath, input.preconditions);
      assert.equal(route, '/api/workflows/namespace/mutate');
      return input.command.itemType === 'project'
        ? cleanupBackend.deleteWorkflowProjectItem(input.command.relativePath)
        : cleanupBackend.deleteWorkflowFolderItem(input.command.relativePath);
    },
  };
  // A live, owned project is required by reset provenance. Exercise real
  // housekeeping before normal fixture removal, without relaxing that guard.
  const beforeMaintenance = await readState();
  const maintenanceRecord = {
    ...(await state.read()).record,
    dataProvenance: {
      baseline: { sha256: createHash('sha256').update(JSON.stringify(beforeMaintenance)).digest('hex') },
      settled: { sha256: createHash('sha256').update(JSON.stringify(beforeMaintenance)).digest('hex') },
    },
  };
  verifyResetData(maintenanceRecord, beforeMaintenance, beforeMaintenance, beforeMaintenance);
  await runMaintenance();
  const afterMaintenance = await readState();
  assertStagingDataProvenance(afterMaintenance, maintenanceRecord, beforeMaintenance);
  assert.throws(
    () => verifyResetData(maintenanceRecord, beforeMaintenance, beforeMaintenance, afterMaintenance),
    (error: unknown) => {
      assert.match((error as Error).message, /Staging data changed since settlement/);
      const maintenanceMismatch = resetDataDifference(error);
      assert.ok(maintenanceMismatch);
      assert.ok(
        maintenanceMismatch.tables.some((entry: { table: string }) => entry.table === 'managed_object_deletion_outbox'),
      );
      assert.ok(maintenanceMismatch.objects.removed > 0);
      console.log(JSON.stringify({ stage: 'live-maintenance-reset-control', difference: maintenanceMismatch }));
      return true;
    },
  );
  await removeOwnedFixtureFolder(state, cleanupGate, record);
  assert.equal((await settings.read('provenance-fixture'))?.revision, refreshedSetting?.revision);
  const history = checkedRetainedDataHistory((await state.read()).record);
  for (const row of retired) assert.ok(history.objects.includes('workflows/' + row.object_key));
  for (const asset of [...oldAssets, ...newAssets]) assert.ok(history.objects.includes(asset.key));
  const oldBytesAfter = await (
    await s3.send(new GetObjectCommand({ Bucket: 'rivet-release-gate', Key: oldFileKey }))
  ).Body!.transformToByteArray();
  assert.deepEqual(oldBytesAfter, oldBytes);
  assert.equal((await runWeb('read', newRoot, oldWeb.id)).text, "export const version = 'old';");
  await runMaintenance();
  for (const row of retired) {
    assert.equal(
      (await pool.query('SELECT status FROM managed_object_deletion_outbox WHERE object_key=$1', [row.object_key]))
        .rows[0].status,
      'completed',
    );
    await assert.rejects(
      s3.send(new GetObjectCommand({ Bucket: 'rivet-release-gate', Key: 'workflows/' + row.object_key })),
      (error: unknown) => (error as { name: string }).name === 'NoSuchKey',
    );
  }
  assert.equal((await pool.query('SELECT count(*)::int n FROM web_app_action_runs')).rows[0].n, 1);
  assert.equal((await pool.query('SELECT count(*)::int n FROM workflow_recordings')).rows[0].n, volumeRuns);
  const retainedBytes = await (
    await s3.send(new GetObjectCommand({ Bucket: 'rivet-release-gate', Key: 'workflows/' + recordingKey }))
  ).Body!.transformToByteArray();
  assert.deepEqual(retainedBytes, originalBytes);
  // This is the previously missing real boundary: history outlives its live owner.
  const after = await readState();
  const inventoryBytes = Buffer.byteLength(JSON.stringify(after));
  assert.ok(inventoryBytes <= 2 * 1024 * 1024, 'Maximum continuity volume must fit the existing inventory bound.');
  assert.equal(after.tables.web_app_action_runs[0].workflow_id, created.id);
  await state.application.finish({ healthy: true, dataCleaned: true, manifestDigest: 'sha256:' + 'b'.repeat(64) });
  await state.change((value: Record<string, unknown>) =>
    Object.assign(value, { cleanupVerified: true, phase: 'cleaned' }),
  );
  const next = makeOwner('rivet-q-124-1', 'sha256:' + 'b'.repeat(64));
  registry.publishJanitorHealth();
  await next.arm(actor);
  await next.namespace();
  const nextBackend = await newBackend();
  const nextFolder = await nextBackend.createWorkflowFolderItem(next.operation.operationId, '');
  const nextProject = await nextBackend.createWorkflowProjectItem(nextFolder.relativePath, 'History');
  const nextLoaded = await nextBackend.loadHostedProject(nextProject.absolutePath);
  const nextDocument = structuredClone(project);
  nextDocument.metadata.id = nextProject.id as typeof nextDocument.metadata.id;
  await nextBackend.saveHostedProject({
    projectPath: nextProject.absolutePath,
    contents: serializeProject(nextDocument) as string,
    datasetsContents: null,
    expectedRevisionId: nextLoaded.revisionId,
  });
  const nextDraft = await nextBackend.listWorkflowProjectWebApps(nextProject.relativePath);
  await nextBackend.publishWorkflowProjectWebApps(
    nextProject.relativePath,
    [{ uiGraphId: 'release-gate-web-app', slug: 'reused-provenance-app' }],
    {
      expectedProjectId: nextProject.id,
      expectedDraftRevisionId: nextDraft.draftRevisionId,
      expectedPublicationVersion: nextDraft.publicationVersion,
    },
  );
  const secondAction = {
    componentId: 'release-gate-run-button',
    createdAt: Date.now(),
    hostId: 'provenance-fixture',
    leaseId: randomUUID(),
    leaseDurationMs: 60_000,
    requestId: randomUUID(),
    runId: randomUUID(),
    ownerScope: `oauth:synthetic:published:reused-provenance-app:managed:${nextDraft.draftRevisionId}`,
  };
  assert.equal((await actions.createRun(secondAction)).created, true);
  await actions.appendEvent(secondAction.runId, secondAction.leaseId, {
    type: 'action.completed',
    requestId: secondAction.requestId,
    runId: secondAction.runId,
    statePatch: {},
    storagePatch: {},
  });
  await next.change((value: Record<string, unknown>) =>
    Object.assign(value, {
      fixtureFolder: { namespaceId: nextFolder.namespaceId, relativePath: nextFolder.relativePath },
      fixtureCreations: [{ kind: 'project', requestId: randomUUID(), receipt: nextProject }],
    }),
  );
  const reused = await readState(next);
  const nextRecord = (await next.read()).record;
  assertStagingDataProvenance(reused, nextRecord, reused);
  assert.equal(reused.tables.web_app_action_runs.length, 2);
  assert.equal(
    reused.tables.web_app_action_runs.find((row: { run_id: string }) => row.run_id === actionId).workflow_id,
    created.id,
  );
  await next.change((value: Record<string, unknown>) =>
    Object.assign(value, { closed: true, acceptedWorkSettled: true, phase: 'settled' }),
  );
  cleanupBackend = nextBackend;
  await removeOwnedFixtureFolder(next, cleanupGate, (await next.read()).record);
  await next.application.finish({ healthy: true, dataCleaned: true, manifestDigest: 'sha256:' + 'b'.repeat(64) });
  await next.change((value: Record<string, unknown>) =>
    Object.assign(value, { cleanupVerified: true, phase: 'cleaned' }),
  );
  const third = makeOwner('rivet-q-125-1', 'sha256:' + 'b'.repeat(64));
  registry.publishJanitorHealth();
  await third.arm(actor);
  await third.namespace();
  const thirdFolder = await nextBackend.createWorkflowFolderItem(third.operation.operationId, '');
  const thirdProject = await nextBackend.createWorkflowProjectItem(thirdFolder.relativePath, 'History');
  await third.change((value: Record<string, unknown>) =>
    Object.assign(value, {
      fixtureFolder: { namespaceId: thirdFolder.namespaceId, relativePath: thirdFolder.relativePath },
      fixtureCreations: [{ kind: 'project', requestId: randomUUID(), receipt: thirdProject }],
    }),
  );
  const thirdRecord = (await third.read()).record;
  const thirdSnapshot = await readState(third);
  assertStagingDataProvenance(thirdSnapshot, thirdRecord, thirdSnapshot);
  assert.equal(thirdSnapshot.tables.web_app_action_runs.length, 2);
  const foreignRecordingId = randomUUID();
  await pool.query(
    `INSERT INTO workflow_recordings SELECT
    (jsonb_populate_record(NULL::workflow_recordings, to_jsonb(r) || jsonb_build_object('recording_id',$2::text))).*
    FROM workflow_recordings r WHERE recording_id=$1`,
    [handle.id, foreignRecordingId],
  );
  const foreign = await readState(third);
  assert.throws(
    () => assertStagingDataProvenance(foreign, thirdRecord, thirdSnapshot),
    /Foreign workflow_recordings row/,
  );
  // The actual failed-bootstrap/partial-prepare transition, through native
  // PostgreSQL/MinIO inventory, original fixture cleanup and the real next claim.
  await pool.query('DELETE FROM workflow_recordings WHERE recording_id=$1', [foreignRecordingId]);
  const thirdDraft = await nextBackend.listWorkflowProjectWebApps(thirdProject.relativePath);
  await third.change((value: any) => {
    value.closed = true;
    value.acceptedWorkSettled = true;
    value.phase = 'cleaned';
    value.cleanupVerified = true;
    value.testPhases = { prepare: { state: 'intent' } };
    value.workers = [{ id: 'partial-prepare', phase: 'prepare', closed: true, failed: true }];
    value.fixtureCreations[0].receipt.revisionId = thirdDraft.draftRevisionId;
    value.retainedCleanup = { phase: 'quarantined', healthy: false, dataCleaned: false };
  });
  await third.application.finish({ healthy: false, dataCleaned: false, manifestDigest: 'sha256:' + 'b'.repeat(64) });
  const failed = await third.read();
  const hashFailed = qualificationHash(failed.record);
  const importSnapshot = await readState(third);
  const deletedVm = stagingVmDeletionFixture({
    writer: failed.record.actor,
    node: failed.record.actorNode,
    settings: { ...third.settings, clusterName: 'staging' },
  });
  const writerExit = await deletedVm.run();
  const stores = ['release-gate-minio', 'release-gate-postgres'].map((name) => ({
    name,
    claimUid: name + '-fixture',
    volumeUid: name + '-fixture-volume',
  }));
  const bootstrap = (await state.read()).object;
  const plan = planRetainedReuse({
    original: failed,
    current: await third.application.read(),
    bootstrap,
    snapshot: importSnapshot,
    stores,
    writerExit,
    lockGeneration: '123',
  });
  const journal = await maintenanceJournal(registry.api, third.settings.controlNamespace, plan, { create: true });
  let locked = true;
  stage = 'legacy-recovery';
  let idleAdmitted = false;
  const restored = await executeRetainedReuse({
    plan,
    original: third,
    application: third.application,
    bootstrap,
    beforeSnapshot: importSnapshot,
    journal,
    gate: {
      ...cleanupGate,
      requestWorkflow: async (...args: Parameters<typeof cleanupGate.requestWorkflow>) => {
        if (args[2]) assert.equal(idleAdmitted, true, 'Admission must precede real fixture mutations');
        return cleanupGate.requestWorkflow(...args);
      },
    },
    approval: {
      approved: true,
      planHash: qualificationHash(plan),
      preserveAllRecordings: true,
      newDeployment: false,
      startsAt: new Date(Date.now() - 1000).toISOString(),
      expiresAt: new Date(Date.now() + 600000).toISOString(),
    },
    readData: readState,
    readStores: async () => stores,
    assertOriginal: async () => assert.equal(qualificationHash((await third.read()).record), hashFailed),
    assertWriterExit: (proof: unknown) =>
      proveStagingWriterExit(deletedVm.api, failed.record.actor, failed.record.actorNode, proof, deletedVm.verify),
    assertLock: async () => assert.ok(locked),
    releaseLock: async () => {
      locked = false;
    },
    assertLockReleased: async () => assert.equal(locked, false),
    inspectIdle: async (maintenanceState: typeof third) => {
      const current = await maintenanceState.read();
      assertRetainedPreparationOrigin(current.object, current.record);
      assert.equal(current.record.cleanupOwner.uid, (await journal.read()).object.metadata.uid);
      idleAdmitted = true;
    },
    restoreIdle: async () => assert.equal(idleAdmitted, true),
    releaseGuards: async () => {},
    verifyReady: async () => {},
  });
  assert.equal(restored.outcome, 'reusable');
  assert.equal(idleAdmitted, true);
  assert.equal(qualificationHash((await third.read()).record), hashFailed, 'Recovery must preserve the failed record');
  // Exercise the same independent verification entry as the CLI after ownership
  // has been released. Storage and preservation reads remain real; Kubernetes
  // secret lookup and public readiness remain the fixture's provider seams.
  const verificationSecrets: Record<string, Record<string, string>> = {
    'rivet-release-gate-postgres': { password: 'fixture-password' },
    'rivet-release-gate-object-storage': { accessKeyId: 'fixture-access', secretAccessKey: 'fixture-secret' },
    'rivet-release-gate-settings': { encryptionKey: 'fixture-encryption' },
    'rivet-release-gate-auth': { RIVET_KEY: 'fixture-key' },
  };
  const verifiedState = Object.create(third);
  verifiedState.api = {
    json: (method: string, url: string) => {
      assert.equal(method, 'GET', 'Independent verification cannot write Kubernetes');
      const name = url.slice(url.lastIndexOf('/') + 1),
        data = verificationSecrets[name];
      if (url.startsWith(`/api/v1/namespaces/${failed.record.namespace}/secrets/`) && data)
        return {
          metadata: { name, uid: name + '-uid' },
          data: Object.fromEntries(
            Object.entries(data).map(([key, value]) => [key, Buffer.from(value).toString('base64')]),
          ),
        };
      return third.api.json(method, url);
    },
  };
  verifiedState.application = Object.create(third.application);
  verifiedState.application.state = verifiedState;
  const independent = await verifyRetainedReuse({
    original: verifiedState,
    current: await third.application.read(),
    plan,
    reviewed: importSnapshot,
    assertOriginal: async () => assert.equal(qualificationHash((await third.read()).record), hashFailed),
    assertReleased: async () => assert.equal(locked, false),
    observeAccepted: async () => {},
    readData: readState,
    readStores: async () => stores,
    createContext: (assertFenced: () => Promise<unknown>) => {
      const context = new RetainedReuseContext(verifiedState, {
        directory,
        remaining: () => 120000,
        wait: async (_label: string, check: () => Promise<unknown>) => check(),
        kubeconfig: 'unused',
        token: async () => 'fixture-token',
        assertFenced,
      });
      context.verifyReady = async () => {};
      return context;
    },
  });
  assert.equal(independent.outcome, 'reusable');
  const fourth = makeOwner('rivet-q-126-1', 'sha256:' + 'b'.repeat(64));
  stage = 'recovered-next-owner';
  registry.publishJanitorHealth();
  await fourth.arm(actor);
  assertRetainedPreparationOrigin((await fourth.read()).object, (await fourth.read()).record);
  const fourthFolder = await nextBackend.createWorkflowFolderItem(fourth.operation.operationId, '');
  const fourthProject = await nextBackend.createWorkflowProjectItem(fourthFolder.relativePath, 'Recovered');
  await fourth.change((value: any) => {
    value.fixtureFolder = fourthFolder;
    value.fixtureCreations = [{ kind: 'project', requestId: randomUUID(), receipt: fourthProject }];
  });
  const recoveredData = await readState(fourth);
  assertStagingDataProvenance(recoveredData, (await fourth.read()).record, recoveredData);
  assert.equal(recoveredData.tables.workflow_recordings.length, volumeRuns);
  assert.deepEqual(
    await (
      await s3.send(new GetObjectCommand({ Bucket: 'rivet-release-gate', Key: 'workflows/' + recordingKey }))
    ).Body!.transformToByteArray(),
    originalBytes,
  );
  // The original failed-attempt recording must survive alongside all older owners.
  const fourthLoaded = await nextBackend.loadHostedProject(fourthProject.absolutePath);
  const fourthDocument = structuredClone(project);
  fourthDocument.metadata.id = fourthProject.id as typeof project.metadata.id;
  await nextBackend.saveHostedProject({
    projectPath: fourthProject.absolutePath,
    contents: serializeProject(fourthDocument) as string,
    datasetsContents: null,
    expectedRevisionId: fourthLoaded.revisionId,
  });
  const fourthDraft = await nextBackend.listWorkflowProjectWebApps(fourthProject.relativePath);
  await fourth.change((r: any) => {
    r.fixtureCreations[0].receipt.revisionId = fourthDraft.draftRevisionId;
  });
  const runtimeBefore = await settings.write({
    key: 'runtime limit',
    schemaVersion: 1,
    expectedRevision: null,
    value: { proxyReadTimeoutSeconds: 180 },
  });
  assert.ok(runtimeBefore);
  // Age only this fixture's metadata before sealing the baseline. Exercise the
  // real two-day metadata expiry after review, without expiring the recording.
  const agedEvidence = await pool.query(
    `UPDATE workflow_run_evidence SET upload_until=NOW()-INTERVAL '3 days',
     updated_at=NOW()-INTERVAL '3 days' WHERE run_id=$1 AND availability='available' RETURNING run_id`,
    [handle.id],
  );
  assert.equal(agedEvidence.rowCount, 1);
  const recordlessEvidence = await nextBackend.evidence.begin({
    projectId: fourthProject.id,
    sourceProjectName: 'Unavailable history',
    sourceProjectRelativePath: fourthProject.relativePath,
    endpointName: 'preserve-unavailable-history',
    runKind: 'published',
    executionIdentity: { surface: 'workflow_endpoint', graphId: fourthDocument.metadata.mainGraphId! },
  });
  await nextBackend.evidence.outcome(recordlessEvidence, { state: 'failed', durationMs: 1 });
  await nextBackend.evidence.unavailable(recordlessEvidence, 'capacity');
  const acknowledgedBaseline = await readState(fourth);
  const baselineHash = provenanceBytesHash(acknowledgedBaseline);
  // Exercise the actual timing: later setup can create owned projects after
  // prepare, but the archived baseline must never be recaptured to include them.
  for (const name of ['Background', 'Continuity', 'Browser']) {
    const later = await nextBackend.createWorkflowProjectItem(fourthFolder.relativePath, name);
    await fourth.change((r: any) => {
      r.fixtureCreations.push({ kind: 'project', requestId: randomUUID(), receipt: later });
    });
  }
  const runtimeAfter = await settings.write({
    key: 'runtime limit',
    schemaVersion: 1,
    expectedRevision: runtimeBefore.revision,
    value: { proxyReadTimeoutSeconds: 3600 },
  });
  assert.ok(runtimeAfter);
  const failedRun = await nextBackend.evidence.begin({
    projectId: fourthProject.id,
    sourceProjectName: 'Recovered',
    sourceProjectRelativePath: fourthProject.relativePath,
    endpointName: 'preserve-failed-attempt',
    runKind: 'published',
    executionIdentity: { surface: 'workflow_endpoint', graphId: fourthDocument.metadata.mainGraphId! },
  });
  await nextBackend.evidence.outcome(failedRun, { state: 'succeeded', durationMs: 1 });
  await nextBackend.evidence.persist(
    {
      sourceProject: fourthDocument,
      sourceProjectPath: fourthProject.absolutePath,
      executedProject: fourthDocument,
      executedAttachedData: {},
      executedDatasets: [],
      endpointName: 'preserve-failed-attempt',
      recordingSerialized: JSON.stringify({ fixture: 'original failed qualification' }),
      runKind: 'published',
      status: 'succeeded',
      durationMs: 1,
      executionIdentity: { surface: 'workflow_endpoint', graphId: fourthDocument.metadata.mainGraphId! },
    },
    failedRun,
  );
  await fourth.change((r: any) => {
    r.closed = true;
    r.phase = 'cleaned';
    r.cleanupVerified = true;
    r.acceptedWorkSettled = true;
    r.testPhases = { prepare: { state: 'acknowledged' }, upgrade: { state: 'intent' } };
    r.workers = [
      { id: 'prepare', phase: 'prepare', closed: true },
      { id: 'upgrade', phase: 'upgrade', closed: true, failed: true },
    ];
    r.dataProvenance = { baseline: { file: 'staging-data-baseline.json', sha256: baselineHash } };
    r.retainedCleanup = { phase: 'quarantined', healthy: false, dataCleaned: false };
  });
  await fourth.application.finish({ healthy: false, dataCleaned: false, manifestDigest: 'sha256:' + 'b'.repeat(64) });
  const fourthFailed = await fourth.read(),
    fourthHash = qualificationHash(fourthFailed.record);
  const preservedOrigin = structuredClone(fourthFailed.record.dataProvenanceOriginProof);
  const installed = { manifestDigest: 'sha256:' + 'b'.repeat(64), version: 2, valuesDigest: 'e'.repeat(64) };
  const inspectedCurrent = await fourth.application.read();
  const inspected = await inspectRetainedReuse({
    original: fourthFailed,
    current: inspectedCurrent,
    writerExit: { ...writerExit, writer: fourthFailed.record.actor, node: fourthFailed.record.actorNode },
    lockGeneration: '124',
    evidence: {
      read: async (name: string, options: any) => {
        assert.equal(name, fourth.operation.operationId + '/staging-data-baseline.json');
        assert.equal(options.sha256, baselineHash);
        return { bytes: Buffer.from(JSON.stringify(acknowledgedBaseline)) };
      },
    },
    readBootstrap: async () => assert.fail('Existing origin cannot be imported again'),
    readData: () => readState(fourth),
    readStores: async () => stores,
    inspectInstallation: async () => installed,
  });
  const evidenceBeforePending = (
    await pool.query('SELECT availability FROM workflow_run_evidence WHERE run_id=$1', [failedRun.id])
  ).rows[0];
  assert.ok(evidenceBeforePending);
  await pool.query("UPDATE workflow_run_evidence SET availability='pending' WHERE run_id=$1", [failedRun.id]);
  try {
    const pendingSnapshot = await readState(fourth);
    assert.equal(pendingSnapshot.pendingPersistence, 1);
    assert.throws(
      () =>
        planRetainedReuse({
          original: fourthFailed,
          current: { ...inspectedCurrent },
          snapshot: pendingSnapshot,
          baseline: acknowledgedBaseline,
          installation: installed,
          stores,
          writerExit: { ...writerExit, writer: fourthFailed.record.actor, node: fourthFailed.record.actorNode },
          lockGeneration: '124',
        }),
      /persistence is pending/,
    );
  } finally {
    await pool.query('UPDATE workflow_run_evidence SET availability=$2 WHERE run_id=$1', [
      failedRun.id,
      evidenceBeforePending.availability,
    ]);
  }
  stage = 'evidence-metadata-expiry';
  const reviewedBytes = JSON.stringify(inspected.snapshot);
  await nextBackend.evidence.recover();
  const afterEvidenceExpiry = await readState(fourth);
  assert.equal(
    afterEvidenceExpiry.tables.workflow_run_evidence.some((row: any) => row.run_id === handle.id),
    false,
  );
  assert.deepEqual(assertPreserved(inspected.snapshot, afterEvidenceExpiry), { absentEvidenceRows: 1 });
  const afterExpiryProof = assertRecoverySnapshot(afterEvidenceExpiry, (await fourth.read()).record, {
    baseline: acknowledgedBaseline,
    reviewed: inspected.snapshot,
  });
  assert.deepEqual(afterExpiryProof.preservation, { absentEvidenceRows: 1 });
  const missingRecordlessEvidence = structuredClone(afterEvidenceExpiry);
  missingRecordlessEvidence.tables.workflow_run_evidence =
    missingRecordlessEvidence.tables.workflow_run_evidence.filter((row: any) => row.run_id !== recordlessEvidence.id);
  assert.throws(
    () => assertPreserved(inspected.snapshot, missingRecordlessEvidence),
    /Preserved workflow_run_evidence/,
  );
  assert.equal(
    JSON.stringify(inspected.snapshot),
    reviewedBytes,
    'Metadata expiry cannot rewrite the reviewed snapshot',
  );
  console.log(JSON.stringify({ stage, absentEvidenceRows: 1, recordlessEvidencePreserved: true }));
  assert.equal(inspected.plan.protocol, 2);
  assert.equal(acknowledgedBaseline.tables.workflows.length, 1);
  assert.equal(inspected.snapshot.tables.workflows.length, 4);
  assert.equal(inspected.plan.configurationReview.kind, 'unattributed-runtime-limit-change');
  const missingOriginal = structuredClone(inspected.snapshot);
  missingOriginal.tables.workflow_recordings = missingOriginal.tables.workflow_recordings.filter(
    (row: { recording_id: string }) => row.recording_id !== handle.id,
  );
  assert.throws(() => assertPreserved(acknowledgedBaseline, missingOriginal), /Preserved workflow_recordings/);
  const recoveryJournal = await maintenanceJournal(registry.api, fourth.settings.controlNamespace, inspected.plan, {
    create: true,
  });
  locked = true;
  let applicationReplyLost = false;
  const originalChange = fourth.application.change.bind(fourth.application);
  fourth.application.change = async (...args: Parameters<typeof originalChange>) => {
    const result = await originalChange(...args);
    if (!applicationReplyLost) {
      applicationReplyLost = true;
      throw Error('Lost maintenance completion reply');
    }
    return result;
  };
  const preservedInput = {
    plan: inspected.plan,
    original: fourth,
    application: fourth.application,
    beforeSnapshot: inspected.snapshot,
    baseline: inspected.baseline,
    journal: recoveryJournal,
    gate: cleanupGate,
    approval: {
      approved: true,
      planHash: qualificationHash(inspected.plan),
      preserveAllRecordings: true,
      newDeployment: false,
      startsAt: new Date(Date.now() - 1000).toISOString(),
      expiresAt: new Date(Date.now() + 60000).toISOString(),
    },
    readData: (s: any) => readState(s ?? fourth),
    readStores: async () => stores,
    assertOriginal: async () => {
      assert.equal(qualificationHash((await fourth.read()).record), fourthHash);
    },
    assertWriterExit: (proof: unknown) =>
      proveStagingWriterExit(deletedVm.api, failed.record.actor, failed.record.actorNode, proof, deletedVm.verify),
    assertLock: async () => assert.equal(locked, true),
    releaseLock: async () => {
      locked = false;
    },
    assertLockReleased: async () => assert.equal(locked, false),
    inspectInstallation: async () => installed,
    inspectIdle: async () => {},
    restoreIdle: async () => {},
    releaseGuards: async () => {},
    verifyReady: async () => {},
  };
  await assert.rejects(executeRetainedReuse(preservedInput), /Lost maintenance completion reply/);
  assert.equal((await executeRetainedReuse(preservedInput)).outcome, 'reusable');
  assert.equal(qualificationHash((await fourth.read()).record), fourthHash);
  const completedFourth = await fourth.application.read();
  const fourthCompletion = retainedReuseCompletion(
    completedFourth,
    fourthFailed.record,
    fourthFailed.object.metadata.uid,
  );
  assert.ok(fourthCompletion);
  const verificationRecord = fourthCompletion.inheritance;
  const verifiedData = await readState({
    namespace: () => fourth.namespace(),
    read: async () => ({ object: fourthFailed.object, record: verificationRecord }),
  });
  assert.equal(
    assertRecoverySnapshot(verifiedData, verificationRecord, { reviewed: inspected.snapshot }).preservation
      .absentEvidenceRows,
    1,
  );
  assert.equal(JSON.stringify(inspected.snapshot), reviewedBytes);
  const drifted = structuredClone(verifiedData);
  drifted.tables.app_settings = [];
  assert.throws(
    () => assertRecoverySnapshot(drifted, verificationRecord, { reviewed: inspected.snapshot }),
    /configuration/,
  );
  const fifth = makeOwner('rivet-q-127-1', 'sha256:' + 'b'.repeat(64));
  registry.publishJanitorHealth();
  await fifth.arm(actor);
  await fifth.namespace();
  assertRetainedPreparationOrigin((await fifth.read()).object, (await fifth.read()).record);
  assert.deepEqual((await fifth.read()).record.dataProvenanceOriginProof, preservedOrigin);
  const fifthFolder = await nextBackend.createWorkflowFolderItem(fifth.operation.operationId, '');
  const fifthProject = await nextBackend.createWorkflowProjectItem(fifthFolder.relativePath, 'Next preparation');
  await fifth.change((r: any) => {
    r.fixtureFolder = fifthFolder;
    r.fixtureCreations = [{ kind: 'project', requestId: randomUUID(), receipt: fifthProject }];
  });
  const nextPreparationData = await readState(fifth);
  assertStagingDataProvenance(nextPreparationData, (await fifth.read()).record, nextPreparationData);
  assert.equal(nextPreparationData.tables.workflow_recordings.length, volumeRuns + 1);
  assert.equal((await pool.query('SELECT count(*)::int n FROM workflow_recordings')).rows[0].n, volumeRuns + 1);
  assert.equal(
    (await pool.query('SELECT count(*)::int n FROM workflow_recordings WHERE recording_id=$1', [failedRun.id])).rows[0]
      .n,
    1,
  );
  assert.deepEqual(
    await (
      await s3.send(new GetObjectCommand({ Bucket: 'rivet-release-gate', Key: 'workflows/' + recordingKey }))
    ).Body!.transformToByteArray(),
    originalBytes,
  );
  const acknowledgedRecoveryToNextOwner = {
    outcome: 'passed',
    preservedRecordings: volumeRuns + 1,
    failedOperationId: fourth.operation.operationId,
    nextOperationId: fifth.operation.operationId,
    originalRunRecordingPreserved: true,
    originPreserved: true,
    interruptedCompletionResumed: true,
    nextPreparationVerified: true,
  };
  const observationRows = Number(
    (
      await pool.query(
        "SELECT count(*) FROM resource_monitoring_minutes WHERE installation='provenance-observation-fixture'",
      )
    ).rows[0].count,
  );
  assert.equal(observationRows, 10001, 'Recovery must preserve the physical monitoring history');
  const findingRows = (
    await pool.query(`SELECT domain,kind,subject_key,last_observed_generation
    FROM managed_reconciliation_findings WHERE subject_key LIKE 'provenance-finding/%'
    ORDER BY subject_key`)
  ).rows;
  assert.deepEqual(
    findingRows,
    [
      {
        domain: 'workflows',
        kind: 'unreferenced-object-candidate',
        subject_key: 'provenance-finding/retained-one',
        last_observed_generation: '1',
      },
      {
        domain: 'evaluations',
        kind: 'recording-without-run',
        subject_key: 'provenance-finding/retained-three',
        last_observed_generation: '1',
      },
      {
        domain: 'workflows',
        kind: 'missing-referenced-object',
        subject_key: 'provenance-finding/retained-two',
        last_observed_generation: '1',
      },
    ],
    'Recovery and next-owner preparation must preserve reconciliation findings',
  );
  console.log(
    JSON.stringify({ stage: 'legacy-import-next-admission', outcome: 'passed', preservedRecordings: volumeRuns }),
  );
  console.log(
    JSON.stringify({
      contract: 'retained-data-provenance-v1',
      outcome: 'passed',
      actionId,
      recordingId: handle.id,
      volumeRuns,
      inventoryBytes,
      ownersVerified: 5,
      acknowledgedRecoveryToNextOwner,
      writerSettlementVerified: true,
      observationRows,
      recoveryToNextOwner: {
        outcome: 'passed',
        preservedRecordings: volumeRuns,
        failedOperationId: third.operation.operationId,
        nextOperationId: fourth.operation.operationId,
      },
      historyTables: Object.keys(after.tables).filter((table) => after.tables[table].length > 0),
    }),
  );
} catch (error) {
  failure = error;
  console.error(JSON.stringify({ stage, outcome: 'failed' }));
  console.error(error);
  if (storage) {
    try {
      console.error(JSON.stringify({ stage, diagnostics: await storage.diagnose() }));
    } catch (diagnosticError) {
      diagnosticErrors.push(diagnosticError);
    }
  }
} finally {
  const failures: unknown[] = [...diagnosticErrors];
  const close = async (fn: () => unknown) => {
    try {
      await fn();
    } catch (error) {
      failures.push(error);
    }
  };
  for (const backend of backends.reverse()) await close(() => backend.dispose());
  await close(() => pool?.end());
  s3?.destroy();
  for (const cleanup of fixtureCleanup.reverse()) await close(cleanup);
  await close(async () => {
    const id = await docker('ps', '-aq', '--filter', `name=^/${readerName}$`);
    if (id) {
      assert.equal(
        await docker('inspect', '--format', '{{index .Config.Labels "rivet.provenance.operation"}}', id),
        token,
      );
      await docker('rm', '-f', id);
    }
  });
  await close(() => storage?.close());
  if (networkCreated) await close(() => docker('network', 'rm', network));
  for (const [key, value] of Object.entries(previousEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await close(() => {
    assert.equal(path.dirname(directory), path.resolve(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('rivet-provenance-'));
    return fs.rm(directory, { recursive: true, force: true });
  });
  throwFixtureErrors(failure, failures, 'Provenance fixture failed');
}
