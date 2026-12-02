import { z } from 'zod';
import {
  WORKFLOW_EVENT_RUN_RESULTS,
  type WorkflowEventRunCompletion,
} from '../../../studio-server-shared/workflow-event-completion.js';

const identity = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => !value.includes('\0'));
const schema = z.strictObject({
  rootRunId: identity.max(128),
  rootProjectId: identity,
  result: z.enum(WORKFLOW_EVENT_RUN_RESULTS),
  durationMs: z.number().finite().min(0).max(Number.MAX_SAFE_INTEGER).nullable(),
  lastRecordedAt: z
    .string()
    .regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/)
    .refine((value) => Number.isFinite(Date.parse(value)))
    .nullable(),
  unresolvedOperations: z.array(z.string().max(1024)).max(32),
  unresolvedOverflow: z.boolean(),
});

export class WorkflowEventCompletionError extends Error {
  readonly retryable = false;
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export function parseWorkflowEventRunCompletion(input: unknown): WorkflowEventRunCompletion {
  const parsed = schema.safeParse(input);
  if (!parsed.success || Buffer.byteLength(JSON.stringify(parsed.data)) > 16384)
    throw new WorkflowEventCompletionError('Invalid workflow event run completion.');
  for (const operation of parsed.data.unresolvedOperations) {
    try {
      const tuple: unknown = JSON.parse(operation);
      if (!Array.isArray(tuple) || tuple.length !== 4 || tuple[0] !== parsed.data.rootRunId) throw new Error();
    } catch {
      throw new WorkflowEventCompletionError('Unconfirmed receipt belongs to a different run.');
    }
  }
  return parsed.data;
}
