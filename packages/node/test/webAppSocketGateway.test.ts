import { strict as assert } from 'node:assert';
import { once } from 'node:events';
import { afterEach, describe, it } from 'node:test';
import WebSocket, { WebSocketServer } from 'ws';
import { WebAppParentCalls } from '../src/webAppParentCalls.js';
import {
  ExecutionRecorder,
  startDebuggerServer,
  type GraphProcessor,
  createInMemoryRivetWebAppRunCoordinator,
  createInMemoryRivetWebAppRunStore,
  createRivetWebAppWebSocketGateway,
  getUiGraphChatMessagesStateKey,
  prepareRivetWebAppAction,
  RivetWebAppActionHttpError,
  type Project,
  type RivetKnowledgeStore,
  type RivetWebAppServerMessage,
} from '../src/index.js';
import {
  encodeRivetWebAppStorageBinaryFrame,
  RIVET_WEB_APP_BROWSER_STORAGE_RPC_CAPABILITY,
} from '@valerypopoff/rivet2-core/web-app-runtime';
import {
  makeExternalStatusProject,
  makeKnowledgeStatusProject,
  makeStoredValueProject,
  makeWebAppProject,
} from './webAppFixtures.js';
import {
  closeWebAppTestHarnesses,
  collectWebAppSocketMessages as collectMessages,
  createWebAppSocketHarness as createHarness,
  makeWebAppStartMessage as makeStartMessage,
  trackWebAppTestSocket,
  waitForWebAppSocketClose as waitForClose,
} from './webAppTestHarness.js';
const TEST_LEASE_ID = 'test-lease';

function activeLease(leaseId = TEST_LEASE_ID, leaseDurationMs = 60_000) {
  return { leaseDurationMs, leaseId };
}

afterEach(closeWebAppTestHarnesses);

void describe('Rivet web app WebSocket gateway', () => {
  void it('does not dispatch client frames after host authorization is revoked', async () => {
    let allowed = true;
    let starts = 0;
    const harness = await createHarness(makeWebAppProject(), () => { starts++; }, {}, { isAuthorized: () => allowed });
    const socket = await harness.connect();
    allowed = false;
    const closed = waitForClose(socket);
    socket.send(JSON.stringify(makeStartMessage('revoked')));
    await closed;
    assert.equal(starts, 0);
    assert.equal(harness.gateway.getActiveRunCount(), 0);
  });
  void it('closes a socket before starting an action when its fresh authorization is revoked', async () => {
    let starts = 0;
    const harness = await createHarness(makeWebAppProject(), () => { starts++; }, {}, {
      authorizeOperation: async () => 'revoked',
    });
    const socket = await harness.connect();
    const closed = waitForClose(socket);
    socket.send(JSON.stringify(makeStartMessage('revoked-by-current-policy')));
    const close = await closed;

    assert.equal(close.code, 1008);
    assert.equal(starts, 0);
    assert.equal(harness.gateway.getActiveRunCount(), 0);
  });
  for (const [operation, message] of [
    ['action-cancel', { type: 'action.cancel', runId: 'run-that-must-not-be-touched' }],
    ['run-resume', { type: 'run.resume', runId: 'run-that-must-not-be-attached', lastSequence: 0 }],
  ] as const) {
    void it(`closes a socket before ${operation} when its fresh authorization is revoked`, async () => {
      const observedOperations: string[] = [];
      const harness = await createHarness(makeWebAppProject(), undefined, {}, {
        authorizeOperation: async (actualOperation) => {
          observedOperations.push(actualOperation);
          return 'revoked';
        },
      });
      const socket = await harness.connect();
      const closed = waitForClose(socket);
      socket.send(JSON.stringify(message));
      const close = await closed;

      assert.equal(close.code, 1008);
      assert.deepEqual(observedOperations, [operation]);
      assert.equal(harness.gateway.getActiveRunCount(), 0);
    });
  }
  void it('uses a temporary-unavailability close when fresh authorization cannot be read', async () => {
    const harness = await createHarness(makeWebAppProject(), undefined, {}, {
      authorizeOperation: async () => 'unavailable',
    });
    const socket = await harness.connect();
    const closed = waitForClose(socket);
    socket.send(JSON.stringify(makeStartMessage('authorization-unavailable')));
    const close = await closed;

    assert.equal(close.code, 1013);
    assert.equal(harness.gateway.getActiveRunCount(), 0);
  });
  void it('does not use a stale successful authorization after policy revocation wins its async race', async () => {
    const authorization = createDeferred<'authorized'>();
    let authorizeStarted!: () => void;
    const authorizeStartedPromise = new Promise<void>((resolve) => {
      authorizeStarted = resolve;
    });
    let notifyPolicyRevocation: (() => void) | undefined;
    let starts = 0;
    const harness = await createHarness(makeWebAppProject(), () => { starts += 1; }, {}, {
      async authorizeOperation() {
        authorizeStarted();
        return authorization.promise;
      },
      onPolicyRevoked(listener) {
        notifyPolicyRevocation = listener;
        return () => {
          if (notifyPolicyRevocation === listener) notifyPolicyRevocation = undefined;
        };
      },
    });
    const socket = await harness.connect();
    const closed = waitForClose(socket);

    socket.send(JSON.stringify(makeStartMessage('stale-authorize-race')));
    await authorizeStartedPromise;
    assert.ok(notifyPolicyRevocation);
    notifyPolicyRevocation();
    authorization.resolve('authorized');

    assert.equal((await closed).code, 1008);
    assert.equal(starts, 0);
    assert.equal(harness.gateway.getActiveRunCount(), 0);
  });
  void it('rechecks authorization before accepting an action delayed by admission', async () => {
    let authorization: 'authorized' | 'policy-revoked' = 'authorized';
    let releasePermit!: () => void;
    let permitRequested!: () => void;
    const permit = new Promise<void>((resolve) => { releasePermit = resolve; });
    const requested = new Promise<void>((resolve) => { permitRequested = resolve; });
    let starts = 0;
    const harness = await createHarness(makeWebAppProject(), () => { starts += 1; }, {}, {
      authorizeOperation: async () => authorization,
      async acquireRunPermit() {
        permitRequested();
        await permit;
        return { release() {} };
      },
    });
    const socket = await harness.connect();
    const closed = waitForClose(socket);

    socket.send(JSON.stringify(makeStartMessage('revoked-during-admission')));
    await requested;
    authorization = 'policy-revoked';
    releasePermit();

    assert.equal((await closed).code, 1008);
    assert.equal(starts, 0);
    assert.equal(harness.gateway.getActiveRunCount(), 0);
  });
  void it('does not prepare an action when its policy is revoked during durable run creation', async () => {
    const baseStore = createInMemoryRivetWebAppRunStore();
    let authorization: 'authorized' | 'policy-revoked' = 'authorized';
    let permitReleases = 0;
    let releaseCreate!: () => void;
    let createStarted!: () => void;
    const createGate = new Promise<void>((resolve) => {
      releaseCreate = resolve;
    });
    const createStartedPromise = new Promise<void>((resolve) => {
      createStarted = resolve;
    });
    const delayedStore = {
      ...baseStore,
      async createRun(...args: Parameters<typeof baseStore.createRun>) {
        const result = await baseStore.createRun(...args);
        createStarted();
        await createGate;
        return result;
      },
    };
    let starts = 0;
    const harness = await createHarness(makeWebAppProject(), () => { starts += 1; }, { runStore: delayedStore }, {
      authorizeOperation: async () => authorization,
      acquireRunPermit() {
        return { release: () => { permitReleases += 1; } };
      },
    });
    const socket = await harness.connect();
    const closed = waitForClose(socket);

    socket.send(JSON.stringify(makeStartMessage('revoked-during-durable-creation')));
    await createStartedPromise;
    authorization = 'policy-revoked';
    releaseCreate();

    assert.equal((await closed).code, 1008);
    // The authorization close occurs before the setup cleanup writes the
    // durable interruption event; yield once for that independent cleanup.
    await delay(0);
    const stored = await baseStore.getRunByRequestId('user:project:app:revision', 'revoked-during-durable-creation');
    assert.equal(stored?.status, 'interrupted');
    assert.equal(starts, 0);
    assert.equal(permitReleases, 1);
    assert.equal(harness.gateway.getActiveRunCount(), 0);
  });
  void it('lets an accepted browser-storage action finish without delivering its result after app-policy revocation', async () => {
    let notifyPolicyRevocation: (() => void) | undefined;
    const harness = await createHarness(makeStoredValueProject('get'), undefined, {}, {
      // The policy watcher is the only fresh authorization source in this
      // session. Its revocation must be authoritative even though this
      // callback would otherwise continue to return an older allow decision.
      authorizeOperation: async () => 'authorized',
      onPolicyRevoked(listener) {
        notifyPolicyRevocation = listener;
        return () => {
          if (notifyPolicyRevocation === listener) notifyPolicyRevocation = undefined;
        };
      },
    });
    const client = await harness.connect('owner', false);
    const messages = collectMessages(client);
    client.send(JSON.stringify({
      type: 'client.hello',
      protocolVersion: 1,
      capabilities: [RIVET_WEB_APP_BROWSER_STORAGE_RPC_CAPABILITY],
    }));
    await messages.next('server.ready');

    client.send(JSON.stringify({ ...makeStartMessage('accepted-before-revocation'), storageRpcVersion: 2 }));
    await messages.next('action.accepted');
    const storageGet = await messages.next('storage.get');
    notifyPolicyRevocation?.();
    notifyPolicyRevocation?.();

    client.send(JSON.stringify({ ...makeStartMessage('rejected-after-revocation'), storageRpcVersion: 2 }));
    const rejected = await messages.next('action.rejected');
    assert.equal(rejected.code, 'access_revoked');

    client.send(JSON.stringify({ type: 'action.cancel', runId: storageGet.runId }));
    const cancelRejected = await messages.next('run.rejected');
    assert.equal(cancelRejected.code, 'access_revoked');
    client.send(JSON.stringify({ type: 'run.resume', runId: storageGet.runId, lastSequence: 0 }));
    const resumeRejected = await messages.next('run.rejected');
    assert.equal(resumeRejected.code, 'access_revoked');

    const close = waitForClose(client);
    client.send(JSON.stringify({
      type: 'storage.transfer.start',
      requestId: storageGet.requestId,
      runId: storageGet.runId,
      storageSessionId: storageGet.storageSessionId,
      storageRequestId: storageGet.storageRequestId,
      transferId: crypto.randomUUID(),
      byteLength: 0,
      chunkCount: 0,
      found: false,
    }));
    assert.equal((await close).code, 1008);
    await assert.rejects(() => messages.next('action.completed', 50), /Timed out waiting/);
  });
  void it('does not replay a local run after publication access is revoked during its durable catch-up read', async () => {
    const held = makeHeldAction();
    const baseStore = createInMemoryRivetWebAppRunStore();
    let resumedRunId: string | undefined;
    let resumedRunReads = 0;
    let releaseCatchUpRead!: (run: Awaited<ReturnType<typeof baseStore.getRun>>) => void;
    let catchUpReadStarted!: () => void;
    const catchUpRead = new Promise<Awaited<ReturnType<typeof baseStore.getRun>>>((resolve) => {
      releaseCatchUpRead = resolve;
    });
    const catchUpReadStartedPromise = new Promise<void>((resolve) => {
      catchUpReadStarted = resolve;
    });
    const delayedStore = {
      ...baseStore,
      async getRun(runId: string) {
        if (runId !== resumedRunId) return baseStore.getRun(runId);
        resumedRunReads += 1;
        if (resumedRunReads === 2) {
          catchUpReadStarted();
          return catchUpRead;
        }
        return baseStore.getRun(runId);
      },
    };
    let notifyPolicyRevocation: (() => void) | undefined;
    const harness = await createHarness(held.project, undefined, {
      hostId: 'local-host',
      runStore: delayedStore,
    }, {
      createProcessorOptions: held.options,
      onPolicyRevoked(listener) {
        notifyPolicyRevocation = listener;
        return () => {
          if (notifyPolicyRevocation === listener) notifyPolicyRevocation = undefined;
        };
      },
    });
    const client = await harness.connect();
    const messages = collectMessages(client);

    try {
      client.send(JSON.stringify(makeStartMessage('local-replay-revocation-race')));
      const accepted = await messages.next('action.accepted');
      await held.started;
      resumedRunId = accepted.runId;
      client.send(JSON.stringify({ type: 'run.resume', runId: accepted.runId, lastSequence: 0 }));
      await messages.next('action.accepted');
      await catchUpReadStartedPromise;

      const running = await baseStore.getRun(accepted.runId);
      assert.ok(running);
      assert.ok(notifyPolicyRevocation);
      notifyPolicyRevocation();
      releaseCatchUpRead({
        ...running,
        events: [
          ...running.events,
          {
            type: 'action.progress',
            progress: { percent: 50 },
            requestId: accepted.requestId,
            runId: accepted.runId,
            sequence: running.lastSequence + 1,
          },
        ],
        lastSequence: running.lastSequence + 1,
      });

      await assert.rejects(() => messages.next('action.progress', 50), /Timed out waiting/);
    } finally {
      releaseCatchUpRead(undefined);
      held.release();
      await harness.gateway.dispose({ interrupt: true });
    }
  });
  void it('does not replay a local terminal result after publication access is revoked during resume lookup', async () => {
    const held = makeHeldAction();
    const baseStore = createInMemoryRivetWebAppRunStore();
    const replayRunId = 'local-terminal-replay-revocation-race';
    await baseStore.createRun({
      componentId: 'run-button',
      createdAt: Date.now(),
      hostId: 'local-host',
      ...activeLease(),
      ownerScope: 'user:project:app:revision',
      requestId: replayRunId,
      runId: replayRunId,
    });
    assert.ok(await baseStore.appendEvent(replayRunId, TEST_LEASE_ID, {
      type: 'action.accepted',
      requestId: replayRunId,
      runId: replayRunId,
    }));
    assert.ok(await baseStore.appendEvent(replayRunId, TEST_LEASE_ID, {
      type: 'action.completed',
      requestId: replayRunId,
      runId: replayRunId,
      statePatch: { result: 'must never be replayed' },
    }));

    let releaseLookup!: (run: Awaited<ReturnType<typeof baseStore.getRun>>) => void;
    let lookupStarted!: () => void;
    const lookup = new Promise<Awaited<ReturnType<typeof baseStore.getRun>>>((resolve) => {
      releaseLookup = resolve;
    });
    const lookupStartedPromise = new Promise<void>((resolve) => {
      lookupStarted = resolve;
    });
    const delayedStore = {
      ...baseStore,
      async getRun(runId: string) {
        if (runId !== replayRunId) return baseStore.getRun(runId);
        lookupStarted();
        return lookup;
      },
    };
    let notifyPolicyRevocation: (() => void) | undefined;
    // Keep a distinct accepted action active so policy revocation suppresses
    // the delayed replay without relying on socket closure as the assertion.
    const harness = await createHarness(held.project, undefined, {
      hostId: 'local-host',
      runStore: delayedStore,
    }, {
      createProcessorOptions: held.options,
      onPolicyRevoked(listener) {
        notifyPolicyRevocation = listener;
        return () => {
          if (notifyPolicyRevocation === listener) notifyPolicyRevocation = undefined;
        };
      },
    });
    const client = await harness.connect();
    const messages = collectMessages(client);

    try {
      client.send(JSON.stringify(makeStartMessage('accepted-action-keeps-local-terminal-socket-open')));
      await messages.next('action.accepted');
      await held.started;
      client.send(JSON.stringify({ type: 'run.resume', runId: replayRunId, lastSequence: 0 }));
      await lookupStartedPromise;
      assert.ok(notifyPolicyRevocation);
      notifyPolicyRevocation();
      releaseLookup(await baseStore.getRun(replayRunId));

      await assert.rejects(() => messages.next('action.completed', 50), /Timed out waiting/);
    } finally {
      releaseLookup(undefined);
      held.release();
      await harness.gateway.dispose({ interrupt: true });
    }
  });
  void it('does not attach an existing idempotent action after publication access is revoked during its lookup', async () => {
    const held = makeHeldAction();
    const baseStore = createInMemoryRivetWebAppRunStore();
    const requestId = 'duplicate-request-revocation-race';
    await baseStore.createRun({
      componentId: 'run-button',
      createdAt: Date.now(),
      hostId: 'local-host',
      ...activeLease(),
      ownerScope: 'user:project:app:revision',
      requestId,
      runId: requestId,
    });
    assert.ok(await baseStore.appendEvent(requestId, TEST_LEASE_ID, {
      type: 'action.accepted',
      requestId,
      runId: requestId,
    }));
    assert.ok(await baseStore.appendEvent(requestId, TEST_LEASE_ID, {
      type: 'action.completed',
      requestId,
      runId: requestId,
      statePatch: { result: 'must never be attached' },
    }));

    let releaseLookup!: (run: Awaited<ReturnType<typeof baseStore.getRunByRequestId>>) => void;
    let lookupStarted!: () => void;
    const lookup = new Promise<Awaited<ReturnType<typeof baseStore.getRunByRequestId>>>((resolve) => {
      releaseLookup = resolve;
    });
    const lookupStartedPromise = new Promise<void>((resolve) => {
      lookupStarted = resolve;
    });
    const delayedStore = {
      ...baseStore,
      async getRunByRequestId(...args: Parameters<typeof baseStore.getRunByRequestId>) {
        if (args[1] !== requestId) return baseStore.getRunByRequestId(...args);
        lookupStarted();
        return lookup;
      },
    };
    let notifyPolicyRevocation: (() => void) | undefined;
    const harness = await createHarness(held.project, undefined, {
      hostId: 'local-host',
      runStore: delayedStore,
    }, {
      createProcessorOptions: held.options,
      onPolicyRevoked(listener) {
        notifyPolicyRevocation = listener;
        return () => {
          if (notifyPolicyRevocation === listener) notifyPolicyRevocation = undefined;
        };
      },
    });
    const client = await harness.connect();
    const messages = collectMessages(client);

    try {
      client.send(JSON.stringify(makeStartMessage('accepted-action-keeps-duplicate-socket-open')));
      await messages.next('action.accepted');
      await held.started;
      client.send(JSON.stringify(makeStartMessage(requestId)));
      await lookupStartedPromise;
      assert.ok(notifyPolicyRevocation);
      notifyPolicyRevocation();
      releaseLookup(await baseStore.getRunByRequestId('user:project:app:revision', requestId));

      await assert.rejects(() => messages.next('action.completed', 50), /Timed out waiting/);
    } finally {
      releaseLookup(undefined);
      held.release();
      await harness.gateway.dispose({ interrupt: true });
    }
  });
  void it('does not forward a cross-host catch-up replay after publication access is revoked', async () => {
    const held = makeHeldAction();
    const baseStore = createInMemoryRivetWebAppRunStore();
    const remoteRunId = 'remote-replay-revocation-race';
    await baseStore.createRun({
      componentId: 'run-button',
      createdAt: Date.now(),
      hostId: 'remote-host',
      ...activeLease(),
      ownerScope: 'user:project:app:revision',
      requestId: 'remote-replay-revocation-race',
      runId: remoteRunId,
    });
    const remoteAccepted = await baseStore.appendEvent(remoteRunId, TEST_LEASE_ID, {
      type: 'action.accepted',
      requestId: 'remote-replay-revocation-race',
      runId: remoteRunId,
    });
    assert.ok(remoteAccepted);
    const remoteRunning = await baseStore.getRun(remoteRunId);
    assert.ok(remoteRunning);
    const remoteLatest = {
      ...remoteRunning,
      events: [
        ...remoteRunning.events,
        {
          type: 'action.progress' as const,
          progress: { percent: 50 },
          requestId: remoteRunning.requestId,
          runId: remoteRunId,
          sequence: remoteRunning.lastSequence + 1,
        },
        {
          type: 'action.completed' as const,
          requestId: remoteRunning.requestId,
          runId: remoteRunId,
          sequence: remoteRunning.lastSequence + 2,
          statePatch: { result: 'remote result' },
        },
      ],
      lastSequence: remoteRunning.lastSequence + 2,
      status: 'completed' as const,
    };
    let remoteRunReads = 0;
    let releaseGapRead!: (run: typeof remoteLatest) => void;
    let gapReadStarted!: () => void;
    const gapRead = new Promise<typeof remoteLatest>((resolve) => {
      releaseGapRead = resolve;
    });
    const gapReadStartedPromise = new Promise<void>((resolve) => {
      gapReadStarted = resolve;
    });
    const delayedStore = {
      ...baseStore,
      async getRun(runId: string) {
        if (runId !== remoteRunId) return baseStore.getRun(runId);
        remoteRunReads += 1;
        if (remoteRunReads === 3) {
          gapReadStarted();
          return gapRead;
        }
        return baseStore.getRun(runId);
      },
    };
    const baseCoordinator = createInMemoryRivetWebAppRunCoordinator();
    let remoteSubscription: Parameters<typeof baseCoordinator.subscribe>[0] | undefined;
    let disposedRemoteSubscriptions = 0;
    const coordinator = {
      ...baseCoordinator,
      async subscribe(subscription: Parameters<typeof baseCoordinator.subscribe>[0]) {
        if (subscription.runId !== remoteRunId) return baseCoordinator.subscribe(subscription);
        remoteSubscription = subscription;
        return {
          dispose() {
            disposedRemoteSubscriptions += 1;
          },
        };
      },
    };
    let notifyPolicyRevocation: (() => void) | undefined;
    const harness = await createHarness(held.project, undefined, {
      hostId: 'local-host',
      runCoordinator: coordinator,
      runStore: delayedStore,
    }, {
      createProcessorOptions: held.options,
      onPolicyRevoked(listener) {
        notifyPolicyRevocation = listener;
        return () => {
          if (notifyPolicyRevocation === listener) notifyPolicyRevocation = undefined;
        };
      },
    });
    const client = await harness.connect();
    const messages = collectMessages(client);

    try {
      // Keep this socket open after revocation so the test exercises delivery
      // suppression, rather than merely relying on a closed transport.
      client.send(JSON.stringify(makeStartMessage('accepted-action-keeps-socket-open')));
      await messages.next('action.accepted');
      await held.started;
      client.send(JSON.stringify({ type: 'run.resume', runId: remoteRunId, lastSequence: 0 }));
      await messages.next('action.accepted');
      await delay(0);
      assert.ok(remoteSubscription);
      remoteSubscription.onEvent(remoteLatest.events.at(-1)!);
      await gapReadStartedPromise;

      assert.ok(notifyPolicyRevocation);
      notifyPolicyRevocation();
      releaseGapRead(remoteLatest);

      await assert.rejects(() => messages.next('action.progress', 50), /Timed out waiting/);
      await assert.rejects(() => messages.next('action.completed', 50), /Timed out waiting/);
      assert.equal(disposedRemoteSubscriptions, 1);
    } finally {
      releaseGapRead(remoteLatest);
      held.release();
      await harness.gateway.dispose({ interrupt: true });
    }
  });
  void it('does not replay a remote terminal result after revocation during its post-subscription read', async () => {
    const held = makeHeldAction();
    const baseStore = createInMemoryRivetWebAppRunStore();
    const remoteRunId = 'remote-initial-replay-revocation-race';
    await baseStore.createRun({
      componentId: 'run-button',
      createdAt: Date.now(),
      hostId: 'remote-host',
      ...activeLease(),
      ownerScope: 'user:project:app:revision',
      requestId: remoteRunId,
      runId: remoteRunId,
    });
    assert.ok(await baseStore.appendEvent(remoteRunId, TEST_LEASE_ID, {
      type: 'action.accepted',
      requestId: remoteRunId,
      runId: remoteRunId,
    }));
    const remoteRunning = await baseStore.getRun(remoteRunId);
    assert.ok(remoteRunning);
    const remoteTerminal = {
      ...remoteRunning,
      events: [
        ...remoteRunning.events,
        {
          type: 'action.completed' as const,
          requestId: remoteRunId,
          runId: remoteRunId,
          sequence: remoteRunning.lastSequence + 1,
          statePatch: { result: 'must never be replayed' },
        },
      ],
      lastSequence: remoteRunning.lastSequence + 1,
      status: 'completed' as const,
    };
    let remoteReads = 0;
    let releaseInitialRead!: (run: typeof remoteTerminal) => void;
    let initialReadStarted!: () => void;
    const initialRead = new Promise<typeof remoteTerminal>((resolve) => {
      releaseInitialRead = resolve;
    });
    const initialReadStartedPromise = new Promise<void>((resolve) => {
      initialReadStarted = resolve;
    });
    const delayedStore = {
      ...baseStore,
      async getRun(runId: string) {
        if (runId !== remoteRunId) return baseStore.getRun(runId);
        remoteReads += 1;
        if (remoteReads === 2) {
          initialReadStarted();
          return initialRead;
        }
        return baseStore.getRun(runId);
      },
    };
    const baseCoordinator = createInMemoryRivetWebAppRunCoordinator();
    let disposed = 0;
    const coordinator = {
      ...baseCoordinator,
      async subscribe() {
        return { dispose: () => { disposed += 1; } };
      },
    };
    let notifyPolicyRevocation: (() => void) | undefined;
    const harness = await createHarness(held.project, undefined, {
      hostId: 'local-host',
      runCoordinator: coordinator,
      runStore: delayedStore,
    }, {
      createProcessorOptions: held.options,
      onPolicyRevoked(listener) {
        notifyPolicyRevocation = listener;
        return () => {
          if (notifyPolicyRevocation === listener) notifyPolicyRevocation = undefined;
        };
      },
    });
    const client = await harness.connect();
    const messages = collectMessages(client);

    try {
      client.send(JSON.stringify(makeStartMessage('accepted-action-keeps-remote-initial-socket-open')));
      await messages.next('action.accepted');
      await held.started;
      client.send(JSON.stringify({ type: 'run.resume', runId: remoteRunId, lastSequence: 0 }));
      await messages.next('action.accepted');
      await initialReadStartedPromise;
      assert.ok(notifyPolicyRevocation);
      notifyPolicyRevocation();
      releaseInitialRead(remoteTerminal);

      await assert.rejects(() => messages.next('action.completed', 50), /Timed out waiting/);
      assert.equal(disposed, 1);
    } finally {
      releaseInitialRead(remoteTerminal);
      held.release();
      await harness.gateway.dispose({ interrupt: true });
    }
  });
  void it('does not replay a cancellation result after publication access is revoked during its terminal lookup', async () => {
    const held = makeHeldAction();
    const baseStore = createInMemoryRivetWebAppRunStore();
    const remoteRunId = 'remote-cancel-revocation-race';
    await baseStore.createRun({
      componentId: 'run-button',
      createdAt: Date.now(),
      hostId: 'remote-host',
      ...activeLease(),
      ownerScope: 'user:project:app:revision',
      requestId: remoteRunId,
      runId: remoteRunId,
    });
    assert.ok(await baseStore.appendEvent(remoteRunId, TEST_LEASE_ID, {
      type: 'action.accepted',
      requestId: remoteRunId,
      runId: remoteRunId,
    }));
    let remoteReads = 0;
    let releaseTerminalRead!: (run: Awaited<ReturnType<typeof baseStore.getRun>>) => void;
    let terminalReadStarted!: () => void;
    const terminalRead = new Promise<Awaited<ReturnType<typeof baseStore.getRun>>>((resolve) => {
      releaseTerminalRead = resolve;
    });
    const terminalReadStartedPromise = new Promise<void>((resolve) => {
      terminalReadStarted = resolve;
    });
    const delayedStore = {
      ...baseStore,
      async getRun(runId: string) {
        if (runId !== remoteRunId) return baseStore.getRun(runId);
        remoteReads += 1;
        if (remoteReads === 2) {
          terminalReadStarted();
          return terminalRead;
        }
        return baseStore.getRun(runId);
      },
    };
    let notifyPolicyRevocation: (() => void) | undefined;
    const harness = await createHarness(held.project, undefined, {
      hostId: 'local-host',
      runStore: delayedStore,
    }, {
      createProcessorOptions: held.options,
      onPolicyRevoked(listener) {
        notifyPolicyRevocation = listener;
        return () => {
          if (notifyPolicyRevocation === listener) notifyPolicyRevocation = undefined;
        };
      },
    });
    const client = await harness.connect();
    const messages = collectMessages(client);

    try {
      client.send(JSON.stringify(makeStartMessage('accepted-action-keeps-cancel-socket-open')));
      await messages.next('action.accepted');
      await held.started;
      client.send(JSON.stringify({ type: 'action.cancel', runId: remoteRunId }));
      await terminalReadStartedPromise;
      assert.ok(notifyPolicyRevocation);
      notifyPolicyRevocation();
      assert.ok(await baseStore.appendEvent(remoteRunId, TEST_LEASE_ID, {
        type: 'action.completed',
        requestId: remoteRunId,
        runId: remoteRunId,
        statePatch: { result: 'must never be replayed after cancellation' },
      }));
      releaseTerminalRead(await baseStore.getRun(remoteRunId));

      await assert.rejects(() => messages.next('action.completed', 50), /Timed out waiting/);
      await assert.rejects(() => messages.next('action.cancelled', 50), /Timed out waiting/);
    } finally {
      releaseTerminalRead(undefined);
      held.release();
      await harness.gateway.dispose({ interrupt: true });
    }
  });
  void it('keeps a newer remote attachment when an older attachment settles late', async () => {
    const store = createInMemoryRivetWebAppRunStore();
    const runId = 'remote-replacement-ownership';
    await store.createRun({
      componentId: 'run-button',
      createdAt: Date.now(),
      hostId: 'remote-host',
      ...activeLease(),
      ownerScope: 'user:project:app:revision',
      requestId: 'remote-replacement-ownership',
      runId,
    });
    const accepted = await store.appendEvent(runId, TEST_LEASE_ID, {
      type: 'action.accepted',
      requestId: 'remote-replacement-ownership',
      runId,
    });
    assert.ok(accepted);

    const baseCoordinator = createInMemoryRivetWebAppRunCoordinator();
    const attachments: Parameters<typeof baseCoordinator.subscribe>[0][] = [];
    const disposals: number[] = [];
    const coordinator = {
      ...baseCoordinator,
      async subscribe(attachment: Parameters<typeof baseCoordinator.subscribe>[0]) {
        attachments.push(attachment);
        const attachmentIndex = attachments.length - 1;
        return { dispose: () => { disposals.push(attachmentIndex); } };
      },
    };
    const harness = await createHarness(makeWebAppProject(), undefined, {
      hostId: 'local-host',
      runCoordinator: coordinator,
      runStore: store,
    });
    const client = await harness.connect();
    const messages = collectMessages(client);

    client.send(JSON.stringify({ type: 'run.resume', runId, lastSequence: 0 }));
    await messages.next('action.accepted');
    await waitForCondition(() => attachments.length === 1);
    client.send(JSON.stringify({ type: 'run.resume', runId, lastSequence: 0 }));
    await messages.next('action.accepted');
    await waitForCondition(() => attachments.length === 2);
    await waitForCondition(() => disposals.includes(0));

    // This callback belongs to the superseded attachment. It must not close
    // attachment 1, which is still permitted to forward the next event.
    attachments[0]!.onUnavailable();
    attachments[1]!.onEvent({
      type: 'action.progress',
      progress: { message: 'new attachment remains live' },
      requestId: 'remote-replacement-ownership',
      runId,
      sequence: 2,
    });
    const progress = await messages.next('action.progress');
    assert.equal(progress.progress.message, 'new attachment remains live');

    await harness.gateway.dispose();
    await waitForCondition(() => disposals.includes(1));
    assert.deepEqual(disposals.sort(), [0, 1]);
  });
  void it('disposes a remote subscription that resolves after publication access is revoked', async () => {
    const store = createInMemoryRivetWebAppRunStore();
    const runId = 'remote-subscribe-revocation-race';
    await store.createRun({
      componentId: 'run-button',
      createdAt: Date.now(),
      hostId: 'remote-host',
      ...activeLease(),
      ownerScope: 'user:project:app:revision',
      requestId: 'remote-subscribe-revocation-race',
      runId,
    });
    const accepted = await store.appendEvent(runId, TEST_LEASE_ID, {
      type: 'action.accepted',
      requestId: 'remote-subscribe-revocation-race',
      runId,
    });
    assert.ok(accepted);

    const baseCoordinator = createInMemoryRivetWebAppRunCoordinator();
    const subscriptionDeferred = createDeferred<{ dispose(): void }>();
    let subscribeStarted = 0;
    let disposed = 0;
    const coordinator = {
      ...baseCoordinator,
      async subscribe() {
        subscribeStarted += 1;
        return subscriptionDeferred.promise;
      },
    };
    let notifyPolicyRevocation: (() => void) | undefined;
    const harness = await createHarness(makeWebAppProject(), undefined, {
      hostId: 'local-host',
      runCoordinator: coordinator,
      runStore: store,
    }, {
      onPolicyRevoked(listener) {
        notifyPolicyRevocation = listener;
        return () => {
          if (notifyPolicyRevocation === listener) notifyPolicyRevocation = undefined;
        };
      },
    });
    const client = await harness.connect();
    const messages = collectMessages(client);
    const closed = waitForClose(client);

    client.send(JSON.stringify({ type: 'run.resume', runId, lastSequence: 0 }));
    await messages.next('action.accepted');
    await waitForCondition(() => subscribeStarted === 1);
    assert.ok(notifyPolicyRevocation);
    notifyPolicyRevocation();
    assert.equal((await closed).code, 1008);

    subscriptionDeferred.resolve({ dispose: () => { disposed += 1; } });
    await waitForCondition(() => disposed === 1);
    await assert.rejects(() => messages.next('action.progress', 50), /Timed out waiting/);
    await harness.gateway.dispose();
  });
  void it('does not deliver an unavailable remote-run result after revocation during its store read', async () => {
    const baseStore = createInMemoryRivetWebAppRunStore();
    const runId = 'remote-unavailable-revocation-race';
    await baseStore.createRun({
      componentId: 'run-button',
      createdAt: Date.now(),
      hostId: 'remote-host',
      ...activeLease(),
      ownerScope: 'user:project:app:revision',
      requestId: 'remote-unavailable-revocation-race',
      runId,
    });
    const accepted = await baseStore.appendEvent(runId, TEST_LEASE_ID, {
      type: 'action.accepted',
      requestId: 'remote-unavailable-revocation-race',
      runId,
    });
    assert.ok(accepted);

    const unavailableRead = createDeferred<Awaited<ReturnType<typeof baseStore.getRun>>>();
    let runReads = 0;
    const store = {
      ...baseStore,
      async getRun(candidateRunId: string) {
        if (candidateRunId !== runId) return baseStore.getRun(candidateRunId);
        runReads += 1;
        return runReads === 2 ? unavailableRead.promise : baseStore.getRun(candidateRunId);
      },
    };
    const baseCoordinator = createInMemoryRivetWebAppRunCoordinator();
    let remoteAttachment: Parameters<typeof baseCoordinator.subscribe>[0] | undefined;
    let disposed = 0;
    const coordinator = {
      ...baseCoordinator,
      async subscribe(attachment: Parameters<typeof baseCoordinator.subscribe>[0]) {
        remoteAttachment = attachment;
        return { dispose: () => { disposed += 1; } };
      },
    };
    let notifyPolicyRevocation: (() => void) | undefined;
    const harness = await createHarness(makeWebAppProject(), undefined, {
      hostId: 'local-host',
      runCoordinator: coordinator,
      runStore: store,
    }, {
      onPolicyRevoked(listener) {
        notifyPolicyRevocation = listener;
        return () => {
          if (notifyPolicyRevocation === listener) notifyPolicyRevocation = undefined;
        };
      },
    });
    const client = await harness.connect();
    const messages = collectMessages(client);
    const closed = waitForClose(client);

    client.send(JSON.stringify({ type: 'run.resume', runId, lastSequence: 0 }));
    await messages.next('action.accepted');
    await waitForCondition(() => remoteAttachment != null);
    remoteAttachment!.onUnavailable();
    await waitForCondition(() => runReads === 2);
    assert.ok(notifyPolicyRevocation);
    notifyPolicyRevocation();
    unavailableRead.resolve(await baseStore.getRun(runId));

    assert.equal((await closed).code, 1008);
    await waitForCondition(() => disposed === 1);
    await assert.rejects(() => messages.next('run.rejected', 50), /Timed out waiting/);
    await harness.gateway.dispose();
  });
  void it('keeps an accepted action socket alive when a revoked remote lookup later fails', async () => {
    const baseStore = createInMemoryRivetWebAppRunStore();
    const runId = 'remote-lookup-failure-after-revocation';
    await baseStore.createRun({
      componentId: 'run-button',
      createdAt: Date.now(),
      hostId: 'remote-host',
      ...activeLease(),
      ownerScope: 'user:project:app:revision',
      requestId: 'remote-lookup-failure-after-revocation',
      runId,
    });
    const accepted = await baseStore.appendEvent(runId, TEST_LEASE_ID, {
      type: 'action.accepted',
      requestId: 'remote-lookup-failure-after-revocation',
      runId,
    });
    assert.ok(accepted);

    const unavailableRead = createDeferred<Awaited<ReturnType<typeof baseStore.getRun>>>();
    let remoteReads = 0;
    let unavailableReadStarted!: () => void;
    const unavailableReadStartedPromise = new Promise<void>((resolve) => {
      unavailableReadStarted = resolve;
    });
    const store = {
      ...baseStore,
      async getRun(candidateRunId: string) {
        if (candidateRunId !== runId) return baseStore.getRun(candidateRunId);
        remoteReads += 1;
        if (remoteReads === 3) {
          unavailableReadStarted();
          return unavailableRead.promise;
        }
        return baseStore.getRun(candidateRunId);
      },
    };
    const baseCoordinator = createInMemoryRivetWebAppRunCoordinator();
    let remoteAttachment: Parameters<typeof baseCoordinator.subscribe>[0] | undefined;
    let disposed = 0;
    const coordinator = {
      ...baseCoordinator,
      async subscribe(attachment: Parameters<typeof baseCoordinator.subscribe>[0]) {
        remoteAttachment = attachment;
        return { dispose: () => { disposed += 1; } };
      },
    };
    let notifyPolicyRevocation: (() => void) | undefined;
    const harness = await createHarness(makeWebAppProject({ delay: 1_000 }), undefined, {
      hostId: 'local-host',
      runCoordinator: coordinator,
      runStore: store,
    }, {
      onPolicyRevoked(listener) {
        notifyPolicyRevocation = listener;
        return () => {
          if (notifyPolicyRevocation === listener) notifyPolicyRevocation = undefined;
        };
      },
    });
    const client = await harness.connect();
    const messages = collectMessages(client);

    // Keep this local action active. Its accepted browser-storage exchange is
    // allowed to outlive publication revocation, so an unrelated late failure
    // in the remote result subscription must not close the socket with 1011.
    client.send(JSON.stringify(makeStartMessage('active-action-keeps-revoked-socket-open')));
    await messages.next('action.accepted');
    client.send(JSON.stringify({ type: 'run.resume', runId, lastSequence: 0 }));
    await messages.next('action.accepted');
    await waitForCondition(() => remoteAttachment != null && remoteReads >= 2);
    remoteAttachment!.onUnavailable();
    await unavailableReadStartedPromise;

    assert.ok(notifyPolicyRevocation);
    notifyPolicyRevocation();
    unavailableRead.reject(new Error('Remote run lookup failed after access was revoked.'));
    await delay(25);

    assert.equal(client.readyState, WebSocket.OPEN);
    assert.equal(disposed, 1);
    await harness.gateway.dispose();
  });
  void it('rejects unsafe resource-limit and host identity configuration', () => {
    assert.throws(() => createInMemoryRivetWebAppRunStore({ maxEventsPerRun: 1 }), /maxEventsPerRun/);
    assert.throws(() => createInMemoryRivetWebAppRunStore({ maxStoredRuns: 0 }), /maxStoredRuns/);
    assert.throws(() => createRivetWebAppWebSocketGateway({ hostId: '  ' }), /hostId cannot be blank/);
    assert.throws(() => createRivetWebAppWebSocketGateway({ maxMessageBytes: Number.NaN }), /maxMessageBytes/);
  });

  void it('requires the version handshake before accepting action messages', async () => {
    const harness = await createHarness(makeProject());
    const client = await harness.connect('owner', false);

    client.send(JSON.stringify(makeStartMessage('request-without-handshake')));
    const close = await waitForClose(client);

    assert.equal(close.code, 1002);
    assert.equal(harness.gateway.getActiveRunCount(), 0);
  });

  void it('acknowledges the connection only after validating the client handshake', async () => {
    const harness = await createHarness(makeProject());
    const client = await harness.connect('owner', false);
    const messages = collectMessages(client);

    client.send(JSON.stringify({ type: 'client.hello', protocolVersion: 1 }));
    const ready = await messages.next('server.ready');

    assert.equal(ready.protocolVersion, 1);
  });
  void it('negotiates browser-storage RPC v2 only when the client requests it', async () => {
    const protocolEvents: Array<{ type: string; version?: string }> = [];
    const harness = await createHarness(makeProject(), undefined, {
      browserStorageTransferTimeoutMs: 1_234,
      maxBrowserStorageActionBytes: 4096,
      maxBrowserStorageValueBytes: 2048,
      onBrowserStorageRpcEvent(event) {
        protocolEvents.push(event);
      },
    });
    const client = await harness.connect('owner', false);
    const messages = collectMessages(client);

    client.send(
      JSON.stringify({
        type: 'client.hello',
        protocolVersion: 1,
        capabilities: [RIVET_WEB_APP_BROWSER_STORAGE_RPC_CAPABILITY],
      }),
    );
    const ready = await messages.next('server.ready');

    assert.deepEqual(ready.capabilities, [RIVET_WEB_APP_BROWSER_STORAGE_RPC_CAPABILITY]);
    assert.deepEqual(ready.browserStorageRpcLimits, {
      maxActionBytes: 4096,
      maxValueBytes: 2048,
      transferTimeoutMs: 1_234,
    });

    client.send(JSON.stringify({ ...makeStartMessage('request-storage-rpc'), storageRpcVersion: 2 }));
    await messages.next('action.accepted');
    assert.deepEqual(protocolEvents, [{ type: 'protocol-negotiated', version: '2' }]);
  });
  void it('records the legacy browser-storage fallback selected by an old client', async () => {
    const protocolVersions: string[] = [];
    const harness = await createHarness(makeProject(), undefined, {
      onBrowserStorageRpcEvent(event) {
        if (event.type === 'protocol-negotiated') protocolVersions.push(event.version);
      },
    });
    const client = await harness.connect('owner', false);
    const messages = collectMessages(client);
    client.send(JSON.stringify({ type: 'client.hello', protocolVersion: 1 }));
    await messages.next('server.ready');
    client.send(JSON.stringify(makeStartMessage('request-legacy-storage')));
    await messages.next('action.accepted');
    assert.deepEqual(protocolVersions, ['legacy']);
  });

  void it('rejects an RPC-v2 action when the capability was not negotiated', async () => {
    const harness = await createHarness(makeProject());
    const client = await harness.connect();
    const messages = collectMessages(client);
    await messages.next('server.ready');

    client.send(
      JSON.stringify({ ...makeStartMessage('request-storage-rpc-without-capability'), storageRpcVersion: 2 }),
    );
    const rejected = await messages.next('action.rejected');

    assert.match(rejected.error, /was not negotiated/i);
  });

  void it('closes clients that never complete the protocol handshake', async () => {
    const harness = await createHarness(makeProject(), undefined, { handshakeTimeoutMs: 10 });
    const client = await harness.connect('owner', false);

    const close = await waitForClose(client);

    assert.equal(close.code, 1002);
    assert.match(close.reason.toString(), /handshake timed out/);
  });

  void it('streams progress and completion, then replays the same idempotent run', async () => {
    const project = makeProject();
    let starts = 0;
    const harness = await createHarness(project, () => {
      starts += 1;
    });
    const client = await harness.connect();
    const messages = collectMessages(client);

    client.send(JSON.stringify(makeStartMessage('request-1')));
    const accepted = await messages.next('action.accepted');
    const progress = await messages.next('action.progress');
    const completed = await messages.next('action.completed');

    assert.equal(progress.runId, accepted.runId);
    assert.deepEqual(progress.progress, { message: 'Preparing response', percent: 40 });
    assert.deepEqual(completed.statePatch, { result: 'Hello' });
    assert.equal(starts, 1);

    client.send(JSON.stringify(makeStartMessage('request-1')));
    const replayedAccepted = await messages.next('action.accepted');
    await messages.next('action.progress');
    const replayedCompleted = await messages.next('action.completed');

    assert.equal(replayedAccepted.runId, accepted.runId);
    assert.equal(replayedCompleted.runId, accepted.runId);
    assert.equal(starts, 1);
  });

  void it('adds an opted-in Chat response trace to protocol-v1 completion', async () => {
    const project = makeProject();
    const graphId = project.metadata.mainGraphId;
    project.graphs[graphId]!.nodes.push({
      data: { dataType: 'chat-message[]', id: 'history' },
      id: 'history-node' as never,
      title: 'History',
      type: 'graphInput',
      visualData: { x: 0, y: 120 },
    });
    const uiGraph = Object.values(project.uiGraphs!)[0]!;
    uiGraph.components = [
      {
        action: {
          graphId,
          historyInputId: 'history',
          responseOutputId: 'result',
          type: 'runGraph',
          userInputId: 'input',
        },
        allowResponseInspection: true,
        id: 'chat' as never,
        type: 'chat',
      },
    ];
    const harness = await createHarness(project);
    const client = await harness.connect();
    const messages = collectMessages(client);

    client.send(
      JSON.stringify({
        type: 'action.start',
        componentId: 'chat',
        requestId: 'request-trace',
        revisionKey: 'revision-1',
        state: {
          [getUiGraphChatMessagesStateKey('chat' as never)]: [{ content: 'Hello', role: 'user' }],
        },
      }),
    );
    await messages.next('action.accepted');
    await messages.next('action.progress');
    const completed = await messages.next('action.completed');

    assert.equal(completed.responseTrace?.schemaVersion, 1);
    assert.equal(completed.responseTrace?.scope, 'response');
    assert.equal(completed.responseTrace?.status, 'completed');
  });

  void it('honors a cancellation during initial authorization before a processor can start', async () => {
    const gate = createDeferred<void>();
    let starts = 0;
    const harness = await createHarness(
      makeWebAppProject(),
      () => {
        starts++;
      },
      {},
      {
        async authorizeOperation(operation) {
          if (operation === 'action-start') await gate.promise;
          return 'authorized';
        },
      },
    );
    const client = await harness.connect(undefined, true, ['cancel-request-v1']);
    const events = collectMessages(client);
    try {
      client.send(JSON.stringify(makeStartMessage('pending')));
      client.send(JSON.stringify({ type: 'action.cancelRequest', requestId: 'pending' }));
      client.send(JSON.stringify({ type: 'run.resume', runId: 'missing', lastSequence: 0 }));
      await events.next('run.rejected');
    } finally {
      gate.resolve();
    }
    const accepted = await events.next('action.accepted');
    assert.equal((await events.next('action.cancelled')).runId, accepted.runId);
    await waitForCondition(() => harness.gateway.getActiveRunCount() === 0);
    assert.equal(starts, 0);
  });

  void it('cancels by request ID only for the owning scope and never creates a missing run', async () => {
    const held = makeHeldAction();
    let starts = 0;
    const harness = await createHarness(
      held.project,
      () => {
        starts++;
      },
      {},
      { createProcessorOptions: held.options },
    );
    const client = await harness.connect();
    const events = collectMessages(client);
    const cancel = JSON.stringify({ type: 'action.cancelRequest', requestId: 'held' });
    try {
      client.send(JSON.stringify(makeStartMessage('held')));
      await events.next('action.accepted');
      await held.started;
      const other = await harness.connect('other', true, ['cancel-request-v1']);
      const otherEvents = collectMessages(other);
      other.send(cancel);
      other.send(JSON.stringify({ type: 'run.resume', runId: 'missing', lastSequence: 0 }));
      await otherEvents.next('run.rejected');
      assert.equal(held.signal?.aborted, false);
      const replacement = await harness.connect(undefined, true, ['cancel-request-v1']);
      replacement.send(JSON.stringify({ type: 'action.cancelRequest', requestId: 'missing' }));
      replacement.send(cancel);
      await events.next('action.cancelled');
      assert.equal(held.signal?.aborted, true);
      assert.equal(starts, 1);
    } finally {
      held.release();
    }
  });

  void it('rejects unnegotiated parent calls and advertises the configured message limit', async () => {
    const harness = await createHarness(makeExternalStatusProject('callParent'), undefined, { maxMessageBytes: 2345 });
    const client = await harness.connect(undefined, false);
    const events = collectMessages(client);
    client.send(JSON.stringify({ type: 'client.hello', protocolVersion: 1 }));
    assert.equal((await events.next('server.ready')).maxMessageBytes, 2345);
    client.send(JSON.stringify({ ...makeStartMessage('unsupported'), parentCalls: true }));
    assert.match((await events.next('action.rejected')).error, /not negotiated/);
  });

  void it('requires a live client or explicit handler at the User Input node', async (t) => {
    const project = makeExternalStatusProject();
    const graph = project.graphs[project.metadata.mainGraphId!]!;
    const prompt = graph.nodes.find((node) => node.type === 'externalCall')!;
    Object.assign(prompt, { type: 'userInput', data: { prompt: 'Question', useInput: false } });
    graph.connections = graph.connections.filter((edge) => edge.outputNodeId === prompt.id);
    graph.connections[0]!.outputId = 'output' as never;
    const harness = await createHarness(project);
    const client = await harness.connect();
    const events = collectMessages(client);
    client.send(JSON.stringify(makeStartMessage('prompt')));
    assert.match((await events.next('action.failed')).error, /User Input requires an interactive handler/);

    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    t.after(() => {
      for (const viewer of server.clients) viewer.terminate();
      server.close();
    });
    await once(server, 'listening');
    const remoteDebugger = startDebuggerServer({ server });
    const observed = await createHarness(project, undefined, {}, { createProcessorOptions: { remoteDebugger } });
    const unattended = await observed.connect();
    const unanswered = collectMessages(unattended);
    unattended.send(JSON.stringify(makeStartMessage('unattended')));
    assert.match((await unanswered.next('action.failed')).error, /User Input requires an interactive handler/);

    const interactive = await createHarness(
      project,
      undefined,
      {},
      {
        createProcessorOptions: {
          remoteDebugger,
          onUserInput: ({ callback }) => callback({ type: 'string[]', value: ['answer'] }),
        },
      },
    );
    const connected = await interactive.connect();
    const replies = collectMessages(connected);
    connected.send(JSON.stringify(makeStartMessage('interactive')));
    await replies.next('action.completed');

    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const viewer = new WebSocket(`ws://127.0.0.1:${address.port}`);
    await once(viewer, 'open');
    let prompts = 0;
    viewer.on('message', (raw) => {
      if (JSON.parse(raw.toString()).message !== 'userInput') return;
      if (++prompts === 2) return viewer.close();
      viewer.send(
        JSON.stringify({
          type: 'user-input',
          data: { nodeId: prompt.id, answers: { type: 'string[]', value: ['answer'] } },
        }),
      );
    });
    unattended.send(JSON.stringify(makeStartMessage('answered')));
    await unanswered.next('action.completed');
    unattended.send(JSON.stringify(makeStartMessage('viewer-left')));
    assert.match((await unanswered.next('action.failed', 5_000)).error, /User Input requires an interactive handler/);
    assert.equal(prompts, 2);
  });

  void it('bounds parent calls and releases pending requests on timeout and cancellation', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const controller = new AbortController();
    const calls = new WebAppParentCalls('run', () => true, controller.signal);
    await assert.rejects(calls.call('  '), /method name/);
    await assert.rejects(calls.call('getData', 'x'.repeat(512 * 1024)), /too large/);
    const timedOut = assert.rejects(calls.call('getData'), /timed out/);
    t.mock.timers.tick(30_000);
    await timedOut;
    const cancelled = assert.rejects(calls.call('getData'), /closed/);
    controller.abort();
    await cancelled;
    await assert.rejects(calls.call('getData'), /closed/);
  });

  void it('ends a pending parent call when the publication revokes access', async () => {
    let revoke!: () => void;
    const harness = await createHarness(
      makeExternalStatusProject('callParent'),
      undefined,
      {},
      {
        onPolicyRevoked(listener) {
          revoke = listener;
          return () => {};
        },
      },
    );
    const client = await harness.connect(undefined, true, ['parent-call-v1']);
    const messages = collectMessages(client);
    client.send(JSON.stringify({ ...makeStartMessage('parent-revoked'), parentCalls: true }));
    await messages.next('parent.request');
    const closed = waitForClose(client);
    revoke();
    assert.equal((await closed).code, 1008);
    assert.equal(harness.gateway.getActiveRunCount(), 0);
  });

  void it('keeps parent objects with type and value fields as plain data', async () => {
    const result = { type: 'control-flow-excluded', value: 'data' };
    const calls = new WebAppParentCalls(
      'run',
      (request) => {
        assert.equal(request.type, 'parent.request');
        calls.receive({ type: 'parent.response', runId: 'run', callId: request.callId, ok: true, result });
        return true;
      },
      new AbortController().signal,
    );
    assert.deepEqual(await calls.call('getData'), { type: 'object', value: result });
    calls.dispose();
  });

  void it('routes callParent replies only from the initiating socket and call', async () => {
    const harness = await createHarness(makeExternalStatusProject('callParent'));
    const client = await harness.connect(undefined, true, ['parent-call-v1']);
    const other = await harness.connect();
    const messages = collectMessages(client);
    client.send(JSON.stringify({ ...makeStartMessage('parent'), parentCalls: true, state: { prompt: 'getData' } }));
    const accepted = await messages.next('action.accepted');
    const request = await messages.next('parent.request');
    assert.equal(request.method, 'getData');
    assert.equal(request.runId, accepted.runId);
    const reply = { type: 'parent.response', runId: request.runId, callId: request.callId, ok: true };
    other.send(JSON.stringify({ ...reply, result: 'wrong socket' }));
    client.send(JSON.stringify({ ...reply, callId: 'unknown', result: 'wrong call' }));
    client.send(JSON.stringify({ ...reply, result: 'Chapter 5' }));
    const completed = await messages.next('action.completed');
    assert.deepEqual(completed.statePatch, { result: 'Chapter 5' });
    assert.equal(completed.sequence, accepted.sequence + 1);
  });

  void it('streams status messages sent by the setWebAppStatus external call', async () => {
    const harness = await createHarness(makeExternalStatusProject());
    const client = await harness.connect();
    const messages = collectMessages(client);

    client.send(JSON.stringify(makeStartMessage('request-status')));
    await messages.next('action.accepted');
    const progress = await messages.next('action.progress');
    const completed = await messages.next('action.completed');

    assert.deepEqual(progress.progress, { message: 'Hello' });
    assert.deepEqual(completed.statePatch, { result: 'Hello' });
  });

  void it('publishes foreground outputs before releasing an active async run slot', async () => {
    const project = makeWebAppProject();
    project.graphs[project.metadata.mainGraphId]!.nodes.push(
      {
        data: {},
        id: 'async-trigger' as never,
        title: 'Start Async Branch',
        type: 'startBackgroundBranch',
        visualData: { x: 200, y: 120 },
      } as never,
      {
        data: { functionName: 'waitForRelease', useErrorOutput: false, useFunctionNameInput: false },
        id: 'async-call' as never,
        title: 'Async side effect',
        type: 'externalCall',
        visualData: { x: 400, y: 120 },
      } as never,
    );
    project.graphs[project.metadata.mainGraphId]!.connections.push(
      {
        inputId: 'input1' as never,
        inputNodeId: 'async-trigger' as never,
        outputId: 'data' as never,
        outputNodeId: 'input-node' as never,
      },
      {
        inputId: 'arguments' as never,
        inputNodeId: 'async-call' as never,
        outputId: 'output1' as never,
        outputNodeId: 'async-trigger' as never,
      },
    );
    let releaseBranch!: () => void;
    let reportBranchStarted!: () => void;
    const branchRelease = new Promise<void>((resolve) => {
      releaseBranch = resolve;
    });
    const branchStarted = new Promise<void>((resolve) => {
      reportBranchStarted = resolve;
    });
    const baseRunStore = createInMemoryRivetWebAppRunStore();
    let completedRunId: string | undefined;
    let settleLeasePass!: (error?: Error) => void;
    const postCompletionLeasePass = new Promise<void>((resolve, reject) => {
      settleLeasePass = (error) => (error ? reject(error) : resolve());
    });
    let leasePassObserved = false;
    const runStore = {
      ...baseRunStore,
      async renewRunLeases(...args: Parameters<typeof baseRunStore.renewRunLeases>) {
        const terminalRunIdAtStart = completedRunId;
        const renewed = await baseRunStore.renewRunLeases(...args);
        if (terminalRunIdAtStart && !leasePassObserved) {
          leasePassObserved = true;
          settleLeasePass(
            args[1].includes(terminalRunIdAtStart)
              ? new Error('A terminal run was still submitted for lease renewal.')
              : undefined,
          );
        }
        return renewed;
      },
    };
    let processor: GraphProcessor | undefined;
    let runFinished = false;
    let lateStorageError: unknown;
    const harness = await createHarness(
      project,
      undefined,
      { leaseDurationMs: 30, leaseRenewIntervalMs: 5, runStore },
      {
        createProcessorOptions: {
          externalFunctions: {
            waitForRelease: async (context) => {
              reportBranchStarted();
              await branchRelease;
              try {
                await context.getStoredValue('late-read');
              } catch (error) {
                lateStorageError = error;
              }
              return { type: 'string', value: 'done' };
            },
          },
        },
        onProcessorPrepared(context) {
          processor = context.processor;
        },
        onRunFinished() {
          runFinished = true;
        },
      },
    );
    const client = await harness.connect(undefined, true, [RIVET_WEB_APP_BROWSER_STORAGE_RPC_CAPABILITY]);
    const messages = collectMessages(client);

    try {
      client.send(JSON.stringify({ ...makeStartMessage('request-async-result'), storageRpcVersion: 2 }));
      await messages.next('action.accepted');
      await branchStarted;
      const completed = await messages.next('action.completed');
      completedRunId = completed.runId;

      assert.deepEqual(completed.statePatch, { result: 'Hello' });
      assert.equal(processor?.isRunning, true);
      assert.equal(harness.gateway.getActiveRunCount(), 1);
      assert.equal(runFinished, false);

      await waitForCondition(() => leasePassObserved);
      await postCompletionLeasePass;
      assert.equal(processor?.isRunning, true);
      assert.equal(harness.gateway.getActiveRunCount(), 1);

      releaseBranch();
      await waitForCondition(() => harness.gateway.getActiveRunCount() === 0);
      assert.equal(runFinished, true);
      assert.match(String(lateStorageError), /storage connection is unavailable/i);
    } finally {
      releaseBranch();
      await harness.gateway.dispose({ interrupt: true });
    }
  });

  void it('returns web-app storage changes through replayable WebSocket completion events', async () => {
    const harness = await createHarness(makeStoredValueProject('set'));
    const client = await harness.connect();
    const messages = collectMessages(client);

    client.send(
      JSON.stringify({
        ...makeStartMessage('request-storage'),
        state: { prompt: 'Updated summary' },
        storage: { analysis: 'Old summary' },
      }),
    );
    await messages.next('action.accepted');
    const completed = await messages.next('action.completed');

    assert.deepEqual(completed.storagePatch, { analysis: 'Updated summary' });
  });

  void it('uses a session Stored Value store instead of the WebSocket browser snapshot', async () => {
    const harness = await createHarness(
      makeStoredValueProject('get'),
      undefined,
      {},
      {
        storedValueStore: { get: () => 'Host summary', set() {} },
      },
    );
    const client = await harness.connect();
    const messages = collectMessages(client);

    client.send(
      JSON.stringify({
        ...makeStartMessage('request-host-storage'),
        storage: { analysis: 'Browser summary' },
      }),
    );
    await messages.next('action.accepted');
    const completed = await messages.next('action.completed');

    assert.deepEqual(completed.statePatch, { result: 'Host summary' });
    assert.deepEqual(completed.storagePatch, {});
  });

  void it('uses a session knowledge-store registry for WebSocket actions', async () => {
    const store: RivetKnowledgeStore = {
      capabilities: {},
      async getSourceStatus({ source }) {
        return { exists: true, source, activeVersion: 'v1', message: 'WebSocket store' };
      },
      async syncSource() {
        throw new Error('not used');
      },
      async search() {
        throw new Error('not used');
      },
    };
    const harness = await createHarness(
      makeKnowledgeStatusProject(),
      undefined,
      {},
      { knowledgeStores: { primary: store } },
    );
    const client = await harness.connect();
    const messages = collectMessages(client);

    client.send(JSON.stringify(makeStartMessage('request-knowledge-store')));
    await messages.next('action.accepted');
    const completed = await messages.next('action.completed');

    assert.deepEqual(completed.statePatch, { result: 'WebSocket store' });
  });

  void it('exposes the prepared processor before execution so hosts can attach complete recordings', async () => {
    const lifecycle: string[] = [];
    let recorder!: ExecutionRecorder;
    let preparedRunId: string | undefined;
    let preparedRequestId: string | undefined;
    const harness = await createHarness(
      makeProject(),
      () => lifecycle.push('action-start'),
      {},
      {
        async onProcessorPrepared({ actionContext, processor, requestId, runId }) {
          await delay(10);
          recorder = new ExecutionRecorder({ includePartialOutputs: true });
          recorder.record(processor);
          preparedRequestId = requestId;
          preparedRunId = runId;
          lifecycle.push(`prepared:${actionContext.componentId}`);
        },
      },
    );
    const client = await harness.connect();
    const messages = collectMessages(client);

    client.send(JSON.stringify(makeStartMessage('request-recorded')));
    const accepted = await messages.next('action.accepted');
    await messages.next('action.progress');
    await messages.next('action.completed');

    assert.equal(preparedRequestId, 'request-recorded');
    assert.equal(preparedRunId, accepted.runId);
    assert.deepEqual(lifecycle, ['prepared:run-button', 'action-start']);
    assert.ok(recorder.events.some((event) => event.type === 'graphStart'));
    assert.ok(recorder.events.some((event) => event.type === 'nodeStart'));
    assert.ok(recorder.events.some((event) => event.type === 'nodeFinish'));
    assert.ok(recorder.events.some((event) => event.type === 'graphFinish'));
  });

  void it('reports terminal callbacks with the exact prepared run identity for concurrent actions', async () => {
    const preparedRequestByRun = new Map<string, string>();
    const finished: Array<{ requestId: string; runId: string; result: unknown }> = [];
    const failed: Array<{ outcome: string; requestId: string; runId: string }> = [];
    const harness = await createHarness(
      makeProject(100),
      undefined,
      {},
      {
        onProcessorPrepared({ requestId, runId }) {
          preparedRequestByRun.set(runId, requestId);
        },
        onRunFailed({ outcome, requestId, runId }) {
          failed.push({ outcome, requestId, runId });
        },
        onRunFinished({ requestId, result, runId }) {
          finished.push({ requestId, result, runId });
        },
      },
    );
    const client = await harness.connect();
    const messages = collectMessages(client);

    for (const requestId of ['request-first', 'request-second', 'request-cancelled']) {
      client.send(JSON.stringify(makeStartMessage(requestId)));
    }
    const accepted = await Promise.all([
      messages.next('action.accepted'),
      messages.next('action.accepted'),
      messages.next('action.accepted'),
    ]);
    const cancelled = accepted.find((event) => event.requestId === 'request-cancelled');
    assert.ok(cancelled);
    client.send(JSON.stringify({ type: 'action.cancel', runId: cancelled.runId }));

    await messages.next('action.cancelled');
    await messages.next('action.completed');
    await messages.next('action.completed');

    assert.deepEqual(
      finished
        .map(({ requestId, result, runId }) => ({
          preparedRequestId: preparedRequestByRun.get(runId),
          requestId,
          statePatch: (result as { statePatch?: unknown }).statePatch,
        }))
        .sort((left, right) => left.requestId.localeCompare(right.requestId)),
      [
        { preparedRequestId: 'request-first', requestId: 'request-first', statePatch: { result: 'Hello' } },
        { preparedRequestId: 'request-second', requestId: 'request-second', statePatch: { result: 'Hello' } },
      ],
    );
    assert.deepEqual(failed, [
      {
        outcome: 'cancelled',
        requestId: 'request-cancelled',
        runId: cancelled.runId,
      },
    ]);
  });

  void it('finalizes a hosted recorder once when cancellation wins during preparation', async () => {
    let preparing = false;
    const release = createDeferred<void>();
    const observed: string[] = [];
    const harness = await createHarness(
      makeProject(),
      () => {
        observed.push('started');
      },
      {},
      {
        async prepareAction(project, options) {
          const action = await prepareRivetWebAppAction(project, options);
          preparing = true;
          await release.promise;
          observed.push('prepared');
          return action;
        },
        onRunFailed({ outcome }) {
          observed.push(outcome);
        },
      },
    );
    const client = await harness.connect();
    const messages = collectMessages(client);
    try {
      client.send(JSON.stringify(makeStartMessage('cancel-hosted-prepare')));
      const { runId } = await messages.next('action.accepted');
      await waitForCondition(() => preparing);
      client.send(JSON.stringify({ type: 'action.cancel', runId }));
      await messages.next('action.cancelled');
      assert.deepEqual(observed, []);
    } finally {
      release.resolve();
      await harness.gateway.dispose();
    }
    assert.deepEqual(observed, ['prepared', 'cancelled']);
  });

  void it('retains a cancelled run through asynchronous recorder attachment and terminal cleanup', async () => {
    let finishPreparation!: () => void;
    const preparationStarted = new Promise<void>((resolve) => {
      finishPreparation = resolve;
    });
    let recorderAttached = false;
    let reportTerminal!: () => void;
    const terminalReported = new Promise<void>((resolve) => {
      reportTerminal = resolve;
    });
    const terminalCleanup = createDeferred<void>();
    const harness = await createHarness(
      makeProject(),
      undefined,
      {},
      {
        async onProcessorPrepared() {
          await preparationStarted;
          recorderAttached = true;
        },
        async onRunFailed({ outcome }) {
          assert.equal(outcome, 'cancelled');
          assert.equal(recorderAttached, true);
          reportTerminal();
          await terminalCleanup.promise;
        },
      },
    );
    const client = await harness.connect();
    const messages = collectMessages(client);

    try {
      client.send(JSON.stringify(makeStartMessage('request-cancel-during-preparation')));
      const accepted = await messages.next('action.accepted');
      client.send(JSON.stringify({ type: 'action.cancel', runId: accepted.runId }));
      await messages.next('action.cancelled');

      assert.equal(harness.gateway.getActiveRunCount(), 1, 'Pending preparation still owns its run slot');
      finishPreparation();
      await terminalReported;
      assert.equal(harness.gateway.getActiveRunCount(), 1, 'Terminal cleanup still owns its run slot');
      let disposed = false;
      const disposal = harness.gateway.dispose({ interrupt: true }).then(() => { disposed = true; });
      await messages.next('server.draining');
      assert.equal(disposed, false);
      terminalCleanup.resolve();
      await disposal;
      assert.equal(harness.gateway.getActiveRunCount(), 0);
    } finally {
      finishPreparation();
      terminalCleanup.resolve();
      await harness.gateway.dispose({ interrupt: true });
    }
  });

  void it('isolates terminal-hook failures from the stored action outcome', async () => {
    const observedErrors: string[] = [];
    const harness = await createHarness(
      makeProject(),
      undefined,
      {
        onError(error) {
          observedErrors.push(error instanceof Error ? error.message : String(error));
        },
      },
      {
        onRunFinished() {
          throw new Error('Recording persistence failed.');
        },
      },
    );
    const client = await harness.connect();
    const messages = collectMessages(client);

    client.send(JSON.stringify(makeStartMessage('request-terminal-hook-failure')));
    await messages.next('action.accepted');
    const completed = await messages.next('action.completed');

    assert.equal(completed.requestId, 'request-terminal-hook-failure');
    assert.deepEqual(observedErrors, ['Recording persistence failed.']);
    assert.equal(harness.gateway.getActiveRunCount(), 0);
  });

  void it('fails safely before execution when processor preparation instrumentation fails', async () => {
    const observedErrors: string[] = [];
    const failedRuns: Array<{ outcome: string; requestId: string; runId: string }> = [];
    let attachCount = 0;
    let detachCount = 0;
    let starts = 0;
    const harness = await createHarness(
      makeProject(),
      () => {
        starts += 1;
      },
      { onError: (error) => observedErrors.push(error instanceof Error ? error.message : String(error)) },
      {
        createProcessorOptions: {
          remoteDebugger: {
            attach: () => {
              attachCount += 1;
            },
            broadcast: () => undefined,
            detach: () => {
              detachCount += 1;
            },
            off: () => undefined,
            on: () => undefined,
            webSocketServer: {} as never,
          },
        },
        onProcessorPrepared() {
          throw new Error('Recorder setup exposed a private storage path.');
        },
        onRunFailed({ outcome, requestId, runId }) {
          failedRuns.push({ outcome, requestId, runId });
        },
      },
    );
    const client = await harness.connect();
    const messages = collectMessages(client);

    client.send(JSON.stringify(makeStartMessage('request-recorder-failure')));
    await messages.next('action.accepted');
    const failed = await messages.next('action.failed');
    await delay(0);

    assert.equal(failed.error, 'The web app action could not be started.');
    assert.equal(failed.code, 'action_unavailable');
    assert.deepEqual(observedErrors, ['Recorder setup exposed a private storage path.']);
    assert.equal(attachCount, 1);
    assert.equal(detachCount, 1);
    assert.equal(starts, 0);
    assert.equal(harness.gateway.getActiveRunCount(), 0);
    assert.deepEqual(failedRuns, [
      {
        outcome: 'failed',
        requestId: 'request-recorder-failure',
        runId: failed.runId,
      },
    ]);
  });

  void it('keeps private execution failures in the host callback and out of live and replayed events', async () => {
    const held = makeHeldAction();
    const failure = createDeferred<unknown>();
    const harness = await createHarness(held.project, undefined, {}, {
      hideInternalErrors: true,
      createProcessorOptions: {
        externalFunctions: {
          async holdAction() { throw new Error('private execution detail'); },
        },
      },
      onRunFailed({ error }) { failure.resolve(error); },
    });
    for (const attempt of ['first', 'retry']) {
      const socket = await harness.connect();
      const messages = collectMessages(socket);
      socket.send(JSON.stringify(makeStartMessage('private-failure')));
      const event = await messages.next('action.failed');
      assert.equal(event.error, 'Web app action failed.', attempt);
      assert.equal(event.responseTrace, undefined);
    }
    // GraphProcessor wraps the underlying failure with the failing node identity.
    assert.match(String(await failure.promise), /status-node/);
  });

  void it('allows an existing idempotent action to reattach while draining but rejects new starts', async () => {
    let starts = 0;
    const harness = await createHarness(makeProject(120), () => {
      starts += 1;
    });
    const client = await harness.connect();
    const messages = collectMessages(client);

    client.send(JSON.stringify(makeStartMessage('request-before-drain')));
    const accepted = await messages.next('action.accepted');
    harness.gateway.drain();

    client.send(JSON.stringify(makeStartMessage('request-before-drain')));
    const replayed = await messages.next('action.accepted');
    client.send(JSON.stringify(makeStartMessage('request-during-drain')));
    const rejected = await messages.next('action.rejected');

    assert.equal(replayed.runId, accepted.runId);
    assert.equal(rejected.error, 'Web app action server is draining.');
    assert.equal(starts, 1);
  });

  void it('closes draining client sockets without interrupting accepted graph runs', async () => {
    const held = makeHeldAction();
    const harness = await createHarness(held.project, undefined, {}, { createProcessorOptions: held.options });
    const client = await harness.connect();
    const messages = collectMessages(client);

    try {
      client.send(JSON.stringify(makeStartMessage('request-close-draining-client')));
      await messages.next('action.accepted');
      await held.started;
      const closed = waitForClose(client);
      harness.gateway.drain({ closeConnections: true });

      assert.equal((await closed).code, 1012);
      assert.equal(held.signal?.aborted, false);
      assert.equal(harness.gateway.getActiveRunCount(), 1);
      held.release();
      await waitForCondition(() => harness.gateway.getActiveRunCount() === 0);
    } finally {
      held.release();
      await harness.gateway.dispose({ interrupt: true });
    }
  });
  void it('does not start an action that loses the race with gateway draining', async () => {
    const baseStore = createInMemoryRivetWebAppRunStore();
    let releaseCreate!: () => void;
    let createStarted!: () => void;
    const createGate = new Promise<void>((resolve) => {
      releaseCreate = resolve;
    });
    const createStartedPromise = new Promise<void>((resolve) => {
      createStarted = resolve;
    });
    const delayedStore = {
      ...baseStore,
      async createRun(...args: Parameters<typeof baseStore.createRun>) {
        createStarted();
        await createGate;
        return baseStore.createRun(...args);
      },
    };
    let starts = 0;
    const harness = await createHarness(
      makeProject(),
      () => {
        starts += 1;
      },
      { runStore: delayedStore },
    );
    const client = await harness.connect();
    const messages = collectMessages(client);

    client.send(JSON.stringify(makeStartMessage('request-racing-drain')));
    await createStartedPromise;
    harness.gateway.drain();
    releaseCreate();
    const rejected = await messages.next('action.rejected');
    const stored = await baseStore.getRunByRequestId('user:project:app:revision', 'request-racing-drain');

    assert.equal(rejected.code, 'server_draining');
    assert.equal(stored?.status, 'interrupted');
    assert.equal(starts, 0);
    assert.equal(harness.gateway.getActiveRunCount(), 0);
  });

  void it('waits for an in-flight durable run reservation before interrupting during disposal', async () => {
    const baseStore = createInMemoryRivetWebAppRunStore();
    let releaseCreate!: () => void;
    let createStarted!: () => void;
    const createGate = new Promise<void>((resolve) => {
      releaseCreate = resolve;
    });
    const createStartedPromise = new Promise<void>((resolve) => {
      createStarted = resolve;
    });
    const delayedStore = {
      ...baseStore,
      async createRun(...args: Parameters<typeof baseStore.createRun>) {
        createStarted();
        await createGate;
        return baseStore.createRun(...args);
      },
    };
    const harness = await createHarness(makeProject(), undefined, { runStore: delayedStore });
    const client = await harness.connect();

    client.send(JSON.stringify(makeStartMessage('request-racing-dispose')));
    await createStartedPromise;
    let disposeSettled = false;
    const disposePromise = harness.gateway.dispose({ interrupt: true }).then(() => {
      disposeSettled = true;
    });
    await delay(0);
    assert.equal(disposeSettled, false);

    releaseCreate();
    await disposePromise;
    const stored = await baseStore.getRunByRequestId('user:project:app:revision', 'request-racing-dispose');
    assert.equal(stored?.status, 'interrupted');
    assert.equal(harness.gateway.getActiveRunCount(), 0);
  });

  void it('awaits an in-flight lease pass without recovering runs after disposal begins', async () => {
    const baseStore = createInMemoryRivetWebAppRunStore();
    let releaseRenewal!: () => void;
    let renewalStarted!: () => void;
    const renewalGate = new Promise<void>((resolve) => {
      releaseRenewal = resolve;
    });
    const renewalStartedPromise = new Promise<void>((resolve) => {
      renewalStarted = resolve;
    });
    let recoveryCalls = 0;
    const delayedStore = {
      ...baseStore,
      async interruptExpiredRuns(...args: Parameters<typeof baseStore.interruptExpiredRuns>) {
        recoveryCalls += 1;
        return baseStore.interruptExpiredRuns(...args);
      },
      async renewRunLeases() {
        renewalStarted();
        await renewalGate;
        return [];
      },
    };
    const gateway = createRivetWebAppWebSocketGateway({ hostId: 'lease-disposal-host', runStore: delayedStore });

    await renewalStartedPromise;
    let disposeSettled = false;
    const disposePromise = gateway.dispose().then(() => {
      disposeSettled = true;
    });
    await delay(0);
    assert.equal(disposeSettled, false);

    releaseRenewal();
    await disposePromise;
    assert.equal(recoveryCalls, 0);
  });

  void it('publishes a drain-race interruption to a client reattached through another gateway', async () => {
    const runStore = createInMemoryRivetWebAppRunStore();
    const baseCoordinator = createInMemoryRivetWebAppRunCoordinator();
    let releaseCreate!: () => void;
    let runCreated!: () => void;
    let remoteSubscribed!: () => void;
    const createGate = new Promise<void>((resolve) => {
      releaseCreate = resolve;
    });
    const runCreatedPromise = new Promise<void>((resolve) => {
      runCreated = resolve;
    });
    const remoteSubscribedPromise = new Promise<void>((resolve) => {
      remoteSubscribed = resolve;
    });
    const delayedStore = {
      ...runStore,
      async createRun(...args: Parameters<typeof runStore.createRun>) {
        const result = await runStore.createRun(...args);
        runCreated();
        await createGate;
        return result;
      },
    };
    const coordinator = {
      ...baseCoordinator,
      async subscribe(...args: Parameters<typeof baseCoordinator.subscribe>) {
        const subscription = await baseCoordinator.subscribe(...args);
        remoteSubscribed();
        return subscription;
      },
    };
    const owner = await createHarness(makeProject(), undefined, {
      hostId: 'host-a',
      runCoordinator: coordinator,
      runStore: delayedStore,
    });
    const reconnect = await createHarness(makeProject(), undefined, {
      hostId: 'host-b',
      runCoordinator: coordinator,
      runStore,
    });
    const ownerClient = await owner.connect();
    const ownerMessages = collectMessages(ownerClient);

    ownerClient.send(JSON.stringify(makeStartMessage('request-racing-remote')));
    await runCreatedPromise;

    const reconnectClient = await reconnect.connect();
    const reconnectMessages = collectMessages(reconnectClient);
    reconnectClient.send(JSON.stringify(makeStartMessage('request-racing-remote')));
    await remoteSubscribedPromise;

    owner.gateway.drain();
    releaseCreate();

    const [rejected, interrupted] = await Promise.all([
      ownerMessages.next('action.rejected'),
      reconnectMessages.next('action.interrupted'),
    ]);
    assert.equal(rejected.code, 'server_draining');
    assert.match(interrupted.error, /setup failed/);
    assert.equal((await runStore.getRun(interrupted.runId))?.status, 'interrupted');
  });

  for (const hostId of ['stored-host', 'another-host']) {
    void it(`replays acceptance and completion when a run finishes during attachment on ${hostId}`, async () => {
      const baseStore = createInMemoryRivetWebAppRunStore();
      await baseStore.createRun({
        componentId: 'run-button',
        createdAt: 1,
        hostId: 'stored-host',
        ...activeLease(),
        ownerScope: 'user:project:app:revision',
        requestId: 'request-racing-replay',
        runId: 'stored-run',
      });
      await baseStore.appendEvent('stored-run', TEST_LEASE_ID, {
        type: 'action.accepted',
        requestId: 'request-racing-replay',
        runId: 'stored-run',
      });
      const racingStore = {
        ...baseStore,
        async getRunByRequestId(...args: Parameters<typeof baseStore.getRunByRequestId>) {
          const staleSnapshot = await baseStore.getRunByRequestId(...args);
          await baseStore.appendEvent('stored-run', TEST_LEASE_ID, {
            type: 'action.completed',
            requestId: 'request-racing-replay',
            runId: 'stored-run',
            statePatch: { result: 'Stored result' },
          });
          return staleSnapshot;
        },
      };
      let starts = 0;
      const harness = await createHarness(
        makeProject(),
        () => {
          starts += 1;
        },
        { hostId, runStore: racingStore },
      );
      const client = await harness.connect();
      const messages = collectMessages(client);

      client.send(JSON.stringify(makeStartMessage('request-racing-replay')));
      await messages.next('action.accepted');
      const completed = await messages.next('action.completed');

      assert.deepEqual(completed.statePatch, { result: 'Stored result' });
      assert.equal(starts, 0);
    });
  }

  void it('does not read a newly accepted run back from the store before execution', async () => {
    const baseStore = createInMemoryRivetWebAppRunStore();
    const writeOnlyStartStore = {
      ...baseStore,
      async getRun() {
        throw new Error('Unexpected run readback.');
      },
    };
    const harness = await createHarness(makeProject(), undefined, { runStore: writeOnlyStartStore });
    const client = await harness.connect();
    const messages = collectMessages(client);

    client.send(JSON.stringify(makeStartMessage('request-no-readback')));
    await messages.next('action.accepted');
    await messages.next('action.progress');
    const completed = await messages.next('action.completed');

    assert.deepEqual(completed.statePatch, { result: 'Hello' });
  });

  void it('rejects reuse of one request ID for a different component', async () => {
    const harness = await createHarness(makeProject());
    const client = await harness.connect();
    const messages = collectMessages(client);

    client.send(JSON.stringify(makeStartMessage('request-component-conflict')));
    await messages.next('action.accepted');
    await messages.next('action.progress');
    await messages.next('action.completed');
    client.send(
      JSON.stringify({ ...makeStartMessage('request-component-conflict'), componentId: 'another-component' }),
    );
    const rejected = await messages.next('action.rejected');

    assert.equal(rejected.code, 'request_id_conflict');
    assert.match(rejected.error, /already used for another component/);
  });

  void it('keeps a run alive across socket disconnect and resumes from the requested sequence', async () => {
    const project = makeProject(120);
    const harness = await createHarness(project);
    const firstClient = await harness.connect();
    const firstMessages = collectMessages(firstClient);

    firstClient.send(JSON.stringify(makeStartMessage('request-resume')));
    const accepted = await firstMessages.next('action.accepted');
    firstClient.close();
    await waitForClose(firstClient);

    const resumedClient = await harness.connect();
    const resumedMessages = collectMessages(resumedClient);
    resumedClient.send(JSON.stringify({ type: 'run.resume', runId: accepted.runId, lastSequence: 1 }));

    const progress = await resumedMessages.next('action.progress');
    const completed = await resumedMessages.next('action.completed');
    assert.equal(progress.sequence, 2);
    assert.equal(completed.sequence, 3);
    assert.deepEqual(completed.statePatch, { result: 'Hello' });
  });

  void it('resumes with failure when a write was staged before disconnect but never committed', async () => {
    const held = makeHeldAction();
    const graph = held.project.graphs[held.project.metadata.mainGraphId!]!;
    const set = makeStoredValueProject('set').graphs[held.project.metadata.mainGraphId!]!.nodes[1]!;
    graph.nodes.push(set);
    const edge = graph.connections[0]!;
    graph.connections.push({ ...edge, inputNodeId: set.id, inputId: 'value' as never });
    edge.outputNodeId = set.id;
    edge.outputId = 'saved-value' as never;
    const harness = await createHarness(held.project, undefined, {}, { createProcessorOptions: held.options });
    const client = await harness.connect('owner', true, [RIVET_WEB_APP_BROWSER_STORAGE_RPC_CAPABILITY]);
    const events = collectMessages(client);
    try {
      client.send(JSON.stringify({ ...makeStartMessage('staged'), storageRpcVersion: 2 }));
      const accepted = await events.next('action.accepted');
      const read = await events.next('storage.get');
      client.send(
        JSON.stringify({
          ...read,
          type: 'storage.transfer.start',
          transferId: crypto.randomUUID(),
          byteLength: 0,
          chunkCount: 0,
          found: false,
        }),
      );
      await held.started;
      client.close();
      await waitForClose(client);
      const resumed = await harness.connect('owner');
      const replay = collectMessages(resumed);
      resumed.send(JSON.stringify({ type: 'run.resume', runId: accepted.runId, lastSequence: 0 }));
      await replay.next('action.accepted');
      held.release();
      const terminal = await replay.nextOf(['action.failed', 'action.completed']);
      assert.equal(terminal.type, 'action.failed');
      assert.equal(terminal.code, 'storage_unavailable');
    } finally {
      held.release();
    }
  });

  async function storageReader(maxBrowserStorageActiveBytes?: number) {
    const harness = await createHarness(makeStoredValueProject('get'), undefined, { maxBrowserStorageActiveBytes });
    const client = await harness.connect('owner', true, [RIVET_WEB_APP_BROWSER_STORAGE_RPC_CAPABILITY]);
    const events = collectMessages(client);
    const read = async (requestId: string) => {
      client.send(JSON.stringify({ ...makeStartMessage(requestId), storageRpcVersion: 2 }));
      const request = await events.next('storage.get');
      const transferId = crypto.randomUUID();
      const bytes = new TextEncoder().encode('"ok"');
      return {
        runId: request.runId,
        header: JSON.stringify({
          ...request,
          type: 'storage.transfer.start',
          transferId,
          byteLength: bytes.length,
          chunkCount: 1,
          found: true,
        }),
        frame: encodeRivetWebAppStorageBinaryFrame(request.storageSessionId, transferId, 0, bytes),
      };
    };
    return { harness, client, events, read };
  }

  void it('discards late storage replies after cancellation only on the original socket', async () => {
    const { harness, client, events, read } = await storageReader();
    const stale = await read('cancelled');
    client.send(JSON.stringify({ type: 'action.cancel', runId: stale.runId }));
    await events.next('action.cancelled');
    const current = await read('current');
    for (const reply of [stale, current]) {
      client.send(reply.header);
      client.send(reply.frame);
    }
    assert.equal((await events.next('action.completed')).requestId, 'current');

    const other = await harness.connect('owner', true, [RIVET_WEB_APP_BROWSER_STORAGE_RPC_CAPABILITY]);
    other.send(stale.frame);
    assert.equal((await waitForClose(other)).code, 1002);
  });

  void it('drains a capacity-rejected read while a sibling transfer completes on the same socket', async () => {
    const { client, events, read } = await storageReader(4);
    const first = await read('first');
    client.send(first.header);
    const second = await read('second');
    client.send(second.header);
    client.send(second.frame);
    assert.equal((await events.next('action.failed')).requestId, 'second');
    client.send(first.frame);
    assert.equal((await events.next('action.completed')).requestId, 'first');
    assert.equal(client.readyState, WebSocket.OPEN);
  });

  void it('keeps a storage-free RPC-v2 action live across a browser disconnect', async () => {
    const harness = await createHarness(makeProject(120));
    const firstClient = await harness.connect('owner', false);
    const firstMessages = collectMessages(firstClient);
    firstClient.send(
      JSON.stringify({
        type: 'client.hello',
        protocolVersion: 1,
        capabilities: [RIVET_WEB_APP_BROWSER_STORAGE_RPC_CAPABILITY],
      }),
    );
    await firstMessages.next('server.ready');
    firstClient.send(JSON.stringify({ ...makeStartMessage('request-rpc-resume'), storageRpcVersion: 2 }));
    const accepted = await firstMessages.next('action.accepted');
    firstClient.close();
    await waitForClose(firstClient);

    const resumedClient = await harness.connect('owner');
    const resumedMessages = collectMessages(resumedClient);
    resumedClient.send(JSON.stringify({ type: 'run.resume', runId: accepted.runId, lastSequence: 1 }));

    await resumedMessages.next('action.progress');
    const completed = await resumedMessages.next('action.completed');
    assert.deepEqual(completed.statePatch, { result: 'Hello' });
  });

  void it('fails a storage-dependent RPC-v2 action if its browser disconnects mid-read', async () => {
    const harness = await createHarness(makeStoredValueProject('get'));
    const firstClient = await harness.connect('owner', false);
    const firstMessages = collectMessages(firstClient);
    firstClient.send(
      JSON.stringify({
        type: 'client.hello',
        protocolVersion: 1,
        capabilities: [RIVET_WEB_APP_BROWSER_STORAGE_RPC_CAPABILITY],
      }),
    );
    await firstMessages.next('server.ready');
    firstClient.send(JSON.stringify({ ...makeStartMessage('request-rpc-disconnect'), storageRpcVersion: 2 }));
    const accepted = await firstMessages.next('action.accepted');
    await firstMessages.next('storage.get');
    firstClient.close();
    await waitForClose(firstClient);

    const resumedClient = await harness.connect('owner');
    const resumedMessages = collectMessages(resumedClient);
    resumedClient.send(JSON.stringify({ type: 'run.resume', runId: accepted.runId, lastSequence: 1 }));

    const failed = await resumedMessages.next('action.failed');
    assert.match(failed.error, /Get Stored Value/i);
  });

  void it('resumes a live run through another gateway by coordinating with its owner', async () => {
    const runStore = createInMemoryRivetWebAppRunStore();
    const runCoordinator = createInMemoryRivetWebAppRunCoordinator();
    const owner = await createHarness(makeProject(120), undefined, {
      hostId: 'host-a',
      runCoordinator,
      runStore,
    });
    const reconnect = await createHarness(makeProject(), undefined, {
      hostId: 'host-b',
      runCoordinator,
      runStore,
    });
    const firstClient = await owner.connect();
    const firstMessages = collectMessages(firstClient);

    firstClient.send(JSON.stringify(makeStartMessage('request-cross-host-resume')));
    const accepted = await firstMessages.next('action.accepted');
    firstClient.close();
    await waitForClose(firstClient);

    const resumedClient = await reconnect.connect();
    const resumedMessages = collectMessages(resumedClient);
    resumedClient.send(JSON.stringify({ type: 'run.resume', runId: accepted.runId, lastSequence: 1 }));

    const progress = await resumedMessages.next('action.progress');
    const completed = await resumedMessages.next('action.completed');
    assert.equal(progress.runId, accepted.runId);
    assert.equal(completed.runId, accepted.runId);
    assert.deepEqual(completed.statePatch, { result: 'Hello' });

    await owner.gateway.dispose();
    await reconnect.gateway.dispose();
  });

  void it('fills coordinator sequence gaps from durable storage before forwarding a terminal event', async () => {
    const runStore = createInMemoryRivetWebAppRunStore();
    const runCoordinator = createInMemoryRivetWebAppRunCoordinator();
    await runStore.createRun({
      componentId: 'run-button',
      createdAt: Date.now(),
      hostId: 'host-a',
      ...activeLease(),
      ownerScope: 'user:project:app:revision',
      requestId: 'request-out-of-order',
      runId: 'run-out-of-order',
    });
    const accepted = await runStore.appendEvent('run-out-of-order', TEST_LEASE_ID, {
      type: 'action.accepted',
      requestId: 'request-out-of-order',
      runId: 'run-out-of-order',
    });
    assert.ok(accepted);

    const reconnect = await createHarness(makeProject(), undefined, {
      hostId: 'host-b',
      runCoordinator,
      runStore,
    });
    const client = await reconnect.connect();
    const messages = collectMessages(client);
    client.send(JSON.stringify({ type: 'run.resume', runId: 'run-out-of-order', lastSequence: 0 }));
    await messages.next('action.accepted');

    const progress = await runStore.appendEvent('run-out-of-order', TEST_LEASE_ID, {
      type: 'action.progress',
      progress: { percent: 50 },
      requestId: 'request-out-of-order',
      runId: 'run-out-of-order',
    });
    const completed = await runStore.appendEvent('run-out-of-order', TEST_LEASE_ID, {
      type: 'action.completed',
      requestId: 'request-out-of-order',
      runId: 'run-out-of-order',
      statePatch: { result: 'done' },
    });
    assert.ok(progress);
    assert.ok(completed);

    await runCoordinator.publishEvent({
      event: completed,
      hostId: 'host-a',
      ownerScope: 'user:project:app:revision',
      runId: 'run-out-of-order',
    });
    await runCoordinator.publishEvent({
      event: progress,
      hostId: 'host-a',
      ownerScope: 'user:project:app:revision',
      runId: 'run-out-of-order',
    });

    assert.equal((await messages.next('action.progress')).sequence, 2);
    assert.equal((await messages.next('action.completed')).sequence, 3);
    await reconnect.gateway.dispose();
  });

  void it('forwards cancellation from a reconnecting gateway to the live owner', async () => {
    const runStore = createInMemoryRivetWebAppRunStore();
    const runCoordinator = createInMemoryRivetWebAppRunCoordinator();
    const held = makeHeldAction();
    const owner = await createHarness(held.project, undefined, {
      hostId: 'host-a',
      runCoordinator,
      runStore,
    }, { createProcessorOptions: held.options });
    const reconnect = await createHarness(makeProject(), undefined, {
      hostId: 'host-b',
      runCoordinator,
      runStore,
    });
    const firstClient = await owner.connect();
    const firstMessages = collectMessages(firstClient);

    try {
      firstClient.send(JSON.stringify(makeStartMessage('request-cross-host-cancel')));
      const accepted = await firstMessages.next('action.accepted');
      await held.started;
      firstClient.close();
      await waitForClose(firstClient);

      const resumedClient = await reconnect.connect();
      const resumedMessages = collectMessages(resumedClient);
      resumedClient.send(JSON.stringify({ type: 'run.resume', runId: accepted.runId, lastSequence: 0 }));
      await resumedMessages.next('action.accepted');
      resumedClient.send(JSON.stringify({ type: 'action.cancel', runId: accepted.runId }));
      const cancelled = await resumedMessages.next('action.cancelled');

      assert.equal(cancelled.runId, accepted.runId);
      assert.equal(owner.gateway.getActiveRunCount(), 1);
      held.release();
      await waitForCondition(() => owner.gateway.getActiveRunCount() === 0);
    } finally {
      held.release();
      await owner.gateway.dispose({ interrupt: true });
      await reconnect.gateway.dispose();
    }
  });

  void it('settles a reconnected client after a replacement worker recovers an expired owner lease', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const runStore = createInMemoryRivetWebAppRunStore();
    const runCoordinator = createInMemoryRivetWebAppRunCoordinator();
    const created = await runStore.createRun({
      componentId: 'run-button',
      createdAt: Date.now(),
      hostId: 'deleted-deployment-pod',
      leaseDurationMs: 40,
      leaseId: 'deleted-pod-lease',
      ownerScope: 'user:project:app:revision',
      requestId: 'request-deleted-pod',
      runId: 'run-deleted-pod',
    });
    const leaseExpiresAt = created.run.leaseExpiresAt;
    await runStore.appendEvent('run-deleted-pod', 'deleted-pod-lease', {
      type: 'action.accepted',
      requestId: 'request-deleted-pod',
      runId: 'run-deleted-pod',
    });
    const firstReplacement = await createHarness(makeProject(), undefined, {
      hostId: 'replacement-pod-a',
      runCoordinator,
      runStore,
    });
    const secondReplacement = await createHarness(makeProject(), undefined, {
      hostId: 'replacement-pod-b',
      runCoordinator,
      runStore,
    });
    const client = await firstReplacement.connect();
    const messages = collectMessages(client);

    client.send(JSON.stringify({ type: 'run.resume', runId: 'run-deleted-pod', lastSequence: 0 }));
    await messages.next('action.accepted');
    t.mock.timers.tick(leaseExpiresAt - Date.now() + 1);
    const recovered = await Promise.all([
      firstReplacement.gateway.recoverInterruptedRuns(),
      secondReplacement.gateway.recoverInterruptedRuns(),
    ]);
    const interrupted = await messages.next('action.interrupted');

    assert.equal(
      recovered.reduce((total, count) => total + count, 0),
      1,
    );
    assert.equal(interrupted.runId, 'run-deleted-pod');
    assert.match(interrupted.error, /owner lease expired/);
    assert.equal((await runStore.getRun('run-deleted-pod'))?.status, 'interrupted');

    await firstReplacement.gateway.dispose();
    await secondReplacement.gateway.dispose();
  });

  void it('rejects an impossible resume sequence instead of leaving the client pending', async () => {
    const harness = await createHarness(makeProject());
    const client = await harness.connect();
    const messages = collectMessages(client);

    client.send(JSON.stringify(makeStartMessage('request-invalid-resume-sequence')));
    const accepted = await messages.next('action.accepted');
    await messages.next('action.progress');
    await messages.next('action.completed');
    client.send(JSON.stringify({ type: 'run.resume', runId: accepted.runId, lastSequence: 999 }));
    const rejected = await messages.next('run.rejected');

    assert.equal(rejected.runId, accepted.runId);
    assert.equal(rejected.code, 'run_unavailable');
  });

  void it('rejects a running row owned by another host instead of attaching forever', async () => {
    const store = createInMemoryRivetWebAppRunStore();
    await store.createRun({
      componentId: 'run-button',
      createdAt: 1,
      hostId: 'host-a',
      ...activeLease(),
      ownerScope: 'user:project:app:revision',
      requestId: 'request-on-another-host',
      runId: 'run-on-another-host',
    });
    await store.appendEvent('run-on-another-host', TEST_LEASE_ID, {
      type: 'action.accepted',
      requestId: 'request-on-another-host',
      runId: 'run-on-another-host',
    });
    const harness = await createHarness(makeProject(), undefined, { hostId: 'host-b', runStore: store });
    const client = await harness.connect();
    const messages = collectMessages(client);

    client.send(JSON.stringify(makeStartMessage('request-on-another-host')));
    await messages.next('action.accepted');
    const rejected = await messages.next('run.rejected');

    assert.equal(rejected.runId, 'run-on-another-host');
    assert.equal(rejected.code, 'run_unavailable');
  });

  void it('rejects a run that disappears during attachment instead of waiting forever', async () => {
    const storedRun = {
      componentId: 'run-button',
      createdAt: 1,
      events: [
        {
          type: 'action.accepted' as const,
          requestId: 'request-pruned-during-attach',
          runId: 'run-pruned-during-attach',
          sequence: 1,
        },
      ],
      hostId: 'host-a',
      lastSequence: 1,
      leaseExpiresAt: Date.now() + 60_000,
      leaseId: TEST_LEASE_ID,
      ownerScope: 'user:project:app:revision',
      requestId: 'request-pruned-during-attach',
      runId: 'run-pruned-during-attach',
      status: 'running' as const,
      updatedAt: 1,
    };
    const disappearingStore = {
      async appendEvent() {
        return undefined;
      },
      async createRun() {
        return { created: false, run: storedRun };
      },
      async getRun() {
        return undefined;
      },
      async getRunByRequestId() {
        return storedRun;
      },
      async interruptExpiredRuns() {
        return [];
      },
      async interruptRunsByLease() {
        return [];
      },
      async renewRunLeases() {
        return [];
      },
    };
    const harness = await createHarness(makeProject(), undefined, {
      hostId: 'host-b',
      runStore: disappearingStore,
    });
    const client = await harness.connect();
    const messages = collectMessages(client);

    client.send(JSON.stringify(makeStartMessage('request-pruned-during-attach')));
    await messages.next('action.accepted');
    const rejected = await messages.next('run.rejected');

    assert.equal(rejected.runId, 'run-pruned-during-attach');
    assert.equal(rejected.code, 'run_unavailable');
  });

  void it('acknowledges cancellation promptly but retains capacity until the graph physically settles', async () => {
    let permitReleases = 0;
    const held = makeHeldAction();
    let processor: GraphProcessor | undefined;
    const harness = await createHarness(
      held.project,
      undefined,
      { maxActiveRunsPerScope: 1 },
      {
        createProcessorOptions: held.options,
        onProcessorPrepared(context) { processor = context.processor; },
        acquireRunPermit() {
          return { release: () => permitReleases++ };
        },
      },
    );
    const client = await harness.connect();
    const messages = collectMessages(client);

    try {
      client.send(JSON.stringify(makeStartMessage('request-cancel')));
      const accepted = await messages.next('action.accepted');
      await held.started;
      client.send(JSON.stringify({ type: 'action.cancel', runId: accepted.runId }));
      const cancelled = await messages.next('action.cancelled');

      assert.equal(cancelled.runId, accepted.runId);
      assert.equal(processor?.isRunning, true);
      assert.equal(harness.gateway.getActiveRunCount(), 1);
      assert.equal(permitReleases, 0);
      client.send(JSON.stringify(makeStartMessage('cannot-replace-unsettled-run')));
      await messages.next('action.rejected');

      let disposed = false;
      const disposal = harness.gateway.dispose({ interrupt: true }).then(() => { disposed = true; });
      await messages.next('server.draining');
      assert.equal(disposed, false, 'Disposal must retain ownership of the cancelled graph');
      held.release();
      await disposal;
      assert.equal(harness.gateway.getActiveRunCount(), 0);
      assert.equal(permitReleases, 1);
    } finally {
      held.release();
      await processor?.waitForRunCompletion().catch(() => {});
      await harness.gateway.dispose({ interrupt: true });
    }
  });

  void it('aborts before expiry recovery and retains capacity until non-cooperative work settles', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const held = makeHeldAction();
    const recovery = createDeferred<void>();
    const baseStore = createInMemoryRivetWebAppRunStore();
    let blockRecovery = false;
    let recovering = false;
    let permitReleases = 0;
    const harness = await createHarness(held.project, undefined, {
      maxActiveRunsPerScope: 1,
      leaseRenewIntervalMs: 10,
      runStore: {
        ...baseStore,
        async interruptExpiredRuns(error) {
          if (blockRecovery) {
            recovering = true;
            await recovery.promise;
          }
          return baseStore.interruptExpiredRuns(error);
        },
      },
    }, {
      createProcessorOptions: held.options,
      acquireRunPermit() { return { release() { permitReleases++; } }; },
    });
    const client = await harness.connect();
    const messages = collectMessages(client);
    try {
      client.send(JSON.stringify(makeStartMessage('lost-lease-blocked-recovery')));
      const accepted = await messages.next('action.accepted');
      await held.started;
      blockRecovery = true;
      const interruption = messages.next('action.interrupted');
      t.mock.timers.tick(61_000);
      await waitForCondition(() => recovering);
      assert.equal(held.signal?.aborted, true, 'A failed renewal must fence execution before recovery can block');
      assert.equal(harness.gateway.getActiveRunCount(), 1);
      assert.equal(permitReleases, 0);
      recovery.resolve();
      assert.equal((await interruption).runId, accepted.runId);
      client.send(JSON.stringify(makeStartMessage('cannot-replace-expired-execution')));
      const rejected = await messages.next('action.rejected');
      assert.equal(rejected.requestId, 'cannot-replace-expired-execution');
      assert.equal(rejected.error, 'Too many active web app actions.');
      held.release();
      await waitForCondition(() => harness.gateway.getActiveRunCount() === 0);
      assert.equal(permitReleases, 1);
    } finally {
      recovery.resolve();
      held.release();
      await harness.gateway.dispose({ interrupt: true });
    }
  });

  void it('aborts recovered local runs before awaiting their terminal callbacks', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const held = makeHeldAction();
    const callback = createDeferred<void>();
    let callbackStarted = false;
    let recovery: Promise<number> | undefined;
    const harness = await createHarness(held.project, undefined, { leaseRenewIntervalMs: 30_000 }, {
      createProcessorOptions: held.options,
      async onRunFailed() {
        callbackStarted = true;
        await callback.promise;
      },
    });
    const client = await harness.connect();
    const messages = collectMessages(client);
    try {
      client.send(JSON.stringify(makeStartMessage('expired-lease-blocked-callback')));
      await messages.next('action.accepted');
      await held.started;
      t.mock.timers.tick(61_000);
      recovery = harness.gateway.recoverInterruptedRuns();
      await waitForCondition(() => callbackStarted);
      assert.equal(held.signal?.aborted, true, 'Recovery must fence local execution before notifying observers');
      assert.equal(harness.gateway.getActiveRunCount(), 1);
      callback.resolve();
      assert.equal(await recovery, 1);
    } finally {
      callback.resolve();
      held.release();
      await recovery?.catch(() => {});
      await harness.gateway.dispose({ interrupt: true });
    }
  });

  void it('does not let another owner scope resume or cancel a run', async () => {
    const project = makeProject(120);
    const harness = await createHarness(project);
    const ownerClient = await harness.connect('owner-a');
    const ownerMessages = collectMessages(ownerClient);
    const otherClient = await harness.connect('owner-b');
    const otherMessages = collectMessages(otherClient);

    ownerClient.send(JSON.stringify(makeStartMessage('request-owned')));
    const accepted = await ownerMessages.next('action.accepted');
    otherClient.send(JSON.stringify({ type: 'action.cancel', runId: accepted.runId }));
    otherClient.send(JSON.stringify({ type: 'run.resume', runId: accepted.runId, lastSequence: 0 }));

    const rejections = await Promise.all([otherMessages.next('run.rejected'), otherMessages.next('run.rejected')]);
    const completed = await ownerMessages.next('action.completed');
    assert.ok(rejections.every((rejection) => rejection.code === 'run_unavailable'));
    assert.equal(completed.runId, accepted.runId);
  });

  void it('rejects resume and cancel for unavailable runs instead of leaving clients pending', async () => {
    const harness = await createHarness(makeProject());
    const client = await harness.connect();
    const messages = collectMessages(client);

    client.send(JSON.stringify({ type: 'run.resume', runId: 'missing-run', lastSequence: 0 }));
    const resumeRejected = await messages.next('run.rejected');
    client.send(JSON.stringify({ type: 'action.cancel', runId: 'missing-run' }));
    const cancelRejected = await messages.next('run.rejected');

    assert.equal(resumeRejected.code, 'run_unavailable');
    assert.equal(cancelRejected.code, 'run_unavailable');
  });

  void it('replays a terminal result when cancellation races with completion', async () => {
    const harness = await createHarness(makeProject());
    const client = await harness.connect();
    const messages = collectMessages(client);

    client.send(JSON.stringify(makeStartMessage('request-terminal-cancel')));
    const accepted = await messages.next('action.accepted');
    await messages.next('action.progress');
    await messages.next('action.completed');
    client.send(JSON.stringify({ type: 'action.cancel', runId: accepted.runId }));
    const replayed = await messages.next('action.completed');

    assert.equal(replayed.runId, accepted.runId);
    assert.deepEqual(replayed.statePatch, { result: 'Hello' });
  });

  void it('reserves active-run capacity before asynchronous setup finishes', async () => {
    const project = makeProject(120);
    const harness = await createHarness(project, undefined, { maxActiveRunsPerScope: 1 });
    const firstClient = await harness.connect();
    const secondClient = await harness.connect();
    const firstMessages = collectMessages(firstClient);
    const secondMessages = collectMessages(secondClient);

    firstClient.send(JSON.stringify(makeStartMessage('request-first')));
    secondClient.send(JSON.stringify(makeStartMessage('request-second')));

    const outcomes = await Promise.all([
      firstMessages.nextOf(['action.accepted', 'action.rejected']),
      secondMessages.nextOf(['action.accepted', 'action.rejected']),
    ]);
    assert.deepEqual(outcomes.map(({ type }) => type).sort(), ['action.accepted', 'action.rejected']);
    const rejected = outcomes.find(
      (message): message is Extract<RivetWebAppServerMessage, { type: 'action.rejected' }> =>
        message.type === 'action.rejected',
    )!;
    assert.equal(rejected.error, 'Too many active web app actions.');
  });

  void it('rejects an admission permit before durable acceptance and releases accepted permits once', async () => {
    let releaseCount = 0;
    let rejectNextStart = true;
    const harness = await createHarness(
      makeProject(),
      undefined,
      {},
      {
        acquireRunPermit() {
          if (rejectNextStart) {
            throw new RivetWebAppActionHttpError(
              'Published execution capacity is temporarily full. Retry later.',
              429,
              'execution_capacity_exceeded',
            );
          }
          return {
            release() {
              releaseCount += 1;
            },
          };
        },
      },
    );
    const client = await harness.connect();
    const messages = collectMessages(client);

    client.send(JSON.stringify(makeStartMessage('request-rejected-by-admission')));
    const rejected = await messages.next('action.rejected');
    assert.equal(rejected.code, 'execution_capacity_exceeded');
    assert.equal(harness.gateway.getActiveRunCount(), 0);
    assert.equal(releaseCount, 0);

    rejectNextStart = false;
    client.send(JSON.stringify(makeStartMessage('request-admitted-by-admission')));
    await messages.next('action.accepted');
    await messages.next('action.progress');
    await messages.next('action.completed');
    assert.equal(releaseCount, 1);
  });

  void it('releases reserved capacity when run-store creation fails', async () => {
    const baseStore = createInMemoryRivetWebAppRunStore();
    const observedErrors: string[] = [];
    let createAttempts = 0;
    const flakyStore = {
      ...baseStore,
      async createRun(...args: Parameters<typeof baseStore.createRun>) {
        createAttempts += 1;
        if (createAttempts === 1) throw new Error('Temporary create failure.');
        return baseStore.createRun(...args);
      },
    };
    const harness = await createHarness(makeProject(), undefined, {
      maxActiveRunsPerScope: 1,
      onError: (error) => observedErrors.push(error instanceof Error ? error.message : String(error)),
      runStore: flakyStore,
    });
    const client = await harness.connect();
    const messages = collectMessages(client);

    client.send(JSON.stringify(makeStartMessage('request-create-fails')));
    const rejected = await messages.next('action.rejected');
    assert.equal(rejected.error, 'The web app action could not be started.');
    assert.equal(rejected.code, 'action_unavailable');
    assert.deepEqual(observedErrors, ['Temporary create failure.']);

    client.send(JSON.stringify(makeStartMessage('request-after-create-failure')));
    await messages.next('action.accepted');
    await messages.next('action.progress');
    await messages.next('action.completed');
  });

  void it('persists progress before completion even when the progress write is slower', async () => {
    const baseStore = createInMemoryRivetWebAppRunStore();
    const delayedStore = {
      ...baseStore,
      async appendEvent(...args: Parameters<typeof baseStore.appendEvent>) {
        if (args[2].type === 'action.progress') await delay(30);
        return baseStore.appendEvent(...args);
      },
    };
    const harness = await createHarness(makeProject(), undefined, { runStore: delayedStore });
    const client = await harness.connect();
    const messages = collectMessages(client);

    client.send(JSON.stringify(makeStartMessage('request-ordered-events')));
    await messages.next('action.accepted');
    const progress = await messages.next('action.progress');
    const completed = await messages.next('action.completed');

    assert.ok(progress.sequence < completed.sequence);
  });

  void it('settles attached clients when terminal persistence fails', async () => {
    const baseStore = createInMemoryRivetWebAppRunStore();
    const observedErrors: string[] = [];
    const failingStore = {
      ...baseStore,
      async appendEvent(...args: Parameters<typeof baseStore.appendEvent>) {
        if (args[2].type === 'action.completed') throw new Error('Completion persistence failed.');
        return baseStore.appendEvent(...args);
      },
    };
    const harness = await createHarness(makeProject(), undefined, {
      onError: (error) => observedErrors.push(error instanceof Error ? error.message : String(error)),
      runStore: failingStore,
    });
    const client = await harness.connect();
    const messages = collectMessages(client);

    client.send(JSON.stringify(makeStartMessage('request-terminal-store-failure')));
    const accepted = await messages.next('action.accepted');
    await messages.next('action.progress');
    const rejected = await messages.next('run.rejected');
    await delay(0);

    assert.equal(rejected.runId, accepted.runId);
    assert.equal(rejected.code, 'run_unavailable');
    assert.deepEqual(observedErrors, ['Completion persistence failed.']);
    assert.equal(harness.gateway.getActiveRunCount(), 0);
  });

  void it('stops renewing a completed processor whose terminal event was rejected by the store', async () => {
    const baseStore = createInMemoryRivetWebAppRunStore();
    const rejectingStore = {
      ...baseStore,
      async appendEvent(...args: Parameters<typeof baseStore.appendEvent>) {
        if (args[2].type === 'action.completed') return undefined;
        return baseStore.appendEvent(...args);
      },
    };
    const failedRuns: Array<{ error?: unknown; outcome: string }> = [];
    const harness = await createHarness(
      makeProject(),
      undefined,
      {
        leaseDurationMs: 40,
        leaseRenewIntervalMs: 10,
        runStore: rejectingStore,
      },
      {
        onRunFailed({ error, outcome }) {
          failedRuns.push({ error, outcome });
        },
      },
    );
    const client = await harness.connect();
    const messages = collectMessages(client);

    client.send(JSON.stringify(makeStartMessage('request-rejected-terminal')));
    const accepted = await messages.next('action.accepted');
    await messages.next('action.progress');
    const interrupted = await messages.next('action.interrupted', 1_000);

    assert.equal(interrupted.runId, accepted.runId);
    assert.equal((await baseStore.getRun(accepted.runId))?.status, 'interrupted');
    assert.equal(harness.gateway.getActiveRunCount(), 0);
    assert.deepEqual(failedRuns, [
      {
        error: 'Web app action owner lease expired before completion.',
        outcome: 'interrupted',
      },
    ]);
  });

  void it('bounds retained progress history while preserving accepted and terminal events', async () => {
    const store = createInMemoryRivetWebAppRunStore({ maxEventsPerRun: 3, maxStoredRuns: 5 });
    await store.createRun({
      componentId: 'button',
      createdAt: 1,
      hostId: 'host',
      ...activeLease(),
      ownerScope: 'owner',
      requestId: 'request',
      runId: 'run',
    });
    await store.appendEvent('run', TEST_LEASE_ID, { type: 'action.accepted', requestId: 'request', runId: 'run' });
    for (let percent = 10; percent <= 50; percent += 10) {
      await store.appendEvent('run', TEST_LEASE_ID, {
        type: 'action.progress',
        progress: { percent },
        requestId: 'request',
        runId: 'run',
      });
    }
    await store.appendEvent('run', TEST_LEASE_ID, {
      type: 'action.completed',
      requestId: 'request',
      runId: 'run',
      statePatch: {},
    });

    const run = await store.getRun('run');
    assert.equal(run?.lastSequence, 7);
    assert.deepEqual(
      run?.events.map((event) => [event.type, event.sequence]),
      [
        ['action.accepted', 1],
        ['action.progress', 6],
        ['action.completed', 7],
      ],
    );
  });

  void it('enforces the in-memory run capacity while all retained runs are active', async () => {
    const store = createInMemoryRivetWebAppRunStore({ maxStoredRuns: 1 });
    await store.createRun({
      componentId: 'button',
      createdAt: 1,
      hostId: 'host',
      ...activeLease(),
      ownerScope: 'owner',
      requestId: 'request-1',
      runId: 'run-1',
    });

    await assert.rejects(
      () =>
        store.createRun({
          componentId: 'button',
          createdAt: 2,
          hostId: 'host',
          ...activeLease('second-lease'),
          ownerScope: 'owner',
          requestId: 'request-2',
          runId: 'run-2',
        }),
      /run store capacity reached/,
    );

    await store.appendEvent('run-1', TEST_LEASE_ID, {
      type: 'action.completed',
      requestId: 'request-1',
      runId: 'run-1',
      statePatch: {},
    });
    const replacement = await store.createRun({
      componentId: 'button',
      createdAt: 3,
      hostId: 'host',
      ...activeLease('second-lease'),
      ownerScope: 'owner',
      requestId: 'request-2',
      runId: 'run-2',
    });
    assert.equal(replacement.created, true);
  });

  void it('interrupts only runs owned by the selected lease', async () => {
    const store = createInMemoryRivetWebAppRunStore();
    for (const hostId of ['host-a', 'host-b']) {
      await store.createRun({
        componentId: 'button',
        createdAt: 1,
        hostId,
        ...activeLease(`lease-${hostId}`),
        ownerScope: 'owner',
        requestId: `request-${hostId}`,
        runId: `run-${hostId}`,
      });
    }

    const interrupted = await store.interruptRunsByLease('lease-host-a', 'Host A stopped.');

    assert.deepEqual(
      interrupted.map(({ runId }) => runId),
      ['run-host-a'],
    );
    assert.equal((await store.getRun('run-host-a'))?.status, 'interrupted');
    assert.equal((await store.getRun('run-host-b'))?.status, 'running');
  });

  void it('renews only live matching leases and atomically recovers expired Deployment owners', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const store = createInMemoryRivetWebAppRunStore();
    const live = await store.createRun({
      componentId: 'button',
      createdAt: 1,
      hostId: 'deleted-deployment-pod',
      leaseDurationMs: 60_000,
      leaseId: 'old-pod-lease',
      ownerScope: 'owner',
      requestId: 'request-live',
      runId: 'run-live',
    });
    const orphan = await store.createRun({
      componentId: 'button',
      createdAt: 1,
      hostId: 'deleted-deployment-pod',
      leaseDurationMs: 60_000,
      leaseId: 'old-pod-lease',
      ownerScope: 'owner',
      requestId: 'request-orphan',
      runId: 'run-orphan',
    });
    await store.createRun({
      componentId: 'button',
      createdAt: 1,
      hostId: 'deleted-deployment-pod',
      leaseDurationMs: 1,
      leaseId: 'expired-pod-lease',
      ownerScope: 'owner',
      requestId: 'request-expired',
      runId: 'run-expired',
    });

    t.mock.timers.tick(2);
    assert.deepEqual(await store.renewRunLeases('old-pod-lease', ['run-live'], 120_000), ['run-live']);
    assert.deepEqual(await store.renewRunLeases('expired-pod-lease', ['run-expired'], 120_000), []);
    assert.ok((await store.getRun('run-live'))!.leaseExpiresAt > live.run.leaseExpiresAt);
    assert.equal((await store.getRun('run-orphan'))?.leaseExpiresAt, orphan.run.leaseExpiresAt);
    assert.equal(
      await store.appendEvent('run-live', 'wrong-lease', {
        type: 'action.completed',
        requestId: 'request-live',
        runId: 'run-live',
        statePatch: {},
      }),
      undefined,
    );

    const replacementGateway = createRivetWebAppWebSocketGateway({ hostId: 'replacement-pod', runStore: store });
    assert.equal(await replacementGateway.recoverInterruptedRuns(), 1);
    assert.equal((await store.getRun('run-expired'))?.status, 'interrupted');
    assert.equal((await store.getRun('run-live'))?.status, 'running');
    assert.equal(
      await store.appendEvent('run-expired', 'expired-pod-lease', {
        type: 'action.completed',
        requestId: 'request-expired',
        runId: 'run-expired',
        statePatch: {},
      }),
      undefined,
    );
    await replacementGateway.dispose();
  });

  void it('keeps owner and request IDs distinct even when either contains a null character', async () => {
    const store = createInMemoryRivetWebAppRunStore();
    await store.createRun({
      componentId: 'button-a',
      createdAt: 1,
      hostId: 'host',
      ...activeLease('lease-a'),
      ownerScope: 'owner',
      requestId: '\0request',
      runId: 'run-a',
    });
    await store.createRun({
      componentId: 'button-b',
      createdAt: 2,
      hostId: 'host',
      ...activeLease('lease-b'),
      ownerScope: 'owner\0',
      requestId: 'request',
      runId: 'run-b',
    });

    assert.equal((await store.getRunByRequestId('owner', '\0request'))?.runId, 'run-a');
    assert.equal((await store.getRunByRequestId('owner\0', 'request'))?.runId, 'run-b');
  });

  void it('protects stored run identity and snapshots from caller mutation', async () => {
    const store = createInMemoryRivetWebAppRunStore();
    await store.createRun({
      componentId: 'button',
      createdAt: 1,
      hostId: 'host',
      ...activeLease(),
      ownerScope: 'owner',
      requestId: 'request',
      runId: 'run',
    });

    await assert.rejects(
      () =>
        store.appendEvent('run', TEST_LEASE_ID, {
          type: 'action.completed',
          requestId: 'another-request',
          runId: 'run',
          statePatch: {},
        }),
      /event identity/,
    );
    await assert.rejects(
      () =>
        store.createRun({
          componentId: 'button',
          createdAt: 2,
          hostId: 'host',
          ...activeLease('another-lease'),
          ownerScope: 'owner',
          requestId: 'another-request',
          runId: 'run',
        }),
      /run ID.*already in use/,
    );

    await store.appendEvent('run', TEST_LEASE_ID, {
      type: 'action.completed',
      requestId: 'request',
      runId: 'run',
      statePatch: { nested: { value: 'original' } },
    });
    const snapshot = await store.getRun('run');
    assert.ok(snapshot);
    const completed = snapshot.events.at(-1);
    assert.equal(completed?.type, 'action.completed');
    if (completed?.type === 'action.completed') {
      (completed.statePatch.nested as { value: string }).value = 'mutated';
    }
    const stored = await store.getRun('run');
    assert.deepEqual(stored?.events.at(-1), {
      type: 'action.completed',
      requestId: 'request',
      runId: 'run',
      sequence: 1,
      statePatch: { nested: { value: 'original' } },
    });
  });

  void it('interrupts active runs and closes owned sockets when disposed', async () => {
    const held = makeHeldAction();
    const failedRuns: Array<{ outcome: string; requestId: string; runId: string }> = [];
    const harness = await createHarness(
      held.project,
      undefined,
      {},
      {
        createProcessorOptions: held.options,
        onRunFailed({ outcome, requestId, runId }) {
          failedRuns.push({ outcome, requestId, runId });
        },
      },
    );
    const client = await harness.connect();
    const messages = collectMessages(client);

    try {
      client.send(JSON.stringify(makeStartMessage('request-dispose')));
      const accepted = await messages.next('action.accepted');
      await held.started;
      const closePromise = waitForClose(client);
      const disposal = harness.gateway.dispose({ interrupt: true });
      const interrupted = await messages.next('action.interrupted');

      assert.match(interrupted.error, /server stopped/);
      assert.equal(held.signal?.aborted, true);
      assert.equal(harness.gateway.getActiveRunCount(), 1);
      held.release();
      await disposal;
      assert.equal((await closePromise).code, 1012);
      assert.equal(harness.gateway.getActiveRunCount(), 0);
      assert.deepEqual(failedRuns, [
        {
          outcome: 'interrupted',
          requestId: 'request-dispose',
          runId: accepted.runId,
        },
      ]);
    } finally {
      held.release();
      await harness.gateway.dispose({ interrupt: true });
    }
  });

  void it('retries failed interruption persistence while retaining unsettled work', async () => {
    const baseStore = createInMemoryRivetWebAppRunStore();
    let attempts = 0;
    const failingStore = {
      ...baseStore,
      async interruptRunsByLease(...args: Parameters<typeof baseStore.interruptRunsByLease>) {
        if (++attempts === 1) throw new Error('Interruption persistence failed.');
        return baseStore.interruptRunsByLease(...args);
      },
    };
    const held = makeHeldAction();
    const harness = await createHarness(held.project, undefined, { runStore: failingStore }, {
      createProcessorOptions: held.options,
    });
    const client = await harness.connect();
    const messages = collectMessages(client);

    try {
      client.send(JSON.stringify(makeStartMessage('request-disposal-retry')));
      await messages.next('action.accepted');
      await held.started;
      const closePromise = waitForClose(client);
      const failed = harness.gateway.dispose({ interrupt: true });
      assert.equal(harness.gateway.dispose({ interrupt: true }), failed, 'Concurrent callers must join one disposal');
      await assert.rejects(failed, /Interruption persistence failed/);
      assert.equal((await closePromise).code, 1012);
      assert.equal(harness.gateway.getActiveRunCount(), 1);

      let disposed = false;
      const retry = harness.gateway.dispose({ interrupt: true });
      void retry.then(() => { disposed = true; }, () => {});
      assert.notEqual(retry, failed, 'A rejected disposal must not poison later cleanup');
      await waitForCondition(() => attempts === 2);
      assert.equal(disposed, false);
      held.release();
      await retry;
      assert.equal(attempts, 2);
      assert.equal(harness.gateway.getActiveRunCount(), 0);
    } finally {
      held.release();
      await harness.gateway.dispose({ interrupt: true }).catch(() => {});
    }
  });

  void it('rejects connections made after disposal without starting heartbeat ownership', async () => {
    const harness = await createHarness(makeProject());
    await harness.gateway.dispose();

    const client = trackWebAppTestSocket(new WebSocket(harness.url));
    const close = await waitForClose(client);

    assert.equal(close.code, 1012);
    await harness.gateway.dispose();
  });

  void it('closes a failed run-store connection even when the observability hook throws', async () => {
    const baseStore = createInMemoryRivetWebAppRunStore();
    const failingStore = {
      ...baseStore,
      async getRun() {
        throw new Error('Run lookup failed.');
      },
    };
    const harness = await createHarness(makeProject(), undefined, {
      onError: () => {
        throw new Error('Telemetry failed.');
      },
      runStore: failingStore,
    });
    const client = await harness.connect();
    const closePromise = waitForClose(client);

    client.send(JSON.stringify({ type: 'run.resume', runId: 'run', lastSequence: 0 }));

    assert.equal((await closePromise).code, 1011);
  });

  void it('aborts on cancellation persistence failure and releases capacity only after settlement', async () => {
    const baseStore = createInMemoryRivetWebAppRunStore();
    const failingStore = {
      ...baseStore,
      async appendEvent(...args: Parameters<typeof baseStore.appendEvent>) {
        if (args[2].type === 'action.cancelled') throw new Error('Cancellation persistence failed.');
        return baseStore.appendEvent(...args);
      },
    };
    const held = makeHeldAction();
    const harness = await createHarness(held.project, undefined, { runStore: failingStore }, {
      createProcessorOptions: held.options,
    });
    const client = await harness.connect();
    const messages = collectMessages(client);

    try {
      client.send(JSON.stringify(makeStartMessage('request-cancel-store-failure')));
      const accepted = await messages.next('action.accepted');
      await held.started;
      const closePromise = waitForClose(client);
      client.send(JSON.stringify({ type: 'action.cancel', runId: accepted.runId }));

      assert.equal((await closePromise).code, 1011);
      assert.equal(held.signal?.aborted, true);
      assert.equal(harness.gateway.getActiveRunCount(), 1);
      held.release();
      await waitForCondition(() => harness.gateway.getActiveRunCount() === 0);
    } finally {
      held.release();
      await harness.gateway.dispose({ interrupt: true });
    }
  });
});

const makeProject = (delay = 0): Project => makeWebAppProject({ delay, includeProgress: true });

function makeHeldAction() {
  const started = createDeferred<void>();
  const completion = createDeferred<void>();
  let signal: AbortSignal | undefined;
  const project = makeExternalStatusProject('holdAction');
  return {
    project,
    get signal() {
      return signal;
    },
    started: started.promise,
    release: () => completion.resolve(),
    options: {
      externalFunctions: {
        async holdAction(context: unknown, value: unknown) {
          signal = (context as { signal: AbortSignal }).signal;
          started.resolve();
          await completion.promise;
          return { type: 'string' as const, value: String(value) };
        },
      },
    },
  };
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });
  return { promise, reject, resolve };
}

async function waitForCondition(predicate: () => boolean, timeoutMs = 1_000): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (!predicate()) {
    if (performance.now() >= deadline) throw new Error('Timed out waiting for condition.');
    await delay(0);
  }
}
