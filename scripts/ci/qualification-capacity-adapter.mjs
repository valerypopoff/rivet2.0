import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { regionalHeadroom } from '../../deploy/studio-server/scripts/lib/staging-regional-headroom.mjs';
import { spawnOwnedWindowsCommand, tryKill } from '../../deploy/studio-server/scripts/lib/owned-command-tree.mjs';

const unsettled = () =>
  Object.assign(new Error('Read-only operator helper settlement unconfirmed; activation prohibited'), {
    code: 'OPERATOR_READ_UNSETTLED',
  });

// The private Windows operator can run synchronous readers inside a kernel job.
// A detached POSIX group alone does not contain a reader after the operator dies.
// Other hosts must supply native cancellable reads until they have an equivalent owner.
export async function readOperatorChild({ entry, action, cwd, context, operationDirectory }) {
  context.check();
  assert.equal(process.platform, 'win32', 'The installed synchronous read helper requires a Windows job owner');
  assert.match(action, /^[a-z][a-z-]{0,63}$/);
  const grace = Math.min(2000, Math.floor(context.remaining() / 4));
  assert.ok(grace >= 1, 'No time remains for the operator helper to settle');
  const args = [fileURLToPath(entry), action];
  if (operationDirectory !== undefined) args.push(operationDirectory);
  const owner = spawnOwnedWindowsCommand(process.execPath, args, {
    cwd,
    stdio: ['pipe', 'pipe', 'ignore'],
    env: { ...process.env, RIVET_OPERATOR_READ_CHILD: '1' },
    stopOnInputClose: true,
    allowNaturalExit: true,
  });
  owner.stdin.on('error', () => {});
  const closed = new Promise((resolve) => {
    owner.once('error', () => resolve({ launchError: true }));
    owner.once('close', (code) => resolve({ code }));
  });
  let interrupt,
    stopping = false;
  const interrupted = new Promise((_, reject) => {
    interrupt = reject;
  });
  const stop = () => {
    stopping = true;
    interrupt(new Error('Read-only operator helper interrupted'));
  };
  const timer = setTimeout(stop, Math.max(1, Math.floor(context.remaining()) - grace));
  context.signal.addEventListener('abort', stop, { once: true });
  if (context.signal.aborted) stop();
  let bytes = 0;
  const chunks = [];
  owner.stdout.on('data', (chunk) => {
    if (stopping) return;
    bytes += chunk.length;
    if (bytes > 2 * 1024 * 1024) stop();
    else chunks.push(chunk);
  });
  try {
    const result = await Promise.race([closed, interrupted]);
    context.check();
    assert.ok(!result.launchError, 'Could not start the read-only operator helper');
    // The owner uses a nonzero exit for native job-query failures as well as
    // child failures. Only zero proves a clean job exit. Expected read errors
    // are returned separately in the private adapter's scrubbed JSON.
    if (result.code !== 0) throw unsettled();
    let value;
    try {
      value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      throw new Error('Invalid read-only operator helper response');
    }
    context.check();
    return value;
  } finally {
    clearTimeout(timer);
    context.signal.removeEventListener('abort', stop);
    if (stopping) {
      // EOF asks the still-live owner to terminate the job, prove active count
      // zero and exit 0. A forced owner kill releases the job handle, but cannot
      // be reported as a confirmation. The installed caller drains this raw
      // promise even if its surrounding read was already aborted.
      let settled = false,
        settleTimer;
      try {
        owner.stdin.end();
        const budget = Math.min(grace, Math.floor(context.remaining()));
        if (budget > 0) {
          const result = await Promise.race([
            closed,
            new Promise((resolve) => {
              settleTimer = setTimeout(() => resolve({}), budget);
            }),
          ]);
          settled = result.code === 0;
        }
      } finally {
        clearTimeout(settleTimer);
        if (!settled) {
          tryKill(owner);
          owner.stdout.destroy();
          owner.stdin.destroy();
          owner.unref();
          throw unsettled();
        }
      }
    }
  }
}

// Use the same placement calculation and input identity as the hosted workflow.
// Trust the installation to verify target UIDs, health and isolation afresh in
// inspectTargets and full preflight. Scope supplies the two release identities.
export function createInstalledCapacityAdapter({ scope: { sourceSha, applicationBuildRunId }, read }) {
  assert.match(sourceSha, /^[a-f0-9]{40}$/);
  assert.ok(Number.isSafeInteger(applicationBuildRunId) && applicationBuildRunId > 0, 'Invalid application build ID');
  let sampledDisks, firstDiskReport;
  return {
    inspectTargets: async (context) => {
      sampledDisks = firstDiskReport = undefined;
      const target = await read('targets', context);
      assert.ok(target === 'shared-region' || target === 'separate-region', 'Unverified capacity target');
      return target;
    },
    readCapacity: async (context, { final = false } = {}) => {
      const refreshDisks = !sampledDisks || final;
      const inputs = await read(refreshDisks ? 'regional-disk-inputs' : 'regional-inputs', context);
      context.check();
      assert.ok(inputs.settings.projectId && inputs.settings.region, 'Unknown staging target');
      assert.equal(inputs.production.projectId, inputs.settings.projectId, 'Regional projects differ');
      assert.equal(inputs.production.region, inputs.settings.region, 'Regional locations differ');
      const { settings, production, clusters, region, review } = inputs;
      const diskInputs = refreshDisks ? inputs.diskInputs : sampledDisks;
      const report = regionalHeadroom({
        settings,
        production,
        clusters,
        region,
        review,
        diskInputs,
        sourceSha,
        buildRunId: String(applicationBuildRunId),
      });
      if (firstDiskReport)
        assert.deepEqual(report.dataDisks, firstDiskReport, 'Staging disks changed during capacity wait');
      else firstDiskReport = report.dataDisks;
      if (refreshDisks) sampledDisks = structuredClone(diskInputs);
      return report;
    },
  };
}

// This trusted private receipt qualifies a specific adapter and installation. It
// never approves any operation, release, spending, or quota floor.
export function assertQualifiedCapacityInstallation(receipt, identity) {
  assert.match(identity, /^sha256:[a-f0-9]{64}$/);
  assert.equal(receipt?.version, 1, 'Missing installed capacity qualification');
  assert.equal(receipt.identity, identity, 'Capacity adapter or installation changed; qualify again');
  assert.match(receipt.qualifiedSourceSha, /^[a-f0-9]{40}$/);
  assert.match(receipt.qualifiedScopeSha256, /^[a-f0-9]{64}$/);
  assert.ok(Number.isSafeInteger(receipt.qualifiedBuildRunId) && receipt.qualifiedBuildRunId > 0);
  for (const key of [
    'closedAdmission',
    'quotaParity',
    'fullPreflightPassed',
    'settlementVerified',
    'pollCaseTestsPassed',
  ])
    assert.equal(receipt[key], true, 'Incomplete installed capacity qualification: ' + key);
}
