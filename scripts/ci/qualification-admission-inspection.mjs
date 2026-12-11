import assert from 'node:assert/strict';
import { operatorReadUnsettled } from './qualification-read-failure.mjs';
export const inspectionGroups = Object.freeze([
  'registry-verification',
  'target-verification',
  'recovery-infrastructure',
  'recovery-application',
]);
// One inspection schedule. Callers keep approval/dispatch authority outside it.
// Each readGroup must use the existing owned-process reader, never inline native I/O.
export async function inspectAdmission({
  scope,
  directory,
  deadline,
  readScope,
  readFence,
  readGroup,
  trace = () => {},
}) {
  const expected = structuredClone(scope);
  const note = (phase, started, error, state = 'complete') => {
    try {
      trace(phase, {
        state,
        elapsedMs: Math.ceil(performance.now() - started),
        remainingMs: Math.floor(deadline.remaining()),
        failed: !!error,
      });
    } catch {}
  };
  const step = async (phase, read) => {
    const started = performance.now();
    let failed = false;
    note(phase, started, false, 'begin');
    try {
      deadline.check();
      const result = await read();
      deadline.check();
      return result;
    } catch (error) {
      failed = true;
      // Diagnostics must never replace an immutable provider/cancellation error.
      try {
        if (error && typeof error === 'object') error.admissionPhase ??= phase;
      } catch {}
      throw error;
    } finally {
      note(phase, started, failed);
    }
  };
  await step('inputs-before', async () =>
    assert.deepEqual(await readScope(directory, deadline), expected, 'Inspection inputs changed'),
  );
  const initial = structuredClone(await step('fence-before', () => readFence(deadline, structuredClone(expected))));
  let failure;
  const groups = deadline.within(deadline.remaining(), 'Admission groups');
  let replies;
  try {
    replies = await Promise.allSettled(
      inspectionGroups.map(async (group) => {
        try {
          return await step(group, async () => {
            assert.equal(await readGroup(group, groups, directory), true, 'Inspection group did not pass: ' + group);
            return true;
          });
        } catch (error) {
          failure ??= { error };
          groups.dispose();
          throw error;
        }
      }),
    );
  } finally {
    groups.dispose();
  }
  // Even a failed read must wait for all owned helpers to settle.
  if (replies.some((reply) => reply.status === 'rejected' && reply.reason?.code === 'OPERATOR_READ_UNSETTLED'))
    throw operatorReadUnsettled(failure?.error, 'inspection');
  if (replies.some((reply) => reply.status === 'rejected')) throw failure.error;
  await step('fence-after', async () =>
    assert.deepEqual(
      await readFence(deadline, structuredClone(expected)),
      initial,
      'Installation changed during inspection',
    ),
  );
  await step('inputs-after', async () =>
    assert.deepEqual(await readScope(directory, deadline), expected, 'Inspection inputs changed'),
  );
  deadline.check();
  return { inspectionPassed: true };
}
