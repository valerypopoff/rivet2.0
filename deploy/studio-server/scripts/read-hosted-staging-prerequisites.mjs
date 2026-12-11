import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createDeadline } from '../../../scripts/ci/qualification-capacity-wait.mjs';
import { inspectHostedStagingTargets, verifyHostedRetainedReuse } from './lib/hosted-staging-setup.mjs';
import { privateCloudEvidence } from './lib/private-cloud-evidence.mjs';
import { preparationFailure } from './prepare-hosted-release.mjs';

/** Diagnostic only: no package, admission, setup, actor or application write. */
export async function readHostedStagingPrerequisites({
  environment = process.env,
  run = (bin, args, env, timeout) =>
    execFileSync(bin, args, {
      env,
      timeout,
      encoding: 'utf8',
      stdio: 'pipe',
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
    }).trim(),
  cloudEvidence = privateCloudEvidence,
} = {}) {
  const deadline = createDeadline({ durationMs: 90000, label: 'Hosted staging diagnostic' });
  const work = deadline.within(85000, 'Hosted staging diagnostic reads');
  const phase = { name: 'configuration' };
  try {
    assert.equal(environment.GITHUB_REF, 'refs/heads/main');
    assert.equal(environment.RIVET_QUALIFICATION_DEPLOY_PRODUCTION, 'false');
    for (const key of ['GITHUB_RUN_ID', 'GITHUB_RUN_ATTEMPT']) assert.match(environment[key] ?? '', /^[1-9][0-9]*$/);
    assert.match(environment.GITHUB_SHA ?? '', /^[a-f0-9]{40}$/);
    const configurationText = environment.RIVET_DEPLOYMENT_CONFIGURATION;
    delete environment.RIVET_DEPLOYMENT_CONFIGURATION;
    const configuration = JSON.parse(configurationText);
    assert.equal(configuration.protocol, 1);
    for (const target of [configuration.production, configuration.staging])
      for (const key of ['projectId', 'clusterName', 'region']) assert.match(target[key], /^[a-z][a-z0-9-]+$/);
    phase.directory = await fs.mkdtemp(path.join(environment.RUNNER_TEMP, 'rivet-staging-readonly-'));
    const kubeconfig = path.join(phase.directory, 'kubeconfig');
    const env = { ...environment, KUBECONFIG: kubeconfig, USE_GKE_GCLOUD_AUTH_PLUGIN: 'True' };
    const command = (bin, args, _env, timeout = Infinity) => {
      work.check();
      assert.ok(
        (bin === 'gcloud' && args.slice(0, 3).join(' ') === 'container clusters get-credentials') ||
          (bin === 'kubectl' && (args.includes('get') || (args.includes('config') && args.includes('view')))),
        'Read-only staging diagnostic command required',
      );
      const value = run(bin, args, env, Math.max(1, Math.floor(Math.min(timeout, work.remaining()))));
      work.check();
      return value;
    };
    phase.name = 'credentials';
    for (const target of [configuration.production, configuration.staging])
      command('gcloud', [
        'container',
        'clusters',
        'get-credentials',
        target.clusterName,
        '--project',
        target.projectId,
        '--region',
        target.region,
        ...(target.dnsEndpoint ? ['--dns-endpoint'] : []),
      ]);
    const { settings, read } = inspectHostedStagingTargets({
      production: configuration.production,
      staging: configuration.staging,
      kubeconfig,
      run: command,
      phase,
    });
    // Keep arbitrary errors private, and only after both live identities pass.
    phase.authenticated = true;
    phase.operationId = `read-only-${environment.GITHUB_RUN_ID}-${environment.GITHUB_RUN_ATTEMPT}`;
    phase.cloud = cloudEvidence({
      bucket: configuration.evidenceBucket,
      prefix: 'qualification',
      requestTimeoutMs: 15000,
      remainingMs: () => Math.max(0, Math.floor(deadline.remaining())),
      signal: deadline.signal,
    });
    phase.name = 'retained-reuse-contract';
    await verifyHostedRetainedReuse(settings, read);
    work.check();
    return {
      readOnly: true,
      retainedReusePassed: true,
      sourceSha: environment.GITHUB_SHA,
      qualificationPassed: false,
      deploymentStarted: false,
    };
  } catch (error) {
    throw await preparationFailure(error, phase);
  } finally {
    work.dispose();
    deadline.dispose();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  readHostedStagingPrerequisites()
    .then((result) => console.log(JSON.stringify(result)))
    .catch((error) => {
      console.error(error.name === 'HostedPreparationError' ? error.message : 'Read-only staging diagnostic failed.');
      process.exitCode = 1;
    });
}
