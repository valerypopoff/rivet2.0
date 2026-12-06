import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CiRetainedKindGate,
  createCiRetainedGate,
  createCiRetainedRegistry,
  installCiRetainedBaseline,
} from './ci-retained-lifecycle.mjs';
import { assertCiKindConfig, assertCiKindOwner } from './lib/ci-kind-target.mjs';
import { prepareCiIdleTransition, finishCiRetainedIdle } from './lib/ci-retained-idle.mjs';
import { qualifyCiRetainedRecovery } from './lib/ci-retained-recovery.mjs';
import { waitForRetainedAcceptedWork } from './lib/retained-staging-cleanup.mjs';
import { pollStagingReadiness } from './lib/staging-readiness-poll.mjs';
import { withManagedGateSignal, managedGateSignal, waitForManagedGateCommands } from './lib/managed-gate-command.mjs';
import { collectCiRetainedDiagnostic } from './lib/ci-retained-diagnostics.mjs';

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

/** Diagnostic only: no upgrade, browser, actor build or publication. Both cases
 * use the same provider/maintenance functions as the full connected journey. */
export async function runCiRetainedFocused(input, scenario, tools) {
  assert.ok(['idle', 'recovery'].includes(scenario), 'Unknown focused retained check');
  const { manifest, binding, artifactsDir, predecessorChart } = input;
  assert.match(binding.loopbackServer, /^https:\/\/127\.0\.0\.1:[1-9][0-9]*\/?$/);
  const { gate } = await createCiRetainedGate(
    { binding, previous: manifest, candidate: manifest, artifactsDir },
    { ...tools, Gate: FocusedKindGate, actorTools: false },
  );
  gate.currentManifest = manifest;
  const wait = (label, check, timeoutMs = 180000) =>
    pollStagingReadiness(check, {
      timeoutMs,
      intervalMs: 500,
      timeoutMessage: `Focused ${scenario}: ${label}`,
      signal: managedGateSignal(),
    });
  let phase = 'install-fixture',
    failure,
    cleanupFailure,
    report,
    settled = false;
  const mark = (next) => {
    phase = next;
    console.log(`Focused retained ${scenario}: ${phase}`);
  };
  try {
    await installCiRetainedBaseline(gate, manifest, predecessorChart, mark);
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
    } else {
      mark('open-private-test-edge');
      gate.config.baseUrl = await gate.openProxy();
      await gate.waitForDeveloperRoute(gate.config.baseUrl);
      mark('interrupted-maintenance');
      report = await qualifyCiRetainedRecovery(
        gate,
        () => createCiRetainedRegistry(gate, manifest, manifest, 'recovery'),
        wait,
      );
    }
  } catch (error) {
    failure = error;
    await gate
      .artifact(
        'focused-failure.json',
        JSON.stringify({ protocol: 0, scenario, phase, diagnostic: await collectCiRetainedDiagnostic(gate, error) }),
      )
      .catch(() => {});
  } finally {
    // Cancellation cannot extend scenario work; settlement has its own bounded
    // reserve, just like the connected actor. Missing settlement fences cleanup.
    try {
      await withManagedGateSignal(AbortSignal.timeout(300000), async () => {
        if (gate.state) await waitForRetainedAcceptedWork(gate.state, wait);
        await gate.close();
        await waitForManagedGateCommands();
        settled = true;
        await gate.artifact(
          'focused-settlement.json',
          JSON.stringify({ clusterUid: binding.clusterUid, namespace: binding.namespace, acceptedWorkSettled: true }),
        );
      });
    } catch (error) {
      cleanupFailure = error;
    }
  }
  if (failure && cleanupFailure)
    throw new AggregateError([failure, cleanupFailure], 'Focused check and settlement failed');
  if (cleanupFailure) throw cleanupFailure;
  if (failure) throw failure;
  assert.ok(settled);
  const result = {
    protocol: 0,
    releaseEligible: false,
    scenario,
    outcome: 'passed',
    clusterUid: binding.clusterUid,
    namespaceUid: gate.namespaceUid,
    result: report,
  };
  await gate.artifact('focused-result.json', JSON.stringify(result));
  return result;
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
