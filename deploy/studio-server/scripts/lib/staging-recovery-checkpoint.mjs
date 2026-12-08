import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pollManagedStagingReadiness } from './staging-readiness-poll.mjs';
import { stagingRecoveryAdmission } from './staging-recovery-contract.mjs';

export const recoveryCheckpointLimit = 2 * 1024 * 1024;
export function assertRecoveryCheckpoint(value, operation, registryUid) {
  assert.equal(value.protocol, 1);
  assert.equal(value.operationId, operation.operationId);
  assert.equal(value.inputHash, operation.inputHash);
  if (registryUid !== undefined) assert.equal(value.registryUid, registryUid);
  assert.ok(value.registryUid && value.namespaceUid && value.actorUid);
  assert.equal(value.file, 'staging-data-baseline.json', 'Unsupported recovery checkpoint');
  assert.match(value.sha256, /^[a-f0-9]{64}$/);
  assert.ok(Number.isSafeInteger(value.bytes) && value.bytes > 0 && value.bytes <= recoveryCheckpointLimit);
  return value;
}
export function recoveryCheckpointAckFile(checkpoint) {
  assert.match(checkpoint.sha256, /^[a-f0-9]{64}$/);
  return `recovery-checkpoint-${checkpoint.sha256}.ack.json`;
}
export async function readRecoveryCheckpointFile(directory, checkpoint) {
  assert.equal(checkpoint.file, 'staging-data-baseline.json');
  const file = path.join(directory, checkpoint.file);
  const initial = await fs.lstat(file);
  assert.ok(initial.isFile() && !initial.isSymbolicLink(), 'Recovery checkpoint must be a regular owned file');
  const handle = await fs.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const stat = await handle.stat();
    assert.equal(stat.ino, initial.ino, 'Recovery checkpoint identity changed');
    assert.ok(stat.isFile() && stat.size === checkpoint.bytes && stat.size <= recoveryCheckpointLimit);
    const bytes = await handle.readFile();
    assert.equal(bytes.length, stat.size);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), checkpoint.sha256);
    return bytes;
  } finally {
    await handle.close();
  }
}

/** Only the original bytes are sealed. A descriptor never substitutes for them. */
export async function sealStagingRecoveryCheckpoint(
  checkpoint,
  { operation, registryUid, actorUid, read, publish, acknowledge },
) {
  assertRecoveryCheckpoint(checkpoint, operation, registryUid);
  assert.equal(checkpoint.actorUid, actorUid);
  const bytes = await read(checkpoint);
  assert.ok(Buffer.isBuffer(bytes) && bytes.length === checkpoint.bytes);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), checkpoint.sha256);
  const generation = await publish(checkpoint.file, bytes);
  assert.match(generation, /^[1-9][0-9]*$/);
  await acknowledge(checkpoint, generation);
  return generation;
}

export async function restoreStagingRecoveryCheckpoint(state, evidence, directory) {
  const { object, record } = await state.read();
  const value = record.recoveryCheckpoints?.['staging-data-baseline.json'];
  assertRecoveryCheckpoint(value, state.operation, object.metadata.uid);
  assert.equal(value.namespaceUid, record.namespaceUid);
  assert.equal(value.actorUid, record.actor.uid);
  assert.equal(value.sha256, record.dataProvenance?.baseline?.sha256);
  // If the actor died between immutable upload and acknowledgement, this read
  // reconciles that exact content-addressed object; it creates nothing.
  const { bytes } = await evidence.read(value.file, {
    sha256: value.sha256,
    generation: value.generation,
    maxBytes: recoveryCheckpointLimit,
  });
  assert.equal(bytes.length, value.bytes);
  const file = path.join(directory, value.file);
  try {
    await fs.writeFile(file, bytes, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  await readRecoveryCheckpointFile(directory, value);
}

/** The phase worker is the sole registry writer. The coordinator seals the
 * original bytes externally, then leaves this immutable local acknowledgement.
 * No second registry writer races the worker's progress/intent queue. */
export async function acknowledgeStagingRecoveryCheckpoint(state, directory, file) {
  if (!stagingRecoveryAdmission(state.operation)) return;
  const { object, record } = await state.read();
  const bytes = await fs.readFile(path.join(directory, file));
  const checkpoint = assertRecoveryCheckpoint(
    {
      protocol: 1,
      operationId: state.operation.operationId,
      inputHash: state.operation.inputHash,
      registryUid: object.metadata.uid,
      namespaceUid: record.namespaceUid,
      actorUid: record.actor.uid,
      file,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      bytes: bytes.length,
    },
    state.operation,
    object.metadata.uid,
  );
  await state.change((current) => {
    current.recoveryCheckpoints ??= {};
    assert.ok(!current.recoveryCheckpoints[file], 'Recovery checkpoint cannot be replaced');
    current.recoveryCheckpoints[file] = checkpoint;
  });
  const ack = await pollManagedStagingReadiness(
    async () => {
      let stat;
      const filename = path.join(directory, recoveryCheckpointAckFile(checkpoint));
      try {
        stat = await fs.lstat(filename);
      } catch (error) {
        if (error.code === 'ENOENT') return false;
        throw error;
      }
      assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size > 0 && stat.size < 4096);
      const value = JSON.parse(await fs.readFile(filename, 'utf8'));
      assert.deepEqual(value.checkpoint, checkpoint);
      assert.match(value.generation, /^[1-9][0-9]*$/);
      return value;
    },
    {
      timeoutMs: Math.min(60000, Date.parse(state.operation.expiresAt) - Date.now()),
      intervalMs: 100,
      timeoutMessage: 'Original recovery checkpoint was not durably acknowledged',
    },
  );
  await state.change((current) => {
    assert.deepEqual(current.recoveryCheckpoints[file], checkpoint);
    current.recoveryCheckpoints[file] = { ...checkpoint, generation: ack.generation };
  });
}
