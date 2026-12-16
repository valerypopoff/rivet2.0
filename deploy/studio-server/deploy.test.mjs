import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { parse, parseAllDocuments, stringify } from 'yaml';
import {
  installation,
  prepareProductionSmoke,
  schemaBaseline,
  deploy,
  stagedRelease,
  stagedCandidate,
  requirePredecessor,
  stagingValues,
  upgradeAndSmoke,
} from './deploy.mjs';
import { resolveImages, services, validateImages } from './images.mjs';
import { withEditor } from './editor-handoff.mjs';

const sha = 'a'.repeat(40);
const predecessor = 'b'.repeat(40);
const helm =
  process.env.HELM_BIN ??
  (process.platform === 'win32' ? '.data/tools/helm/v3.20.1/win32-x64/windows-amd64/helm.exe' : 'helm');
// test-style: fixture-read: vary the archived production overlay independently from the workflow checkout.
const productionOverlay = () =>
  parse(fs.readFileSync('deploy/studio-server/installations/production.values.yaml', 'utf8'));
const images = Object.fromEntries(
  services.map((name) => [
    name,
    { repository: `ghcr.io/valerypopoff/rivet2.0-studio-server/${name}`, digest: `sha256:${'c'.repeat(64)}` },
  ]),
);

test('image resolution requires a successful exact-SHA main build and immutable service images', () => {
  const manifest = { formatVersion: 1, sha, images, schema: { current: 25, rollbackMinimum: 23 } };
  assert.equal(validateImages(manifest, sha), manifest);
  assert.throws(() => validateImages(manifest, predecessor), /another commit/);
  assert.throws(
    () => validateImages({ ...manifest, images: { ...images, api: { ...images.api, digest: 'latest' } } }, sha),
    /Missing api digest/,
  );
  assert.throws(
    () =>
      resolveImages(sha, 'unused', {
        repository: 'owner/repo',
        command: () =>
          JSON.stringify({
            workflow_runs: [
              { head_sha: sha, head_branch: 'develop', conclusion: 'success', status: 'completed', event: 'push' },
            ],
          }),
      }),
    /No successful main build.yml/,
  );
});

test('a schema expansion leaves the predecessor able to serve after an atomic rollback', () => {
  const current = {
    sha: predecessor,
    values: {
      images,
      ha: { rolloutStrategy: 'RollingUpdate' },
      workflowSchema: { compatibility: { minimumVersion: 25, maximumVersion: 25 } },
      release: { production: { mode: 'simple' } },
    },
  };
  assert.equal(schemaBaseline(current, {}, { current: 25, rollbackMinimum: 23 }), undefined);
  const baseline = schemaBaseline(current, { images: {}, ha: {} }, { current: 26, rollbackMinimum: 23 });
  assert.deepEqual(baseline.workflowSchema.compatibility, { minimumVersion: 25, maximumVersion: 26 });
  assert.equal(baseline.workflowSchema.migrationJob.enabled, false);
  assert.deepEqual(baseline.images, images);
  assert.equal(baseline.release.production.sourceSha, predecessor);
  assert.throws(() => schemaBaseline(current, {}, { current: 26, rollbackMinimum: 26 }), /maintenance release/);
});

test('fresh staging initializes the predecessor schema even when its production hook was disabled', () => {
  const production = {
    images,
    ha: {},
    resources: { execution: { requests: { cpu: '2', memory: '4Gi' } } },
    release: { production: { database: { managedWorkflowSchemaVersion: 25 } } },
    workflowSchema: { compatibility: { minimumVersion: 25, maximumVersion: 25 }, migrationJob: { enabled: false } },
    appSettings: { legacyImport: {} },
    env: {},
    legacyRestore: { size: '64Gi', storageClassName: 'standard' },
    vault: { enabled: false, secretPath: 'private/production' },
  };
  const { values: config, support } = installation('staging');
  const original = structuredClone(production);
  const staged = stagingValues(production);
  assert.deepEqual(production, original);
  assert.deepEqual(staged.vault, { enabled: false });
  assert.deepEqual(staged.legacyRestore, { size: '64Gi', storageClassName: 'standard-rwo' });
  assert.equal(staged.autoscaling.execution.enabled, true);
  assert.deepEqual(staged.resources.execution.requests, { cpu: '1', memory: '4Gi' });
  assert.equal(staged.workflowSchema.migrationJob.enabled, true);
  assert.equal(production.workflowSchema.migrationJob.enabled, false);
  assert.deepEqual(staged.images, images);
  assert.equal(staged.postgres.host, 'staging-postgres');
  assert.equal(config.objectStorage.accessKeySecretKey, staged.objectStorage.accessKeySecretKey);
  assert.equal(config.objectStorage.secretKeySecretKey, staged.objectStorage.secretKeySecretKey);
  const resources = parseAllDocuments(support).map((document) => document.toJS());
  const pod = (name) =>
    resources.find((resource) => resource.kind === 'Deployment' && resource.metadata.name === name).spec.template.spec;
  assert.ok(pod('staging-postgres').containers[0].args.includes(`max_connections=${config.postgres.maxConnections}`));
  const policy = resources.find((r) => r.kind === 'HealthCheckPolicy');
  const route = resources.find((r) => r.kind === 'HTTPRoute');
  assert.equal(policy.spec.targetRef.name, route.spec.rules[0].backendRefs[0].name);
  assert.equal(policy.spec.default.config.httpHealthCheck.requestPath, '/__rivet_auth/prompt');
  const minio = pod('staging-minio');
  assert.equal(minio.securityContext.fsGroup, 101);
  assert.equal(minio.initContainers[0].image, minio.containers[0].image);
  const credentials = minio.containers[0].env.map((entry) => entry.valueFrom.secretKeyRef.key);
  assert.deepEqual(credentials, [config.objectStorage.accessKeySecretKey, config.objectStorage.secretKeySecretKey]);
});

const candidate = { formatVersion: 1, sha, images, schema: { current: 25, rollbackMinimum: 23 } };
const repository = 'owner/repo';
const workflowEnv = {
  GITHUB_ACTIONS: 'true',
  GITHUB_REF: 'refs/heads/main',
  GITHUB_RUN_ID: '42',
  GITHUB_REPOSITORY: repository,
  GITHUB_SHA: 'f'.repeat(40),
  GITHUB_WORKFLOW_REF: repository + '/.github/workflows/deploy-studio-server.yml@refs/heads/main',
};

test('production uses the staged manifest in this run and rechecks the installed revision', () => {
  const current = { sha: predecessor, revision: 103 };
  const staged = stagedRelease(candidate, current, workflowEnv);
  const env = { ...workflowEnv, RIVET_STAGED: JSON.stringify(staged) };
  assert.deepEqual(stagedCandidate(sha, env).candidate, candidate);
  requirePredecessor(staged, current);
  assert.throws(() => requirePredecessor(staged, { ...current, revision: 105 }), /Production changed/);
  assert.throws(() => requirePredecessor(staged, { ...current, sha }), /Production changed/);
  assert.throws(() => stagedCandidate(predecessor, env), /another commit/);
  assert.throws(() => stagedCandidate(sha, { ...env, GITHUB_RUN_ID: '43' }), /another workflow run/);
  assert.throws(() => stagedCandidate(sha, { ...env, GITHUB_SHA: sha }), /another workflow revision/);
  assert.throws(() => stagedCandidate(sha, workflowEnv), /Staging must succeed/);
  assert.throws(() => stagedCandidate(sha, { ...env, GITHUB_ACTIONS: '' }), /protected/);
});

function buildRuns(workflow) {
  return [
    {
      id: 7,
      head_sha: sha,
      head_branch: 'main',
      event: 'push',
      status: 'completed',
      conclusion: 'success',
      path: '.github/workflows/' + workflow,
      head_repository: { full_name: repository },
    },
  ];
}

function installedBackend(images) {
  return parse(
    execFileSync(
      helm,
      [
        'template',
        'rivet',
        'deploy/studio-server/helm',
        '-f',
        'deploy/studio-server/installations/production.values.yaml',
        '-f',
        '-',
        '--show-only',
        'templates/backend-statefulset.yaml',
      ],
      { input: stringify({ images }), encoding: 'utf8' },
    ),
  );
}

test('an editor handoff fails closed and only cleans up a Job created by this run', async () => {
  const backend = installedBackend(images);
  for (const [failure, expected, message = failure] of [
    ['create', ['get', 'create']],
    ['wait', ['get', 'create', 'wait', 'wait', 'delete']],
    ['helm', ['get', 'create', 'wait', 'helm', 'wait', 'delete']],
    ['primary', ['get', 'create', 'wait', 'helm', 'wait']],
    ['terminating', ['get', 'create', 'wait', 'helm', 'wait'], /primary.*terminating/i],
    ['both', ['get', 'create', 'wait', 'helm', 'wait'], /helm.*primary/i],
  ]) {
    const calls = [];
    const command = async (_, args) => {
      const verb = args[4];
      calls.push(verb);
      if (verb === 'get') return JSON.stringify({ items: [backend] });
      if (args[5].startsWith('pod/')) {
        assert.ok(args.includes('--for=condition=Ready'));
        assert.equal(args[args.indexOf('-o') + 1], 'jsonpath={.metadata.deletionTimestamp}');
        if (failure === 'primary' || failure === 'both') throw Error('primary');
        return failure === 'terminating' ? '2026-12-16T01:02:03Z' : '';
      }
      if (verb === failure) throw Error(verb);
      return '';
    };
    await assert.rejects(
      withEditor({ command, release: 'rivet', namespace: 'rivet', context: 'test', minutes: 15 }, async () => {
        calls.push('helm');
        if (failure === 'helm' || failure === 'both') throw Error('helm');
      }),
      { message },
    );
    assert.deepEqual(calls, expected);
  }
});

test('one run stages the real predecessor, then backs up and deploys the same images after approval', async (t) => {
  // test-style: fixture-read: synthesize the Helm get values --all response from chart defaults.
  const defaults = parse(fs.readFileSync('deploy/studio-server/helm/values.yaml', 'utf8'));
  const previousImages = { ...images, api: { ...images.api, digest: 'sha256:' + 'd'.repeat(64) } };
  const current = {
    ...defaults,
    images: previousImages,
    publishedExecutionAdmission: { mode: 'enforce', maxActiveRunsPerPod: 32 },
    podAnnotations: { 'old-default': 'stale' },
    ha: { ...defaults.ha, rolloutStrategy: 'RollingUpdate' },
    release: {
      production: {
        enabled: true,
        mode: 'simple',
        sourceSha: predecessor,
        database: { managedWorkflowSchemaVersion: 25 },
      },
    },
  };
  const events = [];
  let revision = 103;
  let approved = false;
  let backupAllowed = false;
  let cluster;
  let stagingInstall;
  let proxy;
  let smokeName;
  const backend = installedBackend(previousImages);
  const command = (binary, args, options) => {
    if (binary === 'gh') {
      if (args[0] === 'run') {
        assert.equal(args[1], 'download');
        events.push('download');
        fs.writeFileSync(path.join(args.at(-1), 'images.json'), JSON.stringify(candidate));
        return '';
      }
      assert.equal(args[0], 'api');
      assert.equal(args.length, 2);
      if (args[1].endsWith('/environments/rivet-production'))
        return JSON.stringify({ protection_rules: approved ? [{ type: 'required_reviewers', reviewers: [{}] }] : [] });
      return JSON.stringify({ workflow_runs: buildRuns(args[1].split('/workflows/')[1].split('/')[0]) });
    }
    if (binary === 'git' && args[0] === 'archive') {
      assert.equal(args.includes('deploy/studio-server/installations/production.values.yaml'), args.includes(sha));
    }
    if (binary === 'tar') {
      const chart = path.join(args.at(-1), 'deploy/studio-server/helm');
      fs.mkdirSync(chart, { recursive: true });
      fs.writeFileSync(path.join(chart, 'values.yaml'), stringify(defaults));
      if (path.basename(args.at(-1)) === sha) {
        const overlay = productionOverlay();
        overlay.publishedExecutionAdmission.maxActiveRunsPerPod = 24;
        fs.mkdirSync(path.join(chart, '../installations'));
        fs.writeFileSync(path.join(chart, '../installations/production.values.yaml'), stringify(overlay));
      }
    }
    if (binary === 'helm') {
      if (args[0] === 'get') return JSON.stringify(current);
      if (args[0] === 'history') return JSON.stringify([{ revision, status: 'deployed' }]);
      if (args[0] === 'upgrade') {
        const fresh = args.includes('--install');
        const file = args[args.indexOf(fresh ? '-f' : '--values') + 1];
        const release = parse(fs.readFileSync(file, 'utf8'));
        assert.deepEqual(release.images, fresh ? previousImages : images);
        assert.ok(args.includes('--atomic') && args.includes('--wait'));
        assert.equal(args[args.indexOf('--timeout') + 1], cluster === 'rivet-staging' ? '15m' : '40m');
        if (fresh) {
          stagingInstall = release;
          assert.equal(release.publishedExecutionAdmission.maxActiveRunsPerPod, 32);
          assert.equal(release.podAnnotations['old-default'], 'stale');
        } else {
          const staging = cluster === 'rivet-staging';
          const { namespace, release: name } = installation(staging ? 'staging' : 'production');
          const manifest = execFileSync(
            helm,
            ['template', name, 'deploy/studio-server/helm', '-n', namespace, '--is-upgrade', '-f', file],
            { encoding: 'utf8' },
          );
          const documents = parseAllDocuments(manifest)
            .map((doc) => doc.toJS())
            .filter(Boolean);
          const worker = documents.find(
            (doc) => doc.kind === 'StatefulSet' && doc.metadata.labels['app.kubernetes.io/component'] === 'execution',
          );
          const container = worker.spec.template.spec.containers[0];
          assert.equal(
            container.env.find((entry) => entry.name === 'RIVET_DEPLOYMENT_PUBLISHED_EXECUTION_MAX_ACTIVE_RUNS').value,
            '24',
          );
          assert.doesNotMatch(manifest, /old-default/);
          assert.equal(worker.spec.replicas, staging ? 1 : 2);
          assert.equal(container.resources.requests.cpu, staging ? '1' : '2');
          assert.equal(container.lifecycle.preStop.exec.command.at(-1), staging ? 'sleep 5' : 'sleep 120');
          if (staging) {
            assert.match(manifest, /staging-postgres/);
            assert.doesNotMatch(manifest, /rivet-db-password|rivet-shared-key|rivet-storage/);
          } else {
            proxy = documents.find(
              (doc) => doc.kind === 'Service' && doc.metadata.labels?.['app.kubernetes.io/component'] === 'proxy',
            );
          }
        }
        if (cluster === 'rivet-staging') {
          for (const key of ['replicaCount', 'lifecycle', 'autoscaling', 'rollout'])
            assert.deepEqual(release[key], stagingInstall[key]);
          assert.equal(release.autoscaling.execution.maxReplicas, 1);
          assert.equal(release.lifecycle.terminationGracePeriodSeconds, 150);
          assert.equal(release.rollout.minReadySeconds, 10);
        }
        events.push(fresh ? 'predecessor' : cluster + ' upgrade');
      }
    }
    if (binary === 'gcloud') {
      if (args[0] === 'container') cluster = args[3];
      if (args[0] === 'sql' && args[2] === 'create') {
        assert.equal(args[args.indexOf('--instance') + 1], 'rivet-and-support-db');
        assert.ok(!args.includes('--async'));
        if (!backupAllowed) throw Error('Backup failed');
        events.push('backup');
      }
      if (args[0] === 'sql' && args[2] === 'list') return '1234';
      assert.notEqual(args[0], 'secrets');
    }
    if (binary === 'kubectl') {
      if (args[0] === 'config') return cluster;
      if (options?.background) {
        const namespace = cluster === 'rivet-staging' ? 'rivet-staging-app' : 'rivet';
        assert.deepEqual(args.slice(0, 4), ['--context', cluster, '-n', namespace]);
        if (args[5] === `job/${smokeName}`) {
          events.push(args[4] + ' smoke');
          if (args[4] === 'get')
            return JSON.stringify({
              metadata: { name: smokeName, uid: 'smoke-uid' },
              status: { conditions: [{ type: 'Complete', status: 'True' }] },
            });
          assert.equal(args[4], 'logs');
          return 'Smoke passed';
        }
        if (args[4] === 'get') {
          backend.metadata.namespace = namespace;
          return JSON.stringify({ items: [backend] });
        }
        if (args[4] === 'create') {
          const job = JSON.parse(options.input);
          assert.equal(job.kind, 'Job');
          assert.equal(job.metadata.namespace, namespace);
          if (job.metadata.name.startsWith('rivet-smoke-')) {
            assert.equal(cluster, 'rivet-cluster');
            smokeName = job.metadata.name;
            const pod = job.spec.template.spec;
            assert.equal(job.spec.backoffLimit, 0);
            assert.equal(job.spec.podReplacementPolicy, 'Failed');
            assert.ok(job.spec.activeDeadlineSeconds > 300);
            assert.ok(job.spec.ttlSecondsAfterFinished > job.spec.activeDeadlineSeconds + 60);
            assert.equal(pod.automountServiceAccountToken, false);
            assert.equal(pod.restartPolicy, 'Never');
            const [container] = pod.containers;
            assert.equal(container.image, `${images.api.repository}@${images.api.digest}`);
            assert.deepEqual(container.env, [
              { name: 'RIVET_SMOKE_KEY', valueFrom: { secretKeyRef: { name: 'rivet-shared-key', key: 'RIVET_KEY' } } },
            ]);
            assert.equal(proxy.spec.ports[0].port, 80);
            assert.deepEqual(container.args, ['--base-url', 'http://' + proxy.metadata.name, '--echo']);
            events.push('create smoke');
            return 'smoke-uid';
          }
          assert.ok(job.spec.activeDeadlineSeconds > (cluster === 'rivet-staging' ? 30 : 80) * 60);
          const { metadata, spec } = job.spec.template;
          assert.deepEqual(metadata, backend.spec.template.metadata);
          assert.equal(spec.hostname, backend.metadata.name + '-1');
          assert.equal(spec.subdomain, backend.spec.serviceName);
          assert.ok(!spec.volumes.some((volume) => volume.persistentVolumeClaim));
          const [container] = spec.containers;
          assert.ok(container.image.endsWith(previousImages.api.digest));
          assert.deepEqual(container.readinessProbe, backend.spec.template.spec.containers[0].readinessProbe);
          const env = Object.fromEntries(container.env.map(({ name, value }) => [name, value]));
          assert.equal(env.RIVET_POD_NAME, spec.hostname);
          assert.equal(env.RIVET_RUNNER_SLOT_ID, spec.hostname);
          assert.equal(env.RIVET_RUNTIME_LIBRARIES_JOB_WORKER_ENABLED, 'false');
          assert.equal(env.RIVET_MANAGED_MAINTENANCE_ENABLED, 'false');
          assert.equal(env.RIVET_REFERENCE_RECOVERY_ENABLED, '0');
          events.push('start editor');
        } else {
          events.push(args.slice(4, 6).join(' '));
        }
        return '';
      }
      if (args.includes('delete')) {
        assert.equal(cluster, 'rivet-staging');
        assert.ok(args.includes('rivet-staging-app'));
        if (args.includes('--all')) {
          const resources = args[args.indexOf('delete') + 1].split(',');
          for (const kind of ['pvc', 'secrets', 'deployments', 'statefulsets', 'jobs'])
            assert.ok(resources.includes(kind));
          events.push(cluster + ' reset');
        }
      }
      if (args.includes('create')) {
        assert.equal(cluster, 'rivet-staging');
        assert.equal(options.quiet, true);
        const secret = JSON.parse(options.input);
        assert.equal(secret.metadata.name, 'rivet-staging');
        assert.match(secret.stringData.encryptionKey, /^[a-f0-9]{64}$/);
        assert.notEqual(secret.stringData.RIVET_KEY, secret.stringData.postgresPassword);
      }
      if (cluster === 'rivet-cluster') assert.ok(!args.some((a) => ['apply', 'create', 'patch', 'delete'].includes(a)));
      if (args.includes('secret')) {
        assert.equal(cluster, 'rivet-staging');
        return JSON.stringify({ data: { RIVET_KEY: Buffer.from('fixture').toString('base64') } });
      }
    }
    return '';
  };
  const original = { id: 'staging-project', version: '1' };
  const smokeTest = async ({ key, seed, publication, verifyEcho, readinessTimeoutMs }) => {
    assert.equal(key, 'fixture');
    assert.equal(Boolean(seed), events.at(-1) === 'predecessor');
    assert.deepEqual(publication, !seed && cluster === 'rivet-staging' ? original : undefined);
    assert.equal(readinessTimeoutMs, 300_000);
    events.push(cluster + (verifyEcho ? ' smoke with echo' : ' smoke'));
    if (seed) return { publication: original };
  };
  const warnings = t.mock.method(console, 'warn', () => {});
  const fetcher = async (url, options) => {
    if (cluster === 'rivet-cluster') {
      assert.equal(url.origin, installation('production').url);
      assert.equal(options.redirect, 'manual');
      assert.equal(options.headers, undefined);
      assert.equal(options.method ?? 'GET', 'GET');
      assert.ok(options.signal);
      events.push('public ' + url.pathname);
      if (url.pathname === '/readyz')
        return new Response('private body', {
          status: 403,
          headers: { 'cf-ray': '123-TEST', 'cf-mitigated': 'challenge' },
        });
      throw Error('private network details');
    }
    assert.equal(url.origin, installation('staging').url);
    if (url.pathname === '/__rivet_auth')
      return new Response(null, { status: 204, headers: { 'set-cookie': 'rivet_ui_token=session' } });
    assert.equal(url.pathname, '/api/config');
    return Response.json({ publishedWorkflowsBasePath: '/workflows' });
  };
  const options = { sha, command, test: smokeTest, fetcher };
  const staged = await deploy({ ...options, environment: 'staging', env: workflowEnv });
  const promote = () =>
    deploy({ ...options, environment: 'production', env: { ...workflowEnv, RIVET_STAGED: JSON.stringify(staged) } });
  await assert.rejects(promote(), /reviewer approval/);
  approved = true;
  revision++;
  await assert.rejects(promote(), /Production changed/);
  revision--;
  await assert.rejects(promote(), /Backup failed/);
  backupAllowed = true;
  await promote();
  const handoff = (cluster) => [
    'start editor',
    'wait job/rivet-rivet-ha-backend-editor',
    cluster + ' upgrade',
    'wait pod/rivet-rivet-ha-backend-0',
    'delete job/rivet-rivet-ha-backend-editor',
  ];
  assert.deepEqual(events, [
    'download',
    'rivet-staging reset',
    'predecessor',
    'rivet-staging smoke',
    ...handoff('rivet-staging'),
    'rivet-staging smoke with echo',
    'backup',
    ...handoff('rivet-cluster'),
    'create smoke',
    'get smoke',
    'logs smoke',
    'public /readyz',
    'public /__rivet_auth/prompt',
  ]);
  const messages = warnings.mock.calls.map((call) => call.arguments[0]).join('\n');
  assert.match(messages, /::warning::.*readyz.*403.*challenge.*123-TEST/);
  assert.match(messages, /::warning::.*prompt.*timed out/);
  assert.doesNotMatch(messages, /private/);
});

const localSmoke = (command) =>
  prepareProductionSmoke({
    config: installation('production'),
    context: 'test',
    image: images.api,
    command,
    pollMs: 1,
  });

test('lost Kubernetes replies only retry reads of this smoke Job', async (t) => {
  const warnings = t.mock.method(console, 'warn', () => {});
  const calls = [];
  let metadata;
  let reads = 0;
  const command = (_, args, options) => {
    const verb = args[4];
    if (verb === 'create') {
      metadata = { ...JSON.parse(options.input).metadata, uid: 'original' };
      calls.push([verb, 'job/' + metadata.name]);
      throw Error('create response lost');
    }
    calls.push([verb, args[5]]);
    if (verb === 'logs') throw Error('logs unavailable');
    if (++reads === 1) throw Error('status read lost');
    if (reads === 2) return JSON.stringify({ metadata, status: { active: 1 } });
    return JSON.stringify({ metadata, status: { conditions: [{ type: 'Complete', status: 'True' }] } });
  };
  await localSmoke(command)({ verifyEcho: true });
  assert.deepEqual(
    calls,
    ['create', 'get', 'get', 'get', 'logs'].map((verb) => [verb, 'job/' + metadata.name]),
  );
  assert.match(warnings.mock.calls[0].arguments[0], /Could not confirm creation/);
  assert.match(warnings.mock.calls[1].arguments[0], /Could not read logs/);
});

test('missing or replaced smoke Jobs cannot pass the release check', async () => {
  for (const missing of [true, false]) {
    let name;
    const check = localSmoke((_, args, options) => {
      if (args[4] === 'create') {
        name = JSON.parse(options.input).metadata.name;
        return 'original';
      }
      if (missing) return '';
      return JSON.stringify({
        metadata: { name, uid: 'replacement' },
        status: { conditions: [{ type: 'Complete', status: 'True' }] },
      });
    });
    await assert.rejects(check({ verifyEcho: true }), missing ? /Job missing/ : /Unexpected Job/);
  }
});

test('the standalone smoke Job checks both routes, skips baseline execution and fails on a rejected echo', async (t) => {
  const requests = [];
  const server = createServer((req, res) => {
    requests.push(req.method + ' ' + req.url);
    if (req.headers.authorization !== 'Bearer local') return res.writeHead(401).end();
    if (req.url === '/readyz') return res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}');
    if (req.url === '/__rivet_auth/prompt') return res.writeHead(200, { 'content-type': 'text/html' }).end('login');
    if (req.url === '/__rivet_auth')
      return res.writeHead(204, { 'set-cookie': 'rivet_ui_token=session; HttpOnly' }).end();
    if (req.url === '/workflows/-/release-echo') return res.writeHead(403).end();
    res.setHeader('content-type', 'application/json');
    res.end(
      req.url === '/api/workflows/tree'
        ? '{"folders":[],"projects":[]}'
        : '{"publishedWorkflowsBasePath":"/workflows"}',
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  let metadata;
  let exit;
  const command = async (_, args, options) => {
    if (args[4] === 'create') {
      const job = JSON.parse(options.input);
      assert.notEqual(job.metadata.name, metadata?.name);
      metadata = { ...job.metadata, uid: 'fixture-id' };
      const [container] = job.spec.template.spec.containers;
      // Emulate Kubernetes argument expansion. Run the actual program with
      // just Node, a fixture key and the loopback proxy instead of cluster DNS.
      const [node, ...program] = container.command.map((arg) => arg.replaceAll('$$', '$'));
      assert.equal(node, 'node');
      container.args[1] = `http://127.0.0.1:${server.address().port}`;
      exit = await promisify(execFile)(process.execPath, [...program, ...container.args], {
        env: { RIVET_SMOKE_KEY: 'local' },
        timeout: 10_000,
      }).catch((error) => {
        if (error.code !== 1) throw error;
        return error;
      });
      return metadata.uid;
    }
    assert.equal(args[5], `job/${metadata.name}`);
    if (args[4] === 'logs') return exit.stdout + exit.stderr;
    assert.equal(args[4], 'get');
    return JSON.stringify({
      metadata,
      status: { conditions: [{ type: exit.code ? 'Failed' : 'Complete', status: 'True' }] },
    });
  };
  const check = localSmoke(command);
  await check({ verifyEcho: false });
  const reads = [
    'GET /readyz',
    'GET /__rivet_auth/prompt',
    'POST /__rivet_auth',
    'GET /api/config',
    'GET /api/workflows/tree',
  ];
  assert.deepEqual(requests, reads);
  await assert.rejects(check({ verifyEcho: true }), /Production smoke failed/);
  assert.match(exit.stderr, /HTTP 403/);
  assert.deepEqual(requests, [...reads, ...reads, 'POST /workflows/-/release-echo']);
});

test('a newer red, pending or foreign build cannot authorize images', () => {
  for (const workflow of ['build.yml', 'studio-server-images.yml']) {
    for (const outcome of [{ conclusion: 'failure' }, { status: 'in_progress', conclusion: null }]) {
      const calls = [];
      const command = (...args) => {
        assert.equal(args[0], 'api');
        const name = args.at(-1).split('/workflows/')[1].split('/')[0];
        calls.push(name);
        const runs = buildRuns(name);
        if (name === workflow) runs.push({ ...runs[0], id: 8, ...outcome });
        return JSON.stringify({ workflow_runs: runs });
      };
      assert.throws(() => resolveImages(sha, 'unused', { repository, command }), /No successful main/);
      assert.equal(calls.at(-1), workflow);
    }
  }
  assert.throws(
    () =>
      resolveImages(sha, 'unused', {
        repository,
        command: () =>
          JSON.stringify({
            workflow_runs: [{ ...buildRuns('build.yml')[0], head_repository: { full_name: 'fork/repo' } }],
          }),
      }),
    /No successful main/,
  );
});

test('fresh staging after 25 to 26 rollback initializes version 25, then widens again for the next upgrade', () => {
  const chart = 'deploy/studio-server/helm';
  // test-style: fixture-read: render the installed release defaults and migration Job.
  const defaults = parse(fs.readFileSync(chart + '/values.yaml', 'utf8'));
  const current = {
    sha: predecessor,
    values: { ...defaults, images, workflowSchema: { compatibility: { minimumVersion: 25, maximumVersion: 25 } } },
  };
  const next = { ...productionOverlay(), release: { production: { sourceSha: sha } } };
  const expansion = { current: 26, rollbackMinimum: 23 };
  const rollback = schemaBaseline(current, next, expansion);
  assert.equal(rollback.release.production.chartSourceSha, sha);
  assert.equal(rollback.release.production.imageSchemaVersion, 25);
  const installed = {
    ...defaults,
    ...rollback,
    ha: { ...defaults.ha, ...rollback.ha },
    appSettings: { ...defaults.appSettings, ...rollback.appSettings },
  };
  const rebuilt = stagingValues(installed);
  assert.deepEqual(rebuilt.workflowSchema.compatibility, { minimumVersion: 25, maximumVersion: 25 });
  assert.equal(rebuilt.release.production.database.managedWorkflowSchemaVersion, 25);
  const rendered = execFileSync(helm, ['template', 'rivet', chart, '-n', 'rivet-staging-app', '-f', '-'], {
    encoding: 'utf8',
    input: stringify(rebuilt),
  });
  const resources = parseAllDocuments(rendered)
    .map((doc) => doc.toJS())
    .filter(Boolean);
  const job = resources.find((res) => res.kind === 'Job' && res.metadata.name.endsWith('schema-migration'));
  const workloads = resources.filter((doc) => ['Deployment', 'StatefulSet'].includes(doc.kind));
  assert.equal(workloads.length, 4);
  assert.equal(resources.find((doc) => doc.kind === 'PersistentVolumeClaim').spec.storageClassName, 'standard-rwo');
  for (const workload of workloads) {
    assert.equal(workload.spec.replicas, 1);
    assert.equal(workload.spec.template.spec.terminationGracePeriodSeconds, 150);
  }
  assert.deepEqual(
    resources
      .filter((doc) => doc.kind === 'HorizontalPodAutoscaler')
      .map((doc) => [doc.spec.minReplicas, doc.spec.maxReplicas]),
    [[1, 1]],
  );
  assert.throws(
    () =>
      execFileSync(helm, ['template', 'rivet', chart, '-n', 'rivet', '-f', '-'], {
        input: stringify(rebuilt),
        stdio: 'pipe',
      }),
    /Command failed/,
  );
  assert.match(
    job.spec.template.spec.containers[0].args[0],
    /SCHEMA_MIN_VERSION="25" RIVET_MANAGED_WORKFLOW_SCHEMA_MAX_VERSION="25"/,
  );
  const retry = schemaBaseline({ sha: predecessor, values: rebuilt }, next, expansion);
  assert.equal(retry.workflowSchema.migrationJob.enabled, false);
  assert.equal(retry.workflowSchema.compatibility.maximumVersion, 26);
  assert.equal(schemaBaseline({ sha: predecessor, values: installed }, next, expansion), undefined);
});

test('upgrade failure belongs to Helm atomic rollback; smoke failure rolls back the captured revision', async () => {
  const calls = [];
  const options = {
    handoff: (_, replace) => replace(),
    release: 'rivet',
    namespace: 'rivet',
    chart: 'chart',
    values: 'values.yaml',
    previousRevision: 103,
  };
  await assert.rejects(
    () =>
      upgradeAndSmoke({
        ...options,
        previousRevision: undefined,
        command: () => assert.fail('Cannot upgrade without a rollback revision'),
      }),
    /deployed Helm revision is required/,
  );
  await assert.rejects(
    () =>
      upgradeAndSmoke({
        ...options,
        command: () => {
          throw Error('atomic failure');
        },
        test: () => assert.fail('Smoke must not run'),
      }),
    /atomic failure/,
  );
  await assert.rejects(
    () =>
      upgradeAndSmoke({
        ...options,
        command: (bin, args) => calls.push(args),
        test: () => {
          throw Error('product failure');
        },
      }),
    /product failure/,
  );
  assert.ok(calls[0].includes('--atomic'));
  assert.deepEqual(calls[1].slice(0, 3), ['rollback', 'rivet', '103']);
});

test('rollback failure is reported and does not produce a successful deployment', async () => {
  await assert.rejects(
    () =>
      upgradeAndSmoke({
        handoff: (_, replace) => replace(),
        release: 'rivet',
        namespace: 'rivet',
        chart: 'chart',
        values: 'values.yaml',
        previousRevision: 103,
        command: (bin, args) => {
          if (args[0] === 'rollback') throw Error('rollback unavailable');
        },
        test: () => {
          throw Error('smoke unavailable');
        },
      }),
    /Smoke failed and Helm rollback failed/,
  );
});

test('production chart rolls both HA tiers, retains proxy draining and migrations, and rejects mutable images', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'rivet-simple-chart-'));
  try {
    const valuesFile = path.join(folder, 'images.json');
    fs.writeFileSync(
      valuesFile,
      JSON.stringify({
        images,
        release: {
          production: { enabled: true, mode: 'simple', sourceSha: sha, database: { managedWorkflowSchemaVersion: 25 } },
        },
      }),
    );
    const args = [
      'template',
      'rivet',
      'deploy/studio-server/helm',
      '-n',
      'rivet',
      '-f',
      'deploy/studio-server/installations/production.values.yaml',
      '-f',
      valuesFile,
    ];
    const render = (extra = []) =>
      parseAllDocuments(execFileSync(helm, [...args, ...extra], { encoding: 'utf8' }))
        .map((doc) => doc.toJS())
        .filter(Boolean);
    const documents = render();
    const states = documents.filter((doc) => doc.kind === 'StatefulSet');
    assert.ok(states.length >= 2);
    for (const state of states) assert.equal(state.spec.updateStrategy.type, 'RollingUpdate');
    const backend = states.find((state) => state.metadata.labels['app.kubernetes.io/component'] === 'backend');
    assert.equal(backend.spec.template.spec.terminationGracePeriodSeconds, 150);
    const drain = (resource) => resource.spec.template.spec.containers[0].lifecycle.preStop.exec.command.at(-1);
    assert.equal(drain(backend), 'sleep 5');
    const proxy = documents.find(
      (doc) => doc.kind === 'Deployment' && doc.metadata.labels['app.kubernetes.io/component'] === 'proxy',
    );
    assert.equal(proxy.spec.template.spec.terminationGracePeriodSeconds, 600);
    assert.equal(drain(proxy), 'sleep 420');
    assert.equal(proxy.spec.strategy.rollingUpdate.maxUnavailable, 0);
    assert.equal(proxy.spec.strategy.rollingUpdate.maxSurge, 1);
    assert.ok(documents.some((doc) => doc.kind === 'PodDisruptionBudget'));
    assert.ok(
      documents.some(
        (doc) => doc.kind === 'Job' && doc.metadata.annotations['helm.sh/hook'] === 'pre-install,pre-upgrade',
      ),
    );
    const execution = states.find((state) => state.metadata.labels['app.kubernetes.io/component'] === 'execution');
    assert.equal(drain(execution), 'sleep 120');
    assert.equal(execution.spec.template.spec.terminationGracePeriodSeconds, 270);
    const hpa = documents.find(
      (doc) => doc.kind === 'HorizontalPodAutoscaler' && doc.spec.scaleTargetRef.name === execution.metadata.name,
    );
    assert.equal(hpa.spec.scaleTargetRef.kind, 'StatefulSet');
    assert.equal(hpa.spec.minReplicas, 2);
    assert.equal(hpa.spec.maxReplicas, 7);
    assert.equal(hpa.spec.metrics.length, 1);
    assert.equal(hpa.spec.metrics[0].resource.target.averageUtilization, 75);
    const optional = render(['--set', 'autoscaling.execution.targetActiveRunsPerPod=19']).find(
      (doc) => doc.kind === 'HorizontalPodAutoscaler' && doc.spec.scaleTargetRef.name === execution.metadata.name,
    );
    assert.deepEqual(optional.spec.metrics, [
      ...hpa.spec.metrics,
      {
        type: 'Pods',
        pods: {
          metric: { name: 'rivet_published_execution_active_runs' },
          target: { type: 'AverageValue', averageValue: '19' },
        },
      },
    ]);
    assert.throws(() => render(['--set', 'autoscaling.execution.targetActiveRunsPerPod=32']), /Command failed/);
    assert.throws(() => render(['--set', 'autoscaling.execution.targetActiveRunsPerPod=-1']), /Command failed/);
    assert.deepEqual(hpa.spec.behavior.scaleDown, {
      stabilizationWindowSeconds: 300,
      policies: [{ type: 'Pods', value: 1, periodSeconds: 150 }],
    });
    const upgrade = render(['--is-upgrade']).find(
      (doc) => doc.kind === 'StatefulSet' && doc.metadata.name === execution.metadata.name,
    );
    assert.equal(upgrade.spec.replicas, hpa.spec.minReplicas);
    assert.throws(() => render(['--set', 'images.api.digest=']), /Command failed/);
    assert.throws(() => render(['--set', 'autoscaling.execution.enabled=false']), /Command failed/);
    for (const retired of [
      'autoscaling.executionController.enabled=true',
      'ha.executionPools.enabled=true',
      'requestContinuity.enabled=true',
      'ha.rolloutStrategy=OnDelete',
      'release.production.mode=legacy',
    ])
      assert.throws(() => render(['--set', retired]), /Command failed/);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});
