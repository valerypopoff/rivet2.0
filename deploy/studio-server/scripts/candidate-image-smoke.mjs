import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { rootStructuralMutation } from './lib/structural-fixture-admission.mjs';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  containerServerConfig,
  createManagedCompose,
  serializeManagedCompose,
} from './lib/container-server-config.mjs';
import { startContainerInstallation } from './lib/container-server-lifecycle.mjs';
import {
  assertStudioServerReleaseManifest,
  assertReleaseManifestMatchesCurrentSource,
} from './lib/studio-server-release-manifest.mjs';
import { runRuntimeProbe } from '../images/lib/run-runtime-probe.mjs';
import { pullImageWithRetry } from './lib/docker-image-pull.mjs';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const fixturePath = path.join(
  rootDir,
  'deploy',
  'studio-server',
  'scripts',
  'fixtures',
  'managed-release-gate.rivet-project',
);
const imageNamespace = process.env.IMAGE_NAMESPACE?.trim();
const sourceTag = process.env.SOURCE_TAG?.trim();

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: rootDir,
      env: options.env ?? process.env,
      shell: false,
      stdio: options.stdio ?? 'inherit',
      windowsHide: true,
    });
    let output = '';
    child.stdout?.on('data', (chunk) => {
      output += String(chunk);
      if (options.tee) process.stdout.write(chunk);
    });
    child.stderr?.on('data', (chunk) => {
      output += String(chunk);
      if (options.tee) process.stderr.write(chunk);
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0 || options.allowFailure) {
        resolve({ code: code ?? 1, output });
      } else {
        reject(new Error(`${command} ${args.join(' ')} failed with code ${code ?? 'unknown'}.\n${output}`.trim()));
      }
    });
  });
}

async function getAvailablePort() {
  return await new Promise((resolve, reject) => {
    const server = http.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

async function request(baseUrl, route, options = {}) {
  const response = await fetch(`${baseUrl}${route}`, {
    ...options,
    signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
  });
  if (!response.ok) {
    throw new Error(`${options.method ?? 'GET'} ${route} returned ${response.status}: ${await response.text()}`);
  }
  return response;
}

async function openExecutorSocket(baseUrl, cookie) {
  const url = new URL('/ws/executor/internal', baseUrl);
  await new Promise((resolve, reject) => {
    const request = http.request({
      hostname: url.hostname,
      port: url.port,
      path: url.pathname,
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Key': Buffer.alloc(16, 1).toString('base64'),
        'Sec-WebSocket-Version': '13',
        Cookie: cookie,
      },
    });
    const timeout = setTimeout(
      () => request.destroy(new Error('Executor WebSocket did not open within 15 seconds.')),
      15_000,
    );
    request.once('upgrade', (response, socket) => {
      clearTimeout(timeout);
      socket.destroy();
      if (response.statusCode !== 101) {
        reject(new Error(`Executor WebSocket upgrade returned ${response.statusCode}.`));
        return;
      }
      resolve();
    });
    request.once('response', (response) => {
      clearTimeout(timeout);
      response.resume();
      reject(new Error(`Executor WebSocket upgrade returned HTTP ${response.statusCode}.`));
    });
    request.once('error', (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    request.end();
  });
}

export function createCandidateWorkflowRequestBody() {
  return JSON.stringify('candidate-ok');
}

export function extractCandidateWorkflowValue(result) {
  return result?.value?.type === 'any' ? result.value.value : result;
}

async function assertDirectApiMetrics(composeArgs, env) {
  const probeScript = [
    '(async () => {',
    "  const response = await fetch('http://127.0.0.1:8080/metrics');",
    '  const body = await response.text();',
    '  if (!response.ok || !body.includes(\'rivet_metrics_enabled{profile="control"} 1\')) {',
    '    throw new Error(`Unexpected direct API metrics response ${response.status}: ${body}`);',
    '  }',
    '})().catch((error) => {',
    '  console.error(error.stack ?? error.message);',
    '  process.exit(1);',
    '});',
  ].join('\n');

  await run('docker', [...composeArgs, 'exec', '-T', 'backend', 'node', '-e', probeScript], { env });
}

export function createCandidateSmokeCompose({ projectName, port, key, images }) {
  const config = containerServerConfig(
    {
      RIVET_STAGING_COMPOSE_PROJECT: projectName,
      RIVET_PORT: String(port),
      RIVET_KEY: key,
      RIVET_LOCAL_POSTGRES_PASSWORD: key,
      RIVET_LOCAL_S3_ACCESS_KEY_ID: 'candidate-smoke',
      RIVET_LOCAL_S3_SECRET_ACCESS_KEY: key,
    },
    'staging',
    'local-storage',
    rootDir,
  );
  const model = createManagedCompose(config, images);
  for (const service of ['backend', 'execution']) model.services[service].environment.RIVET_METRICS_ENABLED = 'true';
  return { config, model };
}

export function selectCandidateSmokeImages(value, imageNamespace, sourceSha) {
  const manifest = assertStudioServerReleaseManifest(value);
  if (sourceSha) assertReleaseManifestMatchesCurrentSource(manifest, sourceSha, { requirePromoted: false });
  const selectedImages = Object.fromEntries(
    ['api', 'web', 'proxy'].map((service) => {
      const image = manifest.images[service];
      if (image.repository !== `${imageNamespace}/${service}`)
        throw new Error('Candidate image namespace does not match its manifest.');
      return [service, `${image.repository}@${image.digest}`];
    }),
  );
  return selectedImages;
}

async function main() {
  const manifestPath = process.env.STUDIO_SERVER_CANDIDATE_MANIFEST;
  if (!imageNamespace || !sourceTag || !manifestPath) {
    throw new Error('IMAGE_NAMESPACE, SOURCE_TAG and STUDIO_SERVER_CANDIDATE_MANIFEST are required.');
  }
  const selectedImages = selectCandidateSmokeImages(
    JSON.parse(await fs.readFile(manifestPath, 'utf8')),
    imageNamespace,
    process.env.GITHUB_SHA,
  );

  for (const service of ['api', 'web', 'proxy'])
    await pullImageWithRetry(selectedImages[service], (image) =>
      run('docker', ['pull', image], { stdio: ['ignore', 'pipe', 'pipe'], tee: true }),
    );
  runRuntimeProbe(
    selectedImages.api,
    [
      {
        source: path.join(rootDir, 'deploy/studio-server/images/lib/check-autoscaler-startup.mjs'),
        target: '/check-autoscaler-startup.mjs',
      },
    ],
    ['/check-autoscaler-startup.mjs'],
  );
  runRuntimeProbe(
    selectedImages.api,
    [
      {
        source: path.join(rootDir, 'deploy/studio-server/images/api/fixtures/container-init-probe.mjs'),
        target: '/container-init-probe.mjs',
      },
    ],
    ['/container-init-probe.mjs'],
    { init: true },
  );
  runRuntimeProbe(
    selectedImages.api,
    [
      {
        source: path.join(rootDir, 'deploy/studio-server/images/api/fixtures/execution-owner-probe.mjs'),
        target: '/execution-owner-probe.mjs',
      },
    ],
    ['/execution-owner-probe.mjs'],
    { init: true },
  );
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-candidate-smoke-'));
  const projectName = `rivet-image-smoke-${process.env.GITHUB_RUN_ID ?? process.pid}`
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '-');
  const port = await getAvailablePort();
  const key = randomBytes(32).toString('hex');
  const { config, model } = createCandidateSmokeCompose({
    projectName,
    port,
    key,
    images: selectedImages,
  });
  const fixtureOverride = path.join(tempRoot, 'managed-fixture.json');
  await fs.writeFile(fixtureOverride, serializeManagedCompose(model), { mode: 0o600 });
  const composeArgs = ['compose', '-p', projectName, '-f', fixtureOverride];

  const env = {
    ...process.env,
    RIVET_API_IMAGE: `${imageNamespace}/api:${sourceTag}`,
    RIVET_PROXY_IMAGE: `${imageNamespace}/proxy:${sourceTag}`,
    RIVET_WEB_IMAGE: `${imageNamespace}/web:${sourceTag}`,
    RIVET_PORT: String(port),
    RIVET_KEY: key,
    RIVET_SERVER_UI_AUTH_MODE: 'key',
    RIVET_REQUIRE_UI_GATE_KEY: 'true',
    RIVET_METRICS_ENABLED: 'true',
    RIVET_DOCKER_WAIT_TIMEOUT: '420',
  };
  const baseUrl = `http://127.0.0.1:${port}`;
  let operationFailure;

  try {
    for (const service of ['postgres', 'minio'])
      await pullImageWithRetry(model.services[service].image, (image) =>
        run('docker', ['pull', image], { stdio: ['ignore', 'pipe', 'pipe'], tee: true }),
      );
    await startContainerInstallation(config, (args) => run('docker', [...composeArgs, ...args], { env }));

    const unauthenticated = await fetch(`${baseUrl}/api/config`, {
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    });
    const unauthenticatedBody = await unauthenticated.text();
    if (!unauthenticatedBody.includes('Enter Access Key')) {
      throw new Error(`Unauthenticated API request did not return the access gate (status ${unauthenticated.status}).`);
    }

    const login = await fetch(`${baseUrl}/__rivet_auth`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ key, return_to: '/' }),
      signal: AbortSignal.timeout(10_000),
    });
    if (login.status !== 303) {
      throw new Error(`UI key login returned ${login.status} instead of 303.`);
    }
    const cookie = login.headers.get('set-cookie')?.split(';', 1)[0];
    if (!cookie?.startsWith('rivet_ui_token=')) {
      throw new Error('UI key login did not issue the Rivet session cookie.');
    }

    await request(baseUrl, '/', { headers: { Cookie: cookie } });
    await request(baseUrl, '/api/config', { headers: { Cookie: cookie } });
    await openExecutorSocket(baseUrl, cookie);
    await assertDirectApiMetrics(composeArgs, env);
    const fixtureContents = await fs.readFile(fixturePath, 'utf8');
    const upload = await request(baseUrl, '/api/workflows/projects/upload', {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-Rivet-Namespace-Intent': '1' },
      body: JSON.stringify({
        folderRelativePath: '',
        mutation: rootStructuralMutation(),
        fileName: 'candidate-smoke.rivet-project',
        contents: fixtureContents,
      }),
    });
    const uploaded = await upload.json();
    const relativePath = uploaded.project?.relativePath;
    if (typeof relativePath !== 'string') {
      throw new Error('Candidate smoke project upload did not return a relativePath.');
    }

    const publicationSnapshotResponse = await request(
      baseUrl,
      `/api/workflows/projects/web-apps?relativePath=${encodeURIComponent(relativePath)}`,
      { headers: { Cookie: cookie } },
    );
    const publicationSnapshot = await publicationSnapshotResponse.json();
    const { projectId, draftRevisionId, publicationVersion, project } = publicationSnapshot;
    if (
      !projectId ||
      !draftRevisionId ||
      !publicationVersion ||
      project?.projectMetadataId !== projectId ||
      project.revisionId !== draftRevisionId ||
      project.settings?.publicationVersion !== publicationVersion
    ) {
      throw new Error('Candidate smoke did not receive a coherent publication snapshot.');
    }

    await request(baseUrl, '/api/workflows/projects/publish', {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        relativePath,
        settings: { endpointName: 'candidate-smoke' },
        preconditions: {
          expectedProjectId: projectId,
          expectedDraftRevisionId: draftRevisionId,
          expectedPublicationVersion: publicationVersion,
        },
      }),
    });
    const execution = await request(baseUrl, '/workflows/candidate-smoke', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: createCandidateWorkflowRequestBody(),
      timeoutMs: 60_000,
    });
    const executionBody = await execution.json();
    const executionValue = extractCandidateWorkflowValue(executionBody);
    if (executionValue?.environmentValue !== 'candidate-ok') {
      throw new Error(`Candidate workflow returned an unexpected result: ${JSON.stringify(executionBody)}`);
    }
    console.log(
      '[candidate-image-smoke] Candidate images passed authentication, routing, direct API metrics, executor, and workflow execution checks.',
    );
  } catch (error) {
    operationFailure = error;
    console.error(
      `[candidate-image-smoke] Failure before cleanup: ${error instanceof Error ? error.stack ?? error.message : String(error)}`,
    );
    await run('docker', [...composeArgs, 'ps', '-a'], { env, allowFailure: true });
    await run('docker', [...composeArgs, 'logs', '--no-color', '--tail', '300'], { env, allowFailure: true });
    throw error;
  } finally {
    try {
      await run('docker', [...composeArgs, 'down', '--timeout', '5', '--volumes', '--remove-orphans'], { env });
    } catch (cleanupError) {
      throw operationFailure
        ? new AggregateError([operationFailure, cleanupError], 'Candidate smoke and owned cleanup failed.')
        : cleanupError;
    }
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.stack ?? error.message : String(error));
    process.exit(1);
  });
}
