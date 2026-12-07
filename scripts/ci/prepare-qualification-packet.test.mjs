import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { ciValidationFixture } from '../../deploy/studio-server/scripts/test-fixtures/ci-retained-validation.mjs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { HA_REQUIRED_CHECKS } from '../../deploy/studio-server/scripts/lib/ha-release-evidence.mjs';
import { qualificationReleaseDigest } from '../../deploy/studio-server/scripts/lib/qualification-release-binding.mjs';
import {
  createStudioServerReleaseManifest,
  promoteStudioServerReleaseManifest,
} from '../../deploy/studio-server/scripts/lib/studio-server-release-manifest.mjs';
import {
  buildReleasePacket,
  preparationExec,
  readInstalledReleaseDigest,
  writeReleasePacket,
} from './prepare-qualification-packet.mjs';
import { createDeadline, DeadlineExpiredError } from './qualification-capacity-wait.mjs';
import { assertPreparedRelease, readPreparedRelease } from './qualification-packet-binding.mjs';
import { runOperator } from './qualification-operator.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));

test('packet subprocesses share the elapsed budget even after a wall-clock rollback; an expired packet is never written', async (t) => {
  const parent = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'release-budget-'));
  t.after(() => fs.rm(parent, { recursive: true, force: true }));
  let wall = 500,
    elapsed = 0;
  const deadline = createDeadline({ durationMs: 100, now: () => wall, monotonic: () => elapsed });
  t.after(() => deadline.dispose());
  const timeouts = [];
  const exec = preparationExec(deadline, (_bin, _args, options) => {
    timeouts.push(options.timeout);
    assert.equal(options.killSignal, 'SIGKILL');
    wall -= 500;
    elapsed += 60;
  });
  exec('helm', [], { timeout: 20 });
  assert.throws(() => exec('git', []), DeadlineExpiredError);
  assert.throws(() => exec('git', []), DeadlineExpiredError);
  assert.deepEqual(timeouts, [20, 40]);
  await assert.rejects(writeReleasePacket(path.join(parent, 'attempt'), {}, { deadline }), DeadlineExpiredError);
  assert.deepEqual(await fs.readdir(parent), []);
});

test('installed predecessor comes from a stable, deployed Helm revision in the live production namespace', () => {
  const production = {
    kubeconfig: path.join(root, 'private', 'fixture-kubeconfig'),
    context: 'prod',
    namespace: 'rivet',
    release: 'rivet',
    namespaceUid: '12345678-1111-2222-3333-123456789abc',
  };
  const tools = { helm: 'helm', kubectl: 'kubectl' };
  const digest = 'sha256:' + '7'.repeat(64);
  function read({ phase = 'deployed', nextRevision = 5, terminating = false, uid = production.namespaceUid } = {}) {
    let historyCalls = 0,
      namespaceCalls = 0;
    return readInstalledReleaseDigest({ production, tools }, (bin, args) => {
      assert.equal(args[args.indexOf('--kubeconfig') + 1], production.kubeconfig);
      if (bin === 'kubectl') {
        assert.equal(args[args.indexOf('--context') + 1], production.context);
        assert.deepEqual(args.slice(-5), ['get', 'namespace', production.namespace, '-o', 'json']);
        return JSON.stringify({
          metadata: {
            uid: namespaceCalls++ ? uid : production.namespaceUid,
            ...(terminating && { deletionTimestamp: '2026-12-04T00:00:00Z' }),
          },
        });
      }
      assert.equal(args[args.indexOf('--kube-context') + 1], production.context);
      assert.equal(args[args.indexOf('--namespace') + 1], production.namespace);
      if (args.includes('history')) {
        assert.deepEqual(args.slice(-6), ['history', production.release, '--max', '1', '-o', 'json']);
        return JSON.stringify([{ status: phase, revision: historyCalls++ ? nextRevision : 5 }]);
      }
      assert.deepEqual(args.slice(-7), ['get', 'values', production.release, '--revision', '5', '-o', 'json']);
      return JSON.stringify({ release: { production: { manifestDigest: digest } } });
    });
  }
  assert.equal(read(), digest);
  assert.throws(() => read({ phase: 'pending-upgrade' }), /not deployed/);
  assert.throws(() => read({ nextRevision: 6 }), /revision changed/);
  assert.throws(() => read({ terminating: true }), /terminating/);
  assert.throws(() => read({ uid: 'replaced' }), /identity changed/);
});

test('fresh release packet binds compatible separate main runs, artifacts, predecessor and independent operator approval', async (t) => {
  const dir = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'release-packet-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 3 }));
  const checkout = path.join(dir, 'checkout');
  await fs.mkdir(checkout);
  const git = (...args) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.invalid',
        '-c',
        'core.autocrlf=false',
        '-c',
        'commit.gpgsign=false',
        ...args,
      ],
      { cwd: checkout, encoding: 'utf8', stdio: 'pipe' },
    ).trim();
  git('init');
  await fs.cp(path.join(root, 'deploy/studio-server/helm'), path.join(checkout, 'deploy/studio-server/helm'), {
    recursive: true,
  });
  git('add', '--all');
  git('commit', '-m', 'application');
  const applicationSha = git('rev-parse', 'HEAD');
  await fs.mkdir(path.join(checkout, 'scripts', 'ci'), { recursive: true });
  await fs.writeFile(path.join(checkout, 'scripts', 'ci', 'fixture.mjs'), '// tooling only\n');
  git('add', '--all');
  git('commit', '-m', 'tooling');
  const sourceSha = git('rev-parse', 'HEAD');
  const repository = 'valerypopoff/rivet2.0';
  const run = (id, head_sha, workflow, event, attempt) => ({
    id,
    head_sha,
    path: '.github/workflows/' + workflow + '.yml',
    event,
    repository: { full_name: repository },
    head_repository: { full_name: repository },
    head_branch: 'main',
    status: 'completed',
    conclusion: 'success',
    run_attempt: attempt,
  });
  const app = run(12, applicationSha, 'studio-server-images', 'push', 2);
  const tooling = run(34, sourceSha, 'studio-server-publish-qualification-images', 'workflow_dispatch', 1);
  const evidence = { workflow: 'Build Images', runId: '12', runAttempt: 2 };
  const make = (sha, predecessorRelease = null) =>
    createStudioServerReleaseManifest({
      rootDir: root,
      source: { repository, ref: 'refs/heads/main', sha },
      predecessorRelease,
      candidateEvidence: evidence,
      images: Object.fromEntries(
        ['api', 'web', 'proxy', 'executor'].map((role, i) => [
          role,
          {
            repository: 'example.test/' + role,
            digest:
              'sha256:' +
              createHash('sha256')
                .update(sha + role)
                .digest('hex'),
          },
        ]),
      ),
    });
  const installed = promoteStudioServerReleaseManifest(make('b'.repeat(40)), { promotionEvidence: evidence });
  const candidate = make(applicationSha, installed);
  const ha = {
    protocol: 3,
    mode: 'bootstrap',
    candidateSourceSha: applicationSha,
    candidateImages: candidate.images,
    chartDigest: candidate.chart.contentDigest,
    requestSamples: 100,
    failedRequests: 0,
    checks: [...HA_REQUIRED_CHECKS],
    browserContract: { protocol: 2, baseline: { sourceSha: applicationSha, image: candidate.images.web } },
  };
  const promoted = promoteStudioServerReleaseManifest(
    { ...candidate, evidence: { ...candidate.evidence, ha } },
    { promotionEvidence: evidence },
  );
  const publishedImages = Object.fromEntries(
    Object.entries({ actor: 'qualification', janitor: 'qualification-janitor', minio: 'qualification-minio' }).map(
      ([key, name]) => [
        key,
        { image: 'ghcr.io/' + repository + '-studio-server/' + name + '@sha256:' + '2'.repeat(64) },
      ],
    ),
  );
  const receipts = new Map([
    ['12/studio-server-candidate-release-manifest-12-2/candidate-release-manifest.json', candidate],
    ['12/studio-server-release-manifest-12-2/promoted-release-manifest.json', promoted],
    [
      '34/qualification-image-publication-34-1/publication.json',
      {
        protocol: 1,
        validationContract: 'retained-lifecycle-v2',
        sourceSha,
        runId: '34',
        runAttempt: 1,
        ...publishedImages,
      },
    ],
  ]);
  const publication = receipts.get('34/qualification-image-publication-34-1/publication.json');
  receipts.set('34/qualification-tooling-validation-34-1/validation.json', ciValidationFixture(publication, candidate));
  const io = {
    get: async (resource) =>
      ({ 'git/ref/heads/main': { object: { sha: sourceSha } }, 'actions/runs/12': app, 'actions/runs/34': tooling })[
        resource
      ],
    artifact: async (...args) => {
      const value = receipts.get(args.join('/'));
      assert.ok(value);
      return { value, id: 1, digest: 'sha256:' + '1'.repeat(64) };
    },
  };
  let productionReads = 0;
  const request = {
    checkout,
    io,
    readInstalled: () => {
      productionReads++;
      return installed;
    },
    tools: {},
    applicationId: '12',
    toolingId: '34',
  };
  const gitReads = [];
  const packet = await buildReleasePacket({
    ...request,
    exec: (bin, args, options) => {
      assert.equal(bin, 'git');
      gitReads.push(args);
      return execFileSync(bin, args, options);
    },
  });
  for (const verb of ['rev-parse', 'ls-files', 'status', 'diff', 'ls-tree'])
    assert.ok(
      gitReads.some((args) => args.includes(verb)),
      `Preparation must bound git ${verb}`,
    );
  assert.equal(packet.release.applicationSourceSha, applicationSha);
  assert.equal(packet.release.sourceSha, sourceSha);
  const directory = path.join(dir, 'release');
  await writeReleasePacket(directory, packet);
  const { approvalInputs } = await readPreparedRelease(directory);
  await assertPreparedRelease(directory, approvalInputs);
  // GitHub gets only immutable release identity. Private approval metadata and
  // JSON key order must not change it; changing any selected input must.
  const digest = qualificationReleaseDigest(approvalInputs);
  assert.equal(qualificationReleaseDigest(Object.fromEntries(Object.entries(packet.release).reverse())), digest);
  for (const [key, value] of Object.entries(packet.release)) {
    const changed = typeof value === 'number' ? value + 1 : value.slice(0, -1) + (value.endsWith('0') ? '1' : '0');
    assert.notEqual(qualificationReleaseDigest({ ...approvalInputs, [key]: changed }), digest, key);
  }
  await assert.rejects(writeReleasePacket(directory, packet), { code: 'EEXIST' });
  const changedApproval = {
    ...approvalInputs,
    applicationBuildRunAttempt: 1,
    latestTestStart: new Date(Date.now() + 60000).toISOString(),
    cleanupDeadline: new Date(Date.now() + 120000).toISOString(),
  };
  await assert.rejects(
    runOperator({ scope: changedApproval, packetDirectory: directory }),
    /Prepared release differs from approval: applicationBuildRunAttempt/,
  );
  await assert.rejects(runOperator({ scope: changedApproval }), /requires its prepared release directory/);
  const scope = {
    ...changedApproval,
    ...approvalInputs,
    approved: true,
    attempts: 1,
    deployProduction: false,
    actorId: 123,
    operationId: 'packet-test',
    allowanceUsd: 30,
    testSeconds: 7200,
  };
  const live = {
    activationReady: true,
    sourceSha,
    applicationBuildRunId: 12,
    toolingRunId: 34,
    installedManifestDigest: scope.predecessorManifestDigest,
    publicationManifestDigest: scope.publicationManifestDigest,
    releaseSources: {
      dispatchSha: sourceSha,
      application: { sourceSha: applicationSha, runId: '12', runAttempt: 2 },
      tooling: {
        sourceSha,
        runId: '34',
        runAttempt: 1,
        applicationInputsDigest: scope.applicationInputsDigest,
        publicationDigest: scope.toolingPublicationDigest,
      },
    },
  };
  for (const [report, error] of [
    [{ ...live, installedManifestDigest: 'sha256:' + '7'.repeat(64) }, /Live predecessor differs/],
    [{ ...live, publicationManifestDigest: 'sha256:' + '6'.repeat(64) }, /Live application publication differs/],
    [
      {
        ...live,
        releaseSources: {
          ...live.releaseSources,
          tooling: { ...live.releaseSources.tooling, publicationDigest: 'sha256:' + '8'.repeat(64) },
        },
      },
      /Live tooling publication differs/,
    ],
  ]) {
    await assert.rejects(
      runOperator({
        scope,
        packetDirectory: directory,
        store: { exists: async () => false },
        preflight: async () => report,
      }),
      error,
    );
  }
  await assert.rejects(buildReleasePacket({ ...request, readInstalled: () => promoted }), /Installed predecessor/);
  tooling.conclusion = 'failure';
  await assert.rejects(buildReleasePacket(request));
  assert.equal(productionReads, 1, 'Invalid tooling must stop before reading production');
  tooling.conclusion = 'success';
  for (const [id, update] of [
    ['12', { run_attempt: app.run_attempt + 1 }],
    ['34', { status: 'in_progress', conclusion: null }],
  ]) {
    let reads = 0;
    await assert.rejects(
      buildReleasePacket({
        ...request,
        io: {
          ...io,
          get: async (resource) => {
            const run = await io.get(resource);
            return resource === 'actions/runs/' + id && ++reads === 2 ? { ...run, ...update } : run;
          },
        },
      }),
      /Selected GitHub run changed during preparation/,
    );
  }
  git('checkout', '--detach', applicationSha);
  const embeddedPublication = {
    protocol: 1,
    validationContract: 'retained-lifecycle-v2',
    sourceSha: applicationSha,
    runId: '12',
    runAttempt: 2,
    ...publishedImages,
  };
  const embedded = await buildReleasePacket({
    ...request,
    toolingId: undefined,
    io: {
      get: (resource) => (resource === 'git/ref/heads/main' ? { object: { sha: applicationSha } } : io.get(resource)),
      artifact: (...args) =>
        args[1] === 'qualification-image-publication-12-2'
          ? {
              id: 3,
              digest: 'sha256:' + '3'.repeat(64),
              value: embeddedPublication,
            }
          : args[1] === 'qualification-tooling-validation-12-2'
            ? { id: 4, digest: 'sha256:' + '4'.repeat(64), value: ciValidationFixture(embeddedPublication, candidate) }
            : io.artifact(...args),
    },
  });
  assert.equal(embedded.release.applicationSourceSha, embedded.release.sourceSha);
  assert.equal(embedded.release.toolingRunAttempt, 2);
  const badDirectory = path.join(dir, 'tampered');
  await writeReleasePacket(badDirectory, { ...packet, release: { ...packet.release, deployProduction: true } });
  await assert.rejects(readPreparedRelease(badDirectory), /Unexpected prepared approval fields/);
});

test('artifact reader verifies archive bytes before reading the fixed member and sends credentials only to GitHub', async () => {
  const { createHash } = await import('node:crypto');
  const { releaseArtifactReader } = await import('./prepare-qualification-packet.mjs');
  // Two-member ZIP, not a mock extractor: the checked-in Windows reader used
  // to reject this valid archive when the bytes were supplied on stdin.
  const bytes = Buffer.from(
    'UEsDBBQAAAAIAK1bhF1TBqBIGQAAABEAAAAKAAAAZml4ZWQuanNvbqpWKkstykzLTE1RsiopKk2tBQAAAP//AwBQSwMEFAAAAAgArVuEXVMGoEgZAAAAEQAAAAoAAABvdGhlci5qc29uqlYqSy3KTMtMTVGyKikqTa0FAAAA//8DAFBLAQIUABQAAAAIAK1bhF1TBqBIGQAAABEAAAAKAAAAAAAAAAAAAAAAAAAAAABmaXhlZC5qc29uUEsBAhQAFAAAAAgArVuEXVMGoEgZAAAAEQAAAAoAAAAAAAAAAAAAAAAAQQAAAG90aGVyLmpzb25QSwUGAAAAAAIAAgBwAAAAggAAAAAA',
    'base64',
  );
  let digest = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
  let redirect = 'https://example.blob.core.windows.net/temporary-link';
  const reader = releaseArtifactReader('test-only', {
    request: async (url, options) => {
      const address = new URL(url);
      if (address.origin === 'https://api.github.com') {
        assert.equal(options.headers.authorization, 'Bearer test-only');
        if (address.pathname.endsWith('/zip'))
          return new Response(null, { status: 302, headers: { location: redirect } });
        assert.ok(address.pathname.endsWith('/actions/runs/12/artifacts'));
        return Response.json({
          total_count: 1,
          artifacts: [
            { name: 'selected', id: 2, expired: false, workflow_run: { id: 12 }, size_in_bytes: bytes.length, digest },
          ],
        });
      }
      assert.equal(address.href, redirect);
      assert.equal(options.headers, undefined);
      return new Response(bytes);
    },
  });
  assert.deepEqual((await reader.artifact('12', 'selected', 'fixed.json')).value, { verified: true });
  assert.deepEqual((await reader.artifact('12', 'selected', ['fixed.json', 'other.json'])).value, {
    'fixed.json': { verified: true },
    'other.json': { verified: true },
  });
  await assert.rejects(reader.artifact('12', 'selected', 'missing.json'));
  digest = 'sha256:' + '0'.repeat(64);
  await assert.rejects(reader.artifact('12', 'selected', 'fixed.json'), /Downloaded archive digest differs/);
  redirect = 'https://other.invalid/archive';
  await assert.rejects(reader.artifact('12', 'selected', 'fixed.json'), /Unexpected GitHub archive host/);
});
