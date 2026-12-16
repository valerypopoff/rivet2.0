/**
 * A project browse scope includes its own recordings and called-project replays
 * sharing a retained root execution key. Child rows are not root anchors: a
 * project called by A must not accidentally pull in A's sibling calls.
 * This is metadata-only and does not change replay ownership or retention.
 */
export type RecordingRunScope =
  | 'all'
  | 'roots'
  | 'children'
  | 'families'
  | 'family-children'
  | 'project-family-children';

/** Mirrors primary-owned child discovery, independently of page/status/input filters. */
export function recordingHasSubRunsSql(pageTable: 'recording_page' | 'recording_matches'): string {
  const key = `${pageTable}.correlation_id`;
  // Aggregate only keys for the current page, independently of status and input filters.
  const candidateKeys = `WHERE member.correlation_id IN (
    SELECT ${key} FROM ${pageTable}
    WHERE COALESCE(${pageTable}.execution_surface, '') <> 'subgraph_project'
      AND TRIM(COALESCE(${key}, '')) <> '')`;
  return `(CASE WHEN COALESCE(${pageTable}.execution_surface, '') <> 'subgraph_project'
    AND TRIM(COALESCE(${key}, '')) <> ''
    THEN ${key} IN (SELECT member.correlation_id FROM workflow_recordings AS member
      ${candidateKeys}
      GROUP BY member.correlation_id
      HAVING SUM(CASE WHEN COALESCE(member.execution_surface, '') <> 'subgraph_project' THEN 1 ELSE 0 END) = 1
        AND SUM(CASE WHEN member.execution_surface = 'subgraph_project' THEN 1 ELSE 0 END) > 0)
    ELSE FALSE END)`;
}

export function recordingWorkflowScopeClause(
  workflowId: string,
  includeSubgraphRuns: boolean,
  parameterIndex = 1,
  runScope: RecordingRunScope = 'all',
  statusFilter: 'all' | 'failed' = 'all',
): string {
  const parameter = `$${parameterIndex}`;
  if (runScope === 'family-children' || runScope === 'project-family-children') {
    // A context group has no unambiguous primary in the current results. Its
    // representative is a real child, never a fabricated root. Project-scoped
    // context includes sibling calls only if that project also owns a caller
    // under this key, matching the ordinary project browse scope below.
    return `(execution_surface = 'subgraph_project' AND TRIM(COALESCE(correlation_id, '')) <> ''
      AND correlation_id IN (SELECT anchor.correlation_id FROM workflow_recordings AS anchor
        WHERE anchor.recording_id = ${parameter} AND anchor.execution_surface = 'subgraph_project')
      ${
        runScope === 'project-family-children'
          ? `AND (workflow_id IN (SELECT anchor.workflow_id FROM workflow_recordings AS anchor WHERE anchor.recording_id = ${parameter})
        OR EXISTS (SELECT 1 FROM workflow_recordings AS anchor JOIN workflow_recordings AS caller
          ON caller.workflow_id = anchor.workflow_id
          AND COALESCE(caller.execution_surface, '') <> 'subgraph_project'
          AND caller.correlation_id = anchor.correlation_id
          WHERE anchor.recording_id = ${parameter}))`
          : ''
      })`;
  }
  if (runScope === 'children') {
    // In this scope the bound ID identifies a retained primary recording,
    // not a workflow. No payload reads or input/status filters are involved.
    return `(execution_surface = 'subgraph_project' AND correlation_id <> ''
      AND correlation_id IN (
        SELECT root.correlation_id FROM workflow_recordings AS root
        WHERE root.recording_id = ${parameter}
          AND COALESCE(root.execution_surface, '') <> 'subgraph_project'
          AND (SELECT COUNT(*) FROM workflow_recordings AS primary_run
            WHERE COALESCE(primary_run.execution_surface, '') <> 'subgraph_project'
              AND primary_run.correlation_id = root.correlation_id) = 1
      ))`;
  }
  if (runScope === 'families') {
    const scope = recordingWorkflowScopeClause(workflowId, includeSubgraphRuns, parameterIndex);
    const primary = `CASE WHEN COALESCE(execution_surface, '') <> 'subgraph_project' THEN 1 ELSE 0 END`;
    // Paginate one anchor per visible family. Unique primaries own their group;
    // ambiguous primaries stay independent and their children get a context
    // group. Legacy/unlinked rows remain independent. Only metadata is queried.
    return `recording_id IN (SELECT family_id FROM (
      SELECT family_id, ROW_NUMBER() OVER (
        PARTITION BY CASE WHEN TRIM(COALESCE(family_key, '')) = '' OR (is_primary = 1 AND primary_count <> 1)
          THEN 'run:' || family_id ELSE 'correlation:' || family_key END
        ORDER BY is_primary DESC, family_created DESC, family_id DESC
      ) AS family_position FROM (
        SELECT recording_id AS family_id, created_at AS family_created, correlation_id AS family_key,
          ${primary} AS is_primary,
          SUM(${primary}) OVER (PARTITION BY correlation_id) AS primary_count,
          CASE WHEN ${scope}${statusFilter === 'failed' ? ` AND status IN ('failed', 'suspicious')` : ''}
            THEN 1 ELSE 0 END AS family_eligible
        FROM workflow_recordings
      ) AS family_candidates WHERE family_eligible = 1
    ) AS family_anchors WHERE family_position = 1)`;
  }
  const scope = workflowId ? `workflow_id = ${parameter}` : `${parameter}::text IS NOT NULL`;
  if (runScope === 'roots') return `(${scope} AND COALESCE(execution_surface, '') <> 'subgraph_project')`;
  if (!workflowId || !includeSubgraphRuns) return scope;
  return `(workflow_id = ${parameter} OR (
    execution_surface = 'subgraph_project'
    AND correlation_id <> ''
    AND correlation_id IN (
      SELECT root.correlation_id FROM workflow_recordings AS root
      WHERE root.workflow_id = ${parameter}
        AND COALESCE(root.execution_surface, '') <> 'subgraph_project'
        AND root.correlation_id <> ''
    )
  ))`;
}
