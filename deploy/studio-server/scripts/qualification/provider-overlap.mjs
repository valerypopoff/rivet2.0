import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { parse, stringify } from 'yaml';
import { rootStructuralMutation } from '../lib/structural-fixture-admission.mjs';
import { startHaBrowserProbe, publishHaBrowserBaseline } from '../lib/ha-browser-probe.mjs';
import { assertHaBrowserGate, settleHaProbeResources } from '../lib/ha-browser-actions.mjs';
import { selectHaBrowserContract } from '../lib/ha-release-evidence.mjs';
import { runHaKubernetesControlTopology } from '../lib/ha-kubernetes-control-topology.mjs';
import { onlineEditorSettlementValues, runKubernetesOnlineEditorAdoption } from '../lib/online-editor-kubernetes.mjs';
import { openOnlineEditorRestoreGuard } from '../lib/online-editor-restore-guard.mjs';
import { assertOnlineAdoptionObservations, onlineAdoptionEvents } from '../lib/online-editor-adoption-receipt.mjs';
import { ProviderRequestContinuity } from './provider-request-continuity.mjs';
import { mergeRuntimeControlGuards } from '../kubernetes-runtime-control-local.mjs';
import { getStudioServerReleaseManifestDigest } from '../lib/studio-server-release-manifest.mjs';
import { overlapProfileDigest } from '../lib/qualification-overlap-profile.mjs';
import { startHaDeveloperTraffic } from '../lib/ha-workflow-traffic.mjs';
import { prepareOverlapBundle } from './overlap-bundle-fixture.mjs';
import { ready, role, root, until, sleep } from './provider-gate.mjs';

const status = async (gate, pod) => {
  const actual = JSON.parse((await gate.kube(['get', 'pod', pod.name, '-o', 'json'])).stdout);
  assert.equal(actual.metadata.uid, pod.uid);
  const result = JSON.parse(
    (await gate.kube(['exec', pod.name, '-c', 'backend', '--', 'node', '/opt/rivet/retire-backend.mjs'])).stdout,
  );
  assert.equal(result.housekeeping?.podUid, pod.uid);
  assert.equal(result.housekeeping.incarnation, result.incarnation);
  return result;
};
const maintenanceDisk = async (gate, pod) => {
  const name = pod.spec.volumes?.find((v) => v.name === 'legacy-restore')?.persistentVolumeClaim?.claimName;
  assert.ok(name);
  const claim = JSON.parse((await gate.kube(['get', 'pvc', name, '-o', 'json'])).stdout);
  assert.equal(claim.status.phase, 'Bound');
  assert.ok(!claim.metadata.deletionTimestamp);
  assert.deepEqual(claim.spec.accessModes, ['ReadWriteOnce']);
  const volume = JSON.parse((await gate.kube(['get', 'pv', claim.spec.volumeName, '-o', 'json'])).stdout);
  assert.equal(volume.spec.claimRef.uid, claim.metadata.uid);
  assert.equal(volume.spec.claimRef.namespace, gate.config.namespace);
  assert.ok(!volume.metadata.deletionTimestamp && volume.metadata.uid && claim.metadata.uid);
  return {
    name,
    uid: claim.metadata.uid,
    volume: volume.metadata.name,
    volumeUid: volume.metadata.uid,
    size: claim.spec.resources.requests.storage,
  };
};

async function qualifyPairedEditorAdoption(gate, values, checkpoint) {
  assert.equal(
    values.postgres.poolMaxPerApiPod,
    gate.operation.developerOverlapProfile.poolMaxPerApiPod,
    'The online handoff must retain the installed database pool size',
  );
  assert.equal(values.requestContinuity?.maxProtectedRequestSeconds, 300);
  const previous = gate.operation.previous;
  const digest = getStudioServerReleaseManifestDigest(previous, { requirePromoted: true });
  const source = await gate.resources(values, 'online-editor-source');
  gate.overlap = true;
  gate.overlapProfilePrepared = true;
  const target = gate.values(previous.images);
  target.workflowSchema.migrationJob.enabled = false;
  const desired = await gate.resources(target, 'online-editor-target');
  const base = gate.config.baseUrl;
  assert.ok(
    gate.continuityProbes?.proxySettingsPrepared,
    'The protected source proxy settings must already be verified',
  );
  const seed = JSON.parse(await fs.readFile(path.join(gate.config.artifactsDir, 'ha-persisted-state.json'), 'utf8'));
  const template = await gate.requestWorkflow(base, '/api/workflows/projects/download', {
    method: 'POST',
    body: JSON.stringify({ relativePath: seed.relativePath, version: 'live' }),
  });
  const saveProject = parse(template);
  saveProject.data.metadata.id = randomUUID();
  const { project: saveFixture } = await gate.requestWorkflow(base, '/api/workflows/projects/upload', {
    method: 'POST',
    headers: { 'X-Rivet-Namespace-Intent': '1' },
    body: JSON.stringify({
      folderRelativePath: '',
      fileName: `online-editor-save-${saveProject.data.metadata.id}.rivet-project`,
      contents: stringify(saveProject),
      mutation: rootStructuralMutation(),
    }),
  });
  const before = await gate.pods();
  const continuity = new ProviderRequestContinuity(gate, { hpaOnly: true });
  continuity.proxySettingsPrepared = true;
  let browser, editor, failure;
  try {
    await continuity.prepare(template);
    browser = await startHaBrowserProbe(gate, base, root, {
      template,
      label: 'online-control-adoption',
      transition: { previous, candidate: previous },
    });
    editor = startHaDeveloperTraffic(gate, base);
    const observed = {},
      startingSamples = {};
    const verify = () => {
      const publicSamples = checkpoint();
      assert.deepEqual(editor.report.failures, []);
      assert.deepEqual(continuity.failures, []);
      return { ...publicSamples, editor: editor.report.samples };
    };
    await until('authenticated editor traffic before adoption', () => {
      const samples = verify();
      return [samples.editor, samples.workflow, samples.webApp].every((count) => count > 0);
    });
    await runKubernetesOnlineEditorAdoption({
      kube: (...args) => gate.kube(...args),
      release: gate.config.release,
      namespace: gate.config.namespace,
      manifestDigest: digest,
      installed: source,
      desired,
      safety: gate.deploymentSafety('topology', digest),
      timeoutMs: 1_200_000,
      openRestoreGuard: async (pod) => {
        await gate.assertProofContext();
        return openOnlineEditorRestoreGuard({
          kubectl: gate.kubectlBin,
          context: gate.config.context,
          namespace: gate.config.namespace,
          pod,
          schema: previous.database.managedWorkflowSchema.version,
          postgres: values.postgres,
          cwd: root,
        });
      },
      verifyDeveloperReady: (pod) => gate.verifyDeveloperAcceptance(pod, saveFixture.absolutePath),
      verifyTraffic: async (phase) => {
        verify();
        for (const [start, end, name] of onlineAdoptionEvents) {
          if (start === phase) {
            await continuity.startCohort(name);
            startingSamples[name] = { startedAt: new Date().toISOString(), before: verify() };
          }
          if (end === phase && !observed[name]) {
            const at = new Date().toISOString();
            const { startedAt, before } = startingSamples[name];
            const after = await until(`routed samples after ${name}`, () => {
              const current = verify();
              return Object.keys(current).every((route) => current[route] > before[route]) && current;
            });
            await gate.loadWorkflowKey();
            observed[name] = { startedAt, at, before, after, freshLogin: true };
          }
        }
        if (phase === 'source-withdrawn') await browser.resumeAfterFrontendReplacement([]);
      },
      settle: async (_operation, beforeWrite) => {
        const { stdout } = await gate.kube([
          'get',
          'statefulset,deployment',
          '-l',
          `app.kubernetes.io/instance=${gate.config.release}`,
          '-o',
          'json',
        ]);
        const guards = onlineEditorSettlementValues(JSON.parse(stdout).items, desired);
        await gate.apply(mergeRuntimeControlGuards(target, guards), 'online-editor-settle.json', { beforeWrite });
      },
    });
    const browserResult = await browser.finish(before, { frontendReplacement: false });
    for (const [, , name] of onlineAdoptionEvents) await continuity.settleCohort(name);
    await continuity.verifyRecordings();
    const traffic = await editor.stop();
    verify();
    const evidence = {
      installedManifestDigest: digest,
      observed,
      protectedRequests: continuity.requests,
      traffic,
      browser: browserResult,
    };
    assertOnlineAdoptionObservations(evidence, digest);
    await gate.artifact('online-editor-adoption-observations.json', JSON.stringify(evidence, null, 2));
    return evidence;
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    await settleHaProbeResources([() => browser?.close(), () => editor?.stop(), () => continuity.close()], [], failure);
  }
}

/** Paired first adoption is online. Older serial fixtures retain the
 * separately qualified ownership bridge. */
export async function adoptProviderOverlap(gate, checkpoint = () => {}) {
  const values = gate.values(gate.operation.previous.images);
  const sourcePool = values.postgres.poolMaxPerApiPod;
  if (values.ha.controlPlane.mode === 'singleton-overlap')
    return { sourceMode: 'singleton-overlap', sourcePool, preparationComplete: true };
  if (values.ha.executionPools?.enabled) {
    const onlineAdoption = await qualifyPairedEditorAdoption(gate, values, checkpoint);
    return { sourceMode: 'singleton', sourcePool, preparationComplete: true, onlineAdoption };
  }
  gate.overlapProfilePrepared = true;
  // Pool sizing is a separate same-image singleton rollout. Ownership transfer
  // must not leave old execution owners using a larger pool than its budget.
  if (sourcePool !== gate.operation.developerOverlapProfile.poolMaxPerApiPod)
    await gate.roll(gate.operation.previous.images, true, {
      ownerPoolTransition: { from: sourcePool, to: gate.operation.developerOverlapProfile.poolMaxPerApiPod },
    });
  gate.overlap = true;
  const target = gate.values(gate.operation.previous.images);
  const digest = getStudioServerReleaseManifestDigest(gate.operation.previous, { requirePromoted: true });
  await runHaKubernetesControlTopology({
    safety: gate.deploymentSafety('topology', digest),
    kube: (...args) => gate.kube(...args),
    release: gate.config.release,
    namespace: gate.config.namespace,
    manifestDigest: digest,
    resources: await gate.resources(target, 'provider-overlap-adoption'),
    observeProxyBackend: gate.observeProxyBackend,
    timeoutMs: 1200000,
    artifact: (...args) => gate.artifact(...args),
    applyTemplates: (guards) => gate.apply(mergeRuntimeControlGuards(target, guards), 'provider-overlap-enable.json'),
  });
  return { sourceMode: 'singleton', sourcePool, preparationComplete: true };
}

/** Inject only a known accepted fixture acknowledgement loss, once. A real
 * error never authorizes another attempt. Recovery uses the original journal
 * token after the actual prior runner lease expires, without repeating acquire. */
export async function rollWithHandoverInterruption(gate, images, probes, { wait = until } = {}) {
  const injected = Error('Isolated fixture accepted-acquire acknowledgement suppressed');
  let interrupted = false;
  let accepted;
  const kube = async (args, options) => {
    const result = await gate.kube(args, options);
    if (!interrupted && args[0] === 'exec' && args.includes('--housekeeping-acquire')) {
      const receipt = JSON.parse(result.stdout);
      assert.equal(receipt.housekeeping?.state, 'owner');
      assert.ok(receipt.housekeeping.operationId);
      assert.ok(receipt.housekeeping.podUid && receipt.incarnation);
      assert.equal(receipt.housekeeping.incarnation, receipt.incarnation);
      accepted = {
        token: receipt.housekeeping.operationId,
        uid: receipt.housekeeping.podUid,
        incarnation: receipt.incarnation,
      };
      interrupted = true;
      await gate.artifact(
        'provider-handover-accepted-acquire.json',
        JSON.stringify({
          pod: args[1],
          podUid: receipt.housekeeping.podUid,
          incarnation: receipt.incarnation,
          operationId: receipt.housekeeping.operationId,
        }),
      );
      throw injected;
    }
    return result;
  };
  try {
    await gate.roll(images, true, { ...probes, kube });
    throw Error('Handover fixture did not exercise its interruption');
  } catch (error) {
    let cause = error;
    while (cause && cause !== injected) cause = cause.cause;
    if (!cause) throw error;
  }
  const record = await wait('original interrupted release lease settlement', async () => {
    const current = JSON.parse(
      JSON.parse((await gate.kube(['get', 'configmap', gate.journalName, '-o', 'json'])).stdout).data.record,
    );
    assert.notEqual(current.phase, 'complete');
    assert.equal(current.token, accepted.token, 'Interrupted release journal was replaced');
    assert.equal(current.owner?.housekeeping?.targetUid, accepted.uid);
    assert.equal(current.owner?.housekeeping?.targetIncarnation, accepted.incarnation);
    assert.equal(current.owner?.housekeeping?.acquireIssued, true);
    assert.ok(Number.isFinite(current.leaseExpiresAt));
    return current.leaseExpiresAt <= Date.now() ? current : null;
  });
  const result = await gate.roll(images, true, { ...probes, resumeToken: record.token });
  assert.equal(result.token, record.token);
  return result;
}

/** Both supported browser generations share the actual staged transition.
 * Start once before retirement; finish the saved edit/new run after replacement. */
export async function startProviderBrowsers(
  gate,
  probes,
  previous,
  candidate,
  { startBrowser = startHaBrowserProbe, publishBaseline = publishHaBrowserBaseline } = {},
) {
  assertHaBrowserGate(gate);
  const before = await gate.pods();
  const browserContract = selectHaBrowserContract(candidate, previous);
  const baseline = await publishBaseline(gate, browserContract.baseline.image);
  const browser = await startBrowser(gate, gate.config.baseUrl, root, {
    template: probes.template,
    label: 'provider-predecessor',
    transition: { previous, candidate },
  });
  let oldest;
  try {
    oldest = await startBrowser(gate, gate.config.baseUrl, root, {
      template: probes.template,
      label: 'provider-oldest-browser',
      build: baseline.build,
      transition: { previous, candidate },
    });
  } catch (error) {
    await settleHaProbeResources([() => browser.close()], [], error);
    throw error;
  }
  let resumeWork, finished, closing;
  return {
    resume() {
      return (resumeWork ??= Promise.all([
        browser.resumeAfterFrontendReplacement([]),
        oldest.resumeAfterFrontendReplacement([]),
      ]));
    },
    finish() {
      return (finished ??= (async () => {
        assert.ok(resumeWork, 'The staged transition must resume the original accepted browser runs');
        await resumeWork;
        const options = { frontendReplacement: !isDeepStrictEqual(previous.images.web, candidate.images.web) };
        const [predecessor, baseline] = await Promise.all([
          browser.finish(before, options),
          oldest.finish(before, options),
        ]);
        return {
          protocol: 1,
          browserContract,
          predecessor,
          oldest: { ...baseline, image: browserContract.baseline.image },
        };
      })());
    },
    close: () => (closing ??= settleHaProbeResources([() => browser.close(), () => oldest.close()])),
  };
}

export async function startProviderOverlapProbe(
  gate,
  probes,
  previous,
  candidate,
  {
    startBrowser = startHaBrowserProbe,
    wait = until,
    startTraffic = startHaDeveloperTraffic,
    publishBaseline = publishHaBrowserBaseline,
  } = {},
) {
  assertHaBrowserGate(gate);
  const before = await gate.pods();
  const original = before.find((p) => role(p) === 'backend');
  assert.ok(original && ready(original));
  const disk = await maintenanceDisk(gate, original);
  probes.overlapBundle = await prepareOverlapBundle(gate, probes.template);
  const browsers = await startProviderBrowsers(gate, probes, previous, candidate, { startBrowser, publishBaseline });
  let traffic;
  try {
    traffic = startTraffic(gate, gate.config.baseUrl);
  } catch (error) {
    await settleHaProbeResources([() => browsers.close()], [], error);
    throw error;
  }
  const transfers = new Map();
  let running = true,
    closing,
    resumed = false,
    samplingError,
    samples = 0,
    minimumReady = Infinity,
    sameNodeSamples = 0;
  const observe = (async () => {
    while (running) {
      const backends = (await gate.pods()).filter((p) => role(p) === 'backend');
      assert.ok(backends.length <= 2, 'Unexpected extra backend during overlap');
      const count = backends.filter(ready).length;
      minimumReady = Math.min(minimumReady, count);
      assert.ok(count >= 1, 'Developer serving capacity disappeared');
      samples++;
      if (!resumed && backends.some((p) => p.metadata.uid === original.metadata.uid)) {
        const current = await status(gate, { name: original.metadata.name, uid: original.metadata.uid });
        if (current.state === 'draining') {
          await browsers.resume();
          resumed = true;
        }
      }
      assert.deepEqual(traffic.report.failures, []);
      await sleep(500);
    }
  })().catch((e) => {
    samplingError = e;
  });
  const checkpoint = () => {
    if (samplingError) throw samplingError;
    assert.deepEqual(traffic.report.failures, []);
  };
  const artifact = async (name, contents) => {
    checkpoint();
    if (name !== 'ha-rollout.json') return;
    const journal = JSON.parse(contents),
      h = journal.owner?.housekeeping;
    if (!h?.complete) return;
    if (transfers.has(`${h.sourceUid}:${h.targetUid}`)) return;
    const backends = (await gate.pods()).filter((p) => role(p) === 'backend');
    const source = backends.find((p) => p.metadata.uid === h.sourceUid);
    const target = backends.find((p) => p.metadata.uid === h.targetUid);
    assert.ok(source && target);
    assert.ok(source.spec.nodeName && source.spec.nodeName === target.spec.nodeName);
    const a = await status(gate, { name: source.metadata.name, uid: h.sourceUid });
    const b = await status(gate, { name: target.metadata.name, uid: h.targetUid });
    assert.equal(a.housekeeping.state, 'released');
    assert.equal(b.housekeeping.state, 'owner');
    assert.equal(a.incarnation, h.sourceIncarnation);
    assert.equal(b.incarnation, h.targetIncarnation);
    assert.equal(a.housekeeping.operationId, journal.token);
    assert.equal(b.housekeeping.operationId, journal.token);
    sameNodeSamples++;
    transfers.set(`${h.sourceUid}:${h.targetUid}`, h);
  };
  return {
    async roll(callbacks) {
      const editors = new Set();
      return rollWithHandoverInterruption(
        gate,
        candidate.images,
        {
          ...callbacks,
          artifact,
          verifyDeveloperReady: (pod) => gate.verifyDeveloperAcceptance(pod),
          beforeRetirement: async (pod) => {
            checkpoint();
            if (/-ha-backend-[01]$/.test(pod.name) && !editors.has(pod.uid)) {
              editors.add(pod.uid);
              await probes.startEditor(pod, `${gate.config.release}-ha-backend-${pod.name.endsWith('-0') ? 1 : 0}`);
            }
            await callbacks.beforeRetirement(pod);
          },
        },
        { wait },
      );
    },
    async finish() {
      await Promise.all(probes.editors.map((p) => p.completed));
      checkpoint();
      for (const p of probes.editors) {
        assert.equal(p.error, null);
        assert.equal(p.receipt?.phase, 'passed');
      }
      assert.equal(resumed, true);
      const browserCompatibility = await browsers.finish();
      await wait('one hundred authenticated developer requests', async () => {
        checkpoint();
        return traffic.report.samples >= 100;
      });
      assert.equal(transfers.size, 2);
      const backends = (await gate.pods()).filter((p) => role(p) === 'backend');
      assert.equal(backends.length, 1);
      const final = await status(gate, { name: backends[0].metadata.name, uid: backends[0].metadata.uid });
      assert.equal(final.state, 'serving');
      assert.equal(final.housekeeping.state, 'owner');
      const after = await maintenanceDisk(gate, backends[0]);
      assert.deepEqual(after, disk, 'Maintenance claim changed through backend handover');
      return {
        profileDigest: overlapProfileDigest(gate.operation.developerOverlapProfile),
        adoptionOrAlreadyEnabled: true,
        interruptedSameOperationRecovered: true,
        sameNodeSamples,
        readinessSamples: samples,
        minimumReady,
        maximumHousekeepingOwners: 1,
        handoverCount: transfers.size,
        claimIdentityPreserved: true,
        maintenanceClaim: { before: disk, after },
        finalBackendCount: 1,
        finalOwnerCount: 1,
        editorRuns: probes.editors.map((p) => ({ uid: p.uid, receipt: p.receipt })),
        browser: browserCompatibility.predecessor,
        browserCompatibility,
        developerTraffic: traffic.report,
      };
    },
    close() {
      return (closing ??= (async () => {
        running = false;
        await settleHaProbeResources([() => observe, () => traffic.stop()], [() => browsers.close(), checkpoint]);
      })());
    },
  };
}
