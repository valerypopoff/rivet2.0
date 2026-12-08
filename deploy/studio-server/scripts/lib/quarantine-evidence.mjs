import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

// Fetch only the coordinator's four JSON inputs. The much larger actor archive
// can contain credentials and is not needed to authenticate the prepare receipt.
export async function readQuarantineEvidence({
  run,
  bucket,
  token,
  signal,
  fetchImpl = fetch,
  withProvenance = false,
  purpose = 'quarantine-maintenance',
}) {
  assert.ok(['quarantine-maintenance', 'recovery-observation'].includes(purpose));
  assert.match(run, /^[1-9][0-9]{0,19}\/[1-9][0-9]{0,5}$/);
  assert.match(bucket, /^[a-z0-9][a-z0-9._-]{1,220}[a-z0-9]$/);
  const operationId = 'rivet-q-' + run.replace('/', '-');
  const prefix = 'qualification/' + operationId + '/';
  const root = 'https://storage.googleapis.com/storage/v1/b/' + encodeURIComponent(bucket) + '/o';
  async function read(url, limit) {
    const response = await fetchImpl(url, {
      signal,
      redirect: 'error',
      headers: { authorization: 'Bearer ' + (await token()) },
    });
    assert.equal(response.status, 200, 'Private staging evidence unavailable');
    const parts = [];
    let size = 0;
    for await (const part of response.body) {
      size += part.length;
      assert.ok(size <= limit, 'Private evidence exceeds inspection bounds');
      parts.push(part);
    }
    return Buffer.concat(parts);
  }
  async function list(p, pattern) {
    const q = new URLSearchParams({
      prefix: p,
      matchGlob: pattern,
      fields: 'items(name,generation,size),nextPageToken',
      maxResults: '32',
    });
    const index = JSON.parse(await read(root + '?' + q, 32768));
    assert.ok(!index.nextPageToken && index.items?.length, 'Missing or incomplete evidence index');
    return index.items;
  }
  async function object(entry, file, limit = 1024 * 1024) {
    const digest = entry.name.slice(file.length + 1);
    assert.match(digest, /^[a-f0-9]{64}$/);
    assert.equal(entry.name, file + '/' + digest);
    assert.match(entry.generation, /^[1-9][0-9]*$/);
    assert.ok(Number.isSafeInteger(Number(entry.size)) && Number(entry.size) > 0 && Number(entry.size) <= limit);
    const bytes = await read(
      root + '/' + encodeURIComponent(entry.name) + '?alt=media&generation=' + entry.generation,
      limit,
    );
    assert.equal(bytes.length, Number(entry.size));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), digest, 'Archived evidence checksum changed');
    return JSON.parse(bytes);
  }
  async function unique(file, limit) {
    const entries = await list(file + '/', file + '/*');
    assert.equal(entries.length, 1, 'Ambiguous immutable receipt');
    return object(entries[0], file, limit);
  }
  const archived = await unique(prefix + 'operation.json');
  assert.equal(archived.operation?.operationId, operationId);
  assert.equal(archived.bundleDigest, archived.operation.driverBundleSha256);
  const states = (await list(prefix, prefix + '???-state.json/*')).sort((a, b) => a.name.localeCompare(b.name));
  // Reject a missing intent, conflicting state bytes or a missing terminal.
  for (const [i, item] of states.entries()) {
    const expected = prefix + String(i).padStart(3, '0') + '-state.json/';
    assert.ok(
      item.name.startsWith(expected) && /^[a-f0-9]{64}$/.test(item.name.slice(expected.length)),
      'Ambiguous or incomplete state history',
    );
  }
  const terminal = await object(states.at(-1), states.at(-1).name.split('/').slice(0, -1).join('/'));
  if (purpose === 'recovery-observation') {
    assert.equal(terminal.operationId, operationId);
    assert.equal(terminal.inputHash, archived.operation.inputHash);
    return { operation: archived.operation, terminal, observationOnly: true };
  }
  assert.equal(terminal.phase, 'terminal');
  assert.equal(terminal.outcome, 'failed');
  assert.equal(terminal.operationId, operationId);
  const setupFile = 'qualification/setup/' + operationId + '/receipt.json';
  const snapshots = [];
  for (const entry of await list(setupFile + '/', setupFile + '/*'))
    snapshots.push(await object(entry, setupFile, 65536));
  assert.ok(snapshots.every((s) => s.operationId === operationId && s.bucket === bucket && !s.closed));
  const closed = snapshots.filter((s) => s.writerClosed === true);
  assert.equal(closed.length, 1, 'Setup writer closure is ambiguous');
  const prepared = await unique(prefix + 'prepare-receipt.json');
  const provenance = withProvenance
    ? {
        baseline: await unique(prefix + 'staging-data-baseline.json', 2 * 1024 * 1024),
        settled: await unique(prefix + 'staging-data-settled.json', 2 * 1024 * 1024),
      }
    : {};
  return { operation: archived.operation, prepared, terminal, setup: closed[0], ...provenance };
}
