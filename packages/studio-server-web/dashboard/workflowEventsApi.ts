import { z } from 'zod';
import { createResponseError, parseJsonResponse } from './apiRequest';
import {
  WORKFLOW_EVENT_METADATA_FIELDS,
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
  const response = await fetch(`/api/workflow-events/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    cache: 'no-store',
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
  });
  const data = await parseJsonResponse<unknown>(response);
  if (!schemas[path].safeParse(data).success)
    throw createResponseError(response.status, 'API returned an invalid workflow events response.');
  // Validate without replacing arbitrary JSON property names or values.
  return data as Responses[K];
}
