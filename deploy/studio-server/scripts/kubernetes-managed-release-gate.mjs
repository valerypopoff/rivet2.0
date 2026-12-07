import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { rootStructuralMutation } from './lib/structural-fixture-admission.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { runManagedGateCommand as run } from './lib/managed-gate-command.mjs';
export { waitForManagedGateCommands } from './lib/managed-gate-command.mjs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

import {
  buildManagedReleaseGateConfig,
  imageReference,
  renderManagedReleaseGateValues,
} from './lib/kubernetes-managed-release-gate-config.mjs';
import { resolveHelmBinOrThrow, resolveKubectlForwardBin } from './lib/k8s-tools.mjs';
import { assertCandidateManifestImages } from './lib/kubernetes-candidate-manifest-images.mjs';
import { summarizePodStartupState } from './lib/kubernetes-workload-diagnostics.mjs';
import { assertRuntimeReadiness } from './lib/kubernetes-runtime-readiness.mjs';
import {
  assertProbedSchemaTransition,
  assertSchemaCompatibilityEvidence,
  readSchemaRepositoryReceipt,
  schemaJobDeadline,
  SCHEMA_PROBE_TIMING,
} from './lib/schema-compatibility-probe.mjs';
import { kubernetesReadRetryReason } from './lib/kubernetes-read-errors.mjs';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const mode = process.argv[2] ?? 'smoke';
const runnerName = 'kubernetes-managed-release-gate';
const ownershipLabel = 'rivet.release-gate/owned';
const dependencyLabel = 'rivet.release-gate/dependency';
const requireFromApi = createRequire(path.join(rootDir, 'packages', 'studio-server-api', 'package.json'));

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function isReadyPod(pod) {
  return (
    !pod.metadata?.deletionTimestamp &&
    pod.status?.phase === 'Running' &&
    pod.status?.conditions?.some((condition) => condition.type === 'Ready' && condition.status === 'True')
  );
}

async function assertRuntimeReady(response) {
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`/readyz returned HTTP ${response.status}`);
  }
  assertRuntimeReadiness({ status: response.status, body: await response.text() });
}

function randomSecret() {
  return randomBytes(36).toString('base64url');
}

function resolveKubectlBin(env) {
  return String(env.RIVET_K8S_KUBECTL_BIN ?? '').trim() || (process.platform === 'win32' ? 'kubectl.exe' : 'kubectl');
}

export function renderSecrets(namespace, secrets) {
  const metadata = `  namespace: ${namespace}\n  labels:\n    ${ownershipLabel}: "true"\n`;
  const quote = (value) => JSON.stringify(value);
  return `apiVersion: v1
kind: Secret
metadata:
  name: rivet-release-gate-postgres
${metadata}type: Opaque
stringData:
  password: ${quote(secrets.postgresPassword)}
---
apiVersion: v1
kind: Secret
metadata:
  name: rivet-release-gate-object-storage
${metadata}type: Opaque
stringData:
  accessKeyId: ${quote(secrets.objectStorageAccessKey)}
  secretAccessKey: ${quote(secrets.objectStorageSecretKey)}
---
apiVersion: v1
kind: Secret
metadata:
  name: rivet-release-gate-settings
${metadata}type: Opaque
stringData:
  encryptionKey: ${quote(secrets.settingsEncryptionKey)}
---
apiVersion: v1
kind: Secret
metadata:
  name: rivet-release-gate-auth
${metadata}type: Opaque
stringData:
  RIVET_KEY: ${quote(secrets.rivetKey)}
`;
}

function renderAppSettingsSecret(namespace, name, encryptionKey) {
  return `apiVersion: v1
kind: Secret
metadata:
  name: ${name}
  namespace: ${namespace}
  labels:
    ${ownershipLabel}: "true"
type: Opaque
stringData:
  encryptionKey: ${JSON.stringify(encryptionKey)}
`;
}

function renderRegistrySecret(namespace, registry) {
  const auth = Buffer.from(`${registry.username}:${registry.password}`).toString('base64');
  const dockerConfig = JSON.stringify({
    auths: {
      [registry.server]: {
        username: registry.username,
        password: registry.password,
        auth,
      },
    },
  });
  return `apiVersion: v1
kind: Secret
metadata:
  name: ${registry.secretName}
  namespace: ${namespace}
  labels:
    ${ownershipLabel}: "true"
type: kubernetes.io/dockerconfigjson
stringData:
  .dockerconfigjson: ${JSON.stringify(dockerConfig)}
`;
}

function renderPreviousApiSchemaVerificationJob(namespace, image, schema, config) {
  const jobName = 'release-gate-previous-api-schema-verify';
  return `apiVersion: batch/v1
kind: Job
metadata:
  name: ${jobName}
  namespace: ${namespace}
  labels:
    ${ownershipLabel}: "true"
    app.kubernetes.io/part-of: rivet-managed-release-gate
spec:
  backoffLimit: 0
  activeDeadlineSeconds: 180
  template:
    metadata:
      labels:
        app.kubernetes.io/part-of: rivet-managed-release-gate
    spec:
      restartPolicy: Never
      imagePullSecrets: ${JSON.stringify(config.imagePullSecrets ?? [{ name: config.registry.secretName }])}
      containers:
        - name: verify
          image: ${imageReference(image)}
          imagePullPolicy: ${config.imagePullPolicy ?? 'Always'}
          command: ["node", "/app/packages/studio-server-api/dist/studio-server-api/src/scripts/migrate-managed-workflow-schema.js", "verify"]
          env:
            - { name: RIVET_DEPLOYMENT_TOPOLOGY, value: replicated }
            - { name: RIVET_DEPLOYMENT_STORAGE_MODE, value: managed }
            - { name: RIVET_DEPLOYMENT_DATABASE_MODE, value: managed }
            - { name: RIVET_DEPLOYMENT_DATABASE_SSL_MODE, value: disable }
            - { name: RIVET_DEPLOYMENT_DATABASE_POOL_MAX, value: "1" }
            - { name: RIVET_DEPLOYMENT_DATABASE_HOST, value: release-gate-postgres }
            - { name: RIVET_DEPLOYMENT_DATABASE_PORT, value: "5432" }
            - { name: RIVET_DEPLOYMENT_DATABASE_NAME, value: rivet }
            - { name: RIVET_DEPLOYMENT_DATABASE_USERNAME, value: rivet }
            - name: RIVET_DEPLOYMENT_DATABASE_PASSWORD
              valueFrom: { secretKeyRef: { name: rivet-release-gate-postgres, key: password } }
            - { name: RIVET_DEPLOYMENT_STORAGE_BUCKET, value: rivet-release-gate }
            - { name: RIVET_DEPLOYMENT_STORAGE_REGION, value: us-east-1 }
            - { name: RIVET_DEPLOYMENT_STORAGE_ENDPOINT, value: http://release-gate-minio:9000 }
            - { name: RIVET_DEPLOYMENT_STORAGE_FORCE_PATH_STYLE, value: "true" }
            - name: RIVET_DEPLOYMENT_STORAGE_ACCESS_KEY_ID
              valueFrom: { secretKeyRef: { name: rivet-release-gate-object-storage, key: accessKeyId } }
            - name: RIVET_DEPLOYMENT_STORAGE_ACCESS_KEY
              valueFrom: { secretKeyRef: { name: rivet-release-gate-object-storage, key: secretAccessKey } }
            - { name: RIVET_MANAGED_WORKFLOW_SCHEMA_MODE, value: verify }
            - { name: RIVET_MANAGED_WORKFLOW_SCHEMA_MIN_VERSION, value: "${schema.minimumRollbackCompatibleVersion}" }
            - { name: RIVET_MANAGED_WORKFLOW_SCHEMA_MAX_VERSION, value: "${schema.version}" }
            - { name: RIVET_BUILD_VERSION, value: ${JSON.stringify(imageReference(image))} }
`;
}
export function renderDependencies(namespace) {
  return `apiVersion: apps/v1
kind: Deployment
metadata:
  name: release-gate-postgres
  namespace: ${namespace}
  labels: { app.kubernetes.io/part-of: rivet-managed-release-gate }
spec:
  replicas: 1
  selector: { matchLabels: { app: release-gate-postgres } }
  template:
    metadata:
      labels:
        app: release-gate-postgres
        app.kubernetes.io/part-of: rivet-managed-release-gate
    spec:
      nodeSelector: { ${dependencyLabel}: "true" }
      tolerations:
        - key: node-role.kubernetes.io/control-plane
          operator: Exists
          effect: NoSchedule
      containers:
        - name: postgres
          image: postgres:16.8-alpine
          args: ["postgres", "-c", "max_connections=250"]
          ports: [{ containerPort: 5432 }]
          env:
            - { name: POSTGRES_DB, value: rivet }
            - { name: POSTGRES_USER, value: rivet }
            - { name: PGDATA, value: /var/lib/postgresql/data/pgdata }
            - name: POSTGRES_PASSWORD
              valueFrom: { secretKeyRef: { name: rivet-release-gate-postgres, key: password } }
          readinessProbe:
            exec: { command: ["sh", "-ec", "pg_isready -U rivet -d rivet"] }
            periodSeconds: 2
            timeoutSeconds: 2
          volumeMounts: [{ name: data, mountPath: /var/lib/postgresql/data }]
      volumes:
        - name: data
          hostPath:
            path: /var/lib/rivet-managed-release-gate/${namespace}/postgres
            type: DirectoryOrCreate
---
apiVersion: v1
kind: Service
metadata:
  name: release-gate-postgres
  namespace: ${namespace}
  labels: { app.kubernetes.io/part-of: rivet-managed-release-gate }
spec:
  selector: { app: release-gate-postgres }
  ports: [{ port: 5432, targetPort: 5432 }]
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: release-gate-minio
  namespace: ${namespace}
  labels: { app.kubernetes.io/part-of: rivet-managed-release-gate }
spec:
  replicas: 1
  selector: { matchLabels: { app: release-gate-minio } }
  template:
    metadata:
      labels:
        app: release-gate-minio
        app.kubernetes.io/part-of: rivet-managed-release-gate
    spec:
      nodeSelector: { ${dependencyLabel}: "true" }
      tolerations:
        - key: node-role.kubernetes.io/control-plane
          operator: Exists
          effect: NoSchedule
      containers:
        - name: minio
          image: alpine/minio:RELEASE.2025-10-15T17-29-55Z@sha256:cf23643a6cf9ce159c57643ceb88279e431262282428c9e0bf3a7ef1a97e84b4
          securityContext: { runAsUser: 0 } # Disposable hostPath is root-owned.
          args: ["server", "/data", "--console-address", ":9001"]
          ports: [{ containerPort: 9000 }]
          env:
            - name: MINIO_ROOT_USER
              valueFrom: { secretKeyRef: { name: rivet-release-gate-object-storage, key: accessKeyId } }
            - name: MINIO_ROOT_PASSWORD
              valueFrom: { secretKeyRef: { name: rivet-release-gate-object-storage, key: secretAccessKey } }
          readinessProbe: { tcpSocket: { port: 9000 }, periodSeconds: 2, timeoutSeconds: 2 }
          volumeMounts: [{ name: data, mountPath: /data }]
      volumes:
        - name: data
          hostPath:
            path: /var/lib/rivet-managed-release-gate/${namespace}/minio
            type: DirectoryOrCreate
---
apiVersion: v1
kind: Service
metadata:
  name: release-gate-minio
  namespace: ${namespace}
  labels: { app.kubernetes.io/part-of: rivet-managed-release-gate }
spec:
  selector: { app: release-gate-minio }
  ports: [{ port: 9000, targetPort: 9000 }]
`;
}

export function extractWebAppRevisionKey(html) {
  const match = html.match(/\bdata-rivet-web-app-config="([^"]*)"/);
  if (!match?.[1]) throw new Error('Web app HTML did not contain an action revision key');
  const config = JSON.parse(
    match[1].replace(
      /&(quot|#039|lt|gt|amp);/g,
      (entity) =>
        ({
          '&amp;': '&',
          '&#039;': "'",
          '&gt;': '>',
          '&lt;': '<',
          '&quot;': '"',
        })[entity] ?? entity,
    ),
  );
  if (typeof config.revisionKey !== 'string' || !config.revisionKey) throw new Error('Web app revision key is invalid');
  return config.revisionKey;
}

function readCookiePair(response, name) {
  const setCookies =
    typeof response.headers.getSetCookie === 'function'
      ? response.headers.getSetCookie()
      : response.headers.get('set-cookie')?.split(/,\s*/u) ?? [];
  return setCookies.find((cookie) => cookie.startsWith(`${name}=`))?.split(';', 1)[0] ?? null;
}

/**
 * The release gate uses its isolated dummy OAuth provider exactly as a
 * browser would: login redirect, local dummy sign-in, then callback. This
 * avoids duplicating production cookie/session-version signing rules in the
 * gate while still remaining independent of an external identity provider.
 */
export async function createReleaseGateWebAppOAuthSession(baseUrl, slug, email) {
  const login = await fetch(`${baseUrl}/apps/${encodeURIComponent(slug)}?auth_action=login`, {
    redirect: 'manual',
    signal: AbortSignal.timeout(10_000),
  });
  const stateCookie = readCookiePair(login, 'rivet_web_app_oauth_state');
  const dummyLocation = login.headers.get('location');
  if (login.status !== 302 || !stateCookie || !dummyLocation) {
    throw new Error(`Dummy OAuth login did not produce its expected redirect: ${login.status}`);
  }

  const dummyUrl = new URL(dummyLocation, baseUrl);
  assert.equal(dummyUrl.origin, new URL(baseUrl).origin, 'Dummy OAuth redirected outside the owned fixture origin');
  const state = dummyUrl.searchParams.get('state');
  if (!state) throw new Error('Dummy OAuth login redirect had no state.');
  const signIn = await fetch(`${baseUrl}${dummyUrl.pathname}`, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      cookie: stateCookie,
    },
    body: new URLSearchParams({ email, state }),
    signal: AbortSignal.timeout(10_000),
  });
  const callbackLocation = signIn.headers.get('location');
  if (signIn.status !== 303 || !callbackLocation) {
    throw new Error(`Dummy OAuth sign-in did not produce its expected redirect: ${signIn.status}`);
  }

  const callbackUrl = new URL(callbackLocation, baseUrl);
  assert.equal(callbackUrl.origin, new URL(baseUrl).origin, 'Dummy OAuth callback escaped the owned fixture origin');
  const callback = await fetch(callbackUrl, {
    headers: { cookie: stateCookie },
    redirect: 'manual',
    signal: AbortSignal.timeout(10_000),
  });
  const sessionCookie = readCookiePair(callback, 'rivet_web_app_oauth_session');
  if (callback.status !== 303 || !sessionCookie) {
    throw new Error(`Dummy OAuth callback did not create its expected session: ${callback.status}`);
  }
  return sessionCookie;
}

function getReleaseGateWorkflowValue(result) {
  const value = result?.value?.type === 'any' ? result.value.value : result;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Workflow response did not contain the expected object value: ${JSON.stringify(result)}`);
  }
  return value;
}

async function requestJson(baseUrl, route, options = {}) {
  const timeout = AbortSignal.timeout(options.timeoutMs ?? 30_000);
  const response = await fetch(`${baseUrl}${route}`, {
    ...options,
    signal: options.signal ? AbortSignal.any([timeout, options.signal]) : timeout,
    headers: {
      accept: 'application/json',
      ...(options.body == null ? {} : { 'content-type': 'application/json' }),
      ...(options.headers ?? {}),
    },
  });
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  if (!response.ok) {
    const error = new Error(
      `${options.method ?? 'GET'} ${route} returned ${response.status}: ${typeof body === 'string' ? body.slice(0, 300) : JSON.stringify(body)}`,
    );
    error.status = response.status;
    const server = response.headers.get('server') ?? '';
    const contentType = response.headers.get('content-type') ?? '';
    error.httpEvidence = {
      server: /nginx/i.test(server) ? 'nginx' : /google|gfe/i.test(server) ? 'google' : 'other',
      format: /html/i.test(contentType) ? 'html' : /json/i.test(contentType) ? 'json' : 'other',
      bodyBytes: Buffer.byteLength(text),
      bodySha256: createHash('sha256').update(text).digest('hex'),
    };
    throw error;
  }
  return body;
}

async function readPublicationPreconditions(baseUrl, relativePath, headers) {
  const snapshot = await requestJson(
    baseUrl,
    `/api/workflows/projects/web-apps?relativePath=${encodeURIComponent(relativePath)}`,
    { headers },
  );
  const { projectId, draftRevisionId, publicationVersion, project } = snapshot ?? {};
  if (
    !projectId ||
    !draftRevisionId ||
    !publicationVersion ||
    project?.projectMetadataId !== projectId ||
    project.revisionId !== draftRevisionId ||
    project.settings?.publicationVersion !== publicationVersion
  ) {
    throw new Error('Managed release gate did not receive a coherent publication snapshot');
  }
  return {
    expectedProjectId: projectId,
    expectedDraftRevisionId: draftRevisionId,
    expectedPublicationVersion: publicationVersion,
  };
}

async function waitFor(description, operation, timeoutMs, intervalMs = 500) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      await sleep(intervalMs);
    }
  }
  throw new Error(
    `Timed out waiting for ${description}: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
  );
}
function createDeferred() {
  let settled = false;
  let resolvePromise;
  let rejectPromise;
  const promise = new Promise((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });
  void promise.catch(() => undefined);
  return {
    promise,
    get settled() {
      return settled;
    },
    reject(error) {
      if (settled) return;
      settled = true;
      rejectPromise(error);
    },
    resolve(value) {
      if (settled) return;
      settled = true;
      resolvePromise(value);
    },
  };
}

async function waitForPromise(description, promise, timeoutMs) {
  let timeout;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error(`Timed out waiting for ${description}`)), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

function isWebSocketActionTerminalMessage(message) {
  return [
    'action.completed',
    'action.failed',
    'action.cancelled',
    'action.interrupted',
    'action.rejected',
    'run.rejected',
  ].includes(message.type);
}

export function openWebSocketAction(
  baseUrl,
  {
    componentId = 'release-gate-run-button',
    headers = {},
    requestId = `release-gate-${randomUUID()}`,
    revisionKey,
    resume,
    slug = 'release-gate-web-app',
    startOnReady = true,
    state = { prompt: 'managed-release-websocket' },
  } = {},
) {
  const { WebSocket } = requireFromApi('ws');
  const socketUrl = `${baseUrl.replace(/^http/u, 'ws')}/apps/${encodeURIComponent(slug)}/actions/ws`;
  const accepted = createDeferred();
  const ready = createDeferred();
  const terminal = createDeferred();
  const messages = [];
  let highestSequence = 0;
  let initialCommandSent = false;
  const socket = new WebSocket(socketUrl, {
    headers,
    origin: baseUrl,
    handshakeTimeout: 30_000,
  });

  const start = () => {
    if (initialCommandSent) return;
    if (socket.readyState !== WebSocket.OPEN) {
      throw new Error('WebSocket action cannot start before the connection is ready');
    }
    initialCommandSent = true;
    socket.send(
      JSON.stringify(
        resume
          ? {
              type: 'run.resume',
              runId: resume.runId,
              lastSequence: resume.lastSequence,
            }
          : {
              type: 'action.start',
              componentId,
              requestId,
              revisionKey,
              state,
            },
      ),
    );
  };

  socket.once('error', (error) => {
    ready.reject(error);
    accepted.reject(error);
    terminal.reject(error);
  });
  socket.once('open', () => {
    socket.send(JSON.stringify({ type: 'client.hello', protocolVersion: 1 }));
  });
  socket.on('message', (raw) => {
    try {
      const message = JSON.parse(raw.toString());
      messages.push(message);
      if (typeof message.sequence === 'number') highestSequence = Math.max(highestSequence, message.sequence);
      if (message.type === 'server.ready') {
        ready.resolve(message);
        if (startOnReady) start();
        return;
      }
      if (message.type === 'action.accepted') accepted.resolve(message);
      if (isWebSocketActionTerminalMessage(message)) terminal.resolve(message);
    } catch (error) {
      ready.reject(error);
      accepted.reject(error);
    }
  });

  return {
    accepted: accepted.promise,
    close() {
      socket.close();
    },
    getHighestSequence: () => highestSequence,
    messages,
    ready: ready.promise,
    socket,
    start,
    terminal: terminal.promise,
  };
}

async function runWebSocketAction(baseUrl, revisionKey, headers) {
  const action = openWebSocketAction(baseUrl, { revisionKey, headers });
  try {
    await waitForPromise('web-app WebSocket acceptance', action.accepted, 30_000);
    const terminal = await waitForPromise('web-app WebSocket action', action.terminal, 45_000);
    if (terminal.type !== 'action.completed') {
      throw new Error(`WebSocket action did not complete: ${JSON.stringify(terminal)}`);
    }
    return action.messages;
  } finally {
    action.close();
  }
}

async function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close((error) => (error ? reject(error) : resolve(address.port)));
    });
  });
}

export class ManagedReleaseGate {
  constructor(config, kubectlBin, helmBin) {
    this.config = config;
    this.kubectlBin = kubectlBin;
    this.helmBin = helmBin;
    this.portForward = null;
    this.portForwardClosed = null;
    this.secrets = null;
  }

  kubectl(args, options) {
    return run(this.kubectlBin, ['--context', this.config.context, ...args], options);
  }

  async pods() {
    const result = await this.kubectl(
      [
        '-n',
        this.config.namespace,
        'get',
        'pods',
        '-l',
        `app.kubernetes.io/instance=${this.config.release}`,
        '-o',
        'json',
      ],
      { capture: true },
    );
    const list = JSON.parse(result.stdout);
    assert.ok(Array.isArray(list.items), 'The release pod inventory must contain an items array');
    return list.items;
  }

  async dependencyStartupState(selector) {
    try {
      const result = await this.kubectl(['get', 'pods', '-n', this.config.namespace, '-l', selector, '-o', 'json'], {
        capture: true,
        allowFailure: true,
      });
      if (result.exitCode !== 0) return 'could not inspect dependency pod state';
      return summarizePodStartupState(result.stdout);
    } catch {
      // A failed diagnostic query must not replace the rollout or Job failure
      // that triggered it.
      return 'could not inspect dependency pod state';
    }
  }

  async waitForDependency(target, selector, args) {
    try {
      await this.kubectl(args);
    } catch (error) {
      const startupState = await this.dependencyStartupState(selector);
      throw new Error(
        `[${runnerName}] ${target} did not become ready: ${startupState}\n${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  requestWorkflow(baseUrl, route, options = {}) {
    if (!this.secrets?.rivetKey) {
      throw new Error('Release-gate workflow key is not initialized');
    }
    return requestJson(baseUrl, route, {
      ...options,
      headers: {
        ...(options.headers ?? {}),
        authorization: `Bearer ${this.secrets.rivetKey}`,
      },
    });
  }

  async artifact(name, content) {
    const filePath = path.join(this.config.artifactsDir, name);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, content, 'utf8');
  }

  async assertContext() {
    const current = (
      await run(this.kubectlBin, ['config', 'current-context'], {
        capture: true,
      })
    ).stdout.trim();
    if (current !== this.config.context || current !== this.config.allowedContext) {
      throw new Error(
        `[${runnerName}] refusing kube context ${JSON.stringify(current)}; both release-gate context values must match it`,
      );
    }
  }

  async deleteOwnedNamespace() {
    const existing = await this.kubectl(['get', 'namespace', this.config.namespace, '-o', 'json'], {
      capture: true,
      allowFailure: true,
    });
    if (existing.exitCode !== 0) return;
    const namespace = JSON.parse(existing.stdout);
    if (namespace.metadata?.labels?.[ownershipLabel] !== 'true') {
      throw new Error(`[${runnerName}] refusing to delete ${this.config.namespace}: ownership label is absent`);
    }
    await this.kubectl(['delete', 'namespace', this.config.namespace, '--wait=false']);
    await this.kubectl(['wait', '--for=delete', `namespace/${this.config.namespace}`, '--timeout=180s']);
  }

  async createNamespace() {
    await this.deleteOwnedNamespace();
    await this.kubectl(['create', 'namespace', this.config.namespace]);
    await this.kubectl(['label', 'namespace', this.config.namespace, `${ownershipLabel}=true`, '--overwrite']);
  }

  async capture(stage) {
    const commands = [
      ['get', 'all', '-n', this.config.namespace, '-o', 'wide'],
      ['get', 'events', '-n', this.config.namespace, '--sort-by=.metadata.creationTimestamp'],
      ['get', 'pods', '-n', this.config.namespace, '-o', 'yaml'],
      ['describe', 'pods', '-n', this.config.namespace],
    ];
    for (const [index, args] of commands.entries()) {
      const result = await this.kubectl(args, {
        capture: true,
        allowFailure: true,
      });
      await this.artifact(`${stage}/kubectl-${index}.log`, `${result.stdout}\n${result.stderr}`);
    }
    const pods = await this.kubectl(['get', 'pods', '-n', this.config.namespace, '-o', 'name'], {
      capture: true,
      allowFailure: true,
    });
    for (const pod of pods.stdout
      .split(/\r?\n/u)
      .map((value) => value.trim())
      .filter(Boolean)) {
      const logs = await this.kubectl(
        ['logs', '-n', this.config.namespace, pod, '--all-containers=true', '--tail=400'],
        { capture: true, allowFailure: true },
      );
      await this.artifact(`${stage}/${pod.replace('/', '-')}.log`, `${logs.stdout}\n${logs.stderr}`);
    }
    const manifest = await run(
      this.helmBin,
      [
        '--kube-context',
        this.config.context,
        'get',
        'manifest',
        this.config.release,
        '--namespace',
        this.config.namespace,
      ],
      { capture: true, allowFailure: true },
    );
    await this.artifact(`${stage}/helm-manifest.yaml`, `${manifest.stdout}\n${manifest.stderr}`);
    for (const [name, args] of [
      ['helm-status.log', ['status', this.config.release, '--namespace', this.config.namespace]],
      ['helm-hooks.yaml', ['get', 'hooks', this.config.release, '--namespace', this.config.namespace]],
    ]) {
      const result = await run(this.helmBin, ['--kube-context', this.config.context, ...args], {
        capture: true,
        allowFailure: true,
      });
      await this.artifact(`${stage}/${name}`, `${result.stdout}\n${result.stderr}`);
    }
  }

  async createRegistrySecret() {
    await this.kubectl(['apply', '-f', '-'], {
      input: renderRegistrySecret(this.config.namespace, this.config.registry),
    });
  }

  async installDependencies() {
    const controlPlane = (
      await this.kubectl(
        ['get', 'nodes', '-l', 'node-role.kubernetes.io/control-plane', '-o', 'jsonpath={.items[0].metadata.name}'],
        { capture: true },
      )
    ).stdout.trim();
    if (!controlPlane) throw new Error(`[${runnerName}] no control-plane node available for disposable dependencies`);
    await this.kubectl(['label', 'node', controlPlane, `${dependencyLabel}=true`, '--overwrite']);
    const secrets = {
      postgresPassword: randomSecret(),
      objectStorageAccessKey: 'release-gate',
      objectStorageSecretKey: randomSecret(),
      settingsEncryptionKey: randomSecret(),
      rivetKey: randomSecret(),
    };
    this.secrets = secrets;
    await this.kubectl(['apply', '-f', '-'], {
      input: renderSecrets(this.config.namespace, secrets),
    });
    await this.kubectl(['apply', '-f', '-'], {
      input: renderDependencies(this.config.namespace),
    });
    await this.waitForDependency('PostgreSQL', 'app=release-gate-postgres', [
      'rollout',
      'status',
      'deployment/release-gate-postgres',
      '-n',
      this.config.namespace,
      '--timeout=180s',
    ]);
    await this.waitForDependency('MinIO', 'app=release-gate-minio', [
      'rollout',
      'status',
      'deployment/release-gate-minio',
      '-n',
      this.config.namespace,
      '--timeout=180s',
    ]);
  }
  async installChart() {
    const valuesPath = path.join(this.config.artifactsDir, 'release-gate.values.json');
    await fs.mkdir(this.config.artifactsDir, { recursive: true });
    await fs.writeFile(valuesPath, `${JSON.stringify(renderManagedReleaseGateValues(this.config), null, 2)}\n`, 'utf8');
    try {
      await run(this.helmBin, [
        'upgrade',
        '--install',
        this.config.release,
        'deploy/studio-server/helm',
        '--namespace',
        this.config.namespace,
        '--values',
        path.join(rootDir, 'deploy', 'studio-server', 'helm', 'overlays', 'managed-release-gate.yaml'),
        '--values',
        valuesPath,
        '--wait',
        '--wait-for-jobs',
        '--timeout',
        `${this.config.deploymentTimeoutSeconds}s`,
      ]);
    } catch (error) {
      try {
        const status = await this.kubectl(
          [
            'get',
            'pods,jobs,deployments,statefulsets',
            '-n',
            this.config.namespace,
            '-o',
            'wide',
            '--request-timeout=10s',
          ],
          { capture: true, allowFailure: true },
        );
        console.error(
          `[${runnerName}] Helm install did not become ready. Workload status:\n${(status.stdout || status.stderr).trim().slice(0, 8000)}`,
        );
        console.error(
          `[${runnerName}] Full pod events, descriptions, logs, and Helm hook status are in ${this.config.artifactsDir}/failure/.`,
        );
      } catch (diagnosticError) {
        console.error(`[${runnerName}] Could not inspect workload status after Helm failure:`, diagnosticError);
      }
      throw error;
    }
    const manifest = await run(
      this.helmBin,
      ['get', 'manifest', this.config.release, '--namespace', this.config.namespace],
      { capture: true },
    );
    await this.artifact('installed/helm-manifest.yaml', manifest.stdout);
    assertCandidateManifestImages(manifest.stdout, this.config.images, runnerName);
  }

  async verifyPreviousApiSchemaCompatibility() {
    const previousApiImage = this.config.previousApiImage;
    if (!previousApiImage) {
      await this.artifact(
        'previous-api-schema-compatibility.json',
        `${JSON.stringify({ skipped: true, reason: 'No previous promoted API image was supplied.' }, null, 2)}\n`,
      );
      console.log(
        `[${runnerName}] Previous API schema compatibility skipped: no prior promoted API image is available.`,
      );
      return;
    }

    if (previousApiImage.schemaVersion < this.config.managedWorkflowSchema.minimumRollbackCompatibleVersion) {
      const details = {
        status: 'incompatible',
        reason: 'Predecessor schema is below the candidate rollback floor; a maintenance cutover is required.',
        previousApiImage: imageReference(previousApiImage),
        previousSchemaVersion: previousApiImage.schemaVersion,
        schema: this.config.managedWorkflowSchema,
      };
      await this.artifact('previous-api-schema-compatibility.json', `${JSON.stringify(details, null, 2)}\n`);
      console.log(`[${runnerName}] ${details.reason} The old API was not certified for the new schema.`);
      return;
    }

    const jobName = 'release-gate-previous-api-schema-verify';
    await this.kubectl(['apply', '-f', '-'], {
      input: renderPreviousApiSchemaVerificationJob(
        this.config.namespace,
        previousApiImage,
        this.config.managedWorkflowSchema,
        this.config,
      ),
    });
    await this.kubectl([
      'wait',
      '--for=condition=complete',
      `job/${jobName}`,
      '-n',
      this.config.namespace,
      '--timeout=210s',
    ]);
    const logs = await this.kubectl(['logs', '-n', this.config.namespace, `job/${jobName}`], { capture: true });
    await this.artifact('previous-api-schema-compatibility.log', `${logs.stdout}\n${logs.stderr}`);
    await this.artifact(
      'previous-api-schema-compatibility.json',
      `${JSON.stringify(
        {
          skipped: false,
          previousApiImage: imageReference(previousApiImage),
          schema: this.config.managedWorkflowSchema,
        },
        null,
        2,
      )}\n`,
    );
    if (previousApiImage.schemaVersion !== this.config.managedWorkflowSchema.version)
      return this.verifyMixedSchemaRepositories();
  }

  async verifyMixedSchemaRepositories({
    previousApiImage = this.config.previousApiImage,
    candidateApi = this.config.images.api,
    to = this.config.managedWorkflowSchema.version,
  } = {}) {
    delete this.schemaCompatibility;
    const from = previousApiImage.schemaVersion;
    assertProbedSchemaTransition(from, to);
    const runId = randomUUID().replaceAll('-', '');
    const configName = `schema-probe-${runId}`;
    const sourceRoot = process.env.RIVET_QUALIFICATION_SOURCE_ROOT ?? rootDir;
    assert.ok(path.isAbsolute(sourceRoot), 'Schema fixture source root must be absolute');
    const data = {};
    for (const [key, file] of [
      ['worker.mjs', 'fixtures/schema-compatibility-worker.mjs'],
      ['schema-compatibility-probe.mjs', 'lib/schema-compatibility-probe.mjs'],
    ])
      data[key] = await fs.readFile(path.join(sourceRoot, 'deploy/studio-server/scripts', file), 'utf8');
    const objects = [
      {
        apiVersion: 'v1',
        kind: 'ConfigMap',
        immutable: true,
        metadata: { name: configName, namespace: this.config.namespace, labels: { [ownershipLabel]: 'true' } },
        data,
      },
    ];
    const jobDeadline = schemaJobDeadline();
    const jobs = ['previous', 'candidate'].map((role) => {
      const image = role === 'previous' ? previousApiImage : candidateApi;
      return {
        apiVersion: 'batch/v1',
        kind: 'Job',
        metadata: {
          name: `${configName}-${role}`,
          namespace: this.config.namespace,
          labels: { [ownershipLabel]: 'true' },
        },
        spec: {
          backoffLimit: 0,
          activeDeadlineSeconds: SCHEMA_PROBE_TIMING.jobSeconds,
          template: {
            spec: {
              restartPolicy: 'Never',
              automountServiceAccountToken: false,
              imagePullSecrets: this.config.imagePullSecrets ?? [{ name: this.config.registry.secretName }],
              containers: [
                {
                  name: 'probe',
                  image: imageReference(image),
                  imagePullPolicy: this.config.imagePullPolicy ?? 'Always',
                  command: ['node', '/probe/worker.mjs'],
                  resources: {
                    requests: { cpu: '500m', memory: '512Mi' },
                    limits: { memory: '512Mi' },
                  },
                  env: [
                    { name: 'RIVET_SCHEMA_COMPATIBILITY_FIXTURE', value: 'isolated' },
                    { name: 'RIVET_SCHEMA_PROBE_ID', value: runId },
                    { name: 'RIVET_SCHEMA_JOB_DEADLINE', value: String(jobDeadline) },
                    { name: 'RIVET_SCHEMA_PROBE_ROLE', value: role },
                    { name: 'RIVET_SCHEMA_PROBE_VERSION', value: String(role === 'previous' ? from : to) },
                    { name: 'RIVET_SCHEMA_PROBE_TARGET', value: String(to) },
                    {
                      name: 'RIVET_SCHEMA_PROBE_DB_PASSWORD',
                      valueFrom: { secretKeyRef: { name: 'rivet-release-gate-postgres', key: 'password' } },
                    },
                  ],
                  volumeMounts: [{ name: 'probe', mountPath: '/probe', readOnly: true }],
                },
              ],
              volumes: [{ name: 'probe', configMap: { name: configName } }],
            },
          },
        },
      };
    });
    // New UUID-bound objects only. Failure leaves diagnostics in the exact gate
    // namespace for its existing inventory cleanup; never retry accepted writes.
    await this.kubectl(['create', '-f', '-'], {
      input: JSON.stringify({ apiVersion: 'v1', kind: 'List', items: [...objects, ...jobs] }),
    });
    const deadline = jobDeadline + 10_000;
    const read = async (kind, name) => {
      for (let attempt = 0; ; attempt++) {
        assert.ok(Date.now() < deadline, 'Schema observation exceeded its Job deadline');
        try {
          return JSON.parse(
            (
              await this.kubectl(
                ['get', kind, name, '-n', this.config.namespace, '--request-timeout=10s', '-o', 'json'],
                { capture: true },
              )
            ).stdout,
          );
        } catch (error) {
          if (attempt === 2 || !kubernetesReadRetryReason(error)) throw error;
          await sleep(500);
        }
      }
    };
    const code = await read('configmap', configName);
    assert.ok(
      code.metadata?.uid && !code.metadata.deletionTimestamp && code.immutable === true,
      'Schema probe code identity is unconfirmed',
    );
    assert.deepEqual(code.data, data, 'Schema probe code changed at admission');
    const results = await Promise.allSettled(
      jobs.map(async (job, index) => {
        const original = await read('job', job.metadata.name);
        assert.ok(original.metadata?.uid && !original.metadata.deletionTimestamp, 'Schema Job identity is unavailable');
        for (;;) {
          assert.ok(Date.now() < deadline, `Schema worker ${job.metadata.name} exceeded its Job deadline`);
          const current = await read('job', job.metadata.name);
          assert.equal(current.metadata.uid, original.metadata.uid, 'Schema Job was replaced');
          assert.ok(!current.metadata.deletionTimestamp, 'Schema Job is deleting');
          const failed = current.status?.conditions?.find((c) => c.type === 'Failed' && c.status === 'True');
          assert.ok(!failed, `Schema worker ${job.metadata.name} failed (${failed?.reason ?? 'Failed'})`);
          if (current.status?.conditions?.some((c) => c.type === 'Complete' && c.status === 'True')) break;
          await sleep(500);
        }
        const pods = JSON.parse(
          (
            await this.kubectl(
              ['get', 'pods', '-l', `job-name=${job.metadata.name}`, '-n', this.config.namespace, '-o', 'json'],
              { capture: true },
            )
          ).stdout,
        );
        assert.ok(
          Array.isArray(pods.items) && pods.items.length === 1 && !pods.metadata?.continue,
          'Schema Pod inventory is incomplete',
        );
        const pod = pods.items[0];
        assert.ok(
          pod.metadata?.uid &&
            pod.metadata.name &&
            !pod.metadata.deletionTimestamp &&
            pod.status?.phase === 'Succeeded' &&
            pod.metadata.ownerReferences?.some(
              (owner) => owner.controller && owner.kind === 'Job' && owner.uid === original.metadata.uid,
            ),
          'Schema Pod completion/ownership is unconfirmed',
        );
        assert.equal(pod.spec?.containers?.length, 1, 'Unreviewed schema Pod sidecar');
        assert.equal(
          pod.spec.containers[0].image,
          job.spec.template.spec.containers[0].image,
          'Schema Pod image changed at admission',
        );
        const actual = pod.spec.containers[0],
          desired = job.spec.template.spec.containers[0];
        assert.deepEqual(actual.command, desired.command, 'Schema probe command changed at admission');
        assert.deepEqual(actual.args ?? [], desired.args ?? [], 'Schema probe arguments changed at admission');
        assert.deepEqual(actual.env, desired.env, 'Schema probe environment changed at admission');
        assert.equal(
          pod.spec.volumes?.find((v) => v.name === 'probe')?.configMap?.name,
          configName,
          'Schema probe code volume changed',
        );
        const mount = actual.volumeMounts?.find((v) => v.name === 'probe');
        assert.ok(mount?.mountPath === '/probe' && mount.readOnly === true, 'Schema probe code mount changed');
        const logs = await this.kubectl(['logs', '-n', this.config.namespace, `pod/${pod.metadata.name}`], {
          capture: true,
        });
        assert.equal(
          (await read('pod', pod.metadata.name)).metadata?.uid,
          pod.metadata.uid,
          'Schema Pod changed during log capture',
        );
        assert.equal(
          (await read('job', job.metadata.name)).metadata?.uid,
          original.metadata.uid,
          'Schema Job changed during log capture',
        );
        await this.artifact(`${job.metadata.name}.log`, logs.stdout);
        return readSchemaRepositoryReceipt(logs.stdout, {
          role: index === 0 ? 'previous' : 'candidate',
          version: index === 0 ? from : to,
          runId,
        });
      }),
    );
    const failures = results.filter((result) => result.status === 'rejected');
    if (failures.length)
      throw new AggregateError(
        failures.map((result) => result.reason),
        'Schema workers did not both verify; accepted observations have settled',
      );
    assert.equal(
      (await read('configmap', configName)).metadata?.uid,
      code.metadata.uid,
      'Schema code was replaced during qualification',
    );
    const repositories = results.map((result) => result.value);
    const candidate = repositories.find((r) => r.role === 'candidate');
    assert.equal(candidate.lockContention, true);
    const evidence = {
      protocol: 1,
      from,
      to,
      runId,
      predecessorApi: { repository: previousApiImage.repository, digest: previousApiImage.digest },
      candidateApi,
      lockContention: true,
      repositories: repositories.map(({ lockContention: _lock, ...row }) => row),
    };
    this.schemaCompatibility = assertSchemaCompatibilityEvidence(
      evidence,
      {
        database: { managedWorkflowSchema: { version: to } },
        images: { api: candidateApi },
        lineage: { predecessor: { images: { api: evidence.predecessorApi } } },
      },
      from,
    );
    await this.artifact('mixed-schema-repositories.json', JSON.stringify(this.schemaCompatibility, null, 2));
    return this.schemaCompatibility;
  }

  async stopPortForward({ timeoutMs = 10_000 } = {}) {
    const child = this.portForward;
    if (!child) return;
    if (!this.portForwardClosed) throw new Error('Port-forward shutdown identity is unavailable.');
    if (child.exitCode == null && child.signalCode == null && !child.killed) child.kill();
    let timer;
    try {
      await Promise.race([
        this.portForwardClosed,
        new Promise((_, reject) => {
          timer = setTimeout(
            () =>
              reject(
                new Error('Port-forward did not close; use a native kubectl executable and inspect the owned process.'),
              ),
            timeoutMs,
          );
        }),
      ]);
      if (this.portForward === child) {
        this.portForward = null;
        this.portForwardClosed = null;
      }
    } finally {
      clearTimeout(timer);
    }
  }

  async openProxy(target = `service/${this.config.release}-proxy`) {
    await this.stopPortForward();
    const port = await findFreePort();
    const child = spawn(
      resolveKubectlForwardBin(this.kubectlBin),
      ['--context', this.config.context, '-n', this.config.namespace, 'port-forward', target, `${port}:80`],
      {
        cwd: rootDir,
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let spawnError;
    child.on('error', (error) => {
      spawnError = error;
    });
    this.portForwardClosed = new Promise((resolve) => child.once('close', resolve));
    let output = '';
    child.stdout.on('data', (chunk) => {
      output += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
      output += String(chunk);
    });
    this.portForward = child;
    const baseUrl = `http://127.0.0.1:${port}`;
    await waitFor(
      'proxy readiness',
      async () => {
        if (spawnError) throw spawnError;
        if (child.exitCode != null || child.signalCode != null) throw new Error(output || 'Port-forward exited.');
        const response = await fetch(`${baseUrl}/readyz`, {
          signal: AbortSignal.timeout(3_000),
        });
        await assertRuntimeReady(response);
      },
      60_000,
    );
    return baseUrl;
  }

  get webAppHeaders() {
    return this.probeHeaders;
  }

  async prepareWebAppAuthentication(_baseUrl, _relativePath) {
    // The generic local gate uses its existing UI gate. Runtime-control gates
    // override this to establish OAuth before checking a fresh or retained app.
  }

  async readWebAppHtml(baseUrl, route, { timeoutMs = 30_000 } = {}) {
    const response = await fetch(`${baseUrl}${route}`, {
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
      headers: this.webAppHeaders,
    });
    const html = await response.text();
    const evidence = {
      route,
      status: response.status,
      format: /text\/html/i.test(response.headers.get('content-type') ?? '') ? 'html' : 'other',
      bodyBytes: Buffer.byteLength(html),
      bodySha256: createHash('sha256').update(html).digest('hex'),
      signInRequired: html.includes('<title>Sign in required</title>'),
    };
    if (response.status !== 200 || evidence.format !== 'html' || !html.includes('Managed release gate app')) {
      const error = new Error(`GET ${route} returned ${response.status}: expected release-gate web-app HTML`);
      error.httpEvidence = evidence;
      // Preserve useful diagnostics without copying cookies, redirects or HTML
      // (which can include credentials) into exported evidence or public logs.
      try {
        await this.artifact(
          `web-app-response-${route.startsWith('/apps-latest/') ? 'latest' : 'published'}.json`,
          JSON.stringify(evidence),
        );
      } catch {
        // A diagnostic write must not hide the HTTP failure.
      }
      throw error;
    }
    return html;
  }

  async exercisePersistence(baseUrl) {
    const fixtureContents = await fs.readFile(
      path.join(rootDir, 'deploy', 'studio-server', 'scripts', 'fixtures', 'managed-release-gate.rivet-project'),
      'utf8',
    );
    const upload = await this.requestWorkflow(baseUrl, '/api/workflows/projects/upload', {
      method: 'POST',
      headers: { 'X-Rivet-Namespace-Intent': '1' },
      body: JSON.stringify({
        folderRelativePath: '',
        mutation: rootStructuralMutation(),
        fileName: 'managed-release-gate.rivet-project',
        contents: fixtureContents,
      }),
    });
    const relativePath = upload.project?.relativePath;
    if (typeof relativePath !== 'string') throw new Error('Project upload did not return relativePath');
    const initialPreconditions = await readPublicationPreconditions(baseUrl, relativePath, this.probeHeaders);
    await this.requestWorkflow(baseUrl, '/api/workflows/projects/publish', {
      method: 'POST',
      body: JSON.stringify({
        relativePath,
        settings: { endpointName: 'managed-release-workflow' },
        preconditions: initialPreconditions,
      }),
    });
    const historyRoute = `/api/workflows/projects/published-versions?relativePath=${encodeURIComponent(relativePath)}`;
    const historyBeforeConflict = await this.requestWorkflow(baseUrl, historyRoute);
    const currentPreconditions = await readPublicationPreconditions(baseUrl, relativePath, this.probeHeaders);
    const stalePublish = await fetch(`${baseUrl}/api/workflows/projects/publish`, {
      method: 'POST',
      headers: { ...this.probeHeaders, 'content-type': 'application/json' },
      signal: AbortSignal.timeout(30_000),
      body: JSON.stringify({
        relativePath,
        settings: { endpointName: 'managed-release-workflow' },
        preconditions: { ...currentPreconditions, expectedDraftRevisionId: randomUUID() },
      }),
    });
    assert.equal(stalePublish.status, 409, 'Deployed API must reject a stale publication revision');
    assert.match((await stalePublish.json()).error, /Publishing failed because the project changed/);
    assert.deepEqual(
      await this.requestWorkflow(baseUrl, historyRoute),
      historyBeforeConflict,
      'Rejected publication must leave the current version and publication history unchanged',
    );

    await this.requestWorkflow(baseUrl, '/api/workflows/projects/web-apps/publish', {
      method: 'POST',
      body: JSON.stringify({
        relativePath,
        preconditions: await readPublicationPreconditions(baseUrl, relativePath, this.probeHeaders),
        publications: [{ uiGraphId: 'release-gate-web-app', slug: 'release-gate-web-app' }],
      }),
    });

    const projectId = await this.prepareWebAppAuthentication(baseUrl, relativePath);
    await this.requestWorkflow(baseUrl, '/workflows/managed-release-workflow', {
      method: 'POST',
      body: JSON.stringify({ input: 'published' }),
    });
    await this.requestWorkflow(baseUrl, '/workflows-latest/managed-release-workflow', {
      method: 'POST',
      body: JSON.stringify({ input: 'latest' }),
    });
    const publishedHtml = await this.readWebAppHtml(baseUrl, '/apps/release-gate-web-app');
    const latestHtml = await this.readWebAppHtml(baseUrl, '/apps-latest/release-gate-web-app');
    const publishedRevision = extractWebAppRevisionKey(publishedHtml);
    const latestRevision = extractWebAppRevisionKey(latestHtml);
    for (const [route, revisionKey, prompt] of [
      ['/apps/release-gate-web-app/actions/run', publishedRevision, 'published-app'],
      ['/apps-latest/release-gate-web-app/actions/run', latestRevision, 'latest-app'],
    ]) {
      await this.requestWorkflow(baseUrl, route, {
        method: 'POST',
        timeoutMs: 45_000,
        body: JSON.stringify({
          componentId: 'release-gate-run-button',
          revisionKey,
          state: { prompt },
        }),
      });
    }
    const socketMessages = await runWebSocketAction(baseUrl, publishedRevision, this.webAppHeaders);
    if (
      !socketMessages.some((message) => message.type === 'action.accepted') ||
      !socketMessages.some((message) => message.type === 'action.completed')
    ) {
      throw new Error('WebSocket action did not emit accepted and completed messages');
    }

    const settings = await this.requestWorkflow(baseUrl, '/api/app-settings/environment-variables', {
      method: 'PATCH',
      body: JSON.stringify({
        variables: [
          {
            name: 'RIVET_RELEASE_GATE_VALUE',
            value: 'managed-persistence',
            browserAccess: false,
          },
        ],
      }),
    });
    const environmentVariableId = settings.variables?.[0]?.id;
    if (typeof environmentVariableId !== 'string') throw new Error('App Settings update did not return variable id');
    const savedValue = await this.requestWorkflow(
      baseUrl,
      `/api/app-settings/environment-variables/${encodeURIComponent(environmentVariableId)}/value`,
    );
    if (savedValue.value !== 'managed-persistence') throw new Error('App Settings value did not round-trip');
    await waitFor(
      'runtime environment propagation',
      async () => {
        const result = await this.requestWorkflow(baseUrl, '/workflows/managed-release-workflow', {
          method: 'POST',
          body: JSON.stringify({ input: 'runtime-environment' }),
        });
        const value = getReleaseGateWorkflowValue(result);
        if (value.environmentValue !== 'managed-persistence')
          throw new Error(
            `Execution runtime did not receive the App Settings environment value: ${JSON.stringify(result)}`,
          );
        return result;
      },
      30_000,
    );

    let replayRecordingId;
    let replayProjectDigest;
    await waitFor(
      'recordings and statistics',
      async () => {
        const catalog = await this.requestWorkflow(baseUrl, '/api/workflows/recordings/workflows');
        const workflow = catalog.workflows?.find((entry) => entry.project?.relativePath === relativePath);
        if (!workflow || workflow.totalRuns < 6) throw new Error('recordings have not converged');
        const page = await this.requestWorkflow(
          baseUrl,
          `/api/workflows/recordings/workflows/${encodeURIComponent(workflow.workflowId)}/runs?page=1&pageSize=50&status=all`,
        );
        if (!Array.isArray(page.runs) || page.runs.length < 6) throw new Error('recording detail has not converged');
        const candidateReplayRecordingId = page.runs[0]?.id;
        if (typeof candidateReplayRecordingId !== 'string' || !candidateReplayRecordingId)
          throw new Error('recording detail did not include a replayable run');
        const replay = await fetch(
          `${baseUrl}/api/workflows/recordings/${encodeURIComponent(candidateReplayRecordingId)}/replay-project`,
          { signal: AbortSignal.timeout(30_000), headers: this.probeHeaders },
        );
        if (!replay.ok) {
          await replay.body?.cancel();
          throw new Error(`recording replay returned ${replay.status}`);
        }
        const replayContents = await replay.text();
        if (!replayContents) throw new Error('recording replay returned an empty project');
        replayRecordingId = candidateReplayRecordingId;
        replayProjectDigest = createHash('sha256').update(replayContents).digest('hex');
        const targets = await this.requestWorkflow(baseUrl, '/api/workflows/run-statistics/targets?surface=web_app');
        if (!targets.targets?.some((entry) => entry.target?.workflowId === workflow.workflowId))
          throw new Error('statistics catalog did not contain the web-app action');
      },
      90_000,
    );
    if (typeof replayRecordingId !== 'string') throw new Error('recording replay identity did not converge');
    return {
      environmentVariableId,
      publishedRevision,
      relativePath,
      replayRecordingId,
      replayProjectDigest,
      ...(projectId == null ? {} : { projectId }),
    };
  }

  async verifyManagedPublicationConflict(baseUrl, relativePath) {
    const preconditions = await readPublicationPreconditions(baseUrl, relativePath);
    const sendUpdate = async (email) => {
      const response = await fetch(`${baseUrl}/api/workflows/projects/web-apps/access`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        signal: AbortSignal.timeout(30_000),
        body: JSON.stringify({
          relativePath,
          preconditions,
          accessUpdates: [{ uiGraphId: 'release-gate-web-app', allowedEmails: [email] }],
        }),
      });
      return { status: response.status, body: await response.json() };
    };
    const results = await Promise.all([
      sendUpdate('race-a@release-gate.example.test'),
      sendUpdate('race-b@release-gate.example.test'),
    ]);
    const statuses = results.map(({ status }) => status).sort((a, b) => a - b);
    if (
      statuses[0] !== 200 ||
      statuses[1] !== 409 ||
      results.find(({ status }) => status === 409)?.body?.code !== 'publication_state_changed'
    ) {
      throw new Error(
        `Managed concurrent publication updates did not produce one success and one state conflict: ${JSON.stringify(results)}`,
      );
    }
    const next = await readPublicationPreconditions(baseUrl, relativePath);
    if (next.expectedPublicationVersion !== (BigInt(preconditions.expectedPublicationVersion) + 1n).toString()) {
      throw new Error('Managed concurrent publication updates did not advance the publication version exactly once');
    }
  }

  /**
   * Exercises a publication update on the control-plane API against sockets
   * served by the separately replicated execution API. Those processes share
   * PostgreSQL but not in-memory policy caches, so success proves the managed
   * LISTEN/NOTIFY and fresh-policy paths used in production.
   */
  async verifyManagedWebAppAccessRevocation(baseUrl, state) {
    const slug = 'release-gate-web-app';
    const removedEmail = 'removed-user@release-gate.example.test';
    const retainedEmail = 'retained-user@release-gate.example.test';
    const sessionSecret = randomSecret();
    let removedAction;
    let retainedAction;
    let oauthEnabled = false;

    try {
      await requestJson(baseUrl, '/api/app-settings/web-app-auth', {
        method: 'PUT',
        body: JSON.stringify({
          mode: 'oauth',
          provider: 'dummy',
          dummyAllowNonLocalhost: false,
          dummyEmail: 'release-gate-default@example.test',
          sessionSecret,
          sessionTtlSeconds: 3600,
        }),
      });
      oauthEnabled = true;
      const createSession = (label, email) =>
        waitFor(
          `managed dummy OAuth ${label} session propagation`,
          () => createReleaseGateWebAppOAuthSession(baseUrl, slug, email),
          30_000,
        );
      const [removedCookie, retainedCookie] = await Promise.all([
        createSession('removed user', removedEmail),
        createSession('retained user', retainedEmail),
      ]);
      await requestJson(baseUrl, '/api/workflows/projects/web-apps/access', {
        method: 'PATCH',
        body: JSON.stringify({
          relativePath: state.relativePath,
          preconditions: await readPublicationPreconditions(baseUrl, state.relativePath),
          accessUpdates: [
            {
              uiGraphId: 'release-gate-web-app',
              allowedEmails: [removedEmail, retainedEmail],
            },
          ],
        }),
      });

      const revisionKey = await waitFor(
        'managed OAuth web-app policy propagation',
        async () => {
          const response = await fetch(`${baseUrl}/apps/${slug}`, {
            headers: { cookie: removedCookie },
            signal: AbortSignal.timeout(5_000),
          });
          const html = await response.text();
          if (!response.ok) throw new Error(`OAuth web app returned ${response.status}`);
          return extractWebAppRevisionKey(html);
        },
        30_000,
      );

      const openAuthorizedSocket = async (label, cookie) =>
        waitFor(
          `managed OAuth ${label} WebSocket readiness`,
          async () => {
            const action = openWebSocketAction(baseUrl, {
              headers: { cookie },
              revisionKey,
              slug,
              startOnReady: false,
            });
            try {
              await waitForPromise(`managed OAuth ${label} WebSocket ready`, action.ready, 5_000);
              return action;
            } catch (error) {
              action.close();
              throw error;
            }
          },
          30_000,
        );

      removedAction = await openAuthorizedSocket('removed user', removedCookie);
      retainedAction = await openAuthorizedSocket('retained user', retainedCookie);
      const removedClosed = new Promise((resolve) => {
        removedAction.socket.once('close', (code, reason) => resolve({ code, reason }));
      });

      // This request is handled by the control-plane API. The open sockets
      // are served by one of the execution replicas; no local callback may
      // masquerade as the cross-instance policy invalidation we require here.
      await requestJson(baseUrl, '/api/workflows/projects/web-apps/access', {
        method: 'PATCH',
        body: JSON.stringify({
          relativePath: state.relativePath,
          preconditions: await readPublicationPreconditions(baseUrl, state.relativePath),
          accessUpdates: [
            {
              uiGraphId: 'release-gate-web-app',
              allowedEmails: [retainedEmail],
            },
          ],
        }),
      });
      const close = await waitForPromise('removed managed OAuth WebSocket close', removedClosed, 30_000);
      if (close.code !== 1008 || !String(close.reason).match(/access was revoked/i)) {
        throw new Error(`Removed OAuth WebSocket did not close with 1008 access revocation: ${JSON.stringify(close)}`);
      }

      const deniedHtml = await fetch(`${baseUrl}/apps/${slug}`, {
        headers: { cookie: removedCookie },
        signal: AbortSignal.timeout(10_000),
      });
      if (deniedHtml.status !== 403) {
        throw new Error(`Removed OAuth user could still load the web app: ${deniedHtml.status}`);
      }
      await deniedHtml.text();
      const deniedAction = await fetch(`${baseUrl}/apps/${slug}/actions/run`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: removedCookie },
        body: JSON.stringify({
          componentId: 'release-gate-run-button',
          requestId: `removed-user-${randomUUID()}`,
          revisionKey,
          state: { prompt: 'must not execute' },
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (deniedAction.status !== 403) {
        throw new Error(`Removed OAuth user could still start an action: ${deniedAction.status}`);
      }
      await deniedAction.text();

      retainedAction.start();
      await waitForPromise('retained managed OAuth WebSocket acceptance', retainedAction.accepted, 30_000);
      const retainedTerminal = await waitForPromise(
        'retained managed OAuth WebSocket action',
        retainedAction.terminal,
        45_000,
      );
      if (retainedTerminal.type !== 'action.completed') {
        throw new Error(`Retained OAuth user action did not complete: ${JSON.stringify(retainedTerminal)}`);
      }
    } finally {
      removedAction?.close();
      retainedAction?.close();
      if (oauthEnabled) {
        // Subsequent release-gate checks deliberately use their normal
        // unauthenticated disposable fixture. Restore it even when the
        // revocation assertion fails so artifact capture and cleanup retain
        // their usual access path.
        await requestJson(baseUrl, '/api/app-settings/web-app-auth', {
          method: 'PUT',
          body: JSON.stringify({ mode: 'none' }),
        }).catch((error) => {
          console.error('[kubernetes-managed-release-gate] Failed to restore disposable web-app auth mode:', error);
        });
      }
    }
  }

  async upgradeChart(overrides) {
    const args = [
      'upgrade',
      this.config.release,
      'deploy/studio-server/helm',
      '--namespace',
      this.config.namespace,
      '--reuse-values',
    ];
    for (const [key, value] of Object.entries(overrides)) {
      args.push('--set-string', `${key}=${value}`);
    }
    args.push('--wait', '--wait-for-jobs', '--timeout', `${this.config.deploymentTimeoutSeconds}s`);
    await run(this.helmBin, args);
  }

  async waitForReady(baseUrl, description, timeoutMs = 90_000) {
    return waitFor(
      description,
      async () => {
        const response = await fetch(`${baseUrl}/readyz`, {
          signal: AbortSignal.timeout(5_000),
        });
        await assertRuntimeReady(response);
      },
      timeoutMs,
    );
  }

  async readBackendResponse(route) {
    // Service readiness removes this pod from routing during the intended
    // outage. Probe its API over loopback, without depending on Service endpoints.
    const result = await this.kubectl(
      [
        'exec',
        '-n',
        this.config.namespace,
        `statefulset/${this.config.release}-backend`,
        '-c',
        'backend',
        '--request-timeout=10s',
        '--pod-running-timeout=10s',
        '--',
        'node',
        '--input-type=module',
        '-e',
        [
          'import { getExpectedProxyAuthToken, getExpectedUiSessionToken } from "./dist/studio-server-api/src/auth.js";',
          'const response = await fetch(new URL(process.argv[1], `http://127.0.0.1:${process.env.RIVET_BACKEND_API_PORT}`), {',
          'signal: AbortSignal.timeout(5000),',
          'headers: { "X-Rivet-Proxy-Auth": getExpectedProxyAuthToken(), Cookie: `rivet_ui_token=${getExpectedUiSessionToken()}` }',
          '}); console.log(JSON.stringify({ status: response.status, body: await response.text() }));',
        ].join('\n'),
        '--',
        route,
      ],
      { capture: true },
    );
    return JSON.parse(result.stdout);
  }

  async waitForStorageUnavailable(description) {
    await waitFor(
      description,
      async () => {
        const response = await this.readBackendResponse('/readyz');
        const snapshot = JSON.parse(response.body);
        if (
          response.status !== 503 ||
          snapshot.ok !== false ||
          snapshot.code !== 'dependency_unavailable' ||
          !Array.isArray(snapshot.checks) ||
          !snapshot.checks.some((check) => check.ok === false && check.code === 'workflow_storage_unavailable')
        ) {
          throw new Error(`/readyz did not confirm workflow-storage failure (HTTP ${response.status})`);
        }
      },
      60_000,
    );
  }

  async assertPersistedEnvironment(baseUrl, state) {
    const savedValue = await requestJson(
      baseUrl,
      `/api/app-settings/environment-variables/${encodeURIComponent(state.environmentVariableId)}/value`,
    );
    if (savedValue.value !== 'managed-persistence') {
      throw new Error('App Settings value did not survive the managed recovery scenario');
    }
    await waitFor(
      'execution runtime environment recovery',
      async () => {
        const result = await this.requestWorkflow(baseUrl, '/workflows/managed-release-workflow', {
          method: 'POST',
          body: JSON.stringify({ input: 'runtime-environment' }),
        });
        const value = getReleaseGateWorkflowValue(result);
        if (value.environmentValue !== 'managed-persistence') {
          throw new Error(
            `Execution runtime did not receive the persisted App Settings environment value: ${JSON.stringify(result)}`,
          );
        }
        return result;
      },
      90_000,
    );
  }

  async rotateAppSettingsKey(state) {
    if (!this.secrets) throw new Error('Release-gate secrets were not initialized');
    const oldSecretName = 'rivet-release-gate-settings';
    const newSecretName = 'rivet-release-gate-settings-rotated';
    await this.kubectl(['apply', '-f', '-'], {
      input: renderAppSettingsSecret(this.config.namespace, newSecretName, randomSecret()),
    });

    // Every live pod first learns both keys while writes remain on the old primary.
    await this.upgradeChart({
      'appSettings.encryptionKeySecretName': oldSecretName,
      'appSettings.previousEncryptionKeySecretName': newSecretName,
    });
    let baseUrl = await this.openProxy();
    await this.assertPersistedEnvironment(baseUrl, state);

    // Then switch the primary while every generation can still decrypt either form.
    await this.upgradeChart({
      'appSettings.encryptionKeySecretName': newSecretName,
      'appSettings.previousEncryptionKeySecretName': oldSecretName,
    });
    baseUrl = await this.openProxy();
    await this.assertPersistedEnvironment(baseUrl, state);

    // A final rollout proves that every touched setting was re-encrypted with the new primary.
    await this.upgradeChart({
      'appSettings.encryptionKeySecretName': newSecretName,
      'appSettings.previousEncryptionKeySecretName': '',
    });
    baseUrl = await this.openProxy();
    await this.assertPersistedEnvironment(baseUrl, state);
    return baseUrl;
  }

  async setDependencyReplicas(component, replicas) {
    await this.kubectl([
      'scale',
      `deployment/release-gate-${component}`,
      '-n',
      this.config.namespace,
      `--replicas=${replicas}`,
    ]);
  }

  async verifyManagedDependencyRecovery(baseUrl, state) {
    await this.setDependencyReplicas('minio', 0);
    try {
      await this.waitForStorageUnavailable('object-storage readiness failure');
      const unavailableReplay = await this.readBackendResponse(
        `/api/workflows/recordings/${encodeURIComponent(state.replayRecordingId)}/replay-project`,
      );
      if (unavailableReplay.status !== 500 && unavailableReplay.status !== 503)
        throw new Error(`Object-storage outage did not produce a replay storage failure: ${unavailableReplay.status}`);
    } finally {
      await this.setDependencyReplicas('minio', 1);
      await this.waitForDependency('MinIO recovery', 'app=release-gate-minio', [
        'rollout',
        'status',
        'deployment/release-gate-minio',
        '-n',
        this.config.namespace,
        '--timeout=180s',
      ]);
    }
    await this.waitForReady(baseUrl, 'object-storage readiness recovery');
    await waitFor(
      'recording replay recovery after object storage returned',
      async () => {
        const recoveredReplay = await fetch(
          `${baseUrl}/api/workflows/recordings/${encodeURIComponent(state.replayRecordingId)}/replay-project`,
          { signal: AbortSignal.timeout(5_000) },
        );
        if (!recoveredReplay.ok) {
          await recoveredReplay.body?.cancel();
          throw new Error(`Recording replay did not recover after object storage returned: ${recoveredReplay.status}`);
        }
        const digest = createHash('sha256')
          .update(await recoveredReplay.text())
          .digest('hex');
        if (digest !== state.replayProjectDigest) throw new Error('Recovered recording replay project changed');
      },
      90_000,
    );

    await this.setDependencyReplicas('postgres', 0);
    try {
      await this.waitForStorageUnavailable('PostgreSQL readiness failure');
    } finally {
      await this.setDependencyReplicas('postgres', 1);
      await this.waitForDependency('PostgreSQL recovery', 'app=release-gate-postgres', [
        'rollout',
        'status',
        'deployment/release-gate-postgres',
        '-n',
        this.config.namespace,
        '--timeout=180s',
      ]);
    }
    await this.waitForReady(baseUrl, 'PostgreSQL readiness recovery', 120_000);
    await this.assertPersistedEnvironment(baseUrl, state);
  }

  async getWebAppActionOwner(runId) {
    if (!/^[A-Za-z0-9_-]+$/u.test(runId)) throw new Error('Web app action run ID is invalid');
    const postgresPod = (
      await this.kubectl(
        [
          'get',
          'pods',
          '-n',
          this.config.namespace,
          '-l',
          'app=release-gate-postgres',
          '-o',
          'jsonpath={.items[0].metadata.name}',
        ],
        { capture: true },
      )
    ).stdout.trim();
    if (!postgresPod) throw new Error('Release-gate PostgreSQL pod is unavailable');
    const query = `SELECT host_id FROM web_app_action_runs WHERE run_id = '${runId}';`;
    return waitFor(
      'WebSocket action owner persistence',
      async () => {
        const result = await this.kubectl(
          [
            'exec',
            '-n',
            this.config.namespace,
            postgresPod,
            '--',
            'psql',
            '-U',
            'rivet',
            '-d',
            'rivet',
            '-At',
            '-c',
            query,
          ],
          { capture: true },
        );
        const owner = result.stdout.trim();
        if (!owner) throw new Error(`run ${runId} has no persisted owner`);
        return owner;
      },
      30_000,
    );
  }

  async verifyWebSocketOwnerInterruption(baseUrl, revisionKey) {
    const action = openWebSocketAction(baseUrl, {
      componentId: 'release-gate-long-run-button',
      revisionKey,
      state: { prompt: 'managed-release-owner-loss' },
    });
    const accepted = await waitForPromise('long-running WebSocket action acceptance', action.accepted, 30_000);
    action.socket.terminate();
    const ownerPod = await this.getWebAppActionOwner(accepted.runId);
    // A normal deletion drains gracefully and only exercises intentional shutdown.
    // Force deletion leaves the durable lease behind, which is the recovery case
    // this release gate is meant to prove.
    await this.kubectl([
      'delete',
      'pod',
      '-n',
      this.config.namespace,
      ownerPod,
      '--force',
      '--grace-period=0',
      '--wait=false',
    ]);
    await this.kubectl(['wait', '--for=delete', `pod/${ownerPod}`, '-n', this.config.namespace, '--timeout=90s']);
    const executionSelector = `app.kubernetes.io/instance=${this.config.release},app.kubernetes.io/component=execution`;
    await waitFor(
      'execution replacement after WebSocket owner loss',
      async () => {
        const result = await this.kubectl(
          ['get', 'pods', '-n', this.config.namespace, '-l', executionSelector, '-o', 'json'],
          { capture: true },
        );
        const readyPods =
          JSON.parse(result.stdout).items?.filter((pod) => pod.metadata?.name !== ownerPod && isReadyPod(pod)) ?? [];
        if (readyPods.length < 2) throw new Error('execution replacement is not ready on both replicas yet');
        return readyPods;
      },
      300_000,
    );

    await waitFor(
      'interrupted WebSocket action replay',
      async () => {
        const resumed = openWebSocketAction(baseUrl, {
          resume: { runId: accepted.runId, lastSequence: accepted.sequence },
          revisionKey,
        });
        try {
          const terminal = await waitForPromise(
            'interrupted WebSocket action replay attempt',
            resumed.terminal,
            30_000,
          );
          if (terminal.type !== 'action.interrupted') {
            throw new Error(
              `Expected an interrupted WebSocket action after owner loss, received ${JSON.stringify(terminal)}`,
            );
          }
          if (resumed.getHighestSequence() <= accepted.sequence) {
            throw new Error('WebSocket action resume did not replay a terminal event after owner loss');
          }
          return terminal;
        } finally {
          resumed.close();
        }
      },
      120_000,
      1_000,
    );
  }

  async replaceWorkload(baseUrl, component) {
    const selector = `app.kubernetes.io/instance=${this.config.release},app.kubernetes.io/component=${component}`;
    const podResult = await this.kubectl(['get', 'pods', '-n', this.config.namespace, '-l', selector, '-o', 'json'], {
      capture: true,
    });
    const originalPods = JSON.parse(podResult.stdout).items ?? [];
    const originalUids = new Set(originalPods.map((pod) => pod.metadata?.uid));
    const pod = originalPods.find(isReadyPod);
    const podName = pod?.metadata?.name;
    const podUid = pod?.metadata?.uid;
    if (typeof podName !== 'string' || typeof podUid !== 'string')
      throw new Error(`No ${component} pod was available for replacement`);

    await this.kubectl(['delete', 'pod', '-n', this.config.namespace, podName, '--wait=false']);
    const target =
      component === 'backend'
        ? `statefulset/${this.config.release}-backend`
        : `deployment/${this.config.release}-${component}`;
    await this.kubectl(['rollout', 'status', target, '-n', this.config.namespace, '--timeout=300s']);
    const replacement = await waitFor(
      `${component} replacement pod`,
      async () => {
        const result = await this.kubectl(['get', 'pods', '-n', this.config.namespace, '-l', selector, '-o', 'json'], {
          capture: true,
        });
        const replacement = JSON.parse(result.stdout).items?.find(
          (item) => typeof item.metadata?.uid === 'string' && !originalUids.has(item.metadata.uid) && isReadyPod(item),
        );
        if (!replacement) throw new Error(`a ready replacement for ${podName} is not available yet`);
        return replacement;
      },
      300_000,
    );
    // This checks control-plane routing only. The workflow probe below must
    // separately prove execution on the new pod, not an existing sibling.
    await this.waitForReady(baseUrl, `${component} replacement control-plane recovery`);
    const replacementName = replacement.metadata?.name;
    if (typeof replacementName !== 'string') throw new Error(`Replacement ${component} pod has no name`);
    return replacementName;
  }

  async requestReplacementWorkflow(podName) {
    // A ClusterIP may keep choosing a healthy sibling, especially with pooled
    // upstream connections. Prove the replacement itself independently of that
    // routing policy; the public proxy path is checked separately below.
    const result = await this.kubectl(
      [
        'exec',
        '-n',
        this.config.namespace,
        `pod/${podName}`,
        '-c',
        'api',
        '--request-timeout=10s',
        '--pod-running-timeout=10s',
        '--',
        'node',
        '--input-type=module',
        '-e',
        [
          'const response = await fetch(`http://127.0.0.1:${process.env.PORT}/workflows/managed-release-workflow`, {',
          'method: "POST", signal: AbortSignal.timeout(5000),',
          'headers: { "content-type": "application/json", authorization: `Bearer ${process.env.RIVET_KEY}` },',
          'body: JSON.stringify({ input: "recovered" })',
          '});',
          'if (!response.ok) throw new Error(`Replacement workflow returned HTTP ${response.status}`);',
          'console.log(JSON.stringify(await response.json()));',
        ].join('\n'),
      ],
      { capture: true },
    );
    return JSON.parse(result.stdout);
  }

  async verifyAfterReplacement(baseUrl, state) {
    await this.replaceWorkload(baseUrl, 'backend');
    const savedValue = await requestJson(
      baseUrl,
      `/api/app-settings/environment-variables/${encodeURIComponent(state.environmentVariableId)}/value`,
    );
    if (savedValue.value !== 'managed-persistence') throw new Error('App Settings did not survive backend replacement');
    const replacementExecutionPod = await this.replaceWorkload(baseUrl, 'execution');
    await waitFor(
      'execution through the replacement pod',
      async () => {
        const runtimeResult = await this.requestReplacementWorkflow(replacementExecutionPod);
        const value = getReleaseGateWorkflowValue(runtimeResult);
        if (value.hostname !== replacementExecutionPod) {
          throw new Error(`Workflow request did not reach replacement execution pod ${replacementExecutionPod}`);
        }
        if (value.environmentValue !== 'managed-persistence') {
          throw new Error(
            `Replacement execution pod did not receive the persisted App Settings environment value: ${JSON.stringify(runtimeResult)}`,
          );
        }
        return runtimeResult;
      },
      90_000,
    );
    await waitFor(
      'public workflow recovery after execution replacement',
      async () => {
        const result = await this.requestWorkflow(baseUrl, '/workflows/managed-release-workflow', {
          method: 'POST',
          body: JSON.stringify({ input: 'recovered' }),
          timeoutMs: 5_000,
        });
        const value = getReleaseGateWorkflowValue(result);
        if (!value.hostname || typeof value.hostname !== 'string' || value.environmentValue !== 'managed-persistence')
          throw new Error('Public workflow did not retain its execution identity and persisted environment');
      },
      90_000,
    );
    // Pod readiness and one successful workflow request do not certify every
    // Service connection during endpoint turnover. This GET is safe to retry;
    // action submissions must retain their separate execution/identity checks.
    await waitFor(
      'published web-app recovery after execution replacement',
      async () => {
        const app = await fetch(`${baseUrl}/apps/release-gate-web-app`, {
          signal: AbortSignal.timeout(5_000),
        });
        if (!app.ok) {
          await app.body?.cancel();
          throw new Error(`Web app did not survive execution replacement: ${app.status}`);
        }
        const html = await app.text();
        if (!html.includes('Managed release gate app')) throw new Error('Replacement web app returned unexpected HTML');
        if (extractWebAppRevisionKey(html) !== state.publishedRevision)
          throw new Error('Replacement web app did not retain its published revision');
      },
      90_000,
    );
  }

  async disruptionChecks() {
    await this.kubectl(['rollout', 'restart', `deployment/${this.config.release}-proxy`, '-n', this.config.namespace]);
    await this.kubectl([
      'rollout',
      'status',
      `deployment/${this.config.release}-proxy`,
      '-n',
      this.config.namespace,
      '--timeout=300s',
    ]);
    const baseUrl = await this.openProxy();
    await this.requestWorkflow(baseUrl, '/workflows/managed-release-workflow', {
      method: 'POST',
      body: JSON.stringify({ input: 'after-proxy-rollout' }),
    });
    const executionPodsResult = await this.kubectl(
      [
        'get',
        'pods',
        '-n',
        this.config.namespace,
        '-l',
        `app.kubernetes.io/instance=${this.config.release},app.kubernetes.io/component=execution`,
        '-o',
        'json',
      ],
      { capture: true },
    );
    const executionPods =
      JSON.parse(executionPodsResult.stdout).items?.filter(
        (pod) => typeof pod.spec?.nodeName === 'string' && isReadyPod(pod),
      ) ?? [];
    const executionPodsByNode = new Map();
    for (const pod of executionPods) {
      const nodeName = pod.spec.nodeName;
      executionPodsByNode.set(nodeName, [...(executionPodsByNode.get(nodeName) ?? []), pod]);
    }
    const node = [...executionPodsByNode.entries()].find(([, pods]) => pods.length === 1)?.[0];
    if (executionPods.length < 2 || executionPodsByNode.size < 2 || !node) {
      throw new Error('Execution replicas must be ready on separate nodes before node-drain coverage');
    }
    try {
      await this.kubectl(['drain', node, '--ignore-daemonsets', '--delete-emptydir-data', '--force', '--timeout=180s']);
      await this.kubectl([
        'rollout',
        'status',
        `deployment/${this.config.release}-execution`,
        '-n',
        this.config.namespace,
        '--timeout=300s',
      ]);
      // A Service port-forward is bound to one selected Pod, which may have
      // shared the drained node. Reconnect the disposable test transport;
      // workflow recovery and response assertions remain required below.
      const recoveredBaseUrl = await this.openProxy();
      await waitFor(
        'workflow recovery after execution node drain',
        () =>
          this.requestWorkflow(recoveredBaseUrl, '/workflows/managed-release-workflow', {
            method: 'POST',
            body: JSON.stringify({ input: 'after-node-drain' }),
          }),
        90_000,
        1_000,
      );
    } finally {
      await this.kubectl(['uncordon', node], { allowFailure: true });
    }
  }

  async close() {
    await this.stopPortForward();
    if (!this.config.keepNamespace) await this.deleteOwnedNamespace();
  }
}

export { run as runManagedGateCommand };

async function main() {
  const config = buildManagedReleaseGateConfig({ rootDir, mode });
  const gate = new ManagedReleaseGate(
    config,
    resolveKubectlBin(process.env),
    resolveHelmBinOrThrow(rootDir, {
      env: process.env,
      launcherName: runnerName,
    }),
  );
  await fs.mkdir(config.artifactsDir, { recursive: true });
  await gate.artifact(
    'config.json',
    `${JSON.stringify({ mode: config.mode, context: config.context, namespace: config.namespace, release: config.release, images: Object.fromEntries(Object.entries(config.images).map(([key, image]) => [key, imageReference(image)])), previousApiImage: config.previousApiImage ? imageReference(config.previousApiImage) : null, managedWorkflowSchema: config.managedWorkflowSchema }, null, 2)}\n`,
  );
  let completed = false;
  try {
    await gate.assertContext();
    await gate.createNamespace();
    await gate.createRegistrySecret();
    await gate.installDependencies();
    await gate.installChart();
    await gate.verifyPreviousApiSchemaCompatibility();
    const baseUrl = await gate.openProxy();
    await requestJson(baseUrl, '/api/config');
    const persistedState = await gate.exercisePersistence(baseUrl);
    await gate.verifyManagedPublicationConflict(baseUrl, persistedState.relativePath);
    await gate.verifyManagedWebAppAccessRevocation(baseUrl, persistedState);
    await gate.verifyAfterReplacement(baseUrl, persistedState);
    if (config.mode === 'release') {
      await gate.verifyWebSocketOwnerInterruption(baseUrl, persistedState.publishedRevision);
      await gate.disruptionChecks();
      const rotatedBaseUrl = await gate.rotateAppSettingsKey(persistedState);
      await gate.verifyManagedDependencyRecovery(rotatedBaseUrl, persistedState);
    }
    await gate.capture('success');
    completed = true;
    console.log(`[${runnerName}] ${config.mode} gate passed`);
  } catch (error) {
    try {
      await gate.capture('failure');
    } catch (captureError) {
      console.error(`[${runnerName}] artifact capture failed:`, captureError);
    }
    throw error;
  } finally {
    try {
      await gate.close();
    } catch (cleanupError) {
      console.error(`[${runnerName}] cleanup failed:`, cleanupError);
      if (completed) throw cleanupError;
    }
  }
}

// Importing the runner for behavioral tests must never create or delete a cluster namespace.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
