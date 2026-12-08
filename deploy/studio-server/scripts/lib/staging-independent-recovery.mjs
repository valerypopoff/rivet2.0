import assert from 'node:assert/strict';
import { completedRetainedReceipt } from './retained-staging-application.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { classifyStagingActor, stagingActorLost, stagingWriterPath } from './staging-actor-observation.mjs';
import {
  stagingRecoveryAdmission,
  stagingRecoveryDeadline,
  stagingCleanupStatus,
  stagingReceiptHash,
  stagingWriterStopped,
} from './staging-recovery-contract.mjs';
import { retireStagingActor } from './reusable-staging-cleanup.mjs';
import {
  settleRetainedStaging,
  cleanupRetainedStaging,
  verifyRetainedStagingCleanup,
} from './retained-staging-cleanup.mjs';
import { RetainedStagingRecoveryContext } from './retained-staging-recovery-context.mjs';
import { restoreStagingRecoveryCheckpoint } from './staging-recovery-checkpoint.mjs';
import { privateCloudEvidence } from './private-cloud-evidence.mjs';
import { stagingAccessToken } from './reusable-staging-cloud.mjs';
import { pollManagedStagingReadiness } from './staging-readiness-poll.mjs';
import { withManagedGateSignal, waitForManagedGateCommands } from './managed-gate-command.mjs';

export async function recoverStagingOperation(
  state,
  owner,
  {
    now = Date.now,
    signal,
    directoryRoot = '/recovery',
    createContext = (s, o, options) => new RetainedStagingRecoveryContext(s, o, options).initialize(),
    evidence,
  } = {},
) {
  const admission = stagingRecoveryAdmission(state.operation);
  assert.ok(
    admission && admission.contract === state.settings.recoveryContract,
    'Independent recovery was not admitted',
  );
  assert.equal(admission.evidenceBucket, state.settings.evidenceBucket);
  let record = (await state.read()).record;
  if (stagingCleanupStatus(record).handoffComplete) return stagingCleanupStatus(record);
  const observation = classifyStagingActor(await state.api.json('GET', stagingWriterPath(record.actor)), record.actor);
  if (!record.recovery && !stagingActorLost(observation) && now() < Date.parse(state.operation.expiresAt)) return null;
  if (!record.recovery) {
    const started = now();
    assert.ok(started < Date.parse(admission.cleanupDeadline), 'Original cleanup deadline expired');
    await state.change((r) => {
      assert.ok(!r.recovery);
      r.closed = true;
      r.recovery = {
        contract: admission.contract,
        startedAt: new Date(started).toISOString(),
        deadline: new Date(
          Math.min(started + admission.maxRecoveryMs, Date.parse(admission.cleanupDeadline)),
        ).toISOString(),
        observation,
      };
    });
    record = (await state.read()).record;
  }
  const end = stagingRecoveryDeadline(state.operation, record.recovery);
  const monotonicEnd = performance.now() + (end - now());
  const remaining = () => {
    signal?.throwIfAborted();
    const ms = Math.ceil(Math.min(end - now(), monotonicEnd - performance.now()));
    assert.ok(ms > 0, 'Original recovery deadline expired; staging remains held');
    return ms;
  };
  const originalApi = state.api;
  const recoverySignal = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(remaining())])
    : AbortSignal.timeout(remaining());
  state.api = {
    json: (...args) =>
      (originalApi.withTimeout?.(remaining(), { signal: recoverySignal }) ?? originalApi).json(...args),
    exec: (...args) =>
      (originalApi.withTimeout?.(remaining(), { signal: recoverySignal }) ?? originalApi).exec(...args),
  };
  const wait = (label, check) =>
    pollManagedStagingReadiness(check, {
      timeoutMs: remaining(),
      intervalMs: 500,
      signal: recoverySignal,
      timeoutMessage: `Recovery blocked: ${label}`,
    });
  let gate;
  try {
    return await withManagedGateSignal(recoverySignal, async () => {
      if (record.recovery.hold && !completedRetainedReceipt(await state.application.read(), record, state.operation))
        return { ...stagingCleanupStatus(record), hold: record.recovery.hold };
      await retireStagingActor(state, wait, { expired: now() >= Date.parse(state.operation.expiresAt) });
      await state.claimCleanup(owner, { recovering: true });
      state.fenceCleanup(owner);
      record = (await state.read()).record;
      assert.ok(stagingWriterStopped(record));
      await state.change((r) => {
        if (
          r.fixtureFolder &&
          r.workers.some((w) => (!w.closed || w.failed) && ['prepare', 'upgrade', 'autoscaling'].includes(w.phase))
        )
          r.recovery.fixtureWorkUnconfirmed = true;
        const retirementHash = stagingReceiptHash(r.writerStopped);
        for (const worker of r.workers.filter((w) => !w.closed))
          Object.assign(worker, {
            closed: true,
            failed: true,
            retired: true,
            retirementHash,
            outcome: 'unknown-no-replay',
          });
      });
      assert.ok(
        !(await state.read()).record.recovery.fixtureWorkUnconfirmed,
        'Original fixture command outcome remains unknown; preserve responses and recordings for reviewed recovery',
      );
      if (!record.cleanupVerified) {
        const finished = await state.application.read();
        const acknowledgedFinish = completedRetainedReceipt(finished, record, state.operation);
        if (!acknowledgedFinish) await settleRetainedStaging(state, owner, wait);
        record = (await state.read()).record;
        if (!acknowledgedFinish && record.retainedCleanup?.phase !== 'not-acquired') {
          // These steps only read. Failed installation/durability admission can
          // still use the existing data-preserving quarantine path.
          try {
            const directory = path.join(directoryRoot, state.operation.operationId, owner.uid);
            await fs.mkdir(directory, { recursive: true, mode: 0o700 });
            gate = await createContext(state, owner, { directory, remaining, wait });
            await gate.reconcileInstallation();
            if (record.fixtureFolder) {
              const cloud =
                evidence ??
                privateCloudEvidence({
                  bucket: admission.evidenceBucket,
                  prefix: `qualification/${state.operation.operationId}`,
                  remainingMs: remaining,
                  signal: recoverySignal,
                  token: (ms, s) => stagingAccessToken(fetch, { timeoutMs: ms, signal: s }),
                });
              await restoreStagingRecoveryCheckpoint(state, cloud, directory);
            }
          } catch {
            await gate?.close();
            gate = null;
          }
        }
        if (!acknowledgedFinish) await cleanupRetainedStaging(state, gate, owner, { recovery: !!gate });
      }
      const result = {
        protocol: 1,
        ...Object.fromEntries(
          ['operationId', 'inputHash', 'projectId', 'projectNumber'].map((key) => [key, state.operation[key]]),
        ),
        ...(await verifyRetainedStagingCleanup(state)),
      };
      await gate?.close();
      gate = null;
      await waitForManagedGateCommands();
      remaining();
      await state.assertCleanupOwner(owner);
      await state.change((r) => {
        assert.ok(!r.recoveryReceipt, 'Independent recovery receipt is immutable');
        if (r.recovery.hold) {
          r.recovery.reconciledHold = { hold: r.recovery.hold, observedAt: new Date(now()).toISOString() };
          delete r.recovery.hold;
        }
        r.recoveryReceipt = {
          contract: admission.contract,
          operationId: state.operation.operationId,
          inputHash: state.operation.inputHash,
          qualificationOutcome: 'failed',
          owner: structuredClone(owner),
          result,
          resultHash: stagingReceiptHash(result),
          writerExitHash: stagingReceiptHash(r.writerStopped),
        };
      });
      const status = stagingCleanupStatus((await state.read()).record);
      assert.ok(status.handoffComplete, 'Independent terminal handoff was not acknowledged');
      return status;
    });
  } catch (error) {
    // Unknown cleanup stays held. An already durable terminal receipt must not
    // acquire a contradictory hold; neither case renews the original window.
    const completed = await state
      .read()
      .then(({ record: value }) => stagingCleanupStatus(value).handoffComplete)
      .catch(() => false);
    if (now() < end && !completed && !record.recovery.hold)
      await state
        .change((r) => {
          if (stagingCleanupStatus(r).handoffComplete) return;
          r.recovery.hold ??= {
            reason: 'independent-recovery-unconfirmed',
            boundary: !r.writerStopped
              ? 'writer-exit'
              : !r.acceptedWorkSettled
                ? 'application-settlement'
                : 'cleanup-handoff',
            observedAt: new Date(now()).toISOString(),
          };
        })
        .catch(() => {});
    throw error;
  } finally {
    await gate?.close();
    state.api = originalApi;
    delete state.cleanupFence;
  }
}
