import { createHash, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import {
  deserializeDatasets,
  remapOwnedDatasets,
  loadProjectAndAttachedDataFromString,
  serializeDatasets,
  serializeProject,
  listProjectBundleCalls,
  validateProjectBundleCall,
  ProjectBundleError,
  type Project,
  type ProjectId,
} from '@valerypopoff/rivet2-node';
import type {
  WorkflowBundlePreview,
  WorkflowBundleVersion,
} from '../../../../../studio-server-shared/workflow-bundle-types.js';
import {
  PROJECT_BUNDLE_UPLOAD_MAX_BYTES,
  type ProjectBundleUploadFile,
} from '../../../../../studio-server-shared/project-bundle-types.js';
import type { PreparedProjectBundleImport } from '../project-bundle-import.js';
import { importManagedBundleFiles, importManagedProjectBundle } from './bundle-import.js';
import { badRequest, conflict, createHttpError } from '../../../utils/httpError.js';
import { normalizeManagedWorkflowRelativePath } from '../virtual-paths.js';
import { sanitizeWorkflowName } from '../fs-helpers.js';
import { remapBundleProject } from '../remap-bundle-project.js';
import { createManagedBundleMergeService } from './bundle-merge.js';
import { createManagedBundleComparisonService } from '../bundle-comparison.js';
import type { ManagedWorkflowContext } from './context.js';
import type { FolderRow, RevisionRow, WorkflowRow } from './types.js';
import { prepareBundleConversion, assertBundleConversion } from './bundle-conversion.js';
import { deleteManagedWorkflowProject } from './project-deletion.js';
import { captureOperation, recoverCapturedReceipt, withMutationReceipt } from './namespace-receipts.js';
import { createPreparedRevisions } from './prepared-revisions.js';
import type { BundleDuplicateOptions, BundleDuplicateResult } from '../data-backend.js';
import type { WorkflowFolderItem } from '../../../../../studio-server-shared/workflow-types.js';
import type { StructuralMutation } from '../../../../../studio-server-shared/workflow-mutation-contract.js';
import {
  assertFolderIdentity,
  folderIdentity,
  previousStructuralResult,
  structuralTransaction,
  withCatalogTransaction,
} from './structural-admission.js';

const duplicatePayload = (id: string, options: BundleDuplicateOptions) =>
  options.mutation
    ? {
        operation: 'copy-bundle',
        input: {
          bundleId: id,
          ...('automatic' in options
            ? { automatic: true }
            : {
                version: options.version,
                fingerprint: options.fingerprint,
                name: options.name,
                parentRelativePath: options.parentRelativePath,
              }),
          relativePath: options.relativePath,
        },
      }
    : { kind: 'duplicate-bundle', id, options };

async function chooseBundleCopyDestination(client: PoolClient, root: FolderRow) {
  const parent = root.parent_relative_path;
  // The topology lease serializes name selection with folder creation and moves.
  for (let index = 1; index <= 10_000; index++) {
    const suffix = index === 1 ? ' copy' : ` copy ${index}`;
    let base = root.name;
    while (base.length + suffix.length > 255) base = Array.from(base).slice(0, -1).join('');
    const name = sanitizeWorkflowName(`${base}${suffix}`, 'bundle name');
    const target = normalizeManagedWorkflowRelativePath(parent ? `${parent}/${name}` : name, {
      allowProjectFile: false,
    });
    if (!(await client.query('SELECT 1 FROM workflow_folders WHERE relative_path=$1', [target])).rowCount)
      return { parent, name, target };
  }
  throw conflict('Too many bundle copies use this name. Rename the source bundle before duplicating again.');
}

export function createManagedBundleService(context: ManagedWorkflowContext) {
  const merge = createManagedBundleMergeService(context);
  const comparison = createManagedBundleComparisonService(context);
  async function capture(client: PoolClient, id: string, version: WorkflowBundleVersion, lock = false) {
    const root = (await client.query<FolderRow>('SELECT * FROM workflow_folders WHERE bundle_id = $1', [id])).rows[0];
    if (!root) throw createHttpError(404, 'Bundle not found');
    const members = (
      await client.query<WorkflowRow>(
        `SELECT * FROM workflows WHERE left(relative_path, length($1) + 1) = $1 || '/' ORDER BY relative_path LIMIT 257 ${lock ? 'FOR SHARE' : ''}`,
        [root.relative_path],
      )
    ).rows;
    if (members.length > 256) throw badRequest('Bundles support at most 256 projects.');
    const descendants = (
      await client.query<FolderRow>(
        `SELECT * FROM workflow_folders WHERE relative_path = $1 OR left(relative_path, length($1) + 1) = $1 || '/' ORDER BY relative_path LIMIT 513`,
        [root.relative_path],
      )
    ).rows;
    if (descendants.length > 512) throw badRequest('Bundles support at most 512 folders.');
    const selected = members.map((row) => ({
      projectId: row.workflow_id,
      relativePath: row.relative_path,
      revisionId: (version === 'published' && row.published_revision_id) || row.current_draft_revision_id,
      selectedVersion:
        version === 'published' && row.published_revision_id ? ('published' as const) : ('latest' as const),
    }));
    const fingerprint = createHash('sha256')
      .update(
        JSON.stringify({ id, version, folders: descendants.map((f) => [f.relative_path, f.bundle_id]), selected }),
      )
      .digest('hex');
    return { root, folders: descendants, selected, fingerprint, members };
  }
  async function read(id: string, version: WorkflowBundleVersion) {
    await context.initialize();
    const snapshot = await context.withTransaction(async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
      return capture(client, id, version);
    });
    let bytes = 0;
    const projects = [];
    const ids = new Map(snapshot.members.map((member) => [member.workflow_id, randomUUID() as ProjectId]));
    const external = new Set<string>();
    const definitions = new Map<string, Project>();
    const warnings: string[] = [];
    for (const member of snapshot.selected) {
      const revision = await context.queries.getRevision(context.pool, member.revisionId);
      if (!revision) throw conflict('A source revision is unavailable. Refresh the preview.');
      if (revision.workflow_id !== member.projectId)
        throw conflict('A source revision no longer matches its project. Refresh the preview.');
      const contents = await context.revisions.readRevisionContents(revision);
      bytes += Buffer.byteLength(contents.contents) + Buffer.byteLength(contents.datasetsContents ?? '');
      if (bytes > PROJECT_BUNDLE_UPLOAD_MAX_BYTES)
        throw badRequest('Bundle duplication exceeds 64 MiB of decoded content.');
      const [project, attached] = loadProjectAndAttachedDataFromString(contents.contents);
      if (project.metadata.id !== member.projectId)
        throw conflict('A source project identity does not match its revision.');
      for (const target of remapBundleProject(project, ids)) external.add(target);
      definitions.set(project.metadata.id, project);
      const datasets = contents.datasetsContents === null ? null : deserializeDatasets(contents.datasetsContents);
      let ownedDatasets;
      try {
        ownedDatasets =
          datasets === null ? null : remapOwnedDatasets(datasets, member.projectId as ProjectId, project.metadata.id);
      } catch {
        throw badRequest('Dataset ownership does not match the source project.');
      }
      projects.push({
        member,
        id: project.metadata.id,
        contents: serializeProject(project, attached) as string,
        datasetsContents: ownedDatasets === null ? null : serializeDatasets(ownedDatasets),
      });
    }
    for (const project of definitions.values()) {
      try {
        for (const call of listProjectBundleCalls(project)) {
          const target = definitions.get(call.projectId);
          if (target) validateProjectBundleCall(call, target);
        }
      } catch (failure) {
        warnings.push(
          `${project.metadata.title}: ${failure instanceof Error ? failure.message : 'Unresolved graph definition.'} The saved definition is retained; review it before running the copy.`,
        );
      }
    }
    const preview: WorkflowBundlePreview = {
      bundleId: id,
      name: snapshot.root.name,
      relativePath: snapshot.root.relative_path,
      version,
      fingerprint: snapshot.fingerprint,
      members: snapshot.selected,
      externalProjectIds: [...external].sort(),
      warnings,
    };
    return { snapshot, projects, preview };
  }
  return {
    importFiles: (parent: string, files: ProjectBundleUploadFile[], mutation: StructuralMutation) =>
      importManagedBundleFiles(context, parent, files, mutation),
    importPrepared: (parent: string, bundle: PreparedProjectBundleImport) =>
      importManagedProjectBundle(context, parent, bundle),
    compareManifest: comparison.manifest,
    comparePair: comparison.pair,
    compareChanges: comparison.changes,
    mergePreview: merge.preview,
    merge: merge.commit,
    async delete(id: string, confirmation: { name: string; relativePath: string }, mutation?: StructuralMutation) {
      const captured = captureOperation(
        { confirmation, mutation },
        (input) => input.mutation,
        (input) => ({ operation: 'delete-bundle', input: { bundleId: id, ...input.confirmation } }),
      );
      ({ confirmation, mutation } = captured.input);
      return structuralTransaction(context, captured.admission, async (client, hooks) => {
        const root = (
          await client.query<FolderRow>('SELECT * FROM workflow_folders WHERE bundle_id = $1 FOR UPDATE', [id])
        ).rows[0];
        if (!root) throw createHttpError(404, 'Bundle not found');
        if (mutation && mutation.expectedSource?.id !== root.namespace_id)
          throw conflict('The selected bundle changed. Refresh before deleting.');
        if (root.name !== confirmation.name || root.relative_path !== confirmation.relativePath)
          throw conflict('The bundle name or location changed. Refresh the tree and confirm deletion again.');
        // The topology lease (also acquired by SQL statement triggers) fences
        // creates/imports/moves. Lock folders before examining member rows.
        await client.query(
          `SELECT relative_path FROM workflow_folders
          WHERE relative_path = $1 OR left(relative_path, length($1) + 1) = $1 || '/'
          ORDER BY relative_path FOR UPDATE`,
          [root.relative_path],
        );
        const members = (
          await client.query<WorkflowRow>(
            `SELECT * FROM workflows
          WHERE left(relative_path, length($1) + 1) = $1 || '/'
          ORDER BY relative_path FOR UPDATE`,
            [root.relative_path],
          )
        ).rows;
        for (const member of members) await deleteManagedWorkflowProject(context, client, hooks, member);
        await client.query(
          `DELETE FROM workflow_folders
          WHERE relative_path = $1 OR left(relative_path, length($1) + 1) = $1 || '/'`,
          [root.relative_path],
        );
        await context.executionInvalidationController.queueCatalogInvalidation(client);
        return {
          deleted: true as const,
          deletedProjects: members.map((member) => ({
            path: context.mappers.mapWorkflowRowToProjectItem(member).absolutePath,
            projectId: member.workflow_id,
          })),
        };
      });
    },
    async exportSnapshot(id: string, version: WorkflowBundleVersion) {
      await context.initialize();
      const snapshot = await context.withTransaction(async (client) => {
        await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
        return capture(client, id, version);
      });
      if (!snapshot.members.length) throw new ProjectBundleError('Add a project before downloading this bundle.');
      return {
        name: snapshot.root.name,
        folders: snapshot.folders
          .filter((f) => f.relative_path !== snapshot.root.relative_path)
          .map((f) => f.relative_path.slice(snapshot.root.relative_path.length + 1)),
        members: snapshot.selected.map((m) => ({
          projectId: m.projectId,
          relativePath: m.relativePath.slice(snapshot.root.relative_path.length + 1),
        })),
        firstProjectPath: snapshot.selected[0]!.relativePath,
        fingerprint: snapshot.fingerprint,
      };
    },
    async setKind(relativePath: string, enabled: boolean, expectedNamespaceId?: string, mutation?: StructuralMutation) {
      const payload = { operation: 'bundle-kind', input: { relativePath, enabled, namespaceId: expectedNamespaceId } };
      const captured = captureOperation(
        { payload, mutation },
        (input) => input.mutation,
        (input) => input.payload,
      );
      mutation = captured.input.mutation;
      if (mutation && mutation.expectedSource?.id !== expectedNamespaceId)
        throw conflict('Refresh the selected folder before conversion.');
      const previous = await previousStructuralResult<{ folder: WorkflowFolderItem }>(context, captured.admission);
      if (previous.state === 'committed') return previous.result.folder;
      const source = normalizeManagedWorkflowRelativePath(relativePath, { allowProjectFile: false });
      await context.initialize();
      const conversion = enabled ? await prepareBundleConversion(context, source) : undefined;
      const result = await structuralTransaction(context, captured.admission, async (client) => {
        const rows = await client.query<FolderRow>(
          'SELECT * FROM workflow_folders WHERE relative_path = $1 FOR UPDATE',
          [source],
        );
        const row = rows.rows[0];
        if (!row) throw createHttpError(404, 'Folder not found');
        if (expectedNamespaceId && row.namespace_id !== expectedNamespaceId)
          throw conflict('The selected folder was moved, replaced or deleted. Refresh the library.');
        if (enabled && !row.bundle_id) await assertBundleConversion(client, source, conversion!);
        const id = enabled ? row.bundle_id ?? randomUUID() : null;
        const result = await client.query<FolderRow>(
          'UPDATE workflow_folders SET bundle_id=$2, updated_at=NOW() WHERE relative_path=$1 RETURNING *',
          [source, id],
        );
        await context.executionInvalidationController.queueCatalogInvalidation(client);
        return { folder: context.mappers.mapFolderRowToFolderItem(result.rows[0]!) };
      });
      return result.folder;
    },
    async create(name: string, parentRelativePath: string, mutation?: StructuralMutation) {
      const captured = captureOperation(
        { name, parentRelativePath, mutation },
        (input) => input.mutation,
        (input) => ({
          operation: 'create-bundle',
          input: { name: input.name, parentRelativePath: input.parentRelativePath },
        }),
      );
      mutation = captured.input.mutation;
      const parent = normalizeManagedWorkflowRelativePath(parentRelativePath, {
        allowProjectFile: false,
        allowEmpty: true,
      });
      const title = sanitizeWorkflowName(name, 'bundle name');
      const target = normalizeManagedWorkflowRelativePath(parent ? `${parent}/${title}` : title, {
        allowProjectFile: false,
      });
      await context.initialize();
      const result = await structuralTransaction(context, captured.admission, async (client) => {
        await context.queries.assertFolderExists(client, parent);
        if (mutation) await assertFolderIdentity(client, parent, mutation.expectedDestinationId);
        const result = await client.query<FolderRow>(
          `INSERT INTO workflow_folders(relative_path,name,parent_relative_path,bundle_id) VALUES($1,$2,$3,$4) RETURNING *`,
          [target, title, parent, randomUUID()],
        );
        await context.executionInvalidationController.queueCatalogInvalidation(client);
        return { folder: context.mappers.mapFolderRowToFolderItem(result.rows[0]!) };
      });
      return result.folder;
    },
    async preview(id: string, version: WorkflowBundleVersion) {
      return (await read(id, version)).preview;
    },
    async recoverDuplicate(id: string, options: BundleDuplicateOptions) {
      const captured = captureOperation(
        options,
        (input) => input.receipt,
        (input) => duplicatePayload(id, input),
      );
      options = captured.input;
      await context.initialize();
      if (!options.receipt) throw badRequest('A duplication recovery receipt is required.');
      return recoverCapturedReceipt<BundleDuplicateResult>(context.pool, captured.admission!);
    },
    async duplicate(id: string, options: BundleDuplicateOptions): Promise<BundleDuplicateResult> {
      const captured = captureOperation(
        options,
        (input) => input.mutation ?? input.receipt,
        (input) => duplicatePayload(id, input),
      );
      options = captured.input;
      const admission = captured.admission;
      if (admission) {
        const previous = await previousStructuralResult<BundleDuplicateResult>(context, admission);
        if (previous.state === 'committed') return previous.result;
      }
      const explicit = 'automatic' in options ? null : options;
      const version = explicit?.version ?? 'latest';
      const parent = normalizeManagedWorkflowRelativePath(explicit?.parentRelativePath ?? '', {
        allowProjectFile: false,
        allowEmpty: true,
      });
      const name = explicit ? sanitizeWorkflowName(explicit.name, 'bundle name') : '';
      const target = explicit
        ? normalizeManagedWorkflowRelativePath(parent ? `${parent}/${name}` : name, {
            allowProjectFile: false,
          })
        : '';
      const { snapshot, projects, preview } = await read(id, version);
      if (
        options.mutation &&
        (options.mutation.expectedSource?.id !== snapshot.root.namespace_id ||
          options.relativePath !== snapshot.root.relative_path)
      )
        throw conflict('The selected bundle moved or was replaced. Refresh before copying.');
      const destinationId = await folderIdentity(context.pool, explicit ? parent : snapshot.root.parent_relative_path);
      const fingerprint = explicit?.fingerprint ?? snapshot.fingerprint;
      if (preview.fingerprint !== fingerprint)
        throw conflict('The bundle changed. Review a fresh preview before duplicating.');
      const bundleId = randomUUID();
      const prepared: RevisionRow[] = [];
      const preparations = createPreparedRevisions(context.revisions, admission);
      try {
        for (const project of projects) {
          prepared.push(await preparations.prepare(project.id, project.contents, project.datasetsContents));
        }
        const result = await withCatalogTransaction(context, async (tx) => {
          const { client, hooks } = tx;
          preparations.observe(hooks);
          return withMutationReceipt(tx, admission, async () => {
            const current = await capture(client, id, version, true);
            if (current.fingerprint !== fingerprint)
              throw conflict('The bundle changed during duplication. Try duplicating it again.');
            const destination = explicit
              ? { parent, name, target }
              : await chooseBundleCopyDestination(client, current.root);
            await assertFolderIdentity(
              client,
              destination.parent,
              options.mutation && explicit ? options.mutation.expectedDestinationId : destinationId,
            );
            await context.queries.assertFolderExists(client, destination.parent);
            const containing = await client.query(
              `SELECT 1 FROM workflow_folders WHERE bundle_id IS NOT NULL AND (relative_path=$1 OR left($1,length(relative_path)+1)=relative_path || '/')`,
              [destination.parent],
            );
            if (containing.rowCount) throw conflict('A bundle cannot be duplicated inside another bundle.');
            let folder: FolderRow | undefined;
            for (const source of snapshot.folders) {
              const isRoot = source.relative_path === snapshot.root.relative_path;
              const path = destination.target + source.relative_path.slice(snapshot.root.relative_path.length);
              const parentPath = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
              const created = await client.query<FolderRow>(
                `INSERT INTO workflow_folders(relative_path,name,parent_relative_path,bundle_id) VALUES($1,$2,$3,$4) RETURNING *`,
                [path, isRoot ? destination.name : source.name, parentPath, isRoot ? bundleId : null],
              );
              if (isRoot) folder = created.rows[0];
            }
            for (const [index, project] of projects.entries()) {
              const source = snapshot.members[index]!;
              const relativePath = destination.target + source.relative_path.slice(snapshot.root.relative_path.length);
              const folderPath = relativePath.slice(0, relativePath.lastIndexOf('/'));
              await client.query(
                `INSERT INTO workflows(workflow_id,name,file_name,relative_path,folder_relative_path,current_draft_revision_id) VALUES($1,$2,$3,$4,$5,$6)`,
                [project.id, source.name, source.file_name, relativePath, folderPath, prepared[index]!.revision_id],
              );
              await context.revisions.insertRevision(client, prepared[index]!);
              preparations.stage(prepared[index]!, hooks);
            }
            await context.executionInvalidationController.queueCatalogInvalidation(client);
            return {
              folder: context.mappers.mapFolderRowToFolderItem(folder!),
              bundleId,
              warnings: preview.warnings,
            };
          });
        });
        return result;
      } finally {
        await preparations.close();
      }
    },
  };
}
