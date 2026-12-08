import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
export async function requestManagedGateJson(baseUrl, route, options = {}) {
  const timeout = AbortSignal.timeout(options.timeoutMs ?? 30_000);
  const response = await fetch(`${baseUrl}${route}`, {
    ...options,
    signal: options.signal ? AbortSignal.any([timeout, options.signal]) : timeout,
    headers: {
      accept: 'application/json',
      ...(options.body == null ? {} : { 'content-type': 'application/json' }),
      ...(options.headers ?? {}),
    },
  });
  let text;
  if (options.maxResponseBytes !== undefined) {
    assert.ok(Number.isSafeInteger(options.maxResponseBytes) && options.maxResponseBytes > 0);
    const parts = [];
    let size = 0;
    for await (const part of response.body) {
      size += part.length;
      assert.ok(size <= options.maxResponseBytes, 'Cleanup response exceeds its bound');
      parts.push(part);
    }
    text = Buffer.concat(parts).toString('utf8');
  } else text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  if (!response.ok) {
    const error = new Error(
      `${options.method ?? 'GET'} ${route} returned ${response.status}: ${typeof body === 'string' ? body.slice(0, 300) : JSON.stringify(body)}`,
    );
    error.status = response.status;
    const server = response.headers.get('server') ?? '';
    const contentType = response.headers.get('content-type') ?? '';
    error.httpEvidence = {
      server: /nginx/i.test(server) ? 'nginx' : /google|gfe/i.test(server) ? 'google' : 'other',
      format: /html/i.test(contentType) ? 'html' : /json/i.test(contentType) ? 'json' : 'other',
      bodyBytes: Buffer.byteLength(text),
      bodySha256: createHash('sha256').update(text).digest('hex'),
    };
    throw error;
  }
  return body;
}
