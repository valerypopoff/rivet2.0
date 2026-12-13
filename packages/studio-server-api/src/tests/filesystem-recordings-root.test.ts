import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import test from 'node:test';
import { configureAppSettingsBackendForTests } from '../app-settings/settings-repository.js';
import { observeFileReads } from './helpers/file-reads.js';
import { initializeMemoryAppSettings } from './helpers/memory-app-settings.js';
import { createWorkflowTestRoots, resetWorkflowTestRoots } from './helpers/workflow-fixtures.js';

// test-style: fixture-read: Reads generated index/project fixtures to exercise metadata errors and verify capture leaves source files unchanged.

const envKeys = [
  'RIVET_WORKSPACE_ROOT',
  'RIVET_WORKFLOWS_ROOT',
  'RIVET_WORKFLOW_RECORDINGS_ROOT',
  'RIVET_APP_DATA_ROOT',
] as const;

const previousEnv = new Map<string, string | undefined>();
for (const key of envKeys) {
  previousEnv.set(key, process.env[key]);
}

const { tempRoot, workflowsRoot, recordingsRoot, appDataRoot } = await createWorkflowTestRoots(
  'rivet-filesystem-recordings-root-',
);

process.env.RIVET_WORKSPACE_ROOT = tempRoot;
process.env.RIVET_WORKFLOWS_ROOT = workflowsRoot;
process.env.RIVET_WORKFLOW_RECORDINGS_ROOT = recordingsRoot;
process.env.RIVET_APP_DATA_ROOT = appDataRoot;

const workflowFs = await import('../routes/workflows/fs-helpers.js');
const { createWorkflowPublicationStateHashFromContents } = await import('../routes/workflows/publication.js');
const { createEndpointPublication } = await import('../routes/workflows/publication-policy.js');
const { getWorkflowProject } = await import('../routes/workflows/workflow-query.js');
const workflowRecordings = await import('../routes/workflows/recordings.js');
const workflowRecordingDb = await import('../routes/workflows/recordings-db.js');
const { writeRunRecordingsSettings } = await import('../routes/workflows/recordings-config.js');
const rivetNode = await import('@valerypopoff/rivet2-node');

// Seed the historical on-disk format, including the cached identity used by recording lookups.
async function createRecordingProject(name: string, endpointName?: string) {
  const root = await workflowFs.ensureWorkflowsRoot();
  const file = path.join(root, name + workflowFs.PROJECT_EXTENSION);
  const contents = workflowFs.createBlankProjectFile(name);
  await fs.writeFile(file, contents);
  if (endpointName) {
    const { versionId, publishedAt } = createEndpointPublication({ endpointName });
    await fs.writeFile(workflowFs.getPublishedWorkflowSnapshotPath(root, versionId), contents);
    await fs.writeFile(
      workflowFs.getWorkflowProjectSettingsPath(file),
      JSON.stringify({
        endpointName,
        publishedEndpointName: endpointName,
        publishedSnapshotId: versionId,
        publishedStateHash: createWorkflowPublicationStateHashFromContents(contents, null, endpointName),
        lastPublishedAt: publishedAt,
        publicationVersion: '1',
      }),
    );
  }
  return getWorkflowProject(root, file);
}

async function recordingWriter(sourceProjectPath: string, endpointName: string) {
  const [project, attachedData] = await rivetNode.loadProjectAndAttachedDataFromFile(sourceProjectPath);
  const workflowId = project.metadata.id;
  assert.ok(workflowId);
  type Recording = Parameters<typeof workflowRecordings.persistWorkflowExecutionRecording>[0];
  async function persist(overrides: Partial<Recording> = {}) {
    const id = await workflowRecordings.persistWorkflowExecutionRecording({
      workflowsRoot,
      sourceProject: project,
      sourceProjectPath,
      executedProject: project,
      executedAttachedData: attachedData,
      executedDatasets: [],
      endpointName,
      recordingSerialized: JSON.stringify({
        version: 1,
        recording: { recordingId: 'fixture', events: [], startTs: 1, finishTs: 1 },
        assets: {},
        strings: {},
      }),
      runKind: 'latest',
      status: 'succeeded',
      durationMs: 1,
      ...overrides,
    });
    assert.ok(id);
    return id;
  }
  return { workflowId, persist };
}

async function seedIndexedRecording(name: string, publishedEndpoint?: string) {
  const created = await createRecordingProject(name, publishedEndpoint);
  const { workflowId, persist } = await recordingWriter(created.absolutePath, publishedEndpoint ?? 'previous-endpoint');
  await persist({ runKind: 'published' });
  await workflowRecordings.flushWorkflowRecordingMaintenanceForTests();
  return workflowId;
}

async function resetFilesystemRoots(): Promise<void> {
  await workflowRecordings.resetWorkflowRecordingStorageForTests();
  await resetWorkflowTestRoots({ workflowsRoot, recordingsRoot, appDataRoot });
}

test.beforeEach(async () => {
  await resetFilesystemRoots();
  await initializeMemoryAppSettings();
});

test.after(async () => {
  await workflowRecordings.resetWorkflowRecordingStorageForTests();
  await configureAppSettingsBackendForTests(null);
  await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });

  for (const key of envKeys) {
    const previousValue = previousEnv.get(key);
    if (previousValue == null) {
      delete process.env[key];
    } else {
      process.env[key] = previousValue;
    }
  }
});

test('workflow and recordings roots initialize separately', async () => {
  await fs.rm(recordingsRoot, { recursive: true, force: true });
  await workflowFs.ensureWorkflowsRoot();
  const previousCodec = process.env.RIVET_RECORDINGS_COMPRESS;
  try {
    // A managed Brotli target may still read an old filesystem recording source.
    process.env.RIVET_RECORDINGS_COMPRESS = 'br';
    workflowRecordings.enableWorkflowRecordingMigrationCopyMode();
    await workflowRecordings.initializeWorkflowRecordingStorage(workflowsRoot);
  } finally {
    if (previousCodec === undefined) delete process.env.RIVET_RECORDINGS_COMPRESS;
    else process.env.RIVET_RECORDINGS_COMPRESS = previousCodec;
  }

  assert.equal(await workflowFs.pathExists(path.join(workflowsRoot, '.published')), true);
  assert.equal(await workflowFs.pathExists(path.join(workflowsRoot, '.recordings')), false);
  assert.equal(await workflowFs.pathExists(recordingsRoot), true);
});

test('filesystem recordings preserve optional target names and legacy traces without modifying the source project', async () => {
  const created = await createRecordingProject('RecordedTargetNames');
  const { workflowId, persist } = await recordingWriter(created.absolutePath, 'names');
  const before = await fs.readFile(created.absolutePath, 'utf8');
  const target = {
    nodeId: 'node',
    targetProjectId: 'child',
    targetVersion: 'latest',
    targetGraphId: 'graph',
    projectName: 'Original child',
    graphName: 'folder/Graph',
  };
  for (const named of [false, true]) {
    const serialized = JSON.stringify({
      version: 1,
      assets: {},
      strings: {},
      recording: {
        recordingId: 'fixture',
        startTs: 1,
        finishTs: 1,
        events: [
          {
            type: 'graphStart',
            ts: 1,
            data: {
              graphId: 'main',
              inputs: {},
              execution: { projectId: workflowId },
              ...(named ? { subgraphTargets: [target] } : {}),
            },
          },
        ],
      },
    });
    const id = await persist({ recordingSerialized: serialized });
    const restored = await workflowRecordings.readWorkflowRecordingArtifact(workflowsRoot, id, 'recording');
    assert.equal(restored, serialized);
  }
  assert.equal(await fs.readFile(created.absolutePath, 'utf8'), before);
});

test('filesystem run statistics exclude editor recordings without relying on execution surface', async () => {
  const created = await createRecordingProject('EditorStatistics');
  const { workflowId, persist } = await recordingWriter(created.absolutePath, 'editor-statistics');
  for (const [runKind, executionIdentity] of [
    ['published', { surface: 'workflow_endpoint' }],
    ['editor', undefined],
    ['editor', { surface: 'workflow_endpoint' }],
  ] as const) {
    await persist({
      runKind,
      durationMs: 10,
      executionIdentity,
      cost: { status: 'complete', knownCostUsd: 0.125 },
    });
  }
  await workflowRecordings.flushWorkflowRecordingMaintenanceForTests();
  const query = {
    target: { surface: 'endpoint' as const, workflowId },
    period: { from: new Date(Date.now() - 60_000).toISOString(), to: new Date(Date.now() + 60_000).toISOString() },
    runKind: 'both' as const,
    includeFailed: true,
    includeWarnings: true,
  };
  const rows = await workflowRecordingDb.listWorkflowRecordingStatisticsRows(
    query.period.from,
    query.period.to,
    query.target,
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.runKind, 'published');
  const statistics = await workflowRecordings.getWorkflowRunStatistics(workflowsRoot, query);
  assert.equal(statistics.current.runCount, 1);
  assert.equal(statistics.cost?.completeCount, 1);
  assert.equal(statistics.cost?.knownCostUsd, 0.125);
  assert.equal(
    (await workflowRecordings.listWorkflowRunStatisticsCatalog(workflowsRoot, 'endpoint')).targets[0]?.totalRuns,
    1,
  );
});

test('filesystem recordings keep logical start time even when the earlier run completes last', async () => {
  const created = await createRecordingProject('StartTime');
  const { workflowId, persist } = await recordingWriter(created.absolutePath, 'start-time');
  const starts = [new Date(Date.now() - 20_000).toISOString(), new Date(Date.now() - 40_000).toISOString()];
  const ids: string[] = [];
  for (const [index, status] of (['failed', 'succeeded'] as const).entries()) {
    const surface = index === 0 ? 'workflow_endpoint' : 'subgraph_project';
    ids.push(await persist({ createdAt: starts[index], status, executionIdentity: { surface } }));
  }
  await workflowRecordings.flushWorkflowRecordingMaintenanceForTests();
  assert.equal((await workflowRecordingDb.getWorkflowRecordingRunRow(ids[0]!))!.createdAt, starts[0]);
  assert.equal((await workflowRecordingDb.getWorkflowRecordingRunRow(ids[1]!))!.createdAt, starts[1]);
  assert.ok(
    Number(ids[1]!.split('-')[0]) > Date.parse(starts[1]!),
    'storage identity still belongs to persistence time',
  );
  const page = (offset: number) =>
    workflowRecordings.readFilesystemRecordingRunsForMigration(workflowsRoot, workflowId, offset, 1);
  assert.deepEqual(
    [...(await page(0)), ...(await page(1))].map((run) => [run.id, run.status, run.executionIdentity?.surface]),
    [
      [ids[0], 'failed', 'workflow_endpoint'],
      [ids[1], 'succeeded', 'subgraph_project'],
    ],
  );
});

test('deleting a recording checks remaining history without materializing row arrays', async (t) => {
  const created = await createRecordingProject('BoundedDelete');
  const { workflowId, persist } = await recordingWriter(created.absolutePath, 'bounded-delete');
  const ids: string[] = [];
  for (const surface of ['workflow_endpoint', 'subgraph_project'] as const) {
    const id = await persist({
      status: surface === 'workflow_endpoint' ? 'succeeded' : 'failed',
      executionIdentity: { surface },
    });
    ids.push(id);
  }

  // Drain persistence-triggered retention so the spy measures deletion only.
  await workflowRecordings.flushWorkflowRecordingMaintenanceForTests();

  const allRows = t.mock.method(StatementSync.prototype, 'all');
  const recordingRowArrays = () => allRows.mock.calls.filter((call) => call.arguments[0] === workflowId);
  await workflowRecordings.deleteWorkflowRecording(workflowsRoot, ids[0]!);
  assert.deepEqual(recordingRowArrays(), []);
  // A remaining failed child recording still counts as retained history.
  assert.ok(await workflowRecordingDb.getWorkflowRecordingRunRow(ids[1]!));
  assert.equal(await workflowFs.pathExists(path.join(recordingsRoot, workflowId)), true);
  await workflowRecordings.deleteWorkflowRecording(workflowsRoot, ids[1]!);
  assert.deepEqual(recordingRowArrays(), []);
  assert.equal(await workflowRecordingDb.getWorkflowRecordingRunRow(ids[1]!), null);
  allRows.mock.restore();
  assert.equal((await workflowRecordingDb.listWorkflowRecordingWorkflowStatsRows()).length, 0);
  assert.equal(await workflowFs.pathExists(path.join(recordingsRoot, workflowId)), false);
});

test('recordings catalog reuses cached project IDs without reopening unpublished projects', async (t) => {
  const draft = await createRecordingProject('CachedDraft');
  const published = await createRecordingProject('CachedPublished', 'cached-published');
  assert.ok(draft.projectMetadataId);
  assert.ok(published.projectMetadataId);

  const reads = observeFileReads(t);

  for (let attempt = 0; attempt < 2; attempt++) {
    const catalog = await workflowRecordings.listWorkflowRecordingWorkflows(workflowsRoot);
    assert.deepEqual(
      catalog.workflows.map((workflow) => workflow.workflowId),
      [published.projectMetadataId],
    );
    assert.equal(catalog.workflows[0]?.totalRuns, 0);
    assert.equal(catalog.workflows[0]?.project.settings.status, 'published');
    assert.equal(catalog.workflows[0]?.project.stats, undefined);
  }

  assert.equal(reads.filter((file) => file === draft.absolutePath).length, 0);
  // Publication status still hashes the current source, but there is no second
  // full-project read/deserialization just to retrieve its already cached ID.
  assert.equal(reads.filter((file) => file === published.absolutePath).length, 2);
});

test('recordings catalog resolves project identity when metadata cache writes are denied', async (t) => {
  const published = await createRecordingProject('Read-only catalog', 'read-only-catalog');
  assert.ok(published.projectMetadataId);
  const cachePath = workflowFs.getWorkflowProjectStatsPath(published.absolutePath);
  await fs.rm(cachePath);
  const writeFile = fs.writeFile;
  let deniedWrites = 0;
  let code = 'EROFS';
  t.mock.method(fs, 'writeFile', (...args: Parameters<typeof fs.writeFile>) => {
    if (args[0] === cachePath) {
      deniedWrites++;
      return Promise.reject(Object.assign(new Error('Cache write denied'), { code }));
    }
    return Reflect.apply(writeFile, fs, args);
  });

  for (code of ['EROFS', 'EACCES']) {
    const catalog = await workflowRecordings.listWorkflowRecordingWorkflows(workflowsRoot);
    assert.deepEqual(
      catalog.workflows.map((workflow) => workflow.workflowId),
      [published.projectMetadataId],
    );
    await assert.rejects(fs.stat(cachePath), { code: 'ENOENT' });
  }
  assert.equal(deniedWrites, 2);
});

async function indexPreviousLocation(workflowId: string) {
  await workflowRecordingDb.upsertWorkflowRecordingWorkflow({
    workflowId,
    sourceProjectMetadataId: workflowId,
    sourceProjectPath: path.join(workflowsRoot, 'PreviousLocation.rivet-project'),
    sourceProjectRelativePath: 'PreviousLocation.rivet-project',
    sourceProjectName: 'PreviousLocation',
    updatedAt: new Date().toISOString(),
  });
}

test('recordings catalog keeps moved recordings with their cached owner when the old path is reused', async (t) => {
  const created = await createRecordingProject('MovedCachedProject');
  assert.ok(created.projectMetadataId);
  const { persist } = await recordingWriter(created.absolutePath, 'previous-location');
  await persist();
  await indexPreviousLocation(created.projectMetadataId);

  const reads = observeFileReads(t);
  const catalog = await workflowRecordings.listWorkflowRecordingWorkflows(workflowsRoot);
  assert.equal(catalog.workflows.length, 1);
  assert.equal(catalog.workflows[0]?.workflowId, created.projectMetadataId);
  assert.equal(catalog.workflows[0]?.project.absolutePath, created.absolutePath);
  assert.equal(catalog.workflows[0]?.project.settings.status, 'unpublished');
  assert.equal(catalog.workflows[0]?.totalRuns, 1);
  assert.ok(catalog.workflows[0]?.latestRunAt);
  assert.equal(catalog.totals?.totalRuns, 1);
  assert.equal(reads.filter((file) => file === created.absolutePath).length, 0);

  const replacement = await createRecordingProject('PreviousLocation', 'replacement');

  const updated = await workflowRecordings.listWorkflowRecordingWorkflows(workflowsRoot);
  assert.deepEqual(
    updated.workflows.map((item) => [item.project.relativePath, item.workflowId, item.totalRuns]),
    [
      [created.relativePath, created.projectMetadataId, 1],
      [replacement.relativePath, replacement.projectMetadataId, 0],
    ],
  );
  assert.equal(updated.totals?.totalRuns, 1);
  assert.equal(reads.filter((file) => file === created.absolutePath).length, 0);
});

test('recordings catalog loads a moved project once when its identity cache is missing or unusable', async (t) => {
  const created = await createRecordingProject('ColdCachedProject');
  assert.ok(created.projectMetadataId);
  await workflowRecordings.initializeWorkflowRecordingStorage(workflowsRoot);
  await indexPreviousLocation(created.projectMetadataId);

  const cachePath = workflowFs.getWorkflowProjectStatsPath(created.absolutePath);
  const cache = JSON.parse(await fs.readFile(cachePath, 'utf8'));
  const reads = observeFileReads(t);
  for (const [state, contents] of [
    ['missing', null],
    ['missing ID', JSON.stringify({ ...cache, projectMetadataId: null })],
    ['stale', JSON.stringify({ ...cache, fileSize: cache.fileSize + 1 })],
    ['corrupt', '{'],
  ] as const) {
    if (contents === null) await fs.unlink(cachePath);
    else await fs.writeFile(cachePath, contents, 'utf8');
    reads.length = 0;
    const catalog = await workflowRecordings.listWorkflowRecordingWorkflows(workflowsRoot);
    assert.equal(catalog.workflows[0]?.workflowId, created.projectMetadataId);
    assert.equal(reads.filter((file) => file === created.absolutePath).length, 1, state);
  }
});

test('recordings catalog refreshes source and dataset revisions while preserving cached identity', async (t) => {
  const created = await createRecordingProject('EditedCachedProject', 'edited-cached-project');
  assert.ok(created.projectMetadataId);
  const initial = await workflowRecordings.listWorkflowRecordingWorkflows(workflowsRoot);
  let previousRevision = initial.workflows[0]?.project.revisionId;
  assert.ok(previousRevision);
  const reads = observeFileReads(t);

  for (const change of ['project', 'dataset']) {
    if (change === 'project') {
      await fs.appendFile(created.absolutePath, '\n# changed draft\n', 'utf8');
    } else {
      await fs.writeFile(
        workflowFs.getWorkflowDatasetPath(created.absolutePath),
        rivetNode.serializeDatasets([]),
        'utf8',
      );
    }
    reads.length = 0;
    const catalog = await workflowRecordings.listWorkflowRecordingWorkflows(workflowsRoot);
    const summary = catalog.workflows[0];
    assert.equal(summary?.workflowId, created.projectMetadataId, change);
    assert.equal(summary?.project.settings.status, 'unpublished_changes', change);
    assert.notEqual(summary?.project.revisionId, previousRevision, change);
    // One publication hash read and one index-cache rebuild; never a third read
    // for ID lookup. The next catalog request should use the rebuilt cache.
    assert.equal(reads.filter((file) => file === created.absolutePath).length, 2, change);
    previousRevision = summary?.project.revisionId;
    reads.length = 0;
    const warmCatalog = await workflowRecordings.listWorkflowRecordingWorkflows(workflowsRoot);
    assert.equal(warmCatalog.workflows[0]?.project.revisionId, previousRevision, change);
    assert.equal(reads.filter((file) => file === created.absolutePath).length, 1, change);
  }
});

test('recordings catalog preserves the recording-index identity for an indexed project path', async () => {
  const created = await createRecordingProject('IndexedIdentity');
  await workflowRecordings.initializeWorkflowRecordingStorage(workflowsRoot);
  const historicalId = 'indexed-historical-workflow-id';
  await workflowRecordingDb.upsertWorkflowRecordingWorkflow({
    workflowId: historicalId,
    sourceProjectMetadataId: historicalId,
    sourceProjectPath: created.absolutePath,
    sourceProjectRelativePath: created.relativePath,
    sourceProjectName: 'IndexedIdentity',
    updatedAt: new Date().toISOString(),
  });

  const catalog = await workflowRecordings.listWorkflowRecordingWorkflows(workflowsRoot);
  assert.equal(catalog.workflows.length, 1);
  assert.equal(catalog.workflows[0]?.workflowId, historicalId);
  assert.equal(catalog.workflows[0]?.project.projectMetadataId, created.projectMetadataId);
});

test('recording index migrates from WAL to volume-compatible rollback journaling', async () => {
  const databasePath = path.join(appDataRoot, 'recordings.sqlite');
  await fs.mkdir(appDataRoot, { recursive: true });

  const legacyDatabase = new DatabaseSync(databasePath);
  legacyDatabase.exec('PRAGMA journal_mode = WAL; CREATE TABLE legacy_recordings (id TEXT PRIMARY KEY);');
  legacyDatabase.close();

  await workflowRecordings.initializeWorkflowRecordingStorage(workflowsRoot);

  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const journalMode = database.prepare('PRAGMA journal_mode').get<{ journal_mode: string }>();
    assert.ok(journalMode);
    assert.equal(journalMode.journal_mode, 'delete');
  } finally {
    database.close();
  }
});

test('recording bundle index insertion rolls back the workflow row when the run insert fails', async () => {
  const workflowId = 'atomic-recording-workflow';
  const createdAt = new Date().toISOString();

  await assert.rejects(
    workflowRecordingDb.upsertWorkflowRecordingBundle(
      {
        workflowId,
        sourceProjectMetadataId: workflowId,
        sourceProjectPath: path.join(workflowsRoot, 'Atomic.rivet-project'),
        sourceProjectRelativePath: 'Atomic.rivet-project',
        sourceProjectName: 'Atomic',
        updatedAt: createdAt,
      },
      {
        id: 'atomic-recording-run',
        workflowId: 'missing-workflow',
        createdAt,
        runKind: 'published',
        status: 'succeeded',
        durationMs: 1,
        endpointNameAtExecution: 'atomic',
        bundlePath: path.join(recordingsRoot, workflowId, 'atomic-recording-run'),
        encoding: 'identity',
        hasReplayDataset: false,
        recordingCompressedBytes: 1,
        recordingUncompressedBytes: 1,
        projectCompressedBytes: 1,
        projectUncompressedBytes: 1,
        datasetCompressedBytes: 0,
        datasetUncompressedBytes: 0,
      },
    ),
  );

  const indexedWorkflows = await workflowRecordingDb.listWorkflowRecordingWorkflowStatsRows();
  assert.equal(
    indexedWorkflows.some((workflow) => workflow.workflowId === workflowId),
    false,
  );
});

test('recording index rebuild keeps workflow metadata from the newest bundle', async () => {
  const workflowId = 'workflow-metadata-order';
  const workflowRoot = path.join(recordingsRoot, workflowId);
  const writeBundleMetadata = async (
    bundleName: string,
    createdAt: string,
    sourceProjectName: string,
  ): Promise<void> => {
    const bundlePath = path.join(workflowRoot, bundleName);
    await fs.mkdir(bundlePath, { recursive: true });
    await fs.writeFile(
      path.join(bundlePath, 'metadata.json'),
      `${JSON.stringify({
        version: 2,
        id: bundleName,
        workflowId,
        sourceProjectMetadataId: workflowId,
        sourceProjectName,
        sourceProjectPath: path.join(workflowsRoot, `${sourceProjectName}.rivet-project`),
        sourceProjectRelativePath: `${sourceProjectName}.rivet-project`,
        endpointNameAtExecution: 'metadata-order',
        createdAt,
        cost: bundleName === 'a-newer' ? { status: 'complete', knownCostUsd: 0.125 } : undefined,
        runKind: 'published',
        status: 'succeeded',
        durationMs: 1,
        encoding: 'identity',
        hasReplayDataset: false,
        recordingCompressedBytes: 1,
        recordingUncompressedBytes: 1,
        projectCompressedBytes: 1,
        projectUncompressedBytes: 1,
        datasetCompressedBytes: 0,
        datasetUncompressedBytes: 0,
      })}\n`,
      'utf8',
    );
  };

  // Directory order intentionally scans the newer bundle first and the older
  // bundle last. Workflow metadata must still come from the newest run.
  await writeBundleMetadata('a-newer', '2026-08-03T00:00:00.000Z', 'New project name');
  await writeBundleMetadata('z-older', '2026-08-01T00:00:00.000Z', 'Old project name');
  // This test exercises index ordering, not retention. Keep its fixed fixture
  // dates from expiring as calendar time moves forward.
  await writeRunRecordingsSettings({ retentionDays: 0 });
  await workflowRecordings.initializeWorkflowRecordingStorage(workflowsRoot);

  const [workflow] = await workflowRecordingDb.listWorkflowRecordingWorkflowStatsRows();
  assert.ok(workflow);
  assert.equal(workflow.sourceProjectName, 'New project name');
  assert.equal(workflow.sourceProjectRelativePath, 'New project name.rivet-project');
  assert.equal(workflow.updatedAt, '2026-08-03T00:00:00.000Z');
  assert.equal(workflow.totalRuns, 2);
  const rebuilt = await workflowRecordingDb.listWorkflowRecordingRunRowsForWorkflow(workflowId);
  assert.deepEqual(rebuilt.find((run) => run.id === 'a-newer')?.cost, { status: 'complete', knownCostUsd: 0.125 });
  assert.equal(rebuilt.find((run) => run.id === 'z-older')?.cost, undefined);
});

test('filesystem recording persistence writes bundles under the configured recordings root', async () => {
  const created = await createRecordingProject('RootSplit');
  const { workflowId, persist } = await recordingWriter(created.absolutePath, 'root-split-endpoint');
  const projectRecordingsRoot = workflowFs.getWorkflowProjectRecordingsRoot(recordingsRoot, workflowId);
  let callbackRecordingId: string | undefined;
  let metadataVisibleAtCallback = false;
  const recordingId = await persist({
    onPersisted: async (persistedRecordingId) => {
      callbackRecordingId = persistedRecordingId;
      metadataVisibleAtCallback = await workflowFs.pathExists(
        path.join(projectRecordingsRoot, persistedRecordingId, 'metadata.json'),
      );
    },
  });

  assert.equal(recordingId, callbackRecordingId);
  assert.equal(metadataVisibleAtCallback, true);
  const bundleDirectories = (await fs.readdir(projectRecordingsRoot, { withFileTypes: true })).filter(
    (entry) => entry.isDirectory() && !entry.name.startsWith('.'),
  );

  assert.equal(bundleDirectories.length, 1);
  const bundlePath = path.join(projectRecordingsRoot, bundleDirectories[0]!.name);
  const bundleFiles = await fs.readdir(bundlePath);
  assert.equal(bundleFiles.includes('metadata.json'), true);
  assert.equal(
    bundleFiles.some((fileName) => fileName.endsWith('.tmp')),
    false,
  );
  assert.equal(await workflowFs.pathExists(path.join(workflowsRoot, '.recordings')), false);
  assert.equal(projectRecordingsRoot.startsWith(recordingsRoot), true);
});

test('recordings listing repairs on-disk index drift without blocking the list response', async () => {
  const workflowId = await seedIndexedRecording('DriftRepair', 'drift-repair-endpoint');

  await workflowRecordingDb.clearWorkflowRecordingIndex();

  const staleWorkflows = await workflowRecordings.listWorkflowRecordingWorkflows(workflowsRoot);
  const stale = staleWorkflows.workflows.find((workflow) => workflow.workflowId === workflowId);
  assert.ok(stale);
  assert.equal(stale.totalRuns, 0);

  await workflowRecordings.flushWorkflowRecordingMaintenanceForTests();
  const repairedWorkflows = await workflowRecordings.listWorkflowRecordingWorkflows(workflowsRoot);
  const repaired = repairedWorkflows.workflows.find((workflow) => workflow.workflowId === workflowId);

  assert.ok(repaired);
  assert.equal(repaired.totalRuns, 1);
  assert.equal(repaired.project.settings.publicationStatus, undefined);
  assert.equal(repaired.project.stats, undefined);
});

test('recording index replacement is atomic and rejects a stale concurrent scan', async () => {
  const workflowId = await seedIndexedRecording('AtomicRecordingIndex');

  const [existingRun] = await workflowRecordingDb.listWorkflowRecordingRunRowsForWorkflow(workflowId);
  assert.ok(existingRun);

  await assert.rejects(workflowRecordingDb.replaceWorkflowRecordingIndex([], [existingRun]));

  const workflows = await workflowRecordingDb.listWorkflowRecordingWorkflowStatsRows();
  let runs = await workflowRecordingDb.listWorkflowRecordingRunRowsForWorkflow(workflowId);
  assert.equal(workflows.length, 1);
  assert.equal(workflows[0]?.workflowId, workflowId);
  assert.equal(runs.length, 1);
  assert.equal(runs[0]?.id, existingRun.id);

  const scanRevision = workflowRecordingDb.getWorkflowRecordingIndexRevision();
  await workflowRecordingDb.upsertWorkflowRecordingRun({
    ...existingRun,
    id: 'concurrent-recording-index-write',
  });
  const replaced = await workflowRecordingDb.replaceWorkflowRecordingIndex([workflows[0]!], [existingRun], {
    expectedRevision: scanRevision,
  });

  assert.equal(replaced, false);
  runs = await workflowRecordingDb.listWorkflowRecordingRunRowsForWorkflow(workflowId);
  assert.equal(runs.length, 2);
  assert.equal(
    runs.some((run) => run.id === 'concurrent-recording-index-write'),
    true,
  );
});

test('recordings drift repair detects swapped bundle rows when counts stay equal', async () => {
  const workflowId = await seedIndexedRecording('EqualCountDrift');

  const [storedRun] = await workflowRecordingDb.listWorkflowRecordingRunRowsForWorkflow(workflowId);
  const [storedWorkflow] = await workflowRecordingDb.listWorkflowRecordingWorkflowStatsRows();
  assert.ok(storedRun);
  assert.ok(storedWorkflow);

  const indexOnlyRun = {
    ...storedRun,
    id: 'equal-count-drift-index-only-recording',
    bundlePath: path.join(recordingsRoot, workflowId, 'equal-count-drift-index-only-recording'),
  };
  await workflowRecordingDb.replaceWorkflowRecordingIndex([storedWorkflow], [indexOnlyRun]);

  await workflowRecordings.listWorkflowRecordingWorkflows(workflowsRoot);
  await workflowRecordings.flushWorkflowRecordingMaintenanceForTests();

  const repairedRuns = await workflowRecordingDb.listWorkflowRecordingRunRowsForWorkflow(workflowId);
  assert.equal(repairedRuns.length, 1);
  assert.equal(repairedRuns[0]?.id, storedRun.id);
  assert.equal(repairedRuns[0]?.bundlePath, storedRun.bundlePath);
});

test('recordings listing ignores empty workflow recording directories during drift repair', async () => {
  const workflowId = await seedIndexedRecording('EmptyRecordingRoots', 'empty-recording-roots-endpoint');

  await fs.mkdir(path.join(recordingsRoot, 'empty-workflow-recording-root'), { recursive: true });
  const before = workflowRecordingDb.getWorkflowRecordingIndexRevision();
  const workflows = await workflowRecordings.listWorkflowRecordingWorkflows(workflowsRoot);
  await workflowRecordings.flushWorkflowRecordingMaintenanceForTests();

  assert.equal(workflows.workflows.length, 1);
  assert.equal(workflows.workflows[0]?.workflowId, workflowId);
  assert.equal(workflows.workflows[0]?.totalRuns, 1);
  assert.equal(workflowRecordingDb.getWorkflowRecordingIndexRevision(), before);
});

test('recordings listing does not repeat an unrepairable drift rebuild on every request', async (t) => {
  const workflowId = await seedIndexedRecording('CorruptRecordingMetadata', 'corrupt-recording-metadata-endpoint');

  const warnings = t.mock.method(console, 'warn', () => {});
  const repairWarnings = () =>
    warnings.mock.calls.filter(({ arguments: args }) =>
      String(args[0]).includes('Recording index repair did not converge'),
    );
  const addCorruptBundle = async (id: string) => {
    const root = path.join(recordingsRoot, workflowId, id);
    await fs.mkdir(root, { recursive: true });
    await fs.writeFile(path.join(root, 'metadata.json'), '{', 'utf8');
  };
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const checkDrift = async () => {
    // Each check must run past the five-minute throttle to exercise drift suppression.
    now += 6 * 60_000;
    await workflowRecordings.listWorkflowRecordingWorkflows(workflowsRoot);
    await workflowRecordings.flushWorkflowRecordingMaintenanceForTests();
    return workflowRecordingDb.getWorkflowRecordingIndexRevision();
  };

  await addCorruptBundle('corrupt-bundle');
  const firstRepair = await checkDrift();
  assert.equal(repairWarnings().length, 1);
  assert.equal(await checkDrift(), firstRepair, 'Unchanged corruption must not trigger a second rebuild');
  await addCorruptBundle('another-corrupt-bundle');
  assert.ok((await checkDrift()) > firstRepair, 'New drift should trigger repair again');
  assert.equal(repairWarnings().length, 2);
  const indexed = await workflowRecordingDb.listWorkflowRecordingWorkflowStatsRows();
  assert.deepEqual(
    indexed.map((row) => [row.workflowId, row.totalRuns]),
    [[workflowId, 1]],
  );
});

test('recordings cleanup tolerates a permission failure deleting one stale bundle', async (t) => {
  const created = await createRecordingProject('CleanupPermissions');
  const { persist } = await recordingWriter(created.absolutePath, 'cleanup-permissions-endpoint');
  const now = Date.now();
  const older = await persist({ createdAt: new Date(now - 1000).toISOString() });
  const latest = await persist({ createdAt: new Date(now).toISOString() });
  await workflowRecordings.flushWorkflowRecordingMaintenanceForTests();
  const run = await workflowRecordingDb.getWorkflowRecordingRunRow(older);
  assert.ok(run);

  await writeRunRecordingsSettings({
    maxPendingWrites: 100,
    maxRunsPerEndpoint: 1,
    retentionDays: 14,
  });

  const originalRm = fs.rm;
  const errors = t.mock.method(console, 'error', () => {});

  t.mock.method(fs, 'rm', async (targetPath: Parameters<typeof fs.rm>[0], options?: Parameters<typeof fs.rm>[1]) => {
    if (String(targetPath) === run.bundlePath) {
      const error = new Error(`EACCES: permission denied, rmdir '${run.bundlePath}'`) as Error & { code?: string };
      error.code = 'EACCES';
      throw error;
    }

    return originalRm(targetPath, options);
  });

  await (await import('../routes/workflows/recordings-maintenance.js')).cleanupWorkflowRecordingStorage();

  assert.ok(await workflowRecordingDb.getWorkflowRecordingRunRow(older));
  assert.ok(await workflowRecordingDb.getWorkflowRecordingRunRow(latest));
  assert.match(String(errors.mock.calls[0]?.arguments[0]), /Failed to delete recording during cleanup/);
});

test('recordings cleanup keeps independent limits when projects reuse an endpoint slug', async () => {
  const createdAt = ['2026-08-01T00:00:00.000Z', '2026-08-02T00:00:00.000Z', '2026-08-01T12:00:00.000Z'];
  const workflows = [
    { workflowId: 'workflow-a', runId: 'a-old', createdAt: createdAt[0] },
    { workflowId: 'workflow-a', runId: 'a-new', createdAt: createdAt[1] },
    { workflowId: 'workflow-b', runId: 'b-only', createdAt: createdAt[2] },
  ];

  for (const item of workflows) {
    await workflowRecordingDb.upsertWorkflowRecordingBundle(
      {
        workflowId: item.workflowId,
        sourceProjectMetadataId: item.workflowId,
        sourceProjectPath: path.join(workflowsRoot, `${item.workflowId}.rivet-project`),
        sourceProjectRelativePath: `${item.workflowId}.rivet-project`,
        sourceProjectName: item.workflowId,
        updatedAt: item.createdAt!,
      },
      {
        id: item.runId,
        workflowId: item.workflowId,
        createdAt: item.createdAt!,
        runKind: 'published',
        status: 'succeeded',
        durationMs: 1,
        endpointNameAtExecution: 'shared',
        bundlePath: path.join(recordingsRoot, item.workflowId, item.runId),
        encoding: 'identity',
        hasReplayDataset: false,
        recordingCompressedBytes: 1,
        recordingUncompressedBytes: 1,
        projectCompressedBytes: 1,
        projectUncompressedBytes: 1,
        datasetCompressedBytes: 0,
        datasetUncompressedBytes: 0,
      },
    );
  }

  await writeRunRecordingsSettings({
    maxPendingWrites: 100,
    maxRunsPerEndpoint: 1,
    retentionDays: 0,
  });
  await (await import('../routes/workflows/recordings-maintenance.js')).cleanupWorkflowRecordingStorage();

  assert.equal(await workflowRecordingDb.getWorkflowRecordingRunRow('a-old'), null);
  assert.ok(await workflowRecordingDb.getWorkflowRecordingRunRow('a-new'));
  assert.ok(await workflowRecordingDb.getWorkflowRecordingRunRow('b-only'));
});
