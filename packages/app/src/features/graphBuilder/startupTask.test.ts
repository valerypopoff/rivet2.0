import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { waitForGraphBuilderStartupTask } from './startupTask.js';

test('startup releases an abandoned task and observes its late rejection, even when already canceled', async () => {
  for (const alreadyCanceled of [false, true]) {
    const controller = new AbortController();
    if (alreadyCanceled) controller.abort();
    const task = Promise.withResolvers<never>();
    const waiting = waitForGraphBuilderStartupTask(task.promise, controller.signal);
    if (!alreadyCanceled) controller.abort();
    assert.deepEqual(await waiting, { status: 'aborted' });

    task.reject(new Error('late provider failure'));
    await setImmediate();
  }
});

test('startup wait preserves successful values and task failures before cancellation', async () => {
  assert.deepEqual(
    await waitForGraphBuilderStartupTask(Promise.resolve({ setting: 'value' }), new AbortController().signal),
    {
      status: 'completed',
      value: { setting: 'value' },
    },
  );

  await assert.rejects(
    waitForGraphBuilderStartupTask(Promise.reject(new Error('settings failed')), new AbortController().signal),
    /settings failed/,
  );
});
