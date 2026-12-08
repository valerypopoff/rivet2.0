import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

let cachedToken,
  tokenAt = 0;
export function deploymentGoogleToken(remainingMs = 30000) {
  assert.ok(Number.isSafeInteger(remainingMs) && remainingMs > 0, 'Cloud credential deadline expired');
  if (!cachedToken || Date.now() - tokenAt > 240000) {
    try {
      cachedToken = execFileSync(process.env.RIVET_GCLOUD_BIN || 'gcloud', ['auth', 'print-access-token'], {
        encoding: 'utf8',
        stdio: 'pipe',
        windowsHide: true,
        timeout: Math.min(30000, remainingMs),
      }).trim();
      assert.ok(cachedToken);
      tokenAt = Date.now();
    } catch {
      throw Error('Cloud credentials are unavailable; no credential output was logged');
    }
  }
  return cachedToken;
}

/** Online recovery files must survive runner loss before workload mutation.
 * The deployment workflow awaits this artifact immediately before run(safety). */
export async function persistDeploymentArtifact(cloud, directory, name, contents) {
  if (name === 'deployment-result.json' && JSON.parse(contents).state === 'deploying')
    await cloud.saveDirectory(directory);
  await cloud.put(name, Buffer.from(contents));
}

/** Private immutable objects survive hosted-runner loss. A lock is exclusive;
 * evidence is content addressed and a lost upload acknowledgement is reconciled
 * by reading its exact checksum, never by overwriting another operation. */
export function privateCloudEvidence({
  bucket,
  prefix,
  token = deploymentGoogleToken,
  fetchImpl = fetch,
  origin = 'https://storage.googleapis.com',
  requestTimeoutMs = 300000,
  remainingMs = () => requestTimeoutMs,
  signal: ownerSignal,
}) {
  assert.ok(Number.isSafeInteger(requestTimeoutMs) && requestTimeoutMs > 0 && requestTimeoutMs <= 300000);
  assert.match(bucket, /^[a-z0-9][a-z0-9._-]{1,220}[a-z0-9]$/);
  assert.match(prefix, /^[a-zA-Z0-9][a-zA-Z0-9/_-]*$/);
  const nameOf = (name) => {
    assert.ok(name && !name.includes('..') && !name.startsWith('/') && !name.includes('\\'));
    return `${prefix}/${name}`;
  };
  const request = async (url, options) => {
    const budget = Math.min(requestTimeoutMs, remainingMs());
    assert.ok(Number.isSafeInteger(budget) && budget > 0, 'Cloud evidence deadline expired');
    const deadline = performance.now() + budget;
    const signals = [options.signal, ownerSignal, AbortSignal.timeout(budget)].filter(Boolean);
    const signal = signals.length === 1 ? signals[0] : AbortSignal.any(signals);
    signal.throwIfAborted();
    const accessToken = await token(budget, signal);
    signal.throwIfAborted();
    assert.ok(performance.now() < deadline && remainingMs() > 0, 'Cloud credentials exceeded the observation deadline');
    assert.ok(
      typeof accessToken === 'string' && accessToken.trim() && !/[\r\n]/.test(accessToken),
      'Cloud credentials are unavailable',
    );
    return fetchImpl(url, {
      ...options,
      redirect: 'error',
      signal,
      headers: { ...options.headers, authorization: `Bearer ${accessToken}` },
    });
  };
  const objectUrl = (name) => `${origin}/storage/v1/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(name)}`;
  const saved = new Set();
  async function upload(name, body, { md5, size, exclusive = false, stream = false } = {}) {
    const url = `${origin}/upload/storage/v1/b/${encodeURIComponent(bucket)}/o?uploadType=media&ifGenerationMatch=0&name=${encodeURIComponent(name)}`;
    let response, result;
    const budget = Math.min(requestTimeoutMs, remainingMs());
    assert.ok(Number.isSafeInteger(budget) && budget > 0, 'Cloud upload deadline expired');
    const signal = AbortSignal.timeout(budget);
    try {
      response = await request(url, {
        method: 'POST',
        signal,
        body,
        ...(stream ? { duplex: 'half' } : {}),
        headers: { 'content-type': 'application/octet-stream', 'content-length': String(size) },
      });
      // Headers alone do not acknowledge a write: the response body can still
      // fail in transit. Reconcile evidence, but never adopt an uncertain lock.
      if (response.ok) result = await response.json();
    } catch {
      if (exclusive)
        throw Error('Cloud admission acknowledgement is uncertain; inspect the exact lock before any retry');
      response = undefined;
    }
    if (response?.ok) {
      assert.equal(result.md5Hash, md5, 'Private evidence checksum differs');
      assert.equal(Number(result.size), size, 'Private evidence size differs');
      assert.match(result.generation, /^[1-9][0-9]*$/);
      return result.generation;
    }
    if (!exclusive && (!response || response.status === 412)) {
      const observed = await request(objectUrl(name), { method: 'GET', signal });
      assert.equal(observed.status, 200, 'Private evidence upload remains unconfirmed');
      const result = await observed.json();
      assert.equal(result.md5Hash, md5, 'An existing private evidence object has different bytes');
      assert.equal(Number(result.size), size);
      return result.generation;
    }
    throw Error(
      `Private cloud evidence/admission failed (HTTP ${response?.status ?? 'unknown'}); no overwrite attempted`,
    );
  }
  async function put(name, bytes, { exclusive = false } = {}) {
    const hash = createHash('sha256').update(bytes).digest('hex');
    return upload(nameOf(exclusive ? name : `${name}/${hash}`), bytes, {
      md5: createHash('md5').update(bytes).digest('base64'),
      size: bytes.length,
      exclusive,
    });
  }
  return {
    put,
    async lockMetadata() {
      const response = await request(objectUrl(nameOf('active.lock')), { method: 'GET' });
      if (response.status === 404) {
        await response.body?.cancel();
        return null;
      }
      assert.equal(response.status, 200, 'Private operation lock could not be observed');
      const value = await response.json();
      assert.match(value.generation, /^[1-9][0-9]*$/);
      assert.ok(typeof value.md5Hash === 'string');
      return value;
    },
    async read(name, { sha256, generation, maxBytes = 2 * 1024 * 1024 } = {}) {
      assert.match(sha256, /^[a-f0-9]{64}$/);
      assert.ok(Number.isSafeInteger(maxBytes) && maxBytes > 0 && maxBytes <= 31 * 1024 * 1024);
      const url = objectUrl(nameOf(`${name}/${sha256}`));
      const observed = await request(url, { method: 'GET' });
      assert.equal(observed.status, 200, 'Original immutable checkpoint is unavailable');
      const metadata = await observed.json();
      assert.match(metadata.generation, /^[1-9][0-9]*$/);
      if (generation !== undefined)
        assert.equal(metadata.generation, generation, 'Private checkpoint generation changed');
      const size = Number(metadata.size);
      assert.ok(
        Number.isSafeInteger(size) && size > 0 && size <= maxBytes,
        'Private checkpoint size exceeds its bound',
      );
      const response = await request(`${url}?alt=media&generation=${metadata.generation}`, { method: 'GET' });
      assert.equal(response.status, 200);
      const parts = [];
      let bytesRead = 0;
      for await (const part of response.body) {
        bytesRead += part.length;
        assert.ok(bytesRead <= size, 'Private checkpoint grew while reading');
        parts.push(part);
      }
      const bytes = Buffer.concat(parts);
      assert.equal(bytesRead, size, 'Private checkpoint is incomplete');
      assert.equal(createHash('sha256').update(bytes).digest('hex'), sha256, 'Private checkpoint bytes changed');
      ownerSignal?.throwIfAborted();
      assert.ok(remainingMs() > 0, 'Private checkpoint deadline expired');
      return { bytes, generation: metadata.generation };
    },
    acquire: (bytes) => put('active.lock', bytes, { exclusive: true }),
    async assertOwner(generation, bytes) {
      assert.match(String(generation), /^[1-9][0-9]*$/);
      const response = await request(objectUrl(nameOf('active.lock')), { method: 'GET' });
      assert.equal(response.status, 200, 'Private operation lock is missing');
      const result = await response.json();
      assert.equal(result.generation, String(generation), 'Private operation lock changed');
      assert.equal(
        result.md5Hash,
        createHash('md5').update(bytes).digest('base64'),
        'Private operation lock belongs to another run',
      );
    },
    async release(generation) {
      assert.match(String(generation), /^[1-9][0-9]*$/);
      const response = await request(`${objectUrl(nameOf('active.lock'))}?ifGenerationMatch=${generation}`, {
        method: 'DELETE',
      });
      assert.equal(response.status, 204, 'Cloud lock release is unconfirmed; inspect before another operation');
    },
    async assertReleased() {
      const response = await request(objectUrl(nameOf('active.lock')), { method: 'GET' });
      await response.body?.cancel();
      assert.equal(response.status, 404, 'Cloud lock absence is unconfirmed');
    },
    async saveDirectory(directory) {
      async function walk(relative = '') {
        for (const entry of await fs.readdir(path.join(directory, relative), { withFileTypes: true })) {
          assert.ok(!entry.isSymbolicLink(), 'Private evidence cannot redirect outside its directory');
          const name = path.posix.join(relative, entry.name),
            file = path.join(directory, name);
          if (entry.isDirectory()) {
            await walk(name);
            continue;
          }
          assert.ok(entry.isFile());
          const sha = createHash('sha256'),
            md5 = createHash('md5');
          let size = 0;
          for await (const part of createReadStream(file)) {
            sha.update(part);
            md5.update(part);
            size += part.length;
          }
          const objectName = nameOf(`${name}/${sha.digest('hex')}`);
          if (saved.has(objectName)) continue;
          const body = createReadStream(file);
          try {
            await upload(objectName, body, { md5: md5.digest('base64'), size, stream: true });
          } finally {
            body.destroy();
          }
          saved.add(objectName);
        }
      }
      await walk();
    },
  };
}
