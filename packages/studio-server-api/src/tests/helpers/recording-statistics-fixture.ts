import assert from 'node:assert/strict';
import type { Pool } from 'pg';
import {
  recordingStatisticsCatalogSql,
  recordingStatisticsRowsSql,
  statisticsSqlRow,
  type RecordingStatisticsSqlRow,
} from '../../routes/workflows/recording-statistics-sql.js';
import {
  buildWorkflowRunStatistics,
  buildWorkflowRunStatisticsCatalog,
  type WorkflowRecordingStatisticsRow,
} from '../../routes/workflows/recording-statistics.js';
import type { WorkflowRunStatisticsTarget } from '@valerypopoff/rivet-studio-server-shared/workflow-recording-types.js';
import { releaseEchoId, releaseEchoPath } from '../../routes/workflows/endpoint-names.js';

// Detect a legacy web-app path after trimming, but preserve its exact historical action key.
const legacyRoute = '\u00a0/apps/renamed';

const statisticsFixture = Array.from({ length: 240 }, (_, index) => {
  const identity = [
    undefined,
    { surface: 'workflow_endpoint' },
    { surface: 'web_app_action', uiGraphId: 'ui', componentId: 'button' },
    { surface: 'web_app_action', uiGraphId: '', componentId: 'button' },
    { surface: 'editor_local' },
    { surface: 'subgraph_project' },
    { surface: 'scheduled' },
    undefined,
  ][index % 8] as WorkflowRecordingStatisticsRow['executionIdentity'];
  return {
    recordingId: `recording-${String(index).padStart(3, '0')}`,
    workflowId: index % 3 ? 'workflow-a' : 'workflow-b',
    sourceProjectName: `Project ${index}`,
    sourceProjectRelativePath: `Folder ${Math.floor(index / 120)}/Project ${index}.rivet-project`,
    createdAt: new Date(Date.UTC(2026, 7, 4, Math.floor(index / 12))).toISOString(),
    runKind: index % 31 === 0 ? 'editor' : index % 2 ? 'latest' : 'published',
    status: (['succeeded', 'failed', 'suspicious'] as const)[index % 3]!,
    durationMs: index * 13,
    cost:
      index % 3 === 0
        ? { status: 'complete' as const, knownCostUsd: index / 1000 }
        : index % 3 === 1
          ? { status: 'partial' as const, knownCostUsd: index / 2000 }
          : undefined,
    endpointNameAtExecution:
      index % 8 === 7 || identity?.surface === 'web_app_action'
        ? legacyRoute
        : ['\tEndpoint\r\n', 'ENDPOINT', 'endpoint', 'other', ''][index % 5]!,
    executionIdentity: identity && {
      ...identity,
      ...(index < 120 && identity.surface === 'web_app_action'
        ? { uiGraphName: `UI ${index}`, componentType: 'button' as const, componentLabel: `Button ${index}` }
        : {}),
    },
  } satisfies WorkflowRecordingStatisticsRow & { recordingId: string };
});

// Exercise a reserved system route and a public endpoint with the same recorded label.
for (const workflowId of [releaseEchoId, 'customer']) {
  statisticsFixture.push({
    ...statisticsFixture[1]!,
    recordingId: workflowId,
    workflowId,
    endpointNameAtExecution: releaseEchoId,
    createdAt: '2026-08-04T12:00:00.000Z',
    runKind: 'published',
  });
}

export async function verifyStatisticsQueries(pool: Pool) {
  await pool.query(
    `INSERT INTO workflow_recordings (
       recording_id, workflow_id, source_project_name, source_project_relative_path, created_at, run_kind, status,
       duration_ms, endpoint_name_at_execution, execution_surface, ui_graph_id_at_execution, component_id_at_execution,
       ui_graph_name_at_execution, component_type_at_execution, component_label_at_execution, cost_json,
       recording_blob_key, replay_project_blob_key
     )
     SELECT r->>'recordingId', r->>'workflowId', r->>'sourceProjectName', r->>'sourceProjectRelativePath',
       (r->>'createdAt')::timestamptz, r->>'runKind', r->>'status', (r->>'durationMs')::int,
       r->>'endpointNameAtExecution', r#>>'{executionIdentity,surface}', r#>>'{executionIdentity,uiGraphId}',
       r#>>'{executionIdentity,componentId}', r#>>'{executionIdentity,uiGraphName}',
       r#>>'{executionIdentity,componentType}', r#>>'{executionIdentity,componentLabel}', r->>'cost',
       r->>'recordingId', r->>'recordingId'
     FROM jsonb_array_elements($1::jsonb) r`,
    [JSON.stringify(statisticsFixture)],
  );
  const read = async ({ sql, values }: { sql: string; values: string[] }) =>
    (await pool.query<RecordingStatisticsSqlRow>(sql, values)).rows;

  // Ascending timestamp/ID defines the latest row and fallback label semantics.
  const baseline = [...statisticsFixture].sort(
    (a, b) => a.createdAt.localeCompare(b.createdAt) || a.recordingId.localeCompare(b.recordingId),
  );
  for (const view of ['endpoint', 'project', 'web_app'] as const) {
    const rows = await read(recordingStatisticsCatalogSql(view));
    const expected = buildWorkflowRunStatisticsCatalog(baseline, view);
    assert.equal(rows.length, expected.targets.length, 'SQL returns one row per target, not one row per run');
    assert.deepEqual(buildWorkflowRunStatisticsCatalog(rows.map(statisticsSqlRow), view), expected);
  }
  const targets: WorkflowRunStatisticsTarget[] = [
    { surface: 'endpoint', endpointName: releaseEchoPath },
    { surface: 'endpoint', endpointName: releaseEchoId },
    { surface: 'endpoint', endpointName: 'EndPoint' },
    { surface: 'endpoint', endpointName: 'other' },
    { surface: 'endpoint', endpointName: 'missing' },
    { surface: 'endpoint', workflowId: 'workflow-a' },
    { surface: 'endpoint', workflowId: 'workflow-b' },
    { surface: 'web_app', workflowId: 'workflow-a', uiGraphId: 'ui', componentId: 'button' },
    { surface: 'web_app', workflowId: 'workflow-b', legacyEndpointName: legacyRoute },
    { surface: 'endpoint', workflowId: 'missing' },
  ];
  for (const target of targets) {
    for (const runKind of ['both', 'published', 'latest'] as const) {
      const query = {
        target,
        period: { from: '2026-08-04T04:00:00.000Z', to: '2026-08-04T16:00:00.000Z' },
        runKind,
        includeFailed: false,
        includeWarnings: true,
        aggregation: 'day' as const,
        costAggregation: 'week' as const,
      };
      const sqlRows = await read(recordingStatisticsRowsSql(query));
      assert.deepEqual(
        buildWorkflowRunStatistics(sqlRows.map(statisticsSqlRow), query, { includeCost: true }),
        buildWorkflowRunStatistics(baseline, query, { includeCost: true }),
      );
      for (const row of sqlRows) {
        if (target.surface === 'endpoint' && target.endpointName !== undefined) {
          if (target.endpointName === releaseEchoPath) assert.equal(row.workflow_id, releaseEchoId);
          else if (target.endpointName === releaseEchoId) assert.equal(row.workflow_id, 'customer');
          else assert.equal(row.endpoint_name_at_execution.trim().toLowerCase(), target.endpointName.toLowerCase());
          assert.ok(row.execution_surface === null || row.execution_surface === 'workflow_endpoint');
          assert.notEqual(row.run_kind, 'editor');
        } else assert.equal(row.workflow_id, target.workflowId);
        assert.ok(new Date(row.created_at).toISOString() >= query.period.from);
        assert.ok(new Date(row.created_at).toISOString() < query.period.to);
        assert.ok(runKind === 'both' || row.run_kind === runKind);
        assert.equal('recording_blob_key' in row, false);
        assert.equal('metadata_json' in row, false);
      }
    }
  }
}
