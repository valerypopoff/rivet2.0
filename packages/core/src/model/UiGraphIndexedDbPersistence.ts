import { isAgentResponseTrace, type AgentResponseTrace } from './AgentResponseTrace.js';
import {
  applyUiGraphWebAppStorageActionPatchAsync,
  getUiGraphChatPersistentState,
  getUiGraphChatStorageKey,
  getUiGraphResponseTraceStorageKey,
  getUiGraphStorageScope,
  getUiGraphWebAppStorageKey,
  loadUiGraphResponseTrace,
  loadUiGraphWebAppStorage,
  pruneUiGraphResponseTraces,
  saveUiGraphChatPersistentState,
  saveUiGraphResponseTrace,
  type UiGraphStorageLocation,
} from './UiGraphBrowserRuntime.js';
import {
  getUiGraphChatDraftStateKey,
  getUiGraphChatMessages,
  getUiGraphChatMessagesStateKey,
  getUiGraphChatPinsStateKey,
  type UiGraph,
} from './UiGraph.js';
import {
  IndexedDbWebAppBrowserStorage,
  serializeWebAppBrowserStorageScope,
  RIVET_WEB_APP_LEGACY_RETENTION_MS,
  WebAppBrowserStoragePersistenceError,
  type WebAppBrowserStorageBatchChange,
  type WebAppBrowserStorageCommitOptions,
  type IndexedDbWebAppBrowserStorageOptions,
  type WebAppBrowserStorageChange,
  type WebAppBrowserStorageScope,
  type WebAppBrowserStorageStatus,
} from './WebAppBrowserStorage.js';
import {
  cloneRivetStoredValue,
  cloneRivetStoredValueRecord,
  type RivetStoredValue,
  type RivetStoredValueRecord,
} from './StoredValueStore.js';

type LegacyStorage = Pick<Storage, 'getItem' | 'removeItem' | 'setItem'>;

const CHAT_STATE_RECORD_KEY = 'state';
const RESPONSE_TRACE_LIMIT = 100;

// Views of one app in the same JS realm share ordering only while actions overlap.
const storageActions = new Map<string, { active: number; next: number; applied: Map<string, number> }>();
type CommitStoredValues = (patch: Record<string, unknown>, signal?: AbortSignal) => Promise<void>;

export type UiGraphBrowserPersistenceWarning = Readonly<{
  code:
    | 'indexeddb-unavailable'
    | 'chat-unavailable'
    | 'trace-unavailable'
    | 'migration-failed'
    | 'persistence-failed'
    | 'quota-exhausted'
    | 'transport-incompatible';
  message: string;
}>;
export type UiGraphBrowserPersistenceDiagnostic = Readonly<{
  operation: 'open' | 'migration' | 'cleanup' | 'write' | 'transport';
  outcome: 'success' | 'failure' | 'fallback';
}>;

export type UiGraphBrowserPersistenceOptions = IndexedDbWebAppBrowserStorageOptions &
  Readonly<{
    legacyStorage?: LegacyStorage;
    location?: UiGraphStorageLocation;
    onDiagnostic?(diagnostic: UiGraphBrowserPersistenceDiagnostic): void;
  }>;

/**
 * UI-graph-specific adapter over the generic IndexedDB store. It owns exact
 * legacy-key migration and keeps localStorage out of the new runtime path.
 */
export class UiGraphBrowserPersistence {
  readonly #store: IndexedDbWebAppBrowserStorage;
  readonly #uiGraph: UiGraph;
  readonly #legacyStorage: LegacyStorage | undefined;
  readonly #scope: WebAppBrowserStorageScope;
  readonly #now: () => number;
  readonly #onDiagnostic: (diagnostic: UiGraphBrowserPersistenceDiagnostic) => void;
  readonly #listeners = new Set<(change: WebAppBrowserStorageChange) => void>();
  readonly #warningListeners = new Set<(warning: UiGraphBrowserPersistenceWarning | undefined) => void>();
  #status: WebAppBrowserStorageStatus = { durable: false, reason: 'indexeddb-unavailable' };
  #warning: UiGraphBrowserPersistenceWarning | undefined;
  #disposeStoreSubscription: (() => void) | undefined;
  #writeQueue: Promise<unknown> = Promise.resolve();
  #ready?: Promise<WebAppBrowserStorageStatus>;
  #activeActions = 0;
  #disposeWhenIdle = false;
  #migrationPending = false;
  #useLegacyStorage = true;
  #chatWarning: UiGraphBrowserPersistenceWarning | undefined;
  #chatRevision = 0;

  constructor(uiGraph: UiGraph, options: UiGraphBrowserPersistenceOptions = {}) {
    this.#uiGraph = uiGraph;
    this.#legacyStorage = options.legacyStorage ?? getDefaultLegacyStorage();
    this.#now = options.now ?? Date.now;
    this.#onDiagnostic = options.onDiagnostic ?? defaultBrowserStorageDiagnostic;
    // Pin both stores to the mounted app without retaining the rest of its query string.
    this.#scope = getUiGraphStorageScope(uiGraph, options.location);
    this.#store = new IndexedDbWebAppBrowserStorage(options);
  }

  initialize(): Promise<WebAppBrowserStorageStatus> {
    this.#disposeWhenIdle = false;
    this.#ready = this.#enqueueWrite(() => this.#initialize());
    return this.#ready;
  }

  async #initialize(): Promise<WebAppBrowserStorageStatus> {
    this.#chatWarning = undefined;
    if (!this.#scope.origin) {
      this.#reportDiagnostic({ operation: 'open', outcome: 'fallback' });
      this.#setWarning({
        code: 'indexeddb-unavailable',
        message: 'Saved browser data is unavailable. Changes will last only until this page is closed.',
      });
      return this.#status;
    }
    this.#status = await this.#store.initialize(this.#scope);
    this.#reportDiagnostic({ operation: 'open', outcome: this.#status.durable ? 'success' : 'fallback' });
    this.#useLegacyStorage = !this.#status.durable;
    if (!this.#status.durable) {
      this.#setWarning({
        code: 'indexeddb-unavailable',
        message: 'Saved browser data is unavailable. Changes will use limited legacy storage for this page.',
      });
      return this.#status;
    }

    // Once IndexedDB is available, new writes must use it even if importing a
    // frozen legacy value fails. Reads below can still recover an exact legacy
    // record until its migration ledger entry is committed.
    this.#disposeStoreSubscription?.();
    this.#disposeStoreSubscription = this.#store.subscribe((change) => {
      if (change.namespace === 'chat-state') this.#chatRevision++;
      for (const listener of this.#listeners) listener(change);
    });
    const migratedLegacyRecords = await this.#tryMigrateLegacyRecords();
    if (migratedLegacyRecords) {
      try {
        await this.#cleanupExpiredLegacyRecords();
        this.#reportDiagnostic({ operation: 'cleanup', outcome: 'success' });
      } catch {
        this.#reportDiagnostic({ operation: 'cleanup', outcome: 'failure' });
      }
      this.#setWarning(undefined);
    }
    return this.#status;
  }

  get status(): WebAppBrowserStorageStatus {
    return this.#status;
  }

  get warning(): UiGraphBrowserPersistenceWarning | undefined {
    return this.#warning;
  }

  subscribe(listener: (change: WebAppBrowserStorageChange) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  subscribeWarning(listener: (warning: UiGraphBrowserPersistenceWarning | undefined) => void): () => void {
    this.#warningListeners.add(listener);
    return () => this.#warningListeners.delete(listener);
  }

  /** Apply a remote snapshot only if no newer edit arrived while it was loading. */
  subscribeChatState(listener: (patch: Record<string, unknown>) => void): () => void {
    const onChange = (change: WebAppBrowserStorageChange) => {
      if (change.namespace !== 'chat-state' || this.#chatWarning) return;
      const revision = this.#chatRevision;
      void this.loadChatState().then((state) => {
        if (revision !== this.#chatRevision || !this.#listeners.has(onChange) || this.#chatWarning) return;
        for (const component of this.#uiGraph.components) {
          if (component.type !== 'chat') continue;
          state[getUiGraphChatDraftStateKey(component.id)] ??= '';
          state[getUiGraphChatMessagesStateKey(component.id)] ??= [];
          state[getUiGraphChatPinsStateKey(component.id)] ??= [];
        }
        listener(state);
      });
    };
    return this.subscribe(onChange);
  }

  async loadChatState(): Promise<Record<string, unknown>> {
    await this.#writeQueue;
    try {
      return await this.#readChatState();
    } catch {
      // An empty recovery view must never replace an unreadable history or prune its response traces.
      this.#chatWarning = {
        code: 'chat-unavailable',
        message:
          'Saved chat could not be read. Your saved history is untouched. New messages and drafts will be lost on reload.',
      };
      this.#setWarning(this.#chatWarning);
      return {};
    }
  }

  async #readChatState(): Promise<Record<string, unknown>> {
    if (this.#useLegacyStorage) {
      const key = getUiGraphChatStorageKey(this.#uiGraph, this.#scope);
      const raw = key && this.#legacyStorage?.getItem(key);
      return raw == null ? {} : this.#parseLegacyChatState(raw);
    }
    let value = await this.#store.get('chat-state', CHAT_STATE_RECORD_KEY);
    if (value === undefined && !this.#store.hasDeletedRecord('chat-state', CHAT_STATE_RECORD_KEY)) {
      const legacy = await this.#loadUnmigrated(getUiGraphChatStorageKey(this.#uiGraph, this.#scope), (raw) =>
        this.#parseLegacyChatState(raw),
      );
      if (!legacy) return {};
      value = await this.#store.get('chat-state', CHAT_STATE_RECORD_KEY);
      if (value === undefined && !this.#store.hasDeletedRecord('chat-state', CHAT_STATE_RECORD_KEY)) return legacy;
    }
    if (value === undefined) return {};
    assertValidChatState(this.#uiGraph, value);
    return getUiGraphChatPersistentState(this.#uiGraph, value);
  }

  async saveChatState(state: Readonly<Record<string, unknown>>): Promise<void> {
    if (this.#chatWarning) return;
    this.#chatRevision++;
    if (this.#useLegacyStorage) {
      saveUiGraphChatPersistentState(this.#uiGraph, state, this.#legacyStorage, this.#scope);
      return;
    }
    const persistentState = getUiGraphChatPersistentState(this.#uiGraph, state);
    const value = Object.keys(persistentState).length ? cloneRivetStoredValue(persistentState) : undefined;
    await this.#enqueueCommit([{ namespace: 'chat-state', key: CHAT_STATE_RECORD_KEY, value }]);
  }

  async loadStoredValues(): Promise<RivetStoredValueRecord> {
    await this.#writeQueue;
    if (this.#useLegacyStorage) {
      return cloneRivetStoredValueRecord(
        loadUiGraphWebAppStorage(this.#uiGraph, this.#legacyStorage, this.#scope),
        'Stored Value browser snapshot',
      );
    }
    const legacyValues = await this.#loadLegacyStoredValuesIfUnmigrated();
    const snapshot = Object.fromEntries(
      (await this.#store.list('stored-values')).map(({ key, value }) => [key, value]),
    );
    if (legacyValues) {
      for (const key of Object.keys(legacyValues)) {
        if (this.#store.hasDeletedRecord('stored-values', key)) delete legacyValues[key];
      }
    }
    return cloneRivetStoredValueRecord({ ...legacyValues, ...snapshot }, 'Stored Value browser snapshot');
  }

  async loadStoredValue(key: string): Promise<RivetStoredValue | undefined> {
    await this.#writeQueue;
    if (this.#useLegacyStorage) {
      const values = await this.loadStoredValues();
      return Object.prototype.hasOwnProperty.call(values, key) ? values[key] : undefined;
    }
    const value = await this.#store.get('stored-values', key);
    if (value !== undefined || this.#store.hasDeletedRecord('stored-values', key)) return value;
    const legacyValues = await this.#loadLegacyStoredValuesIfUnmigrated();
    if (!legacyValues || !Object.prototype.hasOwnProperty.call(legacyValues, key)) return undefined;
    // A concurrent edit or deletion during import takes precedence over the legacy copy.
    const current = await this.#store.get('stored-values', key);
    if (current !== undefined || this.#store.hasDeletedRecord('stored-values', key)) return current;
    return legacyValues[key];
  }

  /** Keep an action's store alive across preview unmount and serialize durable writes per scope. */
  async runStorageAction<T>(signal: AbortSignal, run: (commit: CommitStoredValues) => Promise<T>): Promise<T> {
    signal.throwIfAborted();
    const key = serializeWebAppBrowserStorageScope(this.#scope);
    const actions = storageActions.get(key) ?? { active: 0, next: 0, applied: new Map<string, number>() };
    storageActions.set(key, actions);
    const number = ++actions.next;
    actions.active++;
    this.#activeActions++;
    // A cancelled runner may never settle. Release its lease even in that case.
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      signal.removeEventListener('abort', release);
      if (--actions.active === 0) storageActions.delete(key);
      if (--this.#activeActions === 0 && this.#disposeWhenIdle) this.dispose();
    };
    signal.addEventListener('abort', release, { once: true });
    try {
      // Reserve the action number before a detached preview opens its store.
      // A newer inline action may finish while this one is still initializing.
      await (this.#ready ?? this.initialize());
      signal.throwIfAborted();
      return await run(async (patch, commitSignal = signal) => {
        signal.throwIfAborted();
        await applyUiGraphWebAppStorageActionPatchAsync(patch, number, actions.applied, (applicable) =>
          this.applyStoredValuePatch(applicable, { requireDurable: true, signal: commitSignal }),
        );
      });
    } finally {
      release();
    }
  }

  async applyStoredValuePatch(
    patch: Readonly<Record<string, unknown>>,
    options: WebAppBrowserStorageCommitOptions = {},
  ): Promise<void> {
    options.signal?.throwIfAborted();
    const portablePatch = cloneRivetStoredValueRecord(patch, 'Stored Value browser patch');
    if (this.#useLegacyStorage) {
      const legacyKey = getUiGraphWebAppStorageKey(this.#uiGraph, this.#scope);
      if (!legacyKey || !this.#legacyStorage) throw new Error('Browser storage is unavailable for this web app.');
      // Keep the fallback read/merge/write synchronous so another action cannot read a stale snapshot.
      let current: RivetStoredValueRecord;
      try {
        const raw = this.#legacyStorage.getItem(legacyKey);
        current = raw == null ? {} : parseLegacyStoredValues(raw);
      } catch {
        throw new Error('Existing browser storage could not be read safely. No changes were saved.');
      }
      this.#legacyStorage.setItem(legacyKey, JSON.stringify({ ...current, ...portablePatch }));
      return;
    }
    await this.#enqueueCommit(
      Object.entries(portablePatch).map(([key, value]) => ({ key, namespace: 'stored-values', value })),
      options,
    );
  }

  async loadResponseTrace(componentId: string, traceId: string): Promise<AgentResponseTrace | undefined> {
    if (!this.#isResponseInspectionEnabled(componentId)) return undefined;
    await this.#writeQueue;
    if (this.#useLegacyStorage) {
      return loadUiGraphResponseTrace(this.#uiGraph, componentId, traceId, this.#legacyStorage, this.#scope);
    }
    const traces = await this.#loadResponseTraces(componentId);
    return traces.find((trace) => trace.traceId === traceId);
  }

  async saveResponseTrace(componentId: string, trace: AgentResponseTrace): Promise<void> {
    if (this.#chatWarning || !isAgentResponseTrace(trace) || !this.#isResponseInspectionEnabled(componentId)) return;
    if (this.#useLegacyStorage) {
      return saveUiGraphResponseTrace(this.#uiGraph, componentId, trace, this.#legacyStorage, this.#scope);
    }
    await this.#enqueueWrite(async () => {
      const traces = (await this.#loadResponseTraces(componentId)).filter(
        (candidate) => candidate.traceId !== trace.traceId,
      );
      traces.push(trace);
      await this.#saveResponseTraces(componentId, traces.slice(-RESPONSE_TRACE_LIMIT));
    }).catch(() => {
      // Response inspection is optional. A damaged trace must not discard a successful action.
      this.#reportDiagnostic({ operation: 'write', outcome: 'failure' });
      if (!this.#warning) {
        this.#setWarning({ code: 'trace-unavailable', message: 'Could not save response details for inspection.' });
      }
    });
  }

  async pruneResponseTraces(state: Readonly<Record<string, unknown>>): Promise<void> {
    if (this.#chatWarning) return;
    if (this.#useLegacyStorage)
      return pruneUiGraphResponseTraces(this.#uiGraph, state, this.#legacyStorage, this.#scope);
    await this.#enqueueWrite(async () => {
      for (const component of this.#uiGraph.components) {
        if (component.type !== 'chat') continue;
        const traces = await this.#loadResponseTraces(component.id);
        if (!traces.length) continue;
        const referenced =
          component.allowResponseInspection === true
            ? new Set(
                getUiGraphChatMessages(component.id, state).flatMap((message) =>
                  typeof message.responseTraceId === 'string' ? [message.responseTraceId] : [],
                ),
              )
            : new Set<string>();
        const retained = traces.filter((trace) => referenced.has(trace.traceId));
        if (retained.length !== traces.length) await this.#saveResponseTraces(component.id, retained);
      }
    });
  }

  reportTransportIncompatibility(message: string): void {
    this.#reportDiagnostic({ operation: 'transport', outcome: 'failure' });
    if (this.#warning && this.#warning.code !== 'transport-incompatible') return;
    this.#setWarning({ code: 'transport-incompatible', message });
  }

  clearTransportIncompatibility(): void {
    if (this.#warning?.code === 'transport-incompatible') {
      this.#setWarning(undefined);
    }
  }

  async estimateUsage(): Promise<{ quota?: number; usage?: number }> {
    return await this.#store.estimateUsage();
  }

  dispose(): void {
    this.#listeners.clear();
    this.#warningListeners.clear();
    if (this.#activeActions) {
      this.#disposeWhenIdle = true;
      return;
    }
    this.#ready = undefined;
    // Detach the UI immediately but finish writes already accepted for this scope before closing IndexedDB.
    void this.#enqueueWrite(() => {
      this.#disposeStoreSubscription?.();
      this.#disposeStoreSubscription = undefined;
      this.#store.dispose();
    });
  }

  async #loadResponseTraces(componentId: string): Promise<AgentResponseTrace[]> {
    const value = await this.#store.get('response-traces', componentId);
    return Array.isArray(value) ? value.filter(isAgentResponseTrace).slice(-RESPONSE_TRACE_LIMIT) : [];
  }

  async #saveResponseTraces(componentId: string, traces: AgentResponseTrace[]): Promise<void> {
    const value = traces.length ? cloneRivetStoredValue(traces) : undefined;
    await this.#persist([{ namespace: 'response-traces', key: componentId, value }]);
  }

  #isResponseInspectionEnabled(componentId: string): boolean {
    return this.#uiGraph.components.some(
      (component) =>
        component.type === 'chat' && String(component.id) === componentId && component.allowResponseInspection === true,
    );
  }

  #enqueueWrite<T>(operation: () => Promise<T> | T): Promise<T> {
    const result = this.#writeQueue.then(operation);
    this.#writeQueue = result.catch(() => undefined);
    return result;
  }

  #enqueueCommit(
    changes: WebAppBrowserStorageBatchChange[],
    options: WebAppBrowserStorageCommitOptions = {},
  ): Promise<void> {
    return this.#enqueueWrite(async () => {
      if (this.#migrationPending) await this.#tryMigrateLegacyRecords();
      await this.#persist(changes, options);
    });
  }

  async #tryMigrateLegacyRecords(): Promise<boolean> {
    try {
      if (!(await this.#migrateLegacyRecords())) {
        this.#migrationPending = false;
        this.#reportDiagnostic({ operation: 'migration', outcome: 'success' });
        if (this.#warning?.code === 'migration-failed') this.#setWarning(undefined);
        return true;
      }
    } catch {
      // The original localStorage value remains untouched. New writes still use IndexedDB.
    }
    this.#reportMigrationFailure(
      'Existing browser data could not be migrated safely. Rivet kept the original copy and will try again later.',
    );
    return false;
  }

  #reportMigrationFailure(message: string): void {
    this.#migrationPending = true;
    this.#reportDiagnostic({ operation: 'migration', outcome: 'failure' });
    this.#setWarning({ code: 'migration-failed', message });
  }

  #parseLegacyChatState(raw: string): Record<string, unknown> {
    const value: unknown = JSON.parse(raw);
    assertValidChatState(this.#uiGraph, value);
    return getUiGraphChatPersistentState(this.#uiGraph, value);
  }

  #loadLegacyStoredValuesIfUnmigrated(): Promise<RivetStoredValueRecord | undefined> {
    return this.#loadUnmigrated(getUiGraphWebAppStorageKey(this.#uiGraph, this.#scope), parseLegacyStoredValues);
  }

  async #loadUnmigrated<T>(
    legacyKey: string | undefined,
    parse: (raw: string) => Record<string, T>,
  ): Promise<Record<string, T> | undefined> {
    if (!this.#legacyStorage || !legacyKey) return undefined;
    try {
      if (await this.#store.getMigration(legacyKey)) return undefined;
      const raw = this.#legacyStorage.getItem(legacyKey);
      if (raw == null) return undefined;
      const record = parse(raw);
      await this.#enqueueWrite(() => this.#tryMigrateLegacyRecords());
      return record;
    } catch {
      this.#reportMigrationFailure('Existing browser data could not be read safely. Rivet will try again later.');
      return undefined;
    }
  }

  async #migrateLegacyRecords(): Promise<boolean> {
    const legacyStorage = this.#legacyStorage;
    if (!legacyStorage) return false;
    let hasUnmigratedLegacyRecords = false;
    const now = this.#now();
    const migrations: Array<{
      key: string;
      legacyKey: string | undefined;
      namespace: 'chat-state' | 'response-traces' | 'stored-values';
      parse(raw: string): WebAppBrowserStorageBatchChange[];
    }> = [
      {
        key: CHAT_STATE_RECORD_KEY,
        legacyKey: getUiGraphChatStorageKey(this.#uiGraph, this.#scope),
        namespace: 'chat-state',
        parse: (raw) => {
          const state = this.#parseLegacyChatState(raw);
          return Object.keys(state).length > 0
            ? [{ key: CHAT_STATE_RECORD_KEY, namespace: 'chat-state', value: cloneRivetStoredValue(state) }]
            : [];
        },
      },
      {
        key: 'legacy-snapshot',
        legacyKey: getUiGraphWebAppStorageKey(this.#uiGraph, this.#scope),
        namespace: 'stored-values',
        parse: (raw) =>
          Object.entries(parseLegacyStoredValues(raw)).map(([key, value]) => ({
            key,
            namespace: 'stored-values' as const,
            value,
          })),
      },
      ...this.#uiGraph.components.flatMap((component) =>
        component.type !== 'chat'
          ? []
          : [
              {
                key: String(component.id),
                legacyKey: getUiGraphResponseTraceStorageKey(this.#uiGraph, String(component.id), this.#scope),
                namespace: 'response-traces' as const,
                parse: (raw: string) => {
                  const value: unknown = JSON.parse(raw);
                  if (!Array.isArray(value) || !value.every(isAgentResponseTrace)) {
                    throw new Error('Legacy Chat response traces are invalid.');
                  }
                  const traces = value.slice(-RESPONSE_TRACE_LIMIT);
                  return traces.length > 0
                    ? [
                        {
                          key: String(component.id),
                          namespace: 'response-traces' as const,
                          value: cloneRivetStoredValue(traces),
                        },
                      ]
                    : [];
                },
              },
            ],
      ),
    ];

    for (const migration of migrations) {
      if (!migration.legacyKey || (await this.#store.getMigration(migration.legacyKey))) continue;
      let parsed: WebAppBrowserStorageBatchChange[];
      try {
        const raw = legacyStorage.getItem(migration.legacyKey);
        if (raw == null) continue;
        parsed = migration.parse(raw);
      } catch {
        hasUnmigratedLegacyRecords = true;
        continue;
      }
      if (!(await this.#store.importMissing(parsed))) {
        hasUnmigratedLegacyRecords = true;
        continue;
      }
      await this.#store.recordMigration({
        cleanupAfter: now + RIVET_WEB_APP_LEGACY_RETENTION_MS,
        completedAt: now,
        key: migration.key,
        legacyKey: migration.legacyKey,
        namespace: migration.namespace,
      });
    }
    return hasUnmigratedLegacyRecords;
  }

  async #cleanupExpiredLegacyRecords(): Promise<void> {
    if (!this.#legacyStorage) return;
    const now = this.#now();
    for (const migration of await this.#store.listMigrations()) {
      if (migration.cleanupAfter <= now) this.#legacyStorage.removeItem(migration.legacyKey);
    }
  }

  async #persist(
    changes: WebAppBrowserStorageBatchChange[],
    options: WebAppBrowserStorageCommitOptions = {},
  ): Promise<void> {
    const { requireDurable } = options;
    try {
      const result = await this.#store.commitBatch(changes, options);
      if (!result.durable || result.hasMemoryOnlyRecords) {
        this.#reportDiagnostic({ operation: 'write', outcome: 'failure' });
        this.#status = { durable: false, reason: 'write-failed' };
        const warning: UiGraphBrowserPersistenceWarning = {
          code: 'persistence-failed',
          message: 'Some browser data exists only in memory and will not survive a reload.',
        };
        this.#setWarning(warning);
        if (requireDurable && !result.durable) throw new Error(warning.message);
      } else {
        this.#status = { durable: true };
        if (this.#warning?.code === 'persistence-failed' || this.#warning?.code === 'quota-exhausted') {
          this.#setWarning(undefined);
        }
      }
    } catch (error) {
      if (error instanceof WebAppBrowserStoragePersistenceError) {
        this.#reportDiagnostic({ operation: 'write', outcome: 'failure' });
        this.#status = { durable: false, reason: 'write-failed' };
        const warning: UiGraphBrowserPersistenceWarning = isQuotaExceededError(error)
          ? {
              code: 'quota-exhausted',
              message: requireDurable
                ? 'Browser storage is full. The Stored Values were left unchanged.'
                : 'Browser storage is full. Changes will last only until this page is closed.',
            }
          : { code: 'persistence-failed', message: error.message };
        this.#setWarning(warning);
        if (requireDurable) throw new Error(warning.message, { cause: error });
        return;
      }
      throw error;
    }
  }

  #reportDiagnostic(diagnostic: UiGraphBrowserPersistenceDiagnostic): void {
    try {
      this.#onDiagnostic(diagnostic);
    } catch {
      // Diagnostics must never affect browser persistence.
    }
  }

  #setWarning(warning: UiGraphBrowserPersistenceWarning | undefined): void {
    warning ??= this.#chatWarning;
    if (this.#warning?.code === warning?.code && this.#warning?.message === warning?.message) return;
    this.#warning = warning;
    for (const listener of this.#warningListeners) listener(warning);
  }
}

function parseLegacyStoredValues(raw: string): RivetStoredValueRecord {
  return cloneRivetStoredValueRecord(JSON.parse(raw) as Record<string, unknown>, 'Legacy Stored Value snapshot');
}

function defaultBrowserStorageDiagnostic(diagnostic: UiGraphBrowserPersistenceDiagnostic): void {
  globalThis.console?.debug?.('[rivet-web-app-storage]', diagnostic);
}

function isQuotaExceededError(error: unknown): boolean {
  let current = error;
  for (let depth = 0; depth < 4 && current instanceof Error; depth += 1) {
    if (current.name === 'QuotaExceededError') return true;
    current = current.cause;
  }
  return false;
}

function getDefaultLegacyStorage(): LegacyStorage | undefined {
  try {
    return globalThis.localStorage ?? globalThis.window?.localStorage;
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertValidChatState(uiGraph: UiGraph, value: unknown): asserts value is Record<string, unknown> {
  if (!isRecord(value)) throw new Error('Chat state must be a JSON object.');
  for (const component of uiGraph.components) {
    if (component.type !== 'chat') continue;
    const draft = value[getUiGraphChatDraftStateKey(component.id)];
    const messages = value[getUiGraphChatMessagesStateKey(component.id)];
    const pins = value[getUiGraphChatPinsStateKey(component.id)];
    if (draft !== undefined && typeof draft !== 'string') {
      throw new Error('Chat draft is invalid.');
    }
    if (messages !== undefined && (!Array.isArray(messages) || !messages.every(isValidChatMessage))) {
      throw new Error('Chat messages are invalid.');
    }
    if (
      pins !== undefined &&
      (!Array.isArray(pins) || !pins.every((pin) => typeof pin === 'number' && Number.isSafeInteger(pin) && pin >= 0))
    ) {
      throw new Error('Chat pins are invalid.');
    }
  }
}

function isValidChatMessage(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return (
    (value.role === 'user' || value.role === 'assistant') &&
    typeof value.content === 'string' &&
    (value.timestamp === undefined || typeof value.timestamp === 'string') &&
    (value.responseTraceId === undefined || typeof value.responseTraceId === 'string')
  );
}
