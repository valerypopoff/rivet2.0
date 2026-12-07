import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
// test-style: fixture-read: Verify preservation of the generated marker in the owned temporary output directory.
import { prepareNetworkProofDirectory } from './verify-proxy-bridge-network.mjs';

test('network proof starts from a fresh checkout without overwriting previous evidence', async (t) => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'network-proof-'));
  t.after(() => fs.rm(root, { force: true, recursive: true }));
  const target = path.join(root, 'artifacts', 'proof');
  assert.equal(await prepareNetworkProofDirectory(target, root), target);
  await fs.writeFile(path.join(target, 'original'), 'preserve');
  await assert.rejects(prepareNetworkProofDirectory(target, root), { code: 'EEXIST' });
  await assert.rejects(prepareNetworkProofDirectory(path.join(root, 'other'), root), /inside workspace artifacts/);
  assert.equal(await fs.readFile(path.join(target, 'original'), 'utf8'), 'preserve');
});
