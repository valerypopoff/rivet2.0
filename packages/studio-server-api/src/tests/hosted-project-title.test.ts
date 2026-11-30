import assert from 'node:assert/strict';
// test-style: fixture-read: reads serialized project fixtures and test-owned persisted artifacts, never implementation source.
import { loadProjectAndAttachedDataFromString, serializeProject } from '@valerypopoff/rivet2-node';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { createBlankProjectFile } from '../routes/workflows/fs-helpers.js';
import { normalizeHostedProjectTitle } from '../routes/workflows/hosted-project-contents.js';
import { createManagedWorkflowCatalogService } from '../routes/workflows/managed/catalog.js';
import * as managedMappers from '../routes/workflows/managed/mappers.js';
import { createManagedWorkflowRevisionService } from '../routes/workflows/managed/revisions.js';
import type { RevisionRow, TransactionHooks, WorkflowRow } from '../routes/workflows/managed/types.js';
import { getManagedWorkflowProjectVirtualPath } from '../routes/workflows/virtual-paths.js';

function rewriteProjectMetadata(contents: string, metadata: { title: string; description: string }): string {
  const [project, attachedData] = loadProjectAndAttachedDataFromString(contents);
  project.metadata.title = metadata.title;
  project.metadata.description = metadata.description;
  const serialized = serializeProject(project, attachedData);
  if (typeof serialized !== 'string') {
    throw new Error('Project serialization did not return a string');
  }
  return serialized;
}

function rewriteProjectId(contents: string, projectId: string): string {
  const [project, attachedData] = loadProjectAndAttachedDataFromString(contents);
  project.metadata.id = projectId as typeof project.metadata.id;
  const serialized = serializeProject(project, attachedData);
  if (typeof serialized !== 'string') {
    throw new Error('Project serialization did not return a string');
  }
  return serialized;
}

function createWorkflowProjectContents(workflow: WorkflowRow): string {
  return rewriteProjectId(createBlankProjectFile(workflow.name), workflow.workflow_id);
}

function createWorkflowRow(overrides: Partial<WorkflowRow> = {}): WorkflowRow {
  return {
    workflow_id: randomUUID(),
    name: 'Managed Tree Name',
    file_name: 'Managed Tree Name.rivet-project',
    relative_path: 'Managed Tree Name.rivet-project',
    folder_relative_path: '',
    updated_at: '2026-05-05T00:00:00.000Z',
    current_draft_revision_id: 'revision-current',
    published_revision_id: null,
    published_version_id: null,
    endpoint_name: '',
    published_endpoint_name: '',
    last_published_at: null,
    ...overrides,
  };
}

function createRevisionRow(workflowId: string, revisionId: string): RevisionRow {
  return {
    revision_id: revisionId,
    workflow_id: workflowId,
    project_blob_key: `blob/${revisionId}`,
    dataset_blob_key: null,
    stats_graph_count: 1,
    stats_total_node_count: 0,
    stats_web_app_count: 0,
    created_at: '2026-05-05T00:00:00.000Z',
  };
}

test('hosted project title normalization rejects invalid project contents as a bad request', (t) => {
  const loggedWarnings: unknown[][] = [];
  t.mock.method(console, 'warn', (...args: unknown[]) => {
    loggedWarnings.push(args);
  });

  assert.throws(
    () => normalizeHostedProjectTitle('not a rivet project', 'Tree Name', 'Could not save project'),
    (error: unknown) => {
      assert.equal((error as { status?: number }).status, 400);
      assert.equal((error as Error).message, 'Could not save project');
      return true;
    },
  );
  assert.equal(loggedWarnings.length, 1);
  assert.match(String(loggedWarnings[0]?.[0]), /Failed to deserialize project/);
});

test('managed saveHostedProject stores revisions with the YAML title matching the tree name', async () => {
  const workflow = createWorkflowRow();
  const currentRevision = createRevisionRow(workflow.workflow_id, workflow.current_draft_revision_id);
  const currentContents = createWorkflowProjectContents(workflow);
  const editedContents = rewriteProjectMetadata(currentContents, {
    title: 'Editor Settings Name',
    description: 'managed description from editor save',
  });
  let savedRevisionContents = '';
  let inTransaction = false;
  let catalogNotifications = 0;

  const revisionService = createManagedWorkflowRevisionService({
    context: {
      pool: {} as never,
      initialize: async () => {},
      withTransaction: async (run: (client: unknown, hooks: TransactionHooks) => Promise<unknown>) => {
        inTransaction = true;
        try {
          return await run(
            {
              query: async () => ({ rows: [] }),
            },
            {
              onCommit: () => {},
              onRollback: () => {},
            },
          );
        } finally {
          inTransaction = false;
        }
      },
      queries: {
        ensureFolderChain: async () => {},
        getWorkflowByRelativePath: async () => workflow,
        getWorkflowById: async () => null,
        getRevision: async (_client: unknown, revisionId: string | null | undefined) =>
          revisionId === currentRevision.revision_id ? currentRevision : null,
      },
      revisions: {
        readRevisionContents: async () => {
          assert.equal(inTransaction, false, 'S3 reads must not hold database locks');
          return {
            contents: currentContents,
            datasetsContents: null,
          };
        },
        createRevision: async (workflowId: string, contents: string): Promise<RevisionRow> => {
          assert.equal(inTransaction, false, 'S3 uploads must not hold database locks');
          savedRevisionContents = contents;
          return createRevisionRow(workflowId, 'revision-saved');
        },
        scheduleRevisionBlobCleanup: () => {},
        discardPreparedRevision: async () => {},
        insertRevision: async () => {},
      },
      endpointSync: {
        syncWorkflowEndpointRows: async () => {},
      },
      mappers: managedMappers,
      executionInvalidationController: {
        queueCatalogInvalidation: async () => {
          assert.equal(inTransaction, true, 'catalog hints must commit with the draft');
          catalogNotifications++;
        },
        queueWorkflowInvalidation: async () => {
          throw Error('An unpublished draft must not evict execution caches');
        },
      },
    } as never,
  });

  await revisionService.saveHostedProject({
    projectPath: getManagedWorkflowProjectVirtualPath(workflow.relative_path),
    contents: editedContents,
    datasetsContents: null,
    expectedRevisionId: workflow.current_draft_revision_id,
  });

  const persistedContents = savedRevisionContents;
  assert.equal(catalogNotifications, 1);
  await assert.rejects(
    revisionService.saveHostedProject({
      projectPath: getManagedWorkflowProjectVirtualPath(workflow.relative_path),
      contents: createBlankProjectFile('Different project'),
      datasetsContents: null,
      expectedRevisionId: workflow.current_draft_revision_id,
    }),
    (error: unknown) => {
      assert.equal((error as { status?: number }).status, 409);
      assert.match((error as Error).message, /belongs to a different project/i);
      return true;
    },
  );
  assert.equal(savedRevisionContents, persistedContents);

  const [savedProject] = loadProjectAndAttachedDataFromString(savedRevisionContents);
  assert.equal(savedProject.metadata.title, workflow.name);
  assert.equal(savedProject.metadata.description, 'managed description from editor save');
});

test('managed in-place save follows a remotely renamed project by immutable id and rebases the title-only revision', async () => {
  const workflow = createWorkflowRow({
    name: 'Renamed by collaborator',
    file_name: 'Renamed by collaborator.rivet-project',
    relative_path: 'Moved folder/Renamed by collaborator.rivet-project',
    folder_relative_path: 'Moved folder',
    current_draft_revision_id: 'revision-after-remote-rename',
  });
  const openedRevision = createRevisionRow(workflow.workflow_id, 'revision-before-remote-rename');
  const renamedRevision = createRevisionRow(workflow.workflow_id, workflow.current_draft_revision_id);
  const openedContents = rewriteProjectMetadata(createWorkflowProjectContents(workflow), {
    title: 'Name at open time',
    description: 'shared description',
  });
  const renamedContents = rewriteProjectMetadata(openedContents, {
    title: workflow.name,
    description: 'shared description',
  });
  const localContents = rewriteProjectMetadata(openedContents, {
    title: 'Name at open time',
    description: 'local edit after remote rename',
  });
  let savedRevisionContents = '';
  let createdRevisionForWorkflowId: string | null = null;

  const revisionService = createManagedWorkflowRevisionService({
    context: {
      pool: {} as never,
      initialize: async () => {},
      withTransaction: async (run: (client: unknown, hooks: TransactionHooks) => Promise<unknown>) =>
        run({ query: async () => ({ rows: [] }) }, { onCommit: () => {}, onRollback: () => {} }),
      queries: {
        ensureFolderChain: async () => {},
        getWorkflowByRelativePath: async () => workflow,
        getWorkflowById: async () => workflow,
        getRevision: async (_client: unknown, revisionId: string | null | undefined) => {
          if (revisionId === openedRevision.revision_id) return openedRevision;
          if (revisionId === renamedRevision.revision_id) return renamedRevision;
          return null;
        },
      },
      revisions: {
        readRevisionContents: async (revision: RevisionRow) => ({
          contents: revision.revision_id === openedRevision.revision_id ? openedContents : renamedContents,
          datasetsContents: null,
        }),
        createRevision: async (workflowId: string, contents: string): Promise<RevisionRow> => {
          createdRevisionForWorkflowId = workflowId;
          savedRevisionContents = contents;
          return createRevisionRow(workflowId, 'revision-saved-after-rebase');
        },
        scheduleRevisionBlobCleanup: () => {},
        discardPreparedRevision: async () => {},
        insertRevision: async () => {},
      },
      endpointSync: { syncWorkflowEndpointRows: async () => {} },
      mappers: managedMappers,
      executionInvalidationController: {
        queueCatalogInvalidation: async () => {},
        queueWorkflowInvalidation: async () => {},
      },
    } as never,
  });

  const saved = await revisionService.saveHostedProject({
    projectPath: getManagedWorkflowProjectVirtualPath('Name at open time.rivet-project'),
    contents: localContents,
    datasetsContents: null,
    expectedRevisionId: openedRevision.revision_id,
    projectId: workflow.workflow_id,
    saveIntent: 'in-place',
  });

  assert.equal(saved.path, getManagedWorkflowProjectVirtualPath(workflow.relative_path));
  assert.equal(saved.created, false);
  assert.equal(createdRevisionForWorkflowId, workflow.workflow_id);
  const [persistedProject] = loadProjectAndAttachedDataFromString(savedRevisionContents);
  assert.equal(persistedProject.metadata.id, workflow.workflow_id);
  assert.equal(persistedProject.metadata.title, workflow.name);
  assert.equal(persistedProject.metadata.description, 'local edit after remote rename');
});

test('managed saveHostedProject invalidates latest web app caches when only web apps are published', async () => {
  const workflow = createWorkflowRow();
  const currentRevision = createRevisionRow(workflow.workflow_id, workflow.current_draft_revision_id);
  const currentContents = createWorkflowProjectContents(workflow);
  const editedContents = rewriteProjectMetadata(currentContents, {
    title: 'Editor Settings Name',
    description: 'managed web app draft change',
  });
  let invalidatedWorkflowId: string | null = null;

  const revisionService = createManagedWorkflowRevisionService({
    context: {
      pool: {} as never,
      initialize: async () => {},
      withTransaction: async (run: (client: unknown, hooks: TransactionHooks) => Promise<unknown>) =>
        run(
          {
            query: async (sql: string) => {
              const normalizedSql = sql.replace(/\s+/g, ' ').trim();
              if (normalizedSql === 'SELECT 1 FROM workflow_web_apps WHERE workflow_id = $1 LIMIT 1') {
                return { rows: [{ '?column?': 1 }] };
              }

              return { rows: [] };
            },
          },
          {
            onCommit: () => {},
            onRollback: () => {},
          },
        ),
      queries: {
        ensureFolderChain: async () => {},
        getWorkflowByRelativePath: async () => workflow,
        getWorkflowById: async () => null,
        getRevision: async (_client: unknown, revisionId: string | null | undefined) =>
          revisionId === currentRevision.revision_id ? currentRevision : null,
      },
      revisions: {
        readRevisionContents: async () => ({
          contents: currentContents,
          datasetsContents: null,
        }),
        createRevision: async (workflowId: string): Promise<RevisionRow> =>
          createRevisionRow(workflowId, 'revision-saved'),
        scheduleRevisionBlobCleanup: () => {},
        discardPreparedRevision: async () => {},
        insertRevision: async () => {},
      },
      endpointSync: {
        syncWorkflowEndpointRows: async () => {},
      },
      mappers: managedMappers,
      executionInvalidationController: {
        queueCatalogInvalidation: async () => {},
        queueWorkflowInvalidation: async (_client: unknown, _hooks: TransactionHooks, workflowId: string) => {
          invalidatedWorkflowId = workflowId;
        },
      },
    } as never,
  });

  await revisionService.saveHostedProject({
    projectPath: getManagedWorkflowProjectVirtualPath(workflow.relative_path),
    contents: editedContents,
    datasetsContents: null,
    expectedRevisionId: workflow.current_draft_revision_id,
  });

  assert.equal(invalidatedWorkflowId, workflow.workflow_id);
});

test('managed project rename changes catalog identity without creating a draft revision', async () => {
  let workflow = createWorkflowRow({
    name: 'Managed Old Name',
    file_name: 'Managed Old Name.rivet-project',
    relative_path: 'Managed Old Name.rivet-project',
    published_revision_id: 'revision-current',
  });
  let createdRevisionCount = 0;
  let invalidatedWorkflowId: string | null = null;
  let topologyLocks = 0;

  const catalogService = createManagedWorkflowCatalogService({
    context: {
      pool: {} as never,
      initialize: async () => {},
      withTransaction: async (run: (client: unknown, hooks: TransactionHooks) => Promise<unknown>) =>
        run(
          {
            query: async (sql: string, params: unknown[] = []) => {
              if (sql === 'SELECT pg_advisory_xact_lock(8071, 24016)') {
                topologyLocks++;
                return { rows: [] };
              }
              assert.match(sql, /UPDATE workflows/);
              const [workflowId, name, fileName, relativePath, folderRelativePath] = params as [
                string,
                string,
                string,
                string,
                string,
              ];
              workflow = {
                ...workflow,
                workflow_id: workflowId,
                name,
                file_name: fileName,
                relative_path: relativePath,
                folder_relative_path: folderRelativePath,
              };
              return { rows: [] };
            },
          },
          {
            onCommit: () => {},
            onRollback: () => {},
          },
        ),
      queries: {
        getWorkflowByRelativePath: async (_client: unknown, relativePath: string) =>
          relativePath === workflow.relative_path ? workflow : null,
        getRevision: async () => {
          throw new Error('rename must not load a project revision');
        },
        assertFolderExists: async () => {},
      },
      revisions: {
        readRevisionContents: async () => {
          throw new Error('rename must not read project contents');
        },
        createRevision: async (): Promise<RevisionRow> => {
          createdRevisionCount += 1;
          throw new Error('rename must not create a project revision');
        },
        insertRevision: async () => {},
        scheduleRevisionBlobCleanup: () => {},
      },
      mappers: managedMappers,
      executionInvalidationController: {
        queueCatalogInvalidation: async () => {},
        queueWorkflowInvalidation: async (_client: unknown, _hooks: TransactionHooks, workflowId: string) => {
          invalidatedWorkflowId = workflowId;
        },
        queueGlobalInvalidation: async () => {},
      },
      db: {
        isUniqueViolation: () => false,
      },
    } as never,
  });

  const renamed = await catalogService.renameWorkflowProjectItem(workflow.relative_path, 'Managed Renamed Name');

  assert.equal(renamed.project.name, 'Managed Renamed Name');
  assert.equal(renamed.project.relativePath, 'Managed Renamed Name.rivet-project');
  assert.equal(renamed.project.settings.status, 'published');
  assert.equal(workflow.current_draft_revision_id, 'revision-current');
  assert.equal(workflow.published_revision_id, 'revision-current');
  assert.equal(createdRevisionCount, 0);
  assert.equal(invalidatedWorkflowId, workflow.workflow_id);

  const moved = await catalogService.moveWorkflowProject(renamed.project.relativePath, 'Folder');

  assert.equal(moved.project.relativePath, 'Folder/Managed Renamed Name.rivet-project');
  assert.equal(createdRevisionCount, 0);
  assert.equal(topologyLocks, 2, 'Both rename and move must serialize bundle topology before writing');
});
