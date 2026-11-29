import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createStudioServerReleaseManifest } from './lib/studio-server-release-manifest.mjs';

import {
  createCandidateSmokeCompose,
  createCandidateWorkflowRequestBody,
  extractCandidateWorkflowValue,
  selectCandidateSmokeImages,
} from './candidate-image-smoke.mjs';
import { pullImageWithRetry } from './lib/docker-image-pull.mjs';
import { runFixtureCommand as runRehearsalCommand } from './fixtures/run-command.mjs';

test('candidate smoke selects immutable manifest images and rejects foreign source or repositories', () => {
  const namespace = 'example.test/rivet';
  const sha = 'a'.repeat(40);
  const manifest = createStudioServerReleaseManifest({
    rootDir: fileURLToPath(new URL('../../../', import.meta.url)),
    source: { repository: 'valerypopoff/rivet2.0', ref: 'refs/heads/develop', sha },
    candidateEvidence: { workflow: 'Build Images', runId: '123', runAttempt: 1 },
    images: Object.fromEntries(
      ['api', 'web', 'proxy', 'executor'].map((service) => [
        service,
        {
          repository: `${namespace}/${service}`,
          digest: `sha256:${'a'.repeat(64)}`,
        },
      ]),
    ),
  });
  const images = selectCandidateSmokeImages(manifest, namespace, sha);
  assert.equal(images.api, `${namespace}/api@sha256:${'a'.repeat(64)}`);
  assert.throws(() => selectCandidateSmokeImages(manifest, namespace, 'b'.repeat(40)));
  assert.throws(() => selectCandidateSmokeImages(manifest, 'other.test/rivet', sha), /namespace/);
  assert.throws(() => selectCandidateSmokeImages({ ...manifest, images: {} }, namespace, sha));
});

test('candidate smoke uses the supported managed deployment with separate execution and no serving override', () => {
  const { config, model } = createCandidateSmokeCompose({
    projectName: 'rivet-smoke-test',
    port: 18080,
    key: 'fixture-key-'.repeat(4),
    images: { api: 'fixture/api:exact', web: 'fixture/web:exact', proxy: 'fixture/proxy:exact' },
  });
  assert.equal(config.local, true);
  for (const [name, profile] of [
    ['backend', 'control'],
    ['execution', 'execution'],
  ]) {
    assert.equal(model.services[name].environment.RIVET_APP_SETTINGS_BACKEND, 'postgres');
    assert.equal(model.services[name].environment.RIVET_DEPLOYMENT_STORAGE_MODE, 'managed');
    assert.equal(model.services[name].environment.RIVET_API_PROFILE, profile);
    assert.equal(model.services[name].environment.RIVET_MANAGED_WORKFLOW_SCHEMA_MODE, 'verify');
    assert.equal(model.services[name].environment.RIVET_METRICS_ENABLED, 'true');
  }
  assert.equal(model.services.backend.image, 'fixture/api:exact');
  assert.ok(model.services.migrate.command[0].includes('prepare-container-startup'));
  assert.ok(model.services.postgres);
  assert.ok(model.services.minio);
  assert.equal(model.services.proxy.environment.RIVET_EXECUTION_UPSTREAM_HOST, 'execution');
  assert.equal(model.services.proxy.environment.RIVET_METRICS_ENABLED, undefined);
});

test('candidate smoke sends a direct JSON value to a single Graph Input', () => {
  assert.equal(createCandidateWorkflowRequestBody(), '"candidate-ok"');
});

test('candidate smoke extracts Rivet any-data workflow responses', () => {
  assert.deepEqual(
    extractCandidateWorkflowValue({ value: { type: 'any', value: { environmentValue: 'candidate-ok' } } }),
    { environmentValue: 'candidate-ok' },
  );
});

test('candidate smoke accepts plain JSON workflow responses', () => {
  const value = { environmentValue: 'candidate-ok' };
  assert.equal(extractCandidateWorkflowValue(value), value);
});

test('image download recovers from the observed registry reset using the same reference', async () => {
  const image = 'ghcr.io/example/api:candidate-exact-source';
  const calls = [];
  const delays = [];
  const warnings = [];
  const result = { code: 0, output: 'Digest: sha256:fixture' };
  assert.equal(
    await pullImageWithRetry(
      image,
      async (reference) => {
        calls.push(reference);
        if (calls.length === 1)
          throw Error('failed to copy: read tcp 10.0.0.1:40714->192.0.2.1:443: read: connection reset by peer');
        return result;
      },
      { wait: async (delay) => delays.push(delay), warn: (message) => warnings.push(message) },
    ),
    result,
  );
  assert.deepEqual(calls, [image, image]);
  assert.deepEqual(delays, [5_000]);
  assert.equal(warnings.length, 1);
});

test('persistent image transport errors stop after three attempts and retain the final failure', async () => {
  const failure = Error('TLS handshake timeout');
  const delays = [];
  let calls = 0;
  await assert.rejects(
    pullImageWithRetry(
      'ghcr.io/example/api@sha256:fixture',
      async () => {
        calls++;
        throw failure;
      },
      { wait: async (delay) => delays.push(delay), warn: () => {} },
    ),
    (error) => error === failure,
  );
  assert.equal(calls, 3);
  assert.deepEqual(delays, [5_000, 15_000]);
});

test('image download fails immediately for deterministic or unknown errors', async (t) => {
  for (const message of [
    'unauthorized: authentication required',
    'denied: requested access to the resource is denied; connection reset by peer',
    'manifest unknown',
    'no matching manifest for linux/amd64',
    'invalid reference format',
    'filesystem layer verification failed: digest mismatch',
    'no space left on device',
    'spawn docker ENOENT',
    'unrecognised pull failure',
  ]) {
    await t.test(message, async () => {
      const failure = Error(message);
      let calls = 0;
      await assert.rejects(
        pullImageWithRetry('ghcr.io/example/api:fixture', async () => {
          calls++;
          throw failure;
        }),
        (error) => error === failure,
      );
      assert.equal(calls, 1);
    });
  }
});

test('pull retries recognise the complete stderr from an actual failed command', async (t) => {
  for (const message of [
    'unexpected EOF',
    'failed to copy: unexpected status from GET request to https://registry-1.docker.io/v2/library/postgres/blobs/sha256:fixture: 502 Bad Gateway',
  ]) {
    await t.test(message, async () => {
      let calls = 0;
      const result = await pullImageWithRetry(
        'ghcr.io/example/web:fixture',
        async () => {
          calls++;
          return runRehearsalCommand(
            process.execPath,
            [
              '--eval',
              calls === 1
                ? `process.stderr.write(${JSON.stringify(message)}); process.exitCode = 1`
                : "console.log('downloaded')",
            ],
            process.env,
          );
        },
        { wait: async () => {}, warn: () => {} },
      );
      assert.equal(calls, 2);
      assert.match(result.output, /downloaded/);
    });
  }
});
