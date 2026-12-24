import {
  savedWorkflowEventQueriesRepository,
  writeSavedWorkflowEventQueries,
} from '../workflow-events/saved-queries.js';
import { analysisRepository } from '../workflow-events/analytics-settings.js';
import { eventVariablesRepository } from '../workflow-events/variables.js';
import type { EventChart } from '@valerypopoff/rivet-studio-server-shared/workflow-events-charts.js';
import type { WorkflowEventQuery } from '@valerypopoff/rivet-studio-server-shared/workflow-events-types.js';
import { disposeWorkflowEvents } from '../workflow-events/runtime.js';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Pool } from 'pg';
import type { UiComponentId, UiGraphComponent, NodeId } from '@valerypopoff/rivet2-node';
import { mutationRequestText } from '../../../studio-server-shared/workflow-mutation-contract.js';
import type { WorkflowFolderItem } from '../../../studio-server-shared/workflow-types.js';
import { getActiveHttpExecutionCount } from '../active-http-executions.js';
import { assertApiRuntimeProfileStartupPreconditions, getApiErrorResponse } from '../app.js';
import { buildDeploymentStatus, getDeploymentTopology } from '../deployment-status.js';
import {
  readDeploymentStorageRuntimeSettingsSync,
  type DeploymentStorageRuntimeSettings,
} from '../deployment-storage-settings.js';
import { HostedExecutionCapacityError } from '../hosted-execution/capacity-error.js';
import { HostedExecutionRuntime, type HostedExecutionScope } from '../hosted-execution/runtime.js';
import { getStudioMetrics } from '../metrics.js';
import { createProxySettingsSnapshot } from '../proxy-settings-snapshot.js';
import { publicRouteSettingsRepository } from '../public-route-settings.js';
import { createPublishedExecutionAdmission, getPublishedExecutionAdmission } from '../published-execution-admission.js';
import { MAX_EVALUATION_RECORDING_BYTES } from '../routes/workflows/evaluation-runs.js';
import { getWorkflowExecutionSources } from '../routes/workflows/execution-storage.js';
import type { HostedProcessorInput } from '../routes/workflows/hosted-processor.js';
import { MAX_LOCAL_EDITOR_RECORDING_REQUEST_BYTES } from '../routes/workflows/local-editor-recording-limits.js';
import { recordingMemory } from '../routes/workflows/recording-memory.js';
import { disposeWorkflowStorage } from '../routes/workflows/storage-backend.js';
import { getWorkflowTreeSyncState } from '../routes/workflows/workflow-tree-events.js';
import { disposeRuntimeLibrariesBackend } from '../runtime-libraries/backend.js';
import { writeRuntimeLimitSettings } from '../runtime-limit-settings.js';
import { writeTrustedClientSettings } from '../trusted-client-settings.js';
import { createHttpError } from '../utils/httpError.js';
import { initializeWebAppActionWebSockets, isWebAppSocketRouteEnabled } from '../web-app-action-websocket.js';
import { writeWebAppAuthSettings } from '../web-app-auth-settings.js';
import { writeWorkflowEndpointAuthSettings } from '../workflow-endpoint-auth-settings.js';
import { createManagedWorkflowSuiteHarness } from './helpers/managed-workflow-suite-harness.js';
import { requestBody } from './helpers/http-server-harness.js';
import { withMemoryAppSettings } from './helpers/memory-app-settings.js';
import { oauthCookie } from './helpers/oauth-http-fixture.js';
import {
  apiRoutingEnvKeys,
  assertRoute404,
  operatorSessionHeaders,
  putSettings,
  startServer,
  trustedProxyHeaders,
} from './helpers/api-routing.js';
import type { InMemoryAppSettingsBackend } from './helpers/memory-settings-backend.js';
import { withScopedEnv } from './helpers/runtime-library-harness.js';
import { seedDeploymentStorageSettings } from './helpers/seed-deployment-storage.js';
import {
  closeWebSocket,
  connectWebSocket,
  expectWebSocketConnectionFailure,
  waitForWebSocketMessages,
} from './helpers/websocket-harness.js';
import {
  createWebAppProject,
  createWebAppProjectWithUiGraphs,
  extractWebAppRevisionKey,
  serializeWebAppProject,
  WEB_APP_TEST_ACTION_COMPONENT_ID,
  WEB_APP_TEST_UI_GRAPH_ID,
} from './helpers/workflow-web-app-fixtures.js';

// test-style: fixture-read: Compare the test-owned app-data directory listing before and after a paused startup.

const managedFixture = await createManagedWorkflowSuiteHarness();
let fixtureStorage: DeploymentStorageRuntimeSettings;
test.before(async () => {
  await managedFixture.initialize();
  fixtureStorage = readDeploymentStorageRuntimeSettingsSync();
});
test.after(async () => {
  await disposeWorkflowEvents();
  await managedFixture.cleanupWorkflowSuite();
});

const fixtureKey = 'routing-test-key';
const relevantEnvKeys = [
  'RIVET_KEY',
  'RIVET_LOCAL_DEV_SERVER',
  'RIVET_ENABLE_DEVELOPMENT_AUTH',
  'RIVET_DEVELOPMENT_AUTH_CLIENTS',
  ...apiRoutingEnvKeys,
  'RIVET_REFERENCE_RECOVERY_ENABLED',
  'RIVET_CORS_ALLOWED_ORIGINS',
  'RIVET_WORKFLOWS_ROOT',
  'RIVET_WORKFLOW_RECORDINGS_ROOT',
  'RIVET_APP_DATA_ROOT',
  'RIVET_RUNTIME_LIBRARIES_ROOT',
  'RIVET_WORKSPACE_ROOT',
  'RIVET_EXECUTOR_WS_URL',
  'RIVET_REMOTE_DEBUGGER_DEFAULT_WS',
  'RIVET_DEPLOYMENT_TOPOLOGY',
  'RIVET_MAINTENANCE_ROOT',
  'RIVET_LOCAL_METADATA_CONTROL_ROOT',
  'RIVET_LOCAL_METADATA_BOOT_REVISION',
  'RIVET_LOCAL_METADATA_BOOT_GENERATION',
  'RIVET_LOCAL_METADATA_UPGRADE_ENABLED',
  'RIVET_HOUSEKEEPING_CAPABILITY',
  'RIVET_PROCESS_INCARNATION',
  'RIVET_WORKFLOW_STORAGE_BACKEND',
] as const;

async function withApiEnv(
  overrides: Partial<Record<(typeof relevantEnvKeys)[number], string | undefined>>,
  run: (backend: InMemoryAppSettingsBackend) => Promise<void>,
) {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rivet-api-profile-'));
  try {
    await withScopedEnv(
      relevantEnvKeys,
      {
        RIVET_KEY: fixtureKey,
        RIVET_WORKSPACE_ROOT: tempRoot,
        RIVET_WORKFLOWS_ROOT: path.join(tempRoot, 'workflows'),
        RIVET_WORKFLOW_RECORDINGS_ROOT: path.join(tempRoot, 'recordings'),
        RIVET_APP_DATA_ROOT: path.join(tempRoot, 'app-data'),
        RIVET_RUNTIME_LIBRARIES_ROOT: path.join(tempRoot, 'runtime-libraries'),
        ...overrides,
      },
      async () => {
        await disposeWorkflowStorage();
        await withMemoryAppSettings(run, fixtureStorage);
      },
    );
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

void test('project-tree HTTP preserves guarded writes, validation order, defaults and receipt recovery', async () => {
  await withApiEnv({ RIVET_SERVER_UI_AUTH_MODE: 'key' }, async () => {
    const server = await startServer('control');
    const pool = new Pool({ connectionString: fixtureStorage.databaseConnectionString });
    const storage = managedFixture.storage;
    const operator = { ...operatorSessionHeaders(), 'Content-Type': 'application/json' };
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

      const source = await storage.createWorkflowProjectItem(folder.relativePath, 'Source');
      projects.add(source.relativePath);
      const loaded = await storage.loadHostedProject(source.absolutePath);
      await storage.publishWorkflowProjectItem(source.relativePath, { endpointName: 'tree-route-contract' });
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
        if (publishedSource) await storage.unpublishWorkflowProjectItem(publishedSource);
        for (const project of projects) await storage.deleteWorkflowProjectItem(project);
        if (folder?.namespaceId) {
          const catalog = await storage.getFixtureProjects();
          await catalog.mutateNamespace({
            ...admission(),
            command: { kind: 'delete', itemType: 'folder', relativePath: folder.relativePath },
            expectedSource: { id: folder.namespaceId },
          });
        }
      } finally {
        await pool.end();
        await server.close();
        await disposeWorkflowStorage();
      }
    }
  });
});

const profileCases = [
  { profile: 'control', control: true, published: false },
  { profile: 'execution', control: false, published: true },
  { profile: 'combined', control: true, published: true },
  { profile: 'evaluation', control: false, published: false },
] as const;

async function assertProfileBoundaries(
  baseUrl: string,
  { control, published }: { control: boolean; published: boolean },
) {
  const operator = operatorSessionHeaders();
  const serving = control || published;
  const health = await fetch(baseUrl + '/healthz', { signal: AbortSignal.timeout(5000) });
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { ok: true });
  if (serving) await assertProxySettings(baseUrl);
  else await assertRoute404(baseUrl + '/internal/app-settings/proxy-config', 'GET', undefined, trustedProxyHeaders());

  const config = await fetch(baseUrl + '/api/config', { headers: operator, signal: AbortSignal.timeout(5000) });
  assert.equal(config.status, control ? 200 : 404);
  if (control) assert.equal((await config.json()).publishedWorkflowsBasePath, '/workflows');
  else {
    assert.deepEqual(await config.json(), { error: 'Not found' });
    const login = await fetch(baseUrl + '/ui-auth', {
      method: 'POST',
      headers: { ...trustedProxyHeaders(), 'content-type': 'application/json' },
      body: JSON.stringify({ key: fixtureKey }),
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(login.status, 404);
    assert.deepEqual(await login.json(), { error: 'Not found' });
  }

  const capabilities = await fetch(`${baseUrl}/api/workflow-events/capabilities`, {
    headers: operator,
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(capabilities.status, control ? 200 : 404);
  if (control) {
    assert.equal(capabilities.headers.get('cache-control'), 'no-store');
    assert.equal((await capabilities.json()).protocol, 1);
  } else assert.deepEqual(await capabilities.json(), { error: 'Not found' });

  // Reach the child router with authorized, malformed input. A parent 403 alone cannot prove it mounted.
  for (const path of [
    '/native/readdir',
    '/shell/exec',
    '/plugins/install-package',
    '/projects/load',
    '/runtime-libraries/install',
  ]) {
    const response = await fetch(baseUrl + '/api' + path, {
      method: 'POST',
      headers: { ...operator, 'content-type': 'application/json' },
      body: '{',
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(response.status, control ? 400 : 404, path);
    await response.arrayBuffer();
  }

  const history = await fetch(baseUrl + '/api/deployment-status/resources?period=invalid', {
    headers: operator,
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(history.status, control ? 400 : 404);
  assert.deepEqual(await history.json(), { error: control ? 'Invalid resource period' : 'Not found' });

  for (const [method, path, expected, body] of [
    ['POST', '/ui-auth', control ? 403 : 404],
    ['GET', '/ui-auth/check', control ? 403 : 404],
    ['GET', '/ui-auth/prompt', control ? 403 : 404],
    ['GET', '/ui-auth/oauth/start', control ? 403 : 404],
    ['GET', '/api/app-settings/runtime-limits', control ? 403 : 404],
    ['GET', '/api/workflow-events/capabilities', control ? 403 : 404],
    ['GET', '/api/workflow-events/dashboard', control ? 403 : 404],
    ['POST', '/api/workflow-events/dashboard', control ? 403 : 404, '{'],
    ['GET', '/internal/executor-runtime-config', control ? 403 : 404],
    ['POST', '/internal/resource-monitoring', control ? 403 : 404],
    ['POST', '/internal/workflow-events', control ? 403 : 404],
    ['GET', '/apps/auth/callback?error=access_denied', serving ? 303 : 404],
    ['GET', '/apps/auth/dummy', serving ? 403 : 404],
    ['GET', '/apps/auth/logout', serving ? 303 : 404],
    // A malformed body must not mask a missing mount or a rejected upload.
    ['POST', '/workflows/-/release-echo', published ? 401 : 404, '{'],
    ['POST', '/workflows/missing', published ? 401 : 404, '{'],
    ['POST', '/workflows-latest/missing', control ? 401 : 404, '{'],
    ['GET', '/apps/missing/app.json', published ? 401 : 404],
    ['POST', '/apps/missing/dashboard', published ? 401 : 404, '{'],
    ['POST', '/apps-latest/missing/dashboard', control ? 401 : 404, '{'],
    ['POST', '/apps/missing/actions/run', published ? 401 : 404, '{'],
    ['GET', '/apps-latest/missing/app.json', control ? 401 : 404],
    ['POST', '/apps-latest/missing/actions/run', control ? 401 : 404, '{'],
  ] as const) {
    const response = await fetch(baseUrl + path, {
      method,
      redirect: 'manual',
      headers: body ? { 'content-type': 'application/json' } : undefined,
      body,
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(response.status, expected, `${method} ${path}`);
    if (expected === 404) assert.deepEqual(await response.json(), { error: 'Not found' }, path);
    else await response.arrayBuffer();
  }

  // With the public gate enabled, internal workflow routes must still work without a bearer.
  const bearer = { authorization: 'Bearer ' + fixtureKey };
  for (const [path, method, mounted, error, headers] of [
    ['/workflows', 'POST', published, 'Published workflow not found', bearer],
    ['/internal/workflows', 'POST', published, 'Published workflow not found', undefined],
    ['/workflows-latest', 'POST', control, 'Latest workflow not found', bearer],
    ['/internal/workflows-latest', 'POST', control, 'Latest workflow not found', undefined],
    ['/apps', 'GET', published, 'Published Rivet web app not found', operator],
    ['/apps-latest', 'GET', control, 'Latest Rivet web app not found', operator],
  ] as const) {
    await assertRoute404(baseUrl + path + '/missing', method, mounted ? error : undefined, headers);
  }
}

const workflowRoutes = [
  ['/api/workflows/recordings/runs?page=0', 'GET', undefined, 500, 'Internal server error'],
  ['/api/workflows/recordings/missing', 'DELETE', undefined, 404, 'Recording not found'],
  ['/api/workflows/run-statistics/query', 'POST', '{', 400, undefined],
  ['/api/workflows/projects/published-versions', 'GET', undefined, 400, 'Missing relativePath'],
  ['/api/workflows/projects/published-versions/restore', 'POST', '{', 400, undefined],
  ['/api/workflows/projects/web-apps', 'GET', undefined, 400, 'Missing relativePath'],
  ['/api/workflows/projects/web-apps/publish', 'POST', '{', 400, undefined],
  ['/api/workflows/projects/publish', 'POST', '{', 400, undefined],
  ['/api/workflows/projects/reference-recovery', 'POST', '{', 400, undefined],
  ['/api/workflows/evaluation-runs?projectId=project-a', 'GET', undefined, 200, undefined],
  ['/api/workflows/evaluation-runs/history', 'GET', undefined, 400, 'Invalid evaluation history query.'],
  ['/api/workflows/evaluation-runs/hosted', 'POST', '{', 400, undefined],
  ['/api/workflows/evaluation-runs/library/mutations', 'POST', '{', 400, undefined],
  ['/api/workflows/evaluation-runs/recordings/missing', 'PUT', '{', 400, undefined],
] as const;

// Validation of the shared management router only needs one mounted profile.
const controlValidation = [
  // Retired and unknown routes hit the fallback before any body parser.
  ['/api/does-not-exist', 'POST', '{', 404, 'Not found'],
  ['/api/app-settings/local-upgrade', 'GET', undefined, 404, 'Not found'],
  ['/api/app-settings/local-upgrade/setup', 'GET', undefined, 404, 'Not found'],
  ['/api/app-settings/local-upgrade/prepare', 'POST', '{', 404, 'Not found'],
  ['/api/app-settings/vm-migration', 'GET', undefined, 404, 'Not found'],
  ['/api/app-settings/vm-migration/run', 'POST', '{', 404, 'Not found'],
  ['/api/legacy-restore', 'GET', undefined, 404, 'Not found'],
  ...['upload', 'start', 'cancel', 'retry', 'proceed-anyway'].map(
    (action) => ['/api/legacy-restore/' + action, 'POST', '{', 404, 'Not found'] as const,
  ),
  ['/api/workflows/run-statistics/targets?surface=invalid', 'GET', undefined, 500, 'Internal server error'],
  ['/api/workflows/run-statistics/query', 'POST', '{}', 400, undefined],
  [
    '/api/workflows/run-statistics/query',
    'POST',
    JSON.stringify({
      target: { surface: 'endpoint', workflowId: 'fixture' },
      runKind: 'both',
      period: { from: '2026-11-14T12:00:00Z', to: '2026-11-13T12:00:00Z' },
    }),
    400,
    undefined,
  ],
  ['/api/workflows/recordings/runs', 'POST', '{', 404, 'Not found'],
  [
    '/api/workflows/projects/published-versions?relativePath=..%2Foutside',
    'GET',
    undefined,
    400,
    'Invalid relativePath',
  ],
  ['/api/workflows/projects/web-apps?relativePath=..%2Foutside', 'GET', undefined, 400, 'Invalid relativePath'],
  [
    '/api/workflows/projects/published-versions?relativePath=%20%2Fmissing.rivet-project%2F%20',
    'GET',
    undefined,
    404,
    'Project not found',
  ],
  ['/api/workflows/projects/published-versions', 'POST', '{', 404, 'Not found'],
  ['/api/workflows/projects/publish', 'POST', '{}', 400, 'Missing relativePath'],
  ['/api/workflows/evaluation-runs/unknown/path', 'GET', undefined, 404, 'Not found'],
  ['/api/workflows/evaluation-runs/library', 'POST', '{', 404, 'Not found'],
] as const;

async function assertWorkflowManagement(baseUrl: string, { profile, control }: (typeof profileCases)[number]) {
  const operator = operatorSessionHeaders();
  // Verify the shared operator guard once per method, including malformed writes.
  for (const [method, path] of [
    ['GET', '/recordings/runs?pageSize=1'],
    ['DELETE', '/recordings/missing'],
    ['POST', '/projects/publish'],
    ['PUT', '/evaluation-runs/recordings/missing'],
  ]) {
    for (const headers of [{}, trustedProxyHeaders()]) {
      const response = await fetch(baseUrl + '/api/workflows' + path, {
        method,
        headers: { ...headers, 'content-type': 'application/json' },
        body: method === 'POST' || method === 'PUT' ? '{' : undefined,
        signal: AbortSignal.timeout(5000),
      });
      assert.equal(response.status, control ? 403 : 404, path);
      assert.deepEqual(await response.json(), { error: control ? 'Forbidden' : 'Not found' }, path);
    }
  }

  const cases = profile === 'control' ? [...workflowRoutes, ...controlValidation] : workflowRoutes;
  for (const [path, method, body, status, error] of cases) {
    const response = await fetch(baseUrl + path, {
      method,
      headers: { ...operator, 'content-type': 'application/json' },
      body,
      signal: AbortSignal.timeout(5000),
    });
    const label = method + ' ' + path;
    assert.equal(response.status, control ? status : 404, label);
    const result = await response.json();
    if (!control || error) assert.deepEqual(result, { error: control ? error : 'Not found' }, label);
    else if (status === 200) assert.deepEqual(result, [], label);
    else assert.equal(typeof result.error, 'string', label);
  }
  if (!control) return;
  const response = await fetch(baseUrl + '/api/workflows/recordings/runs?pageSize=1', {
    headers: operator,
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control') ?? '', /no-store/);
  const page = await response.json();
  assert.equal(page.totalRuns, 0);
  assert.deepEqual(page.runs, []);

  const url = baseUrl + '/api/app-settings/runtime-limits';
  const settings = await fetch(url, { headers: operator, signal: AbortSignal.timeout(5000) });
  assert.equal(settings.status, 200);
  await settings.arrayBuffer();
  const updated = await fetch(url, {
    method: 'PATCH',
    headers: { ...operator, 'content-type': 'application/json' },
    body: JSON.stringify({ commandTimeoutSeconds: 73 }),
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(updated.status, 200);
  assert.equal((await updated.json()).commandTimeoutSeconds, 73);
}

for (const role of profileCases) {
  const { profile, control } = role;
  test(`${profile} serves only its allowed workflow, web-app and control routes`, async (t) => {
    await withApiEnv({ RIVET_SERVER_UI_AUTH_MODE: 'key' }, async () => {
      await writeWorkflowEndpointAuthSettings({ requireBearerAuth: true });
      await writeWebAppAuthSettings({ mode: 'ui-gate' });
      const server = await startServer(profile);
      try {
        await assertProfileBoundaries(server.baseUrl, role);
        // Invalid recording filters currently return redacted 500s.
        if (control) t.mock.method(console, 'error', () => {});
        await assertWorkflowManagement(server.baseUrl, role);
      } finally {
        await server.close();
      }
    });
  });
}

test('private housekeeping exposes no serving routes and checks worker identity before workflow access', async () => {
  const incarnation = randomUUID();
  const capability = 'b'.repeat(64);
  await withApiEnv(
    {
      RIVET_DEPLOYMENT_TOPOLOGY: 'replicated',
      RIVET_HA_CONTROL_PLANE_MODE: 'singleton-overlap',
      RIVET_HA_MAINTENANCE: '1',
      RIVET_PROCESS_INCARNATION: incarnation,
      RIVET_HOUSEKEEPING_CAPABILITY: capability,
    },
    async () => {
      const server = await startServer('control');
      try {
        const headers = trustedProxyHeaders();
        const url = server.baseUrl + '/api/workflows/tree';
        const identity = {
          'x-rivet-housekeeping-incarnation': incarnation,
          'x-rivet-housekeeping-capability': capability,
        };
        const unauthorized = await fetch(url, { headers: identity });
        assert.equal(unauthorized.status, 403);
        await unauthorized.arrayBuffer();
        const rejected = await fetch(url, { headers });
        assert.equal(rejected.status, 503);
        assert.equal((await rejected.json()).code, 'housekeeping_handover');
        const allowed = await fetch(url, { headers: { ...headers, ...identity } });
        assert.equal(allowed.status, 200);
        await allowed.arrayBuffer();
        await assertProfileBoundaries(server.baseUrl, { control: false, published: false });
      } finally {
        await server.close();
      }
    },
  );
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
      process.env.RIVET_MAINTENANCE_ROOT = path.join(process.env.RIVET_APP_DATA_ROOT!, 'no-owner-yet');
      const snapshot = {
        ok: true,
        profile: 'control' as const,
        state: 'ready' as 'ready' | 'draining',
        checkedAt: null,
        checks: [],
      };
      const server = await startServer('control', {
        health: { getLiveness: () => snapshot, getReadiness: () => snapshot },
      });
      const read = async () => {
        const res = await fetch(`${server.baseUrl}/api/deployment-status`, {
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
      } finally {
        await server.close();
        await disposeRuntimeLibrariesBackend();
      }
    },
  );
});

test('invalid deployment topology fails API startup preconditions', async () => {
  await withApiEnv({ RIVET_DEPLOYMENT_TOPOLOGY: 'cluster' }, async () => {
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

test('protected uploads reject before JSON parsing and close the connection', async () => {
  await withApiEnv({ RIVET_SERVER_UI_AUTH_MODE: 'key' }, async () => {
    await writeWorkflowEndpointAuthSettings({ requireBearerAuth: true });
    await writeWebAppAuthSettings({ mode: 'ui-gate' });
    const server = await startServer('combined');
    const operator = operatorSessionHeaders();
    const large = '{' + 'x'.repeat(1024 * 1024);
    try {
      for (const [path, headers, status, message, body = large] of [
        ['/workflows/missing', {}, 401, { message: 'Unauthorized' }],
        ['/workflows/-/release-echo', operator, 401, 'Unauthorized'],
        ['/workflows-latest/missing', {}, 401, { message: 'Unauthorized' }],
        ['/api/workflows/move', {}, 403, 'Forbidden'],
        ['/api/workflows/local-editor-recordings', {}, 403, 'Forbidden', '{"recordingSerialized":'],
        ['/apps/missing/actions/run', {}, 401, 'Unauthorized'],
        ['/apps/missing/actions/run', operator, 404, 'Published Rivet web app not found'],
        ['/apps-latest/missing/actions/run', operator, 404, 'Latest Rivet web app not found'],
      ] as const) {
        const response = await fetch(server.baseUrl + path, {
          method: 'POST',
          headers: { ...headers, 'content-type': 'application/json' },
          body,
          signal: AbortSignal.timeout(5000),
        });
        const label = `${path} expected ${status}`;
        assert.equal(response.status, status, label);
        assert.equal(response.headers.get('connection'), 'close', label);
        const result = await response.json();
        if (typeof message === 'object') assert.equal(result.error.message, message.message, label);
        else if (status === 404) assert.equal(result.error, message, label);
        else assert.deepEqual(result, { error: message }, label);
      }

      // Leave the body open. The recording limit must be enforced from headers alone.
      for (const [path, method, limit] of [
        ['/api/workflows/local-editor-recordings/', 'POST', MAX_LOCAL_EDITOR_RECORDING_REQUEST_BYTES],
        ['/api/workflows/evaluation-runs/recordings/large', 'PUT', MAX_EVALUATION_RECORDING_BYTES],
      ] as const) {
        const response = await requestBody(server.baseUrl + path, {
          method,
          headers: { ...operator, 'content-type': 'application/json', 'content-length': String(limit + 1) },
          leaveOpen: true,
        });
        assert.equal(response.status, 413, path);
        assert.equal(response.headers.connection, 'close', path);
      }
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
  for (const { profile, control, published } of profileCases) {
    assert.equal(isWebAppSocketRouteEnabled('published', profile), published, profile);
    assert.equal(isWebAppSocketRouteEnabled('latest', profile), control, profile);
  }
});

test('proxy startup configuration remains authenticated and readable while storage admission is fenced', async () => {
  for (const profile of ['combined', 'control'] as const) {
    await withApiEnv({ RIVET_SERVER_UI_AUTH_MODE: 'key' }, async () => {
      const initialSettings = createProxySettingsSnapshot();
      fs.mkdirSync(process.env.RIVET_APP_DATA_ROOT!, { recursive: true });
      fs.writeFileSync(path.join(process.env.RIVET_APP_DATA_ROOT!, 'vm-migration-maintenance.json'), '{}');
      const code = 'vm_migration_maintenance';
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
        assert.deepEqual(fs.readdirSync(process.env.RIVET_APP_DATA_ROOT!, { recursive: true }).sort(), existingFiles);
      } finally {
        await server.close();
      }
    });
  }
});

async function assertProxySettings(baseUrl: string) {
  const unauthenticatedProxySettings = await fetch(`${baseUrl}/internal/app-settings/proxy-config`, {
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(unauthenticatedProxySettings.status, 403);
  await unauthenticatedProxySettings.arrayBuffer();

  const proxySettingsResponse = await fetch(`${baseUrl}/internal/app-settings/proxy-config`, {
    headers: trustedProxyHeaders(),
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(proxySettingsResponse.status, 200);
  assert.equal(proxySettingsResponse.headers.get('cache-control'), 'no-store');
  const proxySettingsText = await proxySettingsResponse.text();
  assert.ok(!proxySettingsText.includes(fixtureKey));
  assert.doesNotMatch(proxySettingsText, /clientSecret|storageAccessKey/);
  const proxySettings = JSON.parse(proxySettingsText) as {
    revision: string;
    publishedWorkflowsBasePath: string;
    latestAppsBasePath: string;
  };
  assert.match(proxySettings.revision, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(proxySettings.publishedWorkflowsBasePath, '/workflows');
  assert.equal(proxySettings.latestAppsBasePath, '/apps-latest');
}

test('control UI login sets the operator cookie and config uses the trusted forwarded origin', async () => {
  await withApiEnv({ RIVET_SERVER_UI_AUTH_MODE: 'key' }, async () => {
    const server = await startServer('control');
    try {
      const uiAuthResponse = await fetch(`${server.baseUrl}/ui-auth`, {
        method: 'POST',
        headers: {
          ...trustedProxyHeaders(),
          'content-type': 'application/json',
        },
        body: JSON.stringify({ key: fixtureKey }),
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
    } finally {
      await server.close();
    }
  });
});

test('a combined API serving during maintenance moves all public routes on one save', async () => {
  // Only a dedicated control worker becomes private when it also owns maintenance.
  await withApiEnv({ RIVET_HA_MAINTENANCE: '1' }, async (backend) => {
    await writeWorkflowEndpointAuthSettings({ requireBearerAuth: false });
    await writeWebAppAuthSettings({ mode: 'none' });
    const limit = 1024 * 1024;
    await writeRuntimeLimitSettings({ webAppActionRequestLimitBytes: limit });
    const server = await startServer('combined');
    const { baseUrl } = server;
    const routes = [
      ['POST', '/workflows', '/published-workflows', 'Published workflow not found'],
      ['POST', '/workflows-latest', '/draft-workflows', 'Latest workflow not found'],
      ['GET', '/apps', '/published-apps', 'Published Rivet web app not found'],
      ['GET', '/apps-latest', '/draft-apps', 'Latest Rivet web app not found'],
    ] as const;
    try {
      for (const [method, original, , error] of routes) {
        await assertRoute404(baseUrl + original + '/missing', method, error);
      }
      const draft = {
        publishedWorkflowsBasePath: 'published-workflows',
        latestWorkflowsBasePath: 'draft-workflows',
        publishedAppsBasePath: 'published-apps',
        latestAppsBasePath: 'draft-apps',
      };
      const saved = await putSettings(baseUrl, 'public-routes', draft);
      const row = await backend.read(publicRouteSettingsRepository.descriptor.key);
      assert.ok(row);
      for (const [key, slug] of Object.entries(draft)) {
        assert.equal(saved[key], '/' + slug, key);
        assert.equal(row.value[key], saved[key], key);
      }
      for (const path of ['/api/config', '/internal/app-settings/proxy-config']) {
        const response = await fetch(baseUrl + path, {
          headers: trustedProxyHeaders(),
          signal: AbortSignal.timeout(5000),
        });
        assert.equal(response.status, 200, path);
        const config = await response.json();
        for (const key of Object.keys(draft)) assert.equal(config[key], saved[key], path + ' ' + key);
      }
      for (const [method, original, moved, error] of routes) {
        await assertRoute404(baseUrl + original + '/missing', method);
        await assertRoute404(baseUrl + moved + '/missing', method, error);
        if (method === 'GET') {
          // An absent app is resolved before checking the declared action body size, even with a trailing slash.
          for (const suffix of ['/actions/run', '/actions/run/']) {
            const url: string = `${baseUrl}${moved}/missing${suffix}`;
            const response = await requestBody(url, {
              headers: { 'content-type': 'application/json', 'content-length': String(limit + 1) },
              leaveOpen: true,
            });
            assert.equal(response.status, 404, url);
            assert.equal(JSON.parse(response.body).error, error, url);
          }
        }
      }

      // OAuth follows the published app base and must receive the original query string.
      const logout = await fetch(baseUrl + '/published-apps/auth/logout?return_to=%2Fdashboard%3Fq%3D1', {
        redirect: 'manual',
        signal: AbortSignal.timeout(5000),
      });
      assert.equal(logout.status, 303);
      assert.equal(logout.headers.get('location'), '/dashboard?q=1');
      assert.match(logout.headers.get('cache-control') ?? '', /no-store/);
      await logout.arrayBuffer();
      await assertRoute404(baseUrl + '/apps/auth/logout', 'GET');
      await assertRoute404(baseUrl + '/published-apps-extra/auth/logout', 'GET');

      await assertRoute404(baseUrl + '/workflows/-/release-echo', 'POST');
      const echo = await fetch(baseUrl + '/published-workflows/-/release-echo', {
        method: 'POST',
        signal: AbortSignal.timeout(5000),
      });
      assert.equal(echo.status, 401);
      assert.equal((await echo.json()).error, 'Unauthorized');
      await assertRoute404(baseUrl + '/internal/workflows/missing', 'POST', 'Published workflow not found');
      await assertRoute404(baseUrl + '/internal/workflows-latest/missing', 'POST', 'Latest workflow not found');
    } finally {
      await server.close();
    }
  });
});

test('enforced replies require worker custody or terminal handoff and never wait for an async tail', async (t) => {
  await withApiEnv({}, async () => {
    await writeWorkflowEndpointAuthSettings({ requireBearerAuth: false });
    const { storage } = managedFixture;
    const item = await storage.createWorkflowProjectItem('', 'Handoff fixture');
    await storage.publishWorkflowProjectItem(item.relativePath, { endpointName: 'handoff-probe' });
    const admission = createPublishedExecutionAdmission({ mode: 'enforce', maxActiveRuns: 2, retryAfterSeconds: 1 });
    t.mock.method(getPublishedExecutionAdmission(), 'acquire', admission.acquire);
    let graphSettled = true;
    let failure: 'capture' | 'settlement' | 'capacity' | undefined;
    let response: import('node:http').ServerResponse;
    const sentBeforeHandoff: boolean[] = [];
    const permitsAfterOutput: number[] = [];
    const releaseAdmission = t.mock.fn(() => {});
    let hosted = false;
    const worker = await startServer('execution', {
      workflowSessionFactory: async () => ({
        async runEncoded(foreground) {
          foreground({ json: '"ok"', durationMs: 7, graphSettled }, hosted ? releaseAdmission : undefined);
          sentBeforeHandoff.push(response.writableEnded);
          permitsAfterOutput.push(admission.getSnapshot().activeRuns);
          if (failure === 'settlement') throw new Error('worker cleanup failed after foreground success');
          const createdAt = new Date().toISOString();
          const capture = failure ? recordingMemory.reserveEncodedCapture(2, createdAt) : undefined;
          if (capture) recordingMemory.acceptEncodedCapture(capture, '{}');
          return {
            invoked: true,
            createdAt,
            encodedRecording: capture,
            durationMs: 9,
            recorder: null,
            status: 'succeeded',
          };
        },
      }),
    });
    worker.server.prependListener('request', (_req, res) => {
      response = res;
    });
    try {
      const initial = recordingMemory.snapshot();
      const diagnostics = t.mock.method(console, 'error', () => {});
      const faults = t.mock.method(getStudioMetrics(), 'recordWorkflowRecordingPersistenceFailure', () => {});
      const drops = t.mock.method(getStudioMetrics(), 'recordWorkflowRecordingPersistenceDrop', () => {});
      const inspection = t.mock.method(recordingMemory, 'retainedBytes', () => {
        throw new Error('recording inspection failed');
      });
      for (const [limit, settled, fault, workerCustody] of [
        [2, true],
        [1, true],
        [1, false],
        [1, true, 'capture'],
        [1, true, 'settlement'],
        [1, true, 'capacity'],
        [1, true, undefined, true],
        [1, false, undefined, true],
      ] as const) {
        admission.setMaxActiveRuns(limit);
        hosted = workerCustody === true;
        graphSettled = settled;
        failure = fault;
        if (fault === 'capacity') t.mock.method(recordingMemory, 'retain', () => false);
        const reply = await fetch(worker.baseUrl + '/workflows/handoff-probe', {
          method: 'POST',
          signal: AbortSignal.timeout(5000),
        });
        assert.equal(reply.status, 200);
        assert.equal(reply.headers.get('x-duration-ms'), '7');
        assert.equal(await reply.json(), 'ok');
        assert.equal(admission.getSnapshot().activeRuns, 0);
        if (fault) {
          const correlationId = reply.headers.get('x-rivet-correlation-id');
          assert.ok(correlationId);
          assert.ok(
            diagnostics.mock.calls.some(({ arguments: [, context] }) => context?.correlationId === correlationId),
            'each loss without a durable row must identify the affected request',
          );
        }
      }
      assert.deepEqual(sentBeforeHandoff, [false, false, true, false, false, false, true, true]);
      assert.deepEqual(permitsAfterOutput, [1, 1, 1, 1, 1, 1, 0, 1]);
      assert.equal(releaseAdmission.mock.callCount(), 1);
      assert.equal(inspection.mock.callCount(), 1);
      assert.equal(faults.mock.callCount(), 2);
      assert.equal(drops.mock.callCount(), 1);
      assert.deepEqual(recordingMemory.snapshot(), initial);
    } finally {
      await worker.close();
    }
  });
});

function enableVisitorOAuth() {
  return writeWebAppAuthSettings({
    mode: 'oauth',
    provider: 'dummy',
    dummyEmail: 'default@example.test',
    sessionSecret: 'fixture-session-secret',
  });
}

async function saveWebAppProject(
  name: string,
  {
    graphs = [[WEB_APP_TEST_UI_GRAPH_ID, name]],
    components,
  }: { graphs?: [string, string][]; components?: UiGraphComponent[] } = {},
) {
  const { storage, rivetNode } = managedFixture;
  await storage.initializeWorkflowStorage();
  const item = await storage.createWorkflowProjectItem('', name);
  const loaded = await storage.loadHostedProject(item.absolutePath);
  const project = createWebAppProjectWithUiGraphs(rivetNode, loaded.contents, graphs);
  if (components) project.uiGraphs![WEB_APP_TEST_UI_GRAPH_ID]!.components = components;
  await storage.saveHostedProject({
    projectPath: item.absolutePath,
    contents: serializeWebAppProject(rivetNode, project),
    datasetsContents: loaded.datasetsContents,
  });
  return item;
}

test('published web app requests fail closed without disclosing a policy lookup failure', async (t) => {
  await withApiEnv({}, async () => {
    await enableVisitorOAuth();
    const failure = new Error('private database detail');
    const diagnostics = t.mock.method(console, 'error', (..._args: unknown[]) => {});
    t.mock.method(await getWorkflowExecutionSources(), 'resolveWebAppAccessPolicy', async () => {
      throw failure;
    });
    const server = await startServer('combined');
    try {
      for (const path of ['', '/app.json', '/actions/run']) {
        const response = await fetch(server.baseUrl + '/apps/lookup-failure' + path, {
          method: path === '/actions/run' ? 'POST' : 'GET',
        });
        assert.equal(response.status, 500, path);
        const body = await response.text();
        assert.doesNotMatch(body, /private database detail/);
        assert.match(body, /Internal server error/);
      }
      assert.ok(diagnostics.mock.calls.some((call) => call.arguments.includes(failure)));
    } finally {
      await server.close();
    }
  });
});

async function signInWebAppVisitor(baseUrl: string, email: string) {
  const headers = { ...trustedProxyHeaders(), 'x-rivet-client-ip': '127.0.0.1' };
  const login = await fetch(baseUrl + '/apps/private-app?auth_action=login', { headers, redirect: 'manual' });
  assert.equal(login.status, 302);
  const providerUrl = new URL(login.headers.get('location')!);
  assert.equal(providerUrl.origin + providerUrl.pathname, baseUrl + '/apps/auth/dummy');
  const state = providerUrl.searchParams.get('state');
  assert.ok(state);
  const form = await fetch(providerUrl, { headers });
  assert.equal(form.status, 200);
  const html = await form.text();
  assert.match(html, /value="default@example\.test"/);
  assert.ok(html.includes(`name="state" value="${state}"`));
  const provider = await fetch(providerUrl.origin + providerUrl.pathname, {
    method: 'POST',
    headers,
    body: new URLSearchParams({ state, email }),
    redirect: 'manual',
  });
  assert.equal(provider.status, 303);
  const location = provider.headers.get('location')!;
  assert.match(location, /^\/apps\/auth\/callback\?/);
  const callback = await fetch(baseUrl + location, {
    headers: { ...headers, cookie: oauthCookie(login.headers.getSetCookie(), 'rivet_web_app_oauth_state') },
    redirect: 'manual',
  });
  assert.equal(callback.status, 303);
  assert.equal(callback.headers.get('location'), '/apps/private-app');
  const cookie = oauthCookie(callback.headers.getSetCookie(), 'rivet_web_app_oauth_session');
  return { headers: { ...headers, cookie } };
}

// Change policy only after admission, while the JSON parser is waiting for the rest of the body.
async function uploadDuringChange(
  server: Awaited<ReturnType<typeof startServer>>,
  url: string,
  action: unknown,
  change: () => Promise<unknown>,
  headers: Record<string, string> = {},
) {
  const signal = AbortSignal.timeout(10_000);
  const upload = http.request(url + '/actions/run', {
    method: 'POST',
    headers: { origin: server.baseUrl, 'content-type': 'application/json', ...headers },
    signal,
  });
  const body = JSON.stringify(action);
  const admitted = once(server.server, 'request', { signal }).then(async ([request]) => {
    if (!request.readableFlowing) await once(request, 'resume', { signal });
    await change();
    upload.end(body.slice(1));
  });
  try {
    const response = once(upload, 'response');
    upload.write(body.slice(0, 1));
    const [[result]] = await Promise.all([response, admitted]);
    result.resume();
    return result.statusCode;
  } finally {
    upload.destroy();
  }
}

test('a pending upload checks the gate, client trust and publication again before execution', async () => {
  await withApiEnv({ RIVET_SERVER_UI_AUTH_MODE: 'key' }, async () => {
    await writeWebAppAuthSettings({ mode: 'none' });
    const { storage } = managedFixture;
    const item = await saveWebAppProject('Upload permissions');
    await storage.publishWorkflowProjectWebApps(item.relativePath, [
      { uiGraphId: WEB_APP_TEST_UI_GRAPH_ID, slug: 'upload-permissions' },
    ]);
    const server = await startServer('combined');
    const url = server.baseUrl + '/apps/upload-permissions';
    try {
      const action = {
        componentId: WEB_APP_TEST_ACTION_COMPONENT_ID,
        revisionKey: extractWebAppRevisionKey(await (await fetch(url)).text()),
        state: { prompt: 'pending' },
        storage: {},
      };
      assert.equal(await uploadDuringChange(server, url, action, enableVisitorOAuth), 401, 'OAuth enabled');

      await writeTrustedClientSettings({ trustedClients: ['10.20.0.0/16'] });
      const trusted = { ...trustedProxyHeaders(), 'x-rivet-client-ip': '10.20.1.2' };
      const revokeTrust = () => writeTrustedClientSettings({ trustedClients: [] });
      assert.equal(await uploadDuringChange(server, url, action, revokeTrust, trusted), 401, 'Client lost trust');

      await writeWebAppAuthSettings({ mode: 'none' });
      const unpublish = () => storage.unpublishWorkflowProjectWebApp(item.relativePath, WEB_APP_TEST_UI_GRAPH_ID);
      assert.equal(await uploadDuringChange(server, url, action, unpublish), 404, 'App unpublished');
    } finally {
      await storage.flushWorkflowExecutionRecordingPersistence();
      await server.close();
    }
  });
});

test('public access opens only the published web app, isolates visitors and revokes pending access on save', async (t) => {
  const env = {
    RIVET_SERVER_UI_AUTH_MODE: 'key',
    RIVET_ENABLE_DEVELOPMENT_AUTH: 'true',
    RIVET_DEVELOPMENT_AUTH_CLIENTS: '127.0.0.1',
  };
  await withApiEnv(env, async () => {
    await enableVisitorOAuth();
    const { storage } = managedFixture;
    const item = await saveWebAppProject('Public web app', {
      graphs: [
        [WEB_APP_TEST_UI_GRAPH_ID, 'Public'],
        ['private-graph', 'Private'],
      ],
    });
    const allowedEmails = ['member@example.com'];
    const published = await storage.publishWorkflowProjectWebApps(item.relativePath, [
      { uiGraphId: WEB_APP_TEST_UI_GRAPH_ID, slug: 'open-app', allowedEmails: ['*@*', ...allowedEmails] },
      { uiGraphId: 'private-graph', slug: 'private-app', allowedEmails },
    ]);
    const server = await startServer('combined');
    const { baseUrl } = server;
    const url = baseUrl + '/apps/open-app';
    const socketUrl = url.replace('http:', 'ws:') + '/actions/ws';
    const headers = { origin: baseUrl };
    let sockets: Awaited<ReturnType<typeof initializeWebAppActionWebSockets>> | undefined;
    const connections: Awaited<ReturnType<typeof connectWebSocket>>[] = [];
    try {
      sockets = await initializeWebAppActionWebSockets(server.server);
      const html = await fetch(url);
      assert.equal(html.status, 200);
      const visitor = html.headers.get('set-cookie');
      assert.ok(visitor);
      assert.match(visitor, /HttpOnly/i);
      assert.match(visitor, /Path=\/apps;/);
      const cookie = visitor.split(';')[0]!;
      const action = {
        componentId: WEB_APP_TEST_ACTION_COMPONENT_ID,
        revisionKey: extractWebAppRevisionKey(await html.text()),
        state: { prompt: 'public action' },
        storage: {},
      };
      const appJson = await fetch(url + '/app.json');
      assert.equal(appJson.status, 200);
      assert.equal(appJson.headers.get('cache-control'), 'no-store');
      assert.doesNotMatch(await appJson.text(), /member@example\.com/);
      assert.equal((await fetch(baseUrl + '/apps/private-app', { headers: { cookie } })).status, 401);
      assert.equal((await fetch(baseUrl + '/apps-latest/open-app')).status, 401);
      const member = await signInWebAppVisitor(baseUrl, 'Member@example.com');
      const outsider = await signInWebAppVisitor(baseUrl, 'outsider@example.com');
      const privatePage = await fetch(baseUrl + '/apps/private-app?story=42', member);
      assert.equal(privatePage.status, 200);
      assert.ok(
        (await privatePage.text()).includes(
          'href="/apps/auth/logout?return_to=%2Fapps%2Fprivate-app%3Fstory%3D42&amp;select_account=1"',
        ),
      );
      const draft = baseUrl + '/apps-latest/open-app/app.json';
      assert.equal((await fetch(draft, member)).status, 200);
      assert.equal((await fetch(draft, outsider)).status, 403);
      assert.equal((await fetch(url + '/app.json', outsider)).status, 200);
      const run = (origin: string) =>
        fetch(url + '/actions/run', {
          method: 'POST',
          headers: { origin, 'content-type': 'application/json' },
          body: JSON.stringify(action),
        });
      assert.equal((await run('https://other.example')).status, 403);
      const result = await run(baseUrl);
      assert.equal(result.status, 200);
      const payload = await result.json();
      assert.deepEqual(payload.statePatch, { result: 'public action' });
      assert.deepEqual(payload.outputs, {});
      const management = await fetch(baseUrl + '/api/workflows/projects/web-apps/access', {
        method: 'PATCH',
        headers: { ...trustedProxyHeaders(), cookie, 'content-type': 'application/json' },
        body: '{}',
      });
      assert.equal(management.status, 403);
      const latestSocket = socketUrl.replace('/apps/', '/apps-latest/');
      assert.equal((await expectWebSocketConnectionFailure(latestSocket, { headers })).statusCode, 401);
      const loads = t.mock.method(await getWorkflowExecutionSources(), 'loadPublishedWebAppExecutionProject');
      const rejected = await expectWebSocketConnectionFailure(socketUrl.replace('open-app', 'private-app'), {
        headers: { ...headers, ...outsider.headers, 'x-forwarded-proto': 'http' },
      });
      assert.equal(rejected.statusCode, 403);
      assert.equal(loads.mock.callCount(), 0, 'Rejected visitors should not load the private project');
      loads.mock.restore();
      const forwarded = {
        ...member.headers,
        origin: 'https://apps.example.test:9443',
        'x-forwarded-host': 'apps.example.test:9443, internal',
        'x-forwarded-proto': 'https, http',
      };
      assert.equal((await fetch(draft, { headers: forwarded })).status, 200);
      closeWebSocket(await connectWebSocket(latestSocket, { headers: forwarded }));
      const crossOrigin = await expectWebSocketConnectionFailure(socketUrl, {
        headers: { origin: 'https://other.example' },
      });
      assert.equal(crossOrigin.statusCode, 403);

      const requestId = randomUUID();
      const start = async (visitorCookie: string, prompt: string) => {
        const socket = await connectWebSocket(socketUrl, { headers: { ...headers, cookie: visitorCookie } });
        connections.push(socket);
        const ready = waitForWebSocketMessages(socket, ['server.ready']);
        socket.send(JSON.stringify({ type: 'client.hello', protocolVersion: 1 }));
        await ready;
        const completed = waitForWebSocketMessages(socket, ['action.completed'], {
          parser(raw) {
            const frame = JSON.parse(raw.toString());
            return { message: frame.type, data: frame.statePatch };
          },
        });
        socket.send(JSON.stringify({ type: 'action.start', requestId, ...action, state: { prompt } }));
        return (await completed).at(-1)?.data;
      };
      assert.deepEqual(await start(cookie, 'first'), { result: 'first' });
      assert.deepEqual(await start(cookie, 'retry'), { result: 'first' });
      const other = await fetch(url);
      const otherCookie = other.headers.get('set-cookie')!.split(';')[0]!;
      await other.text();
      assert.deepEqual(await start(otherCookie, 'second'), { result: 'second' });
      assert.deepEqual(await start('', 'no cookie'), { result: 'no cookie' });
      assert.deepEqual(await start('', 'new connection'), { result: 'new connection' });

      const revokePublicAccess = async () => {
        const response = await fetch(baseUrl + '/api/workflows/projects/web-apps/access', {
          method: 'PATCH',
          headers: { ...operatorSessionHeaders(), 'content-type': 'application/json' },
          body: JSON.stringify({
            relativePath: item.relativePath,
            preconditions: {
              expectedProjectId: published.projectMetadataId,
              expectedPublicationVersion: published.settings.publicationVersion,
            },
            accessUpdates: [{ uiGraphId: WEB_APP_TEST_UI_GRAPH_ID, allowedEmails }],
          }),
        });
        assert.equal(response.status, 200, await response.text());
      };
      const signal = AbortSignal.timeout(10_000);
      const [revoked, uploadStatus] = await Promise.all([
        Promise.all(connections.map((socket) => once(socket, 'close', { signal }))),
        uploadDuringChange(server, url, action, revokePublicAccess, { cookie }),
      ]);
      assert.equal(uploadStatus, 401);
      for (const [code] of revoked) assert.equal(code, 1008);
      assert.equal((await fetch(url + '/app.json', member)).status, 200);
      assert.equal((await fetch(url + '/app.json', outsider)).status, 403);
      assert.equal((await fetch(url, { headers: { cookie } })).status, 401);
      assert.equal((await fetch(url + '/app.json')).status, 401);
      assert.equal((await run(baseUrl)).status, 401);
      assert.equal(
        (await expectWebSocketConnectionFailure(socketUrl, { headers: { ...headers, cookie } })).statusCode,
        401,
      );
    } finally {
      connections.forEach(closeWebSocket);
      await sockets?.dispose();
      await storage.flushWorkflowExecutionRecordingPersistence();
      await server.close();
    }
  });
});

test('a published dashboard binds dates to the selected output and protects saved definitions', async () => {
  await withApiEnv({ RIVET_SERVER_UI_AUTH_MODE: 'key' }, async () => {
    await enableVisitorOAuth();
    const { storage } = managedFixture;
    const saved = { id: randomUUID(), kind: 'query' } as const;
    const report = { id: randomUUID(), kind: 'report' } as const;
    const item = await saveWebAppProject('Event dashboard', {
      components: [
        { id: 'visits' as UiComponentId, type: 'eventTable', saved },
        { id: 'trend' as UiComponentId, type: 'eventChart', saved },
        { id: 'depth' as UiComponentId, type: 'eventChart', saved: report },
      ],
    });
    await storage.publishWorkflowProjectWebApps(item.relativePath, [
      { uiGraphId: WEB_APP_TEST_UI_GRAPH_ID, slug: 'dashboard', allowedEmails: ['*@*'] },
    ]);
    const period = { from: '2026-09-01T00:00:00Z', to: '2026-09-03T00:00:00Z' };
    const eventName = 'visit-' + randomUUID();
    const visible = { kind: 'data' as const, path: ['story'] };
    const entity = { kind: 'data' as const, path: ['user'] };
    const visits: WorkflowEventQuery = {
      mode: 'events',
      eventName,
      timeBucket: { unit: 'day', timeZone: 'UTC' },
      ...period,
    };
    const visitDefinition = (query: WorkflowEventQuery) => ({
      query,
      columns: [visible, { kind: 'data', path: ['optional'] }, 'time'],
      fieldTypes: [],
      projectId: 'game',
      source: 'published-endpoint',
    });
    const writeVisits = async (query: WorkflowEventQuery | null) => {
      const queries = query
        ? [{ id: saved.id, name: 'Visits', last: { unit: 'days', amount: 2 }, definition: visitDefinition(query) }]
        : [];
      await writeSavedWorkflowEventQueries({ queries }, (await savedWorkflowEventQueriesRepository.read()).revision);
    };
    await writeVisits(visits);
    await analysisRepository.update(() => ({
      entities: [{ name: 'User', field: entity }],
      reports: [
        {
          id: report.id,
          name: 'Depth',
          query: {
            mode: 'analytics',
            source: { eventName, ...period },
            entity,
            property: 'count',
            statistic: 'average',
            breakdown: visible,
          },
          fields: [{ type: 'string', field: visible }],
          columns: ['value'],
        },
      ],
    }));
    const server = await startServer('combined');
    const pool = new Pool({ connectionString: fixtureStorage.databaseConnectionString });
    try {
      // Only the first Blue user returned. Users 2 and 3 visited other scopes on day one.
      // Users 4 and 5 never entered this scope, so either missing filter inflates the local-day total.
      await pool.query(
        `INSERT INTO workflow_events(event_id,recorded_at,event_name,operation_id,source,project_id,root_project_id,metadata,payload)
        SELECT gen_random_uuid(), start_at::timestamptz + n*interval '2 minutes',
          $1, gen_random_uuid()::text, src, proj, proj, '{}', jsonb_build_object('story',label,'user','secret-id-' || visitor)
        FROM (VALUES ('game','published-endpoint','Blue',1,'2026-09-01T23:20Z',49),
                     ('game','published-endpoint','Blue',2,'2026-09-02T00:58Z',1),
                     ('game','published-endpoint','Blue',3,'2026-09-02T01:00Z',1),
                     ('other','published-endpoint','Red',2,'2026-09-01T23:58Z',1),
                     ('game','editor-server','Green',3,'2026-09-01T23:58Z',1),
                     ('other','published-endpoint',NULL,4,'2026-09-01T23:58Z',1),
                     ('game','editor-server',NULL,5,'2026-09-01T23:58Z',1)) fixture(proj,src,label,visitor,start_at,copies)
        CROSS JOIN LATERAL generate_series(0,copies-1) n`,
        [eventName],
      );
      const url = server.baseUrl + '/apps/dashboard';
      const html = await (await fetch(url)).text();
      const revisionKey = extractWebAppRevisionKey(html);
      assert.ok(!html.includes(eventName));
      const script = await fetch(url + '/dashboard.js');
      assert.equal(script.status, 200);
      assert.match(script.headers.get('content-type') ?? '', /javascript/);
      assert.match(await script.text(), /mountDashboard/);
      const post = (body: Record<string, unknown>, origin = server.baseUrl) =>
        fetch(url + '/dashboard', {
          method: 'POST',
          headers: { origin, 'content-type': 'application/json' },
          body: JSON.stringify({ revisionKey, componentId: 'visits', period, ...body }),
        });
      assert.equal((await post({}, 'https://unrelated.example')).status, 403);
      assert.equal((await post({ revisionKey: 'old' })).status, 409);
      assert.equal((await post({ componentId: 'missing' })).status, 404);
      for (const override of [
        { saved: report },
        { type: 'eventChart' },
        { period: { ...period, timeBucket: null } },
        { timeZone: 'Bad/Zone' },
        { timeBucket: { unit: 'week', timeZone: 'UTC' } },
        { period: { ...period, to: period.from } },
        { distinctHistory: { kind: 'first' } },
        { series: [{ queryId: saved.id }] },
        { filter: {} },
        { columns: ['user'] },
        { cursor: 'page', componentId: 'trend' },
        { cursor: 'page', period: { last: { amount: 1, unit: 'days' } } },
      ]) {
        assert.equal((await post(override)).status, 400, JSON.stringify(override));
      }
      const read = async (body: Record<string, unknown>) => {
        const response = await post(body);
        assert.equal(response.status, 200, JSON.stringify(body));
        assert.equal(response.headers.get('cache-control'), 'no-store');
        const result = await response.json();
        assert.ok(!JSON.stringify(result).includes('secret-id'), 'Unselected user IDs must stay private');
        return result;
      };
      const first = await read({});
      const cursor = first.table.nextCursor;
      assert.ok(cursor);
      assert.equal(first.table.cells.length, 50);
      assert.equal((await post({ cursor, period: { ...period, from: '2026-09-02T00:00:00Z' } })).status, 400);
      assert.deepEqual(await read({ cursor }), {
        name: 'Visits',
        range: period,
        table: {
          headers: ['Day (UTC)', 'Data: story', 'Data: optional', 'Time (UTC)'],
          cells: [['2026-09-01', 'Blue', '', '2026-09-01T23:20:00.000000Z']],
          sortKeys: { 2: { 0: null } },
          order: { column: 3, direction: 'descending' },
          nextCursor: null,
        },
      });
      const readTrend = async (metric: string, timeZone?: string) => {
        const chart: EventChart = (await read({ componentId: 'trend', timeZone })).chart;
        assert.equal(chart.metric, metric);
        assert.deepEqual(chart.bucket, { unit: 'day', timeZone: timeZone ?? 'UTC' });
        return chart.points.map(({ period, value }) => [period, value]);
      };
      const checkUtcTrend = async (metric: string, dayOne: number, dayTwo: number) => {
        assert.deepEqual(await readTrend(metric), [
          ['2026-09-01T00:00:00.000000Z', dayOne],
          ['2026-09-02T00:00:00.000000Z', dayTwo],
        ]);
      };
      // Both UTC days fall on the same local day. The saved split must survive the override.
      const timeZone = 'Asia/Tbilisi';
      const zoned = (await read({ timeZone })).table;
      assert.deepEqual(zoned.headers, ['Day (Asia/Tbilisi)', 'Data: story', 'Data: optional', 'Time (Asia/Tbilisi)']);
      assert.deepEqual(zoned.cells.at(-1), ['2026-09-02', 'Blue', '', '2026-09-02 03:22 GMT+4']);
      assert.equal(zoned.sortKeys[3][0], 49);
      assert.deepEqual(await readTrend('Event count', timeZone), [
        ['2026-08-31T20:00:00.000000Z', 0],
        ['2026-09-01T20:00:00.000000Z', 51],
        ['2026-09-02T20:00:00.000000Z', 0],
      ]);
      // Both days include only the selected project and source, even beyond the first page.
      await checkUtcTrend('Event count', 20, 31);
      const depth = await read({ componentId: 'depth', period: undefined });
      const groups: { key: string; label: string; value: number; contributors: number }[] = depth.chart.points;
      assert.deepEqual(
        Object.fromEntries(groups.map(({ label, value, contributors }) => [label, [value, contributors]])),
        {
          Blue: [17, 3],
          Green: [1, 1],
          Red: [1, 1],
        },
      );
      assert.equal(new Set(groups.map(({ key }) => key)).size, 3);
      assert.ok(groups.every(({ key, label }) => !key.includes(label)));
      assert.equal(depth.chart.contributorLabel, 'Users');
      assert.match(depth.warning, /excluded/);
      const rolling = await read({ period: undefined });
      assert.deepEqual(rolling.last, { amount: 2, unit: 'days' });
      assert.equal(Date.parse(rolling.range.to) - Date.parse(rolling.range.from), 2 * 86400000);
      // The first Blue visit is new until the viewer moves From past it.
      const distinct = { ...visits, mode: 'summary' as const, metric: 'distinct' as const, distinctField: entity };
      await writeVisits({ ...distinct, distinctHistory: { kind: 'returning' } });
      await checkUtcTrend('Distinct · Data: user', 0, 1);
      // The repeat visitor has no earlier day of activity in the viewing zone.
      const localReturning = (await read({ timeZone })).table;
      assert.deepEqual(localReturning.headers, ['Day (Asia/Tbilisi)', 'Count']);
      assert.deepEqual(localReturning.cells, [
        ['2026-09-01', '0'],
        ['2026-09-02', '0'],
        ['2026-09-03', '0'],
      ]);
      const partial = await read({ period: { ...period, from: '2026-09-01T23:21:00Z' } });
      assert.deepEqual(partial.table.cells, [
        ['2026-09-01', '1'],
        ['2026-09-02', '1'],
      ]);
      assert.deepEqual(partial.table.headers, ['Day (UTC)', 'Count']);
      // The published app follows changes to the list without receiving IDs or republishing.
      const variableId = randomUUID();
      const includeUsers = (value: string[]) =>
        eventVariablesRepository.update(() => ({ variables: [{ id: variableId, name: 'Included users', value }] }));
      await includeUsers(['secret-id-2']);
      await writeVisits({
        ...distinct,
        distinctHistory: {
          combinator: 'or',
          rules: [{ kind: 'returning' }, { operator: 'in', value: { variableId, type: 'string' } }],
        },
      });
      await checkUtcTrend('Distinct · Data: user', 0, 2);
      const newDay = await read({ period: { ...period, from: '2026-09-02T00:00:00Z' } });
      assert.deepEqual(newDay.table.cells, [['2026-09-02', '2']]);
      assert.deepEqual(newDay.table.headers, partial.table.headers);
      await includeUsers(['secret-id-2', 'secret-id-3']);
      await checkUtcTrend('Distinct · Data: user', 0, 3);
      // Reuse the same two published cards. The server resolves both sources
      // and applies the viewer's range to the comparison in a single read.
      const { revision, value } = await savedWorkflowEventQueriesRepository.read();
      const filtered = { ...value.queries[0]!, id: randomUUID(), name: 'Selected' };
      const all = { id: randomUUID(), name: 'All', definition: visitDefinition(distinct) };
      const comparison = {
        id: saved.id,
        name: 'Audience',
        definition: {
          ...period,
          mode: 'compare',
          timeBucket: visits.timeBucket,
          series: [{ queryId: all.id }, { queryId: filtered.id, label: 'Included' }],
          calculations: [{ label: 'Share', operator: 'percentage', left: 1, right: 0 }],
          includeSources: true,
        },
      };
      await writeSavedWorkflowEventQueries({ queries: [comparison, all, filtered] }, revision);
      // A viewer can shorten an oversized range. Never deliver just the first 500 days.
      assert.equal((await post({ period: { ...period, from: '2024-01-01T00:00:00Z' } })).status, 400);
      // One local day spans both UTC dates. Changing the list affects only the second series.
      const day = { timeZone, period: { from: '2026-09-01T20:00:00Z', to: '2026-09-02T20:00:00Z' } };
      const audience = await read(day);
      assert.deepEqual(audience.table.headers, ['Day (Asia/Tbilisi)', 'All', 'Included', 'Share (%)']);
      assert.deepEqual(audience.table.cells, [['2026-09-02', '3', '2', '66.67']]);
      await includeUsers(['secret-id-2', 'secret-id-4', 'secret-id-5']);
      const comparisonGraph = await read({ componentId: 'trend', ...day });
      const chart: EventChart = comparisonGraph.chart;
      assert.equal(chart.orderedSeries, true);
      assert.deepEqual(chart.bucket, { unit: 'day', timeZone });
      assert.deepEqual(
        chart.points.map(({ label, value }) => [label, value]),
        [
          ['All', 3],
          ['Included', 1],
          ['Share (%)', 33.33],
        ],
      );
      for (const result of [audience, comparisonGraph]) {
        const json = JSON.stringify(result);
        for (const hidden of [all.id, filtered.id, variableId, eventName]) assert.ok(!json.includes(hidden));
      }
      await writeVisits(null);
      assert.equal((await post({})).status, 404);
    } finally {
      await pool.end();
      await server.close();
    }
  });
});

test('public HTTP actions in the execution worker expose only mapped results and handle Chat state', async () => {
  await withApiEnv({ RIVET_SERVER_UI_AUTH_MODE: 'key' }, async () => {
    await enableVisitorOAuth();
    const { storage, rivetNode } = managedFixture;
    await storage.initializeWorkflowStorage();
    const item = await storage.createWorkflowProjectItem('', 'Public action boundaries');
    const loaded = await storage.loadHostedProject(item.absolutePath);
    const project = createWebAppProject(rivetNode, loaded.contents, 'Chat');
    const graphId = project.metadata.mainGraphId!;
    const graph = project.graphs[graphId]!;
    graph.nodes.push({
      ...graph.nodes[0]!,
      id: 'history' as NodeId,
      data: { id: 'history', dataType: 'chat-message[]' },
    });
    const chatId = 'chat' as UiComponentId;
    const secret = 'internal-literal-for-test';
    project.uiGraphs![WEB_APP_TEST_UI_GRAPH_ID]!.components.push(
      {
        id: 'unmapped' as UiComponentId,
        type: 'button',
        label: 'Run',
        action: { type: 'runGraph', graphId, inputs: { input: { type: 'literal', value: secret } } },
      },
      {
        id: chatId,
        type: 'chat',
        action: {
          type: 'runGraph',
          graphId,
          userInputId: 'input',
          historyInputId: 'history',
          responseOutputId: 'value',
        },
      },
    );
    await storage.saveHostedProject({
      projectPath: item.absolutePath,
      contents: serializeWebAppProject(rivetNode, project),
      datasetsContents: loaded.datasetsContents,
    });
    await storage.publishWorkflowProjectWebApps(item.relativePath, [
      { uiGraphId: WEB_APP_TEST_UI_GRAPH_ID, slug: 'chat-boundary', allowedEmails: ['*@*'] },
    ]);
    const executionRuntime = new HostedExecutionRuntime('execution', 1);
    const server = await startServer('execution', { executionRuntime });
    try {
      await executionRuntime.prepare();
      const url = server.baseUrl + '/apps/chat-boundary';
      const html = await (await fetch(url)).text();
      const revisionKey = extractWebAppRevisionKey(html);
      assert.ok(!html.includes(secret));
      assert.ok(!(await (await fetch(url + '/app.json')).text()).includes(secret));
      const run = async (componentId: string, state: Record<string, unknown>) => {
        const response = await fetch(url + '/actions/run', {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: server.baseUrl },
          body: JSON.stringify({ componentId, revisionKey, state }),
        });
        const result = await response.json();
        assert.equal(response.status, 200, JSON.stringify(result));
        return result;
      };
      const button = await run('unmapped', {});
      assert.deepEqual(button.outputs, {});
      assert.deepEqual(button.statePatch, {});
      const key = rivetNode.getUiGraphChatMessagesStateKey(chatId);
      const prompt = { role: 'user', content: 'hello' };
      const chat = await run(chatId, { [key]: [prompt] });
      assert.deepEqual(chat.outputs, {});
      assert.deepEqual(chat.statePatch, {
        [key]: [prompt, { role: 'assistant', content: 'hello' }],
      });
      await writeWebAppAuthSettings({ mode: 'ui-gate' });
      assert.equal((await fetch(url + '/app.json')).status, 401);
      await writeWebAppAuthSettings({ mode: 'none' });
      assert.equal((await run('unmapped', {})).outputs.value.value, secret);
    } finally {
      await server.close();
      await executionRuntime.close();
      await storage.flushWorkflowExecutionRecordingPersistence();
    }
  });
});

test('each app uses its own workflow sessions and web-app reservations in the right pool', async (t) => {
  await withApiEnv({}, async () => {
    await writeWorkflowEndpointAuthSettings({ requireBearerAuth: false });
    await writeWebAppAuthSettings({ mode: 'none' });
    const { storage } = managedFixture;
    const item = await saveWebAppProject('Routing fixture');
    await storage.publishWorkflowProjectItem(item.relativePath, { endpointName: 'routing-probe' });
    await storage.publishWorkflowProjectWebApps(item.relativePath, [
      { uiGraphId: WEB_APP_TEST_UI_GRAPH_ID, slug: 'routing-app' },
    ]);

    // Disabled admission always reports zero. Use real permits without changing process configuration.
    const admission = createPublishedExecutionAdmission({ mode: 'enforce', maxActiveRuns: 1, retryAfterSeconds: 1 });
    t.mock.method(getPublishedExecutionAdmission(), 'acquire', admission.acquire);
    const runtime = new HostedExecutionRuntime('combined', 1);
    const calls: { call: string; activeHttp: number; permits: number }[] = [];
    function reject(call: string): never {
      calls.push({ call, activeHttp: getActiveHttpExecutionCount(), permits: admission.getSnapshot().activeRuns });
      throw new HostedExecutionCapacityError();
    }
    t.mock.method(runtime, 'sessionFactory', (input: HostedProcessorInput) =>
      reject('workflow:' + input.executionScope),
    );
    t.mock.method(runtime, 'reserve', (scope: HostedExecutionScope) => reject('app:' + scope));
    let combined: Awaited<ReturnType<typeof startServer>> | undefined;
    let fallback: Awaited<ReturnType<typeof startServer>> | undefined;
    try {
      combined = await startServer('combined', {
        executionRuntime: runtime,
        workflowSessionFactory: () => reject('shadowed'),
      });
      fallback = await startServer('execution', {
        workflowSessionFactory: (input) => reject('fallback:' + input.executionScope),
      });
      for (const [baseUrl, path, call, permits] of [
        [combined.baseUrl, '/workflows/routing-probe', 'workflow:published', 1],
        [fallback.baseUrl, '/workflows/routing-probe', 'fallback:published', 1],
        [combined.baseUrl, '/internal/workflows/routing-probe', 'workflow:published', 1],
        [combined.baseUrl, '/workflows-latest/routing-probe', 'workflow:control', 0],
        [combined.baseUrl, '/internal/workflows-latest/routing-probe', 'workflow:control', 0],
        [combined.baseUrl, '/apps/routing-app', 'app:published', 1],
        [combined.baseUrl, '/apps-latest/routing-app', 'app:control', 0],
      ] as const) {
        const url = baseUrl + path;
        const action = path.startsWith('/apps');
        let body: object = { input: 'fixture' };
        if (action) {
          const html = await fetch(url, { signal: AbortSignal.timeout(5000) });
          assert.equal(html.status, 200, path);
          body = {
            componentId: WEB_APP_TEST_ACTION_COMPONENT_ID,
            revisionKey: extractWebAppRevisionKey(await html.text()),
            state: { prompt: 'fixture' },
            storage: {},
          };
        }
        const response = await fetch(action ? url + '/actions/run' : url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(5000),
        });
        const result = await response.json();
        assert.deepEqual(calls.splice(0), [{ call, activeHttp: 1, permits }], path);
        assert.equal(response.status, 503);
        assert.equal(response.headers.get('retry-after'), '1');
        assert.equal(action ? result.code : result.error.code, 'hosted_execution_capacity_exceeded');
        assert.equal(getActiveHttpExecutionCount(), 0, path);
        assert.equal(admission.getSnapshot().activeRuns, 0, path);
      }
    } finally {
      await Promise.all([combined?.close(), fallback?.close(), runtime.close()]);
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

test('reference recovery uses the authenticated control facade and refuses combined inspection', async (t) => {
  await withApiEnv(
    { RIVET_SERVER_UI_AUTH_MODE: 'key', RIVET_API_PROFILE: 'control', RIVET_REFERENCE_RECOVERY_ENABLED: '1' },
    async () => {
      const item = await managedFixture.storage.createWorkflowProjectItem('', `Reference recovery ${Date.now()}`);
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
      const operator = operatorSessionHeaders();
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
