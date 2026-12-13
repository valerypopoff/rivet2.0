import { randomUUID } from 'node:crypto';
import type { WorkflowReferenceRecoveryScope } from '@valerypopoff/rivet-studio-server-shared/workflow-types.js';
import { LIVE_PUBLICATION_REFERENCE_REVISIONS_SQL } from './web-app-reference-overview.js';
import { ACTIVE_REFERENCE_REVISIONS_SQL } from './reference-index.js';
import { REFERENCE_RECOVERY_LIMITS as limits } from '../reference-recovery-limits.js';
import { PROJECT_REFERENCE_SUMMARY_VERSION as summaryVersion } from '../project-reference-summary.js';

export type RecoveryQuery = <T extends Record<string, any>>(sql: string, values?: unknown[]) => Promise<T[]>;
export type RecoveryCandidate = {
  project_id: string;
  revision_id: string;
  blob_key: string;
  previous: string | null;
  omitted: boolean;
  future: boolean;
};

/** Settings and the installation lock live only for this pass's dedicated connection. */
export async function tryAcquireRecoverySession(query: RecoveryQuery) {
  // Even a one-row live frontier can trigger PostgreSQL JIT. Recompiling the
  // recursive traversal each round can consume the entire statement budget.
  const [lock] = await query<{ acquired: boolean }>(
    "SELECT pg_try_advisory_lock(8071,24028) AS acquired, set_config('jit', 'off', false) AS jit",
  );
  return lock?.acquired === true;
}

/** Catalog problems need no artifact download and never imply captured data is missing. */
export async function readRecoveryCatalogIssues(query: RecoveryQuery, scope: WorkflowReferenceRecoveryScope) {
  if (scope.kind === 'contributes') {
    return query<{ project_id: string; revision_id: string; target_id: null; code: 'release-unavailable' }>(`
      SELECT w.workflow_id AS project_id,w.published_revision_id AS revision_id,NULL::text AS target_id,
        'release-unavailable'::text AS code FROM workflows w
      JOIN workflow_published_versions v ON v.workflow_id=w.workflow_id AND v.version_id=w.published_version_id
        AND v.revision_id=w.published_revision_id AND v.release_id IS NOT NULL
      LEFT JOIN workflow_endpoint_releases rel ON rel.release_id=v.release_id AND rel.workflow_id=w.workflow_id
      WHERE rel.manifest IS NULL ORDER BY w.workflow_id LIMIT 20`);
  }
  return query<{ project_id: string; revision_id: string; target_id: string; code: 'missing-target-project' }>(
    `
    WITH sources AS (SELECT w.workflow_id,w.current_draft_revision_id FROM workflows w
      WHERE $1::text IS NULL OR w.workflow_id=$1 ORDER BY w.workflow_id LIMIT 1000)
    SELECT s.workflow_id AS project_id,s.current_draft_revision_id AS revision_id,edge->>'projectId' AS target_id,
      'missing-target-project'::text AS code
    FROM sources s JOIN workflow_revisions r ON r.workflow_id=s.workflow_id AND r.revision_id=s.current_draft_revision_id
    CROSS JOIN LATERAL (SELECT value AS edge FROM jsonb_array_elements(CASE
      WHEN ${covered('r.reference_summary', 's.workflow_id')} THEN r.reference_summary->'projectTargets' ELSE '[]'::jsonb END) LIMIT 2000) e
    LEFT JOIN workflows target ON target.workflow_id=edge->>'projectId'
    WHERE target.workflow_id IS NULL AND jsonb_typeof(edge->'projectId')='string'
    ORDER BY s.workflow_id,edge->>'projectId' LIMIT 200`,
    [scope.kind === 'references' ? scope.projectId : null],
  );
}
const covered = (summary: string, id: string) => `coalesce(${summary}->'version'=to_jsonb(${summaryVersion}::integer)
  AND ${summary}->>'state'='complete' AND ${summary}->>'projectId'=${id}
  AND jsonb_typeof(${summary}->'projectTargets')='array',false)`;

/** Binding-only fingerprint; our own summary repairs do not invalidate the view. */
export async function readRecoveryBindings(query: RecoveryQuery, scope: WorkflowReferenceRecoveryScope) {
  const [row] = await query<{ fingerprint: string; selected: string | null }>(
    `
    WITH catalog AS (SELECT workflow_id,current_draft_revision_id,published_revision_id,published_version_id,
      folder_relative_path FROM workflows ORDER BY workflow_id LIMIT 4001),
    apps AS (SELECT workflow_id,ui_graph_id,revision_id FROM workflow_web_apps ORDER BY workflow_id,ui_graph_id LIMIT 1001),
    folders AS (SELECT relative_path,bundle_id FROM workflow_folders WHERE bundle_id IS NOT NULL ORDER BY relative_path LIMIT 1001)
    SELECT md5(jsonb_build_array((SELECT jsonb_agg(catalog ORDER BY workflow_id) FROM catalog),
      (SELECT jsonb_agg(apps ORDER BY workflow_id,ui_graph_id) FROM apps),
      (SELECT jsonb_agg(folders ORDER BY relative_path) FROM folders))::text) AS fingerprint,
      ${
        scope.kind === 'bundle'
          ? '(SELECT bundle_id::text FROM workflow_folders WHERE bundle_id=$1::uuid)'
          : '(SELECT current_draft_revision_id FROM workflows WHERE workflow_id=$1)'
      } AS selected`,
    [scope.kind === 'bundle' ? scope.bundleId : scope.projectId],
  );
  if (!row?.selected || (scope.kind === 'references' && row.selected !== scope.revisionId)) return null;
  return row.fingerprint;
}

export async function discoverRecoveryCandidates(
  query: RecoveryQuery,
  scope: WorkflowReferenceRecoveryScope,
  attempted: string[],
  remainingBytes: number,
): Promise<RecoveryCandidate[]> {
  let inventory: string;
  let params: unknown[];
  if (scope.kind === 'contributes') {
    const legacy = await query<{ workflow_id: string; revision_id: string }>(`
      SELECT w.workflow_id,w.published_revision_id AS revision_id FROM workflows w
      LEFT JOIN workflow_published_versions v ON v.version_id=w.published_version_id AND v.workflow_id=w.workflow_id
        AND v.revision_id=w.published_revision_id
      WHERE w.published_revision_id IS NOT NULL AND v.release_id IS NULL
        AND (w.published_version_id IS NULL OR v.version_id IS NOT NULL)
      ORDER BY w.workflow_id LIMIT 1000`);
    inventory = `SELECT workflow_id,revision_id FROM (${LIVE_PUBLICATION_REFERENCE_REVISIONS_SQL}) live`;
    params = [summaryVersion, legacy.map((root) => root.workflow_id), legacy.map((root) => root.revision_id)];
  } else {
    inventory =
      scope.kind === 'references'
        ? 'SELECT workflow_id,current_draft_revision_id AS revision_id FROM workflows WHERE workflow_id=$2'
        : 'SELECT workflow_id,current_draft_revision_id AS revision_id FROM workflows ORDER BY workflow_id LIMIT 1000';
    params = [summaryVersion, scope.kind === 'references' ? scope.projectId : null, null];
  }
  // Limit JSON in SQL before it crosses the connection. The larger existing
  // live traversal remains authoritative; it is embedded, never reimplemented.
  const unusedParameterTypes =
    scope.kind === 'contributes' ? '' : 'parameters AS (SELECT $1::integer,$2::text,$3::text),';
  return query<RecoveryCandidate>(
    `WITH ${unusedParameterTypes} inventory AS (${inventory}), pending AS (
    SELECT i.workflow_id AS project_id,i.revision_id,r.project_blob_key AS blob_key,
      r.reference_summary::text AS previous,
      CASE WHEN jsonb_typeof(r.reference_summary->'version')='number'
        THEN (r.reference_summary->>'version')::numeric>${summaryVersion} ELSE false END AS future,
      CASE WHEN $4::uuid IS NOT NULL AND EXISTS (SELECT 1 FROM workflow_folders b JOIN workflows w
        ON w.workflow_id=i.workflow_id WHERE b.bundle_id=$4::uuid AND
        (w.folder_relative_path=b.relative_path OR left(w.folder_relative_path,length(b.relative_path)+1)=b.relative_path||'/')) THEN 0 ELSE 1 END AS priority
    FROM inventory i JOIN workflow_revisions r USING(workflow_id,revision_id)
    WHERE NOT ${covered('r.reference_summary', 'i.workflow_id')} AND NOT(i.revision_id=ANY($5::text[]))
    ORDER BY priority,i.workflow_id,i.revision_id LIMIT 21
  ), budgeted AS (SELECT *,sum(coalesce(octet_length(previous),0)+octet_length(project_id)+octet_length(revision_id)+octet_length(blob_key))
    OVER(ORDER BY priority,project_id,revision_id) AS bytes FROM pending)
  SELECT CASE WHEN bytes<=$6::int THEN project_id ELSE left(project_id,256) END AS project_id,
    CASE WHEN bytes<=$6::int THEN revision_id ELSE left(revision_id,256) END AS revision_id,
    CASE WHEN bytes<=$6::int THEN blob_key ELSE '' END AS blob_key,future,bytes>$6::int AS omitted,
    CASE WHEN bytes<=$6::int THEN previous END AS previous
  FROM budgeted ORDER BY priority,project_id,revision_id`,
    [...params, scope.kind === 'bundle' ? scope.bundleId : null, attempted, Math.max(0, remainingBytes - 21 * 1024)],
  );
}

/** One autocommitted update on the dedicated recovery connection. */
export async function updateWithCommitReceipt(query: RecoveryQuery, sql: string, values: unknown[]) {
  // RETURNING runs only for a changed row. The session setting rolls back
  // with the update and a different attempt cannot supply this receipt.
  const receipt = randomUUID();
  try {
    const rows = await query<{ receipt: string }>(
      `${sql} RETURNING set_config('rivet.reference_repair', $${values.length + 1}, false) AS receipt`,
      [...values, receipt],
    );
    return rows.length > 0;
  } catch (error) {
    // A pg read timeout leaves the server free to finish committing. A single
    // bounded read on the same session runs after it settles. Never replay it.
    if (!(error instanceof Error) || error.message !== 'Query read timeout' || 'code' in error) throw error;
    const [row] = await query<{ receipt: string | null }>(
      "SELECT current_setting('rivet.reference_repair', true) AS receipt",
    );
    if (row?.receipt !== receipt) throw error;
    return true;
  }
}

/** Preserve exact old JSONB and active-pointer CAS, independently of view freshness. */
export function repairRecoverySummary(query: RecoveryQuery, row: RecoveryCandidate, canonical: string) {
  return updateWithCommitReceipt(
    query,
    `WITH active AS (${ACTIVE_REFERENCE_REVISIONS_SQL}), replacement AS (
      SELECT CASE WHEN r.reference_summary->'version'=to_jsonb(${summaryVersion}::integer) AND r.reference_summary->>'state'='complete'
        AND r.reference_summary->>'projectId'=r.workflow_id AND jsonb_typeof(r.reference_summary->'graphCalls')='array'
        AND $1::jsonb->'graphCalls'='null'::jsonb
      THEN jsonb_set($1::jsonb,'{graphCalls}',r.reference_summary->'graphCalls') ELSE $1::jsonb END AS summary
      FROM workflow_revisions r WHERE r.revision_id=$2 AND r.workflow_id=$3
    )
    UPDATE workflow_revisions r SET reference_summary=replacement.summary FROM replacement
    WHERE r.revision_id=$2 AND r.workflow_id=$3 AND r.project_blob_key=$4
      AND r.reference_summary IS NOT DISTINCT FROM $5::jsonb
      AND r.reference_summary IS DISTINCT FROM replacement.summary
      AND NOT CASE WHEN jsonb_typeof(r.reference_summary->'version')='number'
        THEN (r.reference_summary->>'version')::numeric>${summaryVersion} ELSE false END
      AND octet_length(replacement.summary::text)<=${limits.summaryBytes}
      AND EXISTS(SELECT 1 FROM active a WHERE a.revision_id=r.revision_id AND a.workflow_id=r.workflow_id)`,
    [canonical, row.revision_id, row.project_id, row.blob_key, row.previous],
  );
}
