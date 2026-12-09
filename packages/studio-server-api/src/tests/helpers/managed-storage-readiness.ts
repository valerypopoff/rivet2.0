import { setTimeout as delay } from 'node:timers/promises';
import { Client, type ClientConfig } from 'pg';

type ReadinessClient = {
  connect(): Promise<unknown>;
  query(text: string): Promise<unknown>;
  end(): Promise<void>;
  on?(event: 'error', listener: (error: Error) => void): unknown;
};

// Read-only fixture admission. A successful late response is not readiness;
// cancellation closes the actual pg socket instead of abandoning a raced query.
export async function waitForManagedStorage({
  databaseUrl,
  objectStorageUrl,
  timeoutMs,
  signal,
  now = () => performance.now(),
  createClient = (config: ClientConfig): ReadinessClient => new Client(config),
  fetchImpl = fetch,
}: {
  databaseUrl: string;
  objectStorageUrl: string;
  timeoutMs: number;
  signal?: AbortSignal;
  now?: () => number;
  createClient?: (config: ClientConfig) => ReadinessClient;
  fetchImpl?: typeof fetch;
}) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) throw Error('Invalid storage readiness deadline');
  const end = now() + timeoutMs;
  const budget = AbortSignal.timeout(timeoutMs);
  const activeSignal = signal ? AbortSignal.any([signal, budget]) : budget;
  let stage = 'postgres-connect';
  let lastPending: unknown;
  const remaining = () => {
    signal?.throwIfAborted();
    const ms = Math.floor(end - now());
    if (budget.aborted || ms <= 0)
      throw new Error(`Storage readiness deadline exceeded during ${stage}`, { cause: lastPending });
    return ms;
  };
  for (;;) {
    stage = 'postgres-connect';
    const client = createClient({
      connectionString: databaseUrl,
      connectionTimeoutMillis: Math.min(1000, remaining()),
      query_timeout: Math.min(1000, remaining()),
    });
    let closed: Promise<void> | undefined;
    const close = () => (closed ??= client.end());
    const abort = () => {
      void close().catch(() => {});
    };
    let failure: unknown;
    let ready = false;
    let idleError: Error | undefined;
    client.on?.('error', (error) => {
      idleError = error;
    });
    activeSignal.addEventListener('abort', abort, { once: true });
    try {
      remaining();
      await client.connect();
      remaining();
      stage = 'postgres-query';
      await client.query('SELECT 1');
      stage = 'object-storage';
      const timeout = AbortSignal.timeout(Math.min(1000, remaining()));
      const response = await fetchImpl(`${objectStorageUrl}/minio/health/ready`, {
        redirect: 'error',
        signal: AbortSignal.any([activeSignal, timeout]),
      });
      await response.body?.cancel();
      remaining();
      if (idleError) throw idleError;
      if (response.status !== 200 && response.status < 500) throw Error(`Storage health returned ${response.status}`);
      ready = response.status === 200;
      if (!ready) lastPending = Error(`Object storage readiness returned ${response.status}`);
    } catch (error) {
      failure = signal?.aborted ? signal.reason : error;
      lastPending = failure;
    } finally {
      activeSignal.removeEventListener('abort', abort);
      try {
        await close();
      } catch (error) {
        throw new AggregateError(
          [...(failure === undefined ? [] : [failure]), error],
          'Readiness client cleanup failed',
        );
      }
    }
    remaining();
    if (failure === undefined && ready) return;
    if (failure !== undefined) {
      const error = failure as Error & { code?: string; cause?: { code?: string } };
      const code = error.code ?? error.cause?.code;
      // Docker may expose the port before PostgreSQL's final TCP listener is
      // ready. pg reports an early EOF without a code; a reset has ECONNRESET.
      // These are read-only observations, never a retry policy for fixture SQL.
      const transient =
        ['ECONNREFUSED', 'ECONNRESET', 'EPIPE', 'EAI_AGAIN', 'ETIMEDOUT', 'UND_ERR_SOCKET', '57P03'].includes(
          code ?? '',
        ) ||
        (!code && error.name === 'Error' && ['timeout expired', 'Query read timeout'].includes(error.message)) ||
        (!code &&
          stage.startsWith('postgres-') &&
          error.name === 'Error' &&
          error.message === 'Connection terminated unexpectedly') ||
        error.name === 'TimeoutError';
      if (!transient) throw failure;
    }
    try {
      await delay(Math.min(100, remaining()), undefined, { signal: activeSignal });
    } catch (error) {
      remaining();
      throw error;
    }
  }
}
