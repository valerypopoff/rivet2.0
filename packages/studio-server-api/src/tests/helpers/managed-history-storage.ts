import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { runtimeTestRepo } from './runtime-test-entry.js';
import { waitForManagedStorage } from './managed-storage-readiness.js';

const images = {
  postgres: 'postgres:16.8-alpine',
  minio:
    'alpine/minio:RELEASE.2025-10-15T17-29-55Z@sha256:cf23643a6cf9ce159c57643ceb88279e431262282428c9e0bf3a7ef1a97e84b4',
};

/** Optional enclosing local-gate owner; never grants access to an existing service. */
export function managedHistoryDockerLabels(): string[] {
  const owner = process.env.RIVET_LOCAL_TRANSITION_OWNER;
  if (owner === undefined) return [];
  if (!/^[a-f0-9-]{36}$/.test(owner)) throw new Error('Invalid local transition fixture owner');
  return ['--label', `com.rivet.local-transition.run=${owner}`];
}

/** Disposable services only: never accepts a deployment address or existing ID. */
export async function startManagedHistoryStorage() {
  const { runLocalCommand } = await import(
    pathToFileURL(path.join(runtimeTestRepo, 'scripts/ci/local-command.mjs')).href
  );
  const { collectLocalFixtureDiagnostics, throwFixtureErrors, onceFixtureCleanup } = await import(
    pathToFileURL(path.join(runtimeTestRepo, 'scripts/ci/local-fixture-diagnostics.mjs')).href
  );
  const owned: Array<{ id: string; role: 'postgres' | 'minio' }> = [];
  const ownerId = randomUUID();
  const ownerLabel = 'com.rivet.local-history.run';
  let cleanupEnd: number | undefined;
  const cleanupRemaining = () => Math.max(0, (cleanupEnd ??= performance.now() + 60000) - performance.now());
  const docker = async (...args: string[]) => {
    const result = await runLocalCommand('docker', args, { timeoutMs: 120_000, maxOutputBytes: 3 * 1024 * 1024 });
    return result.stdout.trim();
  };
  const diagnose = () =>
    collectLocalFixtureDiagnostics({
      containers: owned,
      ownerLabel,
      ownerId,
      remaining: cleanupRemaining,
      run: (args: string[], ms: number) =>
        runLocalCommand('docker', args, {
          timeoutMs: ms,
          maxOutputBytes: 128 * 1024,
          killAfterMs: 100,
          allowFailure: true,
        }),
    });
  const close = onceFixtureCleanup(async () => {
    const failures: unknown[] = [];
    for (const { id } of [...owned].reverse()) {
      try {
        const ms = Math.floor(cleanupRemaining());
        if (ms <= 0) throw Error('History fixture cleanup deadline expired');
        await runLocalCommand('docker', ['rm', '-f', '-v', id], { timeoutMs: ms, maxOutputBytes: 128 * 1024 });
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length) throw new AggregateError(failures, 'Could not remove all history test containers.');
  });
  const launch = async (role: 'postgres' | 'minio', port: number, ...args: string[]) => {
    const id = await docker(
      'run',
      '--pull=never',
      '-d',
      '--name',
      `rivet-history-${randomUUID()}`,
      '--label',
      `${ownerLabel}=${ownerId}`,
      ...managedHistoryDockerLabels(),
      '-p',
      `127.0.0.1::${port}`,
      ...args,
    );
    if (!/^[a-f0-9]{64}$/.test(id)) throw Error('Invalid history fixture container ID');
    owned.push({ id, role });
    return Number(
      await docker('inspect', '--format', `{{(index (index .NetworkSettings.Ports "${port}/tcp") 0).HostPort}}`, id),
    );
  };
  try {
    const { pullImageWithRetry } = await import(
      pathToFileURL(path.join(runtimeTestRepo, 'deploy/studio-server/scripts/lib/docker-image-pull.mjs')).href
    );
    for (const image of Object.values(images)) {
      try {
        await docker('image', 'inspect', image);
      } catch (error) {
        if (!/No such (image|object)/i.test(String(error))) throw error;
        await pullImageWithRetry(image, (reference: string) => docker('pull', reference));
      }
    }
    const dbPort = await launch(
      'postgres',
      5432,
      '-e',
      'POSTGRES_HOST_AUTH_METHOD=trust',
      '-e',
      'POSTGRES_DB=rivet_history',
      images.postgres,
    );
    const s3Port = await launch(
      'minio',
      9000,
      '-e',
      'MINIO_ROOT_USER=rivet-history',
      '-e',
      'MINIO_ROOT_PASSWORD=local-verification-only',
      '-e',
      'MINIO_REGION_NAME=us-east-1',
      images.minio,
      'server',
      '/tmp/minio',
    );
    const databaseConnectionString = `postgres://postgres@127.0.0.1:${dbPort}/rivet_history`;
    const endpoint = `http://127.0.0.1:${s3Port}`;
    await waitForManagedStorage({
      databaseUrl: databaseConnectionString,
      objectStorageUrl: endpoint,
      timeoutMs: 45000,
    });
    return {
      databaseUrl: databaseConnectionString,
      objectStorageUrl: endpoint,
      containerIds: owned.map(({ id }) => id),
      close,
      diagnose,
    };
  } catch (error) {
    console.error('History fixture startup failed:', error);
    const secondary: unknown[] = [];
    try {
      console.error(JSON.stringify({ stage: 'history-storage-startup', diagnostics: await diagnose() }));
    } catch (diagnosticError) {
      secondary.push(diagnosticError);
    }
    try {
      await close();
    } catch (cleanupError) {
      secondary.push(cleanupError);
    }
    throwFixtureErrors(error, secondary, 'History fixture startup failed');
    throw error;
  }
}
