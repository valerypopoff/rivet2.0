import { randomUUID } from 'node:crypto';
import type { StructuralMutation } from '../../../../../studio-server-shared/workflow-mutation-contract.js';
import { previousStructuralResult, structuralTransaction, assertSaveAsDestination } from './structural-admission.js';
import { captureOperation } from './namespace-receipts.js';
import { createPreparedRevisions } from './prepared-revisions.js';
import path from 'node:path';
import {
  deserializeDatasets,
  remapOwnedDatasets,
  serializeDatasets,
  serializeProject,
} from '@valerypopoff/rivet2-node';
import { type Pool, type PoolClient } from 'pg';

import { WORKFLOW_PROJECT_EXTENSION } from '../../../../../studio-server-shared/workflow-types.js';
import { conflict, createHttpError } from '../../../utils/httpError.js';
import { normalizeHostedProjectTitle, parseHostedProjectContents } from '../hosted-project-contents.js';
import { normalizeStoredEndpointName, normalizeWorkflowEndpointLookupName } from '../endpoint-names.js';
import { normalizeEmailList } from '../publication.js';
import {
  getManagedWorkflowProjectVirtualPath,
  normalizeManagedWorkflowRelativePath,
  parseManagedWorkflowProjectVirtualPath,
} from '../virtual-paths.js';
import type { ManagedWorkflowContext } from './context.js';
import { resolveManagedHostedProjectSaveTarget } from './revision-factory.js';
import { getNodeLibrarySaveError } from './node-library-save-validation.js';
import type {
  ImportManagedWorkflowOptions,
  LoadHostedProjectResult,
  ManagedRevisionContents,
  RevisionRow,
  SaveHostedProjectResult,
  TransactionHooks,
  WorkflowRow,
} from './types.js';

type ManagedWorkflowRevisionServiceDependencies = {
  context: ManagedWorkflowContext;
};

function getManagedRevisionContentsKey(contents: string, datasetsContents: string | null): string {
  return JSON.stringify([contents, datasetsContents]);
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error != null &&
    'code' in error &&
    String((error as { code?: unknown }).code ?? '') === '23505'
  );
}

export function createManagedWorkflowRevisionService(options: ManagedWorkflowRevisionServiceDependencies) {
  const context = options.context;
  const deps = {
    pool: options.context.pool,
    initialize: options.context.initialize,
    withTransaction: options.context.withTransaction,
    ensureFolderChain: options.context.queries.ensureFolderChain,
    getWorkflowByRelativePath: options.context.queries.getWorkflowByRelativePath,
    getWorkflowById: options.context.queries.getWorkflowById,
    getRevision: options.context.queries.getRevision,
    getCurrentDraftWorkflowRevision: options.context.queries.getCurrentDraftWorkflowRevision,
    readRevisionContents: options.context.revisions.readRevisionContents,
    createRevision: options.context.revisions.createRevision,
    scheduleRevisionBlobCleanup: options.context.revisions.scheduleRevisionBlobCleanup,
    insertRevision: options.context.revisions.insertRevision,
    syncWorkflowEndpointRows: options.context.endpointSync.syncWorkflowEndpointRows,
    mapWorkflowRowToProjectItem: options.context.mappers.mapWorkflowRowToProjectItem,
    resolveManagedHostedProjectSaveTarget,
    queueWorkflowInvalidation: options.context.executionInvalidationController.queueWorkflowInvalidation.bind(
      options.context.executionInvalidationController,
    ),
    queueCatalogInvalidation: options.context.executionInvalidationController.queueCatalogInvalidation.bind(
      options.context.executionInvalidationController,
    ),
  };

  const shouldInvalidateExecutionCacheAfterDraftChange = async (
    client: Pool | PoolClient,
    workflow: WorkflowRow,
  ): Promise<boolean> => {
    if (workflow.published_endpoint_name) {
      return true;
    }

    const publishedWebAppResult = await client.query('SELECT 1 FROM workflow_web_apps WHERE workflow_id = $1 LIMIT 1', [
      workflow.workflow_id,
    ]);
    return publishedWebAppResult.rows.length > 0;
  };

  return {
    async loadHostedProject(projectPath: string): Promise<LoadHostedProjectResult> {
      await deps.initialize();
      const relativePath = parseManagedWorkflowProjectVirtualPath(projectPath);
      const loaded = await deps.getCurrentDraftWorkflowRevision(deps.pool, relativePath);
      if (!loaded) {
        throw createHttpError(404, 'Project revision not found');
      }

      const contents = await deps.readRevisionContents(loaded.revision);
      return {
        ...contents,
        revisionId: loaded.revision.revision_id,
      };
    },

    async saveHostedProject(options: {
      projectPath: string;
      contents: string;
      datasetsContents: string | null;
      expectedRevisionId?: string | null;
      projectId?: string;
      saveIntent?: 'in-place' | 'save-as';
      structuralMutation?: StructuralMutation;
    }): Promise<SaveHostedProjectResult> {
      const captured = captureOperation(
        options,
        (input) => input.structuralMutation,
        (input) => ({
          operation: 'save-as',
          input: {
            path: input.projectPath,
            contents: input.contents,
            datasetsContents: input.datasetsContents,
            expectedRevisionId: input.expectedRevisionId ?? null,
            projectId: input.projectId,
            saveIntent: input.saveIntent ?? 'save-as',
          },
        }),
      );
      options = structuredClone(captured.input); // Normalized working bytes, never digest authority.
      const admission = captured.admission;
      if (options.structuralMutation) {
        const previous = await previousStructuralResult<SaveHostedProjectResult>(context, admission);
        if (previous.state === 'committed') return previous.result;
      }
      const requestedRelativePath = parseManagedWorkflowProjectVirtualPath(options.projectPath);
      const submittedProject = parseHostedProjectContents(options.contents, 'Could not save project').project;
      const submittedProjectId = submittedProject.metadata.id;
      if (!submittedProjectId) {
        throw createHttpError(400, 'Could not save project');
      }
      if (options.projectId && options.projectId !== submittedProjectId) {
        throw createHttpError(400, 'Project identity does not match the submitted project contents.');
      }

      await deps.initialize();
      // Prepare immutable payloads without occupying a connection or a workflow
      // row lock. The transaction below must still recheck the entire metadata
      // snapshot before publishing pointers to these objects.
      const observed =
        options.saveIntent === 'in-place'
          ? await deps.getWorkflowById(deps.pool, submittedProjectId)
          : await deps.getWorkflowByRelativePath(deps.pool, requestedRelativePath);
      if (!observed && options.saveIntent === 'in-place')
        throw conflict('This project no longer exists. Reopen it before saving.');
      if (observed && observed.workflow_id !== submittedProjectId)
        throw conflict('The save target belongs to a different project. Choose a new path or reopen the target.');
      if (options.structuralMutation) {
        const expected = options.structuralMutation.expectedSource;
        if (
          (observed &&
            (!expected ||
              observed.workflow_id !== expected.id ||
              observed.current_draft_revision_id !== expected.revisionId)) ||
          (!observed && expected)
        )
          throw conflict('The Save As target changed. Refresh before trying again.');
        const parent =
          path.posix.dirname(requestedRelativePath) === '.' ? '' : path.posix.dirname(requestedRelativePath);
        await assertSaveAsDestination(deps.pool, parent, options.structuralMutation);
      }
      const preparedPath = observed?.relative_path ?? requestedRelativePath;
      const observedMetadata = JSON.stringify(observed);
      const preparedName = path.posix.basename(preparedPath, WORKFLOW_PROJECT_EXTENSION);
      const normalized = normalizeHostedProjectTitle(options.contents, preparedName, 'Could not save project');
      if (!observed && (await deps.getWorkflowById(deps.pool, submittedProjectId))) {
        normalized.project.metadata.id = randomUUID() as typeof normalized.project.metadata.id;
        options.contents = serializeProject(normalized.project, normalized.attachedData) as string;
      } else options.contents = normalized.contents;
      const preparedId = observed?.workflow_id ?? normalized.project.metadata.id;
      if (preparedId !== submittedProjectId && options.datasetsContents !== null) {
        try {
          options.datasetsContents = serializeDatasets(
            remapOwnedDatasets(
              deserializeDatasets(options.datasetsContents),
              submittedProjectId,
              preparedId as typeof submittedProjectId,
            ),
          );
        } catch {
          throw createHttpError(400, 'Dataset ownership does not match the source project.');
        }
      }
      const payloads = new Map<string, ManagedRevisionContents>();
      for (const id of new Set([
        observed?.current_draft_revision_id,
        observed?.published_revision_id,
        options.expectedRevisionId,
      ])) {
        if (!id) continue;
        const row = await deps.getRevision(deps.pool, id);
        if (row) payloads.set(id, await deps.readRevisionContents(row));
      }
      const readPreparedContents = (row: RevisionRow) => {
        const contents = payloads.get(row.revision_id);
        if (!contents) throw conflict('Workflow storage changed while preparing the save. Reload before saving.');
        return contents;
      };
      const currentContents = observed?.current_draft_revision_id
        ? payloads.get(observed.current_draft_revision_id)
        : null;
      const saveTarget =
        observed && currentContents
          ? deps.resolveManagedHostedProjectSaveTarget({
              nextContents: { contents: options.contents, datasetsContents: options.datasetsContents },
              currentDraftContents: currentContents,
              publishedContents: observed.published_revision_id
                ? payloads.get(observed.published_revision_id) ?? null
                : null,
              draftEndpointName: observed.endpoint_name,
              publishedEndpointName: observed.published_endpoint_name,
            })
          : 'new-revision';
      const preparations = createPreparedRevisions(context.revisions, admission);
      const librarySaveError =
        observed && !currentContents
          ? undefined
          : getNodeLibrarySaveError(
              normalized.project,
              currentContents
                ? () =>
                    parseHostedProjectContents(currentContents.contents, 'Stored project could not be inspected')
                      .project
                : undefined,
            );
      let preparedRevision: RevisionRow | null = null;
      try {
        preparedRevision =
          librarySaveError || saveTarget === 'current-draft' || saveTarget === 'published-revision'
            ? null
            : await preparations.prepare(preparedId, options.contents, options.datasetsContents);
        const transact =
          options.saveIntent === 'in-place'
            ? <T>(run: (client: PoolClient, hooks: TransactionHooks) => Promise<T>) =>
                deps.withTransaction((client, hooks) => {
                  preparations.observe(hooks);
                  return run(client, hooks);
                })
            : <T>(run: (client: PoolClient, hooks: TransactionHooks) => Promise<T>) =>
                structuralTransaction(context, admission, run, preparations);
        const result = await transact(async (client, hooks) => {
          if (options.structuralMutation) {
            const parent =
              path.posix.dirname(requestedRelativePath) === '.' ? '' : path.posix.dirname(requestedRelativePath);
            await assertSaveAsDestination(client, parent, options.structuralMutation);
          }
          let relativePath = requestedRelativePath;
          let workflow: WorkflowRow | null;
          if (options.saveIntent === 'in-place') {
            // The UI path is only a hint: an already-open project may have been
            // moved or renamed by another collaborator after it was loaded.
            // Lock and save the immutable-ID owner instead of recreating a file
            // at the stale path.
            workflow = await deps.getWorkflowById(client, submittedProjectId, { forUpdate: true });
            if (!workflow) {
              throw conflict('This project no longer exists. Reopen it before saving.');
            }
            relativePath = workflow.relative_path;
          } else {
            workflow = await deps.getWorkflowByRelativePath(client, relativePath, { forUpdate: true });
          }
          if (JSON.stringify(workflow) !== observedMetadata)
            throw conflict('Workflow storage changed while preparing the save. Reload before saving.');

          const projectName = path.posix.basename(relativePath, WORKFLOW_PROJECT_EXTENSION);
          const folderRelativePath = path.posix.dirname(relativePath) === '.' ? '' : path.posix.dirname(relativePath);
          const normalizedContents = normalizeHostedProjectTitle(
            options.contents,
            projectName,
            'Could not save project',
          );
          const { project: sourceProject, attachedData } = normalizedContents;
          if (!workflow && librarySaveError) throw createHttpError(400, librarySaveError);
          // Existing projects already own their folder chain. Rewriting it here
          // acquires the bundle topology lock after the workflow row lock,
          // reversing duplication's lock order and needlessly blocking saves.
          if (!workflow) await deps.ensureFolderChain(client, folderRelativePath);

          let contents = normalizedContents.contents;
          let created = false;
          let workflowId = sourceProject.metadata.id ?? (randomUUID() as typeof sourceProject.metadata.id);

          if (workflow) {
            workflowId = workflow.workflow_id as typeof sourceProject.metadata.id;
            if (sourceProject.metadata.id !== workflowId) {
              throw conflict('The save target belongs to a different project. Choose a new path or reopen the target.');
            }

            const currentDraftRevision = await deps.getRevision(client, workflow.current_draft_revision_id);
            if (!currentDraftRevision) {
              throw createHttpError(500, 'Current workflow revision could not be loaded');
            }

            const currentDraftContents = readPreparedContents(currentDraftRevision);
            if (options.expectedRevisionId && options.expectedRevisionId !== workflow.current_draft_revision_id) {
              const expectedRevision = await deps.getRevision(client, options.expectedRevisionId);
              const expectedContents = expectedRevision ? readPreparedContents(expectedRevision) : null;
              const normalizedExpectedContents = expectedContents
                ? normalizeHostedProjectTitle(expectedContents.contents, projectName, 'Could not save project')
                : null;
              const isRenameOnlyRebase =
                options.saveIntent === 'in-place' &&
                normalizedExpectedContents != null &&
                getManagedRevisionContentsKey(
                  normalizedExpectedContents.contents,
                  expectedContents?.datasetsContents ?? null,
                ) ===
                  getManagedRevisionContentsKey(currentDraftContents.contents, currentDraftContents.datasetsContents);

              if (!isRenameOnlyRebase) {
                throw conflict('Project has changed since it was opened. Reload it before saving again.');
              }
            }

            let publishedContents: ManagedRevisionContents | null = null;

            if (workflow.published_revision_id) {
              if (workflow.published_revision_id === currentDraftRevision.revision_id) {
                publishedContents = currentDraftContents;
              } else {
                const publishedRevision = await deps.getRevision(client, workflow.published_revision_id);
                if (!publishedRevision) {
                  throw createHttpError(500, 'Published workflow revision could not be loaded');
                }

                publishedContents = readPreparedContents(publishedRevision);
              }
            }

            if (librarySaveError) throw createHttpError(400, librarySaveError);
            const saveTarget = deps.resolveManagedHostedProjectSaveTarget({
              nextContents: {
                contents,
                datasetsContents: options.datasetsContents,
              },
              currentDraftContents,
              publishedContents,
              draftEndpointName: workflow.endpoint_name,
              publishedEndpointName: workflow.published_endpoint_name,
            });

            if (saveTarget === 'current-draft') {
              return {
                path: getManagedWorkflowProjectVirtualPath(workflow.relative_path),
                revisionId: currentDraftRevision.revision_id,
                project: deps.mapWorkflowRowToProjectItem(workflow),
                created,
              };
            }

            if (saveTarget === 'published-revision') {
              const publishedRevisionId = workflow.published_revision_id ?? currentDraftRevision.revision_id;
              if (workflow.current_draft_revision_id !== publishedRevisionId) {
                await client.query(
                  `
                  UPDATE workflows
                  SET current_draft_revision_id = $2
                  WHERE workflow_id = $1
                `,
                  [workflow.workflow_id, publishedRevisionId],
                );

                workflow = await deps.getWorkflowByRelativePath(client, relativePath, { forUpdate: true });
                if (!workflow) {
                  throw createHttpError(500, 'Saved workflow could not be loaded');
                }

                if (await shouldInvalidateExecutionCacheAfterDraftChange(client, workflow)) {
                  await deps.queueWorkflowInvalidation(client, hooks, workflow.workflow_id);
                } else await deps.queueCatalogInvalidation(client);
              }

              return {
                path: getManagedWorkflowProjectVirtualPath(workflow.relative_path),
                revisionId: publishedRevisionId,
                project: deps.mapWorkflowRowToProjectItem(workflow),
                created,
              };
            }
          } else {
            const existingIdOwner = await deps.getWorkflowById(client, workflowId);
            if (existingIdOwner) {
              sourceProject.metadata.id = randomUUID() as typeof sourceProject.metadata.id;
              workflowId = sourceProject.metadata.id;
              const rewritten = serializeProject(sourceProject, attachedData);
              if (typeof rewritten !== 'string') {
                throw createHttpError(400, 'Could not save project');
              }
              contents = rewritten;
            }

            created = true;
          }

          if (!preparedRevision || workflowId !== preparedRevision.workflow_id || contents !== options.contents)
            throw conflict('Workflow identity changed while preparing the save. Try saving again.');
          const revision = preparedRevision;

          if (workflow) {
            await deps.insertRevision(client, revision);
            preparations.stage(revision, hooks);
            await client.query(
              `
              UPDATE workflows
              SET name = $2,
                  file_name = $3,
                  folder_relative_path = $4,
                  current_draft_revision_id = $5,
                  updated_at = NOW()
              WHERE workflow_id = $1
            `,
              [
                workflow.workflow_id,
                projectName,
                `${projectName}${WORKFLOW_PROJECT_EXTENSION}`,
                folderRelativePath,
                revision.revision_id,
              ],
            );

            workflow = await deps.getWorkflowByRelativePath(client, relativePath, { forUpdate: true });
          } else {
            await client.query(
              `
              INSERT INTO workflows (
                workflow_id, name, file_name, relative_path, folder_relative_path, updated_at,
                current_draft_revision_id, published_revision_id, published_version_id, endpoint_name, published_endpoint_name, last_published_at
              )
              VALUES ($1, $2, $3, $4, $5, NOW(), $6, NULL, NULL, '', '', NULL)
            `,
              [
                workflowId,
                projectName,
                `${projectName}${WORKFLOW_PROJECT_EXTENSION}`,
                relativePath,
                folderRelativePath,
                revision.revision_id,
              ],
            );
            await deps.insertRevision(client, revision);
            preparations.stage(revision, hooks);

            workflow = await deps.getWorkflowByRelativePath(client, relativePath, { forUpdate: true });
          }

          if (!workflow) {
            throw createHttpError(500, 'Saved workflow could not be loaded');
          }

          if (!created && (await shouldInvalidateExecutionCacheAfterDraftChange(client, workflow))) {
            await deps.queueWorkflowInvalidation(client, hooks, workflow.workflow_id);
          } else await deps.queueCatalogInvalidation(client);

          return {
            path: getManagedWorkflowProjectVirtualPath(workflow.relative_path),
            revisionId: revision.revision_id,
            project: deps.mapWorkflowRowToProjectItem(workflow),
            created,
          };
        });
        return result;
      } finally {
        await preparations.close();
      }
    },

    async importWorkflow(options: ImportManagedWorkflowOptions) {
      const relativePath = normalizeManagedWorkflowRelativePath(options.relativePath, { allowProjectFile: true });
      const folderRelativePath = path.posix.dirname(relativePath) === '.' ? '' : path.posix.dirname(relativePath);
      const fileName = options.fileName?.trim() || path.posix.basename(relativePath);
      const workflowName = options.name.trim() || path.posix.basename(relativePath, WORKFLOW_PROJECT_EXTENSION);
      const draftEndpointName = normalizeStoredEndpointName(options.endpointName);
      const publishedEndpointName = normalizeStoredEndpointName(options.publishedEndpointName);
      const updatedAt = options.updatedAt?.trim() || new Date().toISOString();
      const lastPublishedAt = options.lastPublishedAt?.trim() || null;
      const importedWebApps = options.publishedWebApps ?? [];
      const importedVersions = options.publishedVersions ?? [];
      const publicationVersion = options.publicationVersion ?? '0';
      if (!/^(0|[1-9]\d*)$/.test(publicationVersion) || BigInt(publicationVersion) > 9_223_372_036_854_775_807n) {
        throw createHttpError(400, 'Invalid imported publication version');
      }
      if (publishedEndpointName && options.publishedContents == null) {
        throw createHttpError(400, 'Imported published endpoint is missing its snapshot');
      }
      if (options.publishedVersionId && !publishedEndpointName) {
        throw createHttpError(400, 'Imported current published version has no published endpoint');
      }
      const currentImportedVersion = importedVersions.find(
        (version) => version.versionId === options.publishedVersionId,
      );
      if (
        currentImportedVersion &&
        (currentImportedVersion.contents !== options.publishedContents ||
          currentImportedVersion.datasetsContents !== options.publishedDatasetsContents)
      ) {
        throw createHttpError(400, 'Imported current published version differs from its active snapshot');
      }

      return deps.withTransaction(async (client, hooks) => {
        await deps.ensureFolderChain(client, folderRelativePath);

        const existingByPath = await deps.getWorkflowByRelativePath(client, relativePath, { forUpdate: true });
        if (existingByPath) {
          throw conflict(`Managed workflow already exists at ${relativePath}`);
        }

        const existingById = await deps.getWorkflowById(client, options.workflowId);
        if (existingById) {
          throw conflict(`Managed workflow id already exists: ${options.workflowId}`);
        }

        const draftRevision = await deps.createRevision(options.workflowId, options.contents, options.datasetsContents);
        deps.scheduleRevisionBlobCleanup(hooks, draftRevision);

        let publishedRevision: RevisionRow | null = null;
        let publishedRevisionId: string | null = null;
        let publishedVersionId: string | null = null;
        const shouldCreateSeparatePublishedRevision =
          publishedEndpointName &&
          (options.publishedContents != null || options.publishedDatasetsContents != null) &&
          (options.forceSeparatePublishedRevision ||
            options.publishedContents !== options.contents ||
            options.publishedDatasetsContents !== options.datasetsContents);

        if (publishedEndpointName) {
          if (shouldCreateSeparatePublishedRevision) {
            publishedRevision = await deps.createRevision(
              options.workflowId,
              options.publishedContents ?? options.contents,
              options.publishedDatasetsContents ?? options.datasetsContents,
            );
            deps.scheduleRevisionBlobCleanup(hooks, publishedRevision);
            publishedRevisionId = publishedRevision.revision_id;
          } else {
            publishedRevisionId = draftRevision.revision_id;
          }

          publishedVersionId = options.publishedVersionId || randomUUID();
        }

        const revisionIdsByContents = new Map<string, string>([
          [getManagedRevisionContentsKey(options.contents, options.datasetsContents), draftRevision.revision_id],
        ]);
        if (publishedRevisionId) {
          revisionIdsByContents.set(
            getManagedRevisionContentsKey(
              options.publishedContents ?? options.contents,
              options.publishedDatasetsContents ?? options.datasetsContents,
            ),
            publishedRevisionId,
          );
        }

        const importedWebAppRevisions: RevisionRow[] = [];
        const importedHistoryRows: Array<{
          versionId: string;
          endpointName: string;
          publishedAt: string;
          isStarred: boolean;
          comment: string;
          revisionId: string;
        }> = [];
        const importedVersionIds = new Set<string>();
        for (const version of importedVersions) {
          if (!version.versionId || importedVersionIds.has(version.versionId)) {
            throw createHttpError(400, 'Invalid or duplicate imported published version ID');
          }
          importedVersionIds.add(version.versionId);
          const contentsKey = getManagedRevisionContentsKey(version.contents, version.datasetsContents);
          let revisionId = revisionIdsByContents.get(contentsKey);
          if (!revisionId) {
            const revision = await deps.createRevision(options.workflowId, version.contents, version.datasetsContents);
            deps.scheduleRevisionBlobCleanup(hooks, revision);
            importedWebAppRevisions.push(revision);
            revisionId = revision.revision_id;
            revisionIdsByContents.set(contentsKey, revisionId);
          }
          importedHistoryRows.push({
            versionId: version.versionId,
            endpointName: normalizeStoredEndpointName(version.endpointName),
            publishedAt: version.publishedAt,
            isStarred: version.isStarred,
            comment: version.comment,
            revisionId,
          });
        }
        if (publishedVersionId && importedVersions.length > 0 && !importedVersionIds.has(publishedVersionId)) {
          throw createHttpError(400, 'Current published version is absent from imported history');
        }
        const importedWebAppRows: Array<{
          uiGraphId: string;
          slug: string;
          publishedAt: string;
          revisionId: string;
          allowedEmails: string[];
          appId: string;
        }> = [];
        for (const webApp of importedWebApps) {
          const slug = normalizeStoredEndpointName(webApp.slug);
          if (!webApp.uiGraphId || !slug) {
            throw createHttpError(400, 'Imported web app is missing its graph ID or slug');
          }
          const revisionContentsKey = getManagedRevisionContentsKey(webApp.contents, webApp.datasetsContents);
          let revisionId = revisionIdsByContents.get(revisionContentsKey);
          if (!revisionId) {
            const revision = await deps.createRevision(options.workflowId, webApp.contents, webApp.datasetsContents);
            deps.scheduleRevisionBlobCleanup(hooks, revision);
            importedWebAppRevisions.push(revision);
            revisionId = revision.revision_id;
            revisionIdsByContents.set(revisionContentsKey, revisionId);
          }

          importedWebAppRows.push({
            uiGraphId: webApp.uiGraphId,
            slug,
            publishedAt: webApp.publishedAt.trim() || updatedAt,
            revisionId,
            allowedEmails: normalizeEmailList(webApp.allowedEmails),
            appId: webApp.appId || randomUUID(),
          });
        }

        await client.query(
          `
            INSERT INTO workflows (
              workflow_id, name, file_name, relative_path, folder_relative_path, updated_at,
              current_draft_revision_id, published_revision_id, published_version_id, endpoint_name, published_endpoint_name, last_published_at,
              endpoint_access, publication_version
            )
            VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $7, $8, $9, $10, $11, $12::timestamptz, $13, $14::bigint)
          `,
          [
            options.workflowId,
            workflowName,
            fileName,
            relativePath,
            folderRelativePath,
            updatedAt,
            draftRevision.revision_id,
            publishedRevisionId,
            publishedVersionId,
            draftEndpointName,
            publishedEndpointName,
            lastPublishedAt,
            options.endpointAccess ?? 'public',
            publicationVersion,
          ],
        );
        await deps.insertRevision(client, draftRevision);
        if (publishedRevision) {
          await deps.insertRevision(client, publishedRevision);
        }
        for (const revision of importedWebAppRevisions) {
          await deps.insertRevision(client, revision);
        }
        if (importedHistoryRows.length > 0) {
          for (const version of importedHistoryRows) {
            await client.query(
              `INSERT INTO workflow_published_versions
                (version_id, workflow_id, revision_id, endpoint_name, published_at, is_starred, comment)
               VALUES ($1, $2, $3, $4, $5::timestamptz, $6, $7)`,
              [
                version.versionId,
                options.workflowId,
                version.revisionId,
                version.endpointName,
                version.publishedAt,
                version.isStarred,
                version.comment,
              ],
            );
          }
        } else if (publishedVersionId && publishedRevisionId) {
          await client.query(
            `
              INSERT INTO workflow_published_versions (version_id, workflow_id, revision_id, endpoint_name, published_at)
              VALUES ($1, $2, $3, $4, $5::timestamptz)
            `,
            [
              publishedVersionId,
              options.workflowId,
              publishedRevisionId,
              publishedEndpointName,
              lastPublishedAt ?? updatedAt,
            ],
          );
        }
        for (const webApp of importedWebAppRows) {
          try {
            await client.query(
              `
                INSERT INTO workflow_web_apps (
                  app_id, workflow_id, revision_id, ui_graph_id, slug, slug_lookup_name, allowed_emails, published_at
                )
                VALUES ($1, $2, $3, $4, $5, $6, $7::text[], $8::timestamptz)
              `,
              [
                webApp.appId,
                options.workflowId,
                webApp.revisionId,
                webApp.uiGraphId,
                webApp.slug,
                normalizeWorkflowEndpointLookupName(webApp.slug),
                webApp.allowedEmails,
                webApp.publishedAt,
              ],
            );
          } catch (error) {
            if (isUniqueViolation(error)) {
              throw conflict(`Managed workflow web app slug already exists: ${webApp.slug}`);
            }

            throw error;
          }
        }

        const workflow = await deps.getWorkflowById(client, options.workflowId);
        if (!workflow) {
          throw createHttpError(500, 'Imported workflow could not be loaded');
        }

        await deps.syncWorkflowEndpointRows(client, workflow, {
          draftEndpointName,
          publishedEndpointName,
        });

        if (publishedEndpointName || importedWebAppRows.length > 0) {
          await deps.queueWorkflowInvalidation(client, hooks, workflow.workflow_id);
        } else await deps.queueCatalogInvalidation(client);

        return deps.mapWorkflowRowToProjectItem(workflow);
      });
    },
  };
}
