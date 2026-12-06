import assert from 'node:assert/strict';
import test from 'node:test';
import { checkHaBrowserAction } from './lib/ha-browser-actions.mjs';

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
