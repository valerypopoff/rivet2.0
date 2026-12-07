import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import os from 'node:os';
import { parse } from 'yaml';
import {
  ciRetainedBinding,
  assertCiRetainedValidation,
  assertCiRetainedScenario,
} from '../../deploy/studio-server/scripts/lib/ci-retained-validation.mjs';
import { CI_KIND_VERSION } from '../../deploy/studio-server/scripts/lib/ci-kubernetes-toolchain.mjs';
import { runManagedGateCommand } from '../../deploy/studio-server/scripts/lib/managed-gate-command.mjs';
import { haProofRunIdentity } from '../../deploy/studio-server/scripts/lib/ha-scenario-evidence.mjs';
import { haJobRemaining } from './ha-job-budget.mjs';
import { packageHaBaselineChart } from '../../deploy/studio-server/scripts/lib/ha-baseline-chart.mjs';
import { settleCiActor } from '../../deploy/studio-server/scripts/lib/ci-actor-lifecycle.mjs';

const read = async (file) => JSON.parse(await fs.readFile(file, 'utf8'));
const write = (file, value) => fs.writeFile(file, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
const [requestedMode, publicationFile, candidateFile, previousFile] = process.argv.slice(2);
const pilot = requestedMode?.startsWith('pilot-');
const mode = pilot ? requestedMode.slice(6) : requestedMode;
assert.ok(['run', 'settle', 'finalize'].includes(mode));
const cancellation = new AbortController();
process.once('SIGINT', () => cancellation.abort(Error('Portable proof cancelled')));
process.once('SIGTERM', () => cancellation.abort(Error('Portable proof cancelled')));
const remaining = haJobRemaining(process.env, mode === 'run' ? 'candidate' : 'cleanup');
assert.ok(remaining !== undefined, 'The portable proof requires the original CI job clock');
assert.ok(Number.isSafeInteger(remaining) && remaining > 0, 'Portable proof cleanup reserve reached');
const workSignal = AbortSignal.any([cancellation.signal, AbortSignal.timeout(Math.min(remaining, 30 * 60000))]);
const run = (program, args, options = {}) => runManagedGateCommand(program, args, { ...options, signal: workSignal });
const output = path.resolve('artifacts/ci-retained-lifecycle');
const publication = await read(publicationFile),
  candidate = await read(candidateFile);
const binding = pilot
  ? {
      kind: 'ci-local-actor-pilot-v1',
      sourceSha: publication.sourceSha,
      actorImageId: publication.actor.image,
      applicationSource: candidate.source.sha,
    }
  : ciRetainedBinding(publication, candidate);
if (pilot) {
  assert.equal(publication.protocol, 'ci-local-actor-pilot-v1');
  assert.equal(process.env.GITHUB_EVENT_NAME, 'workflow_dispatch');
  assert.match(publication.actor.image, /^sha256:[a-f0-9]{64}$/);
}
assert.equal(publication.sourceSha, process.env.GITHUB_SHA);
const owner = { ...haProofRunIdentity(process.env), scenario: 'upgrade' };
assert.equal(owner.runId, publication.runId);
assert.equal(owner.runAttempt, publication.runAttempt);
const cluster = await read(process.env.RIVET_HA_CLUSTER_RECEIPT);
assert.deepEqual(cluster.owner, owner);
assert.equal(cluster.cluster, 'rivet-managed-release');
if (mode === 'settle') {
  // A separate always-run step can finish this even when the work step was
  // killed. Do not rely on an interrupted client's finally block for safety.
  if (cluster.retainedLifecycle) {
    const actor = await read(path.join(output, 'actor.json'));
    assert.deepEqual(actor.owner, owner);
    const target = await read(path.join(output, 'inputs/binding.json'));
    const settled = await settleCiActor({
      actor,
      target,
      inspect: async (id) => {
        const r = await run(
          'docker',
          [
            'inspect',
            '--format',
            '{"Id":{{json .Id}},"Config":{"Image":{{json .Config.Image}},"Labels":{{json .Config.Labels}}},"State":{{json .State}}}',
            id,
          ],
          { capture: true, allowFailure: true },
        );
        if (r.exitCode && /No such (object|container)/i.test(r.stderr)) return null;
        assert.equal(r.exitCode, 0, 'Could not observe the original actor');
        return JSON.parse(r.stdout);
      },
      stop: (id) => run('docker', ['stop', '--time', '300', id]),
      remove: (id) => run('docker', ['rm', id]),
      readSettlement: () => read(path.join(output, 'results/ci-retained-settlement.json')),
      rememberRemoval: async () => {
        actor.removalIssued = true;
        await fs.writeFile(path.join(output, 'actor.json'), JSON.stringify(actor), { mode: 0o600 });
      },
    });
    assert.equal(settled.actorId, actor.id);
    cluster.retainedLifecycle.settled = true;
    await fs.writeFile(process.env.RIVET_HA_CLUSTER_RECEIPT, JSON.stringify(cluster));
    await fs.chmod(path.join(output, 'results'), 0o700);
    await fs.unlink(path.join(output, 'actor-kubeconfig'));
  }
} else if (mode === 'finalize') {
  assert.equal(cluster.state, 'removed', 'Physical Kind cleanup must precede proof publication');
  const draft = await read(path.join(output, 'draft.json'));
  if (pilot) {
    assert.equal(draft.protocol, 0);
    assertCiRetainedScenario(draft.scenario, candidate);
    assert.equal(draft.actorExitCode, 0);
    assert.equal(cluster.retainedLifecycle?.settled, true);
    assert.equal(cluster.retainedLifecycle.clusterUid, draft.scenario.clusterUid);
    await write(path.join(output, 'pilot-validation.json'), { ...draft, cleanup: cluster, releaseEligible: false });
  } else {
    const receipt = assertCiRetainedValidation({ ...draft, cleanup: cluster }, publication, candidate);
    await write(path.join(output, 'validation.json'), receipt);
  }
} else {
  assert.equal(process.platform, 'linux', 'The actor lifecycle proof requires a Linux Docker host');
  assert.equal(cluster.state, 'owned');
  assert.equal(path.resolve(cluster.kubeconfig), path.resolve(process.env.KUBECONFIG));
  await fs.mkdir(output, { mode: 0o700 }); // Never inherit an older attempt's success.
  const started = performance.now();
  const metrics = {
    hostLogicalCpus: os.availableParallelism(),
    hostTotalMemoryBytes: os.totalmem(),
    hostMemoryStartBytes: os.totalmem() - os.freemem(),
    hostMemoryPeakBytes: 0,
    samples: 0,
  };
  const inputs = path.join(output, 'inputs'),
    results = path.join(output, 'results');
  await fs.mkdir(inputs, { mode: 0o700 });
  await fs.mkdir(results, { mode: 0o700 });
  const context = 'kind-rivet-managed-release';
  const k = (args) =>
    run(
      process.env.RIVET_K8S_KUBECTL_BIN || 'kubectl',
      ['--kubeconfig', cluster.kubeconfig, '--context', context, ...args],
      { capture: true },
    );
  const [system, nodes, internal] = await Promise.all([
    k(['get', 'namespace', 'kube-system', '-o', 'json']),
    k(['get', 'nodes', '-o', 'json']),
    run('kind', ['get', 'kubeconfig', '--name', cluster.cluster, '--internal'], { capture: true }),
  ]);
  const namespace = `rivet-staging-ci-${randomBytes(6).toString('hex')}`;
  const target = {
    protocol: 1,
    context,
    cluster: cluster.cluster,
    namespace,
    controlNamespace: `${namespace}-owner`,
    clusterUid: JSON.parse(system.stdout).metadata.uid,
    nodeUids: JSON.parse(nodes.stdout).items.map((n) => n.metadata.uid),
    ca: parse(internal.stdout).clusters[0].cluster['certificate-authority-data'],
    kindVersion: CI_KIND_VERSION,
  };
  const previous = await read(previousFile);
  const baseline = await packageHaBaselineChart({ rootDir: process.cwd(), artifactsDir: output, manifest: previous });
  for (const [file, value] of [
    ['binding.json', target],
    ['previous.json', previous],
    ['candidate.json', candidate],
    ['predecessor-chart.json', baseline],
  ]) {
    await write(path.join(inputs, file), value);
    await fs.chmod(path.join(inputs, file), 0o644);
  }
  const kubeconfig = path.join(output, 'actor-kubeconfig');
  await fs.writeFile(kubeconfig, internal.stdout, { mode: 0o600, flag: 'wx' });
  // Only the exact file is mounted, read-only; its private host parent remains
  // inaccessible. The output mount contains synthetic fixture evidence only.
  await fs.chmod(kubeconfig, 0o644);
  await fs.chmod(inputs, 0o755);
  await fs.chmod(results, 0o777);
  if (pilot) await run('docker', ['image', 'inspect', publication.actor.image], { capture: true });
  else await run(process.execPath, ['scripts/ci/pull-docker-image.mjs', publication.actor.image]);
  cluster.retainedLifecycle = { settled: false, clusterUid: target.clusterUid, namespace: target.namespace };
  await fs.writeFile(process.env.RIVET_HA_CLUSTER_RECEIPT, JSON.stringify(cluster));
  const id = (
    await run(
      'docker',
      [
        'create',
        '--init',
        '--network',
        'kind',
        '--cap-drop=ALL',
        '--security-opt',
        'no-new-privileges',
        '--label',
        `rivet.ci.retained=${owner.runId}-${owner.runAttempt}`,
        '--env',
        'KUBECONFIG=/qualification/kubeconfig',
        '--env',
        'RIVET_CI_REGISTRY_USERNAME',
        '--env',
        'RIVET_CI_REGISTRY_PASSWORD',
        '--mount',
        `type=bind,source=${kubeconfig},target=/qualification/kubeconfig,readonly`,
        '--mount',
        `type=bind,source=${inputs},target=/qualification/input,readonly`,
        '--mount',
        `type=bind,source=${results},target=/qualification/private`,
        publication.actor.image,
        'node',
        'deploy/studio-server/scripts/ci-retained-lifecycle.mjs',
        '/qualification/input/binding.json',
        '/qualification/input/previous.json',
        '/qualification/input/candidate.json',
        '/qualification/private',
        ...(pilot && process.env.FOCUSED_CASE === 'recovery' ? ['--recovery-diagnostic'] : []),
      ],
      { capture: true },
    )
  ).stdout.trim();
  assert.match(id, /^[a-f0-9]{64}$/);
  await write(path.join(output, 'actor.json'), {
    id,
    image: publication.actor.image,
    owner,
    label: `${owner.runId}-${owner.runAttempt}`,
  });
  await run('docker', ['start', id]);
  let exit, phase;
  for (;;) {
    workSignal.throwIfAborted();
    metrics.hostMemoryPeakBytes = Math.max(metrics.hostMemoryPeakBytes, os.totalmem() - os.freemem());
    metrics.samples++;
    exit = JSON.parse((await run('docker', ['inspect', '--format', '{{json .State}}', id], { capture: true })).stdout);
    const progress = await read(path.join(results, 'ci-retained-progress.json')).catch(() => null);
    if (typeof progress?.phase === 'string' && /^[a-z-]{1,80}$/.test(progress.phase) && progress.phase !== phase) {
      phase = progress.phase;
      console.log(`Retained lifecycle: ${phase}`);
    }
    if (!exit.Running) break;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  assert.equal(exit.Status, 'exited');
  if (exit.ExitCode !== 0) {
    const failure = await read(path.join(results, 'ci-retained-failure.json')).catch(() => null);
    if (failure && Buffer.byteLength(JSON.stringify(failure)) <= 128 * 1024)
      console.error('Retained lifecycle failure:', JSON.stringify(failure));
  }
  assert.equal(exit.ExitCode, 0);
  const scenario = await read(path.join(results, 'ci-retained-lifecycle.json'));
  await write(path.join(output, 'draft.json'), {
    protocol: pilot ? 0 : 1,
    binding,
    scenario,
    outcome: 'passed',
    actorExitCode: exit.ExitCode,
    measurements: { ...metrics, elapsedMs: performance.now() - started },
  });
}
