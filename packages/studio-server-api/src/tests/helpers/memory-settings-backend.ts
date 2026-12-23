import type {
  AppSettingsBackend,
  ManagedSettingsRecord,
  ManagedSettingsWrite,
} from '../../app-settings/managed-settings-store.js';
export class InMemoryAppSettingsBackend implements AppSettingsBackend {
  readonly records = new Map<string, ManagedSettingsRecord>();
  readonly listeners = new Set<(key: string) => void>();
  initialized = false;
  disposed = false;
  readError: Error | null = null;

  async initialize(): Promise<void> {
    this.initialized = true;
  }

  async read(key: string): Promise<ManagedSettingsRecord | null> {
    if (this.readError) throw this.readError;
    const record = this.records.get(key);
    return record ? structuredClone(record) : null;
  }

  async write(input: ManagedSettingsWrite): Promise<ManagedSettingsRecord | null> {
    const current = this.records.get(input.key);
    if (input.expectedRevision == null ? current != null : current?.revision !== input.expectedRevision) {
      return null;
    }

    await Promise.resolve();
    const latest = this.records.get(input.key);
    if (input.dependencies?.some(({ key, revision }) => this.records.get(key)?.revision !== revision)) return null;
    if (input.expectedRevision == null ? latest != null : latest?.revision !== input.expectedRevision) {
      return null;
    }

    const record: ManagedSettingsRecord = {
      key: input.key,
      revision: (latest?.revision ?? 0n) + 1n,
      schemaVersion: input.schemaVersion,
      value: structuredClone(input.value),
      sourceHash: input.sourceHash ?? null,
    };
    this.records.set(input.key, record);
    for (const listener of this.listeners) {
      // Database notifications cannot make a committed write fail.
      try {
        void Promise.resolve(listener(input.key)).catch(() => {});
      } catch {}
    }
    return structuredClone(record);
  }

  subscribe(listener: (key: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.listeners.clear();
  }
}
