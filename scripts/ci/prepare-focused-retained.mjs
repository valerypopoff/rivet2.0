import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { parse } from 'yaml';
import { runManagedGateCommand as run } from '../../deploy/studio-server/scripts/lib/managed-gate-command.mjs';
import { haProofRunIdentity } from '../../deploy/studio-server/scripts/lib/ha-scenario-evidence.mjs';
import { CI_KIND_VERSION } from '../../deploy/studio-server/scripts/lib/ci-kubernetes-toolchain.mjs';
import { focusedInputBinding, focusedScenarios } from '../../deploy/studio-server/scripts/lib/ci-retained-evidence.mjs';
import { packageHaBaselineChart } from '../../deploy/studio-server/scripts/lib/ha-baseline-chart.mjs';
import { assertReleaseManifestMatchesCurrentChart } from '../../deploy/studio-server/scripts/lib/studio-server-release-manifest.mjs';
import { assertCiKindConfig, assertCiKindOwner } from '../../deploy/studio-server/scripts/lib/ci-kind-target.mjs';

const read = async (file) => JSON.parse(await fs.readFile(file, 'utf8'));
export async function prepareFocusedRetained(
  mode,
  file,
  env = process.env,
  { output = path.resolve('artifacts/retained-focused'), command = run, packageChart = packageHaBaselineChart } = {},
) {
  assert.ok(['freeze', 'prepare', 'settle'].includes(mode));
  assert.equal(env.GITHUB_ACTIONS, 'true');
  const scenario = env.FOCUSED_CASE;
  if (mode === 'freeze') {
    assert.ok(focusedScenarios.includes(scenario));
    const manifest = await read(file);
    const recoveryInput = scenario === 'recovery' ? await read(`${file}.recovery.json`) : undefined;
    const previous = scenario === 'browser' ? await read(env.PREVIOUS_RELEASE_MANIFEST) : undefined;
    assertReleaseManifestMatchesCurrentChart(manifest, process.cwd(), { requirePromoted: false });
    const evidence = focusedInputBinding({ manifest, previous, scenario, recoveryInput }, env);
    await fs.mkdir(output); // Never inherit a previous experiment or passing report.
    const predecessorChart = previous
      ? await packageChart({ rootDir: process.cwd(), artifactsDir: output, manifest: previous })
      : undefined;
    // Read-only registry availability checks, before allocating a cluster.
    const images = new Set(
      [manifest, previous]
        .filter(Boolean)
        .flatMap((m) => Object.values(m.images).map((i) => `${i.repository}@${i.digest}`)),
    );
    for (const image of images)
      await command('docker', ['manifest', 'inspect', image], { capture: true, signal: AbortSignal.timeout(30000) });
    await fs.writeFile(
      path.join(output, 'experiment.json'),
      JSON.stringify({ manifest, previous, predecessorChart, evidence, recoveryInput }),
      { flag: 'wx', mode: 0o600 },
    );
    return;
  }
  const receipt = env.RIVET_HA_CLUSTER_RECEIPT;
  const cluster = await read(receipt);
  assert.equal(cluster.state, 'owned');
  assert.equal(cluster.cluster, 'rivet-managed-release');
  assert.deepEqual(cluster.owner, { ...haProofRunIdentity(env), scenario: 'upgrade' });
  assert.equal(path.resolve(cluster.kubeconfig), path.resolve(env.KUBECONFIG));
  if (mode === 'prepare') {
    const experiment = await read(path.join(output, 'experiment.json'));
    const manifest = await read(file);
    const recoveryInput = scenario === 'recovery' ? await read(`${file}.recovery.json`) : undefined;
    assert.deepEqual(
      experiment.evidence,
      focusedInputBinding({ ...experiment, manifest, scenario, recoveryInput }, env),
      'Frozen diagnostic inputs changed',
    );
    const cfg = parse(await fs.readFile(cluster.kubeconfig, 'utf8'));
    const k = (args) =>
      command(
        env.RIVET_K8S_KUBECTL_BIN || 'kubectl',
        ['--kubeconfig', cluster.kubeconfig, '--context', 'kind-rivet-managed-release', ...args],
        { capture: true, signal: AbortSignal.timeout(15000) },
      );
    const system = JSON.parse((await k(['get', 'namespace', 'kube-system', '-o', 'json'])).stdout);
    const nodes = JSON.parse((await k(['get', 'nodes', '-o', 'json'])).stdout);
    const namespace = `rivet-staging-ci-${randomBytes(6).toString('hex')}`;
    const binding = {
      protocol: 1,
      cluster: cluster.cluster,
      context: `kind-${cluster.cluster}`,
      clusterUid: system.metadata.uid,
      namespace,
      controlNamespace: `${namespace}-owner`,
      nodeUids: nodes.items.map((n) => n.metadata.uid),
      ca: cfg.clusters[0].cluster['certificate-authority-data'],
      kindVersion: CI_KIND_VERSION,
      loopbackServer: cfg.clusters[0].cluster.server,
    };
    assertCiKindConfig(await fs.readFile(cluster.kubeconfig, 'utf8'), binding, {
      loopbackServer: binding.loopbackServer,
    });
    await assertCiKindOwner(binding, async (resource) => JSON.parse((await k(['get', '--raw', resource])).stdout));
    const artifactsDir = path.join(output, 'results');
    await fs.writeFile(path.join(output, 'input.json'), JSON.stringify({ ...experiment, binding, artifactsDir }), {
      flag: 'wx',
      mode: 0o600,
    });
    cluster.retainedLifecycle = { settled: false, clusterUid: binding.clusterUid, namespace };
  } else {
    const { binding, artifactsDir } = await read(file);
    const settlement = await read(path.join(artifactsDir, 'focused-settlement.json'));
    assert.deepEqual(cluster.retainedLifecycle, {
      settled: false,
      clusterUid: binding.clusterUid,
      namespace: binding.namespace,
    });
    assert.equal(settlement.clusterUid, binding.clusterUid);
    assert.equal(settlement.namespace, binding.namespace);
    assert.equal(settlement.acceptedWorkSettled, true);
    cluster.retainedLifecycle.settled = true;
  }
  await fs.writeFile(receipt, JSON.stringify(cluster), { mode: 0o600 });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  assert.equal(process.argv.length, 4);
  await prepareFocusedRetained(...process.argv.slice(2));
}
