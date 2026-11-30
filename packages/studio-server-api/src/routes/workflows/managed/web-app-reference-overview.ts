import type {
  WorkflowReferenceOverview,
  WorkflowReleaseDependencyStatus,
} from '@valerypopoff/rivet-studio-server-shared/workflow-types.js';
import { PROJECT_REFERENCE_SUMMARY_VERSION } from '../project-reference-summary.js';
import type { ManagedWorkflowDbClient } from './db.js';
import { readDependencyPointers, selectDependencyRevision } from './endpoint-release-selection.js';
import { isSubgraphReferenceInScope } from './subgraph-access.js';

const MAX_APPS = 1_000;
const MAX_REVISIONS = 4_000;
const MAX_DEPENDENCIES = 12_000;
const MAX_METADATA_BYTES = 12 * 1024 * 1024;
const MAX_TRAVERSAL_EDGES = 60_000;
type Revision = { workflow_id: string; revision_id: string; summary: unknown; omitted: boolean };
export type LegacyEndpointReferenceRoot = { projectId: string; revisionId: string };

export const LIVE_PUBLICATION_REFERENCE_REVISIONS_SQL = `
  WITH RECURSIVE roots AS (
    (SELECT workflow_id, revision_id FROM workflow_web_apps ORDER BY workflow_id, ui_graph_id LIMIT ${MAX_APPS})
    UNION
    SELECT * FROM unnest($2::text[], $3::text[]) AS legacy(workflow_id, revision_id)
  ), reachable AS (
    SELECT DISTINCT workflow_id, revision_id FROM roots
    UNION
    SELECT target.workflow_id, selected.revision_id
    FROM reachable source
    JOIN workflows caller ON caller.workflow_id=source.workflow_id
    JOIN workflow_revisions r ON r.workflow_id=source.workflow_id AND r.revision_id=source.revision_id
    CROSS JOIN LATERAL jsonb_array_elements(CASE
      WHEN r.reference_summary->>'state'='complete' AND r.reference_summary->>'projectId'=source.workflow_id
        AND r.reference_summary->'version'=to_jsonb($1::integer)
        AND jsonb_typeof(r.reference_summary->'projectTargets')='array'
      THEN r.reference_summary->'projectTargets' ELSE '[]'::jsonb END) edge
    JOIN workflows target ON target.workflow_id=edge->>'projectId'
    LEFT JOIN LATERAL (
      SELECT bundle_id FROM workflow_folders f WHERE f.bundle_id IS NOT NULL AND
        (f.relative_path=caller.folder_relative_path OR left(caller.folder_relative_path,length(f.relative_path)+1)=f.relative_path||'/')
      LIMIT 1
    ) caller_bundle ON true
    LEFT JOIN LATERAL (
      SELECT bundle_id FROM workflow_folders f WHERE f.bundle_id IS NOT NULL AND
        (f.relative_path=target.folder_relative_path OR left(target.folder_relative_path,length(f.relative_path)+1)=f.relative_path||'/')
      LIMIT 1
    ) target_bundle ON true
    CROSS JOIN LATERAL (SELECT CASE edge->>'version'
      WHEN 'latest' THEN target.current_draft_revision_id
      WHEN 'published' THEN target.published_revision_id
      WHEN 'project-reference' THEN coalesce(target.published_revision_id,target.current_draft_revision_id)
    END AS revision_id) selected
    WHERE selected.revision_id IS NOT NULL
      AND (edge->>'version'='project-reference' OR target_bundle.bundle_id IS NULL OR target_bundle.bundle_id=caller_bundle.bundle_id)
  ), active AS MATERIALIZED (
    SELECT * FROM reachable LIMIT ${MAX_REVISIONS + 1}
  ), budgeted AS (
    SELECT a.*, r.reference_summary,
      sum(coalesce(octet_length(r.reference_summary::text), 0)) OVER (ORDER BY a.workflow_id, a.revision_id) AS bytes
    FROM active a LEFT JOIN workflow_revisions r ON r.revision_id = a.revision_id AND r.workflow_id = a.workflow_id
  )
  SELECT workflow_id, revision_id,
    CASE WHEN bytes <= ${MAX_METADATA_BYTES} THEN reference_summary END AS summary,
    bytes > ${MAX_METADATA_BYTES} AS omitted FROM budgeted ORDER BY workflow_id, revision_id
`;

/** Web apps and uncaptured endpoints retain their root revision and resolve references live. */
export async function readLivePublicationReferenceOverview(
  client: ManagedWorkflowDbClient,
  legacyEndpoints: readonly LegacyEndpointReferenceRoot[] = [],
) {
  const apps = await client.query<{ workflow_id: string; ui_graph_id: string; revision_id: string }>(`
    SELECT workflow_id, ui_graph_id, revision_id FROM workflow_web_apps
    ORDER BY workflow_id, ui_graph_id LIMIT ${MAX_APPS + 1}
  `);
  const webApps: NonNullable<WorkflowReferenceOverview['webApps']> = [];
  const endpoints: WorkflowReferenceOverview['endpoints'] = [];
  if (!apps.rows.length && !legacyEndpoints.length)
    return { webApps, endpoints, complete: true, publicationsComplete: true };
  const endpointRoots = legacyEndpoints.slice(0, MAX_APPS);
  // Read only revisions reachable from active publications. UNION deduplicates
  // cycles; unrelated drafts and archived history never enter the metadata budget.
  const result = await client.query<Revision>(LIVE_PUBLICATION_REFERENCE_REVISIONS_SQL, [
    PROJECT_REFERENCE_SUMMARY_VERSION,
    endpointRoots.map((root) => root.projectId),
    endpointRoots.map((root) => root.revisionId),
  ]);
  const admitted = result.rows.slice(0, MAX_REVISIONS);
  const revisions = new Map(admitted.map((row) => [row.revision_id, row]));
  const projectIds = new Set(admitted.map((row) => row.workflow_id));
  for (const row of revisions.values()) {
    const targets = (row.summary as { projectTargets?: unknown } | null)?.projectTargets;
    if (!Array.isArray(targets)) continue;
    for (const target of targets as Array<{ projectId?: unknown } | null>) {
      if (typeof target?.projectId === 'string' && projectIds.size <= MAX_DEPENDENCIES)
        projectIds.add(target.projectId);
    }
  }
  const pointers = await readDependencyPointers(client, [...projectIds].slice(0, MAX_DEPENDENCIES));
  const inventoryComplete =
    result.rows.length <= MAX_REVISIONS &&
    !result.rows.some((row) => row.omitted) &&
    projectIds.size <= MAX_DEPENDENCIES;
  let complete = apps.rows.length <= MAX_APPS && legacyEndpoints.length <= MAX_APPS && inventoryComplete;
  let dependenciesReturned = 0;
  let edgesChecked = 0;
  const publications: Array<{ workflow_id: string; revision_id: string; ui_graph_id?: string }> = [
    ...apps.rows.slice(0, MAX_APPS),
    ...endpointRoots.map((root) => ({ workflow_id: root.projectId, revision_id: root.revisionId })),
  ];
  for (const publication of publications) {
    const pending = [{ projectId: publication.workflow_id, revisionId: publication.revision_id }];
    const visited = new Set<string>();
    const dependencies = new Map<string, WorkflowReleaseDependencyStatus>();
    let covered = true;
    while (pending.length) {
      const node = pending.pop()!;
      if (visited.has(node.revisionId)) continue;
      visited.add(node.revisionId);
      const revision = revisions.get(node.revisionId);
      const summary = revision?.summary as {
        version?: unknown;
        state?: unknown;
        projectId?: unknown;
        projectTargets?: unknown;
      } | null;
      if (
        revision?.workflow_id !== node.projectId ||
        !summary ||
        summary.version !== PROJECT_REFERENCE_SUMMARY_VERSION ||
        summary.state !== 'complete' ||
        summary.projectId !== node.projectId ||
        !Array.isArray(summary.projectTargets)
      ) {
        covered = false;
        continue;
      }
      for (const value of summary.projectTargets as unknown[]) {
        if (++edgesChecked > MAX_TRAVERSAL_EDGES) break;
        const target = value as { projectId?: unknown; version?: unknown } | null;
        const selector = target?.version;
        if (
          !target ||
          typeof target.projectId !== 'string' ||
          !target.projectId ||
          (selector !== 'latest' && selector !== 'published' && selector !== 'project-reference')
        ) {
          covered = false;
          continue;
        }
        const pointer = pointers.get(target.projectId);
        const selected = selectDependencyRevision(pointer, selector);
        if (!inventoryComplete && (!pointer || (selected && !revisions.has(selected)))) {
          covered = false;
          continue;
        }
        const inScope =
          selector === 'project-reference' ||
          isSubgraphReferenceInScope(pointers.get(node.projectId)?.bundle_id, pointer?.bundle_id);
        const unavailable = !selected || !inScope || revisions.get(selected)?.workflow_id !== target.projectId;
        if (target.projectId !== publication.workflow_id) {
          const existing = dependencies.get(target.projectId);
          dependencies.set(target.projectId, {
            projectId: target.projectId,
            name: pointer?.name ?? target.projectId,
            relativePath: pointer?.relative_path ?? null,
            changed: !!existing?.changed || unavailable,
            unavailable: !!existing?.unavailable || unavailable,
          });
        }
        if (selected && !unavailable && !visited.has(selected))
          pending.push({ projectId: target.projectId, revisionId: selected });
      }
      if (dependenciesReturned + dependencies.size > MAX_DEPENDENCIES || edgesChecked > MAX_TRAVERSAL_EDGES) break;
    }
    if (dependenciesReturned + dependencies.size > MAX_DEPENDENCIES || edgesChecked > MAX_TRAVERSAL_EDGES) {
      complete = false;
      break;
    }
    dependenciesReturned += dependencies.size;
    const entry: WorkflowReferenceOverview['endpoints'][number] = {
      projectId: publication.workflow_id,
      rootRevisionId: publication.revision_id,
      coverage: covered ? 'complete' : 'project-only',
      dependencies: [...dependencies.values()],
    };
    if (publication.ui_graph_id !== undefined) webApps.push({ ...entry, uiGraphId: publication.ui_graph_id });
    else endpoints.push(entry);
    if (!covered) complete = false;
  }
  const publicationsComplete =
    apps.rows.length <= MAX_APPS &&
    legacyEndpoints.length <= MAX_APPS &&
    webApps.length + endpoints.length === publications.length;
  return { webApps, endpoints, complete, publicationsComplete };
}
