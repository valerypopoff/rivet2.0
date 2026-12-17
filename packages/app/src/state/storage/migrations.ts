import type { AsyncStorageBackend } from './indexedDB';
import { handleError } from '../../utils/errorHandling.js';
import { isRecord } from '../../utils/dataValuePayloads.js';
import {
  WorkspaceRecoveryAccessError,
  WorkspaceRecoveryDataError,
  WorkspaceRecoveryStorage,
  workspaceRecoveryGroups,
} from './workspaceRecovery.js';

export const memoryStorage = new Map<string, any>();

export async function initializeHybridStorage(
  mainKey: string | undefined,
  asyncStorage: AsyncStorageBackend,
  isCurrent: () => boolean = () => true,
): Promise<void> {
  try {
    if (!mainKey || !isCurrent()) {
      return;
    }

    const storedData = await asyncStorage.getItem(mainKey);
    if (!isCurrent()) return;
    if (storedData !== null) {
      memoryStorage.set(mainKey, parseGroup(storedData, mainKey));
      return;
    }

    if (
      asyncStorage instanceof WorkspaceRecoveryStorage &&
      workspaceRecoveryGroups.has(mainKey) &&
      asyncStorage.hasSelectedCheckpoint
    ) {
      memoryStorage.delete(mainKey);
      return;
    }

    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(mainKey);
    if (!isCurrent()) return;
    if (raw !== null) {
      const localData = parseGroup(raw, mainKey);
      // All workspace groups must be loaded before committing an envelope.
      // Persisting a partial localStorage import here would lose later groups.
      if (!(asyncStorage instanceof WorkspaceRecoveryStorage && workspaceRecoveryGroups.has(mainKey))) {
        await asyncStorage.setItem(mainKey, JSON.stringify(localData));
      }
      if (isCurrent()) memoryStorage.set(mainKey, localData);
    } else {
      memoryStorage.delete(mainKey);
    }
  } catch (error) {
    if (!isCurrent()) return;
    handleError(error, 'Failed to initialize hybrid storage', {
      metadata: {
        mainKey,
      },
      toastError: false,
    });

    // An unreadable/corrupt authoritative recovery record is not an empty
    // workspace. Keep the app behind bootstrap rather than overwrite evidence.
    if (workspaceRecoveryGroups.has(mainKey ?? '') && !(error instanceof WorkspaceRecoveryDataError))
      throw new WorkspaceRecoveryAccessError(error instanceof Error ? error.message : String(error));
    throw error;
  }
}

function isPluginSpec(value: unknown): boolean {
  if (!isRecord(value) || typeof value.id !== 'string') return false;
  switch (value.type) {
    case 'built-in':
      return value.name === undefined || typeof value.name === 'string';
    case 'uri':
      return typeof value.uri === 'string';
    case 'package':
      return typeof value.package === 'string' && typeof value.tag === 'string';
    default:
      return false;
  }
}

function parseGroup(raw: string, key: string) {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    data = undefined;
  }
  if (!isRecord(data) || Array.isArray(data)) {
    throw new WorkspaceRecoveryDataError(
      `Invalid persistent storage group: ${key}. The original record was retained.`,
      workspaceRecoveryGroups.has(key),
    );
  }
  // Both the loader and the missing-plugins dialog iterate this list on mount.
  // Reject it before migrating a damaged localStorage value into IndexedDB.
  if (key === 'plugins' && 'appPluginSpecsState' in data) {
    const specs = data.appPluginSpecsState;
    if (!Array.isArray(specs) || !specs.every(isPluginSpec))
      throw new WorkspaceRecoveryDataError('Invalid saved plugin list. The original record was retained.', false);
  }
  return data;
}
