// @ts-check
import assert from 'node:assert/strict';
import { Socket } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

const cleanupMs = 1000;

/** @param {unknown} error @param {string} stage @param {boolean} allowDnsPropagation */
function transient(error, stage, allowDnsPropagation) {
  const details =
    /** @type {{code?: unknown, cause?: {code?: unknown}, name?: unknown, message?: unknown} | null | undefined} */ (
      error
    );
  const code = details?.code ?? details?.cause?.code;
  return (
    (typeof code === 'string' &&
      ['ECONNREFUSED', 'ECONNRESET', 'EPIPE', 'EAI_AGAIN', 'ETIMEDOUT', 'UND_ERR_SOCKET', '57P03'].includes(code)) ||
    (allowDnsPropagation && code === 'ENOTFOUND') ||
    (!code &&
      details?.name === 'Error' &&
      typeof details.message === 'string' &&
      ['timeout expired', 'Query read timeout'].includes(details.message)) ||
    (!code &&
      stage.startsWith('postgres-') &&
      details?.name === 'Error' &&
      details.message === 'Connection terminated unexpectedly') ||
    (details?.name === 'TimeoutError' && typeof code !== 'string')
  );
}

/** @template T @param {Promise<T>} promise @param {number} end @returns {Promise<T>} */
async function settleAfterDestroy(promise, end) {
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  const check = () => {
    if (performance.now() >= end) throw Error('Readiness transport cleanup is unconfirmed');
  };
  try {
    check();
    /** @type {Promise<never>} */
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(Error('Readiness transport cleanup is unconfirmed')),
        Math.max(1, end - performance.now()),
      );
    });
    const result = await Promise.race([promise, timeout]);
    check();
    return result;
  } finally {
    clearTimeout(timer);
  }
}

// This owns one disposable pg connection, never a pool or a caller's client.
// Only SELECT 1 and a health GET repeat; migrations and seeds stay outside.
/**
 * @param {import('../../../../packages/studio-server-api/src/tests/helpers/storage-readiness-contract.js').FixtureReadinessOptions} options
 * @returns {Promise<void>}
 */
export async function waitForFixtureStorage({
  databaseUrl,
  objectStorageUrl,
  timeoutMs,
  signal,
  createClient,
  fetchImpl = fetch,
  now = () => performance.now(),
  allowDnsPropagation = false,
}) {
  assert.ok(Number.isSafeInteger(timeoutMs) && timeoutMs > 0, 'Invalid storage readiness deadline');
  assert.equal(typeof createClient, 'function');
  const end = now() + timeoutMs;
  const expiry = new AbortController();
  const scope = signal ? AbortSignal.any([signal, expiry.signal]) : expiry.signal;
  let stage = 'postgres-connect';
  /** @type {unknown} */
  let lastPending;
  const expire = () =>
    expiry.abort(new Error(`Storage readiness deadline exceeded during ${stage}`, { cause: lastPending }));
  const timer = setTimeout(expire, timeoutMs);
  const remaining = () => {
    signal?.throwIfAborted();
    if (now() >= end && !expiry.signal.aborted) expire();
    expiry.signal.throwIfAborted();
    return Math.max(1, Math.floor(end - now()));
  };
  try {
    for (;;) {
      remaining();
      stage = 'postgres-connect';
      const socket = new Socket();
      socket.on('error', () => {});
      /** @type {Promise<void>} */
      const socketClosed = new Promise((resolve) => socket.once('close', () => resolve()));
      const attempt = new AbortController();
      const active = AbortSignal.any([scope, attempt.signal]);
      /** @type {import('../../../../packages/studio-server-api/src/tests/helpers/storage-readiness-contract.js').ReadinessClient | undefined} */
      let client;
      /** @type {Promise<void> | undefined} */
      let closing;
      /** @type {unknown} */
      let failure;
      /** @type {string | undefined} */
      let failureStage;
      let ready = false;
      /** @type {unknown[]} */
      const cleanupErrors = [];
      /** @returns {Promise<void>} */
      const close = () => {
        if (closing) return closing;
        /** @type {(value: void | PromiseLike<void>) => void} */
        let resolve = () => {};
        /** @type {(reason?: unknown) => void} */
        let reject = () => {};
        closing = new Promise((done, fail) => {
          resolve = done;
          reject = fail;
        });
        try {
          resolve(client?.end());
        } catch (error) {
          reject(error);
        }
        return closing;
      };
      /** @type {(reason: unknown) => void} */
      let abortReject = () => {};
      /** @type {Promise<never>} */
      const aborted = new Promise((_, reject) => {
        abortReject = reject;
      });
      aborted.catch(() => {});
      const stop = () => {
        close().catch(() => {});
        socket.destroy();
        abortReject(active.reason);
      };
      active.addEventListener('abort', stop, { once: true });
      if (active.aborted) stop();
      /** @template T @param {T | PromiseLike<T>} value @returns {Promise<Awaited<T>>} */
      const observe = (value) => Promise.race([value, aborted]);
      try {
        remaining();
        client = createClient({
          connectionString: databaseUrl,
          connectionTimeoutMillis: Math.min(1000, remaining()),
          query_timeout: Math.min(1000, remaining()),
          stream: () => socket,
        });
        client.on?.('error', (error) => {
          if (closing) return; // Owned teardown is observed through end/close below.
          failureStage = 'postgres-idle';
          attempt.abort(error);
        });
        await observe(client.connect());
        remaining();
        stage = 'postgres-query';
        await observe(client.query('SELECT 1'));
        remaining();
        stage = 'object-storage';
        const timeout = AbortSignal.timeout(Math.min(1000, remaining()));
        const response = await observe(
          fetchImpl(`${objectStorageUrl}/minio/health/ready`, {
            redirect: 'error',
            signal: AbortSignal.any([active, timeout]),
          }),
        );
        await observe(response.body?.cancel());
        remaining();
        if (response.status !== 200 && response.status < 500) throw Error(`Storage health returned ${response.status}`);
        ready = response.status === 200;
        if (!ready) lastPending = Error(`Object storage readiness returned ${response.status}`);
      } catch (error) {
        failure = scope.aborted ? scope.reason : error;
        failureStage ??= stage;
        lastPending = failure;
      } finally {
        // Keep cancellation armed through end(). A peer can withhold FIN even
        // after SELECT succeeded; expiry destroys only this probe's stream.
        /** @type {Promise<{error?: unknown}>} */
        const ending = close().then(
          () => ({}),
          (error) => ({ error }),
        );
        // A failed observation has no graceful work left to preserve. Do not
        // spend the remaining admission budget waiting on that peer's FIN.
        /** @type {{error?: unknown} | null} */
        let result = null;
        if (failure === undefined && !active.aborted)
          result = await Promise.race([
            ending,
            aborted.then(
              () => null,
              () => null,
            ),
          ]);
        const cleanupEnd = performance.now() + cleanupMs;
        if (active.aborted) {
          failure ??= active.reason;
          lastPending = failure;
        }
        socket.destroy();
        try {
          result ??= await settleAfterDestroy(ending, cleanupEnd);
          if (Object.hasOwn(result, 'error')) cleanupErrors.push(result.error);
          await settleAfterDestroy(socketClosed, cleanupEnd);
        } catch (error) {
          cleanupErrors.push(error);
        } finally {
          active.removeEventListener('abort', stop);
        }
      }
      if (cleanupErrors.length)
        throw new AggregateError(
          [...(failure === undefined ? [] : [failure]), ...cleanupErrors],
          'Readiness client cleanup failed',
          failure === undefined ? {} : { cause: failure },
        );
      remaining();
      if (failure === undefined && ready) return;
      if (failure !== undefined && !transient(failure, failureStage ?? stage, allowDnsPropagation)) throw failure;
      try {
        await delay(Math.min(100, remaining()), undefined, { signal: scope });
      } catch (error) {
        remaining();
        throw error;
      }
    }
  } finally {
    clearTimeout(timer);
  }
}
