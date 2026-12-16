import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { buildSync } from 'esbuild';
import { parse, stringify } from 'yaml';
import { withEditor } from './editor-handoff.mjs';
import { resolveImages, shaPattern, validateImages } from './images.mjs';
import { checkEditorDuring, checkPublicRoutes, pollRead, smoke } from './smoke.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
// Seven serial worker replacements can each consume 270s of grace before
// startup. Give Helm its own rollback window before the parent times out.
const productionMinutes = 40;
const stagingMinutes = 15;
const readinessTimeoutMs = 5 * 60_000;
const helmDeadline = (minutes, windows) => (windows * minutes + 5) * 60_000;
const cleanupTimeout = '5m';
const cleanupDeadline = 6 * 60_000;

export function run(binary, args, { input, quiet = false, timeout = 120_000, background = false, signal } = {}) {
  const options = { cwd: root, encoding: 'utf8', timeout, maxBuffer: 64 * 1024 * 1024 };
  // Never include secret-bearing arguments, input or output in exceptions.
  const failure = (status, stderr) => {
    if (!quiet) process.stderr.write(stderr ?? '');
    return Error(`${binary} ${args[0]} failed (exit ${status ?? 'unknown'})`);
  };
  // Let the staging editor probe run while Helm and kubectl are waiting.
  if (background) {
    return new Promise((resolve, reject) => {
      const child = execFile(binary, args, { ...options, signal }, (error, stdout, stderr) =>
        error ? reject(failure(error.code, stderr)) : resolve(stdout),
      );
      child.stdin.on('error', (error) => reject(failure(error.code)));
      child.stdin.end(input);
    });
  }
  try {
    return execFileSync(binary, args, { ...options, input, stdio: 'pipe' });
  } catch (error) {
    throw failure(error.status, error.stderr);
  }
}
const json = (command, binary, args, options) => JSON.parse(command(binary, args, options));
const write = (file, value) => fs.writeFileSync(file, stringify(value), { mode: 0o600 });

export function installation(environment) {
  assert.ok(['staging', 'production'].includes(environment), 'Select staging or production');
  const read = (file) => fs.readFileSync(new URL(`./installations/${file}`, import.meta.url), 'utf8');
  return {
    ...JSON.parse(read(`${environment}.json`)),
    values: environment === 'staging' ? parse(read('staging.values.yaml')) : undefined,
    support: environment === 'staging' ? read('staging-support.yaml') : undefined,
  };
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

export function schemaBaseline(current, candidateValues, candidateSchema) {
  const schema = current.values.workflowSchema.compatibility;
  assert.ok(
    schema.minimumVersion >= candidateSchema.rollbackMinimum && schema.maximumVersion <= candidateSchema.current,
    'This schema change requires a maintenance release; the installed application is outside the rollback window',
  );
  if (schema.maximumVersion === candidateSchema.current) return;
  return {
    ...structuredClone(candidateValues),
    images: structuredClone(current.values.images),
    // Widen only the predecessor's read window; its migration code must not be
    // asked to create a schema it does not implement. The candidate hook migrates.
    workflowSchema: {
      compatibility: { ...schema, maximumVersion: candidateSchema.current },
      migrationJob: { enabled: false },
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
  handoff = withEditor,
  test,
}) {
  assert.ok(Number.isSafeInteger(previousRevision) && previousRevision > 0, 'A deployed Helm revision is required');
  const target = context ? ['--kube-context', context] : [];
  await handoff({ command, context, namespace, release, minutes }, () =>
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
      { background: true, timeout: helmDeadline(minutes, 2) },
    ),
  );
  try {
    await test();
  } catch (error) {
    try {
      // A failed candidate must never be required to boot a second time
      // before we can restore the known revision.
      await command(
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
        { background: true, timeout: helmDeadline(minutes, 1) },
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
function chartAt(sha, folder, command, candidate = false) {
  assert.match(sha ?? '', shaPattern);
  const target = path.join(folder, sha);
  if (fs.existsSync(target)) return path.join(target, 'deploy/studio-server/helm');
  // A depth-limited fetch in the operator's clone hides the merge parents.
  const depth = process.env.GITHUB_ACTIONS === 'true' ? ['--depth=1'] : [];
  command('git', ['fetch', '--no-tags', '--no-write-fetch-head', ...depth, 'origin', sha]);
  const archive = path.join(folder, `${sha}.tar`);
  const paths = ['deploy/studio-server/helm'];
  if (candidate) paths.push('deploy/studio-server/installations/production.values.yaml');
  command('git', ['archive', '--format=tar', `--output=${archive}`, sha, ...paths]);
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

function stagingSmokeKey(config, context, command) {
  const value = json(
    command,
    'kubectl',
    ['--context', context, '-n', config.namespace, 'get', 'secret', config.smokeSecret, '-o', 'json'],
    { quiet: true },
  );
  return Buffer.from(value.data.RIVET_KEY, 'base64').toString('utf8').trim();
}

// Package the dispatch checkout's client and JSON fixtures before making any
// changes. Even an older candidate image only needs to provide Node.
export function prepareProductionSmoke({ config, context, image, command, pollMs = 2000 }) {
  const { outputFiles } = buildSync({
    stdin: {
      resolveDir: import.meta.dirname,
      contents: `import { runSmokeCli } from './smoke.mjs'; await runSmokeCli(process.argv.slice(1), ${readinessTimeoutMs});`,
    },
    platform: 'node',
    format: 'esm',
    bundle: true,
    write: false,
  });
  // Kubernetes expands $(VAR) in arguments and turns $$ back into a literal $.
  const script = outputFiles[0].text.replaceAll('$', () => '$$');
  const scope = ['--context', context, '-n', config.namespace];
  const kubectl = (args, options) => command('kubectl', [...scope, ...args], { background: true, ...options });
  return async ({ verifyEcho }) => {
    // Choose the name before submitting. A lost create response must never
    // require a second submission, even for the same revision.
    const name = `${config.release}-smoke-${randomBytes(12).toString('hex')}`;
    const resource = `job/${name}`;
    const container = {
      name: 'smoke',
      image: `${image.repository}@${image.digest}`,
      command: ['node', '--input-type=module', '--eval', script, '--'],
      args: ['--base-url', `http://${config.release}-rivet-proxy`, ...(verifyEcho ? ['--echo'] : [])],
      env: [{ name: 'RIVET_SMOKE_KEY', valueFrom: { secretKeyRef: { name: config.smokeSecret, key: 'RIVET_KEY' } } }],
      securityContext: {
        runAsNonRoot: true,
        runAsUser: 10001,
        allowPrivilegeEscalation: false,
        readOnlyRootFilesystem: true,
        capabilities: { drop: ['ALL'] },
        seccompProfile: { type: 'RuntimeDefault' },
      },
      resources: { requests: { cpu: '250m', memory: '256Mi' } },
    };
    const job = {
      apiVersion: 'batch/v1',
      kind: 'Job',
      metadata: { name, namespace: config.namespace },
      spec: {
        backoffLimit: 0,
        podReplacementPolicy: 'Failed',
        activeDeadlineSeconds: 12 * 60,
        // Keep early results readable throughout the runner's observation window.
        ttlSecondsAfterFinished: 15 * 60,
        template: { spec: { restartPolicy: 'Never', automountServiceAccountToken: false, containers: [container] } },
      },
    };
    console.log(`Starting production smoke in ${resource}.`);
    let uid;
    try {
      uid = (
        await kubectl(['create', '-f', '-', '-o', 'jsonpath={.metadata.uid}'], { input: JSON.stringify(job) })
      ).trim();
    } catch {
      console.warn(`::warning::Could not confirm creation of ${resource}. Checking its status.`);
    }
    const result = await pollRead(
      (job.spec.activeDeadlineSeconds + 60) * 1000,
      pollMs,
      async (signal) => {
        let response;
        try {
          response = await kubectl(['get', resource, '-o', 'json', '--ignore-not-found'], { signal });
        } catch {
          return; // Only retry the status read.
        }
        assert.ok(response.trim(), `Production smoke Job missing: ${resource}`);
        const { metadata, status } = JSON.parse(response);
        assert.ok(
          metadata.name === name && metadata.uid && (!uid || uid === metadata.uid),
          `Unexpected Job: ${resource}`,
        );
        uid = metadata.uid;
        return status?.conditions?.find(
          ({ type, status }) => status === 'True' && (type === 'Complete' || type === 'Failed'),
        );
      },
      `Timed out waiting for production smoke in ${resource}`,
    );
    try {
      console.log((await kubectl(['logs', resource, '--pod-running-timeout=5s'], { timeout: 15_000 })).trim());
    } catch {
      console.warn(`::warning::Could not read logs from ${resource}.`);
    }
    assert.equal(result.type, 'Complete', `Production smoke failed in ${resource}: ${result.reason ?? 'Failed'}`);
  };
}

const stagingProfile = {
  replicaCount: { web: 1, backend: 1, execution: 1, proxy: 1 },
  autoscaling: {
    execution: { enabled: true, minReplicas: 1, maxReplicas: 1, targetActiveRunsPerPod: 0 },
    web: { enabled: false },
    proxy: { enabled: false },
  },
  lifecycle: {
    preStopDelaySeconds: 5,
    terminationGracePeriodSeconds: 150,
    backend: { preStopDelaySeconds: 5, terminationGracePeriodSeconds: 150 },
  },
  rollout: { minReadySeconds: 10 },
  maintenanceStorage: { storageClassName: 'standard-rwo' },
  vault: { enabled: false },
};

// Apply the same isolation to installed (--all) and candidate (sparse) values.
// Leave unspecified application settings for the corresponding chart to default.
function stagingProfileValues(production, config) {
  const staging = config.values;
  const values = structuredClone({ ...production, ...stagingProfile });
  const execution = ((values.resources ??= {}).execution ??= {});
  execution.requests = { ...execution.requests, cpu: '1' };
  values.ha ??= {};
  values.ha.stagingSingleExecution = true;
  values.ha.namespaceUid = '';
  // Both revisions must read the same disposable database and bucket.
  values.auth = { ...staging.auth, keySecretKey: 'RIVET_KEY' };
  values.appSettings = {
    ...values.appSettings,
    ...staging.appSettings,
    encryptionKeySecretKey: 'encryptionKey',
    previousEncryptionKeySecretName: '',
    legacyImport: { existingClaimName: '' },
  };
  values.postgres = { ...values.postgres, ...staging.postgres, connectionStringSecretName: '' };
  values.objectStorage = { ...values.objectStorage, prefix: 'workflows/', ...staging.objectStorage };
  values.env ??= {};
  values.env.RIVET_CORS_ALLOWED_ORIGINS = config.url;
  values.env.RIVET_PROXY_RESOLVER = 'kube-dns.kube-system.svc.cluster.local';
  values.imagePullSecrets = [];
  return values;
}

export function stagingValues(production, config = installation('staging')) {
  // Only the predecessor initializes an empty database at the installed image's
  // schema, even if production disabled its migration hook during rollback.
  const values = stagingProfileValues(production, config);
  // The pinned predecessor chart may still read its disk class from the former key.
  if (values.legacyRestore) values.legacyRestore.storageClassName = values.maintenanceStorage.storageClassName;
  const version = imageSchema(production);
  values.workflowSchema.migrationJob.enabled = true;
  values.workflowSchema.compatibility = { minimumVersion: version, maximumVersion: version };
  values.release.production.database.managedWorkflowSchemaVersion = version;
  return values;
}

export async function deploy({
  sha,
  environment,
  preflight = false,
  command = run,
  test = smoke,
  fetcher,
  env = process.env,
}) {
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
    const chart = chartAt(sha, folder, command, true);
    const overlay = parse(fs.readFileSync(path.join(chart, '../installations/production.values.yaml'), 'utf8'));
    const schema = parse(fs.readFileSync(path.join(chart, 'values.yaml'), 'utf8')).workflowSchema.compatibility;
    assert.equal(schema.maximumVersion, candidate.schema.current, 'Chart and application schema versions disagree');
    const predecessor = staging ? stagingValues(current.values, config) : current.values;
    const values = {
      ...(staging ? stagingProfileValues(overlay, config) : overlay),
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
    const valuesFile = path.join(folder, 'candidate.yaml');
    const baseline = schemaBaseline({ ...current, values: predecessor }, values, candidate.schema);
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
    let publication;
    let check;
    if (environment === 'production') {
      const protection = json(command, 'gh', ['api', `repos/${repository}/environments/${config.githubEnvironment}`]);
      assert.ok(
        protection.protection_rules?.some((rule) => rule.type === 'required_reviewers' && rule.reviewers?.length),
        'Production environment must require reviewer approval',
      );
      check = prepareProductionSmoke({ config, context, image: candidate.images.api, command });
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
      key = stagingSmokeKey(config, context, command);
      check = (options) => test({ baseUrl: config.url, key, readinessTimeoutMs, ...options });
      // Carry the predecessor's publication through every upgrade in this job.
      ({ publication } = await check({ seed: true }));
      assert.ok(publication?.id && publication.version, 'Missing staging publication identity');
      previousRevision = 1;
    }
    const upgrade = (values, { verifyEcho }) => {
      const apply = () =>
        upgradeAndSmoke({
          command,
          release: config.release,
          namespace: config.namespace,
          context,
          chart,
          values,
          previousRevision,
          minutes,
          test: () => check({ publication, verifyEcho }),
        });
      return staging ? checkEditorDuring(config.url, key, apply, fetcher) : apply();
    };
    if (baseline) {
      console.log('Preparing a rollback revision for the schema expansion.');
      await upgrade(baselineFile, { verifyEcho: false });
      previousRevision = installed(config, context, command).revision;
    }
    await upgrade(valuesFile, { verifyEcho: true });
    // The public route is diagnostic only, outside the rollback boundary.
    if (!staging) await checkPublicRoutes(config.url, fetcher);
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
