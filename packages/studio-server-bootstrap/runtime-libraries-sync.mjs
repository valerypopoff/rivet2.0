import { isManagedRuntimeLibrariesEnabled } from './config.mjs';
import { createManagedRuntimeLibrariesSyncController } from './sync.mjs';

const RETRYABLE_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH']);
const SETUP_RETRY_DELAY_MS = 5_000;

let setupPromise = null;
let pollerHandle = null;
let controller = null;
let retryHandle = null;
let managedRuntimeSettings = null;
let disposed = false;
let disposePromise = null;

function managedRuntimeEnabled() {
  return isManagedRuntimeLibrariesEnabled(managedRuntimeSettings);
}

function clearSetupRetry() {
  if (retryHandle) {
    clearTimeout(retryHandle);
    retryHandle = null;
  }
}

function scheduleSetupRetry() {
  if (disposed || retryHandle || !managedRuntimeEnabled()) {
    return;
  }

  retryHandle = setTimeout(() => {
    retryHandle = null;
    void setupManagedRuntimeLibrariesSync().catch((error) => {
      console.error('[runtime-libraries] Retrying managed runtime-library sync setup failed:', error);
    });
  }, SETUP_RETRY_DELAY_MS);
  retryHandle.unref?.();
}

async function prepareManagedRuntimeLibraries(force = true) {
  if (disposed) throw new Error('Runtime-library preparation is shutting down.');
  if (!managedRuntimeEnabled()) {
    throw new Error('Runtime-library preparation requires initialized PostgreSQL/S3 settings.');
  }

  await setupManagedRuntimeLibrariesSync();

  const current = controller;
  if (!current || disposed) {
    throw new Error('Runtime-library preparation is unavailable.');
  }

  try {
    return await current.syncCurrentRelease(force);
  } catch (error) {
    const code = typeof error === 'object' && error != null && 'code' in error ? String(error.code ?? '') : '';
    if (!disposed && controller === current && RETRYABLE_CODES.has(code)) {
      return await current.syncCurrentRelease(force);
    }

    throw error;
  }
}

globalThis.__RIVET_PREPARE_RUNTIME_LIBRARIES__ = prepareManagedRuntimeLibraries;

async function setupManagedRuntimeLibrariesSync() {
  if (disposed) throw new Error('Runtime-library preparation is shutting down.');
  if (setupPromise) {
    return setupPromise;
  }

  if (!managedRuntimeEnabled()) {
    return;
  }

  setupPromise = (async () => {
    controller = createManagedRuntimeLibrariesSyncController(managedRuntimeSettings);
    await controller.initialize();
    if (disposed) return;
    clearSetupRetry();

    if (!pollerHandle) {
      pollerHandle = setInterval(() => {
        void controller.syncCurrentRelease(false).catch((error) => {
          console.error('[runtime-libraries] managed sync poll failed:', error);
        });
      }, controller.config.syncPollIntervalMs);
      pollerHandle.unref?.();
    }
  })().catch(async (error) => {
    // Keep setupPromise visible until cleanup finishes. If closing fails, the
    // rejected startup and its controller stay in place until process recovery.
    try {
      await controller?.dispose();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'Runtime-library startup and cleanup failed.');
    }
    controller = null;
    setupPromise = null;
    scheduleSetupRetry();
    throw error;
  });

  return setupPromise;
}

function disposeManagedRuntimeLibrariesSync() {
  if (disposePromise) return disposePromise;
  disposed = true;
  const pending = setupPromise;
  setupPromise = null;
  clearSetupRetry();

  if (pollerHandle) {
    clearInterval(pollerHandle);
    pollerHandle = null;
  }
  disposePromise = (async () => {
    await pending?.catch(() => {});
    await controller?.dispose();
    controller = null;
    managedRuntimeSettings = null;
    disposePromise = null;
  })();
  return disposePromise;
}

export { setupManagedRuntimeLibrariesSync, disposeManagedRuntimeLibrariesSync };

export async function startManagedRuntimeLibrariesFromSettings(settings) {
  if (!settings || settings.storageMode !== 'managed') {
    throw new Error('Managed runtime-library startup requires managed deployment storage settings.');
  }
  while (disposePromise) await disposePromise;
  managedRuntimeSettings = settings;
  disposed = false;
  await setupManagedRuntimeLibrariesSync();
}
