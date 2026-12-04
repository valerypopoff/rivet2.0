// Classification only: callers must scope this to GETs and keep their existing
// observation deadline. Never use it to replay a write or an entire rollout.
export class PendingKubernetesObservation extends Error {}

// Tag only a read. The owning bounded wait decides whether it is safe to repeat it.
export async function observeKubernetesGet(read, options) {
  try {
    return await read();
  } catch (cause) {
    const reason = kubernetesReadRetryReason(cause, options);
    if (!reason) throw cause;
    throw new PendingKubernetesObservation(
      `Kubernetes headroom GET unavailable (${reason}); serving owners retained.`,
      {
        cause,
      },
    );
  }
}

export function kubernetesReadRetryReason(error, { allowNotFound = false } = {}) {
  if (['AbortError', 'TimeoutError', 'SyntaxError'].includes(error?.name)) return null;
  const reason = /^Error from server \(([A-Za-z]+)\):/m.exec(error?.message ?? '')?.[1];
  if (
    [
      'TooManyRequests',
      'ServiceUnavailable',
      'InternalError',
      'Timeout',
      'ServerTimeout',
      'BadGateway',
      'GatewayTimeout',
    ].includes(reason) ||
    (allowNotFound && reason === 'NotFound')
  )
    return reason;
  return null;
}
