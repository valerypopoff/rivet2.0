import type { PoolClient } from 'pg';
import type { WorkflowSavedProjectReferences } from '@valerypopoff/rivet-studio-server-shared/workflow-types.js';
import { PROJECT_REFERENCE_SUMMARY_VERSION } from '../project-reference-summary.js';

/** Advisory control-plane metadata only; never loads project bodies or runs graphs. */
export async function readSavedProjectReferenceOverview(
  client: Pick<PoolClient, 'query'>,
): Promise<WorkflowSavedProjectReferences[]> {
  const result = await client.query<WorkflowSavedProjectReferences>(
    `WITH candidates AS (
      SELECT w.workflow_id, w.current_draft_revision_id, r.reference_summary AS summary,
        sum(coalesce(octet_length(r.reference_summary::text),0)) OVER (
          ORDER BY w.workflow_id ROWS UNBOUNDED PRECEDING
        ) AS bytes
      FROM (SELECT workflow_id,current_draft_revision_id FROM workflows ORDER BY workflow_id LIMIT 1000) w
      LEFT JOIN workflow_revisions r
        ON r.workflow_id=w.workflow_id AND r.revision_id=w.current_draft_revision_id
      ORDER BY w.workflow_id
    ), sources AS (
      SELECT *, coalesce(bytes<=12582912 AND summary->>'state'='complete'
        AND summary->>'projectId'=workflow_id AND summary->'version'=to_jsonb($1::integer)
        AND jsonb_typeof(summary->'projectTargets')='array',FALSE) AS covered
      FROM candidates
    )
    SELECT s.workflow_id AS "projectId", s.current_draft_revision_id AS "revisionId", s.covered AS complete,
      coalesce(jsonb_agg(jsonb_build_object(
        'projectId', edge.id, 'name',coalesce(target.name,edge.id),'relativePath',target.relative_path
      ) ORDER BY coalesce(target.name,edge.id),edge.id) FILTER(WHERE edge.id IS NOT NULL),'[]'::jsonb) AS projects
    FROM sources s
    LEFT JOIN LATERAL (
      SELECT DISTINCT value->>'projectId' AS id FROM jsonb_array_elements(
        CASE WHEN s.covered THEN s.summary->'projectTargets' ELSE '[]'::jsonb END
      ) WHERE value->>'projectId' IS NOT NULL AND value->>'projectId'<>s.workflow_id
    ) edge ON TRUE
    LEFT JOIN workflows target ON target.workflow_id=edge.id
    GROUP BY s.workflow_id,s.current_draft_revision_id,s.covered
    ORDER BY s.workflow_id`,
    [PROJECT_REFERENCE_SUMMARY_VERSION],
  );
  return result.rows;
}
