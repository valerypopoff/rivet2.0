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
import { parseDocument } from 'yaml';
import { createHash } from 'node:crypto';
import { readStagingDataProvenance, assertStagingDataProvenance } from './lib/staging-data-provenance.mjs';
import { checkedRetainedDataHistory } from './lib/retained-data-history.mjs';
import { stagingArtifactIdentity } from './lib/staging-object-ownership.mjs';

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

/** Real API rejection plus independent SQL/storage observation; never replays a save. */
export async function createCiRetiredObjectWitness(
  gate,
  persisted,
  { readData = readStagingDataProvenance, fetchImpl = fetch } = {},
) {
  const { record } = await gate.state.read();
  const receipt = record.fixtureCreations?.find(
    (entry) => entry.kind === 'project' && entry.receipt?.relativePath === persisted.relativePath,
  )?.receipt;
  assert.ok(receipt && persisted.relativePath.startsWith(record.fixtureFolder.relativePath + '/'));
  const before = await readData(gate.state);
  const known = new Set((before.tables.managed_object_deletion_outbox ?? []).flatMap((row) => row.objects));
  const path = '/managed/workflows/' + receipt.relativePath;
  const loaded = await gate.requestWorkflow(gate.config.baseUrl, '/api/projects/load', {
    method: 'POST',
    body: JSON.stringify({ path }),
  });
  const project = parseDocument(loaded.contents);
  assert.equal(project.errors.length, 0);
  assert.equal(project.get('version'), 4, 'The retirement witness requires the v4 fixture format');
  assert.equal(project.getIn(['data', 'metadata', 'id']), receipt.id);
  assert.match(loaded.revisionId, /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
  project.setIn(['data', 'metadata', 'description'], 'CI retired-object baseline');
  const body = {
    path,
    contents: project.toString(),
    datasetsContents: loaded.datasetsContents,
    projectId: receipt.id,
    saveIntent: 'in-place',
    expectedRevisionId: loaded.revisionId,
  };
  const saved = await gate.requestWorkflow(gate.config.baseUrl, '/api/projects/save', {
    method: 'POST',
    body: JSON.stringify(body),
  });
  assert.match(saved.revisionId, /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
  assert.equal(saved.project?.id, receipt.id, 'The successful save must still own the same project');
  assert.equal(saved.path, path, 'The successful save must keep the same managed path');
  assert.notEqual(saved.revisionId, loaded.revisionId);
  project.setIn(['data', 'metadata', 'description'], 'CI rejected stale-save object');
  const response = await fetchImpl(gate.config.baseUrl + '/api/projects/save', {
    method: 'POST',
    redirect: 'manual',
    headers: { ...gate.probeHeaders, 'content-type': 'application/json' },
    signal: AbortSignal.any([managedGateSignal(), AbortSignal.timeout(15000)].filter(Boolean)),
    body: JSON.stringify({ ...body, contents: project.toString() }),
  });
  assert.equal(response.status, 409, 'The stale save must reject, not become another execution');
  assert.match((await response.json()).error, /Project has changed since it was opened/);
  const current = await gate.requestWorkflow(gate.config.baseUrl, '/api/projects/load', {
    method: 'POST',
    body: JSON.stringify({ path }),
  });
  assert.equal(current.revisionId, saved.revisionId, 'The rejected save must not change the draft');
  const currentProject = parseDocument(current.contents);
  assert.equal(currentProject.errors.length, 0);
  assert.equal(currentProject.get('version'), 4);
  assert.equal(currentProject.getIn(['data', 'metadata', 'id']), receipt.id);
  assert.equal(currentProject.getIn(['data', 'metadata', 'description']), 'CI retired-object baseline');
  const after = await readData(gate.state);
  const references = new Set(
    Object.entries(after.tables)
      .filter(([table]) => table !== 'managed_object_deletion_outbox')
      .flatMap(([, rows]) => rows.flatMap((row) => row.objects)),
  );
  const keys = (after.tables.managed_object_deletion_outbox ?? [])
    .filter((row) => row.domain === 'workflow-precommit-blob-cleanup')
    .flatMap((row) =>
      row.objects.filter((key) => {
        const identity = stagingArtifactIdentity(key, after.storagePrefix);
        return !known.has(key) && identity?.project === receipt.id && identity.collection === 'revisions';
      }),
    );
  assert.ok(
    keys.length > 0 && keys.every((key) => !references.has(key)),
    'The rejected save must create a newly unreferenced object',
  );
  assertStagingDataProvenance(after, record, after);
  return {
    keys,
    report: {
      protocol: 1,
      objects: keys.length,
      keyHashes: keys.map((key) => createHash('sha256').update(key).digest('hex')).sort(),
    },
  };
}

/** The recovery diagnostic must begin from the same verified idle boundary. */
export async function primeCiRetainedRecovery(
  gate,
  manifest,
  wait,
  mark = () => {},
  { exerciseRetirement = createCiRetiredObjectWitness } = {},
) {
  mark('guarded-configuration-transition');
  await prepareCiIdleTransition(gate, wait);
  mark('open-private-test-edge');
  gate.config.baseUrl = await gate.openProxy();
  await gate.waitForDeveloperRoute(gate.config.baseUrl);
  await gate.prepareRetainedFixture();
  const persisted = await gate.exercisePersistence(gate.config.baseUrl);
  mark('observe-retired-object-before-history');
  const retired = await exerciseRetirement(gate, persisted);
  await waitForRetainedAcceptedWork(gate.state, wait);
  await gate.state.change((r) => {
    r.closed = true;
    r.acceptedWorkSettled = true;
    r.phase = 'settled';
  });
  mark('return-prime-to-idle');
  await removeOwnedFixtureFolder(gate.state, gate, (await gate.state.read()).record);
  const history = checkedRetainedDataHistory((await gate.state.read()).record);
  assert.ok(
    retired.keys.every((key) => history.objects.includes(key)),
    'Retired objects must survive the acknowledged handoff',
  );
  return { ...(await finishCiRetainedIdle(gate, manifest)), retirement: retired.report };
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
        primeIdle: {
          phase: prime.retainedApplication.phase,
          namespaceUid: prime.retainedApplication.namespaceUid,
          retirement: prime.retirement,
        },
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
