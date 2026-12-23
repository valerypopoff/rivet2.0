import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { waitForGraphBuilderTask } from './sessionTask.js';

test('a session releases an abandoned task and observes its late rejection, even when already canceled', async () => {
  for (const alreadyCanceled of [false, true]) {
    const controller = new AbortController();
    if (alreadyCanceled) controller.abort();
    const task = Promise.withResolvers<never>();
    const waiting = waitForGraphBuilderTask(task.promise, controller.signal);
    if (!alreadyCanceled) controller.abort();
    await assert.rejects(waiting, { name: 'AbortError' });

    task.reject(new Error('late provider failure'));
    await setImmediate();
  }
});

test('the session wait preserves successful values and task failures before cancellation', async () => {
  assert.deepEqual(await waitForGraphBuilderTask(Promise.resolve({ setting: 'value' }), new AbortController().signal), {
    setting: 'value',
  });

  await assert.rejects(
    waitForGraphBuilderTask(Promise.reject(new Error('settings failed')), new AbortController().signal),
    /settings failed/,
  );
});
