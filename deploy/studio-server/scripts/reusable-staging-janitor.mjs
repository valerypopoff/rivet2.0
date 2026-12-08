import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createKubernetesTransport } from './lib/execution-autoscaler-kubernetes.mjs';
import { qualificationHash } from './lib/runtime-qualification-execution.mjs';
import { reusableStagingSettings, ReusableStagingState, stagingOwner } from './lib/reusable-staging-state.mjs';
import {
  stopExpiredStagingWriter,
  settleStaging,
  cleanupStaging,
  verifyStagingCleanup,
} from './lib/reusable-staging-cleanup.mjs';
import { stagingCloudReader } from './lib/reusable-staging-cloud.mjs';
import {
  settleRetainedStaging,
  cleanupRetainedStaging,
  verifyRetainedStagingCleanup,
} from './lib/retained-staging-cleanup.mjs';
import { pollStagingReadiness } from './lib/staging-readiness-poll.mjs';
import { recoverStagingOperation } from './lib/staging-independent-recovery.mjs';
import { stagingCleanupStatus } from './lib/staging-recovery-contract.mjs';
import { stagingWriterNode, proveStagingWriterExit } from './lib/staging-actor-observation.mjs';
// Export the existing implementations for the packaged controller-boundary
// fixture; its provider-facing availability checks use Kind's actual route.
export { RetainedStagingRecoveryContext } from './lib/retained-staging-recovery-context.mjs';
export { verifyStagingRecoveryCapabilities } from './lib/staging-recovery-capabilities.mjs';
export { createKubernetesTransport, ReusableStagingState };

export async function waitForStagingCleanup(label, check, isStopping = () => false, options = {}) {
  const stopped = () => assert.ok(!isStopping(), `Janitor blocked: ${label}`);
  return pollStagingReadiness(
    async (remaining) => {
      stopped();
      const result = await check(remaining);
      stopped();
      return result;
    },
    { timeoutMs: 180000, intervalMs: 1000, timeoutMessage: `Janitor blocked: ${label}`, ...options },
  );
}

export async function stagingJanitorPass({
  api,
  cloud,
  settings,
  owner,
  wait,
  now = Date.now,
  recoveryOptions = {},
  capabilities,
}) {
  await cloud.project();
  const cluster = await api.json('GET', '/api/v1/namespaces/kube-system');
  assert.equal(cluster?.metadata.uid, settings.clusterUid);
  const pod = await api.json('GET', `/api/v1/namespaces/${settings.controlNamespace}/pods/${owner.name}`);
  assert.equal(pod?.metadata.uid, owner.uid);
  assert.ok(!pod.metadata.deletionTimestamp);
  const root = `/api/v1/namespaces/${settings.controlNamespace}/configmaps`;
  const healthPath = `${root}/rivet-qualification-janitor-health`;
  const previous = await api.json('GET', healthPath);
  assert.ok(previous);
  const before = JSON.parse(previous.data?.health ?? '{}');
  if (before.podUid && before.podUid !== owner.uid) {
    const old = await api.json('GET', `/api/v1/namespaces/${settings.controlNamespace}/pods/${before.podName}`);
    assert.ok(!old || old.metadata.uid !== before.podUid, 'A live/paused previous janitor blocks takeover');
    if (settings.recoveryContract)
      await proveStagingWriterExit(
        api,
        { namespace: settings.controlNamespace, name: before.podName, uid: before.podUid },
        before.node,
      );
  }
  if (settings.recoveryContract)
    assert.equal(capabilities?.contract, settings.recoveryContract, 'Packaged recovery capabilities are unconfirmed');
  await api.json('PUT', healthPath, {
    ...previous,
    data: {
      health: JSON.stringify({
        clusterUid: settings.clusterUid,
        driverDigest: settings.approvedDriverDigest,
        podName: owner.name,
        podUid: owner.uid,
        observedAt: now(),
        ...(settings.recoveryContract
          ? { node: await stagingWriterNode(api, owner), recoveryContract: capabilities.contract }
          : {}),
      }),
    },
  });
  const records = await api.json('GET', `${root}?labelSelector=${encodeURIComponent(stagingOwner)}`);
  const outcomes = [];
  for (const object of records.items) {
    let operation;
    try {
      const record = JSON.parse(object.data.record);
      operation = record.operation;
      const { inputHash, ...input } = operation;
      assert.equal(qualificationHash(input), inputHash, 'Operation input changed');
      assert.ok(record.cleanupVerified === undefined || typeof record.cleanupVerified === 'boolean');
      if (record.cleanupVerified === true && stagingCleanupStatus(record).handoffComplete) {
        assert.equal(record.closed, true);
        assert.equal(record.phase, 'cleaned');
        continue; // Completed history needs no new driver's cleanup authority.
      }
      assert.equal(
        operation.driverBundleSha256,
        settings.approvedDriverDigest,
        'Janitor has not approved this driver version',
      );
      if (operation.recovery && settings.recoveryContract) {
        const state = new ReusableStagingState(api, settings, operation);
        assert.ok(state.application, 'Independent recovery requires the retained application contract');
        const status = await recoverStagingOperation(state, owner, { now, ...recoveryOptions });
        if (status)
          outcomes.push({
            operationId: operation.operationId,
            status: status.handoffComplete ? `recovered-${status.disposition}` : 'recovery-held',
          });
        continue;
      }
      if (Date.parse(operation.expiresAt) > now()) continue;
      assert.ok(Number.isFinite(Date.parse(operation.expiresAt)));
      const state = new ReusableStagingState(api, settings, operation);
      await state.read();
      await stopExpiredStagingWriter(state, wait);
      if (state.application) {
        await state.claimCleanup(owner, { expired: true });
        const retained = await state.application.read();
        if (retained?.record.phase === 'owned' || !(await state.read()).record.retainedApplication) {
          await settleRetainedStaging(state, owner, wait);
          await cleanupRetainedStaging(state, null, owner); // Preserve data and quarantine; no unreviewed application writes.
        }
        const verified = await verifyRetainedStagingCleanup(state);
        outcomes.push({
          operationId: operation.operationId,
          status: verified.retainedApplication.phase === 'idle' ? 'retained-cleaned' : 'retained-quarantined',
        });
        continue;
      }
      const current = (await state.read()).record;
      if (!current.namespaceDeleteIssued) {
        await settleStaging(state, cloud, owner, wait);
        await cleanupStaging(state, owner);
      } else await state.claimCleanup(owner, { expired: true });
      const verified = await verifyStagingCleanup(state, cloud);
      outcomes.push({
        operationId: operation.operationId,
        status: verified ? 'cleaned' : 'awaiting-controller-cleanup',
      });
    } catch {
      outcomes.push({
        operationId: operation?.operationId ?? object.metadata.name,
        status: 'blocked-inspect-private-registry',
      });
    }
  }
  return outcomes;
}

async function main() {
  const settings = reusableStagingSettings(
    JSON.parse(await fs.readFile(process.env.RIVET_QUALIFICATION_SETTINGS_FILE, 'utf8')),
  );
  const owner = { namespace: settings.controlNamespace, name: process.env.POD_NAME, uid: process.env.POD_UID };
  assert.ok(owner.name && owner.uid);
  const WebSocketClass = createRequire('/app/packages/studio-server-api/package.json')('ws');
  const api = createKubernetesTransport({ origin: settings.inClusterServer ?? settings.clusterServer, WebSocketClass });
  const cloud = stagingCloudReader(settings);
  const capabilities = settings.recoveryContract
    ? await (
        await import('./lib/staging-recovery-capabilities.mjs')
      ).verifyStagingRecoveryCapabilities({ api, settings })
    : undefined;
  let stopping = false;
  const cancellation = new AbortController();
  for (const signal of ['SIGTERM', 'SIGINT'])
    process.once(signal, () => {
      stopping = true;
      cancellation.abort(Error('Janitor owner is stopping'));
    });
  const wait = (label, check) => waitForStagingCleanup(label, check, () => stopping);
  let previous = '';
  while (!stopping) {
    const results = await stagingJanitorPass({
      api,
      cloud,
      settings,
      owner,
      wait,
      capabilities,
      recoveryOptions: { signal: cancellation.signal },
    });
    const current = JSON.stringify(results);
    if (current !== previous) {
      console.log(current);
      previous = current;
    }
    await new Promise((resolve) => setTimeout(resolve, 15000));
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
