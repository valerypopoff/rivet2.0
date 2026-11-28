/** The response envelope is applied before JSON encoding. In particular, object
 * spread and authored toJSON/getters must run in this order, in the execution
 * process when the graph is isolated. Keep this shared by both execution paths. */
export function withWorkflowDuration(payload: unknown, durationMs: number): unknown {
  if (
    payload != null &&
    typeof payload === 'object' &&
    !Array.isArray(payload) &&
    !Object.prototype.hasOwnProperty.call(payload, 'durationMs')
  )
    return { ...payload, durationMs };
  return payload;
}

export function workflowResponsePayload(outputs: Record<string, { type?: string; value?: unknown }>): unknown {
  const output = outputs.output;
  return output?.type === 'any' ? output.value ?? null : outputs;
}

export function encodeWorkflowResponse(
  outputs: Record<string, { type?: string; value?: unknown }>,
  durationMs: number,
): string | undefined {
  return JSON.stringify(withWorkflowDuration(workflowResponsePayload(outputs), durationMs));
}
