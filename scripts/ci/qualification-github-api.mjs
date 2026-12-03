import assert from 'node:assert/strict';
import { createDeadline, DeadlineExpiredError } from './qualification-capacity-wait.mjs';

// The caller decides whether to retry a read or reconcile a possible write.
export const isGitHubTransportFailure = (error) =>
  error instanceof TypeError ||
  error instanceof SyntaxError ||
  ['TimeoutError', 'AbortError'].includes(error?.name) ||
  ['ECONNRESET', 'ETIMEDOUT'].includes(error?.code);

const messages = [
  'Internal Server Error',
  'Server Error',
  'Bad Gateway',
  'Service Unavailable',
  'Not Found',
  'Bad credentials',
  'Validation Failed',
  'Resource not accessible by integration',
  'API rate limit exceeded',
  'You have exceeded a secondary rate limit',
];

// Never persist arbitrary API messages: they can echo request values or credentials.
export function githubFailureDetails(response) {
  const message = response.value?.message;
  const safeMessage =
    typeof message === 'string' && messages.find((value) => message === value || message.startsWith(value + ' '));
  const details = { status: response.status };
  if (response.status >= 400) details.message = safeMessage || 'GitHub API error (details redacted)';
  for (const [key, pattern] of [
    ['requestId', /^[A-Fa-f0-9:]{1,128}$/],
    ['date', /^[A-Za-z0-9,: ]{1,64} GMT$/],
    ['retryAfter', /^\d{1,8}$/],
    ['rateLimitRemaining', /^\d{1,12}$/],
    ['rateLimitReset', /^\d{1,12}$/],
  ]) {
    const value = response.diagnostics?.[key];
    if (typeof value === 'string' && pattern.test(value)) details[key] = value;
  }
  return details;
}

// Transport only: no write retry, workflow dispatch or credential persistence.
export function createQualificationGithubApi({ repository, token, fetch: request = fetch }) {
  assert.match(repository, /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/);
  assert.equal(typeof token, 'function');
  return async (method, resource, body, context = {}) => {
    assert.ok(['GET', 'PATCH', 'POST', 'DELETE'].includes(method));
    assert.ok(typeof resource === 'string' && resource.length > 0 && !resource.startsWith('/'));
    const url = new URL(`https://api.github.com/repos/${repository}/${resource}`);
    assert.ok(url.pathname.startsWith(`/repos/${repository}/`), 'API resource escaped repository');
    context.check?.();
    const io = createDeadline({ durationMs: 30000, signal: context.signal, label: 'GitHub request' });
    try {
      return await io.run(async () => {
        const credential = await token(io);
        // Obtaining credentials can outlive either the operation or a separately approved PATCH retry.
        // There must be no await between these checks and handing the request to the transport.
        context.check?.();
        io.check();
        const response = await request(url, {
          method,
          redirect: 'error',
          signal: io.signal,
          headers: {
            authorization: `Bearer ${credential}`,
            accept: 'application/vnd.github+json',
            'X-GitHub-Api-Version': '2022-11-28',
            'User-Agent': 'rivet-qualification-operator',
            ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        const raw = await response.text();
        io.check();
        let value = null;
        try {
          if (raw) value = JSON.parse(raw);
        } catch {
          if (response.ok) throw new SyntaxError('GitHub returned invalid JSON');
        }
        const result = {
          status: response.status,
          value,
          diagnostics: {
            requestId: response.headers.get('x-github-request-id'),
            date: response.headers.get('date'),
            retryAfter: response.headers.get('retry-after'),
            rateLimitRemaining: response.headers.get('x-ratelimit-remaining'),
            rateLimitReset: response.headers.get('x-ratelimit-reset'),
          },
        };
        result.diagnostics = githubFailureDetails(result);
        return result;
      });
    } catch (error) {
      // The GET and admission owners recognize an individual transport timeout.
      // The caller's cancellation or exhausted operation budget must reach them unchanged.
      if (!context.signal?.aborted && error === io.signal.reason && error instanceof DeadlineExpiredError)
        throw new DOMException('GitHub request timed out', 'TimeoutError');
      throw error;
    } finally {
      io.dispose();
    }
  };
}
