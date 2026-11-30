import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import type { Pool } from 'pg';
import { WebSocketServer, type WebSocket } from 'ws';
import { createRivetWebAppWebSocketGateway, type RivetWebAppServerMessage } from '@valerypopoff/rivet2-node';
import { createPublishedExecutionAdmission } from '../../published-execution-admission.js';
import { ManagedCodeRunner } from '../../runtime-libraries/managed-code-runner.js';
import { createPostgresRivetWebAppRunStore } from '../../web-app-action-run-store.js';
import { isolationFixture } from '../../scripts/hosted-isolation/fixtures.js';
import { listenTestServer } from './http-server-harness.js';
import { closeWebSocket, connectWebSocket, waitForWebSocketMessages } from './websocket-harness.js';

/** Real database-clock expiry and real authored Code; no elapsed-time guess
 * determines whether the old processor still owns the only admission slot. */
export async function verifyWebAppPhysicalOwnershipContract(pool: Pool): Promise<void> {
  const store = createPostgresRivetWebAppRunStore(pool);
  const admission = createPublishedExecutionAdmission({ mode: 'enforce', maxActiveRuns: 1, retryAfterSeconds: 1 });
  const marker = new Int32Array(new SharedArrayBuffer(2 * Int32Array.BYTES_PER_ELEMENT));
  let resumeRenewal!: () => void;
  const renewalGate = new Promise<void>((resolve) => {
    resumeRenewal = resolve;
  });
  let renewalStarted = false;
  let holdRecovery = false;
  let recoveryStarted = false;
  let aborted = false;
  let resumeRecovery!: () => void;
  const recoveryGate = new Promise<void>((resolve) => {
    resumeRecovery = resolve;
  });
  const project = isolationFixture(`const marker = new Int32Array(context.hold.value);
        Atomics.store(marker, 0, 1);
        while (!Atomics.load(marker, 1)) await new Promise(resolve => setTimeout(resolve, 5));
        return { result: inputs.input };`);
  const until = async (predicate: () => boolean | Promise<boolean>) => {
    const deadline = performance.now() + 5_000;
    while (!(await predicate())) {
      assert.ok(performance.now() < deadline, 'Web-app physical ownership condition timed out');
      await delay(5);
    }
  };
  const gateway = createRivetWebAppWebSocketGateway({
    hostId: `physical-ownership-${randomUUID()}`,
    maxActiveRunsPerScope: 1,
    leaseDurationMs: 500,
    leaseRenewIntervalMs: 20,
    runStore: {
      ...store,
      async renewRunLeases(...args) {
        if (args[1].length) {
          renewalStarted = true;
          await renewalGate;
        }
        return store.renewRunLeases(...args);
      },
      async interruptExpiredRuns(error) {
        if (holdRecovery) {
          recoveryStarted = true;
          await recoveryGate;
        }
        return store.interruptExpiredRuns(error);
      },
    },
  });
  const server = http.createServer();
  const sockets = new WebSocketServer({ server });
  sockets.on('connection', (socket) =>
    gateway.handleConnection(socket, {
      project,
      uiGraph: Object.values(project.uiGraphs!)[0]!,
      revisionKey: 'fixture',
      ownerScope: `physical-owner:${project.metadata.id}`,
      createProcessorOptions: {
        codeRunner: new ManagedCodeRunner('.', { prepareRuntimeLibraries: async () => null }),
        context: { hold: { type: 'any', value: marker.buffer } },
      },
      onProcessorPrepared({ processor }) {
        processor.on('abort', () => {
          aborted = true;
        });
      },
      acquireRunPermit() {
        const decision = admission.acquire('web-app-action');
        assert.equal(decision.kind, 'accepted');
        if (decision.kind !== 'accepted') throw new Error('Admission unexpectedly rejected the first action');
        return decision.permit;
      },
    }),
  );
  const listener = await listenTestServer(server);
  let client: WebSocket | undefined;
  const startMessage = (requestId: string) => ({
    type: 'action.start',
    requestId,
    componentId: 'run',
    revisionKey: 'fixture',
    state: { input: 'Hello' },
  });
  const waitFor = async (type: RivetWebAppServerMessage['type']): Promise<RivetWebAppServerMessage> => {
    assert.ok(client);
    const messages = await waitForWebSocketMessages(client, [type], {
      parser(raw) {
        const message = JSON.parse(raw.toString()) as RivetWebAppServerMessage;
        return { message: message.type, data: message };
      },
    });
    return messages.find((message) => message.message === type)!.data as RivetWebAppServerMessage;
  };
  try {
    client = await connectWebSocket(listener.baseUrl.replace('http:', 'ws:'));
    const ready = waitFor('server.ready');
    client.send(JSON.stringify({ type: 'client.hello', protocolVersion: 1 }));
    await ready;
    const accepting = waitFor('action.accepted');
    client.send(JSON.stringify(startMessage(`physical-owner-${randomUUID()}`)));
    const accepted = await accepting;
    assert.equal(accepted.type, 'action.accepted');
    if (accepted.type !== 'action.accepted') throw new Error('Action was not accepted');
    await until(() => Atomics.load(marker, 0) === 1);
    await until(() => renewalStarted);
    await until(
      async () =>
        (
          await pool.query(
            'SELECT lease_expires_at < clock_timestamp() AS expired FROM web_app_action_runs WHERE run_id = $1',
            [accepted.runId],
          )
        ).rows[0]?.expired === true,
    );
    const interrupted = waitFor('action.interrupted');
    holdRecovery = true;
    resumeRenewal();
    await until(() => recoveryStarted && aborted);
    assert.equal(gateway.getActiveRunCount(), 1);
    assert.equal(admission.getSnapshot().activeRuns, 1);
    resumeRecovery();
    const interruption = await interrupted;
    assert.equal(interruption.type === 'action.interrupted' && interruption.runId, accepted.runId);
    assert.equal((await store.getRun(accepted.runId))?.status, 'interrupted');
    assert.equal(gateway.getActiveRunCount(), 1);
    assert.equal(admission.getSnapshot().activeRuns, 1);
    const rejecting = waitFor('action.rejected');
    const replacementRequestId = `must-not-replace-${randomUUID()}`;
    client.send(JSON.stringify(startMessage(replacementRequestId)));
    const rejection = await rejecting;
    assert.equal(rejection.type === 'action.rejected' && rejection.requestId, replacementRequestId);
    assert.equal(rejection.type === 'action.rejected' && rejection.error, 'Too many active web app actions.');
    Atomics.store(marker, 1, 1);
    await until(() => gateway.getActiveRunCount() === 0);
    assert.equal(admission.getSnapshot().activeRuns, 0);
  } finally {
    Atomics.store(marker, 1, 1);
    resumeRenewal();
    resumeRecovery();
    try {
      await gateway.dispose({ interrupt: true });
    } finally {
      if (client) closeWebSocket(client);
      for (const socket of sockets.clients) closeWebSocket(socket);
      await new Promise<void>((resolve) => sockets.close(() => resolve()));
      await listener.close();
    }
  }
}
