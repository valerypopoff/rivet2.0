import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { inspectQualificationRelease } from './prepare-qualification-packet.mjs';
import { inheritedOperatorReadDeadline } from './qualification-capacity-adapter.mjs';
import { safeReadFailure } from './qualification-read-failure.mjs';
import { assertPreparedRelease } from './qualification-packet-binding.mjs';
import { inspectStagingRecovery } from '../../deploy/studio-server/scripts/inspect-retained-staging-quarantine.mjs';

const siteActions = [
  'github-credential',
  'installation-identity',
  'targets',
  'regional-inputs',
  'regional-disk-inputs',
];

// A private installation supplies site-specific read functions, never a release identity or permission to dispatch.
export async function readQualificationSiteAction({
  action,
  directory,
  site,
  deadline,
  inspectRelease = inspectQualificationRelease,
}) {
  assert.ok(
    path.isAbsolute(directory) && (await fs.realpath(directory)) === directory,
    'Expected the real operation directory',
  );
  if (action === 'recovery-observation') {
    const inputs = await site.read('staging-recovery-inputs', { directory, deadline });
    deadline.check();
    return inspectStagingRecovery(inputs);
  }
  if (siteActions.includes(action)) return site.read(action, { directory, deadline });
  assert.ok(['prepare-context', 'proposed-preflight', 'full-preflight'].includes(action), 'Unknown installation read');
  const full = action !== 'prepare-context';
  const scopeFile = path.join(
    directory,
    action === 'full-preflight' ? 'QUALIFICATION-SCOPE.private.json' : 'CAPACITY-WAIT-APPROVAL.private.json',
  );
  const stat = await fs.lstat(scopeFile);
  assert.ok(stat.isFile() && stat.size <= 256 * 1024, 'Invalid private operation scope');
  const scope = JSON.parse(await fs.readFile(scopeFile, { encoding: 'utf8', signal: deadline.signal }));
  const packet = await assertPreparedRelease(directory, scope);
  let observed;
  if (full) {
    const token = await site.read('github-credential', { directory, deadline });
    assert.ok(typeof token === 'string' && token.length, 'Missing installation credential');
    const fresh = await inspectRelease({
      token,
      installation: site.installation,
      applicationId: String(scope.applicationBuildRunId),
      toolingId: scope.applicationBuildRunId !== scope.toolingRunId ? String(scope.toolingRunId) : undefined,
      deadline,
    });
    // Includes independently fetched archive IDs/digests, tool versions and live installed predecessor.
    assert.deepEqual(fresh, packet, 'Release changed since packet preparation');
    observed = fresh.release;
  }
  // Site-owned verification must use current site state and independent past-attempt evidence.
  // A new packet says nothing about whether an earlier staging actor stopped or its lock is reusable.
  const checked = await site.inspectApprovedScope({ action, scope, directory, deadline });
  assert.equal(checked?.requestSha256, scope.requestSha256, 'Installation checked another operation scope');
  assert.equal(checked?.activationReady, true, 'Protected installation checks did not pass');
  deadline.check();
  if (!full) return { requestSha256: checked.requestSha256 };
  return {
    requestSha256: checked.requestSha256,
    activationReady: true,
    sourceSha: observed.sourceSha,
    applicationBuildRunId: observed.applicationBuildRunId,
    toolingRunId: observed.toolingRunId,
    installedManifestDigest: observed.predecessorManifestDigest,
    publicationManifestDigest: observed.publicationManifestDigest,
    releaseSources: {
      dispatchSha: observed.sourceSha,
      application: {
        sourceSha: observed.applicationSourceSha,
        runId: String(observed.applicationBuildRunId),
        runAttempt: observed.applicationBuildRunAttempt,
      },
      tooling: {
        sourceSha: observed.sourceSha,
        runId: String(observed.toolingRunId),
        runAttempt: observed.toolingRunAttempt,
        applicationInputsDigest: observed.applicationInputsDigest,
        publicationDigest: observed.toolingPublicationDigest,
      },
    },
  };
}

// Call only from the installed read-only entry, under the existing Windows process-tree owner.
export async function serveQualificationSiteReader(site) {
  assert.ok(process.env.RIVET_OPERATOR_READ_CHILD === '1' && !process.stdout.isTTY, 'Expected the owned read helper');
  const [action, directory, ...extra] = process.argv.slice(2);
  assert.equal(extra.length, 0);
  let deadline;
  try {
    deadline = inheritedOperatorReadDeadline({ action });
    deadline.check();
    const value = await readQualificationSiteAction({ action, directory, site, deadline });
    deadline.check();
    process.stdout.write(JSON.stringify({ ok: true, value }));
  } catch (error) {
    // Site errors can contain private signed URLs, Helm configuration and credentials.
    process.stdout.write(JSON.stringify({ ok: false, failure: safeReadFailure(error, action) }));
    // Clean exit proves the owned reader settled. Its negative reply still blocks activation.
  } finally {
    deadline?.dispose();
  }
}
