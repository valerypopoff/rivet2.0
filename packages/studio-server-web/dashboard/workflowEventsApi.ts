import type { CombineQuery, CombineResult } from '../../studio-server-shared/workflow-events-combine';
import {
  propertyInfo,
  type AnalysisQuery,
  type AnalysisResult,
} from '../../studio-server-shared/workflow-events-analytics';
import { z } from 'zod';
import { createResponseError, parseJsonResponse } from './apiRequest';
import {
  needsOutcomeView,
  isWorkflowEventPathSegment,
  type WorkflowEventQuery,
  WORKFLOW_EVENT_METADATA_FIELDS,
  WORKFLOW_EVENT_RUN_RESULT_LABELS,
  type WorkflowEventCapabilities,
  type WorkflowEventFields,
  type WorkflowEventQueryResult,
} from '../../studio-server-shared/workflow-events-types';

const count = z.string().regex(/^\d+$/).max(40);
const fields = z.union([
  z.object({ kind: z.literal('data'), path: z.array(z.string()).min(1).max(8) }),
  z.object({ kind: z.literal('metadata'), name: z.enum(WORKFLOW_EVENT_METADATA_FIELDS) }),
]);
const schemas = {
  query: z.object({
    outcomeView: z.string().max(3072).optional(),
    queriedAt: z.string().datetime({ offset: true }),
    rows: z
      .array(
        z.object({
          eventId: z.string(),
          recordedAt: z.string().datetime({ offset: true }),
          eventName: z.string(),
          source: z.string(),
          projectId: z.string(),
          operationId: z.string(),
          metadata: z.record(z.string(), z.unknown()),
          data: z.record(z.string(), z.unknown()),
        }),
      )
      .max(100),
    groups: z
      .array(
        z.object({
          keys: z
            .array(z.object({ type: z.enum(['missing', 'null', 'string', 'number', 'boolean']), value: z.unknown() }))
            .max(2),
          count,
        }),
      )
      .max(500),
    nextCursor: z.string().max(4096).nullable(),
    truncated: z.boolean(),
    excludedCount: count.optional(),
  }),
  fields: z.object({
    sampled: z.literal(true),
    fields: z
      .array(
        z.object({
          field: fields,
          types: z
            .array(z.enum(['null', 'string', 'number', 'boolean']))
            .min(1)
            .max(4),
        }),
      )
      .max(256),
    eventNames: z.array(z.string()).max(32),
    truncated: z.boolean(),
  }),
  capabilities: z.object({
    protocol: z.literal(1),
    canRecord: z.boolean(),
    canBrowse: z.boolean(),
    canCombine: z.boolean().optional(),
    canAnalyze: z.boolean().optional(),
    retentionDays: z.number().int().min(1).max(3650),
  }),
};
type Responses = {
  query: WorkflowEventQueryResult;
  fields: WorkflowEventFields;
  capabilities: WorkflowEventCapabilities;
};

export async function workflowEventsRequest<K extends keyof Responses>(
  path: K,
  body: unknown,
  signal: AbortSignal,
): Promise<Responses[K]> {
  const { data, response } = await eventRequest(path, body, signal);
  if (!schemas[path].safeParse(data).success)
    throw createResponseError(response.status, 'API returned an invalid workflow events response.');
  if (path === 'fields') {
    // Older servers can suggest keys which cannot be submitted as query paths.
    const sample = data as WorkflowEventFields;
    sample.fields = sample.fields.filter(
      ({ field }) => field.kind !== 'data' || field.path.every(isWorkflowEventPathSegment),
    );
  }
  if (path === 'query') {
    const value = data as WorkflowEventQueryResult;
    for (const row of value.rows) {
      if (
        Object.hasOwn(row.metadata, 'runResult') &&
        row.metadata.runResult !== null &&
        (typeof row.metadata.runResult !== 'string' ||
          !Object.hasOwn(WORKFLOW_EVENT_RUN_RESULT_LABELS, row.metadata.runResult))
      )
        throw createResponseError(response.status, 'API returned an invalid run result.');
      if (
        Object.hasOwn(row.metadata, 'runDurationMs') &&
        row.metadata.runDurationMs !== null &&
        (typeof row.metadata.runDurationMs !== 'number' ||
          !Number.isFinite(row.metadata.runDurationMs) ||
          row.metadata.runDurationMs < 0)
      )
        throw createResponseError(response.status, 'API returned an invalid run time.');
      if (
        (body as { includeRunMetadata?: boolean })?.includeRunMetadata &&
        (!Object.hasOwn(row.metadata, 'runResult') || !Object.hasOwn(row.metadata, 'runDurationMs'))
      )
        throw createResponseError(response.status, 'Update the server to load workflow run results.');
    }
    const request = body as WorkflowEventQuery;
    if (
      needsOutcomeView(request) &&
      (!value.outcomeView || (request.outcomeView && value.outcomeView !== request.outcomeView))
    )
      throw createResponseError(
        response.status,
        'The server did not return the expected run outcome view. Run the query again.',
      );
  }
  // Validate without replacing arbitrary JSON property names or values.
  return data as Responses[K];
}

async function eventRequest(path: string, body: unknown, signal: AbortSignal) {
  const response = await fetch(`/api/workflow-events/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    cache: 'no-store',
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
  });
  return { data: await parseJsonResponse<unknown>(response), response };
}
const scalar = z.union([
  z
    .number()
    .finite()
    .refine((n) => !Number.isInteger(n) || Number.isSafeInteger(n)),
  z.boolean(),
  z.string(),
]);
const timestamp = z.string().datetime();
const analysisResult = z.strictObject({
  mode: z.literal('analytics'),
  queriedAt: timestamp,
  matched: count,
  invalidKeys: count,
  excluded: count,
  rows: z.array(z.strictObject({ group: scalar.nullable(), value: scalar, count })).max(500),
});
export async function requestAnalysis(q: AnalysisQuery, signal: AbortSignal): Promise<AnalysisResult> {
  const { data, response } = await eventRequest('query', q, signal);
  const parsed = analysisResult.safeParse(data);
  const invalid = () => createResponseError(response.status, 'The server returned an invalid analytics report.');
  if (!parsed.success) throw invalid();
  const { kind, unit } = propertyInfo(q.property, q.input?.type);
  const counting = q.statistic === 'count' || q.statistic === 'distinct';
  const expected = counting || kind === 'seconds' ? 'number' : kind === 'time' ? 'string' : kind;
  type Row = AnalysisResult['rows'][number];
  const groups = new Map<Row['group'], Set<Row['value']>>();
  const { rows, matched, invalidKeys, excluded } = parsed.data;
  const available = BigInt(matched) - BigInt(invalidKeys);
  let observations = BigInt(excluded);
  for (const { group, value, count } of rows) {
    if (group === '' || (group !== null) !== !!q.breakdown || typeof value !== expected || BigInt(count) === 0n)
      throw invalid();
    // SQL emits one row per group, or one row per distinct (group, value) for distributions.
    const seen = groups.get(group);
    if (!seen) groups.set(group, new Set([value]));
    else {
      if (q.statistic !== 'distribution' || seen.has(value)) throw invalid();
      seen.add(value);
    }
    if (q.statistic === 'count' && String(value) !== count) throw invalid();
    if (
      q.statistic === 'distinct' &&
      (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > BigInt(count))
    )
      throw invalid();
    if (kind === 'time' && !counting && !timestamp.safeParse(value).success) throw invalid();
    observations += BigInt(count);
  }
  // Every group with intervals needs at least one earlier event to start its first pair.
  if (
    observations > available ||
    (unit === 'event' && observations !== available) ||
    (unit === 'interval' && available > 0n && observations + BigInt(Math.max(1, groups.size)) > available)
  )
    throw invalid();
  return parsed.data;
}

export async function requestCombinedEvents(q: CombineQuery, signal: AbortSignal): Promise<CombineResult> {
  const { data, response } = await eventRequest('query', q, signal).catch((error: unknown) => {
    const e = error as { status?: number; message?: string };
    if (
      e.status === 404 ||
      e.status === 405 ||
      (e.status === 400 && e.message === 'Invalid event query. Check its fields, operators and values.')
    )
      throw createResponseError(
        e.status,
        'This server did not recognize Combine events. It may be running an older version. Your query was kept.',
      );
    throw error;
  });
  const count = z.number().int().min(0).max(5000);
  const schema = z.object({
    mode: z.literal('combine'),
    queriedAt: z.string().datetime(),
    invalidKeys: z.array(count).length(q.sources.length),
    rows: z
      .array(
        z.object({
          counts: z.array(count).length(q.sources.length),
          cells: z.array(z.array(z.unknown()).max(1)).length(q.columns.length),
        }),
      )
      .max(2000),
  });
  if (!schema.safeParse(data).success)
    throw createResponseError(response.status, 'This server did not return a valid Combine events response.');
  return data as CombineResult;
}
