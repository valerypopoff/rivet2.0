import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { runPacketQualification } from './run-packet-qualification.mjs';
import { readQualificationSiteAction } from './packet-site-reader.mjs';
import { packetName } from './qualification-packet-binding.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
test('installed packet entry freezes independently approved terms once, rechecks live evidence and observes without the packet', async (t) => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-packet-host-')));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const directory = path.join(base, 'release');
  await fs.mkdir(directory);
  const put = (name, value) => fs.writeFile(path.join(directory, name), JSON.stringify(value));
  const release = {
    sourceSha: 'a'.repeat(40),
    applicationSourceSha: 'a'.repeat(40),
    applicationInputsDigest: 'sha256:' + 'b'.repeat(64),
    predecessorManifestDigest: 'sha256:' + 'c'.repeat(64),
    publicationManifestDigest: 'sha256:' + 'd'.repeat(64),
    toolingPublicationDigest: 'sha256:' + 'e'.repeat(64),
    applicationBuildRunId: 20,
    applicationBuildRunAttempt: 2,
    toolingRunId: 20,
    toolingRunAttempt: 2,
  };
  await put(packetName, { protocol: 1, release });
  const cli = (...args) =>
    execFileSync(
      process.execPath,
      [
        '.yarn/releases/yarn-4.17.1.cjs',
        'node',
        'scripts/ci/run-packet-qualification.mjs',
        ...args,
        '--operation',
        directory,
      ],
      { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 30000, stdio: 'pipe' },
    );
  // test-style: fixture-read: Only the test-owned site receipt and the scope written by the CLI are read back.
  const fields = JSON.parse(cli('approval-inputs'));
  assert.equal(fields.approved, undefined);
  assert.equal(fields.applicationBuildRunAttempt, 2);
  assert.deepEqual(await fs.readdir(directory), [packetName]);
  const start = Date.now();
  const scope = {
    ...fields,
    approved: true,
    operationId: 'fixture',
    attempts: 1,
    deployProduction: false,
    actorId: 41,
    allowanceUsd: 10,
    testSeconds: 600,
    capacityWait: { approvedAt: new Date(start).toISOString() },
    latestTestStart: new Date(start + 540000).toISOString(),
    cleanupDeadline: new Date(start + 4 * 3600000).toISOString(),
  };
  scope.requestSha256 = hash(scope);
  await put('CAPACITY-WAIT-APPROVAL.private.json', scope);
  const identity = 'sha256:' + 'f'.repeat(64);
  const adoption = {
    version: 1,
    identity,
    qualifiedSourceSha: release.sourceSha,
    qualifiedScopeSha256: scope.requestSha256,
    qualifiedBuildRunId: 20,
    closedAdmission: true,
    quotaParity: true,
    fullPreflightPassed: true,
    settlementVerified: true,
    pollCaseTestsPassed: true,
  };
  await put('CAPACITY-ADOPTION.private.json', adoption);
  let inspectHash = '0'.repeat(64);
  const read = async (action, ctx) => {
    ctx.check();
    if (action === 'installation-identity') return identity;
    if (action === 'prepare-context') return { requestSha256: inspectHash };
    if (action === 'targets') return 'separate-region';
    if (action === 'full-preflight')
      return {
        sourceSha: release.sourceSha,
        applicationBuildRunId: 20,
        toolingRunId: 20,
        requestSha256: inspectHash,
        activationReady: true,
        releaseSources: {
          application: { sourceSha: release.sourceSha, runId: '20', runAttempt: 2 },
          tooling: {
            sourceSha: release.sourceSha,
            runId: '20',
            runAttempt: 2,
            applicationInputsDigest: release.applicationInputsDigest,
            publicationDigest: release.toolingPublicationDigest,
          },
          dispatchSha: release.sourceSha,
        },
        installedManifestDigest: release.predecessorManifestDigest,
        publicationManifestDigest: 'sha256:' + '0'.repeat(64),
      };
    assert.fail(action);
  };
  const run = (mode) =>
    runPacketQualification({ mode, directory, read, api: () => assert.fail('No remote request expected') });
  await assert.rejects(run('prepare'), /another scope/);
  inspectHash = scope.requestSha256;
  if (process.platform === 'win32') {
    const reader = path.join(base, 'site-read.mjs');
    await fs.writeFile(
      reader,
      `import fs from 'node:fs/promises';import path from 'node:path';
import {serveQualificationSiteReader} from ${JSON.stringify(new URL('./packet-site-reader.mjs', import.meta.url).href)};
await serveQualificationSiteReader({
  read:async action=>{if(action==='installation-identity') return ${JSON.stringify(identity)};throw Error();},
  inspectApprovedScope:async ({directory})=>{
    const {requestSha256,failure}=JSON.parse(await fs.readFile(path.join(directory,'site-check-fixture.json'),'utf8'));
    if(failure)throw Object.assign(new Error('PRIVATE fixture detail'),{readerFailure:failure});
    return {requestSha256, activationReady:true};
  }
});`,
    );
    assert.throws(
      () => cli('prepare', '--reader', path.join(directory, packetName)),
      /outside the operation directory/,
    );
    // A missing protected site check is a settled read error; it must not masquerade as an orphaned child.
    assert.throws(() => cli('prepare', '--reader', reader), /"phase":"prepare-context"/);
    await put('site-check-fixture.json', {
      failure: { phase: 'recovery-application', kind: 'DeadlineExpiredError', reason: 'deadline-expired' },
    });
    assert.throws(
      () => cli('prepare', '--reader', reader),
      (error) => {
        const output = String(error.stderr);
        assert.ok(output.includes('"phase":"recovery-application"'));
        assert.ok(output.includes('"reason":"deadline-expired"'));
        assert.ok(!output.includes('PRIVATE fixture detail'));
        return true;
      },
    );
    await put('site-check-fixture.json', { requestSha256: scope.requestSha256 });
    assert.equal(JSON.parse(cli('prepare', '--reader', reader)).scopePrepared, true);
  } else assert.equal((await run('prepare')).scopePrepared, true);
  assert.deepEqual(
    JSON.parse(await fs.readFile(path.join(directory, 'QUALIFICATION-SCOPE.private.json'), 'utf8')),
    scope,
  );
  // The prospective site adapter independently checks the live release and preserves the site veto.
  let verifiedSiteReady = false;
  let observedRelease = { ...release, publicationManifestDigest: 'sha256:' + '1'.repeat(64) };
  const full = (selectedAction = 'full-preflight', selectedDirectory = directory) =>
    readQualificationSiteAction({
      action: selectedAction,
      directory: selectedDirectory,
      deadline: { check: () => {} },
      site: {
        read: async (action) => {
          assert.equal(action, 'github-credential');
          return 'fixture';
        },
        inspectApprovedScope: async ({ scope: checked, action }) => {
          assert.equal(action, selectedAction);
          return { requestSha256: checked.requestSha256, activationReady: verifiedSiteReady };
        },
      },
      inspectRelease: async ({ applicationId, toolingId }) => {
        assert.equal(applicationId, '20');
        assert.equal(toolingId, undefined);
        return { protocol: 1, release: observedRelease };
      },
    });
  await assert.rejects(full(), /Release changed/);
  observedRelease = release;
  await assert.rejects(full(), /Protected installation checks did not pass/);
  verifiedSiteReady = true;
  const report = await full();
  assert.equal(report.releaseSources.tooling.publicationDigest, release.toolingPublicationDigest);
  assert.equal(report.installedManifestDigest, release.predecessorManifestDigest);
  const proposalDirectory = path.join(base, 'prospective');
  await fs.mkdir(proposalDirectory);
  for (const name of [packetName, 'CAPACITY-WAIT-APPROVAL.private.json'])
    await fs.copyFile(path.join(directory, name), path.join(proposalDirectory, name));
  assert.deepEqual(await full('proposed-preflight', proposalDirectory), report);
  await assert.rejects(full('full-preflight', proposalDirectory), { code: 'ENOENT' });
  await assert.rejects(run('prepare'), /already exists/);
  await assert.rejects(run('execute'), /Live application publication differs/);
  assert.deepEqual(await fs.readdir(path.join(directory, 'operator')), []);
  await fs.unlink(path.join(directory, packetName));
  await fs.unlink(path.join(directory, 'CAPACITY-WAIT-APPROVAL.private.json'));
  await assert.rejects(
    run('observe'),
    (e) => e.code === 'ENOENT' && path.basename(e.path) === 'OPERATOR-INTENT.private.json',
  );
});
