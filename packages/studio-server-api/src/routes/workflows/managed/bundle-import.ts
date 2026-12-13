import type { ManagedWorkflowContext } from './context.js';
import type { RevisionRow } from './types.js';
import { prepareProjectBundleImport, type PreparedProjectBundleImport } from '../project-bundle-import.js';
import { normalizeManagedWorkflowRelativePath } from '../virtual-paths.js';
import { sanitizeWorkflowName } from '../fs-helpers.js';
import { conflict, createHttpError } from '../../../utils/httpError.js';
import { randomUUID } from 'node:crypto';
import type {
  ProjectBundleImportResult,
  ProjectBundleUploadFile,
} from '@valerypopoff/rivet-studio-server-shared/project-bundle-types.js';
import type {
  StructuralCommand,
  StructuralMutation,
} from '@valerypopoff/rivet-studio-server-shared/workflow-mutation-contract.js';
import {
  assertFolderIdentity,
  folderIdentity,
  previousStructuralResult,
  structuralTransaction,
} from './structural-admission.js';
import { captureOperation, type CapturedReceipt } from './namespace-receipts.js';
import { createPreparedRevisions } from './prepared-revisions.js';

// Hash the submitted files before parsing generates fresh project identities. A
// committed retry must not parse the archive or allocate another set of IDs.
export async function importManagedBundleFiles(
  context: ManagedWorkflowContext,
  parentRelativePath: string,
  files: ProjectBundleUploadFile[],
  mutation: StructuralMutation,
): Promise<ProjectBundleImportResult> {
  const { input, admission } = captureOperation(
    { parentRelativePath, files, mutation },
    (snapshot) => snapshot.mutation,
    ({ parentRelativePath, files }) =>
      ({ operation: 'import-bundle', input: { parentRelativePath, files } }) satisfies StructuralCommand,
  );
  const previous = await previousStructuralResult<ProjectBundleImportResult>(context, admission);
  if (previous.state === 'committed') return previous.result;
  return commitBundle(
    context,
    input.parentRelativePath,
    prepareProjectBundleImport(input.files),
    input.mutation,
    admission,
  );
}

/** Trusted callers may supply a prepared bundle without a raw archive. */
export function importManagedProjectBundle(
  context: ManagedWorkflowContext,
  parent: string,
  bundle: PreparedProjectBundleImport,
  mutation?: StructuralMutation,
): Promise<ProjectBundleImportResult> {
  const { input, admission } = captureOperation(
    { parent, bundle, mutation },
    (snapshot) => snapshot.mutation,
    ({ parent, bundle }) => ({ operation: 'import-bundle', input: { parent, bundle } }),
  );
  return commitBundle(context, input.parent, input.bundle, input.mutation, admission);
}

async function commitBundle(
  context: ManagedWorkflowContext,
  parent: string,
  bundle: PreparedProjectBundleImport,
  mutation: StructuralMutation | undefined,
  admission: CapturedReceipt | undefined,
): Promise<ProjectBundleImportResult> {
  // Preparation can be expensive. Recheck admission and concurrent completion before uploading.
  const previous = await previousStructuralResult<ProjectBundleImportResult>(context, admission);
  if (previous.state === 'committed') return previous.result;
  const parentPath = normalizeManagedWorkflowRelativePath(parent, { allowProjectFile: false, allowEmpty: true });
  const name = sanitizeWorkflowName(bundle.folderName, 'bundle folder name');
  const folderPath = parentPath ? `${parentPath}/${name}` : name;
  const dependencyName = `${name} dependencies`;
  const dependencyPath = parentPath ? `${parentPath}/${dependencyName}` : dependencyName;
  const hasDependencies = bundle.projects.some((project) => project.externalDependency);
  await context.queries.assertFolderExists(context.pool, parentPath);
  const destinationId = mutation ? mutation.expectedDestinationId : await folderIdentity(context.pool, parentPath);
  if (destinationId === undefined || destinationId !== (await folderIdentity(context.pool, parentPath)))
    throw conflict('The import destination changed. Refresh the library.');
  const rootNamespaceId = randomUUID();
  const preparations = createPreparedRevisions(context.revisions, admission);
  const prepared: RevisionRow[] = [];
  try {
    for (const project of bundle.projects) {
      prepared.push(await preparations.prepare(project.id, project.contents, project.datasetsContents));
    }
    const result = await structuralTransaction(
      context,
      admission,
      async (client, hooks) => {
        await assertFolderIdentity(client, parentPath, destinationId);
        // Protect the chosen parent against deletion or relocation until commit.
        if (parentPath) {
          const parent = await client.query(
            'SELECT relative_path FROM workflow_folders WHERE relative_path = $1 FOR KEY SHARE',
            [parentPath],
          );
          if (!parent.rowCount) throw createHttpError(404, 'Folder not found');
        }
        const owners = await client.query(
          "SELECT bundle_id FROM workflow_folders WHERE bundle_id IS NOT NULL AND (relative_path=$1 OR left($1,length(relative_path)+1)=relative_path || '/')",
          [parentPath],
        );
        if (owners.rowCount) throw conflict('Upload this bundle outside an existing bundle; bundles cannot be nested.');
        const bundleId = randomUUID();
        await client.query(
          'INSERT INTO workflow_folders (relative_path, name, parent_relative_path, updated_at, bundle_id, namespace_id) VALUES ($1,$2,$3,NOW(),$4,$5)',
          [folderPath, name, parentPath, bundleId, rootNamespaceId],
        );
        const folderItems = new Map<string, ReturnType<typeof context.mappers.mapFolderRowToFolderItem>>();
        const addFolderItem = (
          relativePath: string,
          title: string,
          parent: string,
          id: string | null,
          namespaceId: string,
        ) => {
          const item = context.mappers.mapFolderRowToFolderItem({
            relative_path: relativePath,
            name: title,
            parent_relative_path: parent,
            updated_at: new Date(),
            bundle_id: id,
            namespace_id: namespaceId,
          });
          folderItems.set(relativePath, item);
          folderItems.get(parent)?.folders.push(item);
          return item;
        };
        const folder = addFolderItem(folderPath, name, parentPath, bundleId, rootNamespaceId);
        for (const relative of [...(bundle.folders ?? [])].sort()) {
          const subPath = `${folderPath}/${relative}`;
          const parent = subPath.slice(0, subPath.lastIndexOf('/'));
          const title = relative.split('/').at(-1)!;
          const namespaceId = randomUUID();
          await client.query(
            'INSERT INTO workflow_folders(relative_path,name,parent_relative_path,namespace_id) VALUES($1,$2,$3,$4)',
            [subPath, title, parent, namespaceId],
          );
          addFolderItem(subPath, title, parent, null, namespaceId);
        }
        let dependenciesFolder;
        if (hasDependencies) {
          const namespaceId = randomUUID();
          await client.query(
            'INSERT INTO workflow_folders(relative_path,name,parent_relative_path,namespace_id) VALUES($1,$2,$3,$4)',
            [dependencyPath, dependencyName, parentPath, namespaceId],
          );
          dependenciesFolder = addFolderItem(dependencyPath, dependencyName, parentPath, null, namespaceId);
        }
        const projects = [];
        for (const [index, project] of bundle.projects.entries()) {
          const fileName = `${project.name}.rivet-project`;
          const projectFolder = project.externalDependency
            ? dependencyPath
            : project.folder
              ? `${folderPath}/${project.folder}`
              : folderPath;
          const relativePath = `${projectFolder}/${fileName}`;
          await client.query(
            `INSERT INTO workflows (workflow_id,name,file_name,relative_path,folder_relative_path,updated_at,current_draft_revision_id,published_revision_id,published_version_id,endpoint_name,published_endpoint_name,last_published_at)
          VALUES ($1,$2,$3,$4,$5,NOW(),$6,NULL,NULL,'','',NULL)`,
            [project.id, project.name, fileName, relativePath, projectFolder, prepared[index]!.revision_id],
          );
          await context.revisions.insertRevision(client, prepared[index]!);
          preparations.stage(prepared[index]!, hooks);
          const row = await context.queries.getWorkflowByRelativePath(client, relativePath);
          if (!row) throw new Error('Imported workflow could not be loaded.');
          const item = context.mappers.mapWorkflowRowToProjectItem(row);
          item.bundleId = project.externalDependency ? null : bundleId;
          projects.push(item);
          folderItems.get(projectFolder)?.projects.push(item);
        }
        await context.executionInvalidationController.queueCatalogInvalidation(client);
        return {
          folder,
          projects,
          rootProjectId: bundle.rootProjectId,
          ...(dependenciesFolder ? { dependenciesFolder } : {}),
        };
      },
      preparations,
    );
    return result;
  } catch (error) {
    if (context.db.isUniqueViolation(error))
      throw conflict('The bundle import destination changed. Upload again to create a new folder.');
    throw error;
  } finally {
    await preparations.close();
  }
}
