import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { assertDistinctHaBrowserRuns } from './ha-browser-compatibility.mjs';

/** One browser fixture's accepted run. Capabilities never enter the public
 * state. A per-probe secret makes diagnostic session aliases unlinkable. */
export function createHaBrowserRunObserver({ now = Date.now, createReliableInbox } = {}) {
  const secret = randomBytes(32);
  let nextSocket = 0;
  let run;
  let observingRun = true;
  let previousRun;
  const alias = (capability) => createHmac('sha256', secret).update(capability).digest('hex').slice(0, 24);
  const matches = (socket, requestId) => run && socket.session === run.session && requestId === run.requestId;
  const snapshot = () =>
    run
      ? {
          session: run.session,
          requestId: run.requestId,
          protocol: run.protocol,
          originalSocket: run.original.id,
          ...(run.original.owner && { owner: run.original.owner }),
          ...(run.original.incarnation && { incarnation: run.original.incarnation }),
          sentRuns: run.sentRuns,
          acceptedAt: run.acceptedAt,
          pausedAt: run.pausedAt,
          resumeClick: run.resumeClick,
          sentResumes: run.sentResumes,
          resumedAt: run.resumedAt,
          completedAt: run.completedAt,
          error: run.error,
        }
      : null;
  return {
    open() {
      return { id: ++nextSocket, closed: false, ready: false, resumed: false, session: null, protocol: null };
    },
    close(socket) {
      socket.closed = true;
      if (run?.inboxSocket === socket) run.inbox?.resetTransfer();
    },
    receive(socket, message) {
      if (socket.closed) return;
      if (message.message === 'executor-session') {
        socket.ready = false;
        socket.resumed = message.data?.resumed === true;
        socket.protocol = message.data?.protocol;
        socket.session =
          [1, 2].includes(socket.protocol) && /^[A-Za-z0-9_-]{43}$/.test(message.data?.capability ?? '')
            ? alias(message.data.capability)
            : null;
      } else if (message.message === 'executor-session-ready') {
        socket.ready = !!socket.session && message.data?.protocol === socket.protocol;
      }
      if (message.message === 'executor-reliable') {
        if (!observingRun || !run || socket.session !== run.session) return;
        assert.equal(socket.protocol, 2);
        if (run.inboxSocket !== socket) {
          run.inbox.resetTransfer();
          run.inboxSocket = socket;
        }
        const item = run.inbox.receive(message.data);
        if (item?.text === undefined) return; // Partial transfer or already observed replay.
        message = JSON.parse(item.text);
      }
      if (!observingRun || !matches(socket, message.requestId)) return;
      if (message.message === 'start') run.acceptedAt ??= now();
      if (message.message === 'pause') run.pausedAt ??= now();
      if (message.message === 'resume' && run.resumeClick) run.resumedAt ??= now();
      if (message.message === 'done') {
        run.completedAt ??= now();
        run.outputs = message.data?.results;
      }
      if (message.message === 'error') {
        run.error = true;
        run.failedAt ??= now();
      }
    },
    sent(socket, message) {
      if (!observingRun) return;
      const requestId = message.data?.requestId;
      if (message.type === 'run') {
        if (!run) {
          assert.ok(socket.ready && socket.session && typeof requestId === 'string' && requestId);
          run = {
            session: socket.session,
            protocol: socket.protocol,
            requestId,
            original: socket,
            sentRuns: 0,
            sentResumes: 0,
          };
          if (socket.protocol === 2) {
            assert.equal(typeof createReliableInbox, 'function', 'Protocol two requires the real reliable decoder');
            run.inbox = createReliableInbox(() => {
              run.error = true;
            });
          }
        }
        // A second run on a different session is also a replay of this fixture.
        run.sentRuns++;
      }
      if (message.type === 'resume' && matches(socket, requestId)) run.sentResumes++;
    },
    ready(sockets, { replacedProxy = false } = {}) {
      if (
        run?.acceptedAt === undefined ||
        run.pausedAt === undefined ||
        run.completedAt !== undefined ||
        run.error ||
        run.sentRuns !== 1
      )
        return false;
      if (replacedProxy && !run.original.closed) return false;
      const live = [...sockets].filter((s) => !s.closed && s.session === run.session);
      return (
        live.length === 1 &&
        live[0].ready &&
        live[0].protocol === run.protocol &&
        (live[0] === run.original || live[0].resumed)
      );
    },
    accepted() {
      return (
        run?.acceptedAt !== undefined &&
        run.pausedAt !== undefined &&
        run.completedAt === undefined &&
        run.sentRuns === 1 &&
        !run.error
      );
    },
    settled() {
      // A decoder error or lost acknowledgement is not a terminal server event.
      return !run || (run.sentRuns === 1 && (run.completedAt !== undefined || run.failedAt !== undefined));
    },
    click(sockets, options) {
      assert.equal(run?.resumeClick, undefined, 'Cannot repeat an uncertain Resume click');
      assert.ok(this.ready(sockets, options), 'The accepted run session is not ready for Resume');
      run.resumeClick = { at: now(), sockets: [...sockets].map((s) => ({ ...s })) };
    },
    assertResumed() {
      assert.ok(run?.resumeClick, 'Resume was not clicked');
      assert.equal(run.sentRuns, 1, 'The accepted run was dispatched more than once');
      assert.equal(run.sentResumes, 1, 'Resume must be sent exactly once for the accepted run session');
      assert.ok(run.resumedAt !== undefined, 'The accepted run did not acknowledge Resume');
      assert.ok(run.completedAt !== undefined && !run.error, 'The accepted run did not complete');
      run.inbox?.clear();
      observingRun = false; // Later deliberate runs in finish() are separate proofs.
    },
    assertOutput(expected) {
      assert.ok(run?.acceptedAt !== undefined && run.completedAt !== undefined && !run.error);
      assert.equal(run.sentRuns, 1, 'Exactly one dispatch must produce the observed terminal result');
      assert.deepEqual(run.outputs, expected, 'The actual run returned an unexpected snapshot');
      if (previousRun) assertDistinctHaBrowserRuns(previousRun, run);
      return snapshot();
    },
    nextRun() {
      assert.ok(run?.completedAt !== undefined && !run.error && !observingRun);
      assert.equal(previousRun, undefined, 'Only one deliberate post-save run is part of this proof');
      previousRun = snapshot();
      run = undefined;
      observingRun = true;
      return previousRun;
    },
    clear() {
      run?.inbox?.clear();
      observingRun = false;
    },
    snapshot,
  };
}
