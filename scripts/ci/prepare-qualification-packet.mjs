import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { verifyActorSource } from '../../deploy/studio-server/images/qualification/verify-source.mjs';
import { selectReleaseInputs } from '../../deploy/studio-server/scripts/lib/release-inputs.mjs';
import { observedQualificationRelease } from '../../deploy/studio-server/scripts/lib/qualification-release-binding.mjs';
import {
  applicationInputDigest,
  assertQualificationImageReferences,
  toolingPublicationIdentity,
} from '../../deploy/studio-server/scripts/lib/release-tooling.mjs';
import { assertRuntimeQualificationArtifacts } from '../../deploy/studio-server/scripts/lib/runtime-qualification-publication.mjs';
import {
  assertReleaseManifestMatchesCurrentChart,
  assertStudioServerReleaseInstalledPredecessor,
  getStudioServerReleaseManifestDigest,
} from '../../deploy/studio-server/scripts/lib/studio-server-release-manifest.mjs';
import { createQualificationGithubApi } from './qualification-github-api.mjs';
import { createDeadline, DeadlineExpiredError } from './qualification-capacity-wait.mjs';
import { packetName } from './qualification-packet-binding.mjs';
import { readWorkflowConfiguration } from './release-workflow-policy.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const repository = 'valerypopoff/rivet2.0';
const maxArchive = 4 * 1024 * 1024;
const archiveTool = { win32: 'tar.exe', darwin: 'tar' }[process.platform] ?? 'unzip';

function command(bin, args, options = {}, exec = execFileSync) {
  return exec(bin, args, {
    encoding: 'utf8',
    stdio: 'pipe',
    windowsHide: true,
    maxBuffer: maxArchive,
    timeout: 15000,
    ...options,
  }).trimEnd();
}

// Timers cannot interrupt a synchronous Git/Helm call. Pass the remaining
// wall/elapsed budget into the child itself and check it again on return.
export function preparationExec(deadline, exec = execFileSync) {
  return (bin, args, options = {}) => {
    deadline.check();
    const timeout = Math.max(1, Math.ceil(Math.min(options.timeout ?? Infinity, deadline.remaining())));
    try {
      return exec(bin, args, { ...options, timeout, killSignal: 'SIGKILL', windowsHide: true });
    } finally {
      deadline.check();
    }
  };
}

function verifyTools(tools, run) {
  for (const bin of [tools.helm, tools.kubectl]) assert.ok(path.isAbsolute(bin), 'Select an absolute local tool path');
  if (archiveTool === 'unzip') run(archiveTool, ['-v']);
  else assert.match(run(archiveTool, ['--version']), /\bbsdtar\b/i, 'The system tar must support ZIP archives');
  const { workflow } = readWorkflowConfiguration(
    path.join(root, '.github/workflows/studio-server-source-contracts.yml'),
  );
  const { steps } = workflow.jobs.source;
  const native = steps.find((step) => step.env?.KUBECTL_VERSION && step.env?.HELM_VERSION).env;
  const versions = {
    node: process.versions.node,
    helm: run(tools.helm, ['version', '--template', '{{.Version}}']),
    kubectl: JSON.parse(run(tools.kubectl, ['version', '--client', '-o', 'json'])).clientVersion.gitVersion,
  };
  assert.deepEqual(
    versions,
    {
      node: steps.find((step) => step.uses === './.github/actions/setup-yarn').with['node-version'],
      helm: native.HELM_VERSION,
      kubectl: native.KUBECTL_VERSION,
    },
    'Local tools differ from the pinned rollout source tools',
  );
  return versions;
}

export function readInstalledReleaseDigest({ tools, production }, run = command) {
  for (const value of [production.namespace, production.release]) assert.match(value, /^[a-z0-9][a-z0-9-]{0,62}$/);
  assert.match(production.context, /^[A-Za-z0-9_][A-Za-z0-9_.:-]*$/);
  assert.match(production.namespaceUid, /^[a-f0-9-]{36}$/);
  assert.ok(path.isAbsolute(production.kubeconfig), 'Supply an absolute kubeconfig path');
  const flags = ['--kubeconfig', production.kubeconfig];
  const checkNamespace = () => {
    const ns = JSON.parse(
      run(tools.kubectl, [
        ...flags,
        '--context',
        production.context,
        'get',
        'namespace',
        production.namespace,
        '-o',
        'json',
      ]),
    );
    assert.equal(ns.metadata?.uid, production.namespaceUid, 'Production namespace identity changed');
    assert.ok(!ns.metadata.deletionTimestamp, 'Production namespace is terminating');
  };
  const helm = (...args) =>
    JSON.parse(
      run(tools.helm, [
        ...flags,
        '--kube-context',
        production.context,
        '--namespace',
        production.namespace,
        ...args,
        '-o',
        'json',
      ]),
    );
  const deployedRevision = () => {
    const latest = helm('history', production.release, '--max', '1');
    assert.ok(
      Array.isArray(latest) && latest.length === 1 && latest[0]?.status === 'deployed',
      'Latest production Helm revision is not deployed',
    );
    assert.ok(Number.isSafeInteger(latest[0].revision) && latest[0].revision > 0, 'Invalid production Helm revision');
    return latest[0].revision;
  };
  checkNamespace();
  const revision = deployedRevision();
  const values = helm('get', 'values', production.release, '--revision', String(revision));
  assert.equal(deployedRevision(), revision, 'Production Helm revision changed during the read');
  checkNamespace();
  return values.release?.production?.manifestDigest;
}

async function verifyInstalled(installation, run, signal) {
  assert.ok(path.isAbsolute(installation.installedManifest), 'Supply an absolute installed manifest path');
  const manifest = JSON.parse(await fs.readFile(installation.installedManifest, { encoding: 'utf8', signal }));
  assert.equal(
    readInstalledReleaseDigest(installation, run),
    getStudioServerReleaseManifestDigest(manifest, { requirePromoted: true }),
    'Installed release differs from supplied predecessor',
  );
  return manifest;
}

async function readArchiveMember(bytes, member, run, signal) {
  // Windows tar can read a ZIP by filename while rejecting the identical bytes
  // on stdin. Keep only the verified archive on disk; members go to stdout.
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-qualification-artifact-'));
  const archive = path.join(directory, 'artifact.zip');
  try {
    restrictWindowsDirectory(directory, run);
    await fs.writeFile(archive, bytes, { mode: 0o600, flag: 'wx', signal });
    const option = archiveTool === 'unzip' ? '-p' : '-xOf';
    const extract = (name) => JSON.parse(run(archiveTool, [option, archive, name]));
    // One verified bounded archive can supply several safe, explicitly named
    // receipts. Never unpack its private siblings into the checkout.
    return Array.isArray(member) ? Object.fromEntries(member.map((name) => [name, extract(name)])) : extract(member);
  } finally {
    await fs.rm(archive, { force: true });
    await fs.rmdir(directory);
  }
}

export function releaseArtifactReader(token, { request = fetch, deadline, run = command } = {}) {
  const api = createQualificationGithubApi({ repository, token: async () => token, fetch: request });
  const get = async (resource) => {
    const result = await api('GET', resource, undefined, deadline);
    assert.equal(result.status, 200, 'Required GitHub read failed');
    return result.value;
  };
  return {
    get,
    artifact: async (runId, name, member) => {
      const list = await get('actions/runs/' + runId + '/artifacts?name=' + encodeURIComponent(name) + '&per_page=2');
      assert.equal(list.total_count, 1, 'Missing or ambiguous release artifact: ' + name);
      assert.equal(list.artifacts?.length, 1);
      const [a] = list.artifacts;
      assert.ok(Number.isSafeInteger(a.id) && a.id > 0 && a.expired === false && a.name === name);
      assert.equal(String(a.workflow_run?.id), runId);
      assert.ok(Number.isSafeInteger(a.size_in_bytes) && a.size_in_bytes > 0 && a.size_in_bytes <= maxArchive);
      assert.match(a.digest, /^sha256:[a-f0-9]{64}$/);
      const perArchive = AbortSignal.timeout(15000);
      const signal = deadline ? AbortSignal.any([deadline.signal, perArchive]) : perArchive;
      const redirect = await request(
        'https://api.github.com/repos/' + repository + '/actions/artifacts/' + a.id + '/zip',
        { redirect: 'manual', signal, headers: { authorization: 'Bearer ' + token } },
      );
      assert.equal(redirect.status, 302, 'Artifact archive was not available');
      const url = new URL(redirect.headers.get('location'));
      assert.ok(
        url.protocol === 'https:' &&
          !url.username &&
          !url.password &&
          !url.port &&
          (url.hostname.endsWith('.blob.core.windows.net') || url.hostname.endsWith('.actions.githubusercontent.com')),
        'Unexpected GitHub archive host',
      );
      const body = await request(url, { redirect: 'error', signal });
      assert.equal(body.status, 200);
      const parts = [];
      let size = 0;
      for await (const chunk of body.body) {
        size += chunk.length;
        assert.ok(size <= maxArchive, 'Archive exceeds size bound');
        parts.push(chunk);
      }
      const bytes = Buffer.concat(parts);
      assert.equal(
        'sha256:' + createHash('sha256').update(bytes).digest('hex'),
        a.digest,
        'Downloaded archive digest differs',
      );
      return { id: a.id, digest: a.digest, value: await readArchiveMember(bytes, member, run, deadline?.signal) };
    },
  };
}

export async function buildReleasePacket({ checkout, applicationId, toolingId, io, readInstalled, tools, exec }) {
  for (const id of [applicationId, ...(toolingId ? [toolingId] : [])]) {
    assert.match(id, /^[1-9][0-9]*$/);
    assert.ok(Number.isSafeInteger(Number(id)));
  }
  assert.notEqual(toolingId, applicationId, 'Omit tooling ID to use the application build tooling');
  const main = async () => (await io.get('git/ref/heads/main')).object.sha;
  const sourceSha = await main();
  await verifyActorSource(checkout, sourceSha, exec);
  const applicationRun = await io.get('actions/runs/' + applicationId);
  const toolingRun = toolingId ? await io.get('actions/runs/' + toolingId) : applicationRun;
  const selected = selectReleaseInputs({
    root: checkout,
    repository,
    sourceSha,
    applicationRun,
    applicationRunId: applicationId,
    toolingRun,
    toolingRunId: toolingId,
    exec,
  });
  const appSuffix = applicationId + '-' + selected.build.runAttempt;
  const toolSuffix = selected.toolingRunId + '-' + selected.toolingRunAttempt;
  const candidate = await io.artifact(
    applicationId,
    'studio-server-candidate-release-manifest-' + appSuffix,
    'candidate-release-manifest.json',
  );
  const promoted = await io.artifact(
    applicationId,
    'studio-server-release-manifest-' + appSuffix,
    'promoted-release-manifest.json',
  );
  const publication = await io.artifact(
    selected.toolingRunId,
    'qualification-image-publication-' + toolSuffix,
    'publication.json',
  );
  const validation = await io.artifact(
    selected.toolingRunId,
    'qualification-tooling-validation-' + toolSuffix,
    'validation.json',
  );
  const { assertCiRetainedValidation } = await import(
    '../../deploy/studio-server/scripts/lib/ci-retained-validation.mjs'
  );
  assertCiRetainedValidation(validation.value, publication.value, candidate.value);
  const applicationSourceSha = applicationRun.head_sha;
  assertRuntimeQualificationArtifacts({
    candidate: candidate.value,
    promoted: promoted.value,
    repository,
    sourceSha: applicationSourceSha,
    build: selected.build,
  });
  assertReleaseManifestMatchesCurrentChart(candidate.value, checkout, { requirePromoted: false });
  const applicationInputsDigest =
    selected.compatibility?.applicationInputsDigest ?? applicationInputDigest(checkout, sourceSha, exec);
  assertQualificationImageReferences(publication.value, repository);
  const tooling = toolingPublicationIdentity(publication.value, toolingRun, applicationInputsDigest);
  const installed = await readInstalled();
  assertStudioServerReleaseInstalledPredecessor(candidate.value, installed);
  const release = observedQualificationRelease({
    build: selected.build,
    candidate: candidate.value,
    promoted: promoted.value,
    tooling,
  });
  // A rerun keeps the same run ID and main SHA. Recheck the selected attempts
  // after reading their artifacts and the predecessor, before writing a packet.
  for (const [id, sha, attempt] of [
    [applicationId, applicationSourceSha, release.applicationBuildRunAttempt],
    ...(toolingId ? [[toolingId, sourceSha, release.toolingRunAttempt]] : []),
  ]) {
    const latest = await io.get('actions/runs/' + id);
    assert.ok(
      String(latest?.id) === id &&
        latest.head_sha === sha &&
        latest.run_attempt === attempt &&
        latest.status === 'completed' &&
        latest.conclusion === 'success',
      'Selected GitHub run changed during preparation: ' + id,
    );
  }
  assert.equal(await main(), sourceSha, 'Main changed during packet preparation');
  return {
    protocol: 1,
    release,
    tools,
    artifacts: Object.fromEntries(
      Object.entries({ candidate, promoted, publication, validation }).map(([key, { id, digest }]) => [
        key,
        { id, digest },
      ]),
    ),
  };
}

export async function writeReleasePacket(directory, packet, { run = command, deadline } = {}) {
  const full = path.resolve(directory);
  assert.equal(await fs.realpath(path.dirname(full)), path.dirname(full), 'Output parent must be a real directory');
  // Atomic directory ownership. Never reuse, overwrite or delete an earlier attempt.
  deadline?.check();
  await fs.mkdir(full, { mode: 0o700 });
  restrictWindowsDirectory(full, run);
  deadline?.check();
  await fs.writeFile(path.join(full, packetName), JSON.stringify(packet, null, 2) + '\n', {
    mode: 0o600,
    flag: 'wx',
    signal: deadline?.signal,
  });
}

function restrictWindowsDirectory(directory, run) {
  if (process.platform !== 'win32') return;
  const sid = run('whoami', ['/user', '/fo', 'csv', '/nh']).match(/S-1-5-[0-9-]+/)?.[0];
  assert.ok(sid, 'Cannot determine private directory owner');
  run('icacls', [
    directory,
    '/inheritance:r',
    '/grant:r',
    '*' + sid + ':(OI)(CI)F',
    '*S-1-5-18:(OI)(CI)F',
    '*S-1-5-32-544:(OI)(CI)F',
  ]);
}

// Both preparation and the final preflight make fresh reads through the same
// read-only path. Only the preparation CLI can write a packet.
export async function inspectQualificationRelease({
  installation,
  token,
  applicationId,
  toolingId,
  deadline,
  progress = () => {},
}) {
  const exec = preparationExec(deadline);
  const run = (bin, args, options) => command(bin, args, options, exec);
  progress('pinned tool versions');
  const tools = verifyTools(installation.tools, run);
  progress('source, GitHub run and immutable build artifacts');
  return buildReleasePacket({
    checkout: root,
    applicationId,
    toolingId,
    io: releaseArtifactReader(token, { run, deadline }),
    readInstalled: async () => {
      progress('production namespace and installed release');
      return verifyInstalled(installation, run, deadline.signal);
    },
    tools,
    exec,
  });
}

async function cli(progress, deadline) {
  const exec = preparationExec(deadline);
  const run = (bin, args, options) => command(bin, args, options, exec);
  const { values: o } = parseArgs({
    options: {
      installation: { type: 'string' },
      build: { type: 'string' },
      tooling: { type: 'string' },
      output: { type: 'string' },
    },
  });
  assert.ok(o.installation && o.build && o.output, 'Required: --installation, --build, --output');
  const installation = JSON.parse(await fs.readFile(o.installation, { encoding: 'utf8', signal: deadline.signal }));
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  assert.ok(token, 'Supply read-only GitHub credentials through the environment');
  const output = path.resolve(o.output);
  const relative = path.relative(root, output);
  if (!relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)) {
    assert.ok(relative, 'Output must be a new operation directory');
    run('git', ['check-ignore', '--quiet', '--', path.join(relative, packetName)], { cwd: root });
  }
  try {
    await fs.lstat(output);
    throw Error('Output already exists');
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  const packet = await inspectQualificationRelease({
    installation,
    token,
    applicationId: o.build,
    toolingId: o.tooling,
    deadline,
    progress,
  });
  progress('private operation directory');
  await writeReleasePacket(output, packet, { run, deadline });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  let step = 'installation and destination';
  const deadline = createDeadline({ durationMs: 300_000, label: 'Release packet preparation' });
  deadline
    .run(() => cli((name) => (step = name), deadline))
    .then(() => console.log('Release inputs prepared. No admission or dispatch was performed.'))
    .catch((e) => {
      // Subprocesses can echo protected Helm configuration, auth paths or signed URLs.
      // Only known diagnostics from our own checks may reach the console.
      const safe =
        e instanceof DeadlineExpiredError
          ? e.message
          : e.code === 'ERR_ASSERTION' && e.generatedMessage === false
            ? e.message.split('\n')[0]
            : undefined;
      console.error(
        'Release packet preparation failed during ' +
          step +
          '.' +
          (safe ? ' ' + safe : ' Inspect the selected tools, run IDs, installation and archive inputs.'),
      );
      process.exitCode = 1;
    })
    .finally(() => deadline.dispose());
}
