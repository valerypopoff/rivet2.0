import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectAdmission, inspectionGroups } from './qualification-admission-inspection.mjs';
import { createDeadline } from './qualification-capacity-wait.mjs';
import { operatorReadUnsettled } from './qualification-read-failure.mjs';
const scope = { sourceSha: 'a'.repeat(40), operationId: 'fixture' };
const fence = {
  namespaceUid: 'namespace',
  applicationHash: 'application',
  journalHash: 'journal',
  registryHash: 'registry',
};
const contexts = new Set();
const testDeadline = (ms = 90000) => {
  const d = createDeadline({ durationMs: ms });
  contexts.add(d);
  return d;
};
test.afterEach(() => {
  for (const d of contexts) d.dispose();
  contexts.clear();
});
const flush = () => new Promise((resolve) => setImmediate(resolve));
function inputs(overrides = {}) {
  return {
    scope,
    directory: 'fixture',
    deadline: testDeadline(),
    readScope: async () => structuredClone(scope),
    readFence: async () => structuredClone(fence),
    readGroup: async () => true,
    ...overrides,
  };
}

test('one fixed group list overlaps all reads after identity fencing and returns no authority', async () => {
  const started = [],
    finished = [];
  let release,
    complete = false,
    fences = 0;
  const held = new Promise((resolve) => (release = resolve));
  const result = inspectAdmission(
    inputs({
      readFence: async () => {
        fences++;
        return fence;
      },
      readGroup: async (group) => {
        assert.equal(fences, 1);
        started.push(group);
        if (group === 'recovery-application') await held;
        finished.push(group);
        return true;
      },
    }),
  ).then((value) => {
    complete = true;
    return value;
  });
  await flush();
  assert.deepEqual(started, inspectionGroups);
  assert.equal(finished.length, 3);
  assert.equal(complete, false);
  release();
  assert.deepEqual(await result, { inspectionPassed: true });
  assert.equal(fences, 2);
});
test('first failure survives later errors and waits for every sibling', async () => {
  const first = new Error('first'),
    later = new Error('later');
  let release,
    settled = false,
    returned = false;
  const held = new Promise((resolve) => (release = resolve));
  const run = inspectAdmission(
    inputs({
      readGroup: async (group) => {
        if (group === 'registry-verification') throw first;
        if (group === 'recovery-application') {
          await held;
          settled = true;
          throw later;
        }
        return true;
      },
    }),
  );
  const done = assert.rejects(run, (error) => error === first && settled).then(() => (returned = true));
  await flush();
  assert.equal(returned, false);
  release();
  await done;
});

test('immutable provider errors survive diagnostic annotation and sibling settlement', async () => {
  const first = Object.freeze(new Error('original provider failure'));
  let settled = false;
  await assert.rejects(
    inspectAdmission(
      inputs({
        readGroup: async (group) => {
          if (group === 'registry-verification') throw first;
          if (group === 'recovery-application') {
            await flush();
            settled = true;
            throw Error('later failure');
          }
          return true;
        },
      }),
    ),
    (error) => error === first && settled,
  );
  await assert.rejects(
    inspectAdmission(
      inputs({
        readFence: async () => {
          throw first;
        },
      }),
    ),
    (error) => error === first,
  );
});
test('missing groups and changed inputs or final identity cannot pass', async () => {
  await assert.rejects(inspectAdmission(inputs({ readGroup: async () => undefined })), /did not pass/);
  let calls = 0;
  await assert.rejects(
    inspectAdmission(
      inputs({ readScope: async () => ({ ...scope, sourceSha: 'wrong' }), readGroup: async () => calls++ }),
    ),
    /inputs changed/,
  );
  assert.equal(calls, 0);
  let n = 0;
  await assert.rejects(
    inspectAdmission(inputs({ readScope: async () => (++n === 1 ? scope : { ...scope, sourceSha: 'wrong' }) })),
    /inputs changed/,
  );
  n = 0;
  await assert.rejects(
    inspectAdmission(inputs({ readFence: async () => (++n === 1 ? fence : { ...fence, journalHash: 'changed' }) })),
    /Installation changed/,
  );
});
test('startup and prefix time consume the original deadline; late success cannot pass', async () => {
  let now = 0;
  const d = createDeadline({ durationMs: 90000, now: () => now, monotonic: () => now });
  now = 27000; // work before entering this coordinator is not free
  try {
    await assert.rejects(
      inspectAdmission(
        inputs({
          deadline: d,
          readGroup: async (group) => {
            if (group === 'recovery-application') now += 86005;
            return true;
          },
        }),
      ),
      { name: 'DeadlineExpiredError' },
    );
  } finally {
    d.dispose();
  }
});
test('final deadline and diagnostic failure do not manufacture success or mask an error', async () => {
  const failure = new Error('expired');
  let expired = false;
  await assert.rejects(
    inspectAdmission(
      inputs({
        deadline: {
          check() {
            if (expired) throw failure;
          },
          within: (ms) => testDeadline(ms),
          remaining: () => 0,
        },
        readFence: async () => {
          if (expired) throw failure;
          return fence;
        },
        readGroup: async (group) => {
          if (group === 'recovery-application') expired = true;
          return true;
        },
        trace() {
          throw Error('logging failed');
        },
      }),
    ),
    (error) => error === failure,
  );
});
test('review: input changes during the final fence cannot pass', async () => {
  let changed = false,
    fences = 0;
  await assert.rejects(
    inspectAdmission(
      inputs({
        readScope: async () => ({ ...scope, sourceSha: changed ? 'changed' : scope.sourceSha }),
        readFence: async () => {
          if (++fences === 2) changed = true;
          return { ...fence };
        },
      }),
    ),
    /inputs changed/,
  );
});
test('review: initial scope and fence observations cannot be mutated into a later success', async () => {
  const candidate = { ...scope },
    sharedFence = { ...fence };
  await assert.rejects(
    inspectAdmission(
      inputs({
        scope: candidate,
        readScope: async () => ({ ...candidate }),
        readFence: async () => sharedFence,
        readGroup: async (group) => {
          if (group === 'recovery-application') {
            candidate.sourceSha = 'changed';
            sharedFence.journalHash = 'changed';
          }
          return true;
        },
      }),
    ),
    /changed/,
  );
});
test('review: a null first failure is preserved while later failures settle', async () => {
  const later = Error('later');
  await inspectAdmission(
    inputs({
      readGroup: async (group) => {
        if (group === 'registry-verification') throw null;
        if (group === 'recovery-application') throw later;
        return true;
      },
    }),
  ).then(
    () => assert.fail('Expected rejection'),
    (error) => assert.equal(error, null),
  );
});
test('review: a fence callback cannot rewrite the expected input identity', async () => {
  const shared = { ...scope };
  await assert.rejects(
    inspectAdmission(
      inputs({
        scope: shared,
        readScope: async () => ({ ...shared }),
        readFence: async (_deadline, received) => {
          received.sourceSha = 'rewritten';
          shared.sourceSha = 'rewritten';
          return fence;
        },
      }),
    ),
    /inputs changed/,
  );
});

test('a group failure cancels siblings but preserves the cause when settlement is unconfirmed', async () => {
  const first = Object.freeze(Object.assign(new Error('original'), { admissionPhase: 'registry-verification' }));
  let settled = false;
  await assert.rejects(
    inspectAdmission(
      inputs({
        readGroup: async (group, context) => {
          if (group === 'registry-verification') throw first;
          if (group === 'recovery-application') {
            if (!context.signal.aborted)
              await new Promise((resolve) => context.signal.addEventListener('abort', resolve, { once: true }));
            settled = true;
            throw operatorReadUnsettled(undefined, group);
          }
          return true;
        },
      }),
    ),
    (error) => {
      assert.equal(error.code, 'OPERATOR_READ_UNSETTLED');
      assert.equal(error.cause, first);
      assert.equal(error.readerFailure.phase, 'registry-verification');
      assert.equal(error.readerFailure.settlement, 'unconfirmed');
      assert.equal(settled, true);
      return true;
    },
  );
});

test('phase starts are recorded before a read stalls and diagnostic failures cannot change the result', async () => {
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  const log = [];
  const run = inspectAdmission(
    inputs({
      readFence: async () => {
        await held;
        return fence;
      },
      trace: (phase, detail) => {
        log.push({ phase, ...detail });
      },
    }),
  );
  await flush();
  assert.ok(log.some((row) => row.phase === 'fence-before' && row.state === 'begin'));
  assert.ok(!log.some((row) => row.phase === 'fence-before' && row.state === 'complete'));
  release();
  assert.deepEqual(await run, { inspectionPassed: true });
  assert.deepEqual(
    await inspectAdmission(
      inputs({
        trace: () => {
          throw Error('diagnostic write failed');
        },
      }),
    ),
    { inspectionPassed: true },
  );
});
