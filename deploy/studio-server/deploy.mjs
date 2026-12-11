import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { parse, stringify } from 'yaml';
import { resolveImages, shaPattern, validateImages } from './images.mjs';
import { smoke } from './smoke.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
// Seven serial worker replacements can each consume 270s of grace before
// startup. Give Helm its own rollback window before the parent times out.
const productionMinutes = 40;
const stagingMinutes = 15;
const helmDeadline = (minutes, windows) => (windows * minutes + 5) * 60_000;
const cleanupTimeout = '5m';
const cleanupDeadline = 6 * 60_000;

export function run(binary, args, { input, quiet = false, timeout = 120_000 } = {}) {
  try {
    return execFileSync(binary, args, {
      cwd: root,
      encoding: 'utf8',
      input,
      timeout,
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (error) {
    // Secret reads and applies must never expose input, output or command arguments.
    if (!quiet) process.stderr.write(error.stderr ?? '');
    throw Error(`${binary} ${args[0]} failed (exit ${error.status ?? 'unknown'})`);
  }
}
const json = (command, binary, args, options) => JSON.parse(command(binary, args, options));
const write = (file, value) => fs.writeFileSync(file, stringify(value), { mode: 0o600 });

export function installation(environment) {
  assert.ok(['staging', 'production'].includes(environment), 'Select staging or production');
  const read = (file) => fs.readFileSync(new URL(`./installations/${file}`, import.meta.url), 'utf8');
  return {
    ...JSON.parse(read(`${environment}.json`)),
    values: parse(read(`${environment}.values.yaml`)),
    support: environment === 'staging' ? read('staging-support.yaml') : undefined,
  };
}

export function assertNoBridge(resources) {
  const bridge = (name) => /bridge|-pc-[0-9a-f]{10}(?:-|$)/.test(name);
  for (const resource of resources.items) {
    assert.ok(
      !bridge(resource.metadata.name) && resource.metadata.labels?.['app.kubernetes.io/component'] !== 'proxy-bridge',
      'Bridge resources still exist; complete the one-time cutover first',
    );
    for (const rule of resource.spec?.rules ?? [])
      for (const backend of rule.backendRefs ?? [])
        assert.ok(!bridge(backend.name), 'A route still references the proxy bridge');
  }
}

// These values travel only through needs.staging.outputs in this invocation.
// A Helm revision change (even a rollback to the same SHA) invalidates staging.
export function stagedRelease(candidate, current, env = process.env) {
  return {
    candidate,
    predecessor: { sha: current.sha, revision: current.revision },
    workflowSha: env.GITHUB_SHA,
    runId: env.GITHUB_RUN_ID,
  };
}

export function stagedCandidate(sha, env = process.env) {
  assert.ok(
    env.GITHUB_ACTIONS === 'true' &&
      env.GITHUB_REF === 'refs/heads/main' &&
      env.GITHUB_WORKFLOW_REF === `${env.GITHUB_REPOSITORY}/.github/workflows/deploy-studio-server.yml@refs/heads/main`,
    'Production requires the protected Deploy Studio Server job on main',
  );
  assert.match(env.GITHUB_SHA ?? '', shaPattern);
  assert.match(env.GITHUB_RUN_ID ?? '', /^[1-9]\d*$/);
  assert.ok(env.RIVET_STAGED, 'Staging must succeed in this workflow run');
  const staged = JSON.parse(env.RIVET_STAGED);
  assert.equal(staged.workflowSha, env.GITHUB_SHA, 'Staging used another workflow revision');
  assert.equal(staged.runId, env.GITHUB_RUN_ID, 'Staging belongs to another workflow run');
  validateImages(staged.candidate, sha);
  return staged;
}

export function requirePredecessor(staged, current) {
  assert.deepEqual(
    staged.predecessor,
    { sha: current.sha, revision: current.revision },
    'Production changed after staging. Run the full workflow again.',
  );
}

// A rollback baseline can read an expanded database. Its old image can only
// initialize an empty database at its own version. Restore the read window
// before upgrading the staged candidate.
export function imageSchema(values) {
  const { minimumVersion, maximumVersion } = values.workflowSchema.compatibility;
  const version = values.release?.production?.imageSchemaVersion ?? minimumVersion;
  assert.ok(
    Number.isInteger(version) && minimumVersion <= version && version <= maximumVersion,
    'Installed image schema is outside its compatibility window',
  );
  return version;
}

export function nativeBaseline(current, candidateValues, candidateSchema) {
  const schema = current.values.workflowSchema.compatibility;
  assert.ok(
    schema.minimumVersion >= candidateSchema.rollbackMinimum && schema.maximumVersion <= candidateSchema.current,
    'This schema change requires a maintenance release; the installed application is outside the rollback window',
  );
  const widening = schema.maximumVersion < candidateSchema.current;
  if (
    !widening &&
    current.values.ha?.rolloutStrategy === 'RollingUpdate' &&
    current.values.release?.production?.mode === 'simple'
  )
    return;
  return {
    ...structuredClone(candidateValues),
    images: structuredClone(current.values.images),
    // Widen only the predecessor's read window; its migration code must not be
    // asked to create a schema it does not implement. The candidate hook migrates.
    workflowSchema: {
      compatibility: { ...schema, maximumVersion: candidateSchema.current },
      migrationJob: { enabled: !widening },
    },
    release: {
      production: {
        enabled: true,
        mode: 'simple',
        sourceSha: current.sha,
        chartSourceSha: candidateValues.release?.production?.sourceSha ?? current.sha,
        imageSchemaVersion: imageSchema(current.values),
        database: { managedWorkflowSchemaVersion: candidateSchema.current },
      },
    },
  };
}

/** Only a failed post-upgrade product smoke triggers an explicit rollback.
 * Helm itself owns an upgrade failure's --atomic rollback. */
export async function upgradeAndSmoke({
  command = run,
  release,
  namespace,
  context,
  chart,
  values,
  previousRevision,
  minutes = productionMinutes,
  test,
}) {
  assert.ok(Number.isSafeInteger(previousRevision) && previousRevision > 0, 'A deployed Helm revision is required');
  const target = context ? ['--kube-context', context] : [];
  command(
    'helm',
    [
      'upgrade',
      release,
      chart,
      '--namespace',
      namespace,
      '--values',
      values,
      '--atomic',
      '--wait',
      '--timeout',
      `${minutes}m`,
      '--history-max',
      '10',
      ...target,
    ],
    { timeout: helmDeadline(minutes, 2) },
  );
  try {
    await test();
  } catch (error) {
    try {
      command(
        'helm',
        [
          'rollback',
          release,
          String(previousRevision),
          '--namespace',
          namespace,
          '--wait',
          '--timeout',
          `${minutes}m`,
          ...target,
        ],
        { timeout: helmDeadline(minutes, 1) },
      );
    } catch (rollbackError) {
      throw new AggregateError(
        [error, rollbackError],
        'Smoke failed and Helm rollback failed; inspect helm status before re-running',
      );
    }
    throw error;
  }
}

function connect(config, command) {
  command('gcloud', [
    'container',
    'clusters',
    'get-credentials',
    config.cluster,
    '--project',
    config.project,
    '--region',
    config.region,
  ]);
  return command('kubectl', ['config', 'current-context']).trim();
}
function installed(config, context, command) {
  const args = [config.release, '-n', config.namespace, '--kube-context', context];
  // A simple release only writes overrides. Rebuilding its staging predecessor
  // also needs the installed chart's schema window, HA and storage defaults.
  const values = json(command, 'helm', ['get', 'values', ...args, '--all', '-o', 'json']);
  const history = json(command, 'helm', ['history', ...args, '-o', 'json']);
  const last = history.at(-1);
  assert.equal(last?.status, 'deployed', 'Resolve the unfinished Helm operation before deploying');
  const sha = values.release?.production?.sourceSha;
  assert.match(sha ?? '', shaPattern, 'Installed production release has no source SHA');
  return { sha, values, revision: last.revision };
}
function chartAt(sha, folder, command) {
  assert.match(sha ?? '', shaPattern);
  const target = path.join(folder, sha);
  if (fs.existsSync(target)) return path.join(target, 'deploy/studio-server/helm');
  command('git', ['fetch', '--no-tags', '--depth=1', 'origin', sha]);
  const archive = path.join(folder, `${sha}.tar`);
  command('git', ['archive', '--format=tar', `--output=${archive}`, sha, 'deploy/studio-server/helm']);
  fs.mkdirSync(target);
  command('tar', ['-xf', archive, '-C', target]);
  return path.join(target, 'deploy/studio-server/helm');
}
// Retain only the dedicated namespace and its administrator-owned access.
// Recreating the namespace would require granting cluster-wide creation rights.
function resetStaging(config, context, command) {
  assert.equal(config.cluster, 'rivet-staging');
  assert.equal(config.namespace, 'rivet-staging-app');
  const scope = ['--context', context, '-n', config.namespace];
  const remove = (resources, ...selection) =>
    command(
      'kubectl',
      [...scope, 'delete', resources, ...selection, '--ignore-not-found', '--wait=true', `--timeout=${cleanupTimeout}`],
      { timeout: cleanupDeadline },
    );
  // Also clears abandoned Helm revisions and partially installed hook jobs.
  remove(
    'deployments,statefulsets,jobs,hpa,pdb,services,httproutes,healthcheckpolicies.networking.gke.io,pvc,secrets',
    '--all',
  );
  remove('configmaps,roles,rolebindings,serviceaccounts', '-l', `app.kubernetes.io/instance=${config.release}`);
  const secret = () => randomBytes(32).toString('hex');
  command('kubectl', [...scope, 'create', '-f', '-'], {
    quiet: true,
    input: JSON.stringify({
      apiVersion: 'v1',
      kind: 'Secret',
      type: 'Opaque',
      metadata: { name: config.smokeSecret, namespace: config.namespace },
      stringData: {
        RIVET_KEY: secret(),
        encryptionKey: secret(),
        postgresPassword: secret(),
        accessKeyId: 'rivet-staging',
        secretAccessKey: secret(),
      },
    }),
  });
}

// Detach only the two known routes from the old staging Gateway, once.
// Other Gateway parents and all of the retained installation's data remain intact.
function detachLegacyRoutes(context, command) {
  for (const name of ['qualification', 'rivet-qualification-pc-65223e8d3a-probe']) {
    const scope = ['--context', context, '-n', 'rivet-staging-main-7d030b114'];
    const raw = command('kubectl', [...scope, 'get', 'httproute', name, '--ignore-not-found', '-o', 'json']);
    if (!raw.trim()) continue;
    const route = JSON.parse(raw);
    const parents = route.spec.parentRefs ?? [];
    const kept = parents.filter(
      (parent) => parent.name !== 'qualification' || parent.namespace !== 'rivet-staging-edge',
    );
    if (kept.length !== parents.length)
      command('kubectl', [
        ...scope,
        'patch',
        'httproute',
        name,
        '--type=merge',
        '-p',
        JSON.stringify({ metadata: { resourceVersion: route.metadata.resourceVersion }, spec: { parentRefs: kept } }),
      ]);
  }
}

function smokeKey(config, context, command) {
  const value = json(
    command,
    'kubectl',
    ['--context', context, '-n', config.namespace, 'get', 'secret', config.smokeSecret, '-o', 'json'],
    { quiet: true },
  );
  return Buffer.from(value.data.RIVET_KEY, 'base64').toString('utf8').trim();
}

// A scraped Prometheus gauge alone does not mean the HPA can read it.
// Query production's live execution pods before choosing the second metric.
export function activeRunTarget(config, context, command = run) {
  const metric = 'rivet_published_execution_active_runs';
  const selector = encodeURIComponent(
    `app.kubernetes.io/instance=${config.release},app.kubernetes.io/component=execution`,
  );
  for (const version of ['v1beta2', 'v1beta1']) {
    const url = `/apis/custom.metrics.k8s.io/${version}/namespaces/${config.namespace}/pods/*/${metric}?labelSelector=${selector}`;
    try {
      const { items } = json(command, 'kubectl', ['--context', context, 'get', '--raw', url], {
        quiet: true,
        timeout: 10_000,
      });
      if (
        items.some(
          ({ describedObject: pod, metricName, metric: info, value }) =>
            pod?.kind === 'Pod' &&
            pod.namespace === config.namespace &&
            pod.name &&
            (info?.name ?? metricName) === metric &&
            typeof value === 'string' &&
            value.length > 0,
        )
      ) {
        // Leave headroom for the time between a scrape and new ready pods.
        return Math.floor(config.values.publishedExecutionAdmission.maxActiveRunsPerPod * 0.6);
      }
    } catch {
      // The custom metrics API is optional, including read access for this job.
    }
  }
  return 0;
}

const stagingProfile = {
  replicaCount: { web: 1, backend: 1, execution: 1, proxy: 1 },
  autoscaling: {
    execution: { enabled: true, minReplicas: 1, maxReplicas: 1, targetActiveRunsPerPod: 0 },
    executionController: { enabled: false },
    web: { enabled: false },
    proxy: { enabled: false },
  },
  lifecycle: {
    preStopDelaySeconds: 5,
    terminationGracePeriodSeconds: 150,
    backend: { preStopDelaySeconds: 5, terminationGracePeriodSeconds: 150 },
  },
  rollout: { minReadySeconds: 10 },
  legacyRestore: { storageClassName: 'standard-rwo' },
  requestContinuity: { enabled: false },
  vault: { enabled: false },
};

export function stagingValues(production, config = installation('staging')) {
  const staging = config.values;
  const values = structuredClone({ ...production, ...stagingProfile });
  values.resources.execution.requests.cpu = '1';
  values.ha.stagingSingleExecution = true;
  values.ha.executionPools = { enabled: false };
  // Only the original chart requires its controller to admit a single worker.
  // Keep it suspended at one until the first native revision takes over.
  if (values.ha.rolloutStrategy !== 'RollingUpdate') {
    values.autoscaling.execution.enabled = false;
    values.autoscaling.executionController = { enabled: true, suspended: true };
  }
  // The disposable database is empty even when production disabled its hook
  // after an earlier migration. Serving pods are verify-only in both charts.
  values.workflowSchema.migrationJob.enabled = true;
  const version = imageSchema(production);
  values.workflowSchema.compatibility = { minimumVersion: version, maximumVersion: version };
  values.release.production.database.managedWorkflowSchemaVersion = version;
  values.ha.rolloutResourceVersions = {};
  values.ha.namespaceUid = '';
  // Both revisions must read the same disposable database and bucket.
  values.auth = { ...staging.auth, keySecretKey: 'RIVET_KEY' };
  values.appSettings.encryptionKeySecretName = staging.appSettings.encryptionKeySecretName;
  values.appSettings.encryptionKeySecretKey = 'encryptionKey';
  values.appSettings.previousEncryptionKeySecretName = '';
  values.appSettings.legacyImport.existingClaimName = '';
  values.postgres = { ...values.postgres, ...staging.postgres, connectionStringSecretName: '' };
  values.objectStorage = { ...values.objectStorage, prefix: 'workflows/', ...staging.objectStorage };
  values.env.RIVET_CORS_ALLOWED_ORIGINS = config.url;
  values.env.RIVET_PROXY_RESOLVER = 'kube-dns.kube-system.svc.cluster.local';
  values.imagePullSecrets = [];
  return values;
}

export async function deploy({ sha, environment, preflight = false, command = run, test = smoke, env = process.env }) {
  assert.match(sha ?? '', shaPattern, 'Use a full lowercase commit SHA');
  const config = installation(environment);
  const production = installation('production');
  const staging = environment === 'staging';
  const minutes = staging ? stagingMinutes : productionMinutes;
  const repository = env.GITHUB_REPOSITORY ?? 'valerypopoff/rivet2.0';
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'rivet-deploy-'));
  const previousKubeconfig = process.env.KUBECONFIG;
  process.env.KUBECONFIG = path.join(folder, 'kubeconfig');
  try {
    const staged = environment === 'production' && !preflight ? stagedCandidate(sha, env) : undefined;
    const candidate =
      staged?.candidate ??
      resolveImages(sha, path.join(folder, 'images.json'), {
        repository,
        command: (...args) => command('gh', args),
      });
    const productionContext = connect(production, command);
    const current = installed(production, productionContext, command);
    if (staged) requirePredecessor(staged, current);
    // Staging only has read access to Helm's record in production.
    if (!staging || preflight) {
      const inventory = json(command, 'kubectl', [
        '--context',
        productionContext,
        '-n',
        production.namespace,
        'get',
        'deployments,services,httproutes,pods',
        '-o',
        'json',
      ]);
      assertNoBridge(inventory);
    }
    const chart = chartAt(sha, folder, command);
    const schema = parse(fs.readFileSync(path.join(chart, 'values.yaml'), 'utf8')).workflowSchema.compatibility;
    assert.equal(schema.maximumVersion, candidate.schema.current, 'Chart and application schema versions disagree');
    const predecessor = staging ? stagingValues(current.values, config) : current.values;
    const values = {
      ...(staging ? structuredClone(predecessor) : config.values),
      images: candidate.images,
      release: {
        production: {
          enabled: true,
          mode: 'simple',
          sourceSha: sha,
          imageSchemaVersion: candidate.schema.current,
          database: { managedWorkflowSchemaVersion: schema.maximumVersion },
        },
      },
    };
    if (staging) {
      values.ha.rolloutStrategy = 'RollingUpdate';
      values.autoscaling.execution.enabled = true;
      values.autoscaling.executionController = { enabled: false };
      values.workflowSchema.compatibility = schema;
    } else {
      const target = activeRunTarget(config, productionContext, command);
      values.autoscaling.execution.targetActiveRunsPerPod = target;
      console.log(
        target
          ? `Execution HPA uses CPU and ${target} active runs per worker.`
          : 'No per-pod active-run metric available. Execution HPA uses CPU.',
      );
    }
    const valuesFile = path.join(folder, 'candidate.yaml');
    const baseline = nativeBaseline({ ...current, values: predecessor }, values, candidate.schema);
    write(valuesFile, values);
    // Render every planned revision before resetting staging or writing to a database.
    const render = (target, file, upgrade = true) =>
      command('helm', [
        'template',
        config.release,
        target,
        '-n',
        config.namespace,
        '-f',
        file,
        ...(upgrade ? ['--is-upgrade'] : []),
      ]);
    const manifest = render(chart, valuesFile);
    const baselineFile = path.join(folder, 'native-baseline.yaml');
    if (baseline) {
      write(baselineFile, baseline);
      render(chart, baselineFile);
    }
    const predecessorFile = path.join(folder, 'predecessor.yaml');
    const predecessorChart =
      environment === 'staging'
        ? chartAt(current.values.release.production.chartSourceSha ?? current.sha, folder, command)
        : undefined;
    if (predecessorChart) {
      write(predecessorFile, predecessor);
      render(predecessorChart, predecessorFile, false);
    }
    if (preflight) {
      const evidence = path.join(root, 'artifacts/ci-simplification', sha, environment);
      fs.mkdirSync(evidence, { recursive: true });
      write(path.join(evidence, 'installed-values.yaml'), current.values);
      fs.writeFileSync(
        path.join(evidence, 'installed-manifest.yaml'),
        command('helm', [
          'get',
          'manifest',
          production.release,
          '-n',
          production.namespace,
          '--kube-context',
          productionContext,
        ]),
        { mode: 0o600 },
      );
      fs.writeFileSync(path.join(evidence, 'candidate-manifest.yaml'), manifest, { mode: 0o600 });
      console.log(
        `Preflight passed: production revision ${current.revision}, source ${current.sha}; candidate ${sha}. No resources changed.`,
      );
      return;
    }
    let context = productionContext;
    let previousRevision = current.revision;
    let key;
    if (environment === 'production') {
      const protection = json(command, 'gh', ['api', `repos/${repository}/environments/${config.githubEnvironment}`]);
      assert.ok(
        protection.protection_rules?.some((rule) => rule.type === 'required_reviewers' && rule.reviewers?.length),
        'Production environment must require reviewer approval',
      );
      key = smokeKey(config, context, command);
      const description = `Rivet ${sha} run ${env.GITHUB_RUN_ID} attempt ${env.GITHUB_RUN_ATTEMPT ?? '1'}`;
      command(
        'gcloud',
        [
          'sql',
          'backups',
          'create',
          '--instance',
          production.cloudSqlInstance,
          '--project',
          production.project,
          '--description',
          description,
          '--quiet',
        ],
        { timeout: 1_250_000 },
      );
      // A synchronous create waits for completion but returns no backup ID.
      // The unique description can still locate it if listing isn't permitted.
      let backupId;
      try {
        backupId = command(
          'gcloud',
          [
            'sql',
            'backups',
            'list',
            '--instance',
            production.cloudSqlInstance,
            '--project',
            production.project,
            `--filter=description="${description}"`,
            '--limit=1',
            '--format=value(id)',
          ],
          { quiet: true },
        ).trim();
      } catch {
        /* The backup has completed. Only logging is best effort. */
      }
      console.log(
        `Cloud SQL backup completed for ${description}${backupId ? ', ID ' + backupId : '. Find the ID by description.'}`,
      );
    } else {
      assert.notEqual(config.cluster, production.cluster);
      context = connect(config, command);
      assert.notEqual(context, productionContext);
      resetStaging(config, context, command);
      command('kubectl', ['--context', context, '-n', config.namespace, 'apply', '-f', '-'], { input: config.support });
      for (const name of ['staging-postgres', 'staging-minio'])
        command(
          'kubectl',
          ['--context', context, '-n', config.namespace, 'rollout', 'status', `deployment/${name}`, '--timeout=5m'],
          { timeout: 310_000 },
        );
      command(
        'helm',
        [
          'upgrade',
          '--install',
          config.release,
          predecessorChart,
          '-n',
          config.namespace,
          '-f',
          predecessorFile,
          '--kube-context',
          context,
          '--atomic',
          '--wait',
          '--timeout',
          `${minutes}m`,
        ],
        { timeout: helmDeadline(minutes, 2) },
      );
      if (current.values.ha.rolloutStrategy !== 'RollingUpdate') detachLegacyRoutes(context, command);
      key = smokeKey(config, context, command);
      await test({ baseUrl: config.url, key, seed: true, readinessTimeoutMs: 300_000 });
      previousRevision = 1;
    }
    const upgrade = (values) =>
      upgradeAndSmoke({
        command,
        release: config.release,
        namespace: config.namespace,
        context,
        chart,
        values,
        previousRevision,
        minutes,
        test: () => test({ baseUrl: config.url, key, seed: staging }),
      });
    if (baseline) {
      console.log('Preparing the installed images as the native Helm rollback baseline.');
      await upgrade(baselineFile);
      previousRevision = installed(config, context, command).revision;
    }
    await upgrade(valuesFile);
    console.log(
      `Healthy ${environment} deployment of ${sha}. Verify Helm history before retrying if Actions loses this result.`,
    );
    if (environment === 'staging') {
      const result = stagedRelease(candidate, current, env);
      if (env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT, `staged=${JSON.stringify(result)}\n`);
      return result;
    }
  } finally {
    if (previousKubeconfig === undefined) delete process.env.KUBECONFIG;
    else process.env.KUBECONFIG = previousKubeconfig;
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      sha: { type: 'string' },
      environment: { type: 'string' },
      preflight: { type: 'boolean', default: false },
    },
  });
  deploy({ sha: values.sha, environment: values.environment, preflight: values.preflight }).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
