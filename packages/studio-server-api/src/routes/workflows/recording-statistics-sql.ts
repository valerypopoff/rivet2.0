import type {
  WorkflowRunStatisticsQuery,
  WorkflowRunStatisticsView,
  WorkflowRunStatisticsTarget,
  WorkflowRecordingExecutionIdentity,
} from '../../../../studio-server-shared/workflow-recording-types.js';
import type { WorkflowRecordingStatisticsRow } from './recording-statistics.js';
import {
  getRecordedEndpointKey,
  readWorkflowRunCost,
} from '../../../../studio-server-shared/workflow-recording-types.js';
import { releaseEchoId, releaseEchoPath } from './endpoint-names.js';

export type RecordingStatisticsSqlRow = {
  workflow_id: string;
  source_project_name: string;
  source_project_relative_path?: string | null;
  created_at: string | Date;
  recording_id: string;
  run_kind: WorkflowRecordingStatisticsRow['runKind'];
  status: WorkflowRecordingStatisticsRow['status'];
  duration_ms: number;
  endpoint_name_at_execution: string;
  execution_surface: WorkflowRecordingExecutionIdentity['surface'] | null;
  ui_graph_id_at_execution: string | null;
  component_id_at_execution: string | null;
  ui_graph_name_at_execution: string | null;
  component_type_at_execution: 'button' | 'chat' | null;
  component_label_at_execution: string | null;
  total_runs?: number | string;
  cost_json?: string | null;
};

/** A compact, common projection; artifact references and payloads never cross this boundary. */
function evidenceSource(): string {
  return `SELECT e.run_id AS recording_id,e.workflow_id,e.input_json->>'sourceProjectName' AS source_project_name,
    e.input_json->>'sourceProjectRelativePath' AS source_project_relative_path,
    e.created_at,e.input_json->>'runKind' AS run_kind,e.state AS status,
    COALESCE((e.outcome_json->>'durationMs')::double precision,-1) AS duration_ms,
    e.input_json->>'endpointName' AS endpoint_name_at_execution,
    e.input_json->'executionIdentity'->>'surface' AS execution_surface,
    e.input_json->'executionIdentity'->>'uiGraphId' AS ui_graph_id_at_execution,
    e.input_json->'executionIdentity'->>'componentId' AS component_id_at_execution,
    e.input_json->'executionIdentity'->>'uiGraphName' AS ui_graph_name_at_execution,
    e.input_json->'executionIdentity'->>'componentType' AS component_type_at_execution,
    e.input_json->'executionIdentity'->>'componentLabel' AS component_label_at_execution,
    (e.outcome_json->'cost')::text AS cost_json
    FROM workflow_run_evidence e WHERE e.availability NOT IN ('available','deleted')
    AND NOT EXISTS(SELECT 1 FROM workflow_recordings r WHERE r.recording_id=e.run_id)`;
}
function source(includeEvidence: boolean): string {
  return `SELECT recording_id, workflow_id, source_project_name, source_project_relative_path, created_at, run_kind,
    status, duration_ms, endpoint_name_at_execution, execution_surface,
    ui_graph_id_at_execution, component_id_at_execution, ui_graph_name_at_execution,
    component_type_at_execution, component_label_at_execution, cost_json
    FROM workflow_recordings${
      includeEvidence
        ? ` UNION ALL ${evidenceSource()}
      AND e.state IN ('succeeded','failed','suspicious') AND e.outcome_json->>'durationMs' IS NOT NULL`
        : ''
    }`;
}

// SQL's default TRIM removes only spaces. Match String.trim() on historical names.
const whitespace =
  ' \t\n\v\f\r\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff';
const stableAction =
  "execution_surface = 'web_app_action' AND COALESCE(ui_graph_id_at_execution, '') <> '' AND COALESCE(component_id_at_execution, '') <> ''";

const name = `BTRIM(endpoint_name_at_execution, '${whitespace}')`;
const endpoint = `(execution_surface = 'workflow_endpoint' OR (execution_surface IS NULL AND ${name} NOT LIKE '/%'))`;
// Only the system workflow uses its own ID as a placeholder for a two-segment route.
const endpointKey = `CASE WHEN workflow_id = $1 AND endpoint_name_at_execution = workflow_id
  THEN $2 ELSE LOWER(${name} COLLATE "C") END`;
const legacyAction = `((execution_surface IS NULL AND ${name} LIKE '/%')
  OR (execution_surface = 'web_app_action' AND NOT (${stableAction})))`;

function recordingStatisticsTargetSql(target: WorkflowRunStatisticsTarget) {
  if (target.surface === 'endpoint') {
    return target.endpointName === undefined
      ? { clause: `workflow_id = $1 AND ${endpoint}`, values: [target.workflowId] }
      : {
          clause: `${endpointKey} = $3 AND ${endpoint}`,
          values: [releaseEchoId, releaseEchoPath, getRecordedEndpointKey(target.endpointName)],
        };
  }
  if ('legacyEndpointName' in target)
    return {
      clause: `workflow_id = $1 AND ${legacyAction} AND endpoint_name_at_execution = $2`,
      values: [target.workflowId, target.legacyEndpointName],
    };
  return {
    clause: `workflow_id = $1 AND ${stableAction} AND ui_graph_id_at_execution = $2 AND component_id_at_execution = $3`,
    values: [target.workflowId, target.uiGraphId, target.componentId],
  };
}

/** Completed and incomplete attempts must use the same endpoint, version and time bounds. */
function statisticsFilter(query: WorkflowRunStatisticsQuery) {
  const { clause, values } = recordingStatisticsTargetSql(query.target);
  const bind = (value: string) => `$${values.push(value)}`;
  const filters = [
    "run_kind <> 'editor'",
    clause,
    `created_at >= ${bind(query.period.from)}::timestamptz`,
    `created_at < ${bind(query.period.to)}::timestamptz`,
  ];
  if (query.runKind !== 'both') filters.push(`run_kind = ${bind(query.runKind)}`);
  return { clause: filters.join(' AND '), values };
}

export function recordingStatisticsRowsSql(query: WorkflowRunStatisticsQuery, includeEvidence = false) {
  const { clause, values } = statisticsFilter(query);
  return {
    sql: `WITH source AS (${source(includeEvidence)}) SELECT * FROM source
       WHERE ${clause} ORDER BY created_at ASC, recording_id ASC`,
    values,
  };
}

export function recordingStatisticsIncompleteSql(query: WorkflowRunStatisticsQuery) {
  const { clause, values } = statisticsFilter(query);
  return {
    sql: `WITH source AS (${evidenceSource()}) SELECT COUNT(*)::int AS count FROM source
       WHERE ${clause} AND (status IN ('accepted','running','unknown') OR duration_ms < 0)`,
    values,
  };
}

/** One row per target. Only web apps need extra windows for the latest non-null action labels. */
export function recordingStatisticsCatalogSql(view: WorkflowRunStatisticsView, includeEvidence = false) {
  const webApp = view === 'web_app';
  const match = webApp ? `((${stableAction}) OR ${legacyAction})` : endpoint;
  const identity = webApp
    ? `workflow_id AS target_id,
        CASE WHEN ${stableAction} THEN ui_graph_id_at_execution END AS target_ui,
        CASE WHEN ${stableAction} THEN component_id_at_execution END AS target_component,
        CASE WHEN ${legacyAction} THEN endpoint_name_at_execution END AS target_legacy`
    : `${view === 'endpoint' ? endpointKey : 'workflow_id'} AS target_id`;
  const partition = webApp ? 'target_id, target_ui, target_component, target_legacy' : 'target_id';
  const latest = 'created_at DESC, recording_id DESC';
  const labels = ['ui_graph_name_at_execution', 'component_type_at_execution', 'component_label_at_execution'];
  const labelSelect = labels.map((field) =>
    webApp
      ? `FIRST_VALUE(${field}) OVER (PARTITION BY ${partition}
        ORDER BY CASE WHEN ${field} IS NULL THEN 1 ELSE 0 END, ${latest}) AS ${field}`
      : `NULL AS ${field}`,
  );
  return {
    sql: `WITH source AS (${source(includeEvidence)}), targets AS (
        SELECT *, ${identity} FROM source
        WHERE run_kind <> 'editor' AND ${match}
      ), ranked AS (
        SELECT recording_id, workflow_id, source_project_name, source_project_relative_path,
          created_at, run_kind, status, duration_ms, endpoint_name_at_execution,
          '${webApp ? 'web_app_action' : 'workflow_endpoint'}' AS execution_surface,
          ui_graph_id_at_execution, component_id_at_execution,
          COUNT(*) OVER (PARTITION BY ${partition}) AS total_runs,
          ROW_NUMBER() OVER (PARTITION BY ${partition} ORDER BY ${latest}) AS position,
          ${labelSelect.join(', ')}
        FROM targets ${view === 'endpoint' ? "WHERE target_id <> ''" : ''}
      ) SELECT * FROM ranked WHERE position = 1`,
    values: view === 'endpoint' ? [releaseEchoId, releaseEchoPath] : [],
  };
}

export function statisticsSqlRow(
  row: RecordingStatisticsSqlRow,
): WorkflowRecordingStatisticsRow & { totalRuns?: number } {
  if (!Number.isFinite(row.duration_ms) || row.duration_ms < 0)
    throw new Error('Recording statistics metadata is inconsistent.');
  const totalRuns = row.total_runs === undefined ? undefined : Number(row.total_runs);
  if (totalRuns !== undefined && (!Number.isSafeInteger(totalRuns) || totalRuns < 1))
    throw new Error('Recording statistics count is invalid.');
  return {
    workflowId: row.workflow_id,
    sourceProjectName: row.source_project_name,
    sourceProjectRelativePath: row.source_project_relative_path ?? undefined,
    createdAt: new Date(row.created_at).toISOString(),
    runKind: row.run_kind,
    status: row.status,
    durationMs: row.duration_ms,
    endpointNameAtExecution: row.endpoint_name_at_execution,
    cost: readWorkflowRunCost(row.cost_json),
    executionIdentity: row.execution_surface
      ? {
          surface: row.execution_surface,
          uiGraphId: row.ui_graph_id_at_execution ?? undefined,
          componentId: row.component_id_at_execution ?? undefined,
          uiGraphName: row.ui_graph_name_at_execution ?? undefined,
          componentType: row.component_type_at_execution ?? undefined,
          componentLabel: row.component_label_at_execution ?? undefined,
        }
      : undefined,
    totalRuns,
  };
}
