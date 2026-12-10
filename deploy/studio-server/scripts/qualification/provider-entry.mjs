import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { ReusableProviderGate, root, until } from './provider-gate.mjs';
import { FixtureJournal } from './fixture-journal.mjs';
import { captureStagingDataProvenance } from '../lib/staging-data-provenance.mjs';
import { assertRetainedPreparationOrigin } from '../lib/retained-staging-reuse.mjs';
import {
  retainedStagingOriginProof,
  readStagingOriginStores,
  assertStagingOriginStores,
} from '../lib/staging-bootstrap-origin.mjs';
import { runProviderAutoscaling } from './provider-autoscaling.mjs';
import { runProviderProxyHpa, processStartTicks } from './provider-proxy-hpa.mjs';
import { createKubernetesTransport } from '../lib/execution-autoscaler-kubernetes.mjs';
import { ReusableStagingState, reusableStagingSettings } from '../lib/reusable-staging-state.mjs';
import { stagingCloudReader } from '../lib/reusable-staging-cloud.mjs';
import {
  observeStagingInventory,
  settleStaging,
  cleanupStaging,
  verifyStagingCleanup,
} from '../lib/reusable-staging-cleanup.mjs';
import { runOrdinaryRuntimeUpgrade, waitForOrdinaryRuntime } from '../lib/runtime-upgrade-qualification.mjs';
import { HaReleaseProbes } from '../lib/ha-release-probes.mjs';
import { assertReleaseManifestMatchesCurrentChart } from '../lib/studio-server-release-manifest.mjs';
import { qualificationHash } from '../lib/runtime-qualification-execution.mjs';
import { startHaWebAppTraffic } from '../lib/ha-workflow-traffic.mjs';
import { startQualificationWorkflowTraffic } from '../lib/retained-workflow-traffic.mjs';
import { waitForManagedGateCommands } from '../kubernetes-managed-release-gate.mjs';
import { withManagedGateSignal } from '../lib/managed-gate-command.mjs';
import { adoptProviderOverlap, startProviderOverlapProbe, startProviderBrowsers } from './provider-overlap.mjs';
import { verifyActorSource } from '../../images/qualification/verify-source.mjs';
import { applicationInputDigest, operationToolingSource } from '../lib/release-tooling.mjs';
import { ProviderRequestContinuity } from './provider-request-continuity.mjs';
import { prepareProviderQualificationSettings, verifyProviderQualificationSettings } from './provider-settings.mjs';
import { qualificationSafetyDigest, releaseQualificationPlan } from '../lib/release-qualification-policy.mjs';
import { describeProviderPhaseReceipt, writeProviderPhaseReceipt } from '../lib/provider-phase-receipt.mjs';
import { providerProgressStep, markProviderFailure } from '../lib/provider-progress.mjs';
import { qualificationTimeouts } from '../lib/runtime-qualification-driver.mjs';
import { runProviderSizing } from './provider-sizing.mjs';
import {
  settleRetainedStaging,
  cleanupRetainedStaging,
  verifyRetainedStagingCleanup,
} from '../lib/retained-staging-cleanup.mjs';
export { ReusableProviderGate, withManagedGateSignal, waitForManagedGateCommands };

export function normalizeProviderAutoscaling(raw, hpa) {
  const result = (name) => {
    const phase = raw.phases.find((p) => p.name === name);
    assert.ok(phase);
    return phase.result;
  };
  const drain = result('long-work-retirement-restart-serialization-and-returning-demand');
  const acceptedWorkRecorded = raw.accepted.some((r) =>
    r.responses?.some(
      (response) => response.correlationId === drain.longCorrelation && r.recordings?.[response.correlationId],
    ),
  );
  assert.equal(acceptedWorkRecorded, true);
  return {
    ...raw,
    drain: { ...drain, acceptedWorkRecorded },
    metrics: result('missing-and-stale-metrics-never-mean-idle'),
    proxyHpa: { ...hpa, readyUids: hpa.scaleUpObservation.readyUids },
  };
}

/** No phase is resumable by rerunning it. A failed phase leaves its intent and
 * owned state for settlement/inspection, never another seed or execution POST. */
export async function executeProviderPhase({
  phase,
  operation,
  state,
  cloud,
  actor,
  gate,
  privateDirectory,
  qualificationPassed = false,
  wait = until,
  step = async (_name, action) => action(),
  signal,
}) {
  if (phase === 'upgrade')
    gate.rolloutStep = async (name, action) => {
      // Additional per-owner progress is diagnostic, not new rollout authority.
      await step(`rollout-${name.split(':')[0]}`, async () => {}, Infinity).catch(() => {});
      return action();
    };
  const bind = (result) => ({
    ...result,
    protocol: 1,
    ...Object.fromEntries(['operationId', 'inputHash', 'projectId', 'projectNumber'].map((k) => [k, operation[k]])),
  });
  if (phase === 'armExpiry') {
    if (operation.developerOverlapProfile) await gate.verifyOverlapCapacity();
    await cloud.project();
    if (operation.qualification?.tier !== 'focused') await gate.verifyLocalBrowserFixture();
    await gate.verifySharedPrerequisites();
    return bind(await state.arm(actor));
  }
  if (phase === 'settle') {
    const inventory = await step('settlement', () =>
      state.application ? settleRetainedStaging(state, actor, wait) : settleStaging(state, cloud, actor, wait),
    );
    if (state.application) await captureStagingDataProvenance(state, privateDirectory, 'settled');
    return bind({ writersStopped: true, acceptedWorkSettled: true, inventoryComplete: true, inventory });
  }
  if (phase === 'cleanup') {
    if (state.application) {
      const retainedApplication = await step('fixture-data-cleanup', () =>
        cleanupRetainedStaging(state, gate, actor, { qualificationPassed }),
      );
      return bind({ deletionDispatched: false, retainedApplication });
    }
    await step('deletion', () => cleanupStaging(state, actor));
    return bind({ deletionDispatched: true });
  }
  if (phase === 'verifyCleanup') {
    if (state.application)
      return bind(await step('retained-application-verification', () => verifyRetainedStagingCleanup(state)));
    const result = await step('absence', () =>
      wait('exact namespace/CSI/NEG garbage collection', () => verifyStagingCleanup(state, cloud)),
    );
    return bind(result);
  }
  assert.ok(
    phase !== 'autoscaling' || operation.qualification?.tier !== 'focused',
    'Focused policy observations belong to the actual upgrade, not a separate phase',
  );
  assert.ok(
    !operation.sizingRequests || ['prepare', 'upgrade'].includes(phase),
    'Sizing uses preparation and observation only',
  );
  await state.admission();
  if (state.application) {
    const { record } = await state.read();
    gate.fixtureFolder = record.fixtureFolder;
    gate.currentManifest = record.retainedApplication.predecessorManifest ?? operation.previous;
    gate.config.previousManifest = gate.currentManifest;
  }
  await state.change((r) => {
    r.testPhases ??= {};
    assert.ok(!r.testPhases[phase], 'Never replay an admitted phase');
    r.testPhases[phase] = { state: 'intent' };
  });
  let result;
  if (phase === 'prepare') {
    await step('prerequisites', () => gate.verifySharedPrerequisites());
    await step('namespace', () => state.namespace({ create: true }));
    const images = operation.sizingRequests ? operation.candidate.images : operation.previous.images;
    const reuse = state.application && !(await state.read()).record.retainedApplication.bootstrap;
    if (reuse && operation.recovery)
      await step('provenance-origin', async () => {
        const { object, record } = await state.read();
        assertRetainedPreparationOrigin(object, record);
        assertStagingOriginStores(retainedStagingOriginProof(record), await readStagingOriginStores(state));
      });
    const disks = operation.staging?.dataDisks;
    const initialManifest = operation.sizingRequests ? operation.candidate : gate.currentManifest ?? operation.previous;
    let bootstrapChart, bootstrapNeg;
    await step('admission', async () => {
      if (!reuse && disks) assert.equal(disks.creditedGiB, 0, 'Bootstrap cannot use retained staging disk credit');
      if (!reuse && disks && !operation.sizingRequests) bootstrapChart = await gate.predecessorChart(initialManifest);
      if (reuse && disks) await gate.verifyRetainedDisks(disks, cloud);
      if (!operation.sizingRequests)
        await gate.verifyAdmission(gate.values(images, true, gate.currentManifest), 'predecessor', bootstrapChart);
      await gate.verifyAdmission(gate.values(operation.candidate.images), 'candidate');
    });
    if (!reuse) await step('dependencies', () => gate.installDependencies());
    await step('store-protection', () => gate.protectStores());
    if (reuse) {
      await step('retained-dependencies', () => gate.retainedSecrets());
      await step('retained-predecessor', () => gate.verifyRetainedInstallation());
      if (operation.stagingExecutionProfile)
        await step('retained-execution-profile', () => gate.prepareRetainedExecutionProfile());
    } else {
      bootstrapNeg = await step('routing', () => gate.createPublicRoute());

      await step('installation', async () =>
        gate.apply(
          gate.values(images, true, initialManifest),
          operation.sizingRequests ? 'provider-sizing-installation.json' : 'provider-predecessor.json',
          operation.sizingRequests
            ? undefined
            : { chartDirectory: bootstrapChart ?? (await gate.predecessorChart(initialManifest)) },
        ),
      );
    }
    await step('owners', () => waitForOrdinaryRuntime(gate, images, wait));
    await step('frontend', () => {
      assert.ok(reuse || bootstrapNeg?.name, 'Missing fresh bootstrap proxy NEG identity');
      return gate.readyPublic(bootstrapNeg);
    });
    if (state.application || operation.requestContinuityProfile)
      await step('preservation-settings', () => prepareProviderQualificationSettings(gate));
    if (state.application) await step('owned-fixture-folder', () => gate.prepareRetainedFixture());
    // Fixture writes occur once, only after auth, LB health and installed images
    // are proven. Seeding establishes OAuth before any protected app probes,
    // including when OAuth settings survived a retained run. A lost response is
    // retained as an uncertain phase, not retried.
    const seed = await step('persistence', () => gate.exercisePersistence(gate.config.baseUrl));
    if (state.application)
      await step('provenance-baseline', () => captureStagingDataProvenance(state, privateDirectory, 'baseline'));
    await gate.artifact('ha-persisted-state.json', JSON.stringify(seed));
    const { object } = await state.read();
    result = {
      stagingClusterUid: operation.staging.clusterUid,
      expiryIdentity: object.metadata.uid,
      inventoryComplete: true,
      inventory: await step('inventory', () => observeStagingInventory(state, cloud)),
      ...(state.application ? { retainedApplication: { namespaceUid: (await state.read()).record.namespaceUid } } : {}),
    };
  } else {
    assert.ok(['upgrade', 'autoscaling'].includes(phase));
    await step('store-protection', () => gate.verifyStoreProtection());
    await step('authentication', () => gate.loadWorkflowKey({ webAppSession: true }));
    if (state.application || operation.requestContinuityProfile)
      await step('preservation-settings-verification', () => verifyProviderQualificationSettings(gate));
    if (operation.sizingRequests) {
      result = await step('sizing', () => runProviderSizing(gate), Infinity);
    } else if (phase === 'upgrade') {
      if (operation.requestContinuityProfile) gate.continuityProbes = new ProviderRequestContinuity(gate);
      if (!state.application) gate.currentManifest = operation.previous;
      const probes = new HaReleaseProbes(gate, gate.config.baseUrl, root);
      const report = await step(
        'upgrade',
        () =>
          runOrdinaryRuntimeUpgrade({
            signal,
            gate,
            previous: operation.previous,
            candidate: operation.candidate,
            probes,
            baseUrl: gate.config.baseUrl,
            until: wait,
            startBrowserContinuity: (ownedProbes) =>
              startProviderBrowsers(gate, ownedProbes, operation.previous, operation.candidate),
            ...(operation.developerOverlapProfile
              ? {
                  prepareDeveloperOverlap: (checkpoint) => adoptProviderOverlap(gate, checkpoint),
                  startDeveloperOverlap: (ownedProbes) =>
                    startProviderOverlapProbe(gate, ownedProbes, operation.previous, operation.candidate, { wait }),
                }
              : {}),
          }),
        Infinity,
      ); // Protected rollout waits retain the original phase deadline.
      result = {
        ...report,
        qualification: 'isolated-provider',
        storageIdentityPreserved: true,
        policyDigest: operation.policyDigest,
      };
    } else {
      gate.overlap = !!operation.developerOverlapProfile;
      gate.overlapProfilePrepared = gate.overlap;
      gate.currentManifest = operation.candidate;
      const startedAt = new Date().toISOString();
      let subphase = 'autoscaling-preparation';
      const workflow = startQualificationWorkflowTraffic(gate, gate.config.baseUrl, () => subphase);
      const web = startHaWebAppTraffic(gate, gate.config.baseUrl, () => subphase);
      let phaseError;
      try {
        if (operation.requestContinuityProfile) {
          gate.continuityProbes = new ProviderRequestContinuity(gate, { hpaOnly: true });
          const seed = JSON.parse(
            await fs.readFile(path.join(gate.config.artifactsDir, 'ha-persisted-state.json'), 'utf8'),
          );
          const template = await gate.requestWorkflow(gate.config.baseUrl, '/api/workflows/projects/download', {
            method: 'POST',
            body: JSON.stringify({ relativePath: seed.relativePath, version: 'live' }),
          });
          await gate.continuityProbes.prepare(template);
        }
        const owned = new FixtureJournal(state);
        const raw = await step(
          'autoscaling',
          () =>
            runProviderAutoscaling(gate, owned, {
              phase: (name) => {
                subphase = name;
              },
              checkpoint: async (item) => {
                await state.admission();
                assert.deepEqual(workflow.report.failures, []);
                assert.deepEqual(web.report.failures, []);
                await gate.artifact('autoscaling-checkpoint.json', JSON.stringify(item));
              },
            }),
          Infinity,
        );
        subphase = 'proxy-hpa';
        const hpa = await runProviderProxyHpa(gate, owned);
        const requestContinuity = gate.continuityProbes ? await gate.continuityProbes.finish() : undefined;
        await waitForOrdinaryRuntime(gate, operation.candidate.images, wait);
        await wait(
          'one hundred independent autoscaling completions',
          async () => workflow.report.samples >= 100 && web.report.samples >= 100,
        );
        result = {
          ...normalizeProviderAutoscaling(raw, hpa),
          ...(requestContinuity ? { requestContinuity } : {}),
          startedAt,
          finishedAt: new Date().toISOString(),
          outcome: 'passed',
        };
      } catch (error) {
        phaseError = error;
      }
      // Close admission to both traffic streams immediately. Settle every
      // observer even when continuity cleanup fails, preserving the first error.
      const stopped = await Promise.allSettled([
        workflow.stop(),
        web.stop(),
        Promise.resolve().then(() => gate.continuityProbes?.close()),
      ]);
      const cleanupFailures = stopped.filter((r) => r.status === 'rejected').map((r) => r.reason);
      if (phaseError && cleanupFailures.length) {
        throw Object.assign(
          new AggregateError([phaseError, ...cleanupFailures], 'Autoscaling and observation cleanup failed', {
            cause: phaseError,
          }),
          { providerFailure: phaseError.providerFailure },
        );
      }
      if (phaseError) throw phaseError;
      if (cleanupFailures.length) throw cleanupFailures[0];
      assert.deepEqual(workflow.report.failures, []);
      assert.deepEqual(web.report.failures, []);
      result.workflow = workflow.report;
      result.web = web.report;
    }
  }
  await state.change((r) => {
    r.testPhases[phase].state = 'acknowledged';
  });
  return bind(result);
}

export async function assertProviderCheckout(operation, settings = {}) {
  const source = operationToolingSource(operation);
  await verifyActorSource(root, source);
  // The immutable actor intentionally contains only one Git commit, no remote.
  if (operation.qualification?.tooling)
    assert.equal(applicationInputDigest(root, source), operation.qualification.tooling.applicationInputsDigest);
  if (operation.qualification)
    assert.deepEqual(
      operation.qualification,
      releaseQualificationPlan({
        safetyDigest: await qualificationSafetyDigest(root, source),
        tooling: operation.qualification.tooling,
        previous: operation.previous,
        predecessorDigest: operation.predecessorManifestDigest,
        candidate: operation.candidate,
        installed: operation.installed,
        policy: operation.policy,
        profile: operation.requestContinuityProfile,
        overlap: operation.developerOverlapProfile,
        suite: settings.qualificationSuite,
        stagingExecutionProfile: operation.stagingExecutionProfile,
      }),
    );
  assertReleaseManifestMatchesCurrentChart(operation.candidate, root, { requirePromoted: false });
}

/** Publish only after gate/child cleanup has finished. This durable result lets
 * the coordinator recover a lost final exec status without replaying a phase. */
export async function acknowledgeProviderPhase(state, phase, id, result, receipt) {
  if (phase !== 'verifyCleanup')
    assert.deepEqual(
      receipt,
      describeProviderPhaseReceipt(Buffer.from(JSON.stringify(result))),
      'Receipt differs from phase result',
    );
  await state.change((r) => {
    const worker = r.workers.find((w) => w.id === id);
    assert.ok(worker && worker.phase === phase && !worker.closed, 'Exact phase worker is required');
    worker.closed = true;
    if (receipt) worker.receipt = receipt;
    if (phase === 'verifyCleanup') {
      assert.ok(r.closed && r.phase === 'cleaned' && r.cleanupVerified);
      for (const key of ['operationId', 'inputHash', 'projectId', 'projectNumber'])
        assert.equal(result[key], r.operation[key]);
      assert.equal(result.protocol, 1);
      assert.ok(!r.cleanupReceipt, 'Cleanup receipt is never overwritten');
      r.cleanupReceipt = { workerId: id, result };
    }
  });
}

export async function acknowledgeProviderFailure(state, phase, id) {
  await state.change((r) => {
    const worker = r.workers.find((w) => w.id === id);
    assert.ok(worker && worker.phase === phase, 'Exact failed phase worker is required');
    if (worker.closed) return; // A successful acknowledgement may have committed before its response was lost.
    worker.closed = true;
    worker.failed = true;
  });
}

export async function registerProviderWorker(
  state,
  actor,
  worker,
  readStat = (pid) => fs.readFile(`/proc/${pid}/stat`, 'utf8'),
) {
  const { record } = await state.read();
  assert.deepEqual(record.actor, actor);
  const pending = record.workers.filter((w) => !w.closed);
  for (const prior of pending) {
    let stat;
    try {
      stat = await readStat(prior.pid);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    assert.ok(!stat || processStartTicks(stat) !== prior.startTicks, 'A prior phase process still exists');
    assert.fail(
      'An unacknowledged prior phase requires whole-actor retirement; parent exit does not prove command-tree closure',
    );
  }
  await state.change((r) => {
    assert.deepEqual(r.actor, actor);
    assert.deepEqual(
      r.workers.filter((w) => !w.closed),
      pending,
      'Phase ownership changed during process inspection',
    );
    r.workers.push(worker);
  });
}
async function main() {
  process.env.RIVET_QUALIFICATION_RECEIPT_STDOUT = '1';
  process.env.RIVET_QUALIFICATION_BUNDLE_DIRECTORY = path.dirname(fileURLToPath(import.meta.url));
  console.log = (...values) => console.error(...values); // stdout is a single private JSON receipt.
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    assert.ok(size < 4000000);
    chunks.push(chunk);
  }
  const { operation, privateDirectory, qualificationPassed } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const { inputHash, ...input } = operation;
  assert.equal(qualificationHash(input), inputHash);
  const settings = reusableStagingSettings(
    JSON.parse(await fs.readFile(new URL('./settings.json', import.meta.url), 'utf8')),
  );
  await assertProviderCheckout(operation, settings);
  assert.deepEqual(
    settings.developerOverlapProfile,
    operation.developerOverlapProfile,
    'Driver and operation target profiles differ',
  );
  const actor = { namespace: settings.runnerNamespace, name: process.env.POD_NAME, uid: process.env.POD_UID };
  assert.deepEqual(
    settings.requestContinuityProfile,
    operation.requestContinuityProfile,
    'Driver and operation continuity profiles differ',
  );
  assert.deepEqual(settings.sizingRequests, operation.sizingRequests, 'Driver and operation sizing requests differ');
  assert.deepEqual(settings.executionProfile, operation.stagingExecutionProfile, 'Staging execution profile changed');
  assert.deepEqual(
    settings.retainedApplication,
    operation.retainedApplication,
    'Driver and retained application differ',
  );
  assert.equal(
    !!operation.executionPools,
    !!settings.executionPoolsEnabled || !!operation.installed.qualificationValues?.ha?.executionPools?.enabled,
  );
  assert.ok(
    actor.name && actor.uid && process.platform === 'linux',
    'Exact ephemeral in-cluster Linux runner required',
  );
  const WebSocketClass = createRequire(path.join(root, 'packages/studio-server-api/package.json'))('ws');
  const api = createKubernetesTransport({ origin: settings.inClusterServer ?? settings.clusterServer, WebSocketClass });
  const state = new ReusableStagingState(api, settings, operation),
    cloud = stagingCloudReader(settings);
  const cancellation = new AbortController();
  const stop = () => {
    cancellation.abort(new Error('Provider worker interrupted; stopping test commands before settlement'));
    state
      .change((r) => {
        r.closed = true;
      })
      .catch(() => {});
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  const phase = process.argv[2],
    id = `${process.pid}:${processStartTicks(await fs.readFile('/proc/self/stat', 'utf8'))}`;
  if (phase !== 'armExpiry')
    await registerProviderWorker(state, actor, {
      id,
      pid: process.pid,
      startTicks: id.split(':')[1],
      phase,
      closed: false,
    });
  const gate = new ReusableProviderGate(operation, settings, state, privateDirectory);
  const step =
    phase === 'armExpiry'
      ? undefined
      : providerProgressStep(state, phase, id, Date.now() + qualificationTimeouts()(operation, phase));
  gate.qualificationSignal = cancellation.signal;
  gate.onQualificationFailure = (details) => markProviderFailure(state, phase, id, details);
  let result,
    commandsClosed = false,
    startupMonitor;
  try {
    try {
      result = await withManagedGateSignal(cancellation.signal, async () => {
        if (['prepare', 'upgrade', 'autoscaling'].includes(phase))
          startupMonitor = gate.observeFatalStartup(cancellation).catch((error) => cancellation.abort(error));
        const output = await executeProviderPhase({
          phase,
          operation,
          state,
          cloud,
          actor,
          gate,
          privateDirectory,
          qualificationPassed,
          step,
          signal: cancellation.signal,
        });
        cancellation.signal.throwIfAborted();
        return output;
      });
    } catch (error) {
      // Diagnostic progress only: never acknowledge failure or writer closure
      // before the existing command-shutdown path has actually completed.
      await step?.('failed', async () => {}, Infinity, error?.providerFailure).catch(() => {});
      throw error;
    } finally {
      cancellation.abort();
      try {
        await startupMonitor;
      } finally {
        // Observability must never prevent mandatory gate/child shutdown.
        if (step) await step('finalization', async () => {}).catch(() => {});
        try {
          await gate.close();
        } finally {
          await waitForManagedGateCommands();
        }
        commandsClosed = true;
        process.removeListener('SIGTERM', stop);
        process.removeListener('SIGINT', stop);
      }
    }
    const output = Buffer.from(JSON.stringify(result));
    if (phase !== 'armExpiry') {
      const receipt =
        phase === 'verifyCleanup' ? undefined : await writeProviderPhaseReceipt(privateDirectory, phase, id, output);
      await acknowledgeProviderPhase(state, phase, id, result, receipt);
    }
    process.stdout.write(output);
  } catch (error) {
    if (!commandsClosed || phase === 'armExpiry') throw error;
    const errors = [error];
    try {
      await fs.writeFile(
        path.join(privateDirectory, `phase-${phase}-${id.replace(':', '-')}.error.log`),
        String(error.stack ?? error).slice(-49152),
        { flag: 'wx', mode: 0o600 },
      );
    } catch (diagnosticError) {
      errors.push(diagnosticError);
    }
    try {
      await acknowledgeProviderFailure(state, phase, id);
    } catch (acknowledgementError) {
      errors.push(acknowledgementError);
    }
    throw errors.length === 1
      ? error
      : new AggregateError(errors, 'Provider phase failed; inspect private diagnostics');
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
