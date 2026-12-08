import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { build } from 'esbuild';
import { stringify } from 'yaml';
import { reusableStagingSettings } from './lib/reusable-staging-state.mjs';
import { qualificationHash } from './lib/runtime-qualification-execution.mjs';
import { stagingActorRole } from './lib/reusable-staging-coordinator.mjs';
import {
  sharedStaging,
  namespacedRules,
  stagingBootstrapRole,
  stagingApiIdentityObjects,
  namespaceAccessBindings,
  actorRole,
  janitorRole,
} from './lib/shared-staging-access.mjs';
import { stagingIsolationObjects } from './lib/staging-isolation-policy.mjs';
import { stagingCoordinatorControlRole, stagingCoordinatorRunnerRole } from './lib/staging-coordinator-access.mjs';
import { STAGING_RECOVERY_CONTRACT } from './lib/staging-recovery-contract.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
export function assertStagingJanitorAccount(settings, googleServiceAccount) {
  assert.match(googleServiceAccount, /^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/);
  assert.equal(googleServiceAccount.split('@')[1].split('.')[0], settings.projectId);
}

export function stagingJanitorObjects(settings, { image, code, driverDigest, googleServiceAccount }) {
  assert.match(image, /^[^\s@]+@sha256:[a-f0-9]{64}$/);
  assert.match(driverDigest, /^[a-f0-9]{64}$/);
  assertStagingJanitorAccount(settings, googleServiceAccount);
  const namespace = settings.controlNamespace,
    name = 'rivet-qualification-janitor';
  const data = {
    'janitor.mjs': code,
    'settings.json': JSON.stringify({ ...settings, approvedDriverDigest: driverDigest }),
  };
  const codeName = `${name}-${createHash('sha256').update(JSON.stringify(data)).digest('hex').slice(0, 16)}`;
  const metadata = { name, namespace };
  const objects = [
    {
      apiVersion: 'v1',
      kind: 'ServiceAccount',
      metadata: { ...metadata, annotations: { 'iam.gke.io/gcp-service-account': googleServiceAccount } },
    },
    { apiVersion: 'v1', kind: 'ConfigMap', metadata: { ...metadata, name: `${name}-health` }, data: { health: '{}' } },
    {
      apiVersion: 'v1',
      kind: 'ConfigMap',
      metadata: { ...metadata, name: codeName },
      immutable: true,
      data,
    },
    {
      apiVersion: 'rbac.authorization.k8s.io/v1',
      kind: 'ClusterRole',
      metadata: { name },
      rules: [
        {
          apiGroups: [''],
          resources: [
            'namespaces',
            'pods',
            'services',
            'persistentvolumeclaims',
            'persistentvolumes',
            'secrets',
            'configmaps',
            'serviceaccounts',
          ],
          verbs: ['get', 'list'],
        },
        { apiGroups: [''], resources: ['nodes'], verbs: ['get'] },
        { apiGroups: ['networking.k8s.io'], resources: ['ingresses'], verbs: ['get', 'list'] },
        { apiGroups: ['networking.k8s.io'], resources: ['networkpolicies'], verbs: ['get', 'list'] },
        {
          apiGroups: ['rbac.authorization.k8s.io'],
          resources: ['roles', 'rolebindings'],
          resourceNames: ['rivet-qualification-autoscaler'],
          verbs: ['get'],
        },
        { apiGroups: ['apps'], resources: ['statefulsets', 'deployments'], verbs: ['get', 'list', 'patch'] },
        { apiGroups: ['apps'], resources: ['replicasets'], verbs: ['get', 'list'] },
        { apiGroups: [''], resources: ['configmaps'], verbs: ['patch'] },
        { apiGroups: [''], resources: ['secrets'], verbs: ['create', 'update'] },
        { apiGroups: ['policy'], resources: ['poddisruptionbudgets'], verbs: ['get', 'list', 'patch', 'delete'] },
        { apiGroups: ['autoscaling'], resources: ['horizontalpodautoscalers'], verbs: ['get', 'list', 'patch'] },
        { apiGroups: ['batch'], resources: ['jobs'], verbs: ['get', 'list', 'delete'] },
        { apiGroups: ['gateway.networking.k8s.io'], resources: ['gateways', 'httproutes'], verbs: ['get', 'list'] },
        {
          apiGroups: ['networking.gke.io'],
          resources: ['healthcheckpolicies', 'gcpbackendpolicies'],
          verbs: ['get', 'list'],
        },
        { apiGroups: [''], resources: ['pods/exec'], verbs: ['get', 'create'] },
        { apiGroups: [''], resources: ['pods', 'namespaces'], verbs: ['delete'] },
        { apiGroups: ['gateway.networking.k8s.io'], resources: ['httproutes'], verbs: ['delete'] },
      ],
    },
    {
      apiVersion: 'rbac.authorization.k8s.io/v1',
      kind: 'ClusterRoleBinding',
      metadata: { name },
      roleRef: { apiGroup: 'rbac.authorization.k8s.io', kind: 'ClusterRole', name },
      subjects: [{ kind: 'ServiceAccount', name, namespace }],
    },
    {
      apiVersion: 'rbac.authorization.k8s.io/v1',
      kind: 'Role',
      metadata,
      rules: [{ apiGroups: [''], resources: ['configmaps'], verbs: ['get', 'list', 'update'] }],
    },
    {
      apiVersion: 'rbac.authorization.k8s.io/v1',
      kind: 'RoleBinding',
      metadata,
      roleRef: { apiGroup: 'rbac.authorization.k8s.io', kind: 'Role', name },
      subjects: [{ kind: 'ServiceAccount', name, namespace }],
    },
    {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata,
      spec: {
        replicas: 1,
        strategy: { type: 'Recreate' },
        selector: { matchLabels: { 'app.kubernetes.io/name': name } },
        template: {
          metadata: {
            labels: { 'app.kubernetes.io/name': name },
            annotations: { 'rivet.dev/code-sha256': createHash('sha256').update(code).digest('hex') },
          },
          spec: {
            serviceAccountName: name,
            ...(settings.janitorRegistrySecret
              ? { imagePullSecrets: [{ name: settings.janitorRegistrySecret.name }] }
              : {}),
            terminationGracePeriodSeconds: 240,
            securityContext: { runAsNonRoot: true, runAsUser: 10001, runAsGroup: 10001 },
            containers: [
              {
                name: 'janitor',
                image,
                command: ['node', '--preserve-symlinks-main', '/qualification/janitor.mjs'],
                env: [
                  { name: 'RIVET_QUALIFICATION_SETTINGS_FILE', value: '/qualification/settings.json' },
                  { name: 'RIVET_QUALIFICATION_SOURCE_ROOT', value: '/app' },
                  { name: 'HOME', value: '/recovery' },
                  { name: 'TMPDIR', value: '/recovery' },
                  ...['NAME', 'UID'].map((k) => ({
                    name: `POD_${k}`,
                    valueFrom: { fieldRef: { fieldPath: `metadata.${k.toLowerCase()}` } },
                  })),
                ],
                securityContext: {
                  readOnlyRootFilesystem: true,
                  allowPrivilegeEscalation: false,
                  capabilities: { drop: ['ALL'] },
                },
                resources: { requests: { cpu: '50m', memory: '128Mi' }, limits: { cpu: '500m', memory: '512Mi' } },
                volumeMounts: [
                  { name: 'code', mountPath: '/qualification', readOnly: true },
                  { name: 'recovery', mountPath: '/recovery' },
                ],
              },
            ],
            volumes: [
              { name: 'code', configMap: { name: codeName } },
              { name: 'recovery', emptyDir: { sizeLimit: '64Mi' } },
            ],
          },
        },
      },
    },
  ];
  if (sharedStaging(settings)) {
    assert.ok(
      settings.sharedProjectAccess.workloadServiceAccounts.includes(googleServiceAccount),
      'Janitor cloud identity is not approved',
    );
    const janitor = objects.find((item) => item.kind === 'ClusterRole');
    objects.push({
      ...structuredClone(janitor),
      metadata: { name: janitorRole },
      rules: [
        ...namespacedRules(janitor.rules),
        {
          apiGroups: ['rbac.authorization.k8s.io'],
          resources: ['rolebindings'],
          resourceNames: [actorRole, janitorRole],
          verbs: ['get'],
        },
      ],
    });
    janitor.rules = janitor.rules
      .map((rule) => ({
        ...rule,
        resources: rule.resources.filter((resource) => ['namespaces', 'nodes', 'persistentvolumes'].includes(resource)),
      }))
      .filter((rule) => rule.resources.length);
    janitor.rules.push({
      apiGroups: ['admissionregistration.k8s.io'],
      resources: ['validatingadmissionpolicies', 'validatingadmissionpolicybindings'],
      verbs: ['get'],
    });
    const actor = stagingActorRole(actorRole);
    actor.rules = namespacedRules(actor.rules);
    const gateway = actor.rules.find((rule) => rule.resources.includes('gateways'));
    gateway.resources = gateway.resources.filter((resource) => resource !== 'gateways');
    actor.rules.push({
      apiGroups: ['gateway.networking.k8s.io'],
      resources: ['gateways'],
      verbs: ['get', 'list', 'watch'],
    });
    const bootstrap = stagingBootstrapRole();
    objects.push(
      actor,
      bootstrap,
      {
        apiVersion: 'v1',
        kind: 'ServiceAccount',
        metadata: {
          name: actorRole,
          namespace: settings.runnerNamespace,
          annotations: { 'iam.gke.io/gcp-service-account': settings.sharedProjectAccess.actorServiceAccount },
        },
      },
      {
        apiVersion: 'rbac.authorization.k8s.io/v1',
        kind: 'ClusterRoleBinding',
        metadata: { name: bootstrap.metadata.name },
        roleRef: { apiGroup: 'rbac.authorization.k8s.io', kind: 'ClusterRole', name: bootstrap.metadata.name },
        subjects: [{ kind: 'ServiceAccount', name: actorRole, namespace: settings.runnerNamespace }],
      },
      ...stagingIsolationObjects(settings),
      ...stagingApiIdentityObjects(settings),
      ...[settings.controlNamespace, settings.runnerNamespace, settings.gatewayNamespace].flatMap((target) =>
        namespaceAccessBindings(settings, target),
      ),
    );
    const coordinator = [
      {
        kind: 'User',
        apiGroup: 'rbac.authorization.k8s.io',
        name: settings.sharedProjectAccess.coordinatorServiceAccount,
      },
    ];
    const inspector = 'rivet-staging-inspector';
    objects.push(
      {
        apiVersion: 'rbac.authorization.k8s.io/v1',
        kind: 'ClusterRole',
        metadata: { name: inspector },
        rules: [
          { apiGroups: [''], resources: ['namespaces'], verbs: ['get'] },
          {
            apiGroups: ['storage.k8s.io'],
            resources: ['storageclasses'],
            resourceNames: [settings.storageClassName],
            verbs: ['get'],
          },
          {
            apiGroups: ['admissionregistration.k8s.io'],
            resources: ['validatingadmissionpolicies', 'validatingadmissionpolicybindings'],
            verbs: ['get'],
          },
        ],
      },
      {
        apiVersion: 'rbac.authorization.k8s.io/v1',
        kind: 'ClusterRoleBinding',
        metadata: { name: inspector },
        roleRef: { apiGroup: 'rbac.authorization.k8s.io', kind: 'ClusterRole', name: inspector },
        subjects: coordinator,
      },
      ...[
        stagingCoordinatorControlRole(settings.controlNamespace),
        stagingCoordinatorRunnerRole(settings.runnerNamespace),
      ].flatMap((role) => [
        role,
        {
          apiVersion: 'rbac.authorization.k8s.io/v1',
          kind: 'RoleBinding',
          metadata: { ...role.metadata },
          roleRef: { apiGroup: 'rbac.authorization.k8s.io', kind: 'Role', name: role.metadata.name },
          subjects: coordinator,
        },
      ]),
    );
  }
  return objects;
}
const entries = ['qualification/provider-entry.mjs', 'reusable-staging-janitor.mjs'].map((file) =>
  path.join(root, 'deploy/studio-server/scripts', file),
);
const common = {
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  banner: {
    js: "import { createRequire as __createRequire } from 'node:module';import {pathToFileURL as __fileURL} from 'node:url';import {resolve as __resolve} from 'node:path';const require=__createRequire(import.meta.url);const __rivetSourceFile=(file)=>__fileURL(__resolve(process.env.RIVET_QUALIFICATION_SOURCE_ROOT||'.',file)).href;",
  },
  plugins: [
    {
      name: 'retain-cli-module-identities',
      setup(context) {
        context.onLoad({ filter: /\.mjs$/ }, async (args) => {
          if (entries.includes(args.path) || !args.path.startsWith(root)) return;
          const relative = path.relative(root, args.path).split(path.sep).join('/');
          return {
            loader: 'js',
            contents: (await fs.readFile(args.path, 'utf8')).replaceAll(
              'import.meta.url',
              `__rivetSourceFile(${JSON.stringify(relative)})`,
            ),
          };
        });
      },
    },
  ],
};

export async function buildStagingJanitorRuntime() {
  return build({
    ...common,
    entryPoints: [path.join(root, 'deploy/studio-server/scripts/reusable-staging-janitor.mjs')],
    write: false,
  });
}

export async function packageReusableStaging({ settings, output, janitorImage, googleServiceAccount, evidenceBucket }) {
  if (evidenceBucket && settings.retainedApplication)
    settings = { ...settings, recoveryContract: STAGING_RECOVERY_CONTRACT, evidenceBucket };
  settings = reusableStagingSettings(settings);
  await fs.mkdir(output, { recursive: false }); // A package is immutable; never replace an existing one.
  const bundle = path.join(output, 'driver');
  await fs.mkdir(bundle);
  await build({
    ...common,
    entryPoints: [path.join(root, 'deploy/studio-server/scripts/qualification/provider-entry.mjs')],
    outfile: path.join(bundle, 'provider.mjs'),
  });
  const janitor = await buildStagingJanitorRuntime();
  await fs.writeFile(path.join(bundle, 'settings.json'), JSON.stringify(settings));
  for (const name of ['fault-transport.mjs', 'fault-transport-entry.mjs'])
    await fs.copyFile(path.join(root, 'deploy/studio-server/scripts/qualification', name), path.join(bundle, name));
  const files = {};
  for (const name of (await fs.readdir(bundle)).sort())
    files[name] = createHash('sha256')
      .update(await fs.readFile(path.join(bundle, name)))
      .digest('hex');
  const manifest = {
    protocol: 1,
    suite: settings.developerOverlapProfile ? 'compact-seven-overlap-v1' : 'compact-seven-v1',
    provider: 'gke',
    scope: 'isolated-provider',
    entrypoint: 'provider.mjs',
    files,
  };
  await fs.writeFile(path.join(bundle, 'driver.json'), JSON.stringify(manifest));
  const digest = qualificationHash(manifest);
  const objects = stagingJanitorObjects(settings, {
    image: janitorImage,
    code: janitor.outputFiles[0].text,
    driverDigest: digest,
    googleServiceAccount,
  });
  await fs.writeFile(path.join(output, 'janitor.yaml'), objects.map((o) => stringify(o)).join('\n---\n'));
  await fs.writeFile(
    path.join(output, 'package.json'),
    JSON.stringify({
      protocol: 1,
      driverDigest: digest,
      janitorImage,
      janitorManifestSha256: createHash('sha256')
        .update(await fs.readFile(path.join(output, 'janitor.yaml')))
        .digest('hex'),
    }),
  );
  return { driverDigest: digest };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [settings, output, janitorImage, googleServiceAccount] = process.argv.slice(2);
  assert.ok(settings && output && janitorImage && googleServiceAccount);
  console.log(
    JSON.stringify(
      await packageReusableStaging({
        settings: JSON.parse(await fs.readFile(settings, 'utf8')),
        output,
        janitorImage,
        googleServiceAccount,
      }),
    ),
  );
}
