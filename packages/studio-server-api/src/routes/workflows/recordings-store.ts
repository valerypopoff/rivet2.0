import { reportRecordingFailure } from './recording-diagnostics.js';
import { createWorkflowRecordingQueue } from './recording-persistence-queue.js';
export type { RecordingQueueAdmission } from './recording-persistence-queue.js';

/** Offline legacy import/index helper. Serving uses only the shared persistence queue. */
export function createWorkflowRecordingStore(options: {
  rebuildIndex(root: string): Promise<void>;
  cleanupStorage(): Promise<void>;
  setSchemaVersion(version: string): Promise<void>;
  resetDatabaseForTests(): Promise<void>;
  maxPendingWrites?: number;
}) {
  const queue = createWorkflowRecordingQueue(options);
  let storageReadyPromise: Promise<void> | null = null;
  let storageReadyRoot = '';
  let cleanupPromise: Promise<void> | null = null;
  let cleanupRequested = false;
  let resetting = false;
  const scheduleCleanup = (): void => {
    if (resetting) return;
    cleanupRequested = true;
    if (cleanupPromise) return;
    cleanupPromise = (async () => {
      while (cleanupRequested) {
        cleanupRequested = false;
        await options.cleanupStorage();
      }
    })()
      .catch((error) => reportRecordingFailure(error, { phase: 'cleanup' }))
      .finally(() => {
        cleanupPromise = null;
        if (cleanupRequested) scheduleCleanup();
      });
  };
  return {
    ...queue,
    scheduleCleanup,
    async flush() {
      await queue.flush();
      while (cleanupPromise || cleanupRequested) {
        if (!cleanupPromise) scheduleCleanup();
        await cleanupPromise;
      }
    },
    async ensureStorage(root: string, storageOptions?: { skipCleanup?: boolean }) {
      if (storageReadyPromise && storageReadyRoot === root) return storageReadyPromise;
      storageReadyRoot = root;
      storageReadyPromise = (async () => {
        await options.rebuildIndex(root);
        await options.setSchemaVersion('2');
        if (!storageOptions?.skipCleanup) {
          try {
            await options.cleanupStorage();
          } catch (error) {
            reportRecordingFailure(error, { phase: 'cleanup' });
          }
        }
      })();
      try {
        await storageReadyPromise;
      } catch (error) {
        storageReadyPromise = null;
        storageReadyRoot = '';
        throw error;
      }
    },
    async resetForTests() {
      resetting = true;
      storageReadyPromise = null;
      storageReadyRoot = '';
      cleanupRequested = false;
      try {
        await queue.resetForTests();
        await cleanupPromise;
        await options.resetDatabaseForTests();
      } finally {
        resetting = false;
      }
    },
  };
}
