import assert from 'node:assert/strict';
import test from 'node:test';
import { assertHaBrowserOwners, checkHaBrowserAction } from './lib/ha-browser-actions.mjs';

test('an uncertain browser action is diagnosed once without replay or replacing its original error', async () => {
  let attempts = 0,
    reads = 0;
  const original = Error('click reply lost');
  const page = {
    locator: () => ({
      evaluate: async () => {
        reads++;
        return { enabled: false, busy: true };
      },
    }),
  };
  await assert.rejects(
    checkHaBrowserAction(page, 'start-post-save-run', () => {
      attempts++;
      throw original;
    }),
    (error) => error === original,
  );
  assert.equal(attempts, 1);
  assert.equal(reads, 1);
  assert.deepEqual(original.haBrowserAction, { step: 'start-post-save-run', controls: { enabled: false, busy: true } });
  const unavailable = Error('read failed');
  await assert.rejects(
    checkHaBrowserAction(
      {
        locator() {
          throw Error('page closed');
        },
      },
      'save-retained-project',
      () => {
        throw unavailable;
      },
    ),
    (error) => error === unavailable,
  );
  assert.equal(unavailable.haBrowserAction.controls.unavailable, true);
  await assert.rejects(checkHaBrowserAction(page, 'unknown', () => assert.fail('unknown step must not run')));
});

test('browser execution owners resolve pod UIDs and process incarnations rather than reusing a StatefulSet name', () => {
  const pod = (uid) => ({
    metadata: { name: 'backend-0', uid, labels: { 'app.kubernetes.io/component': 'backend' } },
    status: { conditions: [{ type: 'Ready', status: 'True' }] },
  });
  const first = { owner: 'backend-0', incarnation: '11111111-1111-4111-8111-111111111111' };
  const next = { owner: 'backend-0', incarnation: '22222222-2222-4222-8222-222222222222' };
  assert.deepEqual(assertHaBrowserOwners([pod('old')], [pod('new')], first, next), {
    originalPodUid: 'old',
    nextPodUid: 'new',
  });
  assertHaBrowserOwners([pod('old')], [pod('old')], first, first); // A web-only update need not replace the backend.
  assert.throws(() => assertHaBrowserOwners([pod('old')], [pod('new')], first, first), /old process route/);
  for (const change of [
    (p) => {
      p.metadata.name = 'foreign';
    },
    (p) => {
      p.metadata.labels['app.kubernetes.io/component'] = 'web';
    },
    (p) => {
      p.metadata.deletionTimestamp = '2026-12-06T00:00:00Z';
    },
    (p) => {
      p.status.conditions[0].status = 'False';
    },
  ]) {
    const invalid = pod('new');
    change(invalid);
    assert.throws(() => assertHaBrowserOwners([pod('old')], [invalid], first, next));
  }
});
