import assert from 'node:assert/strict';
import test from 'node:test';

import { getClassifierProviderEnvironmentVariableNames, type RivetPlugin } from '@valerypopoff/rivet2-core';

import { fillMissingSettingsFromEnvironmentVariables } from './tauri';

test('fillMissingSettingsFromEnvironmentVariables resolves independent env lookups concurrently', async () => {
  const requestedEnvVars: string[] = [];
  const resolveEnvVars = new Map<string, (value: string | undefined) => void>();

  const settingsPromise = fillMissingSettingsFromEnvironmentVariables(
    {},
    [
      {
        configSpec: {
          PLUGIN_KEY: { type: 'string', pullEnvironmentVariable: true },
          CUSTOM_CONFIG: { type: 'string', pullEnvironmentVariable: 'CUSTOM_ENV' },
          IGNORED_NUMBER: { type: 'number', pullEnvironmentVariable: 'IGNORED_ENV' },
        },
      } as unknown as RivetPlugin,
    ],
    {
      extraEnvVarNames: [' EXTRA_ENV ', '', 'PLUGIN_KEY'],
      environmentProvider: {
        getEnvVar(name) {
          requestedEnvVars.push(name);

          return new Promise((resolve) => {
            resolveEnvVars.set(name, resolve);
          });
        },
      },
    },
  );

  assert.deepEqual(
    [...requestedEnvVars].sort(),
    [
      ...new Set([
        'ANTHROPIC_API_KEY',
        'CUSTOM_ENV',
        'CUSTOM_PROVIDER_API_KEY',
        'EXTRA_ENV',
        'GOOGLE_GENERATIVE_AI_API_KEY',
        'OPENAI_API_KEY',
        'OPENAI_ORG_ID',
        'PLUGIN_KEY',
        ...getClassifierProviderEnvironmentVariableNames(),
      ]),
    ].sort(),
  );

  const classifierEnvironmentValues = Object.fromEntries(
    getClassifierProviderEnvironmentVariableNames().map((envVarName) => [envVarName, `classifier-${envVarName}`]),
  );
  const environmentValues = new Map([
    ...Object.entries(classifierEnvironmentValues),
    ['OPENAI_API_KEY', 'openai-key'],
    ['ANTHROPIC_API_KEY', 'anthropic-key'],
    ['GOOGLE_GENERATIVE_AI_API_KEY', 'google-key'],
    ['CUSTOM_PROVIDER_API_KEY', 'custom-provider-key'],
    ['CUSTOM_ENV', 'custom-value'],
    ['EXTRA_ENV', 'extra-value'],
  ]);

  for (const envVarName of requestedEnvVars) {
    resolveEnvVars.get(envVarName)?.(environmentValues.get(envVarName));
  }

  const settings = await settingsPromise;

  assert.equal(settings.openAiApiKey, 'openai-key');
  assert.equal(settings.openAiKey, 'openai-key');
  assert.equal(settings.anthropicApiKey, 'anthropic-key');
  assert.equal(settings.googleApiKey, 'google-key');
  assert.equal(settings.openRouterApiKey, classifierEnvironmentValues.OPENROUTER_API_KEY);
  assert.equal(settings.customAiApiKey, 'custom-provider-key');
  assert.equal(settings.openAiOrganization, '');
  assert.equal(settings.openAiEndpoint, '');
  assert.deepEqual(settings.pluginEnv, {
    CUSTOM_ENV: 'custom-value',
    EXTRA_ENV: 'extra-value',
    ...classifierEnvironmentValues,
    OPENAI_API_KEY: 'openai-key',
    GOOGLE_GENERATIVE_AI_API_KEY: 'google-key',
  });
});

test('fillMissingSettingsFromEnvironmentVariables falls back to the default custom provider key env var', async () => {
  const settings = await fillMissingSettingsFromEnvironmentVariables({}, [], {
    environmentProvider: {
      async getEnvVar(name) {
        return name === 'CUSTOM_PROVIDER_API_KEY' ? 'custom-provider-key' : undefined;
      },
    },
  });

  assert.equal(settings.customAiApiKey, 'custom-provider-key');
});

test('fillMissingSettingsFromEnvironmentVariables preserves the legacy custom provider key env var fallback', async () => {
  const settings = await fillMissingSettingsFromEnvironmentVariables({}, [], {
    environmentProvider: {
      async getEnvVar(name) {
        return name === 'CUSTOM_AI_API_KEY' ? 'legacy-custom-key' : undefined;
      },
    },
  });

  assert.equal(settings.customAiApiKey, 'legacy-custom-key');
});

test('fillMissingSettingsFromEnvironmentVariables preserves legacy OpenAI app settings', async () => {
  const settings = await fillMissingSettingsFromEnvironmentVariables(
    { openAiApiKey: '', openAiKey: 'legacy-key' },
    [],
    {
      environmentProvider: {
        async getEnvVar() {
          return undefined;
        },
      },
    },
  );

  assert.equal(settings.openAiApiKey, 'legacy-key');
  assert.equal(settings.openAiKey, 'legacy-key');
});
