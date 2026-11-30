import { createHash, randomUUID } from 'node:crypto';
import { type GraphId } from '@valerypopoff/rivet2-node';
import { badRequest, conflict, createHttpError } from '../../../utils/httpError.js';
import {
  acquirePublicationInspector,
  inspectPublicationArtifact,
  withPublicationPreparation,
} from '../publication-inspector.js';
import { publicationEntryGraphs, type PublicationProjectInspection } from '../publication-inspection.js';
import type { RevisionRow } from './types.js';
import type { ManagedWorkflowContext } from './context.js';
import type { ManagedWorkflowDbClient } from './db.js';
import {
  endpointReleaseTargetKey,
  MAX_ARTIFACTS,
  MAX_ENDPOINT_RELEASE_BYTES,
  type EndpointReleaseManifest,
  type EndpointReleaseSelector,
} from './endpoint-release-manifest.js';
import { type EndpointReleasePin, type StoredEndpointRelease } from './endpoint-release-reader.js';
import {
  readDependencyPointers,
  selectDependencyRevision,
  type EndpointDependencyPointer,
} from './endpoint-release-selection.js';
import { isSubgraphReferenceInScope } from './subgraph-access.js';
import { lockBundleTopology } from './topology-lock.js';
import { readPublicationMetadata } from './publication-db.js';
import { walkPublicationGraphs } from '../publication-graph-walk.js';

export type PublicationReadContext = Pick<
  ManagedWorkflowContext,
  'pool' | 'queries' | 'blobStore' | 'publicationInspector'
>;
type ReleaseContext = PublicationReadContext;

export type PublicationPreparationOptions = { signal?: AbortSignal } & (
  | { captured: StoredEndpointRelease; uiGraphIds?: never }
  | { captured?: never; uiGraphIds?: readonly string[] }
);
type Selection = { projectId: string; selector: EndpointReleaseSelector; revisionId: string; fromDraft: boolean };
type Scope = { callerId: string; targetId: string };
export type PreparedEndpointRelease = {
  releaseId: string;
  manifest: EndpointReleaseManifest;
  pins: Map<string, EndpointReleasePin>;
  selections: Selection[];
  scopes: Scope[];
};

function assertScope(caller: EndpointDependencyPointer, target: EndpointDependencyPointer) {
  if (!isSubgraphReferenceInScope(caller.bundle_id, target.bundle_id)) {
    throw badRequest(`${caller.name} cannot reference ${target.name} across a bundle boundary.`);
  }
}

export async function prepareEndpointRelease(
  context: ReleaseContext,
  rootWorkflowId: string,
  rootRevisionId: string,
  rootSelector: 'latest' | 'published',
  options: PublicationPreparationOptions = {},
): Promise<PreparedEndpointRelease> {
  return withPublicationPreparation(async (signal) => {
    const inspector = context.publicationInspector ?? acquirePublicationInspector();
    try {
      return await preparePublication(
        context,
        rootWorkflowId,
        rootRevisionId,
        rootSelector,
        options,
        signal,
        inspector,
      );
    } finally {
      if (!context.publicationInspector) await inspector.dispose();
    }
  }, options.signal);
}

async function preparePublication(
  context: ReleaseContext,
  rootWorkflowId: string,
  rootRevisionId: string,
  rootSelector: 'latest' | 'published',
  options: PublicationPreparationOptions,
  signal: AbortSignal,
  inspector: ReturnType<typeof acquirePublicationInspector>,
): Promise<PreparedEndpointRelease> {
  const pointers = new Map<string, EndpointDependencyPointer>();
  const pins = new Map<string, EndpointReleasePin>();
  const projects = new Map<string, PublicationProjectInspection>();
  const display = new Map<string, EndpointReleaseManifest['projects'][number]>();
  const selections = new Map<string, Selection>();
  const scopes = new Map<string, Scope>();
  let bytes = 0;

  const pointerFor = async (projectId: string) => {
    signal.throwIfAborted();
    let pointer = pointers.get(projectId);
    if (!pointer) {
      const captured = options.captured?.manifest.projects.find((project) => project.projectId === projectId);
      pointer = captured
        ? {
            workflow_id: projectId,
            name: captured.name,
            relative_path: captured.relativePath,
            current_draft_revision_id: captured.artifactId,
            published_revision_id: captured.artifactId,
            bundle_id: null,
            bundle_relative_path: captured.bundleRelativePath ?? null,
          }
        : (await readPublicationMetadata(context.pool, (client) => readDependencyPointers(client, [projectId]))).get(
            projectId,
          );
      if (!pointer) throw conflict(`Referenced project ${projectId} is missing.`);
      pointers.set(projectId, pointer);
    }
    return pointer;
  };
  const select = async (
    projectId: string,
    selector: EndpointReleaseSelector,
    expectedRevisionId?: string,
    callerId?: string,
  ): Promise<string> => {
    const pointer = await pointerFor(projectId);
    const fixed = options.captured && projectId === rootWorkflowId && expectedRevisionId;
    const capturedTarget = options.captured?.targets.get(endpointReleaseTargetKey(projectId, selector));
    if (options.captured && !fixed && (!capturedTarget || !callerId || !capturedTarget.callerProjectIds.has(callerId)))
      throw conflict('A dependency was not captured for this caller.');
    const revisionId =
      fixed || (options.captured ? capturedTarget?.artifactId : selectDependencyRevision(pointer, selector));
    if (!revisionId)
      throw conflict(`${pointer.name} has no ${selector === 'published' ? 'published' : 'saved'} revision.`);
    if (expectedRevisionId && revisionId !== expectedRevisionId)
      throw conflict('The project changed while preparing the publication. Review it again.');
    if (!fixed && !options.captured)
      selections.set(endpointReleaseTargetKey(projectId, selector), {
        projectId,
        selector,
        revisionId,
        fromDraft: selector === 'latest' || (selector === 'project-reference' && !pointer.published_revision_id),
      });
    return loadArtifact(projectId, revisionId);
  };
  const loadArtifact = async (projectId: string, revisionId: string): Promise<string> => {
    if (projects.has(revisionId)) return revisionId;
    const pointer = await pointerFor(projectId);
    if (projects.size >= MAX_ARTIFACTS) throw badRequest('The endpoint references too many project revisions.');
    const revision =
      options.captured?.pins.get(revisionId) ??
      (await readPublicationMetadata(context.pool, (client) => context.queries.getRevision(client, revisionId)));
    if (!revision || ('workflow_id' in revision && revision.workflow_id !== projectId))
      throw conflict(`The revision for ${pointer.name} is unavailable.`);
    const contents = await context.blobStore.getText(revision.project_blob_key, {
      signal,
      maxBytes: MAX_ENDPOINT_RELEASE_BYTES - bytes,
    });
    const datasetsContents = revision.dataset_blob_key
      ? await context.blobStore.getText(revision.dataset_blob_key, {
          signal,
          maxBytes: MAX_ENDPOINT_RELEASE_BYTES - bytes - Buffer.byteLength(contents),
        })
      : null;
    bytes += Buffer.byteLength(contents) + Buffer.byteLength(datasetsContents ?? '');
    if (bytes > MAX_ENDPOINT_RELEASE_BYTES)
      throw badRequest('The endpoint revision exceeds the total artifact size limit.');
    const project = await inspectPublicationArtifact(inspector, revision, contents, datasetsContents);
    // The bytes of an unreadable legacy dataset prove that it cannot serve as a rollback point.
    if (!project.datasetsValid)
      throw createHttpError(rootSelector === 'published' ? 409 : 503, 'The captured endpoint dataset is invalid.');
    if (project.metadata.id !== projectId)
      throw conflict(`The revision for ${pointer.name} has a different project identity.`);
    projects.set(revisionId, project);
    pins.set(revisionId, revision);
    display.set(revisionId, {
      artifactId: revisionId,
      projectId,
      name: pointer.name,
      relativePath: pointer.relative_path,
      ...(pointer.bundle_relative_path ? { bundleRelativePath: pointer.bundle_relative_path } : {}),
      savedAt: options.captured
        ? options.captured.projects.get(revisionId)!.savedAt
        : new Date((revision as RevisionRow).created_at).toISOString(),
    });
    return revisionId;
  };
  const rootArtifactId = await select(rootWorkflowId, rootSelector, rootRevisionId);
  const root = projects.get(rootArtifactId)!;
  if (options.captured) {
    // Restore retains the original inventory checks, including artifacts that
    // are pinned but not reached by the current graph walk.
    for (const artifact of options.captured.manifest.projects)
      await loadArtifact(artifact.projectId, artifact.artifactId);
    if (root.metadata.mainGraphId !== options.captured.manifest.entryGraphId)
      throw createHttpError(503, 'The captured endpoint entry graph does not match.');
    if (options.captured.manifest.references.some((edge) =>
      (edge.sourceGraphId && !Object.hasOwn(projects.get(edge.sourceArtifactId)!.graphs, edge.sourceGraphId)) ||
      (edge.targetGraphId && !Object.hasOwn(projects.get(edge.targetArtifactId)!.graphs, edge.targetGraphId))
    )) throw createHttpError(503, 'A graph in the captured revision is unavailable.');
  }
  const entryGraphIds = publicationEntryGraphs(root, options.uiGraphIds);
  const entryGraphId = entryGraphIds[0] ?? ('__ui_only__' as GraphId);
  const references = await walkPublicationGraphs({
    rootArtifactId,
    entryGraphIds,
    signal,
    project: (artifactId) => projects.get(artifactId)!,
    reference: (sourceArtifactId, projectId) =>
      select(projectId, 'project-reference', undefined, projects.get(sourceArtifactId)!.metadata.id),
    target: async (sourceArtifactId, projectId, selector) => {
      const ownerId = projects.get(sourceArtifactId)!.metadata.id;
      const callerPointer = await pointerFor(ownerId),
        targetPointer = await pointerFor(projectId);
      if (!options.captured) {
        assertScope(callerPointer, targetPointer);
        scopes.set(JSON.stringify([ownerId, projectId]), { callerId: ownerId, targetId: projectId });
      }
      return select(projectId, selector, undefined, ownerId);
    },
  });
  const manifest: EndpointReleaseManifest = {
    version: 1,
    rootArtifactId,
    entryGraphId,
    projects: [...display.values()],
    references,
  };
  const json = JSON.stringify(manifest);
  if (Buffer.byteLength(json) > 4 * 1024 * 1024 || /\\u0000/i.test(json))
    throw badRequest('The endpoint revision metadata is too large or contains unsupported text.');
  return {
    releaseId: randomUUID(),
    manifest,
    pins,
    selections: [...selections.values()],
    scopes: [...scopes.values()],
  };
}

export async function validatePreparedEndpointReleases(
  client: Parameters<typeof lockBundleTopology>[0],
  releases: PreparedEndpointRelease[],
) {
  if (!releases.length) return;
  await lockBundleTopology(client);
  const projectIds = [
    ...new Set(
      releases.flatMap((release) => [
        ...release.selections.map((selection) => selection.projectId),
        ...release.manifest.projects.map((project) => project.projectId),
      ]),
    ),
  ];
  const current = await readDependencyPointers(client, projectIds, true);
  for (const release of releases) {
    for (const snapshot of release.manifest.projects) {
      const pointer = current.get(snapshot.projectId);
      if (!pointer || pointer.relative_path !== snapshot.relativePath || pointer.name !== snapshot.name)
        throw conflict('A project moved or was renamed while preparing publication. Review it again.');
      if ((pointer.bundle_relative_path ?? undefined) !== snapshot.bundleRelativePath)
        throw conflict('Bundle membership changed while preparing publication. Review it again.');
    }
    for (const { projectId, selector, revisionId } of release.selections) {
      if (selectDependencyRevision(current.get(projectId), selector) !== revisionId)
        throw conflict('A referenced revision changed while preparing publication. Review it again.');
    }
    for (const { callerId, targetId } of release.scopes) {
      assertScope(current.get(callerId)!, current.get(targetId)!);
    }
  }
}

export function hashPreparedEndpointReleases(releases: PreparedEndpointRelease[], missingRollback: boolean) {
  return createHash('sha256')
    .update(
      JSON.stringify({
        manifests: releases.map((release) => release.manifest),
        missingRollback,
      }),
    )
    .digest('hex');
}

export async function storeEndpointRelease(
  client: ManagedWorkflowDbClient,
  owner: string,
  release: PreparedEndpointRelease,
) {
  await client.query('INSERT INTO workflow_endpoint_releases (release_id, workflow_id, manifest) VALUES ($1,$2,$3)', [
    release.releaseId,
    owner,
    JSON.stringify(release.manifest),
  ]);
  await client.query(
    `
    INSERT INTO workflow_endpoint_release_projects (release_id, revision_id, project_blob_key, dataset_blob_key)
    SELECT $1, revision_id, project_blob_key, dataset_blob_key
    FROM jsonb_to_recordset($2::jsonb) AS pin(revision_id text, project_blob_key text, dataset_blob_key text)
  `,
    [release.releaseId, JSON.stringify([...release.pins.values()])],
  );
}
