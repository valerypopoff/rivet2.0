import fs from 'node:fs/promises';
import path from 'node:path';
import type { ProjectId } from '@valerypopoff/rivet2-node';
import { conflict, badRequest } from '../../utils/httpError.js';
import { acquirePublicationInspector, withPublicationPreparation } from './publication-inspector.js';
import { publicationEntryGraphs, type PublicationProjectInspection } from './publication-inspection.js';
import { walkPublicationGraphs } from './publication-graph-walk.js';
import { MAX_ARTIFACTS, MAX_ENDPOINT_RELEASE_BYTES } from './managed/endpoint-release-manifest.js';
import { ensureWorkflowsRoot, getWorkflowDatasetPath, pathExists, PROJECT_EXTENSION } from './fs-helpers.js';
import { readStoredWorkflowProjectSettings, resolvePublishedWorkflowProjectPath } from './publication.js';
import { findFilesystemProjectPathsByMetadataId } from './filesystem-project-identity.js';

/** Caller already owns the filesystem writer. Do not re-enter a storage reader from here. */
export async function prepareFilesystemPublication(
  relativePath: string,
  expectedContents: string,
  uiGraphIds?: readonly string[],
) {
  return withPublicationPreparation(async (signal) => {
    const root = await ensureWorkflowsRoot();
    const projectPath = path.join(root, relativePath);
    const inspector = acquirePublicationInspector();
    const projects = new Map<string, PublicationProjectInspection>();
    const reads = new Map<string, { contents: string; datasetsContents: Buffer | null }>();
    const paths = new Map<string, string>();
    const selections: Array<{
      projectId: string;
      version: 'latest' | 'published' | 'project-reference';
      selected: string;
    }> = [];
    let bytes = 0;
    const selectPath = async (projectId: string, version: 'latest' | 'published' | 'project-reference') => {
      signal.throwIfAborted();
      let file = paths.get(projectId);
      if (!file) {
        const matches = await findFilesystemProjectPathsByMetadataId(root, projectId as ProjectId);
        if (matches.length !== 1)
          throw conflict('The referenced project is missing or has more than one saved location.');
        file = matches[0]!;
        paths.set(projectId, file);
      }
      if (version === 'latest') return file;
      const settings = await readStoredWorkflowProjectSettings(file, path.basename(file, PROJECT_EXTENSION));
      const published = await resolvePublishedWorkflowProjectPath(root, file, settings);
      if (!published && version === 'published') throw conflict('A referenced project has no published version.');
      return published ?? file;
    };
    const load = async (file: string) => {
      if (projects.has(file)) return file;
      if (projects.size >= MAX_ARTIFACTS) throw badRequest('The publication references too many project revisions.');
      const dataPath = getWorkflowDatasetPath(file);
      const hasData = await pathExists(dataPath);
      const size = (await fs.stat(file)).size + (hasData ? (await fs.stat(dataPath)).size : 0);
      if (size + bytes > MAX_ENDPOINT_RELEASE_BYTES)
        throw badRequest('The publication exceeds the artifact size limit.');
      const contents = await fs.readFile(file, { encoding: 'utf8', signal });
      const datasetsContents = hasData ? await fs.readFile(dataPath, { signal }) : null;
      bytes += Buffer.byteLength(contents) + (datasetsContents?.length ?? 0);
      if (bytes > MAX_ENDPOINT_RELEASE_BYTES) throw badRequest('The publication exceeds the artifact size limit.');
      // Legacy publication preserves opaque dataset sidecars. This guard adds
      // library validation without imposing managed-dataset decoding on them.
      const inspected = await inspector.inspect(contents, signal);
      projects.set(file, inspected);
      reads.set(file, { contents, datasetsContents });
      return file;
    };
    const target = async (projectId: string, version: 'latest' | 'published' | 'project-reference') => {
      const selected = await selectPath(projectId, version);
      const loaded = await load(selected);
      if (projects.get(loaded)!.metadata.id !== projectId) throw conflict('The referenced project changed identity.');
      selections.push({ projectId, version, selected });
      return loaded;
    };
    try {
      const rootId = await load(projectPath);
      if (reads.get(rootId)!.contents !== expectedContents)
        throw conflict('The project changed while preparing publication. Review it again.');
      paths.set(projects.get(rootId)!.metadata.id, projectPath);
      await walkPublicationGraphs({
        rootArtifactId: rootId,
        entryGraphIds: publicationEntryGraphs(projects.get(rootId)!, uiGraphIds),
        signal,
        project: (id) => projects.get(id)!,
        reference: (_source, id) => target(id, 'project-reference'),
        target: (_source, id, version) => target(id, version),
      });
    } finally {
      await inspector.dispose();
    }
    return async () => {
      for (const selected of selections)
        if ((await selectPath(selected.projectId, selected.version)) !== selected.selected)
          throw conflict('A referenced publication changed. Review it again.');
      for (const [file, expected] of reads) {
        const data = (await pathExists(getWorkflowDatasetPath(file)))
          ? await fs.readFile(getWorkflowDatasetPath(file))
          : null;
        if (
          (await fs.readFile(file, 'utf8')) !== expected.contents ||
          (data === null
            ? expected.datasetsContents !== null
            : expected.datasetsContents === null || !data.equals(expected.datasetsContents))
        )
          throw conflict('A referenced project changed. Review it again.');
      }
    };
  });
}
