import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runWithAppSettingsSnapshot, type VersionedSettingsRepository } from '../app-settings/settings-repository.js';
import { nodeExecutorProxySettingsRepository } from '../node-executor-proxy-settings.js';
import { withMemoryAppSettings } from './helpers/memory-app-settings.js';
import type { InMemoryAppSettingsBackend } from './helpers/memory-settings-backend.js';
import { seedDeploymentStorageSettings } from './helpers/seed-deployment-storage.js';
import { apiRoutingEnvKeys, putSettings, startServer, trustedProxyHeaders } from './helpers/api-routing.js';
import { withScopedEnv } from './helpers/runtime-library-harness.js';
import { getExpectedExecutorAuthToken } from '../auth.js';
import {
  deploymentStorageSettingsRepository,
  readDeploymentStorageSettings,
  writeDeploymentStorageSettings,
} from '../deployment-storage-settings.js';
import {
  environmentVariableSettingsRepository,
  getEnvironmentVariableSettingsPath,
  readEnvironmentVariableSettings,
  readExecutionEnvironmentVariables,
} from '../environment-variable-settings.js';
import {
  readExecutorUrlOverrideSettings,
  writeExecutorUrlOverrideSettings,
} from '../executor-url-override-settings.js';
import {
  publicRouteSettingsRepository,
  readPublicRouteSettings,
  readWebAppRouteSettings,
  writePublicRouteSettings,
} from '../public-route-settings.js';
import { createPublishedExecutionAdmission } from '../published-execution-admission.js';
import {
  bindPublishedExecutionSettings,
  getHostedPublishedExecutionCapacity,
  publishedExecutionSettingsRepository,
  readPublishedExecutionSettings,
  writePublishedExecutionSettings,
} from '../published-execution-settings.js';
import {
  readNodeExecutorProxySettings,
  readRunRecordingsSettings,
  writeNodeExecutorProxySettings,
  writeRunRecordingsSettings,
} from '../routes/app-settings.js';
import { runRecordingsSettingsRepository, getWorkflowRecordingConfig } from '../routes/workflows/recordings-config.js';
import { getManagedWorkflowStorageConfig, getWorkflowStorageBackendMode } from '../routes/workflows/storage-config.js';
import {
  runtimeLimitSettingsRepository,
  readRuntimeLimitSettings,
  writeRuntimeLimitSettings,
} from '../runtime-limit-settings.js';
import { getCommandTimeout, getMaxOutputBytes } from '../security.js';
import {
  trustedClientSettingsRepository,
  readTrustedClientSettings,
  writeTrustedClientSettings,
} from '../trusted-client-settings.js';
import {
  webAppAuthSettingsRepository,
  readWebAppAuthSettings,
  readWebAppAuthSettingsSync,
  writeWebAppAuthSettings,
} from '../web-app-auth-settings.js';
import { getWebAppAuthMode, resolveWebAppOAuthAccess } from '../web-app-oauth.js';
import {
  readWorkflowEndpointAuthSettings,
  writeWorkflowEndpointAuthSettings,
} from '../workflow-endpoint-auth-settings.js';

const relevantEnvKeys = [
  'RIVET_DEPLOYMENT_PUBLISHED_EXECUTION_DEFAULTS',
  'RIVET_INSTALLATION_ID',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'no_proxy',
  'RIVET_APP_DATA_ROOT',
  'RIVET_RECORDINGS_MAX_PENDING_WRITES',
  'RIVET_RECORDINGS_MAX_RUNS_PER_ENDPOINT',
  'RIVET_RECORDINGS_RETENTION_DAYS',
  'RIVET_STORAGE_MODE',
  'RIVET_STORAGE_BACKEND',
  'RIVET_DATABASE_URL',
  'RIVET_WORKFLOWS_STORAGE_BACKEND',
  'RIVET_WORKFLOWS_DATABASE_CONNECTION_STRING',
  'RIVET_WORKFLOWS_STORAGE_URL',
  'RIVET_WORKFLOWS_STORAGE_ACCESS_KEY_ID',
  ...apiRoutingEnvKeys,
  'RIVET_WEB_APPS_AUTH_MODE',
  'OAUTH_AUTHORIZE_URL',
  'OAUTH_TOKEN_URL',
  'OAUTH_USER_URL',
  'OAUTH_CLIENT_ID',
  'OAUTH_CLIENT_SECRET',
  'OAUTH_CALLBACK_URL',
  'OAUTH_SCOPES',
  'OAUTH_EMAIL_CLAIM',
  'OAUTH_SESSION_SECRET',
  'OAUTH_SESSION_TTL_SECONDS',
  'OAUTH_CLIENT_AUTH_METHOD',
  'OAUTH_DEBUG_LOG_PROFILE',
  'RIVET_PROXY_READ_TIMEOUT',
  'RIVET_COMMAND_TIMEOUT',
  'RIVET_MAX_OUTPUT',
  'RIVET_DOCKER_WAIT_TIMEOUT',
  'RIVET_EXECUTOR_WS_URL',
  'RIVET_REMOTE_DEBUGGER_DEFAULT_WS',
  'RIVET_REQUIRE_WORKFLOW_KEY',
  'RIVET_UI_TOKEN_FREE_HOSTS',
  'RIVET_KEY',
  'RIVET_DEPLOYMENT_TOPOLOGY',
  'OPENAI_API_KEY',
  'UI_MANAGED_ENVIRONMENT_VARIABLE_TEST',
] as const;

// Simulate a second writer using the same revision check as a managed settings save.
async function replaceSettingsRow<T>(
  backend: InMemoryAppSettingsBackend,
  repository: VersionedSettingsRepository<T>,
  value: unknown,
) {
  const { key, currentVersion } = repository.descriptor;
  const row = await backend.read(key);
  assert.ok(row, key);
  const saved = await backend.write({
    key,
    expectedRevision: row.revision,
    schemaVersion: currentVersion,
    // Invalid persisted shapes deliberately enter through the storage boundary.
    value: value as Record<string, unknown>,
  });
  assert.ok(saved, `Concurrent change to ${key}`);
}

async function withAppSettingsEnv(run: (backend: InMemoryAppSettingsBackend) => Promise<void>) {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rivet-app-settings-'));
  try {
    await withScopedEnv(
      relevantEnvKeys,
      { RIVET_APP_DATA_ROOT: path.join(tempRoot, 'app-data'), RIVET_KEY: 'app-settings-test-key' },
      () => withMemoryAppSettings(run),
    );
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

async function withSettingsApi(run: (baseUrl: string, backend: InMemoryAppSettingsBackend) => Promise<void>) {
  await withAppSettingsEnv(async (backend) => {
    const server = await startServer();
    try {
      await run(server.baseUrl, backend);
    } finally {
      await server.close();
    }
  });
}

async function saveAndReadSettings(baseUrl: string, resource: string, draft: Record<string, unknown>) {
  const saved = await putSettings(baseUrl, resource, draft);
  const response = await fetch(`${baseUrl}/api/app-settings/${resource}`, {
    headers: trustedProxyHeaders(),
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(response.status, 200, resource);
  assert.deepEqual(await response.json(), saved, resource);
  return saved;
}

void test('execution-only workers honor declared capacity even when admission is disabled', () => {
  const disabled = { mode: 'disabled' as const, maxActiveRuns: 4 };
  const declared = {
    RIVET_DEPLOYMENT_PUBLISHED_EXECUTION_DEFAULTS: JSON.stringify({ mode: 'disabled', maxActiveRunsPerPod: 4 }),
  };
  assert.equal(getHostedPublishedExecutionCapacity('execution', disabled, declared), 4);
  assert.equal(
    getHostedPublishedExecutionCapacity('execution', disabled, { RIVET_PUBLISHED_EXECUTION_MAX_ACTIVE_RUNS: '4' }),
    4,
  );
  assert.equal(
    getHostedPublishedExecutionCapacity('execution', disabled, {}),
    null,
    'No fabricated published capacity.',
  );
  assert.equal(
    getHostedPublishedExecutionCapacity('combined', disabled, declared),
    null,
    'Disabled combined development keeps its shared control pool.',
  );
  for (const mode of ['enforce', 'observe'] as const)
    assert.equal(getHostedPublishedExecutionCapacity('execution', { mode, maxActiveRuns: 32 }, {}), 32);
});

test('execution policy API requires auth and a current revision, persists overrides and resets to deployment default', async () => {
  await withAppSettingsEnv(async () => {
    process.env.RIVET_INSTALLATION_ID = 'fixture:MixedCase';
    process.env.RIVET_DEPLOYMENT_PUBLISHED_EXECUTION_DEFAULTS = JSON.stringify({
      mode: 'enforce',
      maxActiveRunsPerPod: 32,
    });
    const server = await startServer();
    try {
      const url = `${server.baseUrl}/api/app-settings/published-execution`;
      const get = () => fetch(url, { headers: trustedProxyHeaders() });
      const put = (value: unknown, revision?: string) =>
        fetch(url, {
          method: 'PUT',
          headers: {
            ...trustedProxyHeaders(),
            'content-type': 'application/json',
            ...(revision ? { 'if-match': revision } : {}),
          },
          body: JSON.stringify({ maxActiveRunsPerPod: value }),
        });
      assert.equal((await fetch(url)).status, 403);
      const initial = await get();
      assert.equal((await initial.json()).effectiveMaxActiveRunsPerPod, 32);
      assert.equal((await put(48)).status, 428);
      for (const invalid of [0, -1, 1.5, 10001, '32', true]) {
        const response = await put(invalid, initial.headers.get('etag')!);
        assert.equal(response.status, 400);
        assert.equal(
          (await response.json()).error,
          'Concurrent runs per execution replica must be an integer from 1 to 10000.',
        );
      }
      const saved = await put(48, initial.headers.get('etag')!);
      assert.equal(saved.status, 200);
      assert.equal((await saved.json()).effectiveMaxActiveRunsPerPod, 48);
      assert.equal((await put(16, initial.headers.get('etag')!)).status, 409);
      publishedExecutionSettingsRepository.invalidate();
      assert.equal((await readPublishedExecutionSettings()).effectiveMaxActiveRunsPerPod, 48);
      process.env.RIVET_INSTALLATION_ID = 'fixture:mixedcase';
      assert.equal((await readPublishedExecutionSettings()).effectiveMaxActiveRunsPerPod, 32);
      process.env.RIVET_INSTALLATION_ID = 'fixture:MixedCase';
      assert.equal((await readPublishedExecutionSettings()).effectiveMaxActiveRunsPerPod, 48);
      const latest = await get();
      const reset = await put(null, latest.headers.get('etag')!);
      assert.equal(reset.status, 200);
      assert.equal((await reset.json()).source, 'deployment');
    } finally {
      await server.close();
    }
  });
});

test('saved live policies update in-place outside a running request snapshot and stay installation-specific', async () => {
  await withAppSettingsEnv(async () => {
    process.env.RIVET_INSTALLATION_ID = 'rivet/rivet';
    process.env.RIVET_DEPLOYMENT_PUBLISHED_EXECUTION_DEFAULTS = JSON.stringify({
      mode: 'enforce',
      maxActiveRunsPerPod: 32,
    });
    await publishedExecutionSettingsRepository.initialize();
    const admission = createPublishedExecutionAdmission({ mode: 'enforce', maxActiveRuns: 32, retryAfterSeconds: 1 });
    assert.throws(
      () =>
        bindPublishedExecutionSettings(admission, {
          RIVET_DEPLOYMENT_PUBLISHED_EXECUTION_DEFAULTS: process.env.RIVET_DEPLOYMENT_PUBLISHED_EXECUTION_DEFAULTS,
        }),
      /installation identity/,
    );
    const binding = bindPublishedExecutionSettings(admission);
    let resume!: () => void;
    try {
      const paused = runWithAppSettingsSnapshot(async () => {
        await new Promise<void>((resolve) => {
          resume = resolve;
        });
        assert.equal(publishedExecutionSettingsRepository.readSync().value.maxActiveRunsPerPod, 1);
        assert.equal(admission.getSnapshot().maxActiveRuns, 1);
      });
      await writePublishedExecutionSettings(
        { maxActiveRunsPerPod: 1 },
        publishedExecutionSettingsRepository.readSync().revision,
      );
      resume();
      await paused;
      const permit = admission.acquire('web-app-action');
      assert.equal(permit.kind, 'accepted');
      assert.equal(admission.acquire('workflow-endpoint').kind, 'capacity-exceeded');
      assert.equal(binding.snapshot()?.source, 'app-settings');
      process.env.RIVET_INSTALLATION_ID = 'rivet-staging-persistent/rivet-qualification';
      process.env.RIVET_DEPLOYMENT_PUBLISHED_EXECUTION_DEFAULTS = JSON.stringify({
        mode: 'enforce',
        maxActiveRunsPerPod: 4,
      });
      assert.equal((await readPublishedExecutionSettings()).effectiveMaxActiveRunsPerPod, 4);
      if (permit.kind === 'accepted') permit.permit.release();
    } finally {
      resume?.();
      binding.dispose();
      publishedExecutionSettingsRepository.invalidate();
    }
  });
});

function trustedExecutorHeaders(): Record<string, string> {
  return {
    ...trustedProxyHeaders(),
    'x-rivet-executor-auth': getExpectedExecutorAuthToken(),
  };
}

function setNodeExecutorProxySettingsReloaderForTest(reloader: (() => Promise<unknown> | unknown) | undefined) {
  (
    globalThis as typeof globalThis & {
      __rivetReloadNodeExecutorProxySettings?: () => Promise<unknown> | unknown;
    }
  ).__rivetReloadNodeExecutorProxySettings = reloader;
}

test('Node executor proxy settings ignore environment values until saved', async () => {
  await withAppSettingsEnv(async () => {
    process.env.HTTP_PROXY = 'http://env-proxy.local:3128';
    process.env.HTTPS_PROXY = 'http://env-secure-proxy.local:3128';
    process.env.NO_PROXY = 'localhost,executor';

    const defaultSettings = await readNodeExecutorProxySettings();
    assert.equal(defaultSettings.source, 'app-settings');
    assert.equal(defaultSettings.httpProxy, '');
    assert.equal(defaultSettings.httpsProxy, '');
    assert.equal(defaultSettings.noProxy, '');

    const savedSettings = await writeNodeExecutorProxySettings({
      httpProxy: 'http://saved-proxy.local:3128',
      httpsProxy: '',
      noProxy: 'localhost,api,executor',
    });
    assert.equal(savedSettings.source, 'app-settings');

    const nextSettings = await readNodeExecutorProxySettings();
    assert.equal(nextSettings.source, 'app-settings');
    assert.equal(nextSettings.httpProxy, 'http://saved-proxy.local:3128');
    assert.equal(nextSettings.httpsProxy, '');
    assert.equal(nextSettings.noProxy, 'localhost,api,executor');
  });
});

test('Node executor proxy settings API saves and returns persisted values', async () => {
  await withAppSettingsEnv(async () => {
    let reloadCalls = 0;
    setNodeExecutorProxySettingsReloaderForTest(() => {
      reloadCalls += 1;
    });

    let server: Awaited<ReturnType<typeof startServer>> | undefined;
    try {
      server = await startServer();
      const url = server.baseUrl + '/api/app-settings/node-executor-proxy';
      const anonymous = await fetch(url);
      assert.equal(anonymous.status, 403);
      assert.deepEqual(await anonymous.json(), { error: 'Forbidden' });
      const saved = await saveAndReadSettings(server.baseUrl, 'node-executor-proxy', {
        httpProxy: ' http://172.17.0.1:3128 ',
        httpsProxy: 'http://172.17.0.1:3128',
        noProxy: 'localhost,127.0.0.1,::1,api,web,executor,proxy,172.17.0.1',
      });
      assert.equal(saved.httpProxy, 'http://172.17.0.1:3128');
      assert.equal(saved.httpsProxy, 'http://172.17.0.1:3128');
      assert.equal(saved.noProxy, 'localhost,127.0.0.1,::1,api,web,executor,proxy,172.17.0.1');
      assert.equal(reloadCalls, 1);
    } finally {
      setNodeExecutorProxySettingsReloaderForTest(undefined);
      await server?.close();
    }
  });
});

test('App settings API supports revisioned partial updates without lost writes', async () => {
  await withSettingsApi(async (baseUrl) => {
    const readResponse = await fetch(`${baseUrl}/api/app-settings/node-executor-proxy`, {
      headers: trustedProxyHeaders(),
    });
    assert.equal(readResponse.status, 200);
    const originalRevision = readResponse.headers.get('etag');
    assert.ok(originalRevision);

    const firstUpdate = await fetch(`${baseUrl}/api/app-settings/node-executor-proxy`, {
      method: 'PATCH',
      headers: {
        ...trustedProxyHeaders(),
        'content-type': 'application/json',
        'if-match': originalRevision,
      },
      body: JSON.stringify({ httpProxy: 'http://first-proxy.local:3128' }),
    });
    assert.equal(firstUpdate.status, 200);
    assert.notEqual(firstUpdate.headers.get('etag'), originalRevision);

    const staleUpdate = await fetch(`${baseUrl}/api/app-settings/node-executor-proxy`, {
      method: 'PATCH',
      headers: {
        ...trustedProxyHeaders(),
        'content-type': 'application/json',
        'if-match': originalRevision,
      },
      body: JSON.stringify({ httpsProxy: 'http://stale-proxy.local:3128' }),
    });
    assert.equal(staleUpdate.status, 409);

    const saved = await readNodeExecutorProxySettings();
    assert.equal(saved.httpProxy, 'http://first-proxy.local:3128');
    assert.equal(saved.httpsProxy, '');
  });
});

test('Executor URL override settings ignore environment values until saved', async () => {
  await withAppSettingsEnv(async () => {
    process.env.RIVET_EXECUTOR_WS_URL = 'wss://env.example.test/ws/executor';
    process.env.RIVET_REMOTE_DEBUGGER_DEFAULT_WS = 'wss://env.example.test/ws/debugger';

    const defaultSettings = await readExecutorUrlOverrideSettings();
    assert.equal(defaultSettings.source, 'app-settings');
    assert.equal(defaultSettings.executorWsUrl, '');
    assert.equal(defaultSettings.remoteDebuggerDefaultWs, '');

    const server = await startServer();
    try {
      const configResponse = await fetch(`${server.baseUrl}/api/config`, {
        headers: {
          ...trustedProxyHeaders(),
          'x-forwarded-host': 'derived.example.test',
          'x-forwarded-proto': 'https',
        },
      });
      assert.equal(configResponse.status, 200);
      const config = (await configResponse.json()) as Record<string, unknown>;
      assert.equal(config.executorWsUrl, 'wss://derived.example.test/ws/executor/internal');
      assert.equal(config.executorWsUrlIsOverride, false);
      assert.equal(config.remoteDebuggerDefaultWs, 'wss://derived.example.test/ws/latest-debugger');
      assert.equal(config.remoteDebuggerDefaultWsIsOverride, false);
    } finally {
      await server.close();
    }

    const savedSettings = await writeExecutorUrlOverrideSettings({
      executorWsUrl: ' wss://saved.example.test/ws/executor ',
      remoteDebuggerDefaultWs: 'wss://saved.example.test/ws/latest-debugger',
    });
    assert.equal(savedSettings.source, 'app-settings');
    assert.equal(savedSettings.executorWsUrl, 'wss://saved.example.test/ws/executor');
    assert.equal(savedSettings.remoteDebuggerDefaultWs, 'wss://saved.example.test/ws/latest-debugger');

    const nextSettings = await readExecutorUrlOverrideSettings();
    assert.equal(nextSettings.executorWsUrl, 'wss://saved.example.test/ws/executor');
    assert.equal(nextSettings.remoteDebuggerDefaultWs, 'wss://saved.example.test/ws/latest-debugger');
  });
});

test('Executor URL override settings API saves and config returns persisted overrides', async () => {
  await withSettingsApi(async (baseUrl) => {
    const saved = await saveAndReadSettings(baseUrl, 'executor-url-overrides', {
      executorWsUrl: 'wss://override.example.test/ws/executor/internal',
      remoteDebuggerDefaultWs: 'wss://override.example.test/ws/latest-debugger',
    });
    assert.equal(saved.executorWsUrl, 'wss://override.example.test/ws/executor/internal');
    assert.equal(saved.remoteDebuggerDefaultWs, 'wss://override.example.test/ws/latest-debugger');

    const configResponse = await fetch(`${baseUrl}/api/config`, {
      headers: {
        ...trustedProxyHeaders(),
        'x-forwarded-host': 'derived.example.test',
        'x-forwarded-proto': 'https',
      },
    });
    assert.equal(configResponse.status, 200);
    const config = (await configResponse.json()) as Record<string, unknown>;
    assert.equal(config.executorWsUrl, 'wss://override.example.test/ws/executor/internal');
    assert.equal(config.executorWsUrlIsOverride, true);
    assert.equal(config.remoteDebuggerDefaultWs, 'wss://override.example.test/ws/latest-debugger');
    assert.equal(config.remoteDebuggerDefaultWsIsOverride, true);
  });
});

test('Workflow endpoint auth settings default to requiring bearer auth and ignore environment values', async () => {
  await withAppSettingsEnv(async () => {
    process.env.RIVET_REQUIRE_WORKFLOW_KEY = 'false';

    const defaultSettings = await readWorkflowEndpointAuthSettings();
    assert.equal(defaultSettings.source, 'app-settings');
    assert.equal(defaultSettings.requireBearerAuth, true);

    const savedSettings = await writeWorkflowEndpointAuthSettings({
      requireBearerAuth: false,
    });
    assert.equal(savedSettings.source, 'app-settings');
    assert.equal(savedSettings.requireBearerAuth, false);

    process.env.RIVET_REQUIRE_WORKFLOW_KEY = 'true';
    const nextSettings = await readWorkflowEndpointAuthSettings();
    assert.equal(nextSettings.requireBearerAuth, false);
  });
});

test('Workflow endpoint auth settings API saves and returns persisted values', async () => {
  await withSettingsApi(async (baseUrl) => {
    const defaultResponse = await fetch(`${baseUrl}/api/app-settings/workflow-endpoint-auth`, {
      headers: trustedProxyHeaders(),
    });
    assert.equal(defaultResponse.status, 200);
    const defaultSettings = (await defaultResponse.json()) as Record<string, unknown>;
    assert.equal(defaultSettings.source, 'app-settings');
    assert.equal(defaultSettings.requireBearerAuth, true);

    const saved = await saveAndReadSettings(baseUrl, 'workflow-endpoint-auth', { requireBearerAuth: false });
    assert.equal(saved.requireBearerAuth, false);
  });
});

for (const [resource, draft, error] of [
  [
    'executor-url-overrides',
    { executorWsUrl: 'https://not-websocket.example.test/ws/executor', remoteDebuggerDefaultWs: '' },
    /must use ws or wss/,
  ],
  ['workflow-endpoint-auth', { requireBearerAuth: 'false' }, /must be true or false/],
] as const) {
  test(`${resource} rejects invalid settings over HTTP`, async () => {
    await withSettingsApi(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/app-settings/${resource}`, {
        method: 'PUT',
        headers: { ...trustedProxyHeaders(), 'content-type': 'application/json' },
        body: JSON.stringify(draft),
        signal: AbortSignal.timeout(5000),
      });
      assert.equal(response.status, 400);
      assert.match((await response.json()).error, error);
    });
  });
}

test('Trusted client settings default empty and ignore environment values', async () => {
  await withAppSettingsEnv(async () => {
    process.env.RIVET_UI_TOKEN_FREE_HOSTS = 'env-trusted.example.test';

    const defaultSettings = await readTrustedClientSettings();
    assert.equal(defaultSettings.source, 'app-settings');
    assert.deepEqual(defaultSettings.trustedClients, []);

    const savedSettings = await writeTrustedClientSettings({
      trustedClients: [' 10.20.0.0/16 ', '10.20.0.0/16', '127.0.0.1'],
    });
    assert.equal(savedSettings.source, 'app-settings');
    assert.deepEqual(savedSettings.trustedClients, ['10.20.0.0/16', '127.0.0.1']);

    process.env.RIVET_UI_TOKEN_FREE_HOSTS = 'ignored.example.test';
    const nextSettings = await readTrustedClientSettings();
    assert.deepEqual(nextSettings.trustedClients, ['10.20.0.0/16', '127.0.0.1']);
  });
});

test('Trusted client settings API saves and returns persisted hosts', async () => {
  await withSettingsApi(async (baseUrl, backend) => {
    const clients = ['10.20.0.0/16', '127.0.0.1', '::1'];
    const savedSettings = await saveAndReadSettings(baseUrl, 'trusted-clients', { trustedClients: clients });
    assert.deepEqual(savedSettings.trustedClients, clients);

    const row = await backend.read(trustedClientSettingsRepository.descriptor.key);
    assert.deepEqual(row?.value.trustedClients, savedSettings.trustedClients);
  });
});

test('Trusted client settings reject unsafe host values', async () => {
  await withAppSettingsEnv(async () => {
    await assert.rejects(
      writeTrustedClientSettings({ trustedClients: ['https://trusted.example.test'] }),
      /IP address or CIDR/,
    );
    await assert.rejects(
      writeTrustedClientSettings({ trustedClients: ['trusted.example.test:8080'] }),
      /IP address or CIDR/,
    );
    await assert.rejects(writeTrustedClientSettings({ trustedClients: ['*.example.test'] }), /IP address or CIDR/);
    await assert.rejects(writeTrustedClientSettings({ trustedClients: 'trusted.example.test' }), /must be a list/);
    await assert.rejects(
      writeTrustedClientSettings({
        trustedClients: Array.from({ length: 101 }, (_, index) => `trusted-${index}.example.test`),
      }),
      /at most 100/,
    );
  });
});

test('managed executor runtime configuration is loopback and service-token restricted', async () => {
  await withAppSettingsEnv(async () => {
    process.env.RIVET_DEPLOYMENT_TOPOLOGY = 'replicated';
    const server = await startServer();
    try {
      const url = `${server.baseUrl}/internal/executor-runtime-config`;
      assert.equal((await fetch(url)).status, 403);
      assert.equal((await fetch(url, { headers: trustedProxyHeaders() })).status, 403);
      const response = await fetch(url, { headers: trustedExecutorHeaders() });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      const body = (await response.json()) as { protocolVersion: number; proxy: { httpProxy: string } };
      assert.equal(body.protocolVersion, 1);
      assert.equal(body.proxy.httpProxy, '');
    } finally {
      await server.close();
    }
  });
});

test('Node executor proxy settings reject unsafe proxy values', async () => {
  await withAppSettingsEnv(async () => {
    await assert.rejects(
      writeNodeExecutorProxySettings({
        httpProxy: 'ftp://proxy.example.com',
        httpsProxy: '',
        noProxy: '',
      }),
      /HTTP_PROXY must use http or https/,
    );
  });
});

test('Node executor proxy settings fail loudly when saved fields have invalid types', async () => {
  await withAppSettingsEnv(async (backend) => {
    await replaceSettingsRow(backend, nodeExecutorProxySettingsRepository, { version: 1, httpProxy: 123 });
    await assert.rejects(readNodeExecutorProxySettings(), /HTTP_PROXY must be a string/);
  });
});

test('Run recordings settings ignore environment values until saved', async () => {
  await withAppSettingsEnv(async () => {
    process.env.RIVET_RECORDINGS_MAX_PENDING_WRITES = '1';
    process.env.RIVET_RECORDINGS_MAX_RUNS_PER_ENDPOINT = '2000';
    process.env.RIVET_RECORDINGS_RETENTION_DAYS = '0';

    const defaultSettings = await readRunRecordingsSettings();
    assert.equal(defaultSettings.source, 'app-settings');
    assert.equal(defaultSettings.maxPendingWrites, 100);
    assert.equal(defaultSettings.maxRunsPerEndpoint, 100);
    assert.equal(defaultSettings.retentionDays, 14);
    assert.equal(getWorkflowRecordingConfig().maxPendingWrites, 100);
    assert.equal(getWorkflowRecordingConfig().maxRunsPerEndpoint, 100);
    assert.equal(getWorkflowRecordingConfig().retentionDays, 14);

    await writeRunRecordingsSettings({
      maxPendingWrites: 42,
      maxRunsPerEndpoint: 2000,
      retentionDays: 0,
    });

    const nextSettings = await readRunRecordingsSettings();
    assert.equal(nextSettings.source, 'app-settings');
    assert.equal(nextSettings.maxPendingWrites, 42);
    assert.equal(nextSettings.maxRunsPerEndpoint, 2000);
    assert.equal(nextSettings.retentionDays, 0);
    assert.equal(getWorkflowRecordingConfig().maxPendingWrites, 42);
    assert.equal(getWorkflowRecordingConfig().maxRunsPerEndpoint, 2000);
    assert.equal(getWorkflowRecordingConfig().retentionDays, 0);
  });
});

test('Run recordings settings API saves and returns persisted values', async () => {
  await withSettingsApi(async (baseUrl) => {
    const saved = await saveAndReadSettings(baseUrl, 'run-recordings', {
      maxPendingWrites: '80',
      maxRunsPerEndpoint: '2000',
      retentionDays: '0',
    });
    assert.equal(saved.maxPendingWrites, 80);
    assert.equal(saved.maxRunsPerEndpoint, 2000);
    assert.equal(saved.retentionDays, 0);
  });
});

test('Run recordings settings reject invalid numbers', async () => {
  await withAppSettingsEnv(async () => {
    await assert.rejects(
      writeRunRecordingsSettings({
        maxPendingWrites: -1,
        maxRunsPerEndpoint: 100,
        retentionDays: 0,
      }),
      /Queued recording writes must be a non-negative whole number/,
    );
  });
});

test('Run recordings runtime settings fail loudly when the stored settings row is invalid', async () => {
  await withAppSettingsEnv(async (backend) => {
    await replaceSettingsRow(backend, runRecordingsSettingsRepository, { version: 999 });

    await assert.rejects(readRunRecordingsSettings(), /newer than supported/);
    assert.throws(() => getWorkflowRecordingConfig(), /newer than supported/);

    await replaceSettingsRow(backend, runRecordingsSettingsRepository, {
      version: 1,
      maxPendingWrites: 'not-a-number',
    });
    await assert.rejects(readRunRecordingsSettings(), /Queued recording writes/);
    assert.throws(() => getWorkflowRecordingConfig(), /Queued recording writes/);
  });
});

test('Runtime limit settings ignore environment values until saved', async () => {
  await withAppSettingsEnv(async () => {
    process.env.RIVET_PROXY_READ_TIMEOUT = '1s';
    process.env.RIVET_COMMAND_TIMEOUT = '1000';
    process.env.RIVET_MAX_OUTPUT = '1024';
    process.env.RIVET_DOCKER_WAIT_TIMEOUT = '3';

    const defaultSettings = await readRuntimeLimitSettings();
    assert.equal(defaultSettings.source, 'app-settings');
    assert.equal(defaultSettings.commandTimeoutSeconds, 30);
    assert.equal(defaultSettings.maxOutputBytes, 10 * 1024 * 1024);
    assert.equal(defaultSettings.proxyReadTimeoutSeconds, 180);
    assert.equal(defaultSettings.webAppActionRequestLimitBytes, 100 * 1024 * 1024);
    assert.equal(defaultSettings.dockerWaitTimeoutSeconds, 1200);
    assert.equal(getCommandTimeout(), 30_000);
    assert.equal(getMaxOutputBytes(), 10 * 1024 * 1024);

    await writeRuntimeLimitSettings({
      commandTimeoutSeconds: 45,
      maxOutputBytes: 12 * 1024 * 1024,
      proxyReadTimeoutSeconds: 240,
      webAppActionRequestLimitBytes: 200 * 1024 * 1024,
      dockerWaitTimeoutSeconds: 1500,
    });

    const nextSettings = await readRuntimeLimitSettings();
    assert.equal(nextSettings.source, 'app-settings');
    assert.equal(nextSettings.commandTimeoutSeconds, 45);
    assert.equal(nextSettings.maxOutputBytes, 12 * 1024 * 1024);
    assert.equal(nextSettings.proxyReadTimeoutSeconds, 240);
    assert.equal(nextSettings.webAppActionRequestLimitBytes, 200 * 1024 * 1024);
    assert.equal(nextSettings.dockerWaitTimeoutSeconds, 1500);
    assert.equal(getCommandTimeout(), 45_000);
    assert.equal(getMaxOutputBytes(), 12 * 1024 * 1024);
  });
});

test('Runtime limit settings API saves and returns persisted values', async () => {
  await withSettingsApi(async (baseUrl) => {
    const saved = await saveAndReadSettings(baseUrl, 'runtime-limits', {
      commandTimeoutSeconds: '60',
      maxOutputBytes: String(20 * 1024 * 1024),
      proxyReadTimeoutSeconds: '300',
      webAppActionRequestLimitBytes: String(150 * 1024 * 1024),
      dockerWaitTimeoutSeconds: '1800',
    });
    assert.equal(saved.commandTimeoutSeconds, 60);
    assert.equal(saved.maxOutputBytes, 20 * 1024 * 1024);
    assert.equal(saved.proxyReadTimeoutSeconds, 300);
    assert.equal(saved.webAppActionRequestLimitBytes, 150 * 1024 * 1024);
    assert.equal(saved.dockerWaitTimeoutSeconds, 1800);

    const partial = await putSettings(baseUrl, 'runtime-limits', { proxyReadTimeoutSeconds: '360' });
    assert.equal(partial.commandTimeoutSeconds, saved.commandTimeoutSeconds);
    assert.equal(partial.maxOutputBytes, saved.maxOutputBytes);
    assert.equal(partial.proxyReadTimeoutSeconds, 360);
    assert.equal(partial.webAppActionRequestLimitBytes, saved.webAppActionRequestLimitBytes);
    assert.equal(partial.dockerWaitTimeoutSeconds, saved.dockerWaitTimeoutSeconds);
  });
});

test('Runtime limit settings reject invalid values and fail loudly when stored settings row is invalid', async () => {
  await withAppSettingsEnv(async (backend) => {
    await assert.rejects(
      writeRuntimeLimitSettings({
        commandTimeoutSeconds: 0,
      }),
      /Command timeout must be a positive whole number/,
    );

    await assert.rejects(
      writeRuntimeLimitSettings({
        commandTimeoutSeconds: true,
      }),
      /Command timeout must be a positive whole number/,
    );

    await assert.rejects(
      writeRuntimeLimitSettings({
        webAppActionRequestLimitBytes: 1,
      }),
      /Web app button data limit must be at least 1 MiB/,
    );

    await replaceSettingsRow(backend, runtimeLimitSettingsRepository, { version: 999 });

    await assert.rejects(readRuntimeLimitSettings(), /newer than supported/);
    assert.throws(() => getCommandTimeout(), /newer than supported/);

    await replaceSettingsRow(backend, runtimeLimitSettingsRepository, {
      version: 1,
      proxyReadTimeoutSeconds: 'not-a-number',
    });
    await assert.rejects(readRuntimeLimitSettings(), /Proxy read timeout/);

    await replaceSettingsRow(backend, runtimeLimitSettingsRepository, { version: 1, proxyReadTimeoutSeconds: null });
    await assert.rejects(readRuntimeLimitSettings(), /Proxy read timeout/);

    await replaceSettingsRow(backend, runtimeLimitSettingsRepository, []);
    await assert.rejects(readRuntimeLimitSettings(), /Runtime limit settings must be an object/);
  });
});

test('Deployment storage settings ignore retired storage aliases after they are saved', async () => {
  await withAppSettingsEnv(async () => {
    await seedDeploymentStorageSettings({
      storageMode: 'managed',
      databaseMode: 'managed',
      databaseSslMode: 'verify-full',
      databaseConnectionString: 'postgresql://saved-user:saved-pass@example-db:5432/rivet',
      storageUrl: 'https://saved-bucket.sfo3.digitaloceanspaces.com',
      storageAccessKeyId: 'saved-key-id',
      storageAccessKey: 'saved-secret',
    });

    process.env.RIVET_STORAGE_MODE = 'filesystem';
    process.env.RIVET_WORKFLOWS_DATABASE_CONNECTION_STRING = 'postgresql://ignored@legacy.example.test/rivet';
    process.env.RIVET_WORKFLOWS_STORAGE_URL = 'https://legacy-bucket.lon1.digitaloceanspaces.com';
    process.env.RIVET_WORKFLOWS_STORAGE_ACCESS_KEY_ID = 'legacy-key';
    process.env.RIVET_STORAGE_BACKEND = 'filesystem';
    process.env.RIVET_DATABASE_URL = 'postgresql://legacy-user:legacy-pass@example-db:5432/legacy';
    process.env.RIVET_WORKFLOWS_STORAGE_BACKEND = 'filesystem';

    assert.equal(getWorkflowStorageBackendMode(), 'managed');
    const config = getManagedWorkflowStorageConfig();
    assert.equal(config.databaseUrl, 'postgresql://saved-user:saved-pass@example-db:5432/rivet');
    assert.equal(config.databaseSslMode, 'verify-full');
    assert.equal(config.objectStorageBucket, 'saved-bucket');
    assert.equal(config.objectStorageAccessKeyId, 'saved-key-id');
  });
});

test('Deployment storage settings API updates existing managed config and hides secrets', async () => {
  await withAppSettingsEnv(async () => {
    await seedDeploymentStorageSettings({
      storageMode: 'managed',
      databaseMode: 'managed',
      databaseConnectionString: 'postgresql://db-user:db-pass@example-db:5432/rivet',
      storageUrl: 'https://saved-bucket.sfo3.digitaloceanspaces.com',
      storageAccessKeyId: 'saved-key-id',
      storageAccessKey: 'saved-secret',
    });
    const server = await startServer();
    try {
      const saved = await putSettings(server.baseUrl, 'deployment-storage', {
        storageMode: 'managed',
        artifactsHostPath: '../artifacts',
        databaseMode: 'managed',
        databaseSslMode: 'verify-full',
        databaseConnectionString: 'postgresql://db-user:db-pass@example-db:5432/rivet',
        storageUrl: 'https://saved-bucket.sfo3.digitaloceanspaces.com',
        storageAccessKeyId: 'saved-key-id',
        storageAccessKey: 'saved-secret',
      });
      assert.equal(saved.storageMode, 'managed');
      assert.match(String(saved.storageModeChangeBlockedReason), /verified operator migration/);
      assert.equal(saved.databaseConnectionStringConfigured, true);
      assert.equal(saved.storageAccessKeyConfigured, true);
      assert.equal(saved.databaseConnectionString, undefined);
      assert.equal(saved.storageAccessKey, undefined);

      const config = getManagedWorkflowStorageConfig();
      assert.equal(config.databaseMode, 'managed');
      assert.equal(config.databaseSslMode, 'verify-full');
      assert.equal(config.objectStorageBucket, 'saved-bucket');
      assert.equal(config.objectStorageRegion, 'sfo3');
      assert.equal(config.objectStorageAccessKeyId, 'saved-key-id');
      assert.equal(config.objectStorageSecretAccessKey, 'saved-secret');

      const rotated = await putSettings(server.baseUrl, 'deployment-storage', {
        storageMode: 'managed',
        artifactsHostPath: '../artifacts',
        databaseMode: 'managed',
        databaseSslMode: 'require',
        databaseConnectionString: '',
        storageUrl: 'https://saved-bucket.sfo3.digitaloceanspaces.com',
        storageAccessKeyId: 'saved-key-id-2',
        storageAccessKey: '',
      });
      assert.equal(rotated.databaseConnectionStringConfigured, true);
      assert.equal(rotated.storageAccessKeyConfigured, true);
      assert.equal(getManagedWorkflowStorageConfig().objectStorageAccessKeyId, 'saved-key-id-2');
      assert.equal(getManagedWorkflowStorageConfig().objectStorageSecretAccessKey, 'saved-secret');
      const beforeSwitch = await readDeploymentStorageSettings();
      const switchResponse = await fetch(`${server.baseUrl}/api/app-settings/deployment-storage`, {
        method: 'PUT',
        headers: { ...trustedProxyHeaders(), 'content-type': 'application/json' },
        body: JSON.stringify({ storageMode: 'filesystem', storageModeChangeBlockedReason: null }),
      });
      assert.equal(switchResponse.status, 400);
      assert.match(await switchResponse.text(), /verified operator migration/);
      assert.deepEqual(await readDeploymentStorageSettings(), beforeSwitch);
    } finally {
      await server.close();
    }
  });
});

test('Deployment storage settings preserve managed SSL mode on partial saves', async () => {
  await withAppSettingsEnv(async () => {
    await seedDeploymentStorageSettings({
      storageMode: 'managed',
      artifactsHostPath: '../artifacts',
      databaseMode: 'managed',
      databaseSslMode: 'verify-full',
      databaseConnectionString: 'postgresql://db-user:db-pass@example-db:5432/rivet',
      storageUrl: 'https://saved-bucket.sfo3.digitaloceanspaces.com',
      storageAccessKeyId: 'saved-key-id',
      storageAccessKey: 'saved-secret',
    });

    await writeDeploymentStorageSettings({
      storageMode: 'managed',
      storageUrl: 'https://saved-bucket.sfo3.digitaloceanspaces.com',
      storageAccessKeyId: 'saved-key-id-2',
      storageAccessKey: '',
    });

    const settings = await readDeploymentStorageSettings();
    assert.equal(settings.databaseMode, 'managed');
    assert.equal(settings.databaseSslMode, 'verify-full');
    assert.equal(getManagedWorkflowStorageConfig().databaseSslMode, 'verify-full');
  });
});

test('Deployment storage settings preserve secrets and reject an unverified managed-to-local switch', async () => {
  await withAppSettingsEnv(async () => {
    await seedDeploymentStorageSettings({
      storageMode: 'managed',
      artifactsHostPath: '../artifacts',
      databaseMode: 'managed',
      databaseSslMode: 'verify-full',
      databaseConnectionString: 'postgresql://saved-user:saved-pass@example-db:5432/rivet',
      storageUrl: 'https://saved-bucket.sfo3.digitaloceanspaces.com',
      storageAccessKeyId: 'saved-key-id',
      storageAccessKey: 'saved-secret',
    });

    const before = await readDeploymentStorageSettings();
    await assert.rejects(
      writeDeploymentStorageSettings({
        storageMode: 'filesystem',
        artifactsHostPath: '../artifacts',
        databaseMode: 'managed',
        databaseConnectionString: '',
        storageUrl: 'https://saved-bucket.sfo3.digitaloceanspaces.com',
        storageAccessKeyId: 'saved-key-id',
        storageAccessKey: '',
      }),
      /verified operator migration/,
    );
    assert.deepEqual(await readDeploymentStorageSettings(), before);

    await writeDeploymentStorageSettings({
      storageMode: 'managed',
      artifactsHostPath: '../artifacts',
      databaseMode: 'managed',
      databaseConnectionString: '',
      storageUrl: 'https://saved-bucket.sfo3.digitaloceanspaces.com',
      storageAccessKeyId: 'saved-key-id',
      storageAccessKey: '',
    });

    const settings = await readDeploymentStorageSettings();
    assert.equal(settings.storageMode, 'managed');
    assert.equal(settings.databaseConnectionStringConfigured, true);
    assert.equal(settings.storageAccessKeyConfigured, true);
  });
});

test('Deployment storage settings fail loudly when the stored settings row is invalid', async () => {
  await withAppSettingsEnv(async (backend) => {
    await replaceSettingsRow(backend, deploymentStorageSettingsRepository, { version: 999 });

    await assert.rejects(readDeploymentStorageSettings(), /newer than supported/);
    assert.throws(() => getWorkflowStorageBackendMode(), /newer than supported/);
  });
});

test('public routes retain initialized and saved paths when deployment defaults change', async () => {
  await withAppSettingsEnv(async () => {
    process.env.RIVET_PUBLISHED_WORKFLOWS_BASE_PATH = '/env-workflows';
    process.env.RIVET_LATEST_WORKFLOWS_BASE_PATH = '/env-workflows-latest';
    process.env.RIVET_PUBLISHED_APPS_BASE_PATH = '/env-apps';
    process.env.RIVET_LATEST_APPS_BASE_PATH = '/env-apps-latest';
    const defaults = await readPublicRouteSettings();
    assert.equal(defaults.source, 'app-settings');
    assert.equal(defaults.publishedWorkflowsBasePath, '/workflows');
    assert.equal(defaults.latestWorkflowsBasePath, '/workflows-latest');
    assert.equal(defaults.publishedAppsBasePath, '/apps');
    assert.equal(defaults.latestAppsBasePath, '/apps-latest');

    const saved = await writePublicRouteSettings({
      publishedWorkflowsBasePath: 'public-workflows',
      latestWorkflowsBasePath: '/draft-workflows/',
      publishedAppsBasePath: 'public-tools',
      latestAppsBasePath: '/draft-tools/',
    });
    assert.equal(saved.source, 'app-settings');
    assert.equal(saved.publishedWorkflowsBasePath, '/public-workflows');
    assert.equal(saved.latestWorkflowsBasePath, '/draft-workflows');
    assert.equal(saved.publishedAppsBasePath, '/public-tools');
    assert.equal(saved.latestAppsBasePath, '/draft-tools');

    process.env.RIVET_PUBLISHED_WORKFLOWS_BASE_PATH = '/ignored-workflows';
    process.env.RIVET_LATEST_WORKFLOWS_BASE_PATH = '/ignored-latest-workflows';
    process.env.RIVET_PUBLISHED_APPS_BASE_PATH = '/ignored-apps';
    process.env.RIVET_LATEST_APPS_BASE_PATH = '/ignored-latest-apps';
    assert.deepEqual(await readPublicRouteSettings(), saved);
  });
});

test('legacy web-app route updates preserve both custom workflow paths', async () => {
  await withSettingsApi(async (baseUrl) => {
    await putSettings(baseUrl, 'public-routes', {
      publishedWorkflowsBasePath: 'public-runs',
      latestWorkflowsBasePath: 'draft-runs',
    });
    const apps = await putSettings(baseUrl, 'web-app-routes', {
      publishedAppsBasePath: 'tools',
      latestAppsBasePath: 'tools-latest',
    });
    assert.equal(apps.publishedAppsBasePath, '/tools');
    assert.equal(apps.latestAppsBasePath, '/tools-latest');
    assert.deepEqual(await readWebAppRouteSettings(), apps);
    assert.deepEqual(await readPublicRouteSettings(), {
      ...apps,
      publishedWorkflowsBasePath: '/public-runs',
      latestWorkflowsBasePath: '/draft-runs',
    });
  });
});

test('public routes reject reserved, nested and conflicting slugs without changing the stored paths', async () => {
  await withAppSettingsEnv(async () => {
    const original = await readPublicRouteSettings();
    for (const [field, slug, error] of [
      ['publishedWorkflowsBasePath', 'api', /reserved "api" route/],
      ['latestWorkflowsBasePath', 'ui-auth', /reserved "ui-auth" route/],
      ['publishedAppsBasePath', 'assets', /reserved "assets" route/],
      ['publishedAppsBasePath', 'nested/apps', /single URL path segment/],
      ['publishedAppsBasePath', 'workflows', /must be different/],
      ['latestAppsBasePath', '/apps/', /must be different/],
    ] as const) {
      await assert.rejects(writePublicRouteSettings({ [field]: slug }), error, `${field}=${slug}`);
    }
    assert.deepEqual(await readPublicRouteSettings(), original);
  });
});

test('public routes reject a newer stored settings version', async () => {
  await withAppSettingsEnv(async (backend) => {
    await replaceSettingsRow(backend, publicRouteSettingsRepository, { version: 999 });
    await assert.rejects(readPublicRouteSettings(), /newer than supported/);
  });
});

test('Web app auth settings ignore environment values until saved', async () => {
  await withAppSettingsEnv(async () => {
    process.env.RIVET_WEB_APPS_AUTH_MODE = 'oauth';
    process.env.OAUTH_AUTHORIZE_URL = 'https://env.example.test/authorize';
    process.env.OAUTH_TOKEN_URL = 'https://env.example.test/token';
    process.env.OAUTH_USER_URL = 'https://env.example.test/profile';
    process.env.OAUTH_CLIENT_ID = 'env-client';
    process.env.OAUTH_CLIENT_SECRET = 'env-secret';

    const defaultSettings = await readWebAppAuthSettings();
    assert.equal(defaultSettings.source, 'app-settings');
    assert.equal(defaultSettings.mode, 'ui-gate');
    assert.equal(defaultSettings.authorizeUrl, '');
    assert.equal(defaultSettings.clientSecretConfigured, false);
    assert.equal(getWebAppAuthMode(), 'ui-gate');

    const unsupported = await writeWebAppAuthSettings({ mode: 'surprise' });
    assert.equal(unsupported.mode, 'ui-gate');

    await writeWebAppAuthSettings({
      mode: 'none',
    });

    const nextSettings = await readWebAppAuthSettings();
    assert.equal(nextSettings.source, 'app-settings');
    assert.equal(nextSettings.mode, 'none');
    assert.equal(getWebAppAuthMode(), 'none');
  });
});

test('Web app auth settings fail closed when the stored settings row is invalid', async () => {
  await withAppSettingsEnv(async (backend) => {
    await replaceSettingsRow(backend, webAppAuthSettingsRepository, { version: 999 });
    await assert.rejects(readWebAppAuthSettings(), /newer than supported/);
    assert.throws(() => getWebAppAuthMode(), /newer than supported/);

    await replaceSettingsRow(backend, webAppAuthSettingsRepository, { version: 1, mode: 'surprise' });
    assert.equal((await readWebAppAuthSettings()).mode, 'oauth');
    assert.equal(getWebAppAuthMode(), 'oauth');
    assert.equal(resolveWebAppOAuthAccess('published', null, ['*@*']), null);

    const valid = {
      version: 1,
      mode: 'oauth',
      provider: 'external',
      authorizeUrl: 'https://oauth.example.test/authorize',
      tokenUrl: 'https://oauth.example.test/token',
      userUrl: 'https://oauth.example.test/profile',
      clientId: 'client-id',
      clientSecret: 'client-secret',
    };
    for (const row of [
      { ...valid, mode: 'surprise' },
      { ...valid, provider: 'unknown' },
      { version: 1, mode: 'oauth' },
    ]) {
      await replaceSettingsRow(backend, webAppAuthSettingsRepository, row);
      await webAppAuthSettingsRepository.refresh();
      assert.equal(resolveWebAppOAuthAccess('published', null, ['*@*']), null);
    }
    await replaceSettingsRow(backend, webAppAuthSettingsRepository, valid);
    await webAppAuthSettingsRepository.refresh();
    assert.equal(resolveWebAppOAuthAccess('published', null, ['*@*']), 'public');
  });
});

test('Web app auth settings API saves and hides secrets', async () => {
  await withSettingsApi(async (baseUrl) => {
    const saveResponse = await fetch(`${baseUrl}/api/app-settings/web-app-auth`, {
      method: 'PUT',
      headers: {
        ...trustedProxyHeaders(),
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        mode: 'oauth',
        provider: 'external',
        authorizeUrl: 'https://oauth.example.test/authorize',
        tokenUrl: 'https://oauth.example.test/token',
        userUrl: 'https://oauth.example.test/profile',
        clientId: 'client-id',
        clientSecret: 'client-secret',
        callbackUrl: 'https://rivet.example.test/apps/auth/callback',
        scopes: 'email',
        emailClaim: 'data.email',
        sessionSecret: 'session-secret',
        sessionTtlSeconds: '7200',
        clientAuthMethod: 'basic',
        debugLogProfile: true,
        serverUiAdminEmails: ['Admin@Example.test', 'editor@example.test', 'admin@example.test'],
      }),
    });

    assert.equal(saveResponse.status, 200);
    const saved = (await saveResponse.json()) as Record<string, unknown>;
    assert.equal(saved.source, 'app-settings');
    assert.equal(saved.mode, 'oauth');
    assert.equal(saved.clientSecretConfigured, true);
    assert.equal(saved.sessionSecretConfigured, true);
    assert.equal(saved.clientSecret, undefined);
    assert.equal(saved.sessionSecret, undefined);
    assert.equal(saved.emailClaim, 'data.email');
    assert.equal(saved.clientAuthMethod, 'basic');
    assert.deepEqual(saved.serverUiAdminEmails, ['admin@example.test', 'editor@example.test']);
    const savedRevision = saveResponse.headers.get('etag');
    assert.ok(savedRevision);

    const rotateResponse = await fetch(`${baseUrl}/api/app-settings/web-app-auth`, {
      method: 'PATCH',
      headers: {
        ...trustedProxyHeaders(),
        'content-type': 'application/json',
        'if-match': savedRevision,
      },
      body: JSON.stringify({
        clientSecret: '',
        scopes: 'profile email',
        sessionSecret: '',
        clientAuthMethod: 'body',
        debugLogProfile: false,
        serverUiAdminEmails: ['editor@example.test'],
      }),
    });

    assert.equal(rotateResponse.status, 200);
    const rotated = (await rotateResponse.json()) as Record<string, unknown>;
    assert.equal(rotated.clientSecretConfigured, true);
    assert.equal(rotated.sessionSecretConfigured, true);
    assert.equal(rotated.scopes, 'profile email');
    assert.equal(rotated.clientAuthMethod, 'body');
    assert.deepEqual(rotated.serverUiAdminEmails, ['editor@example.test']);

    const runtime = readWebAppAuthSettingsSync();
    assert.equal(runtime.mode, 'oauth');
    assert.equal(runtime.authorizeUrl, 'https://oauth.example.test/authorize');
    assert.equal(runtime.clientSecret, 'client-secret');
    assert.equal(runtime.sessionSecret, 'session-secret');
    assert.equal(runtime.sessionTtlSeconds, 7200);
  });
});

test('Web app auth settings keep the default session TTL for nonnumeric values', async () => {
  await withAppSettingsEnv(async () => {
    const settings = await writeWebAppAuthSettings({
      sessionTtlSeconds: true,
    });

    assert.equal(settings.sessionTtlSeconds, 24 * 60 * 60);
  });
});

test('Web app auth settings reject incomplete OAuth config', async () => {
  await withAppSettingsEnv(async () => {
    await assert.rejects(
      writeWebAppAuthSettings({
        mode: 'oauth',
        provider: 'external',
        authorizeUrl: 'https://oauth.example.test/authorize',
        tokenUrl: 'https://oauth.example.test/token',
      }),
      /Profile URL is required when OAuth web-app auth is enabled/,
    );
  });
});

test('Web app auth settings reject incomplete server UI OAuth preparation', async () => {
  await withAppSettingsEnv(async () => {
    await assert.rejects(
      writeWebAppAuthSettings({
        mode: 'ui-gate',
        provider: 'external',
        authorizeUrl: 'https://oauth.example.test/authorize',
        serverUiAdminEmails: ['admin@example.test'],
      }),
      /Token URL is required when server UI admin emails are configured/,
    );

    await assert.rejects(
      writeWebAppAuthSettings({
        mode: 'ui-gate',
        provider: 'dummy',
        serverUiAdminEmails: ['not-an-email'],
      }),
      /Server UI admin emails must contain valid email addresses/,
    );
  });
});

test('UI-managed environment variables override runtime values while list and browser execution stay secret-safe', async () => {
  await withAppSettingsEnv(async (backend) => {
    process.env.OPENAI_API_KEY = 'physical-openai-key';
    process.env.UI_MANAGED_ENVIRONMENT_VARIABLE_TEST = 'physical-value';
    const server = await startServer();

    try {
      const initialResponse = await fetch(`${server.baseUrl}/api/app-settings/environment-variables`, {
        headers: trustedProxyHeaders(),
      });
      assert.equal(initialResponse.status, 200);
      assert.deepEqual(((await initialResponse.json()) as { variables: unknown[] }).variables, []);

      const saveResponse = await fetch(`${server.baseUrl}/api/app-settings/environment-variables`, {
        method: 'PATCH',
        headers: {
          ...trustedProxyHeaders(),
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          variables: [
            {
              name: 'OPENAI_API_KEY',
              value: 'ui-openai-key',
              browserAccess: false,
            },
            {
              name: 'UI_MANAGED_ENVIRONMENT_VARIABLE_TEST',
              value: 'ui-value',
              browserAccess: true,
            },
          ],
        }),
      });
      assert.equal(saveResponse.status, 200);
      const savedText = await saveResponse.text();
      assert.doesNotMatch(savedText, /ui-openai-key|ui-value/);
      const saved = JSON.parse(savedText) as {
        variables: Array<{ id: string; name: string; browserAccess: boolean }>;
      };
      assert.equal(saved.variables.length, 2);
      assert.equal(saved.variables[0]?.name, 'OPENAI_API_KEY');
      assert.equal(saved.variables[0]?.browserAccess, false);

      const unauthenticatedRevealResponse = await fetch(
        `${server.baseUrl}/api/app-settings/environment-variables/${saved.variables[0]!.id}/value`,
      );
      assert.equal(unauthenticatedRevealResponse.status, 403);

      const revealedOpenAiResponse = await fetch(
        `${server.baseUrl}/api/app-settings/environment-variables/${saved.variables[0]!.id}/value`,
        { headers: trustedProxyHeaders() },
      );
      assert.equal(revealedOpenAiResponse.status, 200);
      assert.match(revealedOpenAiResponse.headers.get('cache-control') ?? '', /no-store/);
      assert.deepEqual(await revealedOpenAiResponse.json(), {
        id: saved.variables[0]!.id,
        value: 'ui-openai-key',
      });

      const missingRevealResponse = await fetch(
        `${server.baseUrl}/api/app-settings/environment-variables/missing-environment-variable/value`,
        { headers: trustedProxyHeaders() },
      );
      assert.equal(missingRevealResponse.status, 404);

      assert.equal((await readExecutionEnvironmentVariables()).OPENAI_API_KEY, 'ui-openai-key');
      assert.equal((await readExecutionEnvironmentVariables()).UI_MANAGED_ENVIRONMENT_VARIABLE_TEST, 'ui-value');
      assert.equal((await readEnvironmentVariableSettings()).variables[0]?.overridesPhysicalEnvironment, true);
      assert.equal(fs.existsSync(getEnvironmentVariableSettingsPath()), false);

      const browserOpenAiResponse = await fetch(`${server.baseUrl}/api/config/env/OPENAI_API_KEY`, {
        headers: trustedProxyHeaders(),
      });
      assert.deepEqual(await browserOpenAiResponse.json(), { value: '' });
      const browserManagedResponse = await fetch(
        `${server.baseUrl}/api/config/env/UI_MANAGED_ENVIRONMENT_VARIABLE_TEST`,
        {
          headers: trustedProxyHeaders(),
        },
      );
      assert.deepEqual(await browserManagedResponse.json(), {
        value: 'ui-value',
      });

      // Simulate another database writer. The browser
      // route must not wait for its background settings poll.
      const row = await backend.read(environmentVariableSettingsRepository.descriptor.key);
      assert.ok(row);
      const storedSettings = row.value as {
        variables: Array<{ name: string; value: string }>;
      };
      const storedManagedEntry = storedSettings.variables.find(
        (entry) => entry.name === 'UI_MANAGED_ENVIRONMENT_VARIABLE_TEST',
      );
      assert.ok(storedManagedEntry);
      storedManagedEntry.value = 'ui-value-from-another-replica';
      await replaceSettingsRow(backend, environmentVariableSettingsRepository, storedSettings);

      const refreshedBrowserManagedResponse = await fetch(
        `${server.baseUrl}/api/config/env/UI_MANAGED_ENVIRONMENT_VARIABLE_TEST`,
        { headers: trustedProxyHeaders() },
      );
      assert.deepEqual(await refreshedBrowserManagedResponse.json(), {
        value: 'ui-value-from-another-replica',
      });

      const revealedManagedResponse = await fetch(
        `${server.baseUrl}/api/app-settings/environment-variables/${saved.variables[1]!.id}/value`,
        { headers: trustedProxyHeaders() },
      );
      assert.deepEqual(await revealedManagedResponse.json(), {
        id: saved.variables[1]!.id,
        value: 'ui-value-from-another-replica',
      });

      const browserExecutionResponse = await fetch(`${server.baseUrl}/api/workflows/execution-environment`, {
        headers: trustedProxyHeaders(),
      });
      assert.equal(browserExecutionResponse.status, 403);
      const executorResponse = await fetch(`${server.baseUrl}/api/workflows/execution-environment`, {
        headers: trustedExecutorHeaders(),
      });
      assert.equal(executorResponse.status, 200);
      assert.deepEqual(await executorResponse.json(), {
        environment: {
          OPENAI_API_KEY: 'ui-openai-key',
          UI_MANAGED_ENVIRONMENT_VARIABLE_TEST: 'ui-value-from-another-replica',
        },
      });

      const protectedBrowserResponse = await fetch(`${server.baseUrl}/api/app-settings/environment-variables`, {
        method: 'PATCH',
        headers: {
          ...trustedProxyHeaders(),
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          variables: [
            {
              name: 'RIVET_KEY',
              value: 'must-not-leak',
              browserAccess: true,
            },
          ],
        }),
      });
      assert.equal(protectedBrowserResponse.status, 400);
    } finally {
      await server.close();
    }
  });
});
