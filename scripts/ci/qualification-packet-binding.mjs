import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { qualificationReleaseFields } from '../../deploy/studio-server/scripts/lib/qualification-release-binding.mjs';

export const packetName = 'RELEASE-PACKET.private.json';

// These are identity fields, never a new approval, preflight or dispatch intent.
export async function readPreparedRelease(directory) {
  const file = path.join(directory, packetName);
  const stat = await fs.lstat(file);
  assert.ok(stat.isFile() && stat.size <= 256 * 1024, 'Invalid prepared release file');
  const packet = JSON.parse(await fs.readFile(file, 'utf8'));
  assert.equal(packet.protocol, 1);
  // Do not let a modified local file contribute approval settings (such as a
  // budget, window or deployProduction); this interface supplies identities only.
  const fields = qualificationReleaseFields(packet.release);
  assert.deepEqual(fields, packet.release, 'Unexpected prepared approval fields');
  const releasePacketDigest = 'sha256:' + createHash('sha256').update(JSON.stringify(packet)).digest('hex');
  return { packet, approvalInputs: { ...fields, releasePacketDigest } };
}

export async function assertPreparedRelease(directory, scope) {
  assert.ok(directory, 'The approval requires its prepared release directory');
  const { packet, approvalInputs } = await readPreparedRelease(directory);
  for (const [key, value] of Object.entries(approvalInputs))
    assert.deepEqual(scope[key], value, 'Prepared release differs from approval: ' + key);
  return packet;
}
