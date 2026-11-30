const proxyEnvKeys = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy'];

const settingsEnvPairs = [
  ['HTTP_PROXY', 'http_proxy', 'httpProxy'],
  ['HTTPS_PROXY', 'https_proxy', 'httpsProxy'],
  ['NO_PROXY', 'no_proxy', 'noProxy'],
];

const dispatcherSignatureEnvKeys = [...proxyEnvKeys, 'NO_PROXY', 'no_proxy'];

let lastDispatcherSignature = '';
let undiciModulePromise = undefined;

function loadUndici() {
  undiciModulePromise ??= import('undici');
  return undiciModulePromise;
}

function normalizeString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function mergeNoProxyValues(value, additionalValue = process.env.RIVET_NODE_EXECUTOR_PROXY_BYPASS_HOSTS) {
  const seen = new Set();
  const entries = [];

  for (const source of [value, additionalValue]) {
    for (const entry of normalizeString(source).split(',')) {
      const normalized = entry.trim();
      const key = normalized.toLowerCase();
      if (!normalized || seen.has(key)) {
        continue;
      }

      seen.add(key);
      entries.push(normalized);
    }
  }

  return entries.join(',');
}

function hasProxyEnvValue() {
  return proxyEnvKeys.some((key) => Boolean(process.env[key]?.trim()));
}

function createDispatcherSignature() {
  return dispatcherSignatureEnvKeys.map((key) => `${key}=${process.env[key] ?? ''}`).join('\n');
}

function applyProxySettingEnvPair(upperKey, lowerKey, value) {
  const normalized = normalizeString(value);
  if (!normalized) {
    delete process.env[upperKey];
    delete process.env[lowerKey];
    return;
  }

  process.env[upperKey] = normalized;
  process.env[lowerKey] = normalized;
}

export function normalizeNodeExecutorProxySettings(value) {
  const raw = value && typeof value === 'object' ? value : {};

  return {
    httpProxy: normalizeString(raw.httpProxy ?? raw.HTTP_PROXY),
    httpsProxy: normalizeString(raw.httpsProxy ?? raw.HTTPS_PROXY),
    noProxy: normalizeString(raw.noProxy ?? raw.NO_PROXY),
  };
}

export function applyNodeExecutorProxySettingsToEnv(settings) {
  const normalized = normalizeNodeExecutorProxySettings(settings);
  for (const [upperKey, lowerKey, fieldName] of settingsEnvPairs) {
    const value = fieldName === 'noProxy' ? mergeNoProxyValues(normalized[fieldName]) : normalized[fieldName];
    applyProxySettingEnvPair(upperKey, lowerKey, value);
  }
  applyProxySettingEnvPair('ALL_PROXY', 'all_proxy', '');
}

export async function applyManagedNodeExecutorProxySettings(settings) {
  if (!settings || ['httpProxy', 'httpsProxy', 'noProxy'].some((key) => typeof settings[key] !== 'string')) {
    throw new Error('Managed Node executor proxy settings are invalid.');
  }
  const previous = Object.fromEntries(dispatcherSignatureEnvKeys.map((key) => [key, process.env[key]]));
  try {
    applyNodeExecutorProxySettingsToEnv(settings);
    await configureProxyDispatcherFromEnv();
  } catch (error) {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    lastDispatcherSignature = '';
    await configureProxyDispatcherFromEnv({ force: true });
    throw error;
  }
}

async function configureProxyDispatcherFromEnv(options = {}) {
  const signature = createDispatcherSignature();
  if (!options.force && signature === lastDispatcherSignature) {
    return false;
  }

  lastDispatcherSignature = signature;
  const { Agent, EnvHttpProxyAgent, setGlobalDispatcher } = await loadUndici();
  setGlobalDispatcher(hasProxyEnvValue() ? new EnvHttpProxyAgent() : new Agent());
  return true;
}
