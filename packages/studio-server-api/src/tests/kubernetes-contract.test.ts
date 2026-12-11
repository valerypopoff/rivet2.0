import { execFileSync, spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';

import { readRepoFile, repoRoot } from './helpers/repo-contract-helpers.js';
import { CURRENT_MANAGED_WORKFLOW_SCHEMA_VERSION } from '../routes/workflows/managed/schema-migrations.js';

void test('the legacy candidate smoke verifies metrics on the direct API path', () => {
  const candidateSmoke = readRepoFile('deploy/studio-server/scripts/candidate-image-smoke.mjs');
  assert.match(candidateSmoke, /RIVET_METRICS_ENABLED: 'true'/);
  assert.match(
    candidateSmoke,
    /async function assertDirectApiMetrics\([\s\S]*?http:\/\/127\.0\.0\.1:8080\/metrics[\s\S]*?\[\.\.\.composeArgs, 'exec', '-T', 'backend', 'node', '-e', probeScript\]/,
  );
  assert.match(candidateSmoke, /await assertDirectApiMetrics\(composeArgs, env\);/);
});

type RenderedResource = {
  kind: string;
  metadata?: { name: string; resourceVersion?: string };
  spec?: {
    template?: {
      spec: {
        containers: {
          name: string;
          readinessProbe?: { httpGet: { port: string } };
          ports?: { name: string; containerPort: number }[];
          env?: { name: string; value?: string; valueFrom?: { secretKeyRef?: { name: string; key: string } } }[];
          volumeMounts?: { name: string; mountPath: string }[];
        }[];
        volumes: { name: string; emptyDir?: { medium?: string; sizeLimit?: string } }[];
      };
    };
  };
};
const deploymentYaml = createRequire(path.join(repoRoot, 'package.json'))('yaml') as {
  parse(contents: string): {
    services: Record<string, { environment?: string[]; volumes?: string[] }>;
    volumes: Record<string, unknown>;
  };
  parseAllDocuments(contents: string): { toJS(): RenderedResource }[];
};

test('production and development Compose provide private disk-backed export storage independently of tmpfs', () => {
  for (const filename of ['docker-compose.yml', 'docker-compose.dev.yml']) {
    const model = deploymentYaml.parse(readRepoFile(`deploy/studio-server/compose/${filename}`));
    const api = model.services.api!;
    assert.ok(api.environment!.includes('RIVET_PROJECT_BUNDLE_SCRATCH_ROOT=/data/project-bundles'));
    assert.ok(api.volumes!.includes('rivet_project_bundles:/data/project-bundles'));
    assert.ok(
      model.services['filesystem-artifacts-init']!.volumes!.includes('rivet_project_bundles:/data/project-bundles'),
    );
    assert.ok(Object.hasOwn(model.volumes, 'rivet_project_bundles'));
    for (const service of ['web', 'proxy']) {
      assert.equal(
        model.services[service]!.volumes?.some(
          (mount) => typeof mount === 'string' && mount.includes('project-bundles'),
        ) ?? false,
        false,
      );
    }
  }
});

test('only the control backend mounts dedicated bounded node-disk export scratch', async () => {
  const resources = deploymentYaml
    .parseAllDocuments(await renderLocalKubernetesChart())
    .map((document) => document.toJS());
  const control = resources.find((resource) => resource.kind === 'StatefulSet')!.spec!.template!.spec;
  const backend = control.containers.find((container) => container.name === 'backend')!;
  assert.equal(
    backend.env!.find((entry) => entry.name === 'RIVET_PROJECT_BUNDLE_SCRATCH_ROOT')?.value,
    '/data/project-bundles',
  );
  assert.deepEqual(
    backend.volumeMounts!.find((mount) => mount.name === 'project-bundles'),
    { name: 'project-bundles', mountPath: '/data/project-bundles' },
  );
  assert.deepEqual(control.volumes.find((volume) => volume.name === 'project-bundles')?.emptyDir, { sizeLimit: '3Gi' });
  for (const resource of resources.filter((resource) => resource.kind === 'Deployment')) {
    for (const container of resource.spec!.template!.spec.containers) {
      assert.equal(container.env?.some((entry) => entry.name === 'RIVET_PROJECT_BUNDLE_SCRATCH_ROOT') ?? false, false);
      assert.equal(container.volumeMounts?.some((mount) => mount.name === 'project-bundles') ?? false, false);
    }
  }
  await assertHelmTemplateFails(['writableVolumeLimits.projectBundles=0Gi'], /writableVolumeLimits.projectBundles/);
  await assertHelmTemplateFails(['env.RIVET_PROJECT_BUNDLE_SCRATCH_ROOT=/tmp'], /deployment-owned/);
});

type K8sToolsModule = {
  resolveHelmBinOrThrow(rootDir: string, options?: { env?: NodeJS.ProcessEnv; launcherName?: string }): string;
  fetchHelmAsset<T>(
    url: string,
    readBody: (response: { text(): Promise<string> }) => Promise<T>,
    options: {
      fetchImpl: () => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;
      retryDelay: () => Promise<void>;
    },
  ): Promise<T>;
};

test('Kubernetes tools setup reuses Helm on PATH without fetching a cached release', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rivet-helm-path-test-'));
  try {
    const helmName = process.platform === 'win32' ? 'helm.exe' : 'helm';
    const helmPath = path.join(tempDir, helmName);
    fs.writeFileSync(helmPath, '');
    const output = execFileSync(
      process.execPath,
      [path.join(repoRoot, 'deploy/studio-server/scripts/ensure-k8s-tools.mjs')],
      {
        cwd: tempDir,
        env: {
          ...process.env,
          RIVET_K8S_HELM_BIN: '',
          PATH: `${tempDir}${path.delimiter}${process.env.PATH ?? ''}`,
        },
        encoding: 'utf8',
        timeout: 5_000,
      },
    );
    assert.match(output, /Helm ready from path/);
    assert.equal(fs.existsSync(path.join(tempDir, '.data')), false);
  } finally {
    assert.ok(path.resolve(tempDir).startsWith(path.resolve(os.tmpdir()) + path.sep));
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('Helm asset fetch retries transient failures but reports permanent failures immediately', async () => {
  const moduleUrl = new URL('../../../../deploy/studio-server/scripts/lib/k8s-tools.mjs', import.meta.url);
  const { fetchHelmAsset } = (await import(moduleUrl.href)) as K8sToolsModule;
  let attempts = 0;
  const result = await fetchHelmAsset('https://get.helm.sh/test', (response) => response.text(), {
    fetchImpl: async () => {
      attempts += 1;
      if (attempts < 3) {
        throw new Error('simulated DNS failure');
      }
      return { ok: true, status: 200, text: async () => 'verified bytes' };
    },
    retryDelay: async () => {},
  });
  assert.equal(result, 'verified bytes');
  assert.equal(attempts, 3);

  attempts = 0;
  await assert.rejects(
    fetchHelmAsset('https://get.helm.sh/missing', (response) => response.text(), {
      fetchImpl: async () => {
        attempts += 1;
        return { ok: false, status: 404, text: async () => '' };
      },
      retryDelay: async () => {},
    }),
    /get\.helm\.sh\/missing.*HTTP 404/,
  );
  assert.equal(attempts, 1);

  attempts = 0;
  await assert.rejects(
    fetchHelmAsset('https://get.helm.sh/offline', (response) => response.text(), {
      fetchImpl: async () => {
        attempts += 1;
        throw new Error('simulated connection failure');
      },
      retryDelay: async () => {},
    }),
    /get\.helm\.sh\/offline after 3 attempt\(s\): simulated connection failure/,
  );
  assert.equal(attempts, 3);
});

async function resolveHelmBin(): Promise<string> {
  const moduleUrl = new URL('../../../../deploy/studio-server/scripts/lib/k8s-tools.mjs', import.meta.url);
  const { resolveHelmBinOrThrow } = (await import(moduleUrl.href)) as K8sToolsModule;
  return resolveHelmBinOrThrow(repoRoot, { env: process.env, launcherName: 'kubernetes-contract' });
}

async function renderLocalKubernetesChart(): Promise<string> {
  return renderLocalKubernetesChartWithOverrides([]);
}

async function renderLocalKubernetesChartWithOverrides(overrides: string[], upgrade = false): Promise<string> {
  return execFileSync(
    await resolveHelmBin(),
    [
      'template',
      'rivet',
      'deploy/studio-server/helm',
      '-f',
      'deploy/studio-server/helm/overlays/local-kubernetes.yaml',
      '--set',
      'objectStorage.bucket=test-bucket',
      ...(upgrade ? ['--is-upgrade'] : []),
      ...overrides.flatMap((override) => ['--set', override]),
    ],
    {
      cwd: repoRoot,
      encoding: 'utf8',
    },
  );
}

test('automatic reference inspection is chart-owned and enabled only on serving control APIs', async () => {
  for (const { enabled, ha } of [
    { enabled: false, ha: false },
    { enabled: true, ha: false },
    { enabled: true, ha: true },
  ]) {
    const resources = deploymentYaml
      .parseAllDocuments(
        await renderLocalKubernetesChartWithOverrides([
          `referenceRecovery.enabled=${enabled}`,
          ...(ha ? ['ha.enabled=true', 'replicaCount.backend=2', 'postgres.maxConnections=200'] : []),
        ]),
      )
      .map((document) => document.toJS());
    let controls = 0;
    let maintenance = 0;
    for (const resource of resources.filter((item) => ['Deployment', 'StatefulSet'].includes(item.kind))) {
      for (const container of resource.spec!.template!.spec.containers) {
        const env = new Map(container.env?.map((entry) => [entry.name, entry.value]));
        const profile = env.get('RIVET_API_PROFILE');
        if (!profile) continue;
        const isMaintenance = env.get('RIVET_HA_MAINTENANCE') === '1';
        if (isMaintenance) maintenance++;
        if (profile === 'control') controls++;
        assert.equal(
          env.get('RIVET_REFERENCE_RECOVERY_ENABLED'),
          enabled && profile === 'control' && !isMaintenance ? '1' : '0',
        );
      }
    }
    assert.ok(controls > 0);
    if (ha) assert.ok(maintenance > 0);
  }
  assert.match(readRepoFile('deploy/studio-server/helm/overlays/prod.yaml'), /referenceRecovery:\s*\n\s*enabled: true/);
  await assertHelmTemplateFails(['referenceRecovery.enabled="true"'], /referenceRecovery.enabled must be a boolean/);
  await assertHelmTemplateFails(['env.RIVET_REFERENCE_RECOVERY_ENABLED=1'], /chart-owned/);
});

test('maintenance chart keeps validation reachable without admitting work, and guards reader inventory', async () => {
  const rendered = await renderLocalKubernetesChartWithOverrides([
    'referenceRecovery.enabled=true',
    'workflowSchema.maintenanceValidation=true',
    'replicaCount.proxy=0',
    'replicaCount.web=0',
    'replicaCount.evaluation=0',
    'autoscaling.proxy.enabled=false',
    'autoscaling.execution.enabled=false',
    'autoscaling.web.enabled=false',
    'autoscaling.backend.enabled=false',
  ]);
  const resources = deploymentYaml.parseAllDocuments(rendered).map((document) => document.toJS());
  assert.equal(
    resources.some((resource) => resource.kind === 'HorizontalPodAutoscaler'),
    false,
  );
  const workloads = resources.filter((resource) => ['Deployment', 'StatefulSet'].includes(resource.kind));
  for (const workload of workloads) {
    const env = workload.spec!.template!.spec.containers.find(
      (container) => container.name === 'backend' || container.name === 'api',
    )?.env;
    if (!env) continue;
    assert.equal(env.find((item) => item.name === 'RIVET_RELEASE_MAINTENANCE')?.value, 'true');
    assert.equal(env.find((item) => item.name === 'RIVET_RUNTIME_LIBRARIES_JOB_WORKER_ENABLED')?.value, 'false');
    assert.equal(env.find((item) => item.name === 'RIVET_MANAGED_MAINTENANCE_ENABLED')?.value, 'false');
    assert.equal(env.find((item) => item.name === 'RIVET_REFERENCE_RECOVERY_ENABLED')?.value, '0');
  }
  assert.ok(resources.some((resource) => resource.kind === 'Role'));
  assert.ok(resources.some((resource) => resource.kind === 'RoleBinding'));
  assert.match(rendered, /serviceAccountName: rivet-rivet-schema-guard/);
  assert.match(rendered, /name: RIVET_SCHEMA_MIGRATION_RELEASE\s*\n\s*value: "rivet"/);
  await assertHelmTemplateFails(['workflowSchema.maintenanceValidation=true'], /maintenance validation requires/);
  await assertHelmTemplateFails(
    ['podAnnotations.backend={"rivet.dev/managed-schema-reader-version":"999"}'],
    /chart-owned/,
    '--set-json',
  );
});

async function assertHelmTemplateFails(
  overrides: string[],
  expectedMessage: RegExp,
  overrideFlag: '--set' | '--set-json' = '--set',
): Promise<void> {
  const helmBin = await resolveHelmBin();
  const args = [
    'template',
    'rivet',
    'deploy/studio-server/helm',
    '-f',
    'deploy/studio-server/helm/overlays/local-kubernetes.yaml',
    '--set',
    'objectStorage.bucket=test-bucket',
    ...overrides.flatMap((override) => [overrideFlag, override]),
  ];

  assert.throws(
    () => execFileSync(helmBin, args, { cwd: repoRoot, encoding: 'utf8', stdio: 'pipe' }),
    (error: unknown) => {
      const stderr =
        typeof error === 'object' && error != null && 'stderr' in error
          ? String((error as { stderr?: unknown }).stderr)
          : '';
      const message = error instanceof Error ? error.message : String(error);
      assert.match(`${stderr}\n${message}`, expectedMessage);
      return true;
    },
  );
}

test('external gateway mode deploys no in-chart proxy or Ingress', async () => {
  assert.match(readRepoFile('deploy/studio-server/helm/values.yaml'), /gateway:\s*\n\s*mode:\s*external/);
  const renderedChart = await renderLocalKubernetesChartWithOverrides([
    'gateway.mode=external',
    'ingress.enabled=false',
    'autoscaling.proxy.enabled=false',
  ]);

  for (const component of ['web', 'api', 'execution', 'executor']) {
    assert.match(renderedChart, new RegExp(`name: rivet-rivet-${component}\\b`));
  }
  assert.doesNotMatch(renderedChart, /name: rivet-rivet-proxy\b/);
  assert.doesNotMatch(renderedChart, /^kind: Ingress$/m);
  assert.doesNotMatch(renderedChart, /app\.kubernetes\.io\/component: proxy/);

  await assertHelmTemplateFails(
    ['gateway.mode=external', 'ingress.enabled=true'],
    /ingress\.enabled requires gateway\.mode=embedded/,
  );
  await assertHelmTemplateFails(['gateway.mode=invalid'], /gateway\.mode must be external or embedded/);
  await assertHelmTemplateFails(
    ['gateway.mode=external', 'metrics.enabled=true', 'metrics.proxyExporter.enabled=true'],
    /metrics\.proxyExporter\.enabled requires gateway\.mode=embedded/,
  );
});

test('rendered chart keeps control-plane and execution-plane API env contracts distinct', async () => {
  const renderedChart = await renderLocalKubernetesChart();

  assert.match(
    renderedChart,
    /name: RIVET_API_PROFILE\s*\n\s*value: "control"[\s\S]*?- name: RIVET_DEPLOYMENT_TOPOLOGY\s*\n\s*value: "replicated"[\s\S]*?- name: RIVET_RUNTIME_LIBRARIES_REPLICA_TIER\s*\n\s*value: "none"[\s\S]*?- name: RIVET_RUNTIME_LIBRARIES_JOB_WORKER_ENABLED\s*\n\s*value: "true"/,
  );
  assert.match(
    renderedChart,
    /name: RIVET_API_PROFILE\s*\n\s*value: "execution"[\s\S]*?- name: RIVET_DEPLOYMENT_TOPOLOGY\s*\n\s*value: "replicated"[\s\S]*?- name: RIVET_RUNTIME_LIBRARIES_REPLICA_TIER\s*\n\s*value: "endpoint"[\s\S]*?- name: RIVET_RUNTIME_LIBRARIES_JOB_WORKER_ENABLED\s*\n\s*value: "false"/,
  );
  assert.match(
    renderedChart,
    /name: RIVET_INTERNAL_PUBLISHED_WORKFLOWS_BASE_URL\s*\n\s*value: "http:\/\/[^\"]+-execution\.[^\"]+:80\/internal\/workflows"/,
  );
  assert.match(
    renderedChart,
    /name: RIVET_INTERNAL_LATEST_WORKFLOWS_BASE_URL\s*\n\s*value: "http:\/\/[^\"]+-api\.[^\"]+:80\/internal\/workflows-latest"/,
  );
  assert.equal((renderedChart.match(/name: RIVET_INTERNAL_PUBLISHED_WORKFLOWS_BASE_URL/g) ?? []).length, 1);
  assert.equal((renderedChart.match(/name: RIVET_INTERNAL_LATEST_WORKFLOWS_BASE_URL/g) ?? []).length, 1);
  const customInternalRoutes = await renderLocalKubernetesChartWithOverrides([
    'fullnameOverride=custom-rivet',
    'clusterDomain=corp.local',
    'service.execution.port=8181',
    'service.api.port=8282',
  ]);
  assert.match(
    customInternalRoutes,
    /value: "http:\/\/custom-rivet-execution\.default\.svc\.corp\.local:8181\/internal\/workflows"/,
  );
  assert.match(
    customInternalRoutes,
    /value: "http:\/\/custom-rivet-api\.default\.svc\.corp\.local:8282\/internal\/workflows-latest"/,
  );
  const apiEntrypoint = readRepoFile('deploy/studio-server/images/api/entrypoint.sh');
  assert.match(
    apiEntrypoint,
    /deployment_internal_published_workflows_base_url="\$\{RIVET_INTERNAL_PUBLISHED_WORKFLOWS_BASE_URL:-\}"[\s\S]*load_optional_dotenv_preserving_deployment_storage \/vault\/dotenv[\s\S]*apply_deployment_owned_value RIVET_INTERNAL_PUBLISHED_WORKFLOWS_BASE_URL "\$deployment_internal_published_workflows_base_url"/,
  );
  assert.match(
    apiEntrypoint,
    /deployment_internal_latest_workflows_base_url="\$\{RIVET_INTERNAL_LATEST_WORKFLOWS_BASE_URL:-\}"[\s\S]*load_optional_dotenv_preserving_deployment_storage \/vault\/dotenv[\s\S]*apply_deployment_owned_value RIVET_INTERNAL_LATEST_WORKFLOWS_BASE_URL "\$deployment_internal_latest_workflows_base_url"/,
  );
  await assertHelmTemplateFails(
    ['env.RIVET_INTERNAL_PUBLISHED_WORKFLOWS_BASE_URL=http://wrong-service/internal/workflows'],
    /env\.RIVET_INTERNAL_PUBLISHED_WORKFLOWS_BASE_URL is chart-owned/,
  );
  await assertHelmTemplateFails(
    ['env.RIVET_INTERNAL_LATEST_WORKFLOWS_BASE_URL=http://wrong-service/internal/workflows-latest'],
    /env\.RIVET_INTERNAL_LATEST_WORKFLOWS_BASE_URL is chart-owned/,
  );
  assert.match(
    renderedChart,
    /name: RIVET_API_PROFILE\s*\n\s*value: "control"[\s\S]*?name: RIVET_MANAGED_MAINTENANCE_ENABLED\s*\n\s*value: "true"[\s\S]*?name: RIVET_MANAGED_MAINTENANCE_INTERVAL_MS\s*\n\s*value: "300000"[\s\S]*?name: RIVET_MANAGED_MAINTENANCE_LEASE_MS\s*\n\s*value: "60000"[\s\S]*?name: RIVET_MANAGED_MAINTENANCE_BATCH_SIZE\s*\n\s*value: "100"[\s\S]*?name: RIVET_MANAGED_EVALUATION_RETENTION_MODE\s*\n\s*value: "audit"/,
    'only the singleton control-plane API pod may schedule global managed maintenance',
  );
  assert.equal(
    (renderedChart.match(/name: RIVET_MANAGED_STALE_UPLOAD_RETENTION_MODE\s*\n\s*value: "audit"/g) ?? []).length,
    2,
    'all API workloads receive one chart-owned audit-first stale-upload policy',
  );
  assert.match(
    renderedChart,
    /name: RIVET_MANAGED_STALE_UPLOAD_RETENTION_MINIMUM_CANDIDATE_AGE_HOURS\s*\n\s*value: "24"[\s\S]*?name: RIVET_MANAGED_STALE_UPLOAD_RETENTION_REQUIRED_COMPLETED_SCANS\s*\n\s*value: "2"/,
  );
  assert.match(
    renderedChart,
    /name: RIVET_API_PROFILE\s*\n\s*value: "execution"[\s\S]*?name: RIVET_MANAGED_MAINTENANCE_ENABLED\s*\n\s*value: "false"/,
    'endpoint-serving replicas must never each schedule global managed maintenance',
  );
  assert.equal(
    (renderedChart.match(/name: RIVET_HOSTED_EVALUATIONS_ENABLED\s*\n\s*value: "false"/g) ?? []).length,
    2,
    'hosted Evaluation dispatch stays explicitly disabled until the managed execution tier is provisioned for it',
  );
  assert.match(
    renderedChart,
    /name: RIVET_API_PROFILE\s*\n\s*value: "execution"[\s\S]*?name: RIVET_HOSTED_EVALUATIONS_WORKER_CONCURRENCY\s*\n\s*value: "1"[\s\S]*?name: RIVET_HOSTED_EVALUATIONS_LEASE_MS\s*\n\s*value: "60000"[\s\S]*?name: RIVET_HOSTED_EVALUATIONS_POLL_MS\s*\n\s*value: "1000"/,
    'execution pods receive the bounded hosted Evaluation scheduler policy',
  );
  assert.equal(
    (
      renderedChart.match(
        /name: RIVET_RUNNER_SLOT_ID\s*\n\s*valueFrom:\s*\n\s*fieldRef:\s*\n\s*fieldPath: metadata\.name/g,
      ) ?? []
    ).length,
    2,
    'control and execution API pods need distinct stable action-run slots',
  );
  assert.match(renderedChart, /name: RIVET_WEB_UPSTREAM_HOST[\s\S]*svc\.cluster\.local/);
  assert.match(renderedChart, /name: RIVET_API_UPSTREAM_HOST[\s\S]*svc\.cluster\.local/);
  assert.match(renderedChart, /name: RIVET_EXECUTION_UPSTREAM_HOST[\s\S]*svc\.cluster\.local/);
  assert.match(renderedChart, /name: RIVET_EXECUTOR_UPSTREAM_HOST[\s\S]*svc\.cluster\.local/);
  assert.doesNotMatch(renderedChart, /- name: deployment-storage-settings|- name: managed-app-settings-projection/);
  assert.doesNotMatch(renderedChart, /bootstrap-deployment-storage-settings\.mjs/);
  assert.doesNotMatch(
    renderedChart,
    /- name: api-runtime-config-compatibility|- name: executor-runtime-config-compatibility/,
  );
  assert.match(renderedChart, /- name: backend\s*\n\s*image: rivet-local\/api:dev/);
  const backendWorkload = renderedChart.match(
    /# Source: rivet\/templates\/backend-statefulset\.yaml[\s\S]*?(?=\n---|$)/,
  )?.[0];
  assert.ok(backendWorkload, 'the chart must render its backend StatefulSet');
  assert.equal((backendWorkload.split('      volumes:')[0].match(/^        - name: /gm) ?? []).length, 1);
  assert.doesNotMatch(backendWorkload, /^      initContainers:/m);
  assert.doesNotMatch(
    backendWorkload,
    /name: RIVET_LLM_PROFILE_HEALTH_API_URL|name: RIVET_EXECUTION_ENVIRONMENT_API_URL/,
  );
  assert.match(renderedChart, /name: backend-health\s*\n\s*containerPort: 21890/);
  assert.match(renderedChart, /name: RIVET_BACKEND_EXECUTOR_PORT\s*\n\s*value: "21889"/);
  assert.match(
    backendWorkload,
    /command:\s*\["\/sbin\/tini", "-s", "--", "node", "\/opt\/rivet\/backend-supervisor\.mjs"\]/,
  );
  assert.match(
    renderedChart,
    /name: RIVET_EXECUTOR_RUNTIME_CONFIG_URL\s*\n\s*value: "http:\/\/127\.0\.0\.1:8080\/internal\/executor-runtime-config"/,
  );
  assert.match(renderedChart, /name: RIVET_DEPLOYMENT_STORAGE_MODE\s*\n\s*value: "managed"/);
  assert.match(renderedChart, /name: RIVET_DEPLOYMENT_TOPOLOGY\s*\n\s*value: "replicated"/);
  assert.match(renderedChart, /name: RIVET_DEPLOYMENT_STORAGE_PREFIX\s*\n\s*value: "workflows\/"/);
  assert.match(renderedChart, /name: RIVET_DEPLOYMENT_DATABASE_CONNECTION_STRING/);
  assert.match(renderedChart, /name: RIVET_DEPLOYMENT_DATABASE_POOL_MAX\s*\n\s*value: "10"/);
  assert.match(renderedChart, /name: RIVET_DEPLOYMENT_STORAGE_ACCESS_KEY_ID/);
  const boundedWritableVolumes = [
    ['workspace', '2Gi', 2],
    ['workflows', '2Gi', 2],
    ['app-data', '1Gi', 2],
    ['runtime-libraries', '8Gi', 2],
    ['var-tmp', '2Gi', 5],
    ['node-tmp', '1Gi', 5],
  ] as const;
  for (const [volumeName, sizeLimit, expectedOccurrences] of boundedWritableVolumes) {
    assert.equal(
      (
        renderedChart.match(
          new RegExp(`- name: ${volumeName}\\s*\\n\\s*emptyDir:\\s*\\n\\s*sizeLimit: ${sizeLimit}`, 'g'),
        ) ?? []
      ).length,
      expectedOccurrences,
      `${volumeName} should have a bounded emptyDir wherever the local managed topology creates it`,
    );
  }
  assert.doesNotMatch(
    renderedChart,
    /emptyDir: \{\}/,
    'the managed local render must not leave writable emptyDirs unbounded',
  );
  assert.equal((renderedChart.match(/mountPath: \/tmp\s*$/gm) ?? []).length, 5);
  assert.equal((renderedChart.match(/mountPath: \/var\/tmp\s*$/gm) ?? []).length, 5);
  const webWorkload = renderedChart.split('# Source: rivet/templates/web-deployment.yaml')[1]?.split('\n---\n')[0];
  assert.ok(webWorkload);
  assert.match(webWorkload, /readOnlyRootFilesystem: true/);
  assert.match(webWorkload, /name: node-tmp\s*\n\s*mountPath: \/tmp/);
  const unsandboxedLocalChart = await renderLocalKubernetesChartWithOverrides(['tmpVolume.enabled=false']);
  const unsandboxedWeb = unsandboxedLocalChart
    .split('# Source: rivet/templates/web-deployment.yaml')[1]
    ?.split('\n---\n')[0];
  assert.ok(unsandboxedWeb);
  assert.match(unsandboxedWeb, /readOnlyRootFilesystem: false/);
  const evaluationChart = await renderLocalKubernetesChartWithOverrides(['hostedEvaluations.enabled=true']);
  assert.equal((evaluationChart.match(/mountPath: \/tmp\s*$/gm) ?? []).length, 5);
  assert.equal((evaluationChart.match(/- name: node-tmp\s*\n\s*emptyDir:\s*\n\s*sizeLimit: 1Gi/g) ?? []).length, 5);
  assert.match(renderedChart, /project-managed-app-settings\.js/);
  assert.match(renderedChart, /name: RIVET_APP_SETTINGS_BACKEND\s*\n\s*value: "postgres"/);
  assert.match(
    renderedChart,
    /name: RIVET_PROXY_SETTINGS_URL\s*\n\s*value: "http:\/\/[^\"]+\/internal\/app-settings\/proxy-config"/,
  );
  assert.doesNotMatch(renderedChart, /rivet-local-app-data|persistentVolumeClaim:[\s\S]{0,80}name: app-data/);
  assert.doesNotMatch(
    readRepoFile('deploy/studio-server/helm/templates/proxy-deployment.yaml'),
    /mountPath: \/data\/rivet-app|name: app-data/,
  );
  assert.doesNotMatch(
    renderedChart,
    /name: RIVET_STORAGE_MODE\b|name: RIVET_DATABASE_MODE\b|name: RIVET_DATABASE_CONNECTION_STRING\b|name: RIVET_STORAGE_ACCESS_KEY_ID\b/,
  );
  assert.doesNotMatch(renderedChart, /RIVET_WEB_APPS_AUTH_MODE|OAUTH_CLIENT_SECRET|OAUTH_AUTHORIZE_URL/);
});

test('verified predecessor rollback can restore the older images startup settings readers', async () => {
  const rendered = await renderLocalKubernetesChartWithOverrides([
    'compatibility.legacyStartupSettingsFiles=true',
    'workflowSchema.migrationJob.enabled=false',
  ]);
  assert.match(rendered, /- name: deployment-storage-settings/);
  assert.match(rendered, /- name: managed-app-settings-projection/);
  assert.match(rendered, /containers:\s*\n\s*- name: api\s*\n\s*image: rivet-local\/api:dev/);
  assert.match(rendered, /- name: executor\s*\n\s*image: rivet-local\/executor:dev/);
  assert.doesNotMatch(rendered, /- name: backend\s*\n\s*image:/);
  assert.doesNotMatch(rendered, /- name: api-runtime-config-compatibility/);
  assert.doesNotMatch(rendered, /- name: executor-runtime-config-compatibility/);
  const legacyEvaluations = await renderLocalKubernetesChartWithOverrides([
    'compatibility.legacyStartupSettingsFiles=true',
    'workflowSchema.migrationJob.enabled=false',
    'hostedEvaluations.enabled=true',
  ]);
  assert.match(legacyEvaluations, /app\.kubernetes\.io\/component: evaluation/);
  await renderLocalKubernetesChartWithOverrides([
    'compatibility.legacyStartupSettingsFiles=true',
    'workflowSchema.migrationJob.enabled=false',
    'resources.backend.requests.memory=invalid-unused-budget',
  ]);
  await assert.rejects(
    renderLocalKubernetesChartWithOverrides(['resources.backend.requests.memory=invalid-unused-budget']),
    /resources.backend.requests.memory must be a positive Kubernetes quantity/,
  );
  await assert.rejects(
    renderLocalKubernetesChartWithOverrides(['compatibility.legacyStartupSettingsFiles=true']),
    /reserved for verified predecessor rollback/,
  );
});

test('Kubernetes restores chart-owned storage values after Vault dotenv loading', () => {
  const loadEnv = readRepoFile('deploy/studio-server/images/lib/load-env.sh');
  assert.match(loadEnv, /load_optional_dotenv_preserving_deployment_storage\(\)/);
  for (const name of [
    'RIVET_DEPLOYMENT_TOPOLOGY',
    'RIVET_DEPLOYMENT_STORAGE_MODE',
    'RIVET_DEPLOYMENT_DATABASE_MODE',
    'RIVET_DEPLOYMENT_DATABASE_SSL_MODE',
    'RIVET_DEPLOYMENT_DATABASE_POOL_MAX',
    'RIVET_DEPLOYMENT_DATABASE_CONNECTION_STRING',
    'RIVET_DEPLOYMENT_DATABASE_HOST',
    'RIVET_DEPLOYMENT_DATABASE_PORT',
    'RIVET_DEPLOYMENT_DATABASE_NAME',
    'RIVET_DEPLOYMENT_DATABASE_USERNAME',
    'RIVET_DEPLOYMENT_STORAGE_BUCKET',
    'RIVET_DEPLOYMENT_STORAGE_REGION',
    'RIVET_DEPLOYMENT_STORAGE_ENDPOINT',
    'RIVET_DEPLOYMENT_STORAGE_PREFIX',
    'RIVET_DEPLOYMENT_STORAGE_FORCE_PATH_STYLE',
    'RIVET_APP_SETTINGS_BACKEND',
    'RIVET_APP_DATA_ROOT',
    'RIVET_LEGACY_RESTORE_ENABLED',
    'RIVET_LEGACY_RESTORE_INSTALLATION',
    'RIVET_LEGACY_RESTORE_ROOT',
    'RIVET_LEGACY_RESTORE_EXECUTION_READY_URL',
    'RIVET_LEGACY_RESTORE_EVALUATION_READY_URL',
  ]) {
    assert.match(loadEnv, new RegExp(`export ${name}=`));
  }
  for (const file of [
    'deploy/studio-server/images/api/entrypoint.sh',
    'deploy/studio-server/images/executor/entrypoint.sh',
    'deploy/studio-server/helm/templates/workflow-schema-migration-job.yaml',
  ]) {
    assert.match(readRepoFile(file), /load_optional_dotenv_preserving_deployment_storage \/vault\/dotenv/, file);
  }
  const apiEntrypoint = readRepoFile('deploy/studio-server/images/api/entrypoint.sh');
  for (const name of [
    'RIVET_API_PROFILE',
    'RIVET_RUNTIME_PROCESS_ROLE',
    'RIVET_RUNTIME_LIBRARIES_REPLICA_TIER',
    'RIVET_RUNTIME_LIBRARIES_JOB_WORKER_ENABLED',
    'RIVET_RUNNER_SLOT_ID',
  ]) {
    assert.match(apiEntrypoint, new RegExp(`apply_deployment_owned_value ${name} `));
  }
  const executorEntrypoint = readRepoFile('deploy/studio-server/images/executor/entrypoint.sh');
  for (const name of ['RIVET_EXECUTOR_PORT', 'RIVET_EXECUTOR_HOST', 'RIVET_RUNTIME_LIBRARIES_REPLICA_TIER']) {
    assert.match(executorEntrypoint, new RegExp(`export ${name}=`));
  }
});

test('Vault may supply S3 credentials but cannot override object location or execution defaults', (context) => {
  const shell = process.platform === 'win32' ? 'C:/Program Files/Git/usr/bin/sh.exe' : 'sh';
  if (process.platform === 'win32' && !fs.existsSync(shell)) {
    context.skip('A POSIX shell is unavailable on this Windows host');
    return;
  }
  for (const maxActiveRunsPerPod of [4, 32]) {
    const defaults = JSON.stringify({ mode: 'enforce', maxActiveRunsPerPod });
    const output = execFileSync(
      shell,
      [
        '-c',
        '. deploy/studio-server/images/lib/load-env.sh\n' +
          'load_optional_dotenv() { RIVET_DEPLOYMENT_TOPOLOGY=standalone; RIVET_DEPLOYMENT_STORAGE_MODE=filesystem; RIVET_DEPLOYMENT_STORAGE_BUCKET=wrong; RIVET_DEPLOYMENT_STORAGE_PREFIX=wrong/; RIVET_DEPLOYMENT_STORAGE_ACCESS_KEY=from-vault; RIVET_DEPLOYMENT_PUBLISHED_EXECUTION_DEFAULTS=wrong; }\n' +
          'load_optional_dotenv_preserving_deployment_storage /vault/dotenv\n' +
          'printf "%s|%s|%s|%s|%s|%s" "$RIVET_DEPLOYMENT_TOPOLOGY" "$RIVET_DEPLOYMENT_STORAGE_MODE" "$RIVET_DEPLOYMENT_STORAGE_BUCKET" "$RIVET_DEPLOYMENT_STORAGE_PREFIX" "$RIVET_DEPLOYMENT_STORAGE_ACCESS_KEY" "$RIVET_DEPLOYMENT_PUBLISHED_EXECUTION_DEFAULTS"',
      ],
      {
        cwd: repoRoot,
        env: {
          ...process.env,
          RIVET_DEPLOYMENT_TOPOLOGY: 'replicated',
          RIVET_DEPLOYMENT_STORAGE_MODE: 'managed',
          RIVET_DEPLOYMENT_STORAGE_BUCKET: 'chart-bucket',
          RIVET_DEPLOYMENT_STORAGE_PREFIX: 'tenant/workflows/',
          RIVET_DEPLOYMENT_PUBLISHED_EXECUTION_DEFAULTS: defaults,
        },
        encoding: 'utf8',
      },
    );
    assert.equal(output, `replicated|managed|chart-bucket|tenant/workflows/|from-vault|${defaults}`);
  }
});

test('dotenv cannot redirect replicated or single-host scratch paths but standalone remains configurable', (context) => {
  const shell = process.platform === 'win32' ? 'C:/Program Files/Git/usr/bin/sh.exe' : 'sh';
  if (process.platform === 'win32' && !fs.existsSync(shell)) {
    context.skip('A POSIX shell is unavailable on this Windows host');
    return;
  }
  const script =
    '. deploy/studio-server/images/lib/load-env.sh\n' +
    'load_optional_dotenv() { RIVET_DEPLOYMENT_TOPOLOGY=standalone; TMPDIR=/home/rivet/unsafe; npm_config_cache=/home/rivet/.npm; NPM_CONFIG_CACHE=/home/rivet/uppercase; XDG_CACHE_HOME=/home/rivet/.cache; RIVET_PROJECT_BUNDLE_SCRATCH_ROOT=/tmp/unsafe; RIVET_DEPLOYMENT_STORAGE_ACCESS_KEY=from-vault; }\n' +
    'load_optional_dotenv_preserving_deployment_storage /vault/dotenv\n' +
    'printf "%s|%s|%s|%s|%s|%s|%s" "$RIVET_DEPLOYMENT_TOPOLOGY" "$TMPDIR" "$npm_config_cache" "$XDG_CACHE_HOME" "${NPM_CONFIG_CACHE-unset}" "$RIVET_DEPLOYMENT_STORAGE_ACCESS_KEY" "$RIVET_PROJECT_BUNDLE_SCRATCH_ROOT"';
  const run = (topology: string) =>
    execFileSync(shell, ['-c', script], {
      cwd: repoRoot,
      env: {
        ...process.env,
        RIVET_DEPLOYMENT_TOPOLOGY: topology,
        RIVET_PROJECT_BUNDLE_SCRATCH_ROOT: '/data/project-bundles',
      },
      encoding: 'utf8',
    });
  assert.equal(run('replicated'), 'replicated|/tmp|/tmp/npm-cache|/tmp/cache|unset|from-vault|/data/project-bundles');
  assert.equal(run('single-host'), 'single-host|/tmp|/tmp/npm-cache|/tmp/cache|unset|from-vault|/data/project-bundles');
  assert.equal(
    run('standalone'),
    'standalone|/home/rivet/unsafe|/home/rivet/.npm|/home/rivet/.cache|/home/rivet/uppercase|from-vault|/tmp/unsafe',
  );
});

test('Vault may supply a database password but cannot redirect Kubernetes PostgreSQL', (context) => {
  const shell = process.platform === 'win32' ? 'C:/Program Files/Git/usr/bin/sh.exe' : 'sh';
  if (process.platform === 'win32' && !fs.existsSync(shell)) {
    context.skip('A POSIX shell is unavailable on this Windows host');
    return;
  }
  const result = spawnSync(
    shell,
    [
      '-c',
      '. deploy/studio-server/images/lib/load-env.sh\n' +
        'load_optional_dotenv() { RIVET_DEPLOYMENT_DATABASE_CONNECTION_STRING=postgres://wrong; RIVET_DEPLOYMENT_DATABASE_HOST=wrong; RIVET_DEPLOYMENT_DATABASE_PORT=9999; RIVET_DEPLOYMENT_DATABASE_NAME=wrong; RIVET_DEPLOYMENT_DATABASE_USERNAME=wrong; RIVET_DEPLOYMENT_DATABASE_POOL_MAX=999; RIVET_DEPLOYMENT_DATABASE_PASSWORD=from-vault; }\n' +
        'load_optional_dotenv_preserving_deployment_storage /vault/dotenv\n' +
        'printf "%s|%s|%s|%s|%s|%s|%s" "$RIVET_DEPLOYMENT_DATABASE_CONNECTION_STRING" "$RIVET_DEPLOYMENT_DATABASE_HOST" "$RIVET_DEPLOYMENT_DATABASE_PORT" "$RIVET_DEPLOYMENT_DATABASE_NAME" "$RIVET_DEPLOYMENT_DATABASE_USERNAME" "$RIVET_DEPLOYMENT_DATABASE_POOL_MAX" "$RIVET_DEPLOYMENT_DATABASE_PASSWORD"',
    ],
    {
      cwd: repoRoot,
      env: {
        ...process.env,
        RIVET_DEPLOYMENT_TOPOLOGY: 'replicated',
        RIVET_DEPLOYMENT_DATABASE_CONNECTION_STRING: '',
        RIVET_DEPLOYMENT_DATABASE_HOST: 'chart-postgres',
        RIVET_DEPLOYMENT_DATABASE_PORT: '5432',
        RIVET_DEPLOYMENT_DATABASE_NAME: 'rivet',
        RIVET_DEPLOYMENT_DATABASE_USERNAME: 'rivet-user',
        RIVET_DEPLOYMENT_DATABASE_POOL_MAX: '10',
      },
      encoding: 'utf8',
      timeout: 10000,
    },
  );
  assert.ifError(result.error);
  assert.equal(result.status, 0, `Shell exit=${result.status}, signal=${result.signal}: ${result.stderr}`);
  assert.equal(result.stdout, '|chart-postgres|5432|rivet|rivet-user|10|from-vault');
});

test('chart passes the workflow prefix to bootstrap and rejects unsafe object namespaces', async () => {
  const rendered = await renderLocalKubernetesChartWithOverrides(['objectStorage.prefix=tenant/workflows/']);
  assert.match(rendered, /name: RIVET_DEPLOYMENT_STORAGE_PREFIX\s*\n\s*value: "tenant\/workflows\/"/);
  await assertHelmTemplateFails(
    ['objectStorage.prefix=../workflows/'],
    /objectStorage\.prefix must be a safe relative path/,
  );
  await assertHelmTemplateFails(
    ['objectStorage.prefix=runtime-libraries/workflows/'],
    /objectStorage\.prefix must be a safe relative path/,
  );
  await assertHelmTemplateFails(
    ['objectStorage.endpoint=https://objects.example.test/path'],
    /objectStorage\.endpoint must be an HTTP\(S\) origin/,
  );
});

test('hosted Evaluations share the editor backend without a dedicated workload, Service or database pool', async () => {
  const renderedChart = await renderLocalKubernetesChartWithOverrides([
    'hostedEvaluations.enabled=true',
    'metrics.enabled=true',
    'metrics.serviceMonitor.enabled=true',
    'replicaCount.evaluation=0',
    'postgres.maxConnections=80',
  ]);
  const workloads = deploymentYaml.parseAllDocuments(renderedChart).map((document) => document.toJS());
  const backend = workloads
    .find((resource) => resource.kind === 'StatefulSet')!
    .spec!.template!.spec.containers.find((container) => container.name === 'backend')!;
  const env = new Map(backend.env!.map((entry) => [entry.name, entry.value]));
  assert.equal(env.get('RIVET_API_PROFILE'), 'control');
  assert.equal(env.get('RIVET_HOSTED_EVALUATIONS_ENABLED'), 'true');
  assert.equal(env.get('RIVET_HOSTED_EVALUATIONS_WORKER_CONCURRENCY'), '1');
  assert.equal(env.get('RIVET_HOSTED_EVALUATIONS_MAX_JOBS_PER_RUN'), '2000');
  assert.equal(env.get('RIVET_HOSTED_EVALUATIONS_MAX_OUTSTANDING_JOBS'), '10000');
  assert.doesNotMatch(renderedChart, /app\.kubernetes\.io\/component: evaluation|name: rivet-rivet-evaluation/);
  assert.equal(env.has('RIVET_LEGACY_RESTORE_EVALUATION_READY_URL'), false);
  assert.doesNotMatch(
    renderedChart,
    /name: RIVET_EVALUATION_UPSTREAM_HOST/,
    'the public proxy must not receive an Evaluation-worker upstream',
  );

  await assertHelmTemplateFails(
    ['hostedEvaluations.workerConcurrency=0'],
    /hostedEvaluations\.workerConcurrency must be an integer between 1 and 8/,
  );
  await assertHelmTemplateFails(
    ['hostedEvaluations.leaseMs=14000'],
    /hostedEvaluations\.leaseMs must be an integer between 15000 and 600000/,
  );
  await assertHelmTemplateFails(
    ['hostedEvaluations.maxJobsPerRun=0'],
    /hostedEvaluations\.maxJobsPerRun must be an integer between 1 and 100000/,
  );
  await assertHelmTemplateFails(
    ['hostedEvaluations.maxJobsPerRun=20', 'hostedEvaluations.maxOutstandingJobs=19'],
    /hostedEvaluations\.maxOutstandingJobs must be an integer between maxJobsPerRun and 1000000/,
  );
  await assertHelmTemplateFails(
    ['env.RIVET_HOSTED_EVALUATIONS_ENABLED=true'],
    /env\.RIVET_HOSTED_EVALUATIONS_ENABLED is chart-owned; configure hostedEvaluations instead/,
  );
  await assertHelmTemplateFails(
    ['hostedEvaluations.enabled=true', 'postgres.maxConnections=79'],
    /requires 80 connections/,
  );
});

test('chart owns the published execution admission policy only on execution API pods', async () => {
  const renderedChart = await renderLocalKubernetesChart();
  const apiEntrypoint = readRepoFile('deploy/studio-server/images/api/entrypoint.sh');
  const validationTemplate = readRepoFile('deploy/studio-server/helm/templates/validate-values.yaml');
  const productionOverlay = readRepoFile('deploy/studio-server/helm/overlays/prod.yaml');

  assert.match(
    renderedChart,
    /name: RIVET_API_PROFILE\s*\n\s*value: "execution"[\s\S]*?name: RIVET_DEPLOYMENT_PUBLISHED_EXECUTION_ADMISSION_MODE\s*\n\s*value: "disabled"[\s\S]*?name: RIVET_DEPLOYMENT_PUBLISHED_EXECUTION_MAX_ACTIVE_RUNS\s*\n\s*value: "4"[\s\S]*?name: RIVET_DEPLOYMENT_PUBLISHED_EXECUTION_RETRY_AFTER_SECONDS\s*\n\s*value: "1"/,
  );
  assert.equal(
    (renderedChart.match(/name: RIVET_DEPLOYMENT_PUBLISHED_EXECUTION_ADMISSION_MODE/g) ?? []).length,
    1,
    'only the execution API pod should receive the public admission policy',
  );
  assert.match(
    productionOverlay,
    /publishedExecutionAdmission:\s*\n\s*mode: enforce\s*\n\s*maxActiveRunsPerPod: 4\s*\n\s*retryAfterSeconds: 1/,
  );
  assert.match(
    validationTemplate,
    /RIVET_PUBLISHED_EXECUTION_ADMISSION_MODE[\s\S]*configure publishedExecutionAdmission instead/,
  );
  assert.match(
    apiEntrypoint,
    /deployment_published_execution_admission_mode="\$\{RIVET_DEPLOYMENT_PUBLISHED_EXECUTION_ADMISSION_MODE:-\}"[\s\S]*load_optional_dotenv_preserving_deployment_storage \/vault\/dotenv[\s\S]*RIVET_PUBLISHED_EXECUTION_ADMISSION_MODE "\$deployment_published_execution_admission_mode"/,
  );

  await assertHelmTemplateFails(
    ['publishedExecutionAdmission.mode=queue'],
    /publishedExecutionAdmission\.mode must be disabled, observe, or enforce/,
  );
  await assertHelmTemplateFails(
    ['publishedExecutionAdmission.maxActiveRunsPerPod=0'],
    /publishedExecutionAdmission\.maxActiveRunsPerPod must be an integer between 1 and 10000/,
  );
  await assertHelmTemplateFails(
    ['writableVolumeLimits.workspace=0Gi'],
    /writableVolumeLimits\.workspace must be a positive binary Kubernetes quantity such as 2Gi/,
  );
  await assertHelmTemplateFails(
    ['tmpVolume.nodeTmpSizeLimit=0Gi'],
    /tmpVolume\.nodeTmpSizeLimit must be a positive binary Kubernetes quantity such as 1Gi/,
  );
  await assertHelmTemplateFails(['tmpVolume.path=/tmp'], /tmpVolume\.path must be \/var\/tmp/);
  await assertHelmTemplateFails(
    ['tmpVolume.name=node-tmp'],
    /tmpVolume\.name must differ from the reserved node-tmp volume name/,
  );
  await assertHelmTemplateFails(
    ['release.production.enabled=true', 'tmpVolume.enabled=false'],
    /production requires tmpVolume\.enabled=true/,
  );
  await assertHelmTemplateFails(
    ['resources.execution.requests.memory=not-a-quantity'],
    /resources\.execution\.requests\.memory must be a positive Kubernetes quantity string when set/,
  );
  await assertHelmTemplateFails(
    ['resources.execution.requests.memory=1..Gi'],
    /resources\.execution\.requests\.memory must be a positive Kubernetes quantity string when set/,
  );
  await assertHelmTemplateFails(
    ['resources.execution.limits.ephemeral-storage=1'],
    /resources\.execution\.limits\.ephemeral-storage must be a positive Kubernetes quantity string when set/,
  );
  await assertHelmTemplateFails(
    ['resources.execution.requests.memory=0Mi'],
    /resources\.execution\.requests\.memory must be a positive Kubernetes quantity string when set/,
  );
  await assertHelmTemplateFails(
    ['env.RIVET_PUBLISHED_EXECUTION_ADMISSION_MODE=enforce'],
    /RIVET_PUBLISHED_EXECUTION_ADMISSION_MODE[\s\S]*configure publishedExecutionAdmission instead/,
  );
  await assertHelmTemplateFails(
    ['env.RIVET_MANAGED_MAINTENANCE_ENABLED=false'],
    /RIVET_MANAGED_MAINTENANCE_ENABLED[\s\S]*configure managedMaintenance instead/,
  );
  await assertHelmTemplateFails(
    ['managedMaintenance.leaseMs=1'],
    /managedMaintenance\.leaseMs must be an integer between 15000 and 600000/,
  );
  await assertHelmTemplateFails(
    ['evaluationRetention.mode=remove'],
    /evaluationRetention\.mode must be audit, enforce, or disabled/,
  );
  await assertHelmTemplateFails(
    ['env.RIVET_MANAGED_EVALUATION_RETENTION_MODE=enforce'],
    /RIVET_MANAGED_EVALUATION_RETENTION_MODE[\s\S]*configure evaluationRetention\.mode instead/,
  );
  await assertHelmTemplateFails(
    ['staleUploadRetention.mode=remove'],
    /staleUploadRetention\.mode must be audit, enforce, or disabled/,
  );
  await assertHelmTemplateFails(
    ['staleUploadRetention.minimumCandidateAgeHours=12'],
    /staleUploadRetention\.minimumCandidateAgeHours must be an integer between 24 and 720/,
  );
  await assertHelmTemplateFails(
    ['staleUploadRetention.requiredCompletedScans=1'],
    /staleUploadRetention\.requiredCompletedScans must be an integer between 2 and 10/,
  );
  await assertHelmTemplateFails(
    ['env.RIVET_MANAGED_STALE_UPLOAD_RETENTION_MODE=enforce'],
    /RIVET_MANAGED_STALE_UPLOAD_RETENTION_MODE[\s\S]*configure staleUploadRetention instead/,
  );
});

test('chart makes pull-only metrics and Prometheus Operator resources explicit opt-ins', async () => {
  const defaultChart = await renderLocalKubernetesChart();
  const metricsChart = await renderLocalKubernetesChartWithOverrides([
    'metrics.enabled=true',
    'metrics.serviceMonitor.enabled=true',
    'metrics.prometheusRule.enabled=true',
    'metrics.serviceMonitor.interval=1h30m',
    'metrics.serviceMonitor.additionalLabels.release=prometheus',
    'metrics.prometheusRule.failureModeAlerts.enabled=true',
    'metrics.prometheusRule.clusterStateAlerts.enabled=true',
  ]);
  const apiEntrypoint = readRepoFile('deploy/studio-server/images/api/entrypoint.sh');
  const dashboardChart = await renderLocalKubernetesChartWithOverrides([
    'metrics.enabled=true',
    'metrics.grafanaDashboards.enabled=true',
  ]);
  const validationTemplate = readRepoFile('deploy/studio-server/helm/templates/validate-values.yaml');

  assert.doesNotMatch(defaultChart, /kind: ServiceMonitor|kind: PrometheusRule/);
  assert.equal((metricsChart.match(/kind: ServiceMonitor/g) ?? []).length, 2);
  assert.doesNotMatch(defaultChart, /name: rivet-rivet-grafana-dashboards/);
  assert.match(
    dashboardChart,
    /kind: ConfigMap[\s\S]*?name: rivet-rivet-grafana-dashboards[\s\S]*?grafana_dashboard: "1"[\s\S]*?rivet-control-plane\.json:[\s\S]*?uid": "rivet-published-execution"/,
  );
  assert.doesNotMatch(dashboardChart, /DS_PROMETHEUS/);
  assert.match(dashboardChart, /"uid": "\$datasource"[\s\S]*?"type": "datasource"/);
  const evaluationMetricsChart = await renderLocalKubernetesChartWithOverrides([
    'hostedEvaluations.enabled=true',
    'metrics.enabled=true',
    'metrics.serviceMonitor.enabled=true',
  ]);
  assert.equal((evaluationMetricsChart.match(/kind: ServiceMonitor/g) ?? []).length, 2);
  assert.match(
    evaluationMetricsChart,
    /name: rivet-rivet-api-metrics[\s\S]*?app\.kubernetes\.io\/component: api[\s\S]*?path: \/metrics/,
  );
  assert.match(metricsChart, /interval: "1h30m"/);
  assert.match(
    metricsChart,
    /name: rivet-rivet-api-metrics[\s\S]*?app\.kubernetes\.io\/component: api[\s\S]*?path: \/metrics/,
  );
  assert.match(
    metricsChart,
    /name: rivet-rivet-execution-metrics[\s\S]*?app\.kubernetes\.io\/component: execution[\s\S]*?path: \/metrics/,
  );
  assert.match(metricsChart, /kind: PrometheusRule[\s\S]*?alert: RivetExecutionReadinessUnavailable/);
  assert.match(metricsChart, /alert: RivetPublishedExecutionAdmissionSaturated/);
  assert.match(metricsChart, /alert: RivetPostgresPoolWaiters/);
  assert.match(metricsChart, /alert: RivetRuntimeLibraryJobFailures/);
  assert.match(metricsChart, /alert: RivetManagedMaintenanceStale/);
  assert.match(metricsChart, /alert: RivetManagedDeletionOutboxBlocked/);
  assert.match(metricsChart, /alert: RivetHostedEvaluationQueueSaturated/);
  assert.match(metricsChart, /alert: RivetAppSettingsReplicaSynchronizationStale/);
  assert.match(metricsChart, /alert: RivetPublishedExecutionContainerRestarts/);
  assert.match(metricsChart, /alert: RivetPublishedExecutionContainerOOMKilled/);
  assert.match(metricsChart, /alert: RivetPublishedExecutionPodEvicted/);
  assert.match(
    metricsChart,
    /sum by \(namespace, profile\) \(time\(\) - rivet_managed_settings_last_success_timestamp_seconds > 900\) > 0/,
  );
  assert.doesNotMatch(defaultChart, /alert: RivetPostgresPoolWaiters/);
  assert.equal(
    (metricsChart.match(/name: RIVET_DEPLOYMENT_METRICS_ENABLED\s*\n\s*value: "true"/g) ?? []).length,
    2,
    'both direct API services must opt in before they expose /metrics',
  );
  assert.match(
    apiEntrypoint,
    /deployment_metrics_enabled="\$\{RIVET_DEPLOYMENT_METRICS_ENABLED:-\}"[\s\S]*?load_optional_dotenv_preserving_deployment_storage \/vault\/dotenv[\s\S]*?RIVET_METRICS_ENABLED "\$deployment_metrics_enabled"/,
  );
  await assertHelmTemplateFails(
    ['metrics.prometheusRule.failureModeAlerts.enabled=true'],
    /requires metrics\.prometheusRule\.enabled=true/,
  );
  await assertHelmTemplateFails(
    ['metrics.prometheusRule.clusterStateAlerts.enabled=true'],
    /requires metrics\.prometheusRule\.enabled=true/,
  );
  await assertHelmTemplateFails(
    ['metrics.prometheusRule.clusterStateAlerts.restartIncrease=0'],
    /restartIncrease must be greater than zero/,
  );
  await assertHelmTemplateFails(
    ['metrics.prometheusRule.failureModeAlerts.evaluationQueueUtilization=1.1'],
    /must be a number greater than zero and at most one/,
  );
  assert.match(validationTemplate, /RIVET_METRICS_ENABLED[\s\S]*?configure metrics instead/);

  await assertHelmTemplateFails(
    ['metrics.serviceMonitor.enabled=true'],
    /metrics\.serviceMonitor\.enabled requires metrics\.enabled=true/,
  );
  await assertHelmTemplateFails(
    ['env.RIVET_METRICS_ENABLED=true'],
    /RIVET_METRICS_ENABLED[\s\S]*configure metrics instead/,
  );
  await assertHelmTemplateFails(
    ['metrics.serviceMonitor.interval=0s'],
    /metrics\.serviceMonitor\.interval must be a positive Prometheus duration/,
  );
  await assertHelmTemplateFails(
    ['metrics.serviceMonitor.additionalLabels=invalid'],
    /metrics\.serviceMonitor\.additionalLabels must be a map/,
  );
  await assertHelmTemplateFails(
    ['metrics.grafanaDashboards.enabled=true'],
    /metrics\.grafanaDashboards\.enabled requires metrics\.enabled=true/,
  );
});
test('chart exposes aggregate proxy metrics only through opt-in internal resources', async () => {
  const defaultChart = await renderLocalKubernetesChart();
  const proxyMetricsChart = await renderLocalKubernetesChartWithOverrides([
    'metrics.enabled=true',
    'metrics.proxyExporter.enabled=true',
    'metrics.serviceMonitor.enabled=true',
  ]);
  const proxyTemplate = readRepoFile('deploy/studio-server/images/proxy/default.conf.template');

  assert.doesNotMatch(defaultChart, /name: metrics-exporter/);
  assert.doesNotMatch(defaultChart, /name: rivet-rivet-proxy-metrics/);
  assert.match(
    proxyTemplate,
    /server \{\s*listen 127\.0\.0\.1:18080;[\s\S]*?location = \/stub_status \{\s*stub_status;/,
  );
  assert.match(
    proxyTemplate,
    /server \{\s*listen \$\{RIVET_PROXY_INTERNAL_LISTEN\};[\s\S]*?include \$\{RIVET_PUBLIC_ROUTES_INCLUDE_FILE\};/,
  );
  assert.doesNotMatch(proxyTemplate, /listen \$\{RIVET_PROXY_INTERNAL_LISTEN\};[\s\S]*?location = \/metrics/);

  assert.match(
    proxyMetricsChart,
    /name: metrics-exporter[\s\S]*?image: nginx\/nginx-prometheus-exporter@sha256:9f6d963bb2b19d706d401cc3e2c3ea8de2f1c471b96a2156ca45e76f650b1625[\s\S]*?--nginx\.scrape-uri=http:\/\/127\.0\.0\.1:18080\/stub_status/,
  );
  assert.match(
    proxyMetricsChart,
    /name: rivet-rivet-proxy[\s\S]*?name: metrics\s*\n\s*port: 9113\s*\n\s*targetPort: metrics/,
  );
  assert.match(
    proxyMetricsChart,
    /name: rivet-rivet-proxy-metrics[\s\S]*?app\.kubernetes\.io\/component: proxy[\s\S]*?port: metrics[\s\S]*?path: \/metrics/,
  );

  await assertHelmTemplateFails(
    ['metrics.proxyExporter.enabled=true'],
    /metrics\.proxyExporter\.enabled requires metrics\.enabled=true/,
  );
  await assertHelmTemplateFails(
    ['metrics.enabled=true', 'metrics.proxyExporter.enabled=true', 'metrics.proxyExporter.port=80'],
    /metrics\.proxyExporter\.port must be an unprivileged TCP port between 1024 and 65535/,
  );
  await assertHelmTemplateFails(
    ['metrics.enabled=true', 'metrics.proxyExporter.enabled=true', 'metrics.proxyExporter.resources.requests.memory='],
    /metrics\.proxyExporter\.resources\.requests\.memory must be a positive Kubernetes quantity string/,
  );
  await assertHelmTemplateFails(
    ['metrics.enabled=true', 'metrics.proxyExporter.enabled=true', 'metrics.proxyExporter.port=9113.5'],
    /metrics\.proxyExporter\.port must be a positive whole-number TCP port/,
    '--set-json',
  );
  await assertHelmTemplateFails(
    ['webAppActionRetention.retentionHours=1.5'],
    /webAppActionRetention\.retentionHours must be a positive whole number of hours/,
    '--set-json',
  );
});

test('chart rejects fractional native values for integral runtime and Kubernetes controls', async () => {
  for (const [override, expectedMessage] of [
    [
      'hostedEvaluations.workerConcurrency=1.5',
      /hostedEvaluations\.workerConcurrency must be a non-negative whole number/,
    ],
    [
      'publishedExecutionAdmission.maxActiveRunsPerPod=4.5',
      /publishedExecutionAdmission\.maxActiveRunsPerPod must be a non-negative whole number/,
    ],
    ['postgres.poolMaxPerApiPod=10.5', /postgres\.poolMaxPerApiPod must be a non-negative whole number/],
    ['postgres.port=5432.5', /postgres\.port must be a non-negative whole number/],
    ['service.api.targetPort=8080.5', /service\.api\.targetPort must be a non-negative whole number/],
    [
      'autoscaling.execution.maxReplicas=10.5',
      /autoscaling\.execution\.maxReplicas must be a non-negative whole number/,
    ],
    ['managedMaintenance.batchSize=100.5', /managedMaintenance\.batchSize must be a non-negative whole number/],
    [
      'workflowSchema.compatibility.maximumVersion=10.5',
      /workflowSchema\.compatibility\.maximumVersion must be a non-negative whole number/,
    ],
    [
      'lifecycle.probes.readiness.failureThreshold=2.5',
      /lifecycle\.probes\.readiness\.failureThreshold must be a non-negative whole number/,
    ],
    [
      'availability.topologySpread.maxSkew=1.5',
      /availability\.topologySpread\.maxSkew must be a non-negative whole number/,
    ],
  ] as const) {
    await assertHelmTemplateFails([override], expectedMessage, '--set-json');
  }
});

test('chart serializes managed workflow migrations before verify-only API workloads start', async () => {
  const renderedChart = await renderLocalKubernetesChart();
  const upgradeJob = (await renderLocalKubernetesChartWithOverrides([], true))
    .split('# Source: rivet/templates/workflow-schema-migration-job.yaml')[1]
    ?.split('\n---\n')[0];
  assert.ok(upgradeJob);
  assert.match(upgradeJob, /RIVET_MANAGED_SCHEMA_MIGRATION_POLICY="rolling"/);
  assert.match(upgradeJob, /backoffLimit: 0/);
  assert.match(
    upgradeJob,
    new RegExp(
      `RIVET_MANAGED_WORKFLOW_SCHEMA_MIN_VERSION="${CURRENT_MANAGED_WORKFLOW_SCHEMA_VERSION}" RIVET_MANAGED_WORKFLOW_SCHEMA_MAX_VERSION="${CURRENT_MANAGED_WORKFLOW_SCHEMA_VERSION}"`,
    ),
  );
  const renderedChartWithRollbackWindow = await renderLocalKubernetesChartWithOverrides([
    'workflowSchema.compatibility.minimumVersion=1',
  ]);
  const migrationJobDocument = renderedChart
    .split('# Source: rivet/templates/workflow-schema-migration-job.yaml')[1]
    ?.split('\n---\n')[0];
  const chartHelpers = readRepoFile('deploy/studio-server/helm/templates/_helpers.tpl');
  const migrationJobTemplate = readRepoFile('deploy/studio-server/helm/templates/workflow-schema-migration-job.yaml');

  assert.ok(migrationJobDocument, 'rendered chart should contain the workflow schema migration Job');

  assert.match(renderedChart, /kind: Job[\s\S]*?app\.kubernetes\.io\/component: workflow-schema-migration/);
  assert.match(renderedChart, /helm\.sh\/hook: pre-install,pre-upgrade/);
  assert.match(renderedChart, /helm\.sh\/hook-delete-policy: before-hook-creation,hook-succeeded/);
  assert.match(migrationJobTemplate, /include "rivet\.vaultAnnotations"/);
  assert.match(chartHelpers, /vault\.hashicorp\.com\/agent-pre-populate-only: "true"/);
  assert.match(
    renderedChart,
    new RegExp(
      `RIVET_MANAGED_WORKFLOW_SCHEMA_MIN_VERSION="${CURRENT_MANAGED_WORKFLOW_SCHEMA_VERSION}" RIVET_MANAGED_WORKFLOW_SCHEMA_MAX_VERSION="${CURRENT_MANAGED_WORKFLOW_SCHEMA_VERSION}" node /app/packages/studio-server-api/dist/studio-server-api/src/scripts/migrate-managed-workflow-schema\\.js migrate; RIVET_DEPLOYMENT_STORAGE_SEED_MISSING=1 node /app/packages/studio-server-api/dist/studio-server-api/src/scripts/import-managed-app-settings\\.js; node /app/packages/studio-server-api/dist/studio-server-api/src/scripts/project-managed-app-settings\\.js`,
    ),
  );
  assert.match(
    renderedChartWithRollbackWindow,
    new RegExp(
      `RIVET_MANAGED_WORKFLOW_SCHEMA_MIN_VERSION="${CURRENT_MANAGED_WORKFLOW_SCHEMA_VERSION}" RIVET_MANAGED_WORKFLOW_SCHEMA_MAX_VERSION="${CURRENT_MANAGED_WORKFLOW_SCHEMA_VERSION}" node /app/packages/studio-server-api/dist/studio-server-api/src/scripts/migrate-managed-workflow-schema\\.js migrate`,
    ),
    'the migration Job must use the exact candidate version even when serving pods support a lower rollback version',
  );
  assert.match(migrationJobDocument, /name: RIVET_APP_DATA_ROOT\s*\n\s*value: "\/var\/tmp\/rivet-migration-app-data"/);
  const migrationEnvironmentNames = [...migrationJobDocument.matchAll(/^\s+- name: (RIVET_[A-Z0-9_]+)\s*$/gm)].map(
    (match) => match[1],
  );
  assert.equal(
    new Set(migrationEnvironmentNames).size,
    migrationEnvironmentNames.length,
    'the migration Job must not declare duplicate Rivet environment variables',
  );
  assert.doesNotMatch(migrationJobDocument, /persistentVolumeClaim:|claimName:|mountPath: \/data\/rivet-app/);
  assert.match(
    renderedChart,
    /app\.kubernetes\.io\/component: workflow-schema-migration[\s\S]*?name: RIVET_BUILD_VERSION\s*\n\s*value: "rivet-local\/api:dev"/,
  );
  assert.match(
    renderedChart,
    /app\.kubernetes\.io\/component: workflow-schema-migration[\s\S]*?name: migrate[\s\S]*?resources:\s*\n\s*requests:\s*\n\s*cpu: 250m\s*\n\s*memory: 512Mi/,
  );
  assert.equal(
    (renderedChart.match(/name: RIVET_DEPLOYMENT_MANAGED_WORKFLOW_SCHEMA_MODE\s*\n\s*value: verify/g) ?? []).length,
    2,
    'control and execution API pods must verify the schema instead of mutating it',
  );
  const kubernetesVerifier = readRepoFile('deploy/studio-server/scripts/verify-kubernetes.mjs');
  assert.match(kubernetesVerifier, /readManagedWorkflowSchemaReleaseContract\(rootDir\)\.version/);
  assert.doesNotMatch(kubernetesVerifier, /managedWorkflowSchemaVersion=3/);
  assert.match(
    readRepoFile('deploy/studio-server/images/api/entrypoint.sh'),
    /deployment_managed_workflow_schema_mode="\$\{RIVET_DEPLOYMENT_MANAGED_WORKFLOW_SCHEMA_MODE:-\}"[\s\S]*load_optional_dotenv_preserving_deployment_storage \/vault\/dotenv[\s\S]*RIVET_MANAGED_WORKFLOW_SCHEMA_MODE="\$deployment_managed_workflow_schema_mode"/,
  );
});

test('Vault dotenv injection runs before chart init containers and reserves bounded agent resources', async () => {
  const chartHelpers = readRepoFile('deploy/studio-server/helm/templates/_helpers.tpl');
  const renderedChart = await renderLocalKubernetesChartWithOverrides([
    'vault.enabled=true',
    'vault.role=contract-test',
    'vault.secretPath=secret/data/rivet/contract-test',
    'vault.dotenvTemplate=RIVET_KEY=secret/data/rivet/contract-test',
  ]);

  assert.match(
    chartHelpers,
    /range \$key, \$value := \.Values\.vault\.annotations[\s\S]*?vault\.hashicorp\.com\/agent-init-first: "true"/,
  );
  assert.match(
    chartHelpers,
    /agent-init-first: "true"[\s\S]*?agent-requests-cpu:[\s\S]*?agent-requests-mem:[\s\S]*?agent-requests-ephemeral:[\s\S]*?agent-limits-cpu:[\s\S]*?agent-limits-mem:[\s\S]*?agent-limits-ephemeral:/,
  );
  for (const annotation of [
    'agent-init-first: "true"',
    'agent-requests-cpu: "50m"',
    'agent-requests-mem: "64Mi"',
    'agent-requests-ephemeral: "64Mi"',
    'agent-limits-cpu: "250m"',
    'agent-limits-mem: "128Mi"',
    'agent-limits-ephemeral: "256Mi"',
  ]) {
    assert.equal(
      (renderedChart.match(new RegExp(`vault\\.hashicorp\\.com/${annotation}`, 'g')) ?? []).length,
      4,
      `every Vault-injected workload should emit ${annotation}`,
    );
  }

  await assertHelmTemplateFails(
    [
      'vault.enabled=true',
      'vault.role=contract-test',
      'vault.secretPath=secret/data/rivet/contract-test',
      'vault.dotenvTemplate=RIVET_KEY=secret/data/rivet/contract-test',
      'vault.agentResources.requests.cpu=not-a-quantity',
    ],
    /vault\.agentResources\.requests\.cpu must be a positive Kubernetes quantity string/,
  );
  await assertHelmTemplateFails(
    [
      'vault.enabled=true',
      'vault.role=contract-test',
      'vault.secretPath=secret/data/rivet/contract-test',
      'vault.dotenvTemplate=RIVET_KEY=secret/data/rivet/contract-test',
      'vault.agentResources.limits.ephemeral-storage=0Mi',
    ],
    /vault\.agentResources\.limits\.ephemeral-storage must be a positive Kubernetes quantity string/,
  );
});

test('chart can delegate migration execution but never lets API replicas become schema writers', async () => {
  const renderedChart = await renderLocalKubernetesChartWithOverrides(['workflowSchema.migrationJob.enabled=false']);

  assert.doesNotMatch(renderedChart, /app\.kubernetes\.io\/component: workflow-schema-migration/);
  assert.equal(
    (renderedChart.match(/name: RIVET_DEPLOYMENT_MANAGED_WORKFLOW_SCHEMA_MODE\s*\n\s*value: verify/g) ?? []).length,
    2,
  );
  await assertHelmTemplateFails(
    ['env.RIVET_MANAGED_WORKFLOW_SCHEMA_MODE=migrate'],
    /env\.RIVET_MANAGED_WORKFLOW_SCHEMA_MODE is chart-owned/,
  );
  await assertHelmTemplateFails(
    ['env.RIVET_DEPLOYMENT_MANAGED_WORKFLOW_SCHEMA_MODE=migrate'],
    /internal chart-owned startup policy/,
  );
  for (const name of [
    'RIVET_MANAGED_WORKFLOW_SCHEMA_MIN_VERSION',
    'RIVET_MANAGED_WORKFLOW_SCHEMA_MAX_VERSION',
    'RIVET_DEPLOYMENT_MANAGED_WORKFLOW_SCHEMA_MIN_VERSION',
    'RIVET_DEPLOYMENT_MANAGED_WORKFLOW_SCHEMA_MAX_VERSION',
  ]) {
    await assertHelmTemplateFails([`env.${name}=23`], /chart-owned/);
  }
});

test('chart validation keeps the default singleton and explicitly guarded HA boundaries', async () => {
  const validateValuesTemplate = readRepoFile('deploy/studio-server/helm/templates/validate-values.yaml');
  const backendStatefulSet = await renderLocalKubernetesChart();

  assert.match(validateValuesTemplate, /workflowStorage\.backend=managed and runtimeLibraries\.backend=managed/);
  assert.match(
    validateValuesTemplate,
    /replicaCount\.backend=1 is required because \/ws\/latest-debugger and co-located editor executor session routing remain process-local control-plane features/,
  );
  assert.match(
    validateValuesTemplate,
    /autoscaling\.backend\.enabled=false is required because \/ws\/latest-debugger and co-located editor executor session routing remain process-local control-plane features/,
  );
  assert.match(
    validateValuesTemplate,
    /appSettings\.backend=postgres so settings remain consistent across replicas without a shared app-data volume/,
  );
  assert.match(backendStatefulSet, /replicas: 1/);
  assert.match(backendStatefulSet, /podManagementPolicy: OrderedReady/);
  assert.match(backendStatefulSet, /updateStrategy:\s*\n\s*type: RollingUpdate/);
  const ha = await renderLocalKubernetesChartWithOverrides([
    'ha.enabled=true',
    'replicaCount.backend=2',
    'postgres.maxConnections=250',
  ]);
  assert.match(ha, /name: rivet-rivet-ha-backend/);
  assert.match(ha, /name: rivet-rivet-maintenance-backend/);
  assert.match(ha, /type: OnDelete/);
  assert.match(ha, /kind: PodDisruptionBudget[\s\S]*?minAvailable: 2/);
  const documents = deploymentYaml.parseAllDocuments(ha).map((d) => d.toJS());
  const owners = documents.filter((d) => d.kind === 'StatefulSet');
  assert.equal(owners.length, 3);
  const executionOwner = owners.find((d) =>
    d.spec?.template?.spec.containers[0]?.ports?.some((p) => p.name === 'exec-health'),
  );
  assert.ok(executionOwner, 'HA execution must expose supervisor health, separate from application admission');
  assert.equal(executionOwner.spec!.template!.spec.containers[0]!.readinessProbe?.httpGet.port, 'exec-health');
  for (const owner of owners)
    for (const container of owner.spec!.template!.spec.containers)
      for (const port of container.ports ?? [])
        assert.ok(port.name.length <= 15, 'Kubernetes port names are limited to 15 characters');
  const backend = owners.find((d) =>
    d.spec?.template?.spec.containers[0]?.env?.some((e) => e.name === 'RIVET_HA_MAINTENANCE' && e.value === '0'),
  )!;
  assert.ok(backend);
  assert.ok(!backend.spec!.template!.spec.volumes.some((v) => v.name === 'legacy-restore'));
  assert.equal(owners.filter((d) => d.spec!.template!.spec.volumes.some((v) => v.name === 'legacy-restore')).length, 1);
  const guarded = await renderLocalKubernetesChartWithOverrides([
    'ha.enabled=true',
    'replicaCount.backend=2',
    'postgres.maxConnections=250',
    ...owners.map((owner, index) => `ha.rolloutResourceVersions.${owner.metadata!.name}=${index + 100}`),
  ]);
  const guardedOwners = deploymentYaml
    .parseAllDocuments(guarded)
    .map((d) => d.toJS())
    .filter((d) => d.kind === 'StatefulSet');
  for (const [index, owner] of owners.entries())
    assert.equal(
      guardedOwners.find((d) => d.metadata?.name === owner.metadata!.name)?.metadata?.resourceVersion,
      String(index + 100),
    );
});

test('chart budgets PostgreSQL connections against the maximum execution replica count', async () => {
  const renderedChart = await renderLocalKubernetesChartWithOverrides([
    'postgres.maxConnections=120',
    'autoscaling.execution.enabled=true',
    'autoscaling.execution.minReplicas=2',
    'autoscaling.execution.maxReplicas=4',
  ]);

  assert.match(renderedChart, /name: RIVET_DEPLOYMENT_DATABASE_POOL_MAX\s*\n\s*value: "10"/);
  assert.match(renderedChart, /resources:\s*\n\s*requests:\s*\n\s*cpu: 500m\s*\n\s*memory: 1Gi/);

  await assertHelmTemplateFails(
    ['postgres.maxConnections=100', 'autoscaling.execution.enabled=true', 'autoscaling.execution.maxReplicas=10'],
    /requires 200 connections \(30 reserved \+ 11 API pods \* \(10 pooled \+ 3 LISTEN\) \+ 25 restore \+ 2 scheduler\), but postgres\.maxConnections is 100/,
  );
  await assertHelmTemplateFails(
    ['env.RIVET_DEPLOYMENT_DATABASE_POOL_MAX=99'],
    /configure postgres\.poolMaxPerApiPod instead/,
  );
  await assertHelmTemplateFails(
    [
      'postgres.maxConnections=200',
      'autoscaling.execution.enabled=true',
      'autoscaling.execution.maxReplicas=10',
      'referenceRecovery.enabled=true',
    ],
    /requires 201 connections.*\+ 1 reference inspection/,
  );
  await renderLocalKubernetesChartWithOverrides([
    'postgres.maxConnections=201',
    'autoscaling.execution.enabled=true',
    'autoscaling.execution.maxReplicas=10',
    'referenceRecovery.enabled=true',
  ]);
  await assertHelmTemplateFails(
    [
      'postgres.maxConnections=120',
      'autoscaling.execution.enabled=true',
      'autoscaling.execution.maxReplicas=4',
      'resources.execution.requests.cpu=',
    ],
    /resources\.execution\.requests\.cpu is required when execution autoscaling is enabled/,
  );
});

test('legacy restore owns a separate durable claim and rejects deployment-bound environment overrides', async () => {
  const enabled = await renderLocalKubernetesChart();
  const withEvaluations = await renderLocalKubernetesChartWithOverrides([
    'hostedEvaluations.enabled=true',
    'replicaCount.evaluation=1',
  ]);
  const roles = new Set<string>();
  for (const resource of deploymentYaml.parseAllDocuments(withEvaluations).map((document) => document.toJS())) {
    for (const container of resource.spec?.template?.spec.containers ?? []) {
      const env = new Map(container.env?.map((entry) => [entry.name, entry.value]));
      const profile = env.get('RIVET_API_PROFILE');
      if (!profile) continue;
      roles.add(profile);
      assert.equal(env.size, container.env?.length, `${profile} must not have duplicate environment names`);
      assert.equal(env.get('RIVET_LEGACY_RESTORE_ENABLED'), '1', `${profile} must participate in restore`);
      assert.equal(env.get('RIVET_LEGACY_RESTORE_INSTALLATION'), 'default/rivet');
      assert.equal(env.get('RIVET_DEPLOYMENT_STORAGE_BUCKET'), 'test-bucket');
      assert.equal(env.has('RIVET_LEGACY_RESTORE_EXECUTION_READY_URL'), profile === 'control');
      assert.equal(env.has('RIVET_LEGACY_RESTORE_EVALUATION_READY_URL'), false);
    }
  }
  assert.deepEqual([...roles].sort(), ['control', 'execution']);
  assert.match(enabled, /kind: PersistentVolumeClaim[\s\S]*?name: rivet-rivet-legacy-restore/);
  assert.match(enabled, /mountPath: \/data\/rivet-restore/);
  const stateful = readRepoFile('deploy/studio-server/helm/templates/backend-statefulset.yaml');
  assert.doesNotMatch(
    stateful,
    /volumeClaimTemplates:[\s\S]*?legacy-restore/,
    'an upgrade must not change immutable StatefulSet claim templates',
  );
  const disabled = await renderLocalKubernetesChartWithOverrides(['legacyRestore.enabled=false']);
  assert.doesNotMatch(disabled, /mountPath: \/data\/rivet-restore/);
  const withoutExecution = await renderLocalKubernetesChartWithOverrides([
    'replicaCount.execution=0',
    'autoscaling.execution.enabled=false',
  ]);
  assert.doesNotMatch(withoutExecution, /name: RIVET_LEGACY_RESTORE_EXECUTION_READY_URL/);
  const autoscaledExecution = await renderLocalKubernetesChartWithOverrides([
    'replicaCount.execution=0',
    'autoscaling.execution.enabled=true',
    'autoscaling.execution.maxReplicas=2',
  ]);
  assert.match(autoscaledExecution, /name: RIVET_LEGACY_RESTORE_EXECUTION_READY_URL/);
  await assertHelmTemplateFails(
    ['env.RIVET_LEGACY_RESTORE_ROOT=/unrelated'],
    /is chart-owned; configure legacyRestore instead/,
  );
  await assertHelmTemplateFails(['legacyRestore.size=0Gi'], /must be a positive Kubernetes storage quantity/);
});

test('chart renders profile-aware probes, graceful lifecycle, and replicated-tier availability policies', async () => {
  const renderedChart = await renderLocalKubernetesChart();

  assert.equal((renderedChart.match(/path: \/readyz/g) ?? []).length, 3);
  assert.equal((renderedChart.match(/path: \/livez/g) ?? []).length, 3);
  assert.equal((renderedChart.match(/startupProbe:/g) ?? []).length, 4);
  assert.equal((renderedChart.match(/livenessProbe:/g) ?? []).length, 4);
  assert.equal((renderedChart.match(/readinessProbe:/g) ?? []).length, 4);
  assert.equal(
    (renderedChart.match(/name: RIVET_DEPLOYMENT_SHUTDOWN_GRACE_SECONDS\s*\n\s*value: "120"/g) ?? []).length,
    2,
  );
  assert.equal(
    (renderedChart.match(/name: RIVET_DEPLOYMENT_HEALTH_REFRESH_SECONDS\s*\n\s*value: "5"/g) ?? []).length,
    2,
  );
  assert.equal(
    (renderedChart.match(/name: RIVET_DEPLOYMENT_HEALTH_CHECK_TIMEOUT_SECONDS\s*\n\s*value: "3"/g) ?? []).length,
    2,
  );
  assert.equal(
    (renderedChart.match(/name: RIVET_DEPLOYMENT_HEALTH_STALE_AFTER_SECONDS\s*\n\s*value: "20"/g) ?? []).length,
    2,
  );
  assert.equal((renderedChart.match(/terminationGracePeriodSeconds: 150/g) ?? []).length, 4);
  assert.equal((renderedChart.match(/command: \["\/bin\/sh", "-c", "sleep 5"\]/g) ?? []).length, 4);
  assert.equal((renderedChart.match(/type: RollingUpdate/g) ?? []).length, 4);
  assert.equal((renderedChart.match(/maxUnavailable: 0/g) ?? []).length, 3);
  assert.equal((renderedChart.match(/topologySpreadConstraints:/g) ?? []).length, 4);
  assert.equal((renderedChart.match(/preferredDuringSchedulingIgnoredDuringExecution:/g) ?? []).length, 4);
  assert.equal((renderedChart.match(/kind: PodDisruptionBudget/g) ?? []).length, 2);
  const disruptionBudgets = renderedChart
    .split(/^---$/m)
    .filter((document) => document.includes('kind: PodDisruptionBudget'))
    .join('\\n---\\n');
  assert.match(renderedChart, /kind: PodDisruptionBudget[\s\S]*?app\.kubernetes\.io\/component: proxy/);
  assert.match(renderedChart, /kind: PodDisruptionBudget[\s\S]*?app\.kubernetes\.io\/component: execution/);
  assert.doesNotMatch(disruptionBudgets, /app\.kubernetes\.io\/component: backend/);

  await assertHelmTemplateFails(
    ['lifecycle.terminationGracePeriodSeconds=149'],
    /must allow shutdownGraceSeconds, preStopDelaySeconds, and a 25-second finalization margin/,
  );
  await assertHelmTemplateFails(
    ['env.RIVET_SHUTDOWN_GRACE_SECONDS=10'],
    /env\.RIVET_SHUTDOWN_GRACE_SECONDS is chart-owned/,
  );
  await assertHelmTemplateFails(
    ['env.RIVET_DEPLOYMENT_SHUTDOWN_GRACE_SECONDS=10'],
    /env\.RIVET_DEPLOYMENT_SHUTDOWN_GRACE_SECONDS is chart-owned/,
  );
  await assertHelmTemplateFails(
    ['lifecycle.probes.readiness.periodSeconds=0'],
    /lifecycle\.probes\.readiness periodSeconds, timeoutSeconds, and failureThreshold must be greater than zero/,
  );
  await assertHelmTemplateFails(
    ['availability.disruptionBudget.maxUnavailable=2'],
    /must be less than the effective minimum replica count for proxy/,
  );
});
test('production overlay leaves ingress to the cluster owner and keeps managed storage and scale boundaries', () => {
  const prodOverlay = readRepoFile('deploy/studio-server/helm/overlays/prod.yaml');

  assert.match(prodOverlay, /gateway:\s*\n\s*mode:\s*external/);
  assert.match(prodOverlay, /ingress:\s*\n\s*enabled:\s*false/);
  assert.match(prodOverlay, /backend:\s*1/);
  assert.match(prodOverlay, /web:\s*1/);
  assert.match(prodOverlay, /execution:\s*[2-9]\d*/);
  assert.match(prodOverlay, /workflowStorage:\s*\n\s*backend:\s*managed/);
  assert.doesNotMatch(prodOverlay, /rivet-prod-app-data|storage:\s*\n\s*appData:/);
  assert.doesNotMatch(prodOverlay, /autoscaling:[\s\S]*proxy:\s*\n\s*enabled:\s*true/);
  assert.match(prodOverlay, /autoscaling:[\s\S]*web:\s*\n\s*enabled:\s*false/);
  assert.match(prodOverlay, /autoscaling:[\s\S]*backend:\s*\n\s*enabled:\s*false/);
  assert.match(prodOverlay, /autoscaling:[\s\S]*execution:\s*\n\s*enabled:\s*true/);
  assert.match(prodOverlay, /maxConnections:\s*200/);
  assert.match(prodOverlay, /reservedConnections:\s*30/);
  assert.match(prodOverlay, /poolMaxPerApiPod:\s*10/);
  assert.match(prodOverlay, /writableVolumeLimits:\s*\n\s*workspace:\s*2Gi[\s\S]*?runtimeLibraries:\s*8Gi/);
  assert.match(
    prodOverlay,
    /resourceLimitAcknowledgements:[\s\S]*?execution:[\s\S]*?memory:\s*['"][^'"]{24,}['"][\s\S]*?ephemeralStorage:\s*['"][^'"]{24,}['"]/,
  );
  assert.match(prodOverlay, /release:\s*\n\s*production:[\s\S]*?enabled:\s*true/);
});

test('shared production and test policy do not supply installation identities or enable Vault', () => {
  for (const name of ['prod', 'test']) {
    const values = deploymentYaml.parse(
      readRepoFile(`deploy/studio-server/helm/overlays/${name}.yaml`),
    ) as unknown as Record<string, Record<string, unknown>>;
    for (const [group, keys] of Object.entries({
      postgres: ['host', 'database', 'username', 'passwordSecretName', 'connectionStringSecretName'],
      objectStorage: ['endpoint', 'bucket', 'region', 'accessKeySecretName', 'secretKeySecretName'],
      auth: ['keySecretName'],
      vault: ['enabled', 'role', 'authPath', 'secretPath', 'dotenvTemplate'],
      ingress: ['host', 'className', 'externalDNSHostname', 'tlsSecretName', 'annotations'],
    })) {
      for (const key of keys) assert.equal(values[group]?.[key], undefined, `${name}: ${group}.${key}`);
    }
    assert.equal(values.gateway?.mode, 'external');
    assert.equal(values.ingress?.enabled, false);
  }
  const defaults = deploymentYaml.parse(readRepoFile('deploy/studio-server/helm/values.yaml')) as unknown as Record<
    string,
    Record<string, unknown>
  >;
  assert.equal(defaults.vault!.enabled, false);
  for (const key of ['bucket', 'region', 'endpoint']) assert.equal(defaults.objectStorage![key], '');
});

test('production rendering requires a fully identified digest-pinned release', async () => {
  const helmBin = await resolveHelmBin();
  const baseArgs = [
    'template',
    'rivet-prod',
    'deploy/studio-server/helm',
    '--namespace',
    'rivet-prod',
    '--values',
    'deploy/studio-server/helm/overlays/prod.yaml',
    '--values',
    'deploy/studio-server/scripts/fixtures/kubernetes-environment.values.yaml',
    '--set',
    'images.web.repository=ghcr.io/example/web',
    '--set',
    'images.api.repository=ghcr.io/example/api',
    '--set',
    'images.executor.repository=ghcr.io/example/executor',
    '--set',
    'postgres.maxConnections=201',
  ];
  const identifiedReleaseArgs = [
    '--set',
    `images.web.digest=sha256:${'b'.repeat(64)}`,
    '--set',
    `images.api.digest=sha256:${'c'.repeat(64)}`,
    '--set',
    `images.executor.digest=sha256:${'d'.repeat(64)}`,
    '--set',
    `release.production.manifestDigest=sha256:${'f'.repeat(64)}`,
    '--set',
    `release.production.sourceSha=${'e'.repeat(40)}`,
    '--set',
    'release.production.verification.workflow=Build-Images',
    '--set',
    'release.production.verification.runId=12345',
    '--set',
    'release.production.verification.runAttempt=1',
    '--set',
    'release.production.chart.name=rivet',
    '--set',
    'release.production.chart.version=0.1.0',
    '--set',
    `release.production.chart.contentDigest=sha256:${'f'.repeat(64)}`,
    '--set',
    `release.production.database.managedWorkflowSchemaVersion=${CURRENT_MANAGED_WORKFLOW_SCHEMA_VERSION}`,
  ];
  const renderProduction = (overrides: string[] = []) =>
    execFileSync(helmBin, [...baseArgs, ...identifiedReleaseArgs, ...overrides], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: 'pipe',
    });

  assert.throws(
    () => execFileSync(helmBin, baseArgs, { cwd: repoRoot, encoding: 'utf8', stdio: 'pipe' }),
    /release\.production\.manifestDigest must be the canonical sha256 digest/,
  );

  const rendered = renderProduction();
  assert.match(rendered, /kind: ConfigMap[\s\S]*?name: rivet-prod-rivet-release-identity/);
  assert.match(rendered, new RegExp(`release-manifest-digest: "sha256:${'f'.repeat(64)}"`));
  assert.match(rendered, new RegExp(`chart-content-digest: "sha256:${'f'.repeat(64)}"`));
  assert.match(rendered, new RegExp(`image: ghcr.io/example/api@sha256:${'c'.repeat(64)}`));
  assert.doesNotMatch(rendered, /name: rivet-prod-rivet-proxy\b|app\.kubernetes\.io\/component: proxy/);
  assert.doesNotMatch(rendered, /^kind: Ingress$/m);
  assert.doesNotMatch(rendered, /example\.invalid\/rivet\/proxy/);
  assert.doesNotMatch(rendered, /vault\.hashicorp\.com\//);

  const renderTestOverlay = (overrides: string[] = []) =>
    execFileSync(
      helmBin,
      [...baseArgs, '--values', 'deploy/studio-server/helm/overlays/test.yaml', ...identifiedReleaseArgs, ...overrides],
      { cwd: repoRoot, encoding: 'utf8', stdio: 'pipe' },
    );
  assert.doesNotMatch(renderTestOverlay(), /^kind: (Ingress|HorizontalPodAutoscaler)$/m);
  assert.throws(
    () => renderTestOverlay(['--set-string', 'postgres.connectionStringSecretName=']),
    /managed storage requires either postgres.connectionStringSecretName/,
  );

  const exampleArgs = ['--values', 'deploy/studio-server/examples/external-storage.values.example.yaml'];
  assert.throws(() => renderProduction(exampleArgs), /objectStorage.bucket and objectStorage.region must be nonempty/);
  assert.match(
    renderProduction([
      ...exampleArgs,
      '--set',
      'objectStorage.bucket=operator-bucket',
      '--set',
      'objectStorage.region=eu-west-1',
    ]),
    /name: rivet-postgres-connection/,
  );

  // These are required operator inputs, not addresses/Secret names supplied by prod.yaml.
  for (const [settings, message] of [
    [['objectStorage.bucket='], /objectStorage.bucket and objectStorage.region must be nonempty/],
    [['objectStorage.region='], /objectStorage.bucket and objectStorage.region must be nonempty/],
    [['objectStorage.accessKeySecretName='], /managed storage requires objectStorage.accessKeySecretName/],
    [['objectStorage.secretKeySecretName='], /managed storage requires objectStorage.accessKeySecretName/],
    [['auth.keySecretName='], /auth.keySecretName is required/],
    [['postgres.connectionStringSecretName='], /managed storage requires either postgres.connectionStringSecretName/],
  ] as const) {
    assert.throws(() => renderProduction(settings.flatMap((setting) => ['--set-string', setting])), message);
  }

  for (const [endpoint, region] of [
    ['', 'eu-west-1'], // AWS endpoint discovery is an explicit operator choice.
    ['https://storage.googleapis.com', 'auto'],
    ['https://objects.example.invalid', 'operator-region'],
  ]) {
    const providerRendered = renderProduction([
      '--set-string',
      `objectStorage.endpoint=${endpoint}`,
      '--set-string',
      `objectStorage.region=${region}`,
    ]);
    const resources = deploymentYaml.parseAllDocuments(providerRendered).map((document) => document.toJS());
    const env = resources
      .find((resource) => resource.kind === 'StatefulSet')!
      .spec!.template!.spec.containers.find((container) => container.name === 'backend')!.env!;
    assert.equal(env.find((entry) => entry.name === 'RIVET_DEPLOYMENT_STORAGE_ENDPOINT')?.value, endpoint);
    assert.equal(env.find((entry) => entry.name === 'RIVET_DEPLOYMENT_STORAGE_REGION')?.value, region);
    assert.equal(env.find((entry) => entry.name === 'RIVET_KEY')?.valueFrom?.secretKeyRef?.name, 'verification-auth');
    assert.equal(
      env.find((entry) => entry.name === 'RIVET_DEPLOYMENT_DATABASE_CONNECTION_STRING')?.valueFrom?.secretKeyRef?.name,
      'verification-postgres',
    );
  }

  // Host-based PostgreSQL credentials and explicit Vault integrations remain supported.
  assert.match(
    renderProduction([
      '--set-string',
      'postgres.connectionStringSecretName=',
      '--set',
      'postgres.host=operator-postgres.example.invalid',
      '--set',
      'postgres.database=operator-db',
      '--set',
      'postgres.username=operator-user',
      '--set',
      'postgres.passwordSecretName=operator-password',
    ]),
    /name: operator-password/,
  );
  assert.match(
    renderProduction([
      '--set',
      'vault.enabled=true',
      '--set',
      'vault.role=operator-role',
      '--set',
      'vault.secretPath=secret/data/operator/rivet',
      '--set-string',
      'vault.dotenvTemplate=RIVET_KEY=secret/data/operator/rivet',
      '--set-string',
      'auth.keySecretName=',
      '--set-string',
      'objectStorage.accessKeySecretName=',
      '--set-string',
      'objectStorage.secretKeySecretName=',
    ]),
    /vault\.hashicorp\.com\/role: "operator-role"/,
  );

  assert.throws(
    () => renderProduction(['--set-string', 'resourceLimitAcknowledgements.execution.memory=']),
    /production requires resources\.execution memory request and limit or a 24-character resourceLimitAcknowledgements\.execution\.memory rationale/,
  );
  assert.throws(
    () =>
      renderProduction([
        '--set',
        'resources.execution.requests.memory=1Gi',
        '--set',
        'resources.execution.limits.memory=2Gi',
      ]),
    /resourceLimitAcknowledgements\.execution\.memory must be empty when resources\.execution has memory request and limit/,
  );
});

test('local Kubernetes overlay keeps the backend singleton while scaling endpoint-serving tiers and enabling latest debugger support', () => {
  const localOverlay = readRepoFile('deploy/studio-server/helm/overlays/local-kubernetes.yaml');

  for (const service of ['proxy', 'web', 'api', 'executor']) {
    assert.match(localOverlay, new RegExp(`repository:\\s*rivet-local\\/${service}`));
  }
  assert.match(localOverlay, /backend:\s*1/);
  assert.match(localOverlay, /web:\s*1/);
  assert.match(localOverlay, /execution:\s*2/);
  assert.match(localOverlay, /workflowStorage:\s*\n\s*backend:\s*managed/);
  assert.doesNotMatch(localOverlay, /rivet-local-app-data|storage:\s*\n\s*appData:/);
  assert.match(localOverlay, /RIVET_ENABLE_LATEST_REMOTE_DEBUGGER:\s*['"]true['"]/);
  assert.doesNotMatch(localOverlay, /RIVET_REQUIRE_WORKFLOW_KEY/);
  assert.match(localOverlay, /RIVET_REQUIRE_UI_GATE_KEY:\s*['"]false['"]/);
  assert.doesNotMatch(localOverlay, /RIVET_WEB_APPS_AUTH_MODE|OAUTH_CLIENT_SECRET|OAUTH_AUTHORIZE_URL/);
});

test('the checked-in local environment provisions managed services with authenticated restore access', async () => {
  const configModule = await import(
    new URL('../../../../deploy/studio-server/scripts/lib/kubernetes-launcher-config.mjs', import.meta.url).href
  );
  const envModule = await import(new URL('../../../../deploy/studio-server/scripts/lib/env.mjs', import.meta.url).href);
  const services = await import(
    new URL('../../../../deploy/studio-server/scripts/lib/local-kubernetes-services.mjs', import.meta.url).href
  );
  const config = configModule.buildKubernetesLauncherConfig(
    envModule.parseEnvFile(path.join(repoRoot, 'deploy/studio-server/.env.kubernetes-local.example')),
  );
  assert.ok(config.localServices);
  assert.equal(config.context, config.minikubeProfile);
  assert.equal(config.routeConfig.serverUiAuthMode, 'key');
  assert.equal(config.databaseSslMode, 'disable');
  assert.equal(config.objectStorage.forcePathStyle, true);
  assert.ok(config.databaseConnectionString.includes(`.${config.namespace}.svc.${config.clusterDomain}`));
  assert.ok(config.objectStorage.endpoint.includes(`.${config.namespace}.svc.${config.clusterDomain}`));
  const resources = services.localDependencyResources(config);
  assert.equal(resources.filter((resource: any) => resource.kind === 'PersistentVolumeClaim').length, 2);
  assert.ok(resources.every((resource: any) => resource.metadata.namespace === config.namespace));
});

test('local Kubernetes launcher builds every image from the monorepo root', () => {
  const kubernetesLauncher = readRepoFile('deploy/studio-server/scripts/dev-kubernetes.mjs');

  for (const service of ['api', 'executor', 'web', 'proxy']) {
    assert.match(kubernetesLauncher, new RegExp(`deploy/studio-server/images/${service}/Dockerfile`));
  }
  assert.match(kubernetesLauncher, /\['build', '-f', spec\.dockerfile, '-t', buildImageRef\(spec\.image\), '\.'\]/);
  assert.doesNotMatch(
    kubernetesLauncher,
    /prepareRivetDockerContext|--build-context|rivet_source|rivet_dependency_metadata/,
  );
});

test('executor app-data path remains intentionally separate from API app-data mounts', () => {
  const podPartials = readRepoFile('deploy/studio-server/helm/templates/_pod.tpl');

  assert.match(
    podPartials,
    /The executor keeps the Rivet desktop-app storage layout on purpose\.\s*\n# Do not unify this mount path with the API app-data mount\./,
  );
  assert.match(podPartials, /mountPath: \/home\/rivet\/\.local\/share\/com\.valerypopoff\.rivet2/);
});

test('chart renders custom public route env defaults as bootstrap values', async () => {
  const renderedChart = await renderLocalKubernetesChartWithOverrides([
    'env.RIVET_PUBLISHED_WORKFLOWS_BASE_PATH=/custom-workflows',
    'env.RIVET_LATEST_WORKFLOWS_BASE_PATH=/custom-workflows-latest',
    'env.RIVET_PUBLISHED_APPS_BASE_PATH=/custom-apps',
    'env.RIVET_LATEST_APPS_BASE_PATH=/custom-apps-latest',
  ]);

  assert.match(renderedChart, /name: RIVET_PUBLISHED_WORKFLOWS_BASE_PATH\s*\n\s*value: "\/custom-workflows"/);
  assert.match(renderedChart, /name: RIVET_LATEST_WORKFLOWS_BASE_PATH\s*\n\s*value: "\/custom-workflows-latest"/);
  assert.match(renderedChart, /name: RIVET_PUBLISHED_APPS_BASE_PATH\s*\n\s*value: "\/custom-apps"/);
  assert.match(renderedChart, /name: RIVET_LATEST_APPS_BASE_PATH\s*\n\s*value: "\/custom-apps-latest"/);
});

test('chart uses an immutable image digest when a release gate supplies one', async () => {
  const proxyDigest = `sha256:${'a'.repeat(64)}`;
  const renderedChart = await renderLocalKubernetesChartWithOverrides([
    `images.proxy.digest=${proxyDigest}`,
    `images.web.digest=sha256:${'b'.repeat(64)}`,
    `images.api.digest=sha256:${'c'.repeat(64)}`,
    `images.executor.digest=sha256:${'d'.repeat(64)}`,
  ]);

  assert.match(renderedChart, new RegExp(`image: rivet-local/proxy@${proxyDigest}`));
  assert.doesNotMatch(renderedChart, /image: rivet-local\/proxy:dev/);
});

test('chart forwards arbitrary runtime credentials without a provider-specific template list', async () => {
  const renderedChart = await renderLocalKubernetesChartWithOverrides(['env.BILLING_OPENAI_KEY=chart-test-secret']);

  assert.equal(
    (renderedChart.match(/name: BILLING_OPENAI_KEY\s*\n\s*value: "chart-test-secret"/g) ?? []).length,
    2,
    'only the combined backend and execution API should receive arbitrary runtime credentials',
  );
  assert.match(
    readRepoFile('deploy/studio-server/helm/templates/_containers-proxy.tpl'),
    /include "rivet\.env\.proxyValues"/,
  );
  assert.match(
    readRepoFile('deploy/studio-server/helm/templates/proxy-deployment.yaml'),
    /include "rivet\.vaultProxyAnnotations"/,
  );
  assert.match(
    readRepoFile('deploy/studio-server/helm/templates/_helpers.tpl'),
    /RIVET_KEY=\{\{ "\{\{ \.Data\.data\.RIVET_KEY \| toJSON \}\}" \}\}/,
  );
  assert.doesNotMatch(
    readRepoFile('deploy/studio-server/helm/templates/_env.tpl'),
    /OPENAI_API_KEY|ANTHROPIC_API_KEY|GOOGLE_GENERATIVE_AI_API_KEY/,
  );
});

test('chart validation rejects placeholder images and unsupported filesystem topology', async () => {
  await assertHelmTemplateFails(
    ['images.api.repository=example.invalid/api'],
    /replace the example\.invalid image repositories with real image repositories before install/,
  );
  await assertHelmTemplateFails(
    [
      'workflowStorage.backend=filesystem',
      'runtimeLibraries.backend=filesystem',
      'filesystem.workflows.existingClaimName=workflows-pvc',
      'filesystem.runtimeLibraries.existingClaimName=runtime-libraries-pvc',
    ],
    /workflowStorage\.backend=managed and runtimeLibraries\.backend=managed/,
  );
  await assertHelmTemplateFails(
    ['appSettings.backend=file'],
    /appSettings\.backend=postgres so settings remain consistent across replicas without a shared app-data volume/,
  );
  await assertHelmTemplateFails(
    ['env.RIVET_MANAGED_WORKFLOW_SCHEMA_MAX_VERSION=3'],
    /workflowSchema\.compatibility through the immutable release manifest/,
  );
  await assertHelmTemplateFails(
    ['service.backendHealth.targetPort=8080'],
    /backend API, executor, and health target ports must be distinct TCP ports/,
  );
  await assertHelmTemplateFails(
    ['resources.executor.requests.memory=512Mi'],
    /resources\.executor is retired in the combined backend; move its budget to resources\.backend/,
  );
});
