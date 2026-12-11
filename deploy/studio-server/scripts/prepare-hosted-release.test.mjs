import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { prepareHostedRelease, cleanupHostedStagingSetup, preparationFailure } from './prepare-hosted-release.mjs';
import { readHostedStagingPrerequisites } from './read-hosted-staging-prerequisites.mjs';
import { waitForStagingJanitor, observeStagingJanitor } from './lib/staging-janitor-health.mjs';
import { stagingCoordinatorControlRole, stagingCoordinatorRunnerRole } from './lib/staging-coordinator-access.mjs';
import { spawnSync } from 'node:child_process';
import { stagingIsolationObjects } from './lib/staging-isolation-policy.mjs';
import { regionalHeadroom } from './lib/staging-regional-headroom.mjs';
import { diskFixture, retainedClaimFixture } from './test-fixtures/staging-disks.mjs';
import { setupKubernetes, assertClosedSetupInventory, verifyHostedRetainedReuse } from './lib/hosted-staging-setup.mjs';
import { nativeStagingOriginProof } from './lib/staging-bootstrap-origin.mjs';

function addRetainedReuseEvidence(fixture) {
  const current = JSON.parse(fixture.configmap.data.record);
  const operationId = 'rivet-q-100-1';
  const previous = {
    operation: { operationId },
    phase: 'cleaned',
    closed: true,
    cleanupVerified: true,
    workers: [],
    namespaceUid: current.namespaceUid,
    creationNonce: current.nonce,
    retainedApplication: { uid: fixture.configmap.metadata.uid, nonce: current.nonce, bootstrap: true },
    bootstrapOrigin: {
      protocol: 1,
      operationId,
      namespaceUid: current.namespaceUid,
      registryUid: 'old-registry',
      observedAt: new Date().toISOString(),
      stores: ['release-gate-minio', 'release-gate-postgres'].map((name) => ({
        name,
        empty: true,
        claimUid: name + '-claim',
        volumeUid: name + '-volume',
        deploymentUid: name + '-deployment',
        podUid: name + '-pod',
        containerId: name + '-container',
      })),
    },
  };
  previous.dataProvenanceOrigin = { namespaceUid: current.namespaceUid, registryUid: 'old-registry', operationId };
  previous.dataProvenanceOriginProof = nativeStagingOriginProof(previous, 'old-registry');
  current.lastOperationId = operationId;
  current.lastReceipt = { operationId, healthy: true, dataCleaned: true };
  fixture.configmap.data.record = JSON.stringify(current);
  fixture.previous = {
    metadata: { name: operationId, uid: 'old-registry' },
    data: { record: JSON.stringify(previous) },
  };
}

const setupCause = (error) => (error.cause instanceof AggregateError ? error.cause.errors[0] : error.cause ?? error);

test('reuse reads keep one deadline, reject late results and preserve native failures', async (t) => {
  const f = await fixture(t);
  const settings = {
    ...f.configuration.staging,
    retainedApplication: {
      protocol: 1,
      namespace: 'rivet-staging-persistent',
      recordName: 'rivet-staging-application',
    },
  };
  const data = retainedClaimFixture(settings);
  addRetainedReuseEvidence(data);
  let time = 0;
  const reads = [];
  const read = (_kind, name, namespace, selector, timeout) => {
    assert.equal(namespace, settings.controlNamespace);
    assert.equal(selector, undefined);
    assert.ok(timeout > 0 && timeout <= 15000);
    reads.push(name);
    return name === settings.retainedApplication.recordName ? data.configmap : data.previous;
  };
  assert.equal((await verifyHostedRetainedReuse(settings, read, () => time)).bootstrap, false);
  assert.deepEqual(reads, [settings.retainedApplication.recordName, data.previous.metadata.name]);
  await assert.rejects(
    verifyHostedRetainedReuse(
      settings,
      async (...args) => {
        const value = read(...args);
        await Promise.resolve();
        time = 60000;
        return value;
      },
      () => time,
    ),
    /deadline expired/,
  );
  time = 0;
  const failure = Object.assign(Error('native read failed'), { stderr: 'context deadline exceeded' });
  await assert.rejects(
    verifyHostedRetainedReuse(
      settings,
      () => {
        throw failure;
      },
      () => time,
    ),
    (e) => e === failure,
  );
});

for (const fault of [undefined, 'wrong-production', 'reuse-read'])
  test(`hosted read-only diagnostic shares the live target and reuse gates: ${fault ?? 'healthy'}`, async (t) => {
    const f = await fixture(t),
      s = f.configuration.staging;
    s.retainedApplication = {
      protocol: 1,
      namespace: 'rivet-staging-persistent',
      recordName: 'rivet-staging-application',
    };
    const data = retainedClaimFixture(s);
    addRetainedReuseEvidence(data);
    const reads = [],
      diagnostics = [];
    const environment = {
      ...f.environment,
      RIVET_QUALIFICATION_DEPLOY_PRODUCTION: 'false',
      RIVET_DEPLOYMENT_CONFIGURATION: JSON.stringify(f.configuration),
    };
    const failure = Object.assign(Error('native request failed'), { stderr: 'context deadline exceeded' });
    const result = readHostedStagingPrerequisites({
      environment,
      cloudEvidence: () => ({
        put: async (name, bytes) => diagnostics.push({ name, value: JSON.parse(bytes) }),
        acquire: () => assert.fail('A read-only diagnostic cannot acquire a lock'),
      }),
      run: (bin, args, env, timeout) => {
        assert.equal(env.RIVET_DEPLOYMENT_CONFIGURATION, undefined);
        assert.ok(timeout > 0 && timeout <= 85000);
        if (bin === 'gcloud') {
          assert.deepEqual(args.slice(0, 3), ['container', 'clusters', 'get-credentials']);
          return '';
        }
        assert.equal(bin, 'kubectl');
        assert.ok(args.includes('get') || args.includes('view'), 'No application or setup writes');
        if (args.includes('production-context')) {
          if (args.includes('view')) return 'https://production.invalid';
          return JSON.stringify({
            metadata: {
              uid: args.includes('kube-system')
                ? 'production-cluster-uid'
                : fault === 'wrong-production'
                  ? 'changed'
                  : 'production-uid',
            },
          });
        }
        if (args.includes('kube-system')) return JSON.stringify({ metadata: { uid: s.clusterUid } });
        const at = args.indexOf('get');
        assert.equal(args[at + 1], 'configmap');
        assert.ok(timeout <= 15000, 'The shared retained read keeps its original command allowance');
        const name = args[at + 2];
        reads.push(name);
        if (fault === 'reuse-read') throw failure;
        return JSON.stringify(name === s.retainedApplication.recordName ? data.configmap : data.previous);
      },
    });
    if (!fault) {
      assert.deepEqual(await result, {
        readOnly: true,
        retainedReusePassed: true,
        sourceSha: f.environment.GITHUB_SHA,
        qualificationPassed: false,
        deploymentStarted: false,
      });
      assert.equal(reads.length, 2);
      assert.deepEqual(diagnostics, []);
    } else {
      await assert.rejects(result, (error) => {
        if (fault === 'reuse-read') {
          assert.equal(setupCause(error), failure);
          assert.match(error.message, /command_timeout/);
        }
        return true;
      });
      assert.equal(diagnostics.length, fault === 'wrong-production' ? 0 : 1);
      if (diagnostics.length) {
        assert.match(diagnostics[0].name, /^setup\/read-only-123-1\/preparation-failure.json$/);
        assert.equal(diagnostics[0].value.phase, 'retained-reuse-contract');
      }
    }
  });

test('failed private evidence delivery cannot replace an early preparation failure', async () => {
  const original = Error('original retained read failed');
  const wrapped = await preparationFailure(original, {
    name: 'retained-reuse-contract',
    authenticated: true,
    operationId: 'read-only-123-1',
    cloud: {
      put: async () => {
        throw Error('diagnostic unavailable');
      },
    },
  });
  assert.equal(setupCause(wrapped), original);
  assert.match(wrapped.message, /durable private setup evidence is unavailable/);
});

test('empty collection reads remain explicit while missing named objects stay nullable', () => {
  const empty = { items: [], metadata: { resourceVersion: '' } };
  const read = setupKubernetes({ context: 'staging', controlNamespace: 'control' }, '/kubeconfig', (_program, args) =>
    // Actual kubectl behavior: --ignore-not-found suppresses an empty list.
    args.includes('--ignore-not-found') ? '' : JSON.stringify(empty),
  );
  const inventory = read('configmaps', undefined, 'control', 'rivet.dev/qualification-operation');
  assert.deepEqual(inventory, empty);
  assert.doesNotThrow(() => assertClosedSetupInventory(inventory));
  assert.equal(read('configmaps', 'not-created'), null);
  const denied = setupKubernetes({ context: 'staging' }, '/kubeconfig', () => {
    throw Error('forbidden');
  });
  assert.throws(() => denied('configmaps'), /forbidden/);
  assert.throws(() => assertClosedSetupInventory(null), /incomplete/);
});

test('hosted sizing binds the explicit requests to the existing driver and cannot prepare production', async (t) => {
  const f = await fixture(t);
  const requests = { web: { cpu: '50m', memory: '128Mi' }, proxy: { cpu: '100m', memory: '128Mi' } };
  Object.assign(f.environment, {
    RIVET_QUALIFICATION_SIZING_REQUESTS: JSON.stringify(requests),
    RIVET_QUALIFICATION_DEPLOY_PRODUCTION: 'false',
  });
  f.configuration.staging.requestContinuityProfile = {};
  f.configuration.staging.developerOverlapProfile = {};
  await f.prepare();
  const settings = JSON.parse(
    await fs.readFile(path.join(path.dirname(f.setupFile), 'package/driver/settings.json'), 'utf8'),
  );
  assert.deepEqual(settings.sizingRequests, requests);
  assert.equal(settings.requestContinuityProfile, undefined);
  assert.equal(settings.developerOverlapProfile, undefined);
  await assert.rejects(prepareHostedRelease('production', { environment: { ...f.environment } }), (e) =>
    /cannot prepare production/.test(setupCause(e).message),
  );
});

test('hosted sizing rejects production-enabled input before credentials or shared writes', async (t) => {
  const f = await fixture(t);
  Object.assign(f.environment, {
    RIVET_QUALIFICATION_SIZING_REQUESTS: '{}',
    RIVET_QUALIFICATION_DEPLOY_PRODUCTION: 'true',
  });
  await assert.rejects(f.prepare(), (e) => /deployment disabled/.test(setupCause(e).message));
  assert.deepEqual(f.events, []);
});

for (const fault of ['quarantined', 'missing-origin', 'incomplete-history'])
  test(`hosted preparation rejects ${fault} before capacity checks or shared writes`, async (t) => {
    const f = await fixture(t),
      s = f.configuration.staging;
    Object.assign(s, {
      qualificationSuite: 'focused',
      hostname: 'retained.' + s.domain,
      retainedApplication: {
        protocol: 1,
        namespace: 'rivet-staging-persistent',
        recordName: 'rivet-staging-application',
      },
    });
    f.retained = retainedClaimFixture(s);
    addRetainedReuseEvidence(f.retained);
    if (fault === 'quarantined') {
      const r = JSON.parse(f.retained.configmap.data.record);
      r.phase = 'quarantined';
      f.retained.configmap.data.record = JSON.stringify(r);
    } else {
      const r = JSON.parse(f.retained.previous.data.record);
      if (fault === 'missing-origin') {
        delete r.bootstrapOrigin;
        delete r.dataProvenanceOrigin;
        delete r.dataProvenanceOriginProof;
      } else r.fixtureNamespaceReceiptIds = null;
      f.retained.previous.data.record = JSON.stringify(r);
    }
    await assert.rejects(f.prepare(), (e) => {
      assert.match(e.message, /retained-reuse-contract/);
      return true;
    });
    for (const step of ['pool-shapes', 'quota', 'acquire', 'upload', 'create-code', 'apply'])
      assert.ok(!f.events.includes(step), `Rejected reuse must not reach ${step}`);
    const diagnostic = f.privateEvidence.find((value) => value.name.endsWith('/preparation-failure.json'));
    assert.ok(diagnostic, 'Early reuse rejection must survive loss of the hosted runner');
    assert.equal(JSON.parse(diagnostic.bytes).phase, 'retained-reuse-contract');
  });

// test-style: fixture-read: checks only generated private job configuration and packages.
async function fixture(t, failedStep) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-hosted-prepare-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const sha = 'a'.repeat(40),
    digest = `sha256:${'b'.repeat(64)}`;
  const configuration = {
    protocol: 1,
    evidenceBucket: 'fixture-evidence',
    janitorServiceAccount: 'janitor@isolated-staging.iam.gserviceaccount.com',
    production: {
      projectId: 'production-fixture',
      clusterName: 'production-cluster',
      region: 'europe-central2',
      context: 'production-context',
      namespace: 'rivet',
      release: 'rivet',
      namespaceUid: 'production-uid',
      valuesDigest: digest,
    },
    staging: {
      protocol: 1,
      mode: 'reusable-cluster',
      projectId: 'isolated-staging',
      projectNumber: '123456',
      clusterName: 'staging-cluster',
      region: 'europe-central2',
      clusterUid: 'staging-uid',
      context: 'staging-context',
      clusterServer: 'https://staging.invalid',
      controlNamespace: 'test-control',
      runnerNamespace: 'test-runner',
      gatewayNamespace: 'test-gateway',
      gatewayName: 'gateway',
      gatewayUid: 'gateway-uid',
      storageClassName: 'standard-rwo',
      domain: 'qualification.example.test',
      trustedClients: ['198.51.100.0/24'],
      trustedForwardingProxies: ['172.30.32.0/23', '192.0.2.1/32'],
      postgresImage: `registry.test/postgres@${digest}`,
    },
  };
  const publication = {
    protocol: 1,
    sourceSha: sha,
    ...Object.fromEntries(
      [
        ['actor', 'qualification'],
        ['minio', 'qualification-minio'],
        ['janitor', 'qualification-janitor'],
      ].map(([key, name]) => [key, { image: `ghcr.io/owner/repo-studio-server/${name}@${digest}` }]),
    ),
  };
  const publicationFile = path.join(directory, 'publication.json'),
    jobEnv = path.join(directory, 'job.env');
  const environment = {
    GITHUB_REF: 'refs/heads/main',
    GITHUB_SHA: sha,
    GITHUB_REPOSITORY: 'Owner/Repo',
    GITHUB_RUN_ID: '123',
    GITHUB_RUN_ATTEMPT: '1',
    RUNNER_TEMP: directory,
    GITHUB_ENV: jobEnv,
    RIVET_QUALIFICATION_MAX_SECONDS: '7200',
    RIVET_K8S_HELM_BIN: 'fixture-helm',
  };
  const events = [];
  const job = path.join(directory, 'rivet-staging');
  const readManifest = (file) => JSON.parse(readFileSync(path.join(job, file), 'utf8'));
  const action = (step) => {
    // Compilation precedes shared setup writes and the evidence lock. Private
    // failure diagnostics are allowed after both live identities are verified.
    if (['acquire', 'upload', 'receipt', 'create-code', 'apply'].includes(step)) {
      assert.ok(existsSync(path.join(job, 'package/driver/provider.mjs')));
      assert.ok(existsSync(path.join(job, 'package/driver/driver.json')));
      assert.equal(readManifest('janitor-code.json').immutable, true);
      assert.equal(readManifest('janitor-deployment.json').kind, 'Deployment');
    }
    events.push(step);
    if (step === failedStep) throw new Error(`fixture ${step} failure`);
  };
  return {
    configuration,
    publication,
    registries: [],
    registryContinuation: undefined,
    pendingHealthReads: 0,
    newHealthReads: 0,
    actorPods: [],
    actorJob: null,
    admittedRegistry: null,
    controlRole: stagingCoordinatorControlRole('test-control'),
    runnerRole: stagingCoordinatorRunnerRole('test-runner'),
    deployment: {
      metadata: { uid: 'janitor-deployment', generation: 1 },
      status: { observedGeneration: 1, availableReplicas: 1, updatedReplicas: 1 },
      spec: { template: { spec: { containers: [{ image: 'old-janitor' }], volumes: [] } } },
    },
    events,
    environment,
    jobEnv,
    setupFile: path.join(directory, 'rivet-staging/staging-setup.json'),
    cleanup() {
      return cleanupHostedStagingSetup({ environment, run: this.run, cloudEvidence: this.cloudEvidence });
    },
    async prepare() {
      await fs.writeFile(publicationFile, JSON.stringify(publication));
      return prepareHostedRelease('staging', {
        environment: { ...environment, RIVET_DEPLOYMENT_CONFIGURATION: JSON.stringify(configuration) },
        publicationFile,
        monotonicNow: this.monotonicNow,
        run: (this.run = (bin, args, _env, timeoutMs) => {
          const regionalRead = (step) => {
            action(step);
            this.onRegionalRead?.(step, timeoutMs);
          };
          if (bin === 'gcloud' && args[2] === 'describe') {
            assert.equal(args[args.indexOf('--project') + 1], configuration.staging.projectId);
            if (args[1] === 'disks') {
              regionalRead('retained-disk');
              const disk = this.retained.disk;
              assert.equal(args[3], disk.name);
              assert.equal(args[args.indexOf('--zone') + 1], disk.zone.split('/').at(-1));
              const fields = /^--format=json\(([^)]+)\)$/
                .exec(args.find((arg) => arg.startsWith('--format=')))[1]
                .split(',');
              return JSON.stringify(Object.fromEntries(Object.entries(disk).filter(([key]) => fields.includes(key))));
            }
            if (args[1] === 'regions') {
              regionalRead('quota');
              if (this.quotaDenied) throw Error('permission denied for compute.regions.get');
              return JSON.stringify({
                name: args[3],
                selfLink:
                  'https://www.googleapis.com/compute/v1/projects/' +
                  configuration.staging.projectId +
                  '/regions/' +
                  args[3],
                quotas: [
                  { metric: 'CPUS', usage: 41, limit: this.cpuLimit ?? 500 },
                  { metric: 'SSD_TOTAL_GB', usage: 500, limit: this.ssdLimit ?? 5000 },
                ],
              });
            }
            assert.equal(args[1], 'clusters');
            regionalRead('pool-shapes');
            return JSON.stringify({
              name: args[3],
              location: args[args.indexOf('--region') + 1],
              nodePools: [{ config: { machineType: 'e2-standard-4', diskSizeGb: 100, diskType: 'pd-balanced' } }],
            });
          }
          if (args.includes('--kube-context') && args.includes('values')) {
            regionalRead('recovery-request');
            assert.ok(
              args.includes('production-context') &&
                args.includes(configuration.production.release) &&
                args.includes('--all'),
            );
            return this.helmOutput ?? JSON.stringify({ legacyRestore: diskFixture(this.recoverySize).legacyRestore });
          }
          if (args.includes('storageclass')) {
            regionalRead('storage-class');
            return JSON.stringify(diskFixture().storageClass);
          }
          if (args.includes('production-context')) {
            action('production-identity');
            if (args.includes('config')) return 'https://production.invalid';
            return JSON.stringify({
              metadata: {
                uid: args.includes('kube-system')
                  ? 'production-cluster-uid'
                  : this.productionNamespaceUid ?? 'production-uid',
              },
            });
          }
          if (args.some((arg) => arg.startsWith('validatingadmission'))) {
            action('isolation-policy');
            if (this.missingIsolationPolicy) return '';
            const resource = args[args.indexOf('get') + 1];
            const name = args[args.indexOf('get') + 2];
            const kind = resource.startsWith('validatingadmissionpolicies.')
              ? 'ValidatingAdmissionPolicy'
              : 'ValidatingAdmissionPolicyBinding';
            const desired = stagingIsolationObjects(configuration.staging).find(
              (p) => p.kind === kind && p.metadata.name === name,
            );
            return JSON.stringify({ ...desired, metadata: { ...desired.metadata, uid: 'policy-' + name } });
          }
          const ns = args[args.indexOf('--namespace') + 1];
          const allowed = (verb, resource) => {
            const [name, ...group] = resource.split('.');
            const apiGroup = group.join('.') || ({ deployments: 'apps', jobs: 'batch' }[name] ?? '');
            const role = ns === this.controlRole.metadata.namespace ? this.controlRole : this.runnerRole;
            return role.rules.some(
              (r) => r.apiGroups.includes(apiGroup) && r.resources.includes(name) && r.verbs.includes(verb),
            );
          };
          if (args.includes('can-i')) {
            action('permission');
            assert.ok(!args.includes('--as'), 'Preflight must use the real caller');
            const at = args.indexOf('can-i');
            const subresource = args.find((arg) => arg.startsWith('--subresource='))?.split('=')[1];
            const resource = args[at + 2] + (subresource ? `/${subresource}` : '');
            if (this.noPermissionAnswer) return 'no';
            if (!allowed(args[at + 1], resource)) throw new Error('forbidden: staging setup permission denied');
            return 'yes';
          }
          if (
            args.includes('get') &&
            [this.controlRole.metadata.namespace, this.runnerRole.metadata.namespace].includes(ns)
          ) {
            assert.ok(
              allowed('get', args[args.indexOf('get') + 1].replace(/^configmap$/, 'configmaps')),
              'Runtime read is not covered by the installed namespace Role',
            );
          }
          if (this.retained && args.includes('get')) {
            const [kind, name] = args.slice(args.indexOf('get') + 1);
            const obj = this.retained[kind];
            if (obj?.metadata?.name === name) {
              assert.equal(args[args.indexOf('--context') + 1], configuration.staging.context);
              assert.equal(args.includes('--namespace') ? ns : undefined, obj.metadata.namespace);
              regionalRead(kind);
              return JSON.stringify(obj);
            }
          }
          if (args.includes('get') && args.includes('configmap')) {
            const name = args[args.indexOf('get') + 2];
            if (name === configuration.staging.retainedApplication?.recordName) return '';
            if (name === this.retained?.previous?.metadata.name) return JSON.stringify(this.retained.previous);
          }
          const step =
            bin === 'gcloud'
              ? 'credentials'
              : args.includes('get')
                ? args.includes('-l')
                  ? args.includes('pods')
                    ? 'actor-pods'
                    : 'registries'
                  : args.includes('configmaps')
                    ? args.includes('rivet-qualification-janitor-health')
                      ? 'janitor-health'
                      : args.some((arg) => arg.startsWith('rivet-qualification-janitor-'))
                        ? 'janitor-code'
                        : 'operation-registry'
                    : args.includes('pods')
                      ? 'janitor-owner'
                      : args.includes('deployments')
                        ? 'janitor-deployment'
                        : args.includes('jobs')
                          ? 'actor-job'
                          : 'cluster-identity'
                : args.includes('apply')
                  ? 'apply'
                  : args.includes('create')
                    ? 'create-code'
                    : 'rollout';
          action(step);
          if (step === 'registries')
            return args.includes('--ignore-not-found') && !this.registries.length
              ? ''
              : JSON.stringify({ items: this.registries, metadata: { continue: this.registryContinuation } });
          if (step === 'actor-pods') return JSON.stringify({ items: this.actorPods });
          if (step === 'actor-job') return this.actorJob ? JSON.stringify(this.actorJob) : '';
          if (step === 'operation-registry') return this.admittedRegistry ? JSON.stringify(this.admittedRegistry) : '';
          if (step === 'janitor-code') {
            if (this.installedCode) return JSON.stringify(this.installedCode);
            if (!this.reuseCode) return '';
            const code = readManifest('janitor-code.json');
            this.reuseCode(code);
            return JSON.stringify(code);
          }
          if (step === 'janitor-deployment') return JSON.stringify(this.deployment);
          if (step === 'janitor-health') {
            if (this.updated) this.newHealthReads++;
            if (this.updated && this.pendingHealthReads-- > 0) return JSON.stringify({ data: { health: '{}' } });
            const digest = this.updated
              ? JSON.parse(readFileSync(path.join(directory, 'rivet-staging/package/package.json'), 'utf8'))
                  .driverDigest
              : 'd'.repeat(64);
            return JSON.stringify({
              data: {
                health: JSON.stringify({
                  clusterUid: 'staging-uid',
                  driverDigest: digest,
                  observedAt: Date.now(),
                  podName: 'janitor',
                  podUid: 'janitor-uid',
                }),
              },
            });
          }
          if (step === 'janitor-owner')
            return JSON.stringify({
              metadata: { uid: 'janitor-uid' },
              status: {
                phase: 'Running',
                conditions: [{ type: 'Ready', status: this.unreadyJanitor ? 'False' : 'True' }],
              },
            });
          if (step === 'cluster-identity')
            return JSON.stringify({
              metadata: { uid: failedStep === 'wrong-cluster' ? 'foreign-cluster' : 'staging-uid' },
            });
          if (step === 'create-code') {
            assert.ok(allowed('create', 'configmaps'));
            assert.ok(!args.includes('--save-config'));
            this.installedCode = JSON.parse(readFileSync(args[args.indexOf('-f') + 1], 'utf8'));
            assert.equal(this.installedCode.kind, 'ConfigMap');
          }
          if (step === 'apply') {
            const workload = JSON.parse(readFileSync(args[args.indexOf('-f') + 1], 'utf8'));
            assert.equal(workload.kind, 'Deployment');
            this.deployment.spec = workload.spec;
            this.deployment.metadata.generation++;
            this.deployment.status.observedGeneration++;
            this.updated = true;
            this.afterApply?.(this.deployment);
            if (this.loseApplyAcknowledgement) throw new Error('fixture apply acknowledgement lost');
          }
          return '';
        }),
        cloudEvidence: (this.cloudEvidence = () => ({
          acquire: async () => {
            action('acquire');
            this.lockGeneration = '51';
            this.afterAcquire?.();
            return '51';
          },
          saveDirectory: async () => action('upload'),
          put: async (name, bytes) => {
            if (name.endsWith('/preparation-failure.json')) {
              assert.ok(events.includes('production-identity') && events.includes('cluster-identity'));
              events.push('diagnostic');
            } else action('receipt');
            this.privateEvidence ??= [];
            this.privateEvidence.push({ name, bytes });
            if (this.failEvidence) throw new Error('fixture evidence failure');
          },
          assertOwner: async (generation) => {
            action('assert-owner');
            assert.equal(generation, this.lockGeneration);
          },
          release: async (generation) => {
            action('release');
            assert.equal(generation, this.lockGeneration);
            this.lockGeneration = undefined;
          },
          assertReleased: async () => {
            action('lock-absent');
            assert.equal(this.lockGeneration, undefined);
          },
        })),
      });
    },
  };
}

test('hosted staging observes identities and compiles before acquiring a lock or writing shared state', async (t) => {
  const f = await fixture(t);
  await f.prepare();
  for (const [first, next] of [
    ['credentials', 'permission'],
    ['permission', 'acquire'],
    ['acquire', 'create-code'],
    ['create-code', 'apply'],
    ['apply', 'rollout'],
  ])
    assert.ok(f.events.indexOf(first) < f.events.indexOf(next));
  const receipt = JSON.parse(await fs.readFile(f.setupFile, 'utf8'));
  assert.equal(receipt.writerClosed, true);
  assert.equal(receipt.updateAcknowledged, true);
  assert.equal(f.lockGeneration, '51', 'Normal execution inherits the setup lock');
  const jobEnv = await fs.readFile(f.jobEnv, 'utf8');
  assert.match(jobEnv, /RIVET_QUALIFICATION_LOCK_GENERATION=51\n/);
  assert.ok(!jobEnv.includes('RIVET_DEPLOYMENT_CONFIGURATION'));
});

test('changed production namespace is rejected before any cloud write', async (t) => {
  const f = await fixture(t);
  f.productionNamespaceUid = 'replacement';
  await assert.rejects(f.prepare(), (e) => /Production namespace changed/.test(setupCause(e).message));
  assert.ok(f.events.length > 0);
  assert.ok(f.events.every((e) => ['credentials', 'production-identity'].includes(e)));
});

test('shared-project preparation enforces isolation and fresh capacity before taking the lock', async (t) => {
  for (const scenario of [
    'missing policy',
    'quota denied',
    'invalid recovery',
    'expired before quota',
    'late quota',
    'insufficient CPU',
    'insufficient initial storage',
    'exact capacity with retained credit',
  ])
    await t.test(scenario, async (t) => {
      const f = await fixture(t);
      const s = f.configuration.staging,
        p = f.configuration.production;
      p.projectId = 'wartime-storyteller';
      Object.assign(s, {
        projectId: p.projectId,
        projectNumber: '530337102725',
        controlNamespace: 'rivet-staging-control',
        runnerNamespace: 'rivet-staging-runners',
        gatewayNamespace: 'rivet-staging-edge',
        productionExclusion: {
          projectId: p.projectId,
          clusterName: p.clusterName,
          region: p.region,
          clusterUid: 'production-cluster-uid',
          clusterServer: 'https://production.invalid',
          namespace: p.namespace,
          namespaceUid: p.namespaceUid,
        },
        sharedProjectAccess: {
          coordinatorServiceAccount: 'rivet-staging-coordinator@unstructured-448515.iam.gserviceaccount.com',
          actorServiceAccount: 'rivet-staging-reader@wartime-storyteller.iam.gserviceaccount.com',
          workloadServiceAccounts: ['rivet-staging-reader@wartime-storyteller.iam.gserviceaccount.com'],
        },
      });
      f.configuration.janitorServiceAccount = s.sharedProjectAccess.actorServiceAccount;
      f.controlRole = stagingCoordinatorControlRole(s.controlNamespace);
      f.runnerRole = stagingCoordinatorRunnerRole(s.runnerNamespace);
      f.missingIsolationPolicy = scenario === 'missing policy';
      f.quotaDenied = scenario === 'quota denied';
      if (scenario === 'insufficient CPU') f.cpuLimit = 44;
      f.recoverySize = '96Gi';
      if (scenario === 'invalid recovery') f.helmOutput = '{private-invalid-helm';
      if (scenario === 'insufficient initial storage') f.ssdLimit = 699;
      if (scenario === 'exact capacity with retained credit') {
        Object.assign(s, {
          qualificationSuite: 'focused',
          hostname: 'retained.' + s.domain,
          retainedApplication: {
            protocol: 1,
            namespace: 'rivet-staging-persistent',
            recordName: 'rivet-staging-application',
          },
        });
        f.retained = retainedClaimFixture(s);
        addRetainedReuseEvidence(f.retained);
        f.environment.BUILD_RUN_ID = '1001';
        f.environment.RIVET_QUALIFICATION_REGION_REVIEW = JSON.stringify({
          protocol: 1,
          observedAt: new Date().toISOString(),
          target: {
            projectId: s.projectId,
            region: s.region,
            stagingClusterUid: s.clusterUid,
            productionClusterUid: s.productionExclusion.clusterUid,
            productionNamespaceUid: p.namespaceUid,
            sourceSha: f.environment.GITHUB_SHA,
            buildRunId: f.environment.BUILD_RUN_ID,
          },
          groups: Object.fromEntries(
            ['stagingExecution', 'stagingServices', 'actor', 'replacement'].map((key) => [
              key,
              { machineTypes: ['e2-standard-4'] },
            ]),
          ),
          stagingNamespaceUid: 'ns',
          ownedClaims: [{ name: 'release-gate-postgres', pvcUid: 'claim-0', pvUid: 'volume-0', diskId: '100' }],
        });
        f.ssdLimit = 698; // 500 in use + 100 boot + 100 data - 2 retained.
        f.cpuLimit = 45; // 41 in use + one four-vCPU actor.
        await f.prepare();
        const steps = ['recovery-request', 'retained-disk', 'quota', 'acquire'];
        assert.deepEqual(
          f.events.filter((e) => steps.includes(e)),
          steps,
        );
        assert.ok(f.events.slice(0, f.events.indexOf('recovery-request')).includes('isolation-policy'));
        const stored = JSON.parse(
          await fs.readFile(path.join(path.dirname(f.setupFile), 'package/driver/settings.json'), 'utf8'),
        );
        assert.deepEqual(stored.productionExclusion, s.productionExclusion);
        const receiptPath = path.join(path.dirname(f.setupFile), 'regional-headroom.json');
        const receipt = JSON.parse(await fs.readFile(receiptPath, 'utf8'));
        assert.ok(
          (await fs.readFile(f.jobEnv, 'utf8'))
            .split(/\r?\n/)
            .includes(`RIVET_QUALIFICATION_STAGING_HEADROOM_FILE=${receiptPath}`),
        );
        assert.deepEqual([receipt.dataDisks.grossGiB, receipt.dataDisks.creditedGiB], [100, 2]);
        const diskQuota = (section) => receipt[section].quotas.find((q) => q.metric === 'SSD_TOTAL_GB');
        assert.equal(diskQuota('initialProvisioning').additional, 198);
        assert.equal(diskQuota('initialProvisioning').shortfall, 0);
        assert.ok(diskQuota('planningUpperBound').shortfall > 0);
        return;
      }
      const budgets = [];
      const early = scenario === 'expired before quota',
        deadline = early || scenario === 'late quota';
      if (deadline) {
        let elapsed = 0;
        f.monotonicNow = () => elapsed;
        f.onRegionalRead = (step, ms) => {
          budgets.push(ms);
          if (early && step === 'storage-class') elapsed = 60_000;
          else elapsed += step === 'quota' ? ms : 14_000;
        };
      }
      const rejection = {
        'missing policy': (e) => /admission protection is missing/.test(setupCause(e).message),
        'quota denied': /regional-headroom \(permission_denied\)/,
        'invalid recovery': (e) => {
          const cause = setupCause(e);
          return (
            /staging-disk-observation \(setup_failed\)/.test(e.message) &&
            cause.message === 'Could not parse installed Helm values' &&
            !cause.cause &&
            !e.message.includes('private-invalid-helm')
          );
        },
        'insufficient CPU': /CPUS short by 1\b/,
        'insufficient initial storage': /SSD_TOTAL_GB short by 1\b/,
      };
      await assert.rejects(f.prepare(), deadline ? /regional-headroom \(command_timeout\)/ : rejection[scenario]);
      assert.equal(
        f.events.includes('quota'),
        !['missing policy', 'invalid recovery', 'expired before quota'].includes(scenario),
      );
      assert.deepEqual(
        f.events.filter((e) => ['acquire', 'receipt', 'upload', 'create-code', 'apply'].includes(e)),
        [],
      );
      assert.equal(existsSync(f.setupFile), false);
      if (deadline) {
        assert.deepEqual(budgets, early ? [15_000, 15_000, 15_000, 15_000] : [15_000, 15_000, 15_000, 15_000, 4_000]);
        assert.equal(existsSync(path.join(path.dirname(f.setupFile), 'regional-headroom.json')), false);
      }
    });
});

test('regional planning separates the initial allowance from the full overlap forecast', () => {
  const now = Date.now(),
    sourceSha = 'b'.repeat(40),
    buildRunId = '1001';
  const makeCluster = (name, machineTypes) => ({
    name,
    location: 'europe-central2',
    nodePools: machineTypes.map((machineType) => ({
      config: { machineType, diskType: 'pd-balanced', diskSizeGb: 100 },
    })),
  });
  const settings = {
    projectId: 'wartime-storyteller',
    region: 'europe-central2',
    clusterUid: 'stage',
    clusterName: 'stage',
    productionExclusion: { clusterUid: 'prod' },
    policy: { minReplicas: 2, maxReplicas: 7, maxSurgeReplicas: 7 },
  };
  const production = { clusterName: 'prod', namespaceUid: 'ns', region: settings.region, proxyMinimum: 1 };
  const clusters = {
    staging: makeCluster('stage', ['e2-standard-2', 'e2-standard-4']),
    production: makeCluster('prod', ['n2-standard-8']),
  };
  const region = {
    name: settings.region,
    selfLink: 'https://www.googleapis.com/compute/v1/projects/wartime-storyteller/regions/europe-central2',
    quotas: [
      { metric: 'CPUS', limit: 100, usage: 73 },
      { metric: 'N2_CPUS', limit: 80, usage: 44 },
      { metric: 'SSD_TOTAL_GB', limit: 3200, usage: 1500 },
    ],
  };
  const uid = (n) => '00000000-0000-0000-0000-' + String(n).padStart(12, '0');
  const placement = (machineType, ids = []) => ({ machineTypes: [machineType], occupiedNodeUids: ids.map(uid) });
  const review = {
    protocol: 1,
    observedAt: new Date(now).toISOString(),
    target: {
      sourceSha,
      buildRunId,
      projectId: settings.projectId,
      region: settings.region,
      stagingClusterUid: 'stage',
      productionClusterUid: 'prod',
      productionNamespaceUid: 'ns',
    },
    groups: {
      stagingExecution: placement('e2-standard-4', [1, 2]),
      stagingServices: placement('e2-standard-2', [3]),
      actor: placement('e2-standard-4'),
      replacement: placement('e2-standard-4'),
      productionExecution: placement('n2-standard-8', [4, 5]),
    },
    ownedClaimsGiB: 0,
  };
  settings.storageClassName = 'standard-rwo';
  const args = {
    settings,
    production,
    clusters,
    region,
    review,
    diskInputs: diskFixture(),
    sourceSha,
    buildRunId,
    now,
  };
  const planned = regionalHeadroom(args);
  assert.deepEqual(
    planned.planningUpperBound.quotas.map((q) => [q.metric, q.additional, q.shortfall]),
    [
      ['CPUS', 66, 39],
      ['SSD_TOTAL_GB', 1768, 68],
    ],
  );
  assert.deepEqual(
    planned.initialProvisioning.quotas.map((q) => [q.metric, q.additional, q.shortfall]),
    [
      ['SSD_TOTAL_GB', 168, 0],
      ['CPUS', 4, 0],
    ],
  );
  const smallerActorForecast = structuredClone(review);
  smallerActorForecast.groups.actor.machineTypes = ['e2-standard-2'];
  assert.deepEqual(
    regionalHeadroom({ ...args, review: smallerActorForecast }).initialProvisioning,
    planned.initialProvisioning,
  );
  assert.equal(planned.planningUpperBound.hosts.productionExecution, undefined);
  const withoutLegacyProduction = structuredClone(review);
  delete withoutLegacyProduction.groups.productionExecution;
  assert.deepEqual(regionalHeadroom({ ...args, review: withoutLegacyProduction }), planned);
  assert.equal(
    regionalHeadroom({ ...args, review: undefined }).planningUpperBound.hosts.stagingExecution.additional,
    14,
  );
  const elastic = regionalHeadroom({
    ...args,
    review: undefined,
    clusters: { ...clusters, staging: makeCluster('stage', ['ek-standard-8']) },
  });
  assert.deepEqual(
    elastic.initialProvisioning.quotas.map((q) => [q.metric, q.additional, q.shortfall]),
    [
      ['SSD_TOTAL_GB', 168, 0],
      ['CPUS', 8, 0],
    ],
  );
  assert.throws(() => regionalHeadroom({ ...args, buildRunId: '2002' }), /different release/);
  assert.throws(() => regionalHeadroom({ ...args, now: now + 31 * 60_000 }), /stale/);
  assert.throws(
    () => regionalHeadroom({ ...args, region: { ...region, quotas: region.quotas.slice(1) } }),
    /Missing or duplicate/,
  );
  review.groups.stagingServices.occupiedNodeUids[0] = uid(1);
  assert.throws(() => regionalHeadroom(args), /credited twice/);
});

test('a staging identity pointing to production is rejected before acquiring evidence or updating the janitor', async (t) => {
  const f = await fixture(t);
  f.configuration.staging.clusterUid = 'production-cluster-uid';
  await assert.rejects(f.prepare(), (e) => /share the production cluster/.test(setupCause(e).message));
  assert.ok(f.events.every((e) => ['credentials', 'production-identity'].includes(e)));
});

test('staging reuses exact immutable cleanup-worker code and rejects different code before applying a workload', async (t) => {
  await t.test('matching content', async (t) => {
    const f = await fixture(t);
    f.reuseCode = () => {};
    await f.prepare();
    assert.ok(!f.events.includes('create-code'));
    assert.ok(f.events.includes('apply'));
  });
  await t.test('different content', async (t) => {
    const f = await fixture(t);
    f.reuseCode = (code) => (code.data['janitor.mjs'] = 'unexpected content');
    await assert.rejects(f.prepare(), /janitor-code/);
    assert.ok(!f.events.includes('create-code'));
    assert.ok(!f.events.includes('apply'));
    assert.equal((await f.cleanup()).state, 'closed');
  });
});

test('the administrator Role grants only Pod GET and the renderer never applies access', async (t) => {
  const f = await fixture(t);
  assert.deepEqual(
    f.controlRole.rules.filter((rule) => rule.resources.includes('pods')),
    [{ apiGroups: [''], resources: ['pods'], verbs: ['get'] }],
  );
  assert.ok(
    f.controlRole.rules.every(
      (rule) => !rule.resources.some((resource) => resource.includes('/') || resource === 'secrets'),
    ),
  );
  const output = path.join(f.environment.RUNNER_TEMP, 'role.json');
  const render = () =>
    spawnSync(
      process.execPath,
      ['deploy/studio-server/scripts/render-staging-coordinator-access.mjs', 'test-control', output],
      { encoding: 'utf8', windowsHide: true },
    );
  assert.equal(render().status, 0);
  assert.deepEqual(JSON.parse(await fs.readFile(output, 'utf8')), f.controlRole);
  assert.notEqual(render().status, 0, 'Rendering must not overwrite a prior reviewed file');
});

test('missing runtime Pod-read access fails as CI before locking or any shared write', async (t) => {
  const f = await fixture(t);
  f.controlRole.rules = f.controlRole.rules.filter((rule) => !rule.resources.includes('pods'));
  await assert.rejects(f.prepare(), /permissions \(permission_denied\)/);
  assert.ok(f.events.includes('permission'));
  assert.ok(!f.events.some((event) => ['acquire', 'apply', 'upload'].includes(event)));
  assert.equal((await f.cleanup()).state, 'not-started');
  const diagnostic = JSON.parse(
    await fs.readFile(path.join(path.dirname(f.setupFile), 'preparation-failure.json'), 'utf8'),
  );
  assert.equal(diagnostic.phase, 'permissions');
  assert.match(diagnostic.error.message, /forbidden/);
  assert.ok(f.privateEvidence.some((item) => item.name.endsWith('preparation-failure.json')));
});

test('missing actor creation, exec or cleanup access fails before shared setup', async (t) => {
  for (const [verb, resource] of [
    ['create', 'jobs'],
    ['delete', 'jobs'],
    ['get', 'pods'],
    ['get', 'pods/exec'],
    ['create', 'pods/exec'],
  ])
    await t.test(`${verb} ${resource}`, async (t) => {
      const f = await fixture(t);
      const rule = f.runnerRole.rules.find((rule) => rule.resources.includes(resource));
      rule.verbs = rule.verbs.filter((value) => value !== verb);
      await assert.rejects(f.prepare(), /permissions \(permission_denied\)/);
      assert.ok(!f.events.some((event) => ['acquire', 'apply', 'upload'].includes(event)));
    });
});

test('a negative permission answer preserves the exact denied check privately', async (t) => {
  const f = await fixture(t);
  f.noPermissionAnswer = true;
  await assert.rejects(f.prepare(), (error) => {
    assert.match(error.message, /permissions \(permission_denied\)/);
    assert.match(setupCause(error).message, /get pods.*test-control/);
    return true;
  });
});

test('a successful apply cannot acknowledge a different cleanup-worker image or code', async (t) => {
  for (const change of ['image', 'code', 'unmounted-code'])
    await t.test(change, async (t) => {
      const f = await fixture(t);
      f.afterApply = (deployment) => {
        if (change === 'image') deployment.spec.template.spec.containers[0].image = 'registry.test/wrong:latest';
        else if (change === 'unmounted-code') {
          const code = deployment.spec.template.spec.volumes[0];
          deployment.spec.template.spec.volumes = [
            { ...code, configMap: { name: 'wrong-code' } },
            { ...code, name: 'unused' },
          ];
        } else deployment.spec.template.spec.volumes = [];
      };
      await assert.rejects(f.prepare(), /janitor-update/);
      assert.ok(!f.events.includes('rollout'));
      assert.equal(existsSync(f.jobEnv), false);
      await assert.rejects(f.cleanup());
      assert.ok(!f.events.includes('release'));
    });
});

test('cleanup-worker identity follows the named container and its mounted code', async (t) => {
  const f = await fixture(t);
  f.afterApply = (deployment) =>
    deployment.spec.template.spec.containers.unshift({ name: 'sidecar', image: 'registry.test/sidecar:fixture' });
  await f.prepare();
  assert.equal((await f.cleanup()).state, 'closed');
});

test('pre-operation failures close only the owned setup lock after fresh health and absence checks', async (t) => {
  for (const step of ['upload', 'create-code', 'rollout', 'after-setup'])
    await t.test(step, async (t) => {
      const f = await fixture(t, step);
      if (step === 'after-setup') await f.prepare();
      else await assert.rejects(f.prepare());
      const endOfSetup = f.events.length;
      assert.equal((await f.cleanup()).state, 'closed');
      assert.equal(f.lockGeneration, undefined);
      const beforeRelease = f.events.slice(endOfSetup, f.events.indexOf('release'));
      for (const check of ['assert-owner', 'operation-registry', 'actor-job', 'actor-pods'])
        assert.ok(beforeRelease.includes(check), `Missing cleanup check: ${check}`);
      assert.equal(f.events.at(-1), 'lock-absent');
      assert.equal((await f.cleanup()).state, 'closed');
      assert.equal(f.events.filter((event) => event === 'release').length, 1);
      assert.equal(
        f.events.filter((event) => event === 'apply').length,
        ['rollout', 'after-setup'].includes(step) ? 1 : 0,
      );
    });
});

test('unknown acquire or apply acknowledgements retain the setup lock without replay', async (t) => {
  for (const step of ['acquire', 'apply', 'applied-but-unacknowledged'])
    await t.test(step, async (t) => {
      const f = await fixture(t, step === 'applied-but-unacknowledged' ? undefined : step);
      f.loseApplyAcknowledgement = step === 'applied-but-unacknowledged';
      await assert.rejects(f.prepare());
      await assert.rejects(f.cleanup(), (error) => {
        assert.match(setupCause(error).message, /uncertain/);
        return true;
      });
      assert.ok(!f.events.includes('release'));
      assert.equal(f.events.filter((event) => event === 'acquire').length, 1);
      assert.ok(f.events.filter((event) => event === 'apply').length <= 1);
      if (step === 'applied-but-unacknowledged') assert.equal(f.updated, true);
      assert.ok(f.privateEvidence.some((item) => item.name.endsWith('setup-closure-failure.json')));
    });
});

test('changed ownership, admitted work or unhealthy setup prevents lock release', async (t) => {
  for (const change of [
    'lock',
    'local-execution',
    'deployment-uid',
    'terminating-worker',
    'spec',
    'actor-job',
    'actor-pods',
    'registry',
    'inventory',
    'janitor',
    'writer',
  ])
    await t.test(change, async (t) => {
      const f = await fixture(t, 'rollout');
      await assert.rejects(f.prepare());
      if (change === 'lock') f.lockGeneration = '52';
      if (change === 'local-execution') {
        // The provider may have received a request even if no actor or registry is visible yet.
        const inventory = path.join(path.dirname(f.setupFile), 'inventory');
        await fs.mkdir(inventory);
        await fs.writeFile(path.join(inventory, 'active.lock'), 'uncertain execution');
      }
      if (change === 'deployment-uid') f.deployment.metadata.uid = 'foreign-worker';
      if (change === 'terminating-worker') f.deployment.metadata.deletionTimestamp = new Date().toISOString();
      if (change === 'spec') f.deployment.spec.template.metadata.labels.unreviewed = 'changed';
      if (change === 'actor-job') f.actorJob = { metadata: { uid: 'actor' } };
      if (change === 'actor-pods') f.actorPods = [{ metadata: { uid: 'actor' } }];
      if (change === 'registry') f.admittedRegistry = { data: { record: '{}' } };
      if (change === 'inventory') f.registryContinuation = 'next-page';
      if (change === 'janitor') f.unreadyJanitor = true;
      if (change === 'writer') {
        const receipt = JSON.parse(await fs.readFile(f.setupFile, 'utf8'));
        receipt.writerClosed = false;
        await fs.writeFile(f.setupFile, JSON.stringify(receipt));
      }
      await assert.rejects(f.cleanup(), /setup-closure/);
      assert.ok(!f.events.includes('release'));
      assert.equal(f.events.filter((event) => event === 'apply').length, 1);
    });
});

test('CLI keeps configuration parse errors private and reports a safe phase', async (t) => {
  const f = await fixture(t);
  const sentinel = 's3cret';
  const result = spawnSync(
    process.execPath,
    ['.yarn/releases/yarn-4.17.1.cjs', 'node', 'deploy/studio-server/scripts/prepare-hosted-release.mjs', 'staging'],
    {
      env: { ...process.env, ...f.environment, RIVET_DEPLOYMENT_CONFIGURATION: sentinel },
      encoding: 'utf8',
      windowsHide: true,
    },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /configuration \(setup_failed\)/);
  assert.ok(!(result.stdout + result.stderr).includes(sentinel));
  const diagnostic = await fs.readFile(path.join(path.dirname(f.setupFile), 'preparation-failure.json'), 'utf8');
  assert.ok(diagnostic.includes(sentinel));
});

test('failed private evidence persistence preserves both causes without exposing them publicly', async (t) => {
  const f = await fixture(t);
  f.controlRole.rules = f.controlRole.rules.filter((rule) => !rule.resources.includes('pods'));
  f.failEvidence = true;
  await assert.rejects(f.prepare(), (error) => {
    assert.match(error.message, /permissions \(permission_denied\)/);
    assert.ok(!/forbidden|fixture/.test(error.message));
    assert.ok(error.cause instanceof AggregateError);
    assert.match(error.cause.errors[0].message, /forbidden/);
    assert.match(error.cause.errors[1].message, /evidence failure/);
    return true;
  });
});

test('bad local publication, settings or environment cannot strand the shared lock', async (t) => {
  for (const change of ['source', 'janitor-image', 'service-account', 'routing', 'environment', 'cluster-identity'])
    await t.test(change, async (t) => {
      const f = await fixture(t);
      if (change === 'source') f.publication.sourceSha = 'c'.repeat(40);
      if (change === 'janitor-image') f.publication.janitor.image = 'registry.test/unreviewed:latest';
      if (change === 'service-account')
        f.configuration.janitorServiceAccount = 'janitor@foreign-project.iam.gserviceaccount.com';
      if (change === 'routing') f.configuration.staging.trustedForwardingProxies = [];
      if (change === 'environment') f.configuration.production.context = 'unexpected\nGITHUB_ENV=injection';
      if (change === 'cluster-identity') delete f.configuration.staging.clusterName;
      await assert.rejects(f.prepare());
      assert.deepEqual(f.events, []);
      assert.equal(existsSync(f.jobEnv), false);
    });
});

test('provider failures do not retry mutations or release a lock with uncertain shared changes', async (t) => {
  for (const step of [
    'credentials',
    'cluster-identity',
    'acquire',
    'registries',
    'upload',
    'apply',
    'rollout',
    'janitor-health',
    'janitor-owner',
  ])
    await t.test(step, async (t) => {
      const f = await fixture(t, step);
      await assert.rejects(f.prepare(), (error) => {
        assert.match(error.cause.message, new RegExp(`fixture ${step} failure`));
        return true;
      });
      assert.equal(f.events.filter((e) => !['receipt', 'diagnostic'].includes(e)).at(-1), step);
      assert.equal(f.events.filter((event) => event === step).length, 1);
      assert.ok(!f.events.includes('release'));
      assert.equal(existsSync(f.jobEnv), false);
      if (step === 'credentials')
        assert.equal(f.privateEvidence, undefined, 'No cloud write is allowed before identities are verified');
    });
});

test('a valid-looking context for the wrong cluster stops before locking or Kubernetes writes', async (t) => {
  const f = await fixture(t, 'wrong-cluster');
  await assert.rejects(f.prepare(), (error) => {
    assert.match(error.cause.message, /another cluster/);
    return true;
  });
  assert.deepEqual(
    f.events.filter((e) => !['receipt', 'diagnostic'].includes(e)),
    [
      'credentials',
      'credentials',
      'production-identity',
      'production-identity',
      'production-identity',
      'cluster-identity',
    ],
  );
  assert.equal(existsSync(f.jobEnv), false);
});

test('an unresolved or incomplete staging inventory preserves the existing cleanup worker', async (t) => {
  for (const mode of ['active', 'incomplete', 'malformed'])
    await t.test(mode, async (t) => {
      const f = await fixture(t);
      if (mode === 'active') f.registries = [{ data: { record: JSON.stringify({ phase: 'deleting', closed: true }) } }];
      if (mode === 'malformed') f.registries = [{ data: { record: 'invalid-json' } }];
      if (mode === 'incomplete') f.registryContinuation = 'next';
      await assert.rejects(f.prepare());
      assert.equal(f.events.filter((e) => !['receipt', 'diagnostic'].includes(e)).at(-1), 'registries');
      assert.ok(!f.events.includes('acquire') && !f.events.includes('apply') && !f.events.includes('release'));
      assert.equal((await f.cleanup()).state, 'not-started');
    });
});

test('staging inventory is rechecked under the acquired lock before changing the worker', async (t) => {
  const f = await fixture(t);
  f.afterAcquire = () => {
    f.registries = [{ data: { record: JSON.stringify({ phase: 'running' }) } }];
  };
  await assert.rejects(f.prepare(), /registry/);
  assert.ok(f.events.includes('acquire'));
  assert.equal(f.events.filter((event) => event === 'registries').length, 2);
  assert.ok(!f.events.includes('apply'));
  await assert.rejects(f.cleanup());
  assert.ok(!f.events.includes('release'));
});

test('verified old operations do not block a new worker and startup waits for its first heartbeat', async (t) => {
  const f = await fixture(t);
  f.registries = [
    {
      data: {
        record: JSON.stringify({ cleanupVerified: true, phase: 'cleaned', closed: true, workers: [], processes: [] }),
      },
    },
  ];
  f.pendingHealthReads = 1;
  await f.prepare();
  assert.equal(f.newHealthReads, 2);
});

test('janitor health polling has a deadline and never retries denied reads', async () => {
  const settings = { clusterUid: 'cluster' };
  let elapsed = 0;
  const budgets = [];
  await assert.rejects(
    waitForStagingJanitor(
      async (_resource, _name, remaining) => {
        budgets.push(remaining);
        assert.ok(budgets.length <= 2, 'No third read is allowed');
        elapsed += 30_000;
        return null;
      },
      settings,
      'driver',
      { intervalMs: 1, now: () => elapsed, monotonic: () => elapsed },
    ),
    /not freshly healthy/,
  );
  assert.deepEqual(budgets, [60_000, 30_000]);
  let reads = 0;
  await assert.rejects(
    waitForStagingJanitor(
      async () => {
        reads++;
        throw new Error('fixture denied read');
      },
      settings,
      'driver',
    ),
    /denied read/,
  );
  assert.equal(reads, 1);
  let clock = 1000;
  assert.equal(
    await observeStagingJanitor(
      async (resource) => {
        if (resource === 'configmaps')
          return {
            data: {
              health: JSON.stringify({
                clusterUid: 'cluster',
                driverDigest: 'driver',
                podName: 'janitor',
                podUid: 'uid',
                observedAt: 1000,
              }),
            },
          };
        clock += 60000;
        return {
          metadata: { uid: 'uid' },
          status: { phase: 'Running', conditions: [{ type: 'Ready', status: 'True' }] },
        };
      },
      settings,
      'driver',
      () => clock,
    ),
    undefined,
    'Health that expires during the Pod read cannot admit an operation',
  );
});

test('a fresh janitor observation cannot pass at the elapsed deadline, including after a clock correction', async () => {
  let elapsed = 0;
  const budgets = [];
  const read = setupKubernetes(
    { context: 'staging', controlNamespace: 'control' },
    '/kubeconfig',
    (_bin, args, _env, ms) => {
      budgets.push(ms);
      if (args.includes('configmaps')) {
        elapsed = 59_000;
        return JSON.stringify({
          data: {
            health: JSON.stringify({
              clusterUid: 'cluster',
              driverDigest: 'driver',
              observedAt: 1000,
              podName: 'janitor',
              podUid: 'uid',
            }),
          },
        });
      }
      elapsed = 60_000;
      return JSON.stringify({
        metadata: { uid: 'uid' },
        status: { phase: 'Running', conditions: [{ type: 'Ready', status: 'True' }] },
      });
    },
  );
  await assert.rejects(
    waitForStagingJanitor(
      (resource, name, ms) => read(resource, name, undefined, undefined, ms),
      { clusterUid: 'cluster' },
      'driver',
      { now: () => (elapsed === 0 ? 60_000 : 1000), monotonic: () => elapsed },
    ),
    /not freshly healthy/,
  );
  assert.deepEqual(budgets, [60_000, 1000]);
});

for (const profile of [
  'legacy',
  'legacy-observer',
  'one-proxy',
  'wrong-hash',
  'mixed-policy',
  'execution',
  'execution-mismatch',
  'recording',
  'recording-mismatch',
  'recording-proxy',
  'recording-proxy-mismatch',
  'recording-access-denied',
])
  test(`production preparation preserves its pinned installation and rejects target drift: ${profile}`, async (t) => {
    const f = await fixture(t),
      directory = path.dirname(f.jobEnv);
    f.configuration.installationUri = 'gs://fixture-evidence/installation.json#17';
    const installation = {
      valuesBase64: Buffer.from(
        JSON.stringify(
          profile === 'legacy'
            ? { fixture: true }
            : {
                replicaCount: { proxy: 1, execution: 2 },
                autoscaling: { proxy: { minReplicas: 1 }, execution: { minReplicas: 2 } },
                availability: { topologySpread: { minDomains: profile === 'mixed-policy' ? 2 : 1 } },
                resources: { execution: { requests: { cpu: '2', memory: '4Gi' } } },
                publishedExecutionAdmission: {
                  mode: 'enforce',
                  maxActiveRunsPerPod: profile === 'execution-mismatch' ? 4 : 32,
                },
              },
        ),
      ).toString('base64'),
      adapters: {
        backup: Buffer.from('export const fixture = "backup";').toString('base64'),
        acceptance: Buffer.from('export const fixture = "acceptance";').toString('base64'),
      },
      policy: { observerLifecycle: 'durable-v1', backup: {}, acceptance: {} },
    };
    if (profile === 'legacy-observer') delete installation.policy.observerLifecycle;
    const valuesText = Buffer.from(installation.valuesBase64, 'base64').toString();
    if (profile.startsWith('recording'))
      installation.recordingTransition = {
        protocol: 1,
        storageIdentity: 'a'.repeat(64),
        identity: {
          ...Object.fromEntries(
            ['context', 'namespace', 'release', 'namespaceUid'].map((key) => [key, f.configuration.production[key]]),
          ),
          ...(profile === 'recording-mismatch' ? { namespaceUid: 'foreign' } : {}),
        },
        settings: {
          databaseUrl: { value: 'postgres://fixture/db' },
          encryptionKey: { value: 'private-recording-key-sentinel' },
          sslMode: 'require',
        },
      };
    const proxyBytes = 'owned-pinned-proxy-fixture';
    if (profile.startsWith('recording-proxy'))
      installation.recordingTransition.proxy = {
        source: 'gs://fixture-tools/cloud-sql-proxy#12',
        sha256: `sha256:${createHash('sha256')
          .update(profile.endsWith('mismatch') ? 'wrong' : proxyBytes)
          .digest('hex')}`,
        instance: 'fixture:region:database',
        port: 15432,
        databaseHost: 'database.example.test',
        databasePort: 5432,
        sslMode: 'disable',
      };
    if (profile.startsWith('execution'))
      f.configuration.production.executionProfile = {
        minReplicas: 2,
        maxActiveRunsPerPod: 32,
        requests: { cpu: '2', memory: '4Gi' },
      };
    if (profile !== 'legacy') {
      f.configuration.production.proxyMinimum = 1;
      f.configuration.production.valuesDigest =
        profile === 'wrong-hash'
          ? `sha256:${'0'.repeat(64)}`
          : `sha256:${createHash('sha256').update(valuesText).digest('hex')}`;
    }
    const environment = {
      GITHUB_REF: 'refs/heads/main',
      GITHUB_RUN_ID: '123',
      GITHUB_RUN_ATTEMPT: '1',
      RUNNER_TEMP: directory,
      GITHUB_ENV: f.jobEnv,
      RIVET_DEPLOYMENT_CONFIGURATION: JSON.stringify(f.configuration),
    };
    const commands = [],
      diagnostics = [];
    const preparation = prepareHostedRelease('production', {
      environment,
      cloudEvidence: ({ bucket, prefix }) => {
        assert.equal(bucket, f.configuration.evidenceBucket);
        assert.equal(prefix, 'production');
        return {
          acquire: () => assert.fail('Production preparation must not acquire a deployment or staging lock'),
          put: async (name, bytes) => diagnostics.push({ name, value: JSON.parse(bytes) }),
        };
      },
      run: (bin, args, commandEnvironment) => {
        if (bin === 'whoami') return 'fixture,S-1-5-21-123-456-789-1001';
        if (bin === 'icacls') {
          assert.ok(args.includes('/inheritance:r'));
          return '';
        }
        assert.equal(bin, 'gcloud');
        commands.push(args);
        if (args.includes('get-credentials')) {
          assert.equal(commandEnvironment.RIVET_DEPLOYMENT_CONFIGURATION, undefined);
          if (profile === 'recording-access-denied') throw Error('fixture private production permission denied');
        } else {
          assert.deepEqual(args.slice(0, 2), ['storage', 'cp']);
          if (args[2] === f.configuration.installationUri) writeFileSync(args[3], JSON.stringify(installation));
          else {
            assert.equal(args[2], installation.recordingTransition.proxy.source);
            writeFileSync(args[3], proxyBytes);
          }
        }
        return '';
      },
    });
    if (
      [
        'legacy-observer',
        'wrong-hash',
        'mixed-policy',
        'execution-mismatch',
        'recording-mismatch',
        'recording-proxy-mismatch',
        'recording-access-denied',
      ].includes(profile)
    ) {
      await assert.rejects(preparation, (error) => {
        assert.ok(!error.message.includes('fixture private production permission denied'));
        return true;
      });
      assert.equal(diagnostics.length, 1, 'Production setup failures must outlive the ephemeral runner');
      assert.equal(diagnostics[0].name, 'setup/123-1/preparation-failure.json');
      assert.equal(diagnostics[0].value.phase, 'production-installation');
      if (profile === 'recording-access-denied') {
        assert.equal(diagnostics[0].value.code, 'permission_denied');
        assert.match(JSON.stringify(diagnostics[0].value), /fixture private production permission denied/);
      }
      await assert.rejects(fs.stat(path.join(directory, 'rivet-production/values.json')), { code: 'ENOENT' });
      return;
    }
    await preparation;
    assert.deepEqual(diagnostics, [], 'Successful preparation must not upload failure evidence');
    if (profile === 'one-proxy')
      assert.match(await fs.readFile(f.jobEnv, 'utf8'), /^RIVET_QUALIFICATION_PRODUCTION_PROXY_MINIMUM=1$/m);
    assert.equal(commands.length, profile === 'recording-proxy' ? 3 : 2);
    const job = path.join(directory, 'rivet-production');
    assert.equal(await fs.readFile(path.join(job, 'values.json'), 'utf8'), valuesText);
    assert.equal(await fs.readFile(path.join(job, 'backup.mjs'), 'utf8'), 'export const fixture = "backup";');
    const policy = JSON.parse(await fs.readFile(path.join(job, 'policy.json'), 'utf8'));
    assert.equal(policy.backup.script, 'backup.mjs');
    assert.equal(policy.acceptance.script, 'acceptance.mjs');
    assert.equal(environment.RIVET_DEPLOYMENT_CONFIGURATION, undefined);
    if (profile.startsWith('recording')) {
      const exported = await fs.readFile(f.jobEnv, 'utf8');
      assert.ok(!exported.includes('private-recording-key-sentinel'));
      assert.match(exported, /RIVET_RECORDING_TRANSITION_CONFIGURATION=.*recording-transition.json/);
      const config = JSON.parse(await fs.readFile(path.join(job, 'recording-transition.json'), 'utf8'));
      assert.equal(config.installationReference, f.configuration.installationUri);
      assert.equal(config.settings.encryptionKey.value, 'private-recording-key-sentinel');
      if (config.proxy) {
        assert.equal(path.dirname(config.proxy.executable), job);
        assert.equal(await fs.readFile(config.proxy.executable, 'utf8'), proxyBytes);
      }
    }
  });

test('hosted staging carries the reviewed proxy minimum without changing its production identity', async (t) => {
  const f = await fixture(t);
  f.configuration.production.proxyMinimum = 1;
  await f.prepare();
  const job = await fs.readFile(f.jobEnv, 'utf8');
  assert.match(job, /^RIVET_QUALIFICATION_PRODUCTION_PROXY_MINIMUM=1$/m);
  assert.match(job, /^RIVET_QUALIFICATION_PRODUCTION_VALUES_SHA256=sha256:b{64}$/m);
});

test('hosted preparation carries separate execution profiles in the protected input and actor package', async (t) => {
  const f = await fixture(t);
  f.configuration.production.executionProfile = {
    minReplicas: 2,
    maxActiveRunsPerPod: 32,
    requests: { cpu: '2', memory: '4Gi' },
  };
  f.configuration.staging.executionProfile = {
    minReplicas: 1,
    maxActiveRunsPerPod: 4,
    requests: { cpu: '500m', memory: '1Gi' },
  };
  f.configuration.staging.qualificationSuite = 'focused';
  f.configuration.staging.hostname = 'persistent.qualification.example.test';
  f.configuration.staging.retainedApplication = {
    protocol: 2,
    namespace: 'rivet-staging-persistent',
    recordName: 'rivet-staging-application',
  };
  await f.prepare();
  const job = await fs.readFile(f.jobEnv, 'utf8');
  assert.match(job, /^RIVET_QUALIFICATION_PRODUCTION_EXECUTION_PROFILE=.*"maxActiveRunsPerPod":32/m);
  const settings = JSON.parse(
    await fs.readFile(path.join(path.dirname(f.setupFile), 'package/driver/settings.json'), 'utf8'),
  );
  assert.deepEqual(settings.executionProfile, f.configuration.staging.executionProfile);
  const invalid = await fixture(t);
  invalid.configuration.production.executionProfile = f.configuration.staging.executionProfile;
  await assert.rejects(invalid.prepare(), (e) => /two workers/.test(setupCause(e).message));
  assert.deepEqual(invalid.events, []);
});

test('hosted staging carries an explicit surge target and rejects a mismatched steady policy before setup', async (t) => {
  const f = await fixture(t);
  f.configuration.production.executionPoolCapacity = { maxSurgeReplicas: 7, maxConnections: 305 };
  f.configuration.staging.policy = { ...f.configuration.staging.policy, maxReplicas: 7, maxSurgeReplicas: 7 };
  await f.prepare();
  const job = await fs.readFile(f.jobEnv, 'utf8');
  assert.match(
    job,
    /RIVET_QUALIFICATION_PRODUCTION_EXECUTION_POOL_CAPACITY=\{"maxConnections":305,"maxSurgeReplicas":7\}/,
  );
  const invalid = await fixture(t);
  invalid.configuration.production.executionPoolCapacity = { maxSurgeReplicas: 7, maxConnections: 305 };
  await assert.rejects(invalid.prepare(), (error) => /Staging policy must match/.test(error.cause?.message));
});

for (const minimum of [0, 3, '1', null])
  test(`hosted staging rejects invalid reviewed proxy minimum ${JSON.stringify(minimum)} before provider access`, async (t) => {
    const f = await fixture(t);
    f.configuration.production.proxyMinimum = minimum;
    await assert.rejects(f.prepare());
    assert.deepEqual(f.events, []);
  });
