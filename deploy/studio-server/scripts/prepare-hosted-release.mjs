import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { parseAllDocuments } from 'yaml';
import { packageReusableStaging, assertStagingJanitorAccount } from './package-reusable-staging.mjs';
import { privateCloudEvidence } from './lib/private-cloud-evidence.mjs';
import { RetainedStagingApplication } from './lib/retained-staging-application.mjs';
import { assertActionsQualificationWindow } from './lib/runtime-qualification-execution.mjs';
import { waitForStagingJanitor, observeStagingJanitor } from './lib/staging-janitor-health.mjs';
import { stagingOwner, stagingSettingsShape } from './lib/reusable-staging-state.mjs';
import { assertStagingSetupAccess } from './lib/staging-coordinator-access.mjs';
import {
  setupKubernetes,
  assertClosedSetupInventory,
  saveStagingSetup,
  closeStagingSetup,
  assertSetupJanitorUpdate,
} from './lib/hosted-staging-setup.mjs';
import { deploymentFailureDetails } from './lib/deployment-diagnostics.mjs';
import { sizingInput } from './lib/resource-sizing.mjs';
import { qualificationOnlyInput } from './lib/release-execution-mode.mjs';
import { assertStagingTarget } from './lib/staging-target-identity.mjs';
import { verifyStagingIsolation } from './lib/staging-isolation-policy.mjs';
import { regionalHeadroom, RegionalHeadroomError } from './lib/staging-regional-headroom.mjs';
import { readInstalledRecovery, readStagingDiskInputs, retainedDiskFields } from './lib/staging-disk-observation.mjs';
import { resolveHelmBinOrThrow } from './lib/k8s-tools.mjs';
import { executionPoolCapacityProfile } from './lib/runtime-qualification-installation.mjs';
import { assertDurableObserverPolicy } from './lib/deployment-observer.mjs';
import { executionProfile, assertExecutionProfile } from './lib/execution-profile.mjs';
import { validateRecordingTransitionConfiguration } from './lib/recording-transition-command.mjs';
import { autoscalerPolicy } from './lib/execution-autoscaler.mjs';
import {
  assertQualificationImageReferences,
  assertToolingRun,
  toolingPublicationIdentity,
  applicationInputDigest,
} from './lib/release-tooling.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const runCommand = (bin, args, env = process.env, timeoutMs = 600000) =>
  execFileSync(bin, args, {
    encoding: 'utf8',
    stdio: 'pipe',
    windowsHide: true,
    timeout: timeoutMs,
    maxBuffer: 4 * 1024 * 1024, // Match the existing Kubernetes inventory transport bound.
    env,
  }).trim();
function assertVariables(variables) {
  for (const value of Object.values(variables))
    assert.ok(typeof value === 'string' && value && !/[\r\n\0]/.test(value));
}
function assertClusterIdentity(identity) {
  for (const name of ['projectId', 'clusterName', 'region']) assert.match(identity[name], /^[a-z][a-z0-9-]+$/);
}

function failureCode(error) {
  if (error instanceof RegionalHeadroomError) return error.code;
  if (
    String(error.stdout ?? '').trim() === 'no' ||
    /forbidden|permission.?denied|denied read/i.test(String(error.stderr ?? error.message))
  )
    return 'permission_denied';
  if (error.code === 'ENOENT') return 'command_unavailable';
  if (error.code === 'ETIMEDOUT') return 'command_timeout';
  return 'setup_failed';
}

export async function prepareHostedRelease(mode, options = {}) {
  const phase = { name: 'configuration' };
  try {
    return await prepareHostedReleaseWork(mode, { ...options, phase });
  } catch (error) {
    if (phase.receipt) {
      phase.receipt.writerClosed = true;
      try {
        await saveStagingSetup(phase.directory, phase.receipt, phase.authenticated ? phase.cloud : undefined);
      } catch (failure) {
        error = new AggregateError([error, failure], 'Setup and writer receipt persistence failed', { cause: error });
      }
    }
    throw await preparationFailure(error, phase);
  }
}

async function preparationFailure(error, phase) {
  const failures = [error];
  const primary = error instanceof AggregateError ? error.cause ?? error.errors[0] : error;
  const detail = { phase: phase.name, code: failureCode(primary), ...deploymentFailureDetails(error) };
  const filename = phase.name === 'setup-closure' ? 'setup-closure-failure.json' : 'preparation-failure.json';
  if (phase.directory) {
    try {
      await fs.writeFile(path.join(phase.directory, filename), JSON.stringify(detail), { mode: 0o600 });
    } catch (failure) {
      failures.push(failure);
    }
  }
  if (phase.authenticated && phase.cloud) {
    try {
      await phase.cloud.put(`setup/${phase.operationId}/${filename}`, Buffer.from(JSON.stringify(detail)));
    } catch (failure) {
      failures.push(failure);
    }
  }
  const wrapped = new Error(
    primary instanceof RegionalHeadroomError
      ? `Initial staging provisioning has insufficient regional quota: ${primary.message}.`
      : `Hosted release preparation failed at ${phase.name} (${detail.code}); inspect private setup evidence.`,
    { cause: failures.length === 1 ? error : new AggregateError(failures, 'Setup and diagnostic persistence failed') },
  );
  // Only this fixed message is public. Native command errors remain in the private cause/receipt.
  wrapped.name = 'HostedPreparationError';
  return wrapped;
}

async function prepareHostedReleaseWork(
  mode,
  {
    environment = process.env,
    run = runCommand,
    monotonicNow = () => performance.now(),
    cloudEvidence = privateCloudEvidence,
    publicationFile = path.join(root, 'artifacts/qualification-image-publication/publication.json'),
    phase,
  } = {},
) {
  assert.equal(environment.GITHUB_REF, 'refs/heads/main');
  assert.ok(['staging', 'production'].includes(mode));
  assert.ok(!qualificationOnlyInput(environment) || mode === 'staging', 'Qualification-only cannot prepare production');
  const sizing = sizingInput(environment);
  assert.ok(!sizing || mode === 'staging', 'Sizing cannot prepare production access');
  assert.match(environment.GITHUB_RUN_ID ?? '', /^[1-9][0-9]*$/);
  assert.match(environment.GITHUB_RUN_ATTEMPT ?? '', /^[1-9][0-9]*$/);
  if (mode === 'staging') assertActionsQualificationWindow(Number(environment.RIVET_QUALIFICATION_MAX_SECONDS));
  const rawConfiguration = environment.RIVET_DEPLOYMENT_CONFIGURATION;
  delete environment.RIVET_DEPLOYMENT_CONFIGURATION;
  const directory = path.join(environment.RUNNER_TEMP, `rivet-${mode}`);
  await fs.mkdir(directory, { mode: 0o700 });
  phase.directory = directory;
  assert.ok(rawConfiguration, 'Protected deployment configuration secret is missing');
  const configuration = JSON.parse(rawConfiguration);
  assert.equal(configuration.protocol, 1);
  const variables = {};
  const kubeconfig = path.join(directory, 'kubeconfig');
  const credentialEnvironment = { ...environment, KUBECONFIG: kubeconfig, USE_GKE_GCLOUD_AUTH_PLUGIN: 'True' };
  const credentials = (identity) => {
    run(
      'gcloud',
      [
        'container',
        'clusters',
        'get-credentials',
        identity.clusterName,
        '--project',
        identity.projectId,
        '--region',
        identity.region,
        ...(identity.dnsEndpoint ? ['--dns-endpoint'] : []),
      ],
      credentialEnvironment,
    );
  };
  const p = configuration.production;
  assertClusterIdentity(p);
  if (p.executionProfile)
    variables.RIVET_QUALIFICATION_PRODUCTION_EXECUTION_PROFILE = JSON.stringify(executionProfile(p.executionProfile));
  if (p.proxyMinimum !== undefined) {
    assert.ok([1, 2].includes(p.proxyMinimum), 'Reviewed proxy minimum must be one or two');
    variables.RIVET_QUALIFICATION_PRODUCTION_PROXY_MINIMUM = String(p.proxyMinimum);
  }
  if (p.executionPoolCapacity) {
    variables.RIVET_QUALIFICATION_PRODUCTION_EXECUTION_POOL_CAPACITY = JSON.stringify(
      executionPoolCapacityProfile(p.executionPoolCapacity),
    );
  }
  for (const [key, value] of Object.entries({
    CONTEXT: p.context,
    NAMESPACE: p.namespace,
    RELEASE: p.release,
    NAMESPACE_UID: p.namespaceUid,
  }))
    variables[`RIVET_QUALIFICATION_PRODUCTION_${key}`] = value;
  variables.KUBECONFIG = kubeconfig;
  variables.RIVET_QUALIFICATION_PRODUCTION_KUBECONFIG = kubeconfig;
  assertVariables(variables);
  if (mode === 'staging') {
    phase.name = 'package';
    assert.match(environment.GITHUB_SHA ?? '', /^[a-f0-9]{40}$/);
    const s = configuration.staging;
    assertClusterIdentity(s);
    if (p.executionPoolCapacity) {
      const capacity = executionPoolCapacityProfile(p.executionPoolCapacity);
      assert.equal(
        autoscalerPolicy(s.policy).maxSurgeReplicas,
        capacity.maxSurgeReplicas,
        'Staging policy must match the reviewed temporary execution capacity',
      );
      assert.ok(
        !sizing && !s.developerOverlapProfile,
        'Surge capacity cannot be combined with sizing or control-plane adoption',
      );
    }
    assert.match(p.valuesDigest, /^sha256:[a-f0-9]{64}$/);
    variables.RIVET_QUALIFICATION_PRODUCTION_VALUES_SHA256 = p.valuesDigest;
    const publication = JSON.parse(await fs.readFile(publicationFile, 'utf8'));
    assert.equal(publication.sourceSha, environment.GITHUB_SHA);
    if (environment.TOOLING_RUN_ID) {
      const packet = path.join(root, 'artifacts/automated-runtime-qualification');
      const tooling = assertToolingRun(JSON.parse(await fs.readFile(path.join(packet, 'tooling-run.json'), 'utf8')), {
        repository: environment.GITHUB_REPOSITORY,
        sourceSha: environment.GITHUB_SHA,
        runId: environment.TOOLING_RUN_ID,
      });
      const proof = JSON.parse(await fs.readFile(path.join(packet, 'application-inputs.json'), 'utf8'));
      assert.equal(proof.toolingSha, environment.GITHUB_SHA);
      assert.equal(applicationInputDigest(root, environment.GITHUB_SHA), proof.applicationInputsDigest);
      toolingPublicationIdentity(publication, tooling, proof.applicationInputsDigest);
    }
    assertQualificationImageReferences(publication, environment.GITHUB_REPOSITORY);
    const desired = { ...s, actorImage: publication.actor.image, objectStorageImage: publication.minio.image };
    if (sizing) {
      desired.sizingRequests = sizing;
      delete desired.requestContinuityProfile;
      delete desired.developerOverlapProfile;
    }
    const initial = stagingSettingsShape(desired);
    assertStagingJanitorAccount(initial, configuration.janitorServiceAccount);
    // Reads only until both live identities have been checked. In particular,
    // no evidence lock, failure upload or janitor write can precede this gate.
    phase.name = 'credentials';
    phase.authenticated = true;
    credentials(p);
    credentials(s);
    phase.name = 'production-identity';
    const productionRead = setupKubernetes(p, kubeconfig, run);
    const productionSystem = productionRead('namespace', 'kube-system', null);
    const productionNamespace = productionRead('namespace', p.namespace, null);
    assert.ok(productionSystem?.metadata.uid && !productionSystem.metadata.deletionTimestamp);
    assert.equal(productionNamespace?.metadata.uid, p.namespaceUid, 'Production namespace changed before preparation');
    assert.ok(!productionNamespace.metadata.deletionTimestamp);
    const productionServer = run('kubectl', [
      '--kubeconfig',
      kubeconfig,
      '--context',
      p.context,
      'config',
      'view',
      '--minify',
      '-o',
      'jsonpath={.clusters[0].cluster.server}',
    ]).trim();
    const productionExclusion = {
      projectId: p.projectId,
      region: p.region,
      clusterName: p.clusterName,
      clusterUid: productionSystem.metadata.uid,
      clusterServer: productionServer,
      namespace: p.namespace,
      namespaceUid: productionNamespace.metadata.uid,
    };
    if (s.productionExclusion)
      assert.deepEqual(s.productionExclusion, productionExclusion, 'Stored production exclusion changed');
    const settings = { ...initial, productionExclusion };
    assertStagingTarget(settings);
    phase.name = 'cluster-identity';
    const read = setupKubernetes(s, kubeconfig, run);
    const system = read('namespace', 'kube-system', null);
    assert.equal(system?.metadata?.uid, s.clusterUid, 'Staging context points to another cluster');
    assert.ok(!system.metadata.deletionTimestamp, 'Staging cluster identity is terminating');
    if (settings.retainedApplication) {
      phase.name = 'retained-reuse-contract';
      const deadline = monotonicNow() + 60000;
      const application = new RetainedStagingApplication({
        settings,
        operation: { retainedApplication: settings.retainedApplication },
        api: {
          json: async (method, resource) => {
            assert.equal(method, 'GET');
            const match = resource.match(/^\/api\/v1\/namespaces\/([^/]+)\/configmaps\/([^/]+)$/);
            assert.ok(match, 'Reuse admission only reads existing control records');
            assert.equal(match[1], settings.controlNamespace);
            const remaining = Math.min(15000, Math.floor(deadline - monotonicNow()));
            assert.ok(remaining > 0, 'Retained reuse admission deadline expired');
            return read('configmap', match[2], match[1], undefined, remaining);
          },
        },
      });
      await application.verifyReuseContract();
    }
    await verifyStagingIsolation(settings, async (resource) => {
      const parts = resource.split('/');
      return read(`${parts.at(-2)}.admissionregistration.k8s.io`, parts.at(-1), null);
    });
    if (s.projectId === p.projectId && s.region === p.region) {
      phase.name = 'regional-headroom';
      const until = monotonicNow() + 60_000;
      const remaining = () => {
        const ms = Math.min(15_000, Math.floor(until - monotonicNow()));
        if (ms <= 0) throw Object.assign(new Error('Regional staging observation expired'), { code: 'ETIMEDOUT' });
        return ms;
      };
      const describe = (args) =>
        JSON.parse(
          run(
            'gcloud',
            [...args, '--project', s.projectId, '--format=json', '--quiet'],
            credentialEnvironment,
            remaining(),
          ),
        );
      const cluster = (target) =>
        describe(['container', 'clusters', 'describe', target.clusterName, '--region', target.region]);
      const clusters = { staging: cluster(s), production: cluster(p) };

      const review = environment.RIVET_QUALIFICATION_REGION_REVIEW
        ? JSON.parse(environment.RIVET_QUALIFICATION_REGION_REVIEW)
        : undefined;
      phase.name = 'staging-disk-observation';
      const diskInputs = await readStagingDiskInputs({
        settings,
        review,
        readRecovery: () =>
          readInstalledRecovery(p, (args) =>
            run(resolveHelmBinOrThrow(root, { env: environment }), args, credentialEnvironment, remaining()),
          ),
        read: (type, name, namespace) => read(type, name, namespace, undefined, remaining()),
        readDisk: (zone, name) =>
          JSON.parse(
            run(
              'gcloud',
              [
                'compute',
                'disks',
                'describe',
                name,
                '--zone',
                zone,
                '--project',
                s.projectId,
                `--format=json(${retainedDiskFields})`,
                '--quiet',
              ],
              credentialEnvironment,
              remaining(),
            ),
          ),
      });
      phase.name = 'regional-headroom';
      const region = describe(['compute', 'regions', 'describe', s.region]);
      const receipt = regionalHeadroom({
        settings,
        production: p,
        clusters,
        region,
        review,
        diskInputs,
        sourceSha: environment.GITHUB_SHA,
        buildRunId: environment.BUILD_RUN_ID,
      });
      remaining(); // A completed command can still return after the shared sample deadline.
      const receiptFile = path.join(directory, 'regional-headroom.json');
      variables.RIVET_QUALIFICATION_STAGING_HEADROOM_FILE = receiptFile;
      await fs.writeFile(receiptFile, JSON.stringify(receipt), {
        mode: 0o600,
        flag: 'wx',
      });
      if (receipt.initialProvisioning.quotas.some((entry) => entry.shortfall))
        throw new RegionalHeadroomError(receipt.initialProvisioning.quotas);
    }
    phase.name = 'package';
    const cloud = cloudEvidence({ bucket: configuration.evidenceBucket, prefix: 'qualification' });
    phase.cloud = cloud;
    const operationId = `rivet-q-${environment.GITHUB_RUN_ID}-${environment.GITHUB_RUN_ATTEMPT}`;
    phase.operationId = operationId;
    const owner = Buffer.from(
      JSON.stringify({
        operationId,
        sourceSha: environment.GITHUB_SHA,
      }),
    );
    const output = path.join(directory, 'package');
    const packaged = await packageReusableStaging({
      settings,
      output,
      janitorImage: publication.janitor.image,
      evidenceBucket: configuration.evidenceBucket,
      googleServiceAccount: configuration.janitorServiceAccount,
    });
    // Initial SA/RBAC/health installation is administrator-owned. CI can update
    // code and the janitor workload, but cannot install or expand those grants.
    const objects = parseAllDocuments(await fs.readFile(path.join(output, 'janitor.yaml'), 'utf8')).map((d) => {
      assert.equal(d.errors.length, 0);
      return d.toJS();
    });
    const code = objects.find((o) => o.kind === 'ConfigMap' && o.immutable === true);
    const workload = objects.find((o) => o.kind === 'Deployment');
    assert.ok(code && workload, 'Cleanup worker package is incomplete');
    const codeFile = path.join(directory, 'janitor-code.json');
    const workloadFile = path.join(directory, 'janitor-deployment.json');
    await fs.writeFile(codeFile, JSON.stringify(code), { flag: 'wx', mode: 0o600 });
    await fs.writeFile(workloadFile, JSON.stringify(workload), { flag: 'wx', mode: 0o600 });
    Object.assign(variables, {
      RIVET_QUALIFICATION_EVIDENCE_BUCKET: configuration.evidenceBucket,
      RIVET_QUALIFICATION_DRIVER_DIRECTORY: path.join(output, 'driver'),
      RIVET_QUALIFICATION_DRIVER_SHA256: packaged.driverDigest,
      RIVET_QUALIFICATION_STAGING_KUBECONFIG: kubeconfig,
      RIVET_QUALIFICATION_PRIVATE_STORE: path.join(directory, 'inventory'),
      RIVET_QUALIFICATION_CLUSTER_UID: s.clusterUid,
      RIVET_QUALIFICATION_CLUSTER_SERVER: s.clusterServer,
      RIVET_QUALIFICATION_GATEWAY_UID: s.gatewayUid,
      RIVET_QUALIFICATION_PROJECT_ID: s.projectId,
      RIVET_QUALIFICATION_PROJECT_NUMBER: s.projectNumber,
    });
    assertVariables(variables);
    phase.name = 'permissions';
    assertStagingSetupAccess(s, kubeconfig, run);
    // Reject a known unresolved operation without taking a new lock. Repeat
    // under the lock below to cover concurrent admission between these reads.
    phase.name = 'registry';
    assertClosedSetupInventory(read('configmaps', undefined, s.controlNamespace, stagingOwner));
    phase.name = 'baseline-health';
    const deployment = read('deployments', 'rivet-qualification-janitor');
    assert.ok(deployment?.metadata.uid && !deployment.metadata.deletionTimestamp, 'Cleanup worker identity is missing');
    const baselineDigest = JSON.parse(
      read('configmaps', 'rivet-qualification-janitor-health')?.data?.health ?? '{}',
    ).driverDigest;
    assert.match(baselineDigest ?? '', /^[a-f0-9]{64}$/, 'Existing cleanup worker driver is missing');
    assert.ok(await observeStagingJanitor(read, s, baselineDigest), 'Existing cleanup worker is not freshly healthy');
    const receipt = (phase.receipt = {
      protocol: 1,
      operationId,
      sourceSha: environment.GITHUB_SHA,
      bucket: configuration.evidenceBucket,
      settings,
      deploymentUid: deployment.metadata.uid,
      baselineSpec: deployment.spec,
      baselineDriverDigest: baselineDigest,
      driverDigest: packaged.driverDigest,
      janitorImage: publication.janitor.image,
      codeName: code.metadata.name,
      updateIssued: false,
      writerClosed: false,
    });
    phase.name = 'lock';
    await saveStagingSetup(directory, receipt);
    const generation = await cloud.acquire(owner);
    receipt.generation = generation;
    await saveStagingSetup(directory, receipt, cloud);
    variables.RIVET_QUALIFICATION_LOCK_GENERATION = generation;
    phase.name = 'registry';
    assertClosedSetupInventory(read('configmaps', undefined, s.controlNamespace, stagingOwner));
    phase.name = 'private-evidence';
    await cloudEvidence({
      bucket: configuration.evidenceBucket,
      prefix: `qualification/packages/rivet-q-${environment.GITHUB_RUN_ID}-${environment.GITHUB_RUN_ATTEMPT}`,
    }).saveDirectory(output);
    phase.name = 'janitor-code';
    let installedCode = read('configmaps', receipt.codeName);
    if (!installedCode) {
      // Client-side apply copies the entire program into an annotation, which
      // has a much smaller size limit than ConfigMap data.
      run('kubectl', [
        '--kubeconfig',
        kubeconfig,
        '--context',
        s.context,
        'create',
        '--namespace',
        s.controlNamespace,
        '-f',
        codeFile,
      ]);
      installedCode = read('configmaps', receipt.codeName);
    }
    assert.ok(
      installedCode?.immutable === true &&
        !installedCode.metadata.deletionTimestamp &&
        !Object.keys(installedCode.binaryData ?? {}).length &&
        isDeepStrictEqual(installedCode.data, code.data),
      'Cleanup worker code ConfigMap differs from the packaged content',
    );
    phase.name = 'janitor-update';
    receipt.updateIssued = true;
    await saveStagingSetup(directory, receipt, cloud);
    run('kubectl', ['--kubeconfig', kubeconfig, '--context', s.context, 'apply', '-f', workloadFile]);
    const applied = read('deployments', 'rivet-qualification-janitor');
    assertSetupJanitorUpdate(applied, receipt);
    receipt.appliedSpec = applied.spec;
    receipt.updateAcknowledged = true;
    await saveStagingSetup(directory, receipt, cloud);
    phase.name = 'janitor-rollout';
    run('kubectl', [
      '--kubeconfig',
      kubeconfig,
      '--context',
      s.context,
      'rollout',
      'status',
      'deployment/rivet-qualification-janitor',
      '-n',
      s.controlNamespace,
      '--timeout=10m',
    ]);
    phase.name = 'janitor-health';
    await waitForStagingJanitor(
      (resource, name, ms) => read(resource, name, s.controlNamespace, undefined, ms),
      s,
      packaged.driverDigest,
    );
  } else {
    phase.name = 'production-installation';
    assert.match(configuration.installationUri, /^gs:\/\/[a-z0-9.-]+\/[a-zA-Z0-9/_-]+\.json#[1-9][0-9]*$/);
    phase.cloud = cloudEvidence({ bucket: configuration.evidenceBucket, prefix: 'production' });
    phase.operationId = `${environment.GITHUB_RUN_ID}-${environment.GITHUB_RUN_ATTEMPT}`;
    // Google authentication precedes preparation; a Kubernetes access failure
    // must retain private diagnostics after this runner is discarded too.
    phase.authenticated = true;
    credentials(p);
    const file = path.join(directory, 'installation.json');
    run('gcloud', ['storage', 'cp', configuration.installationUri, file]);
    await fs.chmod(file, 0o600);
    const installation = JSON.parse(await fs.readFile(file, 'utf8'));
    assertDurableObserverPolicy(installation.policy);
    if (installation.recordingTransition !== undefined) {
      const transition = validateRecordingTransitionConfiguration(
        { ...installation.recordingTransition, installationReference: configuration.installationUri },
        { context: p.context, namespace: p.namespace, release: p.release, namespaceUid: p.namespaceUid },
      );
      if (transition.proxy?.source) {
        const executable = path.join(
          directory,
          process.platform === 'win32' ? 'cloud-sql-proxy.exe' : 'cloud-sql-proxy',
        );
        run('gcloud', ['storage', 'cp', transition.proxy.source, executable]);
        const stat = await fs.lstat(executable);
        assert.ok(stat.isFile() && stat.size <= 256 * 1024 * 1024, 'Recording proxy artifact is invalid');
        assert.equal(
          `sha256:${createHash('sha256')
            .update(await fs.readFile(executable))
            .digest('hex')}`,
          transition.proxy.sha256,
          'Recording proxy artifact checksum differs',
        );
        await fs.chmod(executable, 0o700);
        transition.proxy.executable = executable;
      }
      const transitionFile = path.join(directory, 'recording-transition.json');
      const bytes = JSON.stringify(transition);
      await fs.writeFile(transitionFile, bytes, { flag: 'wx', mode: 0o600 });
      if (process.platform === 'win32') {
        const sid = run('whoami', ['/user', '/fo', 'csv', '/nh']).match(/S-1-5-[0-9-]+/)?.[0];
        if (!sid) throw Error('Cannot establish the private recording configuration owner.');
        run('icacls', [transitionFile, '/inheritance:r', '/grant:r', `*${sid}:F`, '*S-1-5-18:F', '*S-1-5-32-544:F']);
      }
      variables.RIVET_RECORDING_TRANSITION_CONFIGURATION = transitionFile;
      variables.RIVET_RECORDING_TRANSITION_CONFIGURATION_SHA256 = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
    }
    const values = path.join(directory, 'values.json'),
      policy = path.join(directory, 'policy.json');
    const valuesBytes = Buffer.from(installation.valuesBase64, 'base64');
    if (p.proxyMinimum !== undefined || p.executionPoolCapacity || p.executionProfile) {
      assert.equal(
        `sha256:${createHash('sha256').update(valuesBytes).digest('hex')}`,
        p.valuesDigest,
        'Prepared installation values differ from the staging configuration',
      );
      const target = JSON.parse(valuesBytes);
      if (p.executionProfile) {
        const profile = executionProfile(p.executionProfile);
        assertExecutionProfile(target, profile);
        assert.equal(target.autoscaling?.execution?.minReplicas, profile.minReplicas);
        assert.ok(target.replicaCount?.execution >= profile.minReplicas);
        assert.notEqual(target.ha?.stagingSingleExecution, true);
      }
      if (p.proxyMinimum !== undefined) {
        assert.equal(target.replicaCount?.proxy, p.proxyMinimum);
        assert.equal(target.autoscaling?.proxy?.minReplicas, p.proxyMinimum);
        assert.equal(target.availability?.topologySpread?.minDomains, p.proxyMinimum);
      }
      if (p.executionPoolCapacity) {
        const capacity = executionPoolCapacityProfile(p.executionPoolCapacity);
        assert.equal(target.ha?.executionPools?.enabled, true);
        assert.equal(target.ha.executionPools.maxSurgeReplicas, capacity.maxSurgeReplicas);
        assert.equal(target.postgres?.maxConnections, capacity.maxConnections);
      }
    }
    await fs.writeFile(values, valuesBytes, { flag: 'wx', mode: 0o600 });
    for (const name of ['backup', 'acceptance']) {
      const script = path.join(directory, `${name}.mjs`);
      await fs.writeFile(script, Buffer.from(installation.adapters[name], 'base64'), { flag: 'wx', mode: 0o600 });
      installation.policy[name].script = `${name}.mjs`;
    }
    await fs.writeFile(policy, JSON.stringify(installation.policy), { flag: 'wx', mode: 0o600 });
    Object.assign(variables, {
      RIVET_QUALIFICATION_PRODUCTION_VALUES_FILE: values,
      RIVET_QUALIFICATION_PRODUCTION_POLICY_FILE: policy,
      RIVET_PRODUCTION_PRIVATE_STORE: path.join(directory, 'inventory'),
      RIVET_PRODUCTION_EVIDENCE_BUCKET: configuration.evidenceBucket,
    });
  }
  assertVariables(variables);
  phase.name = 'export';
  for (const [key, value] of Object.entries(variables)) {
    await fs.appendFile(environment.GITHUB_ENV, `${key}=${value}\n`);
  }
  if (phase.receipt) {
    phase.receipt.writerClosed = true;
    await saveStagingSetup(directory, phase.receipt, phase.cloud);
  }
  console.log(`Prepared ${mode} job; private configuration and credentials were not logged.`);
}

export async function cleanupHostedStagingSetup({
  environment = process.env,
  run = runCommand,
  cloudEvidence = privateCloudEvidence,
} = {}) {
  assert.equal(environment.GITHUB_REF, 'refs/heads/main');
  assert.match(environment.GITHUB_RUN_ID ?? '', /^[1-9][0-9]*$/);
  assert.match(environment.GITHUB_RUN_ATTEMPT ?? '', /^[1-9][0-9]*$/);
  assert.match(environment.GITHUB_SHA ?? '', /^[a-f0-9]{40}$/);
  const directory = path.join(environment.RUNNER_TEMP, 'rivet-staging');
  try {
    return await closeStagingSetup({ directory, environment, run, cloudEvidence });
  } catch (error) {
    const phase = { name: 'setup-closure', directory };
    try {
      const receipt = JSON.parse(await fs.readFile(path.join(directory, 'staging-setup.json'), 'utf8'));
      if (
        receipt.sourceSha === environment.GITHUB_SHA &&
        receipt.operationId === `rivet-q-${environment.GITHUB_RUN_ID}-${environment.GITHUB_RUN_ATTEMPT}`
      ) {
        Object.assign(phase, {
          authenticated: true,
          operationId: receipt.operationId,
          cloud: cloudEvidence({ bucket: receipt.bucket, prefix: 'qualification' }),
        });
      }
    } catch {
      /* Preserve the original closure failure even if its receipt cannot be read. */
    }
    throw await preparationFailure(error, phase);
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const cleanup = process.argv[2] === 'cleanup-staging-setup';
  (cleanup
    ? cleanupHostedStagingSetup().then((result) => console.log(`Staging setup closure: ${result.state}`))
    : prepareHostedRelease(process.argv[2])
  ).catch((error) => {
    console.error(
      error.name === 'HostedPreparationError'
        ? error.message
        : 'Staging setup closure is unconfirmed; retain the lock and inspect private evidence.',
    );
    process.exitCode = 1;
  });
}
