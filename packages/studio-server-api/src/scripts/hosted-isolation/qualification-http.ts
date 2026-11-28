import { Agent, type ClientRequest } from 'node:http';

export const QUALIFICATION_REQUEST_TIMEOUT_MS = 20_000;

export function createQualificationAgent(): Agent {
  // A custom Agent defaults to no socket timeout. Giving it the existing
  // request bound also lets Node apply the peer's shorter keep-alive hint to
  // idle sockets, instead of racing their server-side expiry after warmup.
  return new Agent({ keepAlive: true, maxSockets: 128, timeout: QUALIFICATION_REQUEST_TIMEOUT_MS });
}

/** A wall-clock bound through response completion. Socket inactivity timers
 * alone can be extended indefinitely by a response that keeps sending data. */
export function armQualificationDeadline(request: ClientRequest): () => void {
  // A reused socket still carries its shorter idle timeout until the request
  // resets it. Retain the active-request setting as well as the elapsed bound.
  request.setTimeout(QUALIFICATION_REQUEST_TIMEOUT_MS);
  const timer = setTimeout(
    () => request.destroy(new Error('Request timed out after 20 seconds.')),
    QUALIFICATION_REQUEST_TIMEOUT_MS,
  );
  return () => clearTimeout(timer);
}
