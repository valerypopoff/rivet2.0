import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Request, Response } from 'express';
import { ownReferenceRecoveryRequest } from '../routes/workflows/reference-recovery-http.js';
import { createDeferred } from './helpers/managed-backend-harness.js';
import { ReferenceRecoveryAdmission } from '../routes/workflows/managed/reference-recovery.js';

test(
  'a complete POST body retains ownership; a disconnected response cancels immediately',
  { timeout: 10_000 },
  async () => {
    for (const disconnect of [false, true]) {
      const bodyRead = createDeferred<ReturnType<typeof ownReferenceRecoveryRequest>>();
      const finish = createDeferred<void>();
      const cancelled = createDeferred<void>();
      const server = http.createServer(async (req, res) => {
        const owner = ownReferenceRecoveryRequest(req as Request, res as Response, () => true);
        owner.signal.addEventListener('abort', () => cancelled.resolve(), { once: true });
        for await (const _chunk of req) {
          /* Receive the ordinary JSON body. */
        }
        bodyRead.resolve(owner);
        await finish.promise;
        owner.cleanup();
        if (!res.destroyed) res.end('{}');
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const request = http.request(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const completed = new Promise<void>((resolve) => {
        request.on('response', (response) => {
          response.resume();
          response.on('end', resolve);
        });
        request.on('error', () => resolve());
      });
      request.end('{"kind":"references"}');
      try {
        const owner = await bodyRead.promise;
        assert.equal(owner.signal.aborted, false, 'Normal request close after the full body must not cancel work');
        if (disconnect) {
          request.destroy(new Error('fixture disconnect'));
          await cancelled.promise;
          assert.equal(owner.signal.aborted, true);
        }
        finish.resolve();
        await completed;
      } finally {
        finish.resolve();
        request.destroy();
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    }
  },
);
test('admission has no queue, charges failures and preserves its one-minute start rate', () => {
  const gate = new ReferenceRecoveryAdmission();
  assert.equal(gate.enter(0), undefined);
  assert.equal(gate.enter(61_000), 'busy');
  gate.active = false;
  assert.equal(gate.enter(59_999), 'cooldown');
  assert.equal(gate.enter(60_000), undefined);
});
