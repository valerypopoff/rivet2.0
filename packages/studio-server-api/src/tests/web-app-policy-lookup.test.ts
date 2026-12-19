import { strict as assert } from 'node:assert';
import test from 'node:test';

import { matchesWebAppBinding } from '../routes/workflows/web-app-access.js';
import {
  createWebAppSocketPolicyLookupCoordinator,
  createWebAppSocketPolicyRecheckScheduler,
} from '../web-app-action-websocket.js';
import { createDeferred } from './helpers/managed-backend-harness.js';

test('republishing cannot grant new visitors access to a previous revision cached under the same app ID', () => {
  const policy = {
    projectVirtualPath: '/reader',
    uiGraphId: 'reader',
    bindingId: 'app-1',
    publishedRevisionKey: 'new',
    allowedEmails: ['*@*'],
  };
  const cached = {
    projectVirtualPath: policy.projectVirtualPath,
    webAppBindingId: policy.bindingId,
    webAppUiGraphId: policy.uiGraphId,
    revisionKey: 'old',
  };
  assert.equal(matchesWebAppBinding(policy, cached, 'published'), false);
  assert.equal(matchesWebAppBinding(policy, cached, 'pinned'), true);
  assert.equal(matchesWebAppBinding(policy, cached, 'latest'), true);
  assert.equal(matchesWebAppBinding({ ...policy, bindingId: 'app-2' }, cached, 'pinned'), false);
});

test('web-app socket policy lookups share background reads but never reuse them for fresh commands', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const lookups = createWebAppSocketPolicyLookupCoordinator(1, 100);
  t.after(() => lookups.dispose());
  const first = createDeferred<string>();
  let reads = 0;

  const background = lookups.read('app', async () => {
    reads += 1;
    return first.promise;
  });
  const shared = lookups.read('app', async () => {
    reads += 1;
    return 'unexpected';
  });

  assert.strictEqual(shared, background);
  await assert.rejects(() => lookups.read('app', async () => 'fresh', { fresh: true }), /capacity is exhausted/);
  assert.equal(reads, 1);

  first.resolve('current');
  assert.equal(await background, 'current');
  assert.equal(await lookups.read('app', async () => 'fresh', { fresh: true }), 'fresh');
});

test('timed-out policy lookups retain their slot until the underlying read settles', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const lookups = createWebAppSocketPolicyLookupCoordinator(1, 10);
  t.after(() => lookups.dispose());
  const first = createDeferred<string>();
  const pending = lookups.read('app', () => first.promise);

  const timedOut = assert.rejects(() => pending, /timed out/);
  t.mock.timers.tick(9);
  await assert.rejects(() => lookups.read('other-app', async () => 'unexpected'), /capacity is exhausted/);
  t.mock.timers.tick(1);
  await timedOut;
  await assert.rejects(
    () => lookups.read('other-app', async () => 'unexpected', { fresh: true }),
    /capacity is exhausted/,
  );

  first.resolve('late');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(await lookups.read('other-app', async () => 'available', { fresh: true }), 'available');
});

test('rechecks survive a failing subscriber and stop as sockets unsubscribe', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const scheduler = createWebAppSocketPolicyRecheckScheduler(5);
  const failing = t.mock.fn(() => {
    throw new Error('simulated socket failure');
  });
  const healthy = t.mock.fn();
  const stopFailing = scheduler.subscribe(failing);
  const stopHealthy = scheduler.subscribe(healthy);
  const counts = () => [failing.mock.callCount(), healthy.mock.callCount()];

  t.mock.timers.tick(4);
  assert.deepEqual(counts(), [0, 0]);
  t.mock.timers.tick(6);
  assert.deepEqual(counts(), [2, 2]);
  stopFailing();
  t.mock.timers.tick(5);
  assert.deepEqual(counts(), [2, 3]);
  stopHealthy();
  t.mock.timers.tick(10_000);
  assert.deepEqual(counts(), [2, 3]);
});
