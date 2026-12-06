import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CiRetainedKindGate,
  createCiRetainedGate,
  createCiRetainedRegistry,
  installCiRetainedBaseline,
  createCiRetainedUpgrade,
  settleCiRetainedAcceptedWork,
} from './ci-retained-lifecycle.mjs';
import { assertCiKindConfig, assertCiKindOwner } from './lib/ci-kind-target.mjs';
import { prepareCiIdleTransition, finishCiRetainedIdle } from './lib/ci-retained-idle.mjs';
import { qualifyCiRetainedRecovery } from './lib/ci-retained-recovery.mjs';
import { removeOwnedFixtureFolder, waitForRetainedAcceptedWork } from './lib/retained-staging-cleanup.mjs';
import { pollManagedStagingReadiness } from './lib/staging-readiness-poll.mjs';
import { withManagedGateSignal, managedGateSignal, waitForManagedGateCommands } from './lib/managed-gate-command.mjs';
import {
  collectCiRetainedDiagnostic,
  ciRetainedDiagnostic,
  ciRetainedProgress,
} from './lib/ci-retained-diagnostics.mjs';
import { assertRuntimeUpgradePair } from './lib/runtime-upgrade-qualification.mjs';
import { assertHaBrowserOwners } from './lib/ha-browser-actions.mjs';
import { assertFocusedInputs } from './lib/ci-retained-evidence.mjs';

// Source diagnostics run on the owned Linux runner, rather than rebuilding the
// actor. Normal actor admission still requires its internal Kind-only address.
class FocusedKindGate extends CiRetainedKindGate {
  async assertClusterContext() {
    assertCiKindConfig(await fs.readFile(process.env.KUBECONFIG, 'utf8'), this.binding, {
      loopbackServer: this.binding.loopbackServer,
    });
    await assertCiKindOwner(this.binding, (p) => this.api.json('GET', p));
  }
}

/** The recovery diagnostic must begin from the same verified idle boundary. */
export async function primeCiRetainedRecovery(gate, manifest, wait, mark = () => {}) {
  mark('guarded-configuration-transition');
  await prepareCiIdleTransition(gate, wait);
  mark('open-private-test-edge');
  gate.config.baseUrl = await gate.openProxy();
  await gate.waitForDeveloperRoute(gate.config.baseUrl);
  await gate.prepareRetainedFixture();
  await gate.exercisePersistence(gate.config.baseUrl);
  await waitForRetainedAcceptedWork(gate.state, wait);
  await gate.state.change((r) => {
    r.closed = true;
    r.acceptedWorkSettled = true;
    r.phase = 'settled';
  });
  mark('return-prime-to-idle');
  await removeOwnedFixtureFolder(gate.state, gate, (await gate.state.read()).record);
  return finishCiRetainedIdle(gate, manifest);
}

/** One finalizer for real focused work, including failure of settlement itself. */
export async function finishCiRetainedFocused(
  gate,
  { input, scenario, phase, failure, report, toolchain, upgrade, wait },
) {
  const { binding } = input;
  const cleanup = [];
  let cleanupFailure;
  let diagnostic =
    failure &&
    ciRetainedDiagnostic(
      failure,
      { items: [] },
      { items: [] },
      gate.lastRetainedProfileObservation,
      gate.retainedRecoveryStep,
    );
  const attempt = async (name, action) => {
    try {
      await action();
      cleanup.push({ name, outcome: 'passed' });
      return true;
    } catch (error) {
      cleanupFailure ??= error;
      cleanup.push({ name, outcome: 'failed', error: ciRetainedDiagnostic(error, { items: [] }, { items: [] }).error });
      return false;
    }
  };
  let acceptedWorkSettled = false;
  let closed = false;
  await withManagedGateSignal(AbortSignal.timeout(300000), async () => {
    if (failure) {
      try {
        diagnostic = await withManagedGateSignal(AbortSignal.timeout(15000), () =>
          collectCiRetainedDiagnostic(gate, failure),
        );
      } catch {
        diagnostic = { ...diagnostic, unavailable: true };
      }
    }
    const producersClosed = await attempt('settle-producers', async () => upgrade?.settle());
    const workSettled = await attempt('settle-accepted-work', () => settleCiRetainedAcceptedWork(gate, wait));
    const commandsClosed = await attempt('settle-commands', waitForManagedGateCommands);
    acceptedWorkSettled = producersClosed && workSettled && commandsClosed;
    closed = await attempt('close-gate', () => gate.close());
    await attempt('write-settlement', () =>
      gate.artifact(
        'focused-settlement.json',
        JSON.stringify({
          clusterUid: binding.clusterUid,
          namespace: binding.namespace,
          acceptedWorkSettled,
          cleanupClosed: closed,
        }),
      ),
    );
  });
  const result = {
    protocol: 0,
    releaseEligible: false,
    evidence: input.evidence,
    toolchain,
    scenario,
    outcome: 'passed',
    clusterUid: binding.clusterUid,
    namespaceUid: gate.namespaceUid,
    result: report,
  };
  if (!failure && !cleanupFailure) {
    await attempt('write-result', () => gate.artifact('focused-result.json', JSON.stringify(result)));
    if (!cleanupFailure) return result;
  }
  diagnostic ??= ciRetainedDiagnostic(cleanupFailure, { items: [] }, { items: [] });
  await gate
    .artifact(
      'focused-failure.json',
      JSON.stringify({
        protocol: 0,
        releaseEligible: false,
        qualificationPassed: false,
        outcome: 'failed',
        evidence: input.evidence,
        toolchain,
        scenario,
        phase,
        firstFailedCheck: failure ? phase : cleanup.find((step) => step.outcome === 'failed').name,
        clusterUid: binding.clusterUid,
        namespaceUid: gate.namespaceUid ?? null,
        diagnostic,
        progress: ciRetainedProgress(report),
        acceptedWorkSettled,
        cleanup: { outcome: cleanupFailure ? 'failed' : 'passed', closed, steps: cleanup },
      }),
    )
    .catch(() => {});
  if (failure && cleanupFailure)
    throw new AggregateError([failure, cleanupFailure], 'Focused check and settlement failed');
  throw failure ?? cleanupFailure;
}

/** Diagnostic only: the browser case uses the same actual upgrade phases;
 * idle/recovery remain independent. None can publish release qualification. */
export async function runCiRetainedFocused(input, scenario, tools) {
  assert.ok(['idle', 'recovery', 'browser'].includes(scenario), 'Unknown focused retained check');
  assertFocusedInputs(input, scenario, process.env);
  const { manifest, binding, artifactsDir, predecessorChart } = input;
  const previous = scenario === 'browser' ? input.previous : manifest;
  if (scenario === 'browser') {
    assertRuntimeUpgradePair(previous, manifest);
    assert.ok(predecessorChart, 'The actual predecessor chart is required');
  }
  assert.match(binding.loopbackServer, /^https:\/\/127\.0\.0\.1:[1-9][0-9]*\/?$/);
  const { gate, toolchain } = await createCiRetainedGate(
    { binding, previous, candidate: manifest, artifactsDir },
    { ...tools, Gate: FocusedKindGate, actorTools: false },
  );
  gate.currentManifest = previous;
  const wait = (label, check, timeoutMs = 180000) =>
    pollManagedStagingReadiness(check, {
      timeoutMs,
      intervalMs: 500,
      timeoutMessage: `Focused ${scenario}: ${label}`,
      signal: managedGateSignal(),
    });
  let phase = 'install-fixture',
    failure,
    report;
  const mark = (next) => {
    phase = next;
    console.log(`Focused retained ${scenario}: ${phase}`);
  };
  const upgrade =
    scenario === 'browser' ? createCiRetainedUpgrade(gate, previous, manifest, { phase: mark, wait }) : undefined;
  try {
    await installCiRetainedBaseline(gate, previous, predecessorChart, mark);
    if (scenario === 'idle') {
      await createCiRetainedRegistry(gate, manifest, manifest, 'focused-idle');
      mark('guarded-configuration-transition');
      await prepareCiIdleTransition(gate, wait);
      await waitForRetainedAcceptedWork(gate.state, wait);
      await gate.state.change((r) => {
        r.closed = true;
        r.acceptedWorkSettled = true;
        r.phase = 'settled';
      });
      mark('verified-idle');
      report = await finishCiRetainedIdle(gate, manifest);
    } else if (scenario === 'recovery') {
      mark('prime-recovery-fixture');
      await createCiRetainedRegistry(gate, manifest, manifest, 'recovery-prime');
      const prime = await primeCiRetainedRecovery(gate, manifest, wait, mark);
      report = {
        primeIdle: { phase: prime.retainedApplication.phase, namespaceUid: prime.retainedApplication.namespaceUid },
      };
      mark('interrupted-maintenance');
      const recovery = await qualifyCiRetainedRecovery(
        gate,
        () => createCiRetainedRegistry(gate, manifest, manifest, 'recovery'),
        wait,
      );
      report = { ...report, ...recovery };
    } else {
      const { before, handoffProof } = await upgrade.run();
      const browser = await upgrade.probes.browser.finishExecution();
      const executionOwners = assertHaBrowserOwners(
        before,
        await gate.pods(),
        browser.acceptedRun,
        browser.postSaveRun,
      );
      const { http, apps } = await upgrade.stopTraffic();
      report = { browser, executionOwners, handoff: handoffProof, http, apps };
    }
  } catch (error) {
    failure = error;
  }
  return finishCiRetainedFocused(gate, { input, scenario, phase, failure, report, toolchain, upgrade, wait });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [scenario, inputFile] = process.argv.slice(2);
  assert.equal(process.argv.length, 4);
  const cancel = new AbortController();
  process.once('SIGTERM', () => cancel.abort(Error('Focused check cancelled')));
  process.once('SIGINT', () => cancel.abort(Error('Focused check cancelled')));
  const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(15 * 60000)]);
  const input = JSON.parse(await fs.readFile(inputFile, 'utf8'));
  await withManagedGateSignal(signal, () =>
    runCiRetainedFocused(input, scenario, {
      kubectlBin: process.env.RIVET_K8S_KUBECTL_BIN || 'kubectl',
      helmBin: process.env.RIVET_K8S_HELM_BIN || 'helm',
    }),
  );
}
