import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Pool } from 'pg';
import { mutationRequestText } from '../../../studio-server-shared/workflow-mutation-contract.js';
import type { WorkflowFolderItem } from '../../../studio-server-shared/workflow-types.js';
import {
  readDeploymentStorageRuntimeSettingsSync,
  type DeploymentStorageRuntimeSettings,
} from '../deployment-storage-settings.js';
import { disposeWorkflowStorage } from '../routes/workflows/storage-backend.js';
import { getWorkflowTreeSyncState } from '../routes/workflows/workflow-tree-events.js';
import { createManagedWorkflowSuiteHarness } from './helpers/managed-workflow-suite-harness.js';
import { withMemoryAppSettings } from './helpers/memory-app-settings.js';

import {
  assertApiRuntimeProfileStartupPreconditions,
  createApiApp,
  getApiErrorResponse,
  getApiRouteExposureMatrix,
} from '../app.js';
import { getExpectedProxyAuthToken, getExpectedUiSessionToken } from '../auth.js';
import { buildDeploymentStatus, getDeploymentTopology } from '../deployment-status.js';
import { configureRequestReceiveDeadlines } from '../legacy-restore/receive-deadline.js';
import { setLegacyRestorePaused, setLegacyRestoreWarmup } from '../legacy-restore/service.js';
import { LocalMetadataTransitionJournal } from '../local-metadata/transition-journal.js';
import { createProxySettingsSnapshot } from '../proxy-settings-snapshot.js';
import { MAX_EVALUATION_RECORDING_BYTES } from '../routes/workflows/evaluation-runs.js';
import { MAX_LOCAL_EDITOR_RECORDING_REQUEST_BYTES } from '../routes/workflows/local-editor-recording-limits.js';
import { resetWorkflowRecordingStorageForTests } from '../routes/workflows/recordings.js';
import { disposeRuntimeLibrariesBackend } from '../runtime-libraries/backend.js';
import { createHttpError } from '../utils/httpError.js';
import { enterVmMigrationMaintenance, leaveVmMigrationMaintenance } from '../vm-migration-maintenance.js';
import { isWebAppSocketRouteEnabled } from '../web-app-action-websocket.js';
import { writeWorkflowEndpointAuthSettings } from '../workflow-endpoint-auth-settings.js';
import { seedDeploymentStorageSettings } from './helpers/seed-deployment-storage.js';

// test-style: fixture-read: Only the test-owned temporary SQLite journal is read to verify recovery requests leave its bytes unchanged.

const managedFixture = await createManagedWorkflowSuiteHarness();
let fixtureStorage: DeploymentStorageRuntimeSettings;
test.before(async () => {
  await managedFixture.initialize();
  fixtureStorage = readDeploymentStorageRuntimeSettingsSync();
});
test.after(async () => {
  await managedFixture.cleanupWorkflowSuite();
});

const relevantEnvKeys = [
  'RIVET_KEY',
  'RIVET_API_PROFILE',
  'RIVET_REFERENCE_RECOVERY_ENABLED',
  'RIVET_CORS_ALLOWED_ORIGINS',
  'RIVET_WORKFLOWS_ROOT',
  'RIVET_WORKFLOW_RECORDINGS_ROOT',
  'RIVET_APP_DATA_ROOT',
  'RIVET_RUNTIME_LIBRARIES_ROOT',
  'RIVET_WORKSPACE_ROOT',
  'RIVET_EXECUTOR_WS_URL',
  'RIVET_REMOTE_DEBUGGER_DEFAULT_WS',
  'RIVET_REQUIRE_UI_GATE_KEY',
  'RIVET_SERVER_UI_AUTH_MODE',
  'RIVET_DEPLOYMENT_TOPOLOGY',
  'RIVET_HA_CONTROL_PLANE_MODE',
  'RIVET_LEGACY_RESTORE_ROOT',
  'RIVET_LOCAL_METADATA_CONTROL_ROOT',
  'RIVET_LOCAL_METADATA_BOOT_REVISION',
  'RIVET_LOCAL_METADATA_BOOT_GENERATION',
  'RIVET_LOCAL_METADATA_UPGRADE_ENABLED',
  'RIVET_LOCAL_METADATA_UI_ROOT',
  'RIVET_LOCAL_METADATA_UI_PREPARE_AVAILABLE',
  'RIVET_LOCAL_METADATA_UI_RESTART_AVAILABLE',
  'RIVET_LOCAL_METADATA_SUPERVISOR_TOKEN',
  'RIVET_BACKEND_HEALTH_PORT',
  'RIVET_VM_MIGRATION_EDITOR_CONTROL',
  'RIVET_WORKFLOW_STORAGE_BACKEND',
  'RIVET_LEGACY_RESTORE_ENABLED',
] as const;

test('runtime config exposes uncached restore recovery state without exposing recovery secrets', async () => {
  await withApiEnv({ RIVET_LEGACY_RESTORE_ENABLED: '1' }, async () => {
    const server = await startServer('control');
    try {
      setLegacyRestorePaused(true);
      const response = await fetch(`${server.baseUrl}/api/config`, { headers: trustedProxyHeaders() });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      const config = await response.json();
      assert.equal(config.legacyRestoreMaintenance, true);
      assert.equal(typeof config.legacyRestoreEpoch, 'string');
      assert.equal('ciphertext' in config, false);
      setLegacyRestorePaused(false);
      const normal = await fetch(`${server.baseUrl}/api/config`, { headers: trustedProxyHeaders() });
      assert.equal((await normal.json()).legacyRestoreMaintenance, false);
    } finally {
      setLegacyRestorePaused(false);
      await server.close();
    }
  });
});

test('restore standbys remain probe-responsive but warmup requires healthy consumers', async () => {
  await withApiEnv({}, async () => {
    const snapshot = {
      ok: false,
      profile: 'execution' as const,
      state: 'starting' as const,
      checkedAt: null,
      checks: [],
    };
    const app = createApiApp('execution', {
      health: { getLiveness: () => ({ ...snapshot, ok: true }), getReadiness: () => snapshot },
    });
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      setLegacyRestorePaused(true);
      setLegacyRestoreWarmup(false);
      const standby = await fetch(url + '/readyz');
      assert.equal(standby.status, 200);
      assert.equal((await standby.json()).restoreWarmup, false);
      assert.equal((await fetch(url + '/livez')).status, 200);
      setLegacyRestoreWarmup(true);
      const unhealthy = await fetch(url + '/readyz');
      assert.equal(unhealthy.status, 503);
      assert.equal((await unhealthy.json()).restoreWarmup, true);
      snapshot.ok = true;
      assert.equal((await fetch(url + '/readyz')).status, 200);
    } finally {
      setLegacyRestorePaused(false);
      setLegacyRestoreWarmup(false);
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

async function withApiEnv(
  overrides: Partial<Record<(typeof relevantEnvKeys)[number], string | undefined>>,
  run: () => Promise<void> | void,
) {
  const previous = new Map<string, string | undefined>();

  for (const key of relevantEnvKeys) {
    previous.set(key, process.env[key]);
    delete process.env[key];
  }

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rivet-api-profile-'));
  process.env.RIVET_KEY = 'phase4-shared-key';
  process.env.RIVET_WORKSPACE_ROOT = tempRoot;
  process.env.RIVET_WORKFLOWS_ROOT = path.join(tempRoot, 'workflows');
  process.env.RIVET_WORKFLOW_RECORDINGS_ROOT = path.join(tempRoot, 'recordings');
  process.env.RIVET_APP_DATA_ROOT = path.join(tempRoot, 'app-data');
  process.env.RIVET_RUNTIME_LIBRARIES_ROOT = path.join(tempRoot, 'runtime-libraries');

  for (const [key, value] of Object.entries(overrides)) {
    if (value != null) {
      process.env[key] = value;
    }
  }

  await disposeWorkflowStorage();
  try {
    await withMemoryAppSettings(async () => run(), fixtureStorage);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
    for (const key of relevantEnvKeys) {
      const value = previous.get(key);
      if (value == null) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}

async function writeManagedDeploymentStorageSettings(): Promise<void> {
  await seedDeploymentStorageSettings({
    storageMode: 'managed',
    databaseMode: 'managed',
    databaseConnectionString: 'postgresql://db-user:db-pass@example-db:5432/rivet',
    storageUrl: 'https://test-bucket.s3.us-east-1.amazonaws.com',
    storageAccessKeyId: 'spaces-key',
    storageAccessKey: 'spaces-secret',
  });
}

async function startServer(profile: 'combined' | 'control' | 'evaluation' | 'execution') {
  const app = createApiApp(profile);
  const server = http.createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Failed to bind test server');
  }

  return {
    server,
    baseUrl: `http://127.0.0.1:${address.port}`,
    async close() {
      server.close();
      await once(server, 'close');
    },
  };
}

function trustedProxyHeaders(): Record<string, string> {
  return {
    'x-rivet-proxy-auth': getExpectedProxyAuthToken(),
  };
}

void test('project-tree HTTP preserves guarded writes, validation order, defaults and receipt recovery', async () => {
  await withApiEnv({ RIVET_SERVER_UI_AUTH_MODE: 'key' }, async () => {
    const server = await startServer('control');
    const pool = new Pool({ connectionString: fixtureStorage.databaseConnectionString });
    const storage = managedFixture.workflowStorageBackend;
    const operator = {
      ...trustedProxyHeaders(),
      cookie: `rivet_ui_token=${getExpectedUiSessionToken()}`,
      'Content-Type': 'application/json',
    };
    const intent = { ...operator, 'X-Rivet-Namespace-Intent': '1' };
    const admission = () => ({ operationId: randomUUID(), expiresAt: new Date(Date.now() + 600_000).toISOString() });
    const projects = new Set<string>();
    let folder: WorkflowFolderItem | undefined;
    let publishedSource: string | undefined;
    const send = async (
      url: string,
      body: unknown,
      options: { method?: string; headers?: Record<string, string>; raw?: boolean } = {},
    ) => {
      const response = await fetch(server.baseUrl + url, {
        method: options.method ?? 'POST',
        headers: options.headers ?? operator,
        body: options.raw ? String(body) : JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
      return { status: response.status, body: await response.json() };
    };
    const snapshot = async () => ({
      folders: (
        await pool.query(
          'SELECT relative_path, name, parent_relative_path, namespace_id FROM workflow_folders ORDER BY relative_path',
        )
      ).rows,
      projects: (
        await pool.query(`SELECT workflow_id, name, relative_path, folder_relative_path, current_draft_revision_id,
          published_revision_id, publication_version, endpoint_name, published_endpoint_name
          FROM workflows ORDER BY workflow_id`)
      ).rows,
      revisions: (
        await pool.query(`SELECT revision_id, workflow_id, project_blob_key, dataset_blob_key
          FROM workflow_revisions ORDER BY revision_id`)
      ).rows,
      receipts: (
        await pool.query(
          'SELECT operation_id, request_hash, result FROM workflow_namespace_receipts ORDER BY operation_id',
        )
      ).rows,
    });
    try {
      const folderMutation = { ...admission(), expectedDestinationId: null };
      const folderInput = { name: 'Tree route contract', mutation: folderMutation };
      const created = await send('/api/workflows/folders', folderInput, { headers: intent });
      assert.equal(created.status, 201);
      folder = created.body.folder as WorkflowFolderItem;
      assert.equal(folder.relativePath, folderInput.name, 'Omitted destination means the library root');
      assert.ok(folder.namespaceId);

      const originalState = await snapshot();
      const originalSync = getWorkflowTreeSyncState();
      assert.deepEqual(await send('/api/workflows/folders', folderInput, { headers: intent }), created);
      assert.deepEqual(await snapshot(), originalState, 'Replaying an admitted creation cannot create another item');
      assert.deepEqual(getWorkflowTreeSyncState(), { ...originalSync, revision: originalSync.revision + 1 });

      const requestHash = createHash('sha256')
        .update(
          mutationRequestText(folderMutation, {
            operation: 'create-folder',
            input: { name: folderInput.name, parentRelativePath: '' },
          }),
        )
        .digest('hex');
      const receipt = { operationId: folderMutation.operationId, requestHash };
      const beforeLookup = getWorkflowTreeSyncState();
      assert.deepEqual(await send('/api/workflows/namespace/receipt', receipt, { headers: intent }), {
        status: 200,
        body: { state: 'committed', result: created.body },
      });
      const wrongHash = (requestHash[0] === '0' ? '1' : '0') + requestHash.slice(1);
      assert.equal(
        (await send('/api/workflows/namespace/receipt', { ...receipt, requestHash: wrongHash }, { headers: intent }))
          .status,
        409,
      );
      assert.deepEqual(
        await send('/api/workflows/namespace/receipt', { ...receipt, operationId: randomUUID() }, { headers: intent }),
        {
          status: 200,
          body: { state: 'unknown' },
        },
      );
      assert.equal(
        (
          await send('/api/workflows/namespace/receipt', '{', {
            headers: { ...operator, 'X-Rivet-Bundle-Intent': '1' },
            raw: true,
          })
        ).status,
        403,
        'Receipt intent is checked before parsing, and requires the namespace header',
      );
      assert.deepEqual(await snapshot(), originalState);
      assert.deepEqual(getWorkflowTreeSyncState(), beforeLookup, 'Receipt lookup is observational');

      const source = await storage.createWorkflowProjectItemWithBackend(folder.relativePath, 'Source');
      projects.add(source.relativePath);
      const loaded = await storage.loadHostedProject(source.absolutePath);
      await storage.publishWorkflowProjectItemWithBackend(source.relativePath, { endpointName: 'tree-route-contract' });
      publishedSource = source.relativePath;
      const published = (await snapshot()).projects.find((row) => row.workflow_id === source.projectMetadataId)!;
      const draft = managedFixture.rivetNode.loadProjectFromString(loaded.contents);
      draft.metadata.description = 'Saved latest route contract';
      const saveInput = {
        path: source.absolutePath,
        projectId: source.projectMetadataId,
        expectedRevisionId: loaded.revisionId,
        contents: managedFixture.rivetNode.serializeProject(draft),
        saveIntent: 'in-place',
      };
      const saved = await send('/api/projects/save', saveInput);
      assert.equal(saved.status, 200, 'In-place saves do not require structural intent');
      const beforeRejection = await snapshot();
      const sourceAfterSave = beforeRejection.projects.find((row) => row.workflow_id === source.projectMetadataId)!;
      assert.equal(sourceAfterSave.published_revision_id, published.published_revision_id);
      assert.equal(sourceAfterSave.publication_version, published.publication_version);

      const beforeRejectionSync = getWorkflowTreeSyncState();
      const legacyError =
        'Refresh Rivet before changing project locations. Identity-guarded namespace mutations are required.';
      for (const [url, method, body, invalid] of [
        [
          '/move',
          'POST',
          { itemType: 'project', sourceRelativePath: source.relativePath, destinationFolderRelativePath: '' },
          { itemType: 'invalid' },
        ],
        [
          '/folders',
          'PATCH',
          { relativePath: folder.relativePath, newName: 'Renamed' },
          { relativePath: '../outside', newName: 'Renamed' },
        ],
        ['/folders', 'DELETE', { relativePath: folder.relativePath }, { relativePath: '../outside' }],
        [
          '/projects',
          'PATCH',
          { relativePath: source.relativePath, newName: 'Renamed' },
          { relativePath: '../outside', newName: 'Renamed' },
        ],
        ['/projects', 'DELETE', { relativePath: source.relativePath }, { relativePath: '../outside' }],
      ] as const) {
        assert.deepEqual(await send('/api/workflows' + url, body, { method }), {
          status: 428,
          body: { error: legacyError },
        });
        assert.equal(
          (await send('/api/workflows' + url, invalid, { method })).status,
          400,
          `${method} ${url} validates first`,
        );
      }
      assert.deepEqual(
        await send('/api/workflows/projects', { relativePath: 'Absent.rivet-project' }, { method: 'DELETE' }),
        {
          status: 428,
          body: { error: legacyError },
        },
      );
      assert.equal((await send('/api/workflows/projects', '{', { method: 'DELETE', raw: true })).status, 400);
      assert.equal(
        (
          await send('/api/workflows/projects', '{}', {
            method: 'DELETE',
            raw: true,
            headers: { ...operator, 'Content-Type': 'text/plain' },
          })
        ).status,
        415,
      );

      const guardedError = 'Refresh Rivet before changing projects or folders. A guarded operation is required.';
      for (const [url, body] of [
        ['/folders', { name: 'Rejected folder' }],
        ['/projects', { name: 'Rejected project' }],
        ['/projects/duplicate', { relativePath: source.relativePath }],
        ['/projects/upload', { fileName: 'Rejected.rivet-project', contents: loaded.contents }],
      ] as const) {
        assert.deepEqual(await send('/api/workflows' + url, body, { headers: intent }), {
          status: 428,
          body: { error: guardedError },
        });
      }
      const validMutation = { ...admission(), expectedDestinationId: null };
      const invalidMutation = { ...validMutation, operationId: 'invalid' };
      for (const [body, headers, status] of [
        [{ name: 'Rejected' }, operator, 403],
        [{ name: 'Rejected', mutation: validMutation }, { ...intent, 'Sec-Fetch-Site': 'cross-site' }, 403],
        [{ name: 'Rejected', mutation: invalidMutation }, intent, 400],
        [{ name: 'Rejected', mutation: invalidMutation }, operator, 400],
      ] as const) {
        assert.equal((await send('/api/workflows/folders', body, { headers })).status, status);
      }
      const { saveIntent: _saveIntent, ...saveAs } = saveInput;
      assert.deepEqual(await send('/api/projects/save', saveAs, { headers: intent }), {
        status: 428,
        body: { error: guardedError },
      });
      assert.equal((await send('/api/projects/save', saveAs)).status, 403);
      assert.equal((await send('/api/projects/save', { ...saveInput, mutation: invalidMutation })).status, 400);
      assert.deepEqual(await snapshot(), beforeRejection, 'Rejected routes cannot change catalog or receipts');
      assert.deepEqual(getWorkflowTreeSyncState(), beforeRejectionSync, 'Rejected routes cannot announce tree changes');

      const defaultSaveAs = await send(
        '/api/projects/save',
        {
          ...saveAs,
          path: path.posix.join(path.posix.dirname(source.absolutePath), 'Default Save As.rivet-project'),
          expectedRevisionId: null,
          mutation: {
            ...admission(),
            expectedDestinationId: folder.namespaceId,
            expectedDestinationPath: folder.relativePath,
          },
        },
        { headers: intent },
      );
      assert.equal(defaultSaveAs.status, 200);
      projects.add(defaultSaveAs.body.project.relativePath);
      assert.equal(defaultSaveAs.body.created, true, 'Omitted saveIntent retains Save As behavior');
      assert.notEqual(defaultSaveAs.body.project.projectMetadataId, source.projectMetadataId);
      const savedCopy = await storage.loadHostedProject(defaultSaveAs.body.path);
      assert.equal(
        managedFixture.rivetNode.loadProjectFromString(savedCopy.contents).metadata.description,
        draft.metadata.description,
      );
      assert.deepEqual(
        (await snapshot()).projects.find((row) => row.workflow_id === source.projectMetadataId),
        sourceAfterSave,
        'Default Save As leaves the source and its publication untouched',
      );

      const copy = await send(
        '/api/workflows/projects/duplicate',
        {
          relativePath: source.relativePath,
          mutation: {
            ...admission(),
            expectedSource: { id: source.projectMetadataId, revisionId: saved.body.revisionId },
          },
        },
        { headers: { ...operator, 'X-Rivet-Bundle-Intent': '1' } },
      );
      assert.equal(copy.status, 201);
      projects.add(copy.body.project.relativePath);
      const copied = await storage.loadHostedProject(copy.body.project.absolutePath);
      assert.equal(
        managedFixture.rivetNode.loadProjectFromString(copied.contents).metadata.description,
        draft.metadata.description,
        'Omitted copy version uses Saved latest, not the published revision',
      );
      const tree = await fetch(server.baseUrl + '/api/workflows/tree', { headers: operator });
      assert.equal(tree.status, 200);
      assert.deepEqual((await tree.json()).capabilities, {
        explicitBundles: true,
        namespaceMutations: true,
        bundleMerge: true,
        bundleCompare: true,
      });
    } finally {
      try {
        if (publishedSource) await storage.unpublishWorkflowProjectItemWithBackend(publishedSource);
        for (const project of projects) await storage.deleteWorkflowProjectItemWithBackend(project);
        if (folder?.namespaceId)
          await storage.mutateWorkflowNamespaceWithBackend({
            ...admission(),
            command: { kind: 'delete', itemType: 'folder', relativePath: folder.relativePath },
            expectedSource: { id: folder.namespaceId },
          });
      } finally {
        await pool.end();
        await server.close();
        await disposeWorkflowStorage();
      }
    }
  });
});

for (const profile of ['control', 'combined', 'execution', 'evaluation'] as const) {
  test(`${profile} preserves control-plane HTTP access and validation`, async (t) => {
    await withApiEnv({ RIVET_SERVER_UI_AUTH_MODE: 'key' }, async () => {
      t.mock.method(console, 'error', () => {});
      const server = await startServer(profile);
      const exposed = profile === 'control' || profile === 'combined';
      const operator = { ...trustedProxyHeaders(), cookie: `rivet_ui_token=${getExpectedUiSessionToken()}` };
      try {
        for (const [pathname, method, body, status, error] of [
          ['/recordings/runs?page=0', 'GET', undefined, 500, 'Internal server error'],
          ['/recordings/missing', 'DELETE', undefined, 404, 'Recording not found'],
          ['/run-statistics/query', 'POST', '{', 400, undefined],
          ['/projects/published-versions', 'GET', undefined, 400, 'Missing relativePath'],
          ['/projects/published-versions/restore', 'POST', '{', 400, undefined],
          ['/projects/web-apps', 'GET', undefined, 400, 'Missing relativePath'],
          ['/projects/web-apps/publish', 'POST', '{', 400, undefined],
          ['/projects/publish', 'POST', '{', 400, undefined],
          ['/projects/reference-recovery', 'POST', '{', 400, undefined],
          ['/evaluation-runs?projectId=project-a', 'GET', undefined, 200, undefined],
          ['/evaluation-runs/history', 'GET', undefined, 400, 'Invalid evaluation history query.'],
          ['/evaluation-runs/hosted', 'POST', '{', 400, undefined],
          ['/evaluation-runs/library/mutations', 'POST', '{', 400, undefined],
          ['/evaluation-runs/recordings/missing', 'PUT', '{', 400, undefined],
        ] as const) {
          for (const headers of [{}, trustedProxyHeaders(), operator]) {
            const response = await fetch(`${server.baseUrl}/api/workflows${pathname}`, {
              method,
              headers: { ...headers, 'content-type': 'application/json' },
              body,
            });
            const expectedStatus = !exposed ? 404 : headers === operator ? status : 403;
            const expectedError = !exposed ? 'Not found' : headers === operator ? error : 'Forbidden';
            assert.equal(response.status, expectedStatus, `${method} ${pathname}`);
            const result = await response.json();
            if (expectedError) assert.deepEqual(result, { error: expectedError });
            else if (expectedStatus === 200) assert.deepEqual(result, []);
            else assert.equal(typeof result.error, 'string');
          }
        }
        // Validation is shared; exercise its remaining branches on one mounted profile.
        if (profile === 'control') {
          for (const [pathname, method, body, status, message] of [
            ['/run-statistics/targets?surface=invalid', 'GET', undefined, 500, 'Internal server error'],
            ['/run-statistics/query', 'POST', '{}', 400, undefined],
            [
              '/run-statistics/query',
              'POST',
              JSON.stringify({
                target: { surface: 'endpoint', workflowId: 'fixture' },
                runKind: 'both',
                period: { from: '2026-11-14T12:00:00Z', to: '2026-11-13T12:00:00Z' },
              }),
              400,
              undefined,
            ],
            ['/recordings/runs', 'POST', '{', 404, 'Not found'],
            ['/projects/published-versions?relativePath=..%2Foutside', 'GET', undefined, 400, 'Invalid relativePath'],
            ['/projects/web-apps?relativePath=..%2Foutside', 'GET', undefined, 400, 'Invalid relativePath'],
            [
              '/projects/published-versions?relativePath=%20%2Fmissing.rivet-project%2F%20',
              'GET',
              undefined,
              404,
              'Project not found',
            ],
            ['/projects/published-versions', 'POST', '{', 404, 'Not found'],
            ['/projects/publish', 'POST', '{}', 400, 'Missing relativePath'],
            ['/evaluation-runs/unknown/path', 'GET', undefined, 404, 'Not found'],
            ['/evaluation-runs/library', 'POST', '{', 404, 'Not found'],
          ] as const) {
            const response = await fetch(`${server.baseUrl}/api/workflows${pathname}`, {
              method,
              headers: { ...operator, 'content-type': 'application/json' },
              body,
            });
            assert.equal(response.status, status, `${method} ${pathname}`);
            const result = await response.json();
            if (message) assert.deepEqual(result, { error: message });
            else assert.equal(typeof result.error, 'string');
          }
        }
        if (exposed) {
          const response = await fetch(`${server.baseUrl}/api/workflows/recordings/runs?pageSize=1`, {
            headers: operator,
          });
          assert.equal(response.status, 200);
          assert.match(response.headers.get('cache-control') ?? '', /no-store/);
          const page = await response.json();
          assert.equal(page.totalRuns, 0);
          assert.deepEqual(page.runs, []);
        }
        if (!exposed) return;
        const ordinaryHeaders = { ...operator, 'content-type': 'application/json' };
        const base = `${server.baseUrl}/api/app-settings`;
        const settings = await fetch(`${base}/runtime-limits`, { headers: ordinaryHeaders });
        assert.equal(settings.status, 200);
        await settings.arrayBuffer();
        const updated = await fetch(`${base}/runtime-limits`, {
          method: 'PATCH',
          headers: ordinaryHeaders,
          body: JSON.stringify({ commandTimeoutSeconds: 73 }),
        });
        assert.equal(updated.status, 200);
        assert.equal((await updated.json()).commandTimeoutSeconds, 73);
      } finally {
        await server.close();
        await resetWorkflowRecordingStorageForTests();
        await disposeWorkflowStorage();
      }
    });
  });
}

test('retired storage routes are absent and never parse request bodies', async () => {
  await withApiEnv({ RIVET_SERVER_UI_AUTH_MODE: 'key' }, async () => {
    const server = await startServer('control');
    try {
      for (const route of [
        '/local-upgrade',
        '/local-upgrade/setup',
        '/local-upgrade/prepare',
        '/vm-migration',
        '/vm-migration/run',
      ]) {
        for (const method of ['GET', 'POST']) {
          const response = await fetch(server.baseUrl + '/api/app-settings' + route, {
            method,
            headers: {
              ...trustedProxyHeaders(),
              cookie: `rivet_ui_token=${getExpectedUiSessionToken()}`,
              'content-type': 'application/json',
            },
            ...(method === 'POST' ? { body: '{' } : {}),
          });
          assert.equal(response.status, 404);
        }
      }
    } finally {
      await server.close();
    }
  });
});

test('graph reference review requires authentication and validates bounded JSON input', async () => {
  await withApiEnv({}, async () => {
    const server = await startServer('control');
    const url = `${server.baseUrl}/api/workflows/projects/references`;
    try {
      const anonymous = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', connection: 'close' },
        body: JSON.stringify({ projectId: 'target', graphIds: ['graph'] }),
      });
      assert.equal(anonymous.status, 403);
      await anonymous.arrayBuffer();
      for (const body of [
        { graphIds: ['graph'] },
        { projectId: 'target', graphIds: [] },
        { projectId: 'target', graphIds: Array.from({ length: 501 }, (_, index) => `graph-${index}`) },
      ]) {
        const response = await fetch(url, {
          method: 'POST',
          headers: { ...trustedProxyHeaders(), 'content-type': 'application/json', connection: 'close' },
          body: JSON.stringify(body),
        });
        assert.equal(response.status, 400);
        await response.arrayBuffer();
      }
    } finally {
      await server.close();
    }
  });
});

test('a timed-out body keeps its original 408 without a second API error response', async (t) => {
  await withApiEnv({}, async () => {
    const server = await startServer('control');
    configureRequestReceiveDeadlines(server.server, true, 50);
    const loggedErrors: unknown[][] = [];
    t.mock.method(console, 'error', (...args: unknown[]) => {
      loggedErrors.push(args);
    });
    try {
      const status = await new Promise<number | undefined>((resolve, reject) => {
        const req = http.request(
          `${server.baseUrl}/api/projects/save`,
          {
            method: 'POST',
            headers: { ...trustedProxyHeaders(), 'content-type': 'application/json', 'content-length': '4' },
            signal: AbortSignal.timeout(5_000),
          },
          (res) => {
            res.on('error', reject);
            res.on('end', () => {
              req.destroy();
              resolve(res.statusCode);
            });
            res.resume();
          },
        );
        req.on('error', reject);
        req.write('{"'); // Leave the declared body incomplete until its deadline.
      });
      assert.equal(status, 408);
      await new Promise<void>((resolve) => setTimeout(resolve, 25));
      assert.deepEqual(loggedErrors, [], 'A body-reader rejection after 408 must not write or log a second error.');
      const health = await fetch(`${server.baseUrl}/healthz`, { headers: { connection: 'close' } });
      assert.equal(health.status, 200);
      await health.arrayBuffer();
    } finally {
      await server.close();
    }
  });
});

test('Phase 4 route exposure matrix stays stable across API runtime profiles', () => {
  assert.deepEqual(getApiRouteExposureMatrix('control'), [
    '/ui-auth',
    '/ui-auth/check',
    '/ui-auth/prompt',
    '/ui-auth/oauth/*',
    '/apps/auth/callback',
    '/apps/auth/dummy',
    '/apps/auth/logout',
    '/workflows-latest/:endpointName',
    '/internal/workflows-latest/:endpointName',
    '/apps-latest/:slug',
    '/apps-latest/:slug/actions/ws',
    '/api/native/*',
    '/api/shell/*',
    '/api/plugins/*',
    '/api/projects/*',
    '/api/workflows/*',
    '/api/runtime-libraries/*',
    '/api/deployment-status/*',
    '/api/app-settings/*',
    '/api/legacy-restore/*',
    '/api/config*',
    '/internal/app-settings/proxy-config',
  ]);

  assert.deepEqual(getApiRouteExposureMatrix('evaluation'), []);

  assert.deepEqual(getApiRouteExposureMatrix('execution'), [
    '/apps/auth/callback',
    '/apps/auth/dummy',
    '/apps/auth/logout',
    '/workflows/:endpointName',
    '/apps/:slug',
    '/apps/:slug/actions/ws',
    '/internal/workflows/:endpointName',
    '/internal/app-settings/proxy-config',
  ]);

  assert.deepEqual(getApiRouteExposureMatrix('combined'), [
    '/ui-auth',
    '/ui-auth/check',
    '/ui-auth/prompt',
    '/ui-auth/oauth/*',
    '/apps/auth/callback',
    '/apps/auth/dummy',
    '/apps/auth/logout',
    '/workflows-latest/:endpointName',
    '/internal/workflows-latest/:endpointName',
    '/apps-latest/:slug',
    '/apps-latest/:slug/actions/ws',
    '/api/native/*',
    '/api/shell/*',
    '/api/plugins/*',
    '/api/projects/*',
    '/api/workflows/*',
    '/api/runtime-libraries/*',
    '/api/deployment-status/*',
    '/api/app-settings/*',
    '/api/legacy-restore/*',
    '/api/config*',
    '/internal/app-settings/proxy-config',
    '/workflows/:endpointName',
    '/apps/:slug',
    '/apps/:slug/actions/ws',
    '/internal/workflows/:endpointName',
  ]);
});

test('every runtime profile rejects a retired storage selection', async () => {
  await withApiEnv({}, async () => {
    await seedDeploymentStorageSettings({ ...fixtureStorage, storageMode: 'filesystem' });
    for (const profile of ['control', 'combined', 'execution', 'evaluation'] as const)
      assert.throws(() => assertApiRuntimeProfileStartupPreconditions(profile), /retired/);
    await seedDeploymentStorageSettings(fixtureStorage);
    for (const profile of ['control', 'combined', 'execution', 'evaluation'] as const)
      assert.doesNotThrow(() => assertApiRuntimeProfileStartupPreconditions(profile));
  });
});

test('deployment status keeps topology explicit and never infers single-host replica data', () => {
  assert.equal(getDeploymentTopology({}), 'single-host');
  assert.equal(getDeploymentTopology({ RIVET_DEPLOYMENT_TOPOLOGY: 'replicated' }), 'replicated');
  assert.throws(() => getDeploymentTopology({ RIVET_DEPLOYMENT_TOPOLOGY: 'cluster' }), /RIVET_DEPLOYMENT_TOPOLOGY/);

  const replicaReadiness = {
    activeReleaseId: 'release-1',
    heartbeatTtlMs: 30_000,
    endpoint: {
      tier: 'endpoint' as const,
      liveReplicaCount: 1,
      readyReplicaCount: 1,
      staleReplicaCount: 0,
      replicas: [],
    },
    editor: { tier: 'editor' as const, liveReplicaCount: 1, readyReplicaCount: 1, staleReplicaCount: 0, replicas: [] },
  };

  assert.deepEqual(buildDeploymentStatus({ topology: 'single-host', apiProfile: 'combined', replicaReadiness }), {
    topology: 'single-host',
    apiProfile: 'combined',
    replicaReadiness: null,
  });
  assert.deepEqual(buildDeploymentStatus({ topology: 'replicated', apiProfile: 'control', replicaReadiness }), {
    topology: 'replicated',
    apiProfile: 'control',
    replicaReadiness,
  });
});

test('control-plane deployment status is authenticated and describes the single-host default', async () => {
  await withApiEnv({}, async () => {
    const server = await startServer('control');
    try {
      const response = await fetch(`${server.baseUrl}/api/deployment-status`, {
        headers: trustedProxyHeaders(),
      });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), {
        topology: 'single-host',
        apiProfile: 'control',
        replicaReadiness: null,
      });

      const cleanupResponse = await fetch(`${server.baseUrl}/api/deployment-status/replicas/cleanup`, {
        method: 'POST',
        headers: trustedProxyHeaders(),
      });
      assert.equal(cleanupResponse.status, 400);
      assert.deepEqual(await cleanupResponse.json(), {
        error: 'Replica status is available only for a replicated deployment.',
      });
    } finally {
      await server.close();
    }
  });
});

test('overlap deployment status separates observed developer readiness from housekeeping availability', async () => {
  await withApiEnv(
    { RIVET_DEPLOYMENT_TOPOLOGY: 'replicated', RIVET_HA_CONTROL_PLANE_MODE: 'singleton-overlap' },
    async () => {
      process.env.RIVET_LEGACY_RESTORE_ROOT = path.join(process.env.RIVET_APP_DATA_ROOT!, 'no-owner-yet');
      const snapshot = {
        ok: true,
        profile: 'control' as const,
        state: 'ready' as 'ready' | 'draining',
        checkedAt: null,
        checks: [],
      };
      const app = createApiApp('control', { health: { getLiveness: () => snapshot, getReadiness: () => snapshot } });
      const server = http.createServer(app);
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      assert.ok(address && typeof address !== 'string');
      const read = async () => {
        const res = await fetch(`http://127.0.0.1:${address.port}/api/deployment-status`, {
          headers: trustedProxyHeaders(),
        });
        assert.equal(res.status, 200);
        assert.equal(res.headers.get('cache-control'), 'no-store');
        return res.json();
      };
      try {
        const ready = await read();
        assert.equal(ready.servingReadiness.ready, true);
        assert.equal(ready.housekeepingReadiness.state, 'handover');
        snapshot.ok = false;
        snapshot.state = 'draining';
        assert.equal((await read()).servingReadiness.ready, false);
        snapshot.ok = true;
        snapshot.state = 'ready';
        setLegacyRestorePaused(true);
        assert.deepEqual((await read()).servingReadiness, {
          ready: false,
          state: 'maintenance',
          checkedAt: null,
          code: 'restore_maintenance',
        });
      } finally {
        setLegacyRestorePaused(false);
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
        await disposeRuntimeLibrariesBackend();
      }
    },
  );
});

test('invalid deployment topology fails API startup preconditions', async () => {
  await withApiEnv({ RIVET_DEPLOYMENT_TOPOLOGY: 'cluster' }, () => {
    assert.throws(() => assertApiRuntimeProfileStartupPreconditions('combined'), /RIVET_DEPLOYMENT_TOPOLOGY/);
  });
});

test('API error responses expose only explicitly marked 500 messages', () => {
  assert.deepEqual(getApiErrorResponse(new Error('boom')), {
    status: 500,
    body: { error: 'Internal server error' },
  });

  assert.deepEqual(getApiErrorResponse(createHttpError(500, 'Workflow storage is not writable.', { expose: true })), {
    status: 500,
    body: { error: 'Workflow storage is not writable.' },
  });

  assert.deepEqual(getApiErrorResponse(createHttpError(403, 'Forbidden')), {
    status: 403,
    body: { error: 'Forbidden' },
  });

  assert.deepEqual(
    getApiErrorResponse(
      createHttpError(503, 'Request body capacity is temporarily exhausted.', {
        expose: true,
        code: 'body_capacity_exhausted',
        retryAfterSeconds: 1,
      }),
    ),
    {
      status: 503,
      body: { error: 'Request body capacity is temporarily exhausted.', code: 'body_capacity_exhausted' },
    },
  );
});

test('protected routes reject credentials before attempting to parse malformed JSON', async () => {
  await withApiEnv({}, async () => {
    await writeWorkflowEndpointAuthSettings({ requireBearerAuth: true });
    const server = await startServer('combined');
    try {
      const publishedWorkflow = await fetch(`${server.baseUrl}/workflows/no-such-workflow`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{',
      });
      assert.equal(publishedWorkflow.status, 401);
      assert.equal(publishedWorkflow.headers.get('connection'), 'close');
      assert.equal(((await publishedWorkflow.json()) as { error: { message: string } }).error.message, 'Unauthorized');

      const webAppAction = await fetch(`${server.baseUrl}/apps/no-such-app/actions/run`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{',
      });
      // Depending on the current web-app gate, this is rejected by auth or by
      // the missing-app preflight. Either explicit route outcome must precede
      // parsing; a generic failure is not evidence of that contract.
      assert.ok([401, 404].includes(webAppAction.status));
      assert.equal(webAppAction.headers.get('connection'), 'close');

      const controlPlane = await fetch(`${server.baseUrl}/api/workflows/move`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{',
      });
      assert.equal(controlPlane.status, 403);
      assert.equal(controlPlane.headers.get('connection'), 'close');
      assert.deepEqual(await controlPlane.json(), { error: 'Forbidden' });
    } finally {
      await server.close();
    }
  });
});

test('UI-gated web-app actions reject before parsing and close the rejected body connection', async () => {
  await withApiEnv({ RIVET_REQUIRE_UI_GATE_KEY: 'true' }, async () => {
    const server = await startServer('combined');
    try {
      const response = await fetch(`${server.baseUrl}/apps/no-such-app/actions/run`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{',
      });

      assert.equal(response.status, 401);
      assert.equal(response.headers.get('connection'), 'close');
      assert.deepEqual(await response.json(), { error: 'Unauthorized' });
    } finally {
      await server.close();
    }
  });
});

test('large uploads retain authentication and missing-app responses before body admission', async (t) => {
  await withApiEnv({ RIVET_SERVER_UI_AUTH_MODE: 'key' }, async () => {
    await writeWorkflowEndpointAuthSettings({ requireBearerAuth: true });
    const server = await startServer('combined');
    const operator = { ...trustedProxyHeaders(), cookie: `rivet_ui_token=${getExpectedUiSessionToken()}` };
    try {
      for (const [pathname, headers, status] of [
        ['/workflows/missing', {}, 401],
        ['/workflows-latest/missing', {}, 401],
        ['/api/workflows/move', {}, 403],
        ['/apps/missing/actions/run', {}, 401],
        ['/apps/missing/actions/run', operator, 404],
        ['/apps-latest/missing/actions/run', operator, 404],
      ] as const) {
        await t.test(`${pathname} returns ${status}`, async () => {
          const response = await fetch(server.baseUrl + pathname, {
            method: 'POST',
            headers: { ...headers, 'content-type': 'application/json' },
            body: '{' + 'x'.repeat(1024 * 1024),
            signal: AbortSignal.timeout(5000),
          });
          assert.equal(response.status, status);
          assert.equal(response.headers.get('connection'), 'close');
          assert.ok((await response.json()).error);
        });
      }
    } finally {
      await server.close();
    }
  });
});

test('unknown control-plane routes and unsupported methods never parse their request body', async () => {
  await withApiEnv({}, async () => {
    const server = await startServer('control');
    try {
      const unknownRoute = await fetch(`${server.baseUrl}/api/does-not-exist`, {
        method: 'POST',
        headers: { ...trustedProxyHeaders(), 'content-type': 'application/json' },
        body: '{',
      });
      assert.equal(unknownRoute.status, 404);

      const unsupportedMethod = await fetch(`${server.baseUrl}/api/workflows/tree`, {
        method: 'POST',
        headers: { ...trustedProxyHeaders(), 'content-type': 'application/json' },
        body: '{',
      });
      assert.equal(unsupportedMethod.status, 404);
    } finally {
      await server.close();
    }
  });
});

test('API CORS defaults to same-origin browser access and explicit allowlist origins', async () => {
  await withApiEnv({}, async () => {
    const server = await startServer('combined');
    try {
      const sameOriginResponse = await fetch(`${server.baseUrl}/healthz`, {
        headers: {
          ...trustedProxyHeaders(),
          Origin: 'https://rivet.example.test',
          'X-Forwarded-Host': 'rivet.example.test',
          'X-Forwarded-Proto': 'https',
        },
      });
      assert.equal(sameOriginResponse.status, 200);
      assert.equal(sameOriginResponse.headers.get('access-control-allow-origin'), 'https://rivet.example.test');
      assert.equal(sameOriginResponse.headers.get('access-control-allow-credentials'), 'true');

      const crossOriginResponse = await fetch(`${server.baseUrl}/healthz`, {
        headers: {
          Origin: 'https://evil.example.test',
          'X-Forwarded-Host': 'rivet.example.test',
          'X-Forwarded-Proto': 'https',
        },
      });
      assert.equal(crossOriginResponse.status, 200);
      assert.equal(crossOriginResponse.headers.get('access-control-allow-origin'), null);
      assert.equal(crossOriginResponse.headers.get('access-control-allow-credentials'), null);

      const spoofedForwardedOriginResponse = await fetch(`${server.baseUrl}/healthz`, {
        headers: {
          Origin: 'https://evil.example.test',
          'X-Forwarded-Host': 'evil.example.test',
          'X-Forwarded-Proto': 'https',
        },
      });
      assert.equal(spoofedForwardedOriginResponse.status, 200);
      assert.equal(spoofedForwardedOriginResponse.headers.get('access-control-allow-origin'), null);
      assert.equal(spoofedForwardedOriginResponse.headers.get('access-control-allow-credentials'), null);
    } finally {
      await server.close();
    }
  });

  await withApiEnv(
    {
      RIVET_CORS_ALLOWED_ORIGINS: 'https://client.example.test,not-a-url',
    },
    async () => {
      const server = await startServer('combined');
      try {
        const allowlistedResponse = await fetch(`${server.baseUrl}/healthz`, {
          headers: {
            Origin: 'https://client.example.test',
            'X-Forwarded-Host': 'rivet.example.test',
            'X-Forwarded-Proto': 'https',
          },
        });
        assert.equal(allowlistedResponse.status, 200);
        assert.equal(allowlistedResponse.headers.get('access-control-allow-origin'), 'https://client.example.test');
        assert.equal(allowlistedResponse.headers.get('access-control-allow-credentials'), 'true');
      } finally {
        await server.close();
      }
    },
  );
});

test('web-app WebSocket routes follow the same profile split as their HTTP counterparts', () => {
  assert.equal(isWebAppSocketRouteEnabled('published', 'control'), false);
  assert.equal(isWebAppSocketRouteEnabled('latest', 'control'), true);
  assert.equal(isWebAppSocketRouteEnabled('published', 'evaluation'), false);
  assert.equal(isWebAppSocketRouteEnabled('latest', 'evaluation'), false);
  assert.equal(isWebAppSocketRouteEnabled('published', 'execution'), true);
  assert.equal(isWebAppSocketRouteEnabled('latest', 'execution'), false);
  assert.equal(isWebAppSocketRouteEnabled('published', 'combined'), true);
  assert.equal(isWebAppSocketRouteEnabled('latest', 'combined'), true);
});

test('proxy startup configuration remains authenticated and readable while storage admission is fenced', async () => {
  for (const profile of ['combined', 'control'] as const) {
    await withApiEnv({ RIVET_SERVER_UI_AUTH_MODE: 'key' }, async () => {
      const initialSettings = createProxySettingsSnapshot();
      const control = path.join(process.env.RIVET_APP_DATA_ROOT!, 'local-control');
      fs.mkdirSync(control, { recursive: true });
      const journalPath = path.join(control, 'transition.sqlite');
      const journal = new LocalMetadataTransitionJournal(journalPath);
      try {
        await journal.initialize({ create: true });
      } finally {
        journal.close();
      }
      process.env.RIVET_LOCAL_METADATA_CONTROL_ROOT = control;
      // A stale process boot revision fences writes independently of maintenance.
      process.env.RIVET_LOCAL_METADATA_BOOT_REVISION = '0';
      const journalBytes = fs.readFileSync(journalPath);
      await enterVmMigrationMaintenance();
      for (const code of ['vm_migration_maintenance', 'local_metadata_paused']) {
        // Recreate the API app after the durable fence, as on a paused VM deploy.
        const server = await startServer(profile);
        const configurationUrl = `${server.baseUrl}/internal/app-settings/proxy-config`;
        const existingFiles = fs.readdirSync(process.env.RIVET_APP_DATA_ROOT!, { recursive: true }).sort();
        try {
          const configuration = await fetch(configurationUrl, { headers: trustedProxyHeaders() });
          assert.equal(configuration.status, 200, `${profile}: ${code}`);
          assert.equal(configuration.headers.get('cache-control'), 'no-store');
          assert.deepEqual(await configuration.json(), initialSettings);
          for (const token of ['', 'invalid-token']) {
            const unauthorized = await fetch(configurationUrl, {
              headers: { 'x-rivet-proxy-auth': token },
            });
            assert.equal(unauthorized.status, 403);
          }
          for (const [pathname, method] of [
            ['/internal/app-settings/proxy-config', 'POST'],
            ['/internal/app-settings/proxy-config', 'HEAD'],
            ['/internal/app-settings/proxy-config', 'PUT'],
            ['/internal/app-settings/proxy-config', 'DELETE'],
            ['/internal/app-settings/proxy-config/anything', 'GET'],
            ['/internal/app-settings/proxy-config-extra', 'GET'],
            ['/internal/executor-runtime-config', 'POST'],
            ['/internal/executor-runtime-config', 'HEAD'],
            ['/internal/executor-runtime-config', 'PUT'],
            ['/internal/executor-runtime-config', 'DELETE'],
            ['/internal/executor-runtime-config/anything', 'GET'],
            ['/internal/executor-runtime-config-extra', 'GET'],
            ['/api/workflows/save', 'POST'],
            ['/workflows/missing', 'GET'],
            ['/internal/workflows-latest/missing', 'POST'],
          ]) {
            const blocked = await fetch(`${server.baseUrl}${pathname}`, {
              method,
              headers: trustedProxyHeaders(),
            });
            assert.equal(blocked.status, 503, `${profile}: ${method} ${pathname}`);
            assert.equal(blocked.headers.get('retry-after'), '60');
            if (method === 'HEAD') assert.equal(await blocked.text(), '');
            else assert.equal((await blocked.json()).code, code);
          }
          assert.deepEqual(fs.readFileSync(journalPath), journalBytes, 'Recovery reads do not alter the journal.');
          assert.deepEqual(fs.readdirSync(process.env.RIVET_APP_DATA_ROOT!, { recursive: true }).sort(), existingFiles);
        } finally {
          await server.close();
        }
        if (code === 'vm_migration_maintenance') await leaveVmMigrationMaintenance();
      }
    });
  }
});

test('control profile exposes control-plane routes and does not expose published execution routes', async () => {
  await withApiEnv({ RIVET_SERVER_UI_AUTH_MODE: 'key' }, async () => {
    const server = await startServer('control');
    try {
      const uiAuthResponse = await fetch(`${server.baseUrl}/ui-auth`, {
        method: 'POST',
        headers: {
          ...trustedProxyHeaders(),
          'content-type': 'application/json',
        },
        body: JSON.stringify({ key: 'phase4-shared-key' }),
      });
      assert.equal(uiAuthResponse.status, 204);
      const uiAuthCookie = uiAuthResponse.headers.get('set-cookie');
      assert.ok(uiAuthCookie, 'Successful UI authentication must issue a session cookie.');
      assert.match(uiAuthCookie, /^rivet_ui_token=/);

      const configResponse = await fetch(`${server.baseUrl}/api/config`, {
        headers: {
          ...trustedProxyHeaders(),
          cookie: uiAuthCookie.split(';', 1)[0],
          'X-Forwarded-Host': 'rivet.example.test',
          'X-Forwarded-Proto': 'HTTPS',
        },
      });
      assert.equal(configResponse.status, 200);
      const configPayload = (await configResponse.json()) as {
        executorWsUrl: string;
        executorWsUrlIsOverride: boolean;
        publishedAppsBasePath: string;
        latestAppsBasePath: string;
        internalPublishedWorkflowsBaseUrl: string;
        internalLatestWorkflowsBaseUrl: string;
      };
      assert.equal(configPayload.executorWsUrl, 'wss://rivet.example.test/ws/executor/internal');
      assert.equal(configPayload.executorWsUrlIsOverride, false);
      assert.equal(configPayload.publishedAppsBasePath, '/apps');
      assert.equal(configPayload.latestAppsBasePath, '/apps-latest');
      assert.equal(configPayload.internalPublishedWorkflowsBaseUrl, 'http://api/internal/workflows');
      assert.equal(configPayload.internalLatestWorkflowsBaseUrl, 'http://api/internal/workflows-latest');

      const unauthenticatedProxySettings = await fetch(`${server.baseUrl}/internal/app-settings/proxy-config`);
      assert.equal(unauthenticatedProxySettings.status, 403);

      const proxySettingsResponse = await fetch(`${server.baseUrl}/internal/app-settings/proxy-config`, {
        headers: trustedProxyHeaders(),
      });
      assert.equal(proxySettingsResponse.status, 200);
      assert.equal(proxySettingsResponse.headers.get('cache-control'), 'no-store');
      const proxySettingsText = await proxySettingsResponse.text();
      assert.doesNotMatch(proxySettingsText, /phase4-shared-key|clientSecret|storageAccessKey/);
      const proxySettings = JSON.parse(proxySettingsText) as {
        revision: string;
        publishedWorkflowsBasePath: string;
        latestAppsBasePath: string;
      };
      assert.match(proxySettings.revision, /^[A-Za-z0-9_-]{43}$/);
      assert.equal(proxySettings.publishedWorkflowsBasePath, '/workflows');
      assert.equal(proxySettings.latestAppsBasePath, '/apps-latest');
      const publishedResponse = await fetch(`${server.baseUrl}/workflows/phase4-missing`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      assert.equal(publishedResponse.status, 404);
      assert.equal(publishedResponse.headers.get('x-duration-ms'), null);
      assert.deepEqual(await publishedResponse.json(), { error: 'Not found' });

      const webAppResponse = await fetch(`${server.baseUrl}/apps/phase4-missing`);
      assert.equal(webAppResponse.status, 404);
      assert.equal(webAppResponse.headers.get('x-duration-ms'), null);
      assert.deepEqual(await webAppResponse.json(), { error: 'Not found' });

      const latestWebAppResponse = await fetch(`${server.baseUrl}/apps-latest/phase4-missing`, {
        headers: {
          ...trustedProxyHeaders(),
          cookie: `rivet_ui_token=${getExpectedUiSessionToken()}`,
        },
      });
      assert.equal(latestWebAppResponse.status, 404);
      assert.match(latestWebAppResponse.headers.get('x-duration-ms') ?? '', /^\d+$/);
      assert.equal((await latestWebAppResponse.json()).error, 'Latest Rivet web app not found');

      const internalResponse = await fetch(`${server.baseUrl}/internal/workflows/phase4-missing`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      assert.equal(internalResponse.status, 404);
      assert.equal(internalResponse.headers.get('x-duration-ms'), null);
      assert.deepEqual(await internalResponse.json(), { error: 'Not found' });

      const internalLatestResponse = await fetch(`${server.baseUrl}/internal/workflows-latest/phase4-missing`, {
        method: 'POST',
      });
      assert.equal(internalLatestResponse.status, 404);
      assert.match(internalLatestResponse.headers.get('x-duration-ms') ?? '', /^\d+$/);
      assert.equal((await internalLatestResponse.json()).error, 'Latest workflow not found');
    } finally {
      await server.close();
    }
  });
});

test('evaluation profile exposes neither control nor published execution routes', async () => {
  await withApiEnv({}, async () => {
    const server = await startServer('evaluation');
    try {
      const routes = [
        { path: '/api/config', init: {} },
        { path: '/ui-auth', init: { method: 'POST' } },
        { path: '/workflows/phase4-missing', init: { method: 'POST' } },
        { path: '/apps/phase4-missing', init: {} },
        { path: '/apps-latest/phase4-missing', init: {} },
        { path: '/internal/workflows/phase4-missing', init: { method: 'POST' } },
        { path: '/internal/workflows-latest/phase4-missing', init: { method: 'POST' } },
      ] as const;
      for (const route of routes) {
        const response = await fetch(`${server.baseUrl}${route.path}`, route.init);
        assert.equal(response.status, 404, `Expected ${route.path} to be unavailable on the evaluation profile.`);
      }

      const healthResponse = await fetch(`${server.baseUrl}/healthz`);
      assert.equal(healthResponse.status, 200);
    } finally {
      await server.close();
    }
  });
});
test('execution profile exposes published execution routes and hides control-plane routes', async () => {
  await withApiEnv({}, async () => {
    await writeWorkflowEndpointAuthSettings({ requireBearerAuth: false });
    const server = await startServer('execution');
    try {
      const unauthenticated = await fetch(`${server.baseUrl}/internal/app-settings/proxy-config`);
      assert.equal(unauthenticated.status, 403);
      const projection = await fetch(`${server.baseUrl}/internal/app-settings/proxy-config`, {
        headers: trustedProxyHeaders(),
      });
      assert.equal(projection.status, 200);
      assert.equal(projection.headers.get('cache-control'), 'no-store');
      assert.doesNotMatch(await projection.text(), /phase4-shared-key|clientSecret|storageAccessKey/);
      const configResponse = await fetch(`${server.baseUrl}/api/config`, {
        headers: trustedProxyHeaders(),
      });
      assert.equal(configResponse.status, 404);
      assert.deepEqual(await configResponse.json(), { error: 'Not found' });

      const uiAuthResponse = await fetch(`${server.baseUrl}/ui-auth`, {
        method: 'POST',
        headers: {
          ...trustedProxyHeaders(),
          'content-type': 'application/json',
        },
        body: JSON.stringify({ key: 'phase4-shared-key' }),
      });
      assert.equal(uiAuthResponse.status, 404);

      const pluginsResponse = await fetch(`${server.baseUrl}/api/plugins/install-package`, {
        method: 'POST',
        headers: {
          ...trustedProxyHeaders(),
          'content-type': 'application/json',
        },
        body: JSON.stringify({ package: '@scope/example', tag: 'latest' }),
      });
      assert.equal(pluginsResponse.status, 404);

      const publishedResponse = await fetch(`${server.baseUrl}/workflows/phase4-missing`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      assert.equal(publishedResponse.status, 404);
      assert.match(publishedResponse.headers.get('x-duration-ms') ?? '', /^\d+$/);
      const publishedPayload = (await publishedResponse.json()) as { error: string; durationMs: number };
      assert.equal(publishedPayload.error, 'Published workflow not found');
      assert.equal(typeof publishedPayload.durationMs, 'number');

      const webAppResponse = await fetch(`${server.baseUrl}/apps/phase4-missing`);
      assert.equal(webAppResponse.status, 404);
      assert.match(webAppResponse.headers.get('x-duration-ms') ?? '', /^\d+$/);
      const webAppPayload = (await webAppResponse.json()) as { error: string; durationMs: number };
      assert.equal(webAppPayload.error, 'Published Rivet web app not found');
      assert.equal(typeof webAppPayload.durationMs, 'number');

      const latestWebAppResponse = await fetch(`${server.baseUrl}/apps-latest/phase4-missing`);
      assert.equal(latestWebAppResponse.status, 404);
      assert.equal(latestWebAppResponse.headers.get('x-duration-ms'), null);
      assert.deepEqual(await latestWebAppResponse.json(), { error: 'Not found' });

      const internalLatestResponse = await fetch(`${server.baseUrl}/internal/workflows-latest/phase4-missing`, {
        method: 'POST',
      });
      assert.equal(internalLatestResponse.status, 404);
      assert.equal(internalLatestResponse.headers.get('x-duration-ms'), null);
      assert.deepEqual(await internalLatestResponse.json(), { error: 'Not found' });

      const internalResponse = await fetch(`${server.baseUrl}/internal/workflows/phase4-missing`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      assert.equal(internalResponse.status, 404);
      assert.match(internalResponse.headers.get('x-duration-ms') ?? '', /^\d+$/);
      const internalPayload = (await internalResponse.json()) as { error: string; durationMs: number };
      assert.equal(internalPayload.error, 'Published workflow not found');
      assert.equal(typeof internalPayload.durationMs, 'number');
    } finally {
      await server.close();
    }
  });
});

test('combined profile preserves both control-plane and published/latest execution routes', async () => {
  await withApiEnv({}, async () => {
    await writeWorkflowEndpointAuthSettings({ requireBearerAuth: false });
    const server = await startServer('combined');
    try {
      const configResponse = await fetch(`${server.baseUrl}/api/config`, {
        headers: trustedProxyHeaders(),
      });
      assert.equal(configResponse.status, 200);

      const unauthenticatedProxySettings = await fetch(`${server.baseUrl}/internal/app-settings/proxy-config`);
      assert.equal(unauthenticatedProxySettings.status, 403);

      const proxySettingsResponse = await fetch(`${server.baseUrl}/internal/app-settings/proxy-config`, {
        headers: trustedProxyHeaders(),
      });
      assert.equal(proxySettingsResponse.status, 200);
      assert.equal(proxySettingsResponse.headers.get('cache-control'), 'no-store');
      const proxySettingsText = await proxySettingsResponse.text();
      assert.doesNotMatch(proxySettingsText, /phase4-shared-key|clientSecret|storageAccessKey/);
      const proxySettings = JSON.parse(proxySettingsText) as {
        revision: string;
        publishedWorkflowsBasePath: string;
        latestAppsBasePath: string;
      };
      assert.match(proxySettings.revision, /^[A-Za-z0-9_-]{43}$/);
      assert.equal(proxySettings.publishedWorkflowsBasePath, '/workflows');
      assert.equal(proxySettings.latestAppsBasePath, '/apps-latest');
      const publishedResponse = await fetch(`${server.baseUrl}/workflows/phase4-missing`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      assert.equal(publishedResponse.status, 404);
      assert.match(publishedResponse.headers.get('x-duration-ms') ?? '', /^\d+$/);
      assert.equal((await publishedResponse.json()).error, 'Published workflow not found');

      const webAppResponse = await fetch(`${server.baseUrl}/apps/phase4-missing`);
      assert.equal(webAppResponse.status, 404);
      assert.match(webAppResponse.headers.get('x-duration-ms') ?? '', /^\d+$/);
      assert.equal((await webAppResponse.json()).error, 'Published Rivet web app not found');

      const latestResponse = await fetch(`${server.baseUrl}/workflows-latest/phase4-missing`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      assert.equal(latestResponse.status, 404);
      assert.match(latestResponse.headers.get('x-duration-ms') ?? '', /^\d+$/);
      assert.equal((await latestResponse.json()).error, 'Latest workflow not found');

      const latestWebAppResponse = await fetch(`${server.baseUrl}/apps-latest/phase4-missing`);
      assert.equal(latestWebAppResponse.status, 404);
      assert.match(latestWebAppResponse.headers.get('x-duration-ms') ?? '', /^\d+$/);
      assert.equal((await latestWebAppResponse.json()).error, 'Latest Rivet web app not found');
    } finally {
      await server.close();
    }
  });
});

test('runtime-libraries route exposes permission errors for an unwritable runtime-library root', async (t) => {
  await withApiEnv({}, async () => {
    await disposeRuntimeLibrariesBackend();
    const server = await startServer('control');
    const runtimeLibrariesRoot = process.env.RIVET_RUNTIME_LIBRARIES_ROOT!;
    const normalizedRoot = runtimeLibrariesRoot.replace(/\\/g, '/');
    const loggedErrors: unknown[][] = [];

    try {
      t.mock.method(console, 'error', (...args: unknown[]) => {
        loggedErrors.push(args);
      });
      t.mock.method(fs, 'mkdirSync', (targetPath: fs.PathLike) => {
        const normalizedTargetPath = String(targetPath).replace(/\\/g, '/');
        if (normalizedTargetPath.startsWith(normalizedRoot)) {
          const error = new Error(`EACCES: permission denied, mkdir '${targetPath}'`) as Error & { code?: string };
          error.code = 'EACCES';
          throw error;
        }

        return undefined;
      });

      const response = await fetch(`${server.baseUrl}/api/runtime-libraries`, {
        headers: trustedProxyHeaders(),
      });

      assert.equal(response.status, 500);
      assert.deepEqual(await response.json(), {
        error: 'Internal server error',
        code: 'EACCES',
      });
      assert.equal(loggedErrors.length, 1);
      assert.match(String(loggedErrors[0]?.[0]), /^\[rvt-[a-f0-9-]{36}\] Unhandled API error:$/);
      assert.match((loggedErrors[0]?.[1] as Error).message, /EACCES/);
    } finally {
      await disposeRuntimeLibrariesBackend();
      await server.close();
    }
  });
});

test('local editor replay uploads are authenticated before their elevated request parser runs', async () => {
  await withApiEnv({}, async () => {
    const server = await startServer('control');
    try {
      const response = await fetch(`${server.baseUrl}/api/workflows/local-editor-recordings`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{"recordingSerialized":',
      });
      assert.equal(response.status, 403);
    } finally {
      await server.close();
    }
  });
});

test('recording uploads reject oversized Content-Length before receiving the body', async () => {
  await withApiEnv({}, async () => {
    const server = await startServer('control');
    try {
      // Reject from headers alone; sending a large body races the early close.
      for (const [route, method, limit] of [
        ['/api/workflows/local-editor-recordings/', 'POST', MAX_LOCAL_EDITOR_RECORDING_REQUEST_BYTES],
        ['/api/workflows/evaluation-runs/recordings/large', 'PUT', MAX_EVALUATION_RECORDING_BYTES],
      ] as const) {
        const status = await new Promise<number | undefined>((resolve, reject) => {
          const request = http.request(
            `${server.baseUrl}${route}`,
            {
              method,
              headers: {
                ...trustedProxyHeaders(),
                'content-type': 'application/json',
                'content-length': String(limit + 1),
              },
              signal: AbortSignal.timeout(5_000),
            },
            (response) => {
              response.once('error', reject);
              response.once('end', () => resolve(response.statusCode));
              response.resume();
            },
          );
          request.once('error', reject);
          request.end();
        });
        assert.equal(status, 413, route);
      }
    } finally {
      await server.close();
    }
  });
});

test('reference recovery uses the authenticated control facade and refuses combined inspection', async (t) => {
  await withApiEnv(
    { RIVET_SERVER_UI_AUTH_MODE: 'key', RIVET_API_PROFILE: 'control', RIVET_REFERENCE_RECOVERY_ENABLED: '1' },
    async () => {
      const item = await managedFixture.workflowMutations.createWorkflowProjectItem(
        '',
        `Reference recovery ${Date.now()}`,
      );
      const { Pool } = await import('pg');
      const { getManagedWorkflowStorageConfig } = await import('../routes/workflows/storage-config.js');
      const { ReferenceInspector } = await import('../routes/workflows/reference-inspector.js');
      const pool = new Pool({ connectionString: getManagedWorkflowStorageConfig().databaseUrl, max: 1 });
      let starts = 0;
      const initialize = ReferenceInspector.prototype.initialize;
      t.mock.method(
        ReferenceInspector.prototype,
        'initialize',
        async function (this: InstanceType<typeof ReferenceInspector>, ...args: Parameters<typeof initialize>) {
          starts++;
          return initialize.apply(this, args);
        },
      );
      const server = await startServer('control');
      const operator = { ...trustedProxyHeaders(), cookie: `rivet_ui_token=${getExpectedUiSessionToken()}` };
      const scope = { kind: 'references', projectId: item.projectMetadataId, revisionId: item.revisionId };
      try {
        delete process.env.RIVET_REFERENCE_RECOVERY_ENABLED;
        const disabledOverview = await fetch(`${server.baseUrl}/api/workflows/projects/reference-overview`, {
          headers: operator,
        });
        assert.deepEqual((await disabledOverview.json()).referenceRecovery, {
          protocol: 1,
          available: false,
          reason: 'not-enabled',
        });
        const disabled = await fetch(`${server.baseUrl}/api/workflows/projects/reference-recovery`, {
          method: 'POST',
          headers: { ...operator, 'content-type': 'application/json' },
          body: JSON.stringify(scope),
        });
        assert.equal((await disabled.json()).status, 'unavailable');
        assert.equal(starts, 0);
        process.env.RIVET_REFERENCE_RECOVERY_ENABLED = '1';
        await pool.query('UPDATE workflow_revisions SET reference_summary=NULL WHERE revision_id=$1', [
          item.revisionId,
        ]);
        const before = await fetch(`${server.baseUrl}/api/workflows/projects/reference-overview`, {
          headers: operator,
        });
        assert.equal((await before.json()).referenceRecovery.available, true);
        assert.equal(starts, 0);
        const checked = await fetch(`${server.baseUrl}/api/workflows/projects/reference-recovery`, {
          method: 'POST',
          headers: { ...operator, 'content-type': 'application/json' },
          body: JSON.stringify(scope),
        });
        assert.equal(checked.status, 200);
        const result = await checked.json();
        assert.equal(result.repaired, 1);
        assert.equal(result.sources[0].revisionId, item.revisionId);
        assert.equal(starts, 1);
        const refreshed = await fetch(`${server.baseUrl}/api/workflows/projects/reference-overview`, {
          headers: operator,
        });
        assert.equal(
          (await refreshed.json()).savedProjects.find(
            (source: { projectId: string }) => source.projectId === item.projectMetadataId,
          ).complete,
          true,
        );
        const oversized = await fetch(`${server.baseUrl}/api/workflows/projects/reference-recovery`, {
          method: 'POST',
          headers: { ...operator, 'content-type': 'application/json' },
          body: JSON.stringify({ ...scope, padding: 'x'.repeat(4096) }),
        });
        assert.equal(oversized.status, 413);
        assert.equal(starts, 1);
        process.env.RIVET_API_PROFILE = 'combined';
        const declined = await fetch(`${server.baseUrl}/api/workflows/projects/reference-recovery`, {
          method: 'POST',
          headers: { ...operator, 'content-type': 'application/json' },
          body: JSON.stringify(scope),
        });
        assert.equal((await declined.json()).status, 'unavailable');
        assert.equal(starts, 1);
      } finally {
        await server.close();
        await pool.end();
      }
    },
  );
});
