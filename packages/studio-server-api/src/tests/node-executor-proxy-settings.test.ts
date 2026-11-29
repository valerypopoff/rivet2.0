import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const bootstrapProxySettings = (await import(
  new URL('../../../studio-server-bootstrap/node-executor-proxy-settings.mjs', import.meta.url).href
)) as {
  NODE_EXECUTOR_PROXY_SETTINGS_RELATIVE_PATH: string;
  applyNodeExecutorProxySettingsToEnv(settings: unknown): void;
  applyManagedNodeExecutorProxySettings(settings: unknown): Promise<void>;
  getNodeExecutorProxySettingsPath(): string;
  loadAndApplyNodeExecutorProxySettings(options?: {
    quiet?: boolean;
    configureDispatcher?: boolean;
    clearBeforeLoad?: boolean;
    clearWhenMissing?: boolean;
  }): Promise<boolean>;
  normalizeNodeExecutorProxySettings(settings: unknown): {
    httpProxy: string;
    httpsProxy: string;
    noProxy: string;
  };
};

const relevantEnvKeys = [
  'HOME',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'all_proxy',
  'no_proxy',
  'RIVET_APP_DATA_ROOT',
  'RIVET_NODE_EXECUTOR_PROXY_SETTINGS_PATH',
  'RIVET_NODE_EXECUTOR_PROXY_BYPASS_HOSTS',
] as const;

async function withProxySettingsEnv(run: (tempRoot: string) => Promise<void> | void) {
  const previous = new Map<string, string | undefined>();
  for (const key of relevantEnvKeys) {
    previous.set(key, process.env[key]);
    delete process.env[key];
  }

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rivet-node-executor-proxy-'));
  process.env.HOME = tempRoot;

  try {
    await run(tempRoot);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
    for (const key of relevantEnvKeys) {
      const value = previous.get(key);
      if (value == null) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}

test('Node executor proxy bootstrap applies saved values to upper and lower env names', async () => {
  await withProxySettingsEnv(async () => {
    process.env.ALL_PROXY = 'http://all-proxy.local:3128';
    process.env.all_proxy = 'http://all-proxy.local:3128';

    bootstrapProxySettings.applyNodeExecutorProxySettingsToEnv({
      httpProxy: 'http://proxy.local:3128',
      httpsProxy: 'http://secure-proxy.local:3128',
      noProxy: 'localhost,api,executor',
    });

    assert.equal(process.env.HTTP_PROXY, 'http://proxy.local:3128');
    assert.equal(process.env.http_proxy, 'http://proxy.local:3128');
    assert.equal(process.env.HTTPS_PROXY, 'http://secure-proxy.local:3128');
    assert.equal(process.env.https_proxy, 'http://secure-proxy.local:3128');
    assert.equal(process.env.NO_PROXY, 'localhost,api,executor');
    assert.equal(process.env.no_proxy, 'localhost,api,executor');
    assert.equal(process.env.ALL_PROXY, undefined);
    assert.equal(process.env.all_proxy, undefined);

    bootstrapProxySettings.applyNodeExecutorProxySettingsToEnv({
      httpProxy: '',
      httpsProxy: '',
      noProxy: '',
    });

    assert.equal(process.env.HTTP_PROXY, undefined);
    assert.equal(process.env.http_proxy, undefined);
    assert.equal(process.env.HTTPS_PROXY, undefined);
    assert.equal(process.env.https_proxy, undefined);
    assert.equal(process.env.NO_PROXY, undefined);
    assert.equal(process.env.no_proxy, undefined);
  });
});

test('Node executor proxy bootstrap always bypasses launcher-owned local hosts', async () => {
  await withProxySettingsEnv(async () => {
    process.env.RIVET_NODE_EXECUTOR_PROXY_BYPASS_HOSTS = 'host.docker.internal,HOST.DOCKER.INTERNAL';

    bootstrapProxySettings.applyNodeExecutorProxySettingsToEnv({
      httpProxy: 'http://proxy.local:3128',
      httpsProxy: '',
      noProxy: 'localhost,host.docker.internal',
    });

    assert.equal(process.env.NO_PROXY, 'localhost,host.docker.internal');
    assert.equal(process.env.no_proxy, 'localhost,host.docker.internal');
  });
});

test('managed executor proxy settings apply in memory and reject malformed refreshes without clearing the last value', async () => {
  await withProxySettingsEnv(async (root) => {
    await bootstrapProxySettings.applyManagedNodeExecutorProxySettings({
      httpProxy: 'http://proxy.local:3128',
      httpsProxy: 'http://proxy.local:3128',
      noProxy: 'localhost',
    });
    assert.equal(process.env.HTTPS_PROXY, 'http://proxy.local:3128');
    await assert.rejects(bootstrapProxySettings.applyManagedNodeExecutorProxySettings({ httpsProxy: null }), /invalid/);
    assert.equal(process.env.HTTPS_PROXY, 'http://proxy.local:3128');
    assert.equal(fs.existsSync(path.join(root, 'settings', 'node-executor-proxy.json')), false);
  });
});

test('Node executor proxy bootstrap normalizes legacy uppercase file keys', () => {
  assert.deepEqual(
    bootstrapProxySettings.normalizeNodeExecutorProxySettings({
      HTTP_PROXY: ' http://proxy.local:3128 ',
      HTTPS_PROXY: ' http://secure.local:3128 ',
      NO_PROXY: ' localhost ',
    }),
    {
      httpProxy: 'http://proxy.local:3128',
      httpsProxy: 'http://secure.local:3128',
      noProxy: 'localhost',
    },
  );
});
