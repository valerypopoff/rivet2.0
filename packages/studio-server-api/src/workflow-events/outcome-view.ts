import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  isWorkflowEventRunField,
  type WorkflowEventFilter,
  type WorkflowEventQuery,
} from '../../../studio-server-shared/workflow-events-types.js';

export function outcomeFilter(filter: WorkflowEventFilter | undefined): boolean {
  return !!filter && ('rules' in filter ? filter.rules.some(outcomeFilter) : isWorkflowEventRunField(filter.field));
}
export function needsOutcomeView(query: WorkflowEventQuery): boolean {
  return (
    !!query.includeRunMetadata ||
    outcomeFilter(query.filter) ||
    !!query.groupBy?.some(isWorkflowEventRunField) ||
    !!(query.distinctField && isWorkflowEventRunField(query.distinctField))
  );
}
export function eventQueryFingerprint(query: WorkflowEventQuery): string {
  return createHash('sha256')
    .update(JSON.stringify({ ...query, cursor: undefined, limit: undefined, outcomeView: undefined }))
    .digest('hex');
}
const viewSchema = z.strictObject({
  version: z.literal(1),
  hash: z.string().length(64),
  at: z.number().int(),
  epoch: z
    .string()
    .min(1)
    .max(64)
    .refine((value) => Number.isFinite(Date.parse(value))),
  snapshot: z
    .string()
    .max(2048)
    .regex(/^\d+:\d+:(?:\d+(?:,\d+)*)?$/)
    .refine((value) => {
      const [lower, upper, active] = value.split(':');
      const min = BigInt(lower!),
        max = BigInt(upper!);
      if (min > max || max > 18446744073709551615n) return false;
      let previous = -1n;
      for (const text of active ? active.split(',') : []) {
        const current = BigInt(text);
        if (current < min || current >= max || current <= previous) return false;
        previous = current;
      }
      return true;
    }),
});
export type OutcomeSnapshot = { snapshot: string; epoch: string };
export function encodeOutcomeView(query: WorkflowEventQuery, snapshot: OutcomeSnapshot): string {
  const value = viewSchema.parse({ version: 1, hash: eventQueryFingerprint(query), at: Date.now(), ...snapshot });
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}
export function decodeOutcomeView(token: string, query: WorkflowEventQuery): OutcomeSnapshot {
  if (token.length > 3072) throw new Error('Invalid outcome view. Run the query again.');
  const view = viewSchema.parse(JSON.parse(Buffer.from(token, 'base64url').toString()));
  if (view.hash !== eventQueryFingerprint(query) || view.at > Date.now() + 30000 || view.at < Date.now() - 300000)
    throw new Error('Expired or mismatched outcome view. Run the query again.');
  return { snapshot: view.snapshot, epoch: view.epoch };
}
export function cursorOutcomeView(query: WorkflowEventQuery): string | undefined {
  if (!query.cursor) return query.outcomeView;
  const cursor = JSON.parse(Buffer.from(query.cursor, 'base64url').toString()) as { outcomeView?: unknown };
  if (cursor.outcomeView !== undefined && typeof cursor.outcomeView !== 'string')
    throw new Error('Invalid outcome view.');
  if (query.outcomeView && cursor.outcomeView && query.outcomeView !== cursor.outcomeView)
    throw new Error('Mismatched outcome view.');
  return cursor.outcomeView ?? query.outcomeView;
}
