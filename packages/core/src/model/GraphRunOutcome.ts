import type { GraphExecutionMetadata } from './ProcessContext.js';

export type GraphRunStatus = 'succeeded' | 'failed' | 'suspicious';

/** Execution evidence, independent of transport, recordings and observer work. */
export type RootRunCompletion = Readonly<{
  execution: GraphExecutionMetadata;
  status: GraphRunStatus;
  durationMs: number | null;
}>;

export function getGraphOutputStatus(outputs: Readonly<Record<string, { type?: string }>>): 'succeeded' | 'suspicious' {
  return outputs.output?.type === 'control-flow-excluded' ? 'suspicious' : 'succeeded';
}
