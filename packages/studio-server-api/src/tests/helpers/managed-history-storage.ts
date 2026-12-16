import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { runtimeTestRepo } from './runtime-test-entry.js';
import { waitForManagedStorage } from './managed-storage-readiness.js';
import type { CommandTreeDiagnostic } from '../../../../../deploy/studio-server/scripts/lib/owned-command-tree.mjs';
import type { DeploymentStorageRuntimeSettings } from '../../deployment-storage-settings.js';

const images = {
  postgres: 'postgres:16.8-alpine',
  minio:
    'alpine/minio:RELEASE.2025-10-15T17-29-55Z@sha256:cf23643a6cf9ce159c57643ceb88279e431262282428c9e0bf3a7ef1a97e84b4',
};

type CommandResult = { exitCode: number; stdout: string; stderr: string };
type CommandOptions = {
  timeoutMs: number;
  maxOutputBytes: number;
  signal?: AbortSignal;
  killAfterMs?: number;
  allowFailure?: boolean;
  onSettlement?: (diagnostic: CommandTreeDiagnostic) => void;
};
type HistoryStorageOptions = {
  database?: 'rivet_history' | 'rivet_async';
  minioImage?: string;
  region?: string;
  signal?: AbortSignal;
  createClient?: Parameters<typeof waitForManagedStorage>[0]['createClient'];
  runCommand?: (program: string, args: string[], options: CommandOptions) => Promise<CommandResult>;
};
type Launch = {
  role: 'postgres' | 'minio';
  name: string;
  image: string;
  id?: string;
  acknowledged: boolean;
};
type CleanupOperation = 'identity' | 'visibility' | 'remove' | 'absence';
type CleanupFailure = {
  role: Launch['role'];
  operation: CleanupOperation;
  acknowledged: boolean;
  allocatedMs: number;
  elapsedMs: number;
  remainingMs: number;
  observationAborted: boolean;
  reason:
    | 'cleanup-deadline'
    | 'command-timeout'
    | 'observation-cancellation'
    | 'process-tree-unconfirmed'
    | 'operation-failed';
  commandTree?: CommandTreeDiagnostic;
};

/** Optional enclosing local-gate owner; never grants access to an existing service. */
export function managedHistoryDockerLabels(): string[] {
  const owner = process.env.RIVET_LOCAL_TRANSITION_OWNER;
  if (owner === undefined) return [];
  if (!/^[a-f0-9-]{36}$/.test(owner)) throw new Error('Invalid local transition fixture owner');
  return ['--label', `com.rivet.local-transition.run=${owner}`];
}

const accessKeyId = 'rivet-history';
const secretAccessKey = 'local-verification-only';

export function managedHistorySettings(
  storage: { databaseUrl: string; objectStorageUrl: string },
  bucket: string,
  prefix = 'workflows/',
  region = 'us-east-1',
) {
  return {
    storageMode: 'managed',
    databaseMode: 'managed',
    databaseSslMode: 'disable',
    databaseConnectionString: storage.databaseUrl,
    storageUrl: `${storage.objectStorageUrl}/${bucket}`,
    objectStorageBucket: bucket,
    objectStorageEndpoint: storage.objectStorageUrl,
    objectStorageRegion: region,
    objectStoragePrefix: prefix,
    objectStorageForcePathStyle: true,
    storageAccessKeyId: accessKeyId,
    storageAccessKey: secretAccessKey,
    artifactsHostPath: '',
    updatedAt: null,
    source: 'app-settings',
  } satisfies DeploymentStorageRuntimeSettings;
}

/** Disposable services only: never accepts a deployment address or existing ID. */
export async function startManagedHistoryStorage({
  signal,
  runCommand,
  createClient,
  database = 'rivet_history',
  minioImage,
  region = 'us-east-1',
}: HistoryStorageOptions = {}) {
  const { runLocalCommand } = await import(
    pathToFileURL(path.join(runtimeTestRepo, 'scripts/ci/local-command.mjs')).href
  );
  const { withManagedGateSignal } = await import(
    pathToFileURL(path.join(runtimeTestRepo, 'deploy/studio-server/scripts/lib/managed-gate-command.mjs')).href
  );
  const { collectLocalFixtureDiagnostics, throwFixtureErrors, onceFixtureCleanup } = await import(
    pathToFileURL(path.join(runtimeTestRepo, 'scripts/ci/local-fixture-diagnostics.mjs')).href
  );
  const run = runCommand ?? runLocalCommand;
  const launches: Launch[] = [];
  const ownerId = randomUUID();
  const ownerLabel = 'com.rivet.local-history.run';
  const enclosingLabels = managedHistoryDockerLabels();
  let cleanupEnd: number | undefined;
  const cleanupRemaining = () => Math.max(0, (cleanupEnd ??= performance.now() + 60000) - performance.now());
  const cleanupFailures: CleanupFailure[] = [];
  const cleanupExpired = () =>
    Object.assign(Error('History fixture cleanup deadline expired'), { code: 'HISTORY_CLEANUP_DEADLINE' });
  const withinCleanup = async <T>(
    launch: Launch,
    operation: CleanupOperation,
    action: (ms: number, onSettlement: (diagnostic: CommandTreeDiagnostic) => void) => Promise<T>,
  ) => {
    const started = performance.now();
    const allocatedMs = Math.floor(cleanupRemaining());
    let commandTree: CommandTreeDiagnostic | undefined;
    try {
      if (allocatedMs <= 0) throw cleanupExpired();
      const result = await action(allocatedMs, (diagnostic) => {
        if (!diagnostic.confirmed) commandTree = diagnostic;
      });
      if (cleanupRemaining() <= 0) throw cleanupExpired();
      return result;
    } catch (error) {
      const details = error as { code?: unknown; name?: unknown } | null | undefined;
      cleanupFailures.push({
        role: launch.role,
        operation,
        acknowledged: launch.acknowledged,
        allocatedMs,
        elapsedMs: Math.max(0, performance.now() - started),
        remainingMs: Math.floor(cleanupRemaining()),
        observationAborted: signal?.aborted ?? false,
        ...(commandTree ? { commandTree } : {}),
        reason:
          details?.code === 'HISTORY_CLEANUP_DEADLINE'
            ? 'cleanup-deadline'
            : signal?.aborted && error === signal.reason
              ? 'observation-cancellation'
              : details?.name === 'TimeoutError' ||
                  (error instanceof Error &&
                    error.message === 'Native command deadline exceeded before success acknowledgement.')
                ? 'command-timeout'
                : commandTree
                  ? 'process-tree-unconfirmed'
                  : 'operation-failed',
      });
      throw error;
    }
  };
  const command = (
    args: string[],
    timeoutMs: number,
    cleanup = false,
    allowFailure = false,
    onSettlement?: (diagnostic: CommandTreeDiagnostic) => void,
  ) => {
    if (!cleanup) signal?.throwIfAborted();
    if (timeoutMs <= 0) throw Error('History fixture command deadline expired');
    const action = async () => {
      if (!cleanup) signal?.throwIfAborted();
      const result = await run('docker', args, {
        timeoutMs: Math.max(1, Math.floor(timeoutMs)),
        maxOutputBytes: cleanup ? 128 * 1024 : 3 * 1024 * 1024,
        ...(cleanup ? { killAfterMs: 100, onSettlement } : { signal }),
        allowFailure,
      });
      if (!allowFailure && result.exitCode !== 0)
        throw Object.assign(Error('History fixture command failed'), { exitCode: result.exitCode });
      return result;
    };
    return cleanup ? withManagedGateSignal(undefined, action) : action();
  };
  const docker = async (...args: string[]) => (await command(args, 120000)).stdout.trim();
  const inspect = (launch: Launch, operation: CleanupOperation) =>
    withinCleanup(launch, operation, async (ms, onSettlement) => {
      const result = await command(
        ['inspect', '--type', 'container', launch.id ?? launch.name],
        ms,
        true,
        true,
        onSettlement,
      );
      if (result.exitCode !== 0) {
        if (/No such (object|container)/i.test(result.stderr)) return null;
        throw Error('Could not observe the owned history fixture');
      }
      const objects = JSON.parse(result.stdout);
      const observed = objects.length === 1 ? objects[0] : null;
      if (
        !observed ||
        !/^[a-f0-9]{64}$/.test(observed.Id) ||
        observed.Name !== '/' + launch.name ||
        observed.Image !== launch.image ||
        observed.Config?.Labels?.[ownerLabel] !== ownerId ||
        (launch.id && observed.Id !== launch.id)
      )
        throw Error('History fixture ownership changed; refusing removal');
      launch.id = observed.Id;
      if (operation === 'absence') throw Error('History fixture removal is unconfirmed');
      return observed;
    });
  const diagnose = () =>
    withManagedGateSignal(undefined, () =>
      collectLocalFixtureDiagnostics({
        containers: launches
          .filter((entry) => entry.id)
          .map((entry) => ({ role: entry.role, id: entry.id, image: entry.image })),
        ownerLabel,
        ownerId,
        remaining: cleanupRemaining,
        run: (args: string[], ms: number) => command(args, ms, true, true),
      }),
    );
  const cleanup = onceFixtureCleanup(async () => {
    const failures: unknown[] = [];
    for (const launch of [...launches].reverse()) {
      try {
        // One missing read after a lost reply cannot establish non-creation.
        // Reconcile the exact pre-recorded name; never resend docker run.
        let observed = await inspect(launch, 'identity');
        if (!observed && !launch.acknowledged) {
          // This window admits additional observations. It does not shorten
          // a native command's launcher/target/settlement allowance.
          const visibilityEnd = Math.min(performance.now() + 1000, cleanupEnd!);
          while (!observed && performance.now() < visibilityEnd) {
            await delay(Math.min(50, visibilityEnd - performance.now()));
            if (performance.now() >= visibilityEnd) break;
            observed = await inspect(launch, 'visibility');
          }
        }
        if (!observed) {
          if (launch.acknowledged) continue;
          await withinCleanup(launch, 'visibility', async () => {
            throw Error('History fixture launch remains unconfirmed after bounded reconciliation');
          });
        }
        await withinCleanup(launch, 'remove', (ms, onSettlement) =>
          command(['rm', '-f', '-v', launch.id!], ms, true, false, onSettlement),
        );
        await inspect(launch, 'absence');
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length)
      throw Object.assign(
        new AggregateError(failures, 'Could not remove all history test containers.', { cause: failures[0] }),
        { cleanup: cleanupFailures },
      );
  });
  const close = ({ deadline }: { deadline?: number } = {}) => {
    if (deadline !== undefined) {
      if (!Number.isFinite(deadline)) throw Error('Invalid history fixture cleanup deadline');
      cleanupEnd = Math.min(cleanupEnd ?? performance.now() + 60000, deadline);
    }
    return cleanup();
  };
  const launch = async (
    role: 'postgres' | 'minio',
    port: number,
    image: string,
    args: string[],
    trailing: string[] = [],
  ) => {
    signal?.throwIfAborted();
    const intent: Launch = { role, name: `rivet-history-${randomUUID()}`, image, acknowledged: false };
    launches.push(intent);
    const id = await docker(
      'run',
      '--pull=never',
      '-d',
      '--name',
      intent.name,
      '--label',
      `${ownerLabel}=${ownerId}`,
      ...enclosingLabels,
      '-p',
      `127.0.0.1::${port}`,
      ...args,
      image,
      ...trailing,
    );
    if (!/^[a-f0-9]{64}$/.test(id)) throw Error('Invalid history fixture container ID');
    intent.id = id;
    intent.acknowledged = true;
    const hostPort = Number(
      await docker('inspect', '--format', `{{(index (index .NetworkSettings.Ports "${port}/tcp") 0).HostPort}}`, id),
    );
    if (!Number.isInteger(hostPort) || hostPort < 1 || hostPort > 65535) throw Error('Invalid history fixture port');
    return hostPort;
  };
  try {
    signal?.throwIfAborted();
    const { pullImageWithRetry } = await import(
      pathToFileURL(path.join(runtimeTestRepo, 'deploy/studio-server/scripts/lib/docker-image-pull.mjs')).href
    );
    const resolved: Record<string, string> = {};
    for (const [role, reference] of Object.entries({ ...images, minio: minioImage || images.minio })) {
      let raw;
      try {
        raw = await docker('image', 'inspect', reference);
      } catch (error) {
        if (!/No such (image|object)/i.test(String(error))) throw error;
        await pullImageWithRetry(reference, (value: string) => docker('pull', value));
        raw = await docker('image', 'inspect', reference);
      }
      const image = JSON.parse(raw);
      if (image.length !== 1 || !/^sha256:[a-f0-9]{64}$/.test(image[0].Id))
        throw Error('Invalid history fixture image');
      resolved[role] = image[0].Id;
    }
    const dbPort = await launch('postgres', 5432, resolved.postgres, [
      '-e',
      'POSTGRES_HOST_AUTH_METHOD=trust',
      '-e',
      `POSTGRES_DB=${database}`,
    ]);
    const s3Port = await launch(
      'minio',
      9000,
      resolved.minio,
      [
        '-e',
        `MINIO_ROOT_USER=${accessKeyId}`,
        '-e',
        `MINIO_ROOT_PASSWORD=${secretAccessKey}`,
        '-e',
        `MINIO_REGION_NAME=${region}`,
      ],
      ['server', '/tmp/minio'],
    );
    const databaseUrl = `postgres://postgres@127.0.0.1:${dbPort}/${database}`;
    const objectStorageUrl = `http://127.0.0.1:${s3Port}`;
    await waitForManagedStorage({ databaseUrl, objectStorageUrl, timeoutMs: 45000, signal, createClient });
    signal?.throwIfAborted();
    return { databaseUrl, objectStorageUrl, containerIds: launches.map((entry) => entry.id!), close, diagnose };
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
