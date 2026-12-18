import { strict as assert } from 'node:assert';
import { describe, it, type TestContext } from 'node:test';
import 'fake-indexeddb/auto';
import {
  getUiGraphChatDraftStateKey,
  getUiGraphChatMessagesStateKey,
  getUiGraphChatPinsStateKey,
  type UiComponentId,
  type UiGraph,
  type UiGraphId,
} from '../../src/model/UiGraph.js';
import {
  getUiGraphChatStorageKey,
  getUiGraphWebAppStorageKey,
  getUiGraphResponseTraceStorageKey,
} from '../../src/model/UiGraphBrowserRuntime.js';
import type { AgentResponseTrace } from '../../src/model/AgentResponseTrace.js';
import { UiGraphBrowserPersistence } from '../../src/model/UiGraphIndexedDbPersistence.js';
import {
  IndexedDbWebAppBrowserStorage,
  RIVET_WEB_APP_BROWSER_STORAGE_CHUNK_BYTES,
  RIVET_WEB_APP_LEGACY_RETENTION_MS,
  serializeWebAppBrowserStorageScope,
} from '../../src/model/WebAppBrowserStorage.js';

const scope = { origin: 'https://example.test', pathname: '/apps/chat/', uiGraphId: 'chat-app' };

describe('IndexedDbWebAppBrowserStorage', () => {
  it('round-trips chunked Unicode JSON, replaces generations, and deletes records', async () => {
    const databaseName = uniqueDatabaseName();
    const writer = new IndexedDbWebAppBrowserStorage({ databaseName, indexedDB });
    const reader = new IndexedDbWebAppBrowserStorage({ databaseName, indexedDB });
    await writer.initialize(scope);
    await reader.initialize(scope);
    const largeValue = { text: `start-${'🙂'.repeat(RIVET_WEB_APP_BROWSER_STORAGE_CHUNK_BYTES)}-end` };

    await writer.set('stored-values', 'values', largeValue);
    assert.deepEqual(await reader.get('stored-values', 'values'), largeValue);

    await writer.set('stored-values', 'values', { text: 'replacement' });
    const freshReader = new IndexedDbWebAppBrowserStorage({ databaseName, indexedDB });
    await freshReader.initialize(scope);
    assert.deepEqual(await freshReader.get('stored-values', 'values'), { text: 'replacement' });

    await writer.delete('stored-values', 'values');
    const deletedReader = new IndexedDbWebAppBrowserStorage({ databaseName, indexedDB });
    await deletedReader.initialize(scope);
    assert.equal(await deletedReader.get('stored-values', 'values'), undefined);

    writer.dispose();
    reader.dispose();
    freshReader.dispose();
    deletedReader.dispose();
  });

  it('serializes concurrent writes and returns monotonically increasing revisions', async () => {
    const storage = new IndexedDbWebAppBrowserStorage({
      databaseName: uniqueDatabaseName(),
      indexedDB,
      now: () => 10,
    });
    await storage.initialize(scope);

    const [first, second, third] = await Promise.all([
      storage.set('stored-values', 'values', { sequence: 1 }),
      storage.set('stored-values', 'values', { sequence: 2 }),
      storage.set('stored-values', 'values', { sequence: 3 }),
    ]);

    assert.ok(first.revision < second.revision && second.revision < third.revision);
    assert.deepEqual(await storage.get('stored-values', 'values'), { sequence: 3 });
    storage.dispose();
  });
  it('allocates newer revisions across tabs even when their clocks collide', async () => {
    const databaseName = uniqueDatabaseName();
    const noBroadcast = () => {
      throw new Error('BroadcastChannel unavailable');
    };
    const first = new IndexedDbWebAppBrowserStorage({
      broadcastChannelFactory: noBroadcast,
      databaseName,
      indexedDB,
      now: () => 10,
    });
    const second = new IndexedDbWebAppBrowserStorage({
      broadcastChannelFactory: noBroadcast,
      databaseName,
      indexedDB,
      now: () => 10,
    });
    await first.initialize(scope);
    await second.initialize(scope);

    const firstCommit = await first.set('stored-values', 'shared', { writer: 'first' });
    const secondCommit = await second.set('stored-values', 'shared', { writer: 'second' });

    assert.ok(secondCommit.revision > firstCommit.revision);
    const reader = new IndexedDbWebAppBrowserStorage({ databaseName, indexedDB });
    await reader.initialize(scope);
    assert.deepEqual(await reader.get('stored-values', 'shared'), { writer: 'second' });

    first.dispose();
    second.dispose();
    reader.dispose();
  });

  it('commits a multi-record batch and rejects non-portable JSON before writing', async () => {
    const storage = new IndexedDbWebAppBrowserStorage({ databaseName: uniqueDatabaseName(), indexedDB });
    await storage.initialize(scope);
    await storage.commitBatch([
      { key: 'state', namespace: 'chat-state', value: { draft: 'hello' } },
      { key: 'values', namespace: 'stored-values', value: { count: 2 } },
    ]);
    assert.deepEqual(await storage.get('chat-state', 'state'), { draft: 'hello' });
    assert.deepEqual(await storage.get('stored-values', 'values'), { count: 2 });

    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    await assert.rejects(storage.set('stored-values', 'invalid', cyclic as never), /portable|cycles/i);
    assert.equal(await storage.get('stored-values', 'invalid'), undefined);
    storage.dispose();
  });

  it('keeps the entire previous snapshot if the second metadata write throws', async (t) => {
    const databaseName = uniqueDatabaseName();
    const storage = new IndexedDbWebAppBrowserStorage({ databaseName });
    t.after(() => storage.dispose());
    await storage.initialize(scope);
    const batch = (value: number) => ['a', 'b'].map((key) => ({ namespace: 'stored-values' as const, key, value }));
    await storage.commitBatch(batch(1));

    const put = IDBObjectStore.prototype.put;
    t.mock.method(IDBObjectStore.prototype, 'put', function (this: IDBObjectStore, value: { key?: string }) {
      if (this.name === 'metadata' && value.key === 'b') throw new DOMException('Full', 'QuotaExceededError');
      return put.call(this, value);
    });
    await assert.rejects(storage.commitBatch(batch(2)), /could not be saved/);
    assert.equal(await storage.get('stored-values', 'a'), 2);
    const reader = new IndexedDbWebAppBrowserStorage({ databaseName });
    t.after(() => reader.dispose());
    await reader.initialize(scope);
    assert.deepEqual(await reader.list('stored-values'), [
      { key: 'a', value: 1 },
      { key: 'b', value: 1 },
    ]);
  });

  it('does not cache a stale read over a concurrent save or reuse cached values after disposal', async (t) => {
    const databaseName = uniqueDatabaseName();
    const writer = new IndexedDbWebAppBrowserStorage({ databaseName });
    const reader = new IndexedDbWebAppBrowserStorage({ databaseName });
    t.after(() => writer.dispose());
    t.after(() => reader.dispose());
    await writer.initialize(scope);
    await writer.set('stored-values', 'page', 1);
    await reader.initialize(scope);
    const [value] = await Promise.all([reader.get('stored-values', 'page'), reader.set('stored-values', 'page', 2)]);
    assert.equal(value, 2);
    assert.equal(await reader.get('stored-values', 'page'), 2);
    await writer.set('stored-values', 'other', 'before');
    const pending = Promise.all([reader.get('stored-values', 'other'), reader.list('stored-values')]);
    reader.dispose();
    await pending;
    await writer.set('stored-values', 'page', 3);
    await writer.set('stored-values', 'other', 'after');
    await reader.initialize(scope);
    assert.equal(await reader.get('stored-values', 'page'), 3);
    assert.equal(await reader.get('stored-values', 'other'), 'after');
  });

  it('invalidates only tabs sharing the same storage scope', async () => {
    FakeBroadcastChannel.reset();
    const options = {
      broadcastChannelFactory: (name: string) => new FakeBroadcastChannel(name) as unknown as BroadcastChannel,
      databaseName: uniqueDatabaseName(),
      indexedDB,
    };
    const first = new IndexedDbWebAppBrowserStorage(options);
    const second = new IndexedDbWebAppBrowserStorage(options);
    const story = new IndexedDbWebAppBrowserStorage(options);
    await first.initialize(scope);
    await second.initialize(scope);
    await story.initialize({ ...scope, storageScope: 'story' });
    const changes: string[] = [];
    second.subscribe((change) => changes.push(`${change.namespace}:${change.key}`));

    await story.set('stored-values', 'story-only', { version: 2 });
    await first.set('stored-values', 'values', { version: 1 });
    await waitFor(() => changes.includes('stored-values:values'));
    assert.deepEqual(changes, ['stored-values:values']);
    assert.deepEqual(await second.get('stored-values', 'values'), { version: 1 });
    assert.deepEqual(await story.list('stored-values'), [{ key: 'story-only', value: { version: 2 } }]);

    first.dispose();
    second.dispose();
    story.dispose();
    FakeBroadcastChannel.reset();
  });

  it('lists independent Stored Value records and keeps tombstones out of snapshots', async () => {
    const storage = new IndexedDbWebAppBrowserStorage({ databaseName: uniqueDatabaseName(), indexedDB });
    await storage.initialize(scope);
    await storage.commitBatch([
      { key: 'alpha', namespace: 'stored-values', value: { size: 1 } },
      { key: 'beta', namespace: 'stored-values', value: ['b'] },
    ]);
    assert.deepEqual(await storage.list('stored-values'), [
      { key: 'alpha', value: { size: 1 } },
      { key: 'beta', value: ['b'] },
    ]);
    await storage.delete('stored-values', 'alpha');
    assert.deepEqual(await storage.list('stored-values'), [{ key: 'beta', value: ['b'] }]);
    assert.equal(await storage.get('stored-values', 'alpha'), undefined);
    storage.dispose();
  });

  it('keeps failed durable writes readable from the current page memory mirror', async () => {
    const storage = new IndexedDbWebAppBrowserStorage({ indexedDB: null });
    assert.deepEqual(await storage.initialize(scope), {
      durable: false,
      reason: 'indexeddb-unavailable',
    });

    await assert.rejects(storage.set('stored-values', 'memory-only', { retained: true }), /could not be saved/i);
    assert.deepEqual(await storage.get('stored-values', 'memory-only'), { retained: true });
    assert.equal(storage.hasMemoryOnlyRecord('stored-values', 'memory-only'), true);
    assert.deepEqual(await storage.list('stored-values'), [{ key: 'memory-only', value: { retained: true } }]);
    storage.dispose();
  });
  it('keeps a failed local write visible when another tab publishes the same key', async () => {
    FakeBroadcastChannel.reset();
    const databaseName = uniqueDatabaseName();
    const channelFactory = (name: string) => new FakeBroadcastChannel(name) as unknown as BroadcastChannel;
    const local = new IndexedDbWebAppBrowserStorage({
      broadcastChannelFactory: channelFactory,
      databaseName,
      indexedDB: null,
    });
    const remote = new IndexedDbWebAppBrowserStorage({
      broadcastChannelFactory: channelFactory,
      databaseName,
      indexedDB,
    });
    await local.initialize(scope);
    await remote.initialize(scope);

    await assert.rejects(local.set('stored-values', 'shared', { source: 'local-memory' }), /could not be saved/i);
    await remote.set('stored-values', 'shared', { source: 'remote-durable' });
    await new Promise((resolve) => setTimeout(resolve, 0));

    assert.deepEqual(await local.get('stored-values', 'shared'), { source: 'local-memory' });
    assert.deepEqual(await remote.get('stored-values', 'shared'), { source: 'remote-durable' });
    local.dispose();
    remote.dispose();
    FakeBroadcastChannel.reset();
  });
});

describe('UiGraphBrowserPersistence URL scopes', () => {
  it('preserves existing IndexedDB and legacy keys when storageScope is omitted or empty', () => {
    const uiGraph = makeChatGraph();
    const original = 'https%3A%2F%2Fexample.test:%2Fapps%2Fchat:chat-app';
    assert.equal(serializeWebAppBrowserStorageScope(scope), original);
    for (const search of [undefined, '', '?story=1', '?storageScope=']) {
      const location = { origin: scope.origin, pathname: scope.pathname, search };
      assert.equal(getUiGraphChatStorageKey(uiGraph, location), `rivet-web-app-chat-state:v1:${original}`);
      assert.equal(getUiGraphWebAppStorageKey(uiGraph, location), `rivet-web-app-storage:v1:${original}`);
      assert.equal(
        getUiGraphResponseTraceStorageKey(uiGraph, 'chat', location),
        `rivet-web-app-response-traces:v1:${original}:chat`,
      );
    }
  });

  it('appends only the first decoded storageScope as a separate segment', () => {
    const uiGraph = makeChatGraph();
    const key = (search: string) => getUiGraphChatStorageKey(uiGraph, { ...scope, search });
    assert.equal(key('?storageScope=a%3Ab%2Fc&storageScope=other'), `${key('')}:a%3Ab%2Fc`);
    assert.notEqual(key('?storageScope=a%253Ab'), key('?storageScope=a%3Ab'));
  });

  it('finishes pending saves in the original story when the renderer unmounts', async (t) => {
    const { open, chatId } = createChatBrowser(t);
    const location = new URL('/apps/chat?storageScope=one', scope.origin);
    const first = await open(location);
    const draft = getUiGraphChatDraftStateKey(chatId);
    const pending = Promise.all([
      first.saveChatState({ [draft]: 'earlier' }),
      first.saveChatState({ [draft]: 'last edit' }),
      first.applyStoredValuePatch({ page: 8 }, { requireDurable: true }),
    ]);
    location.search = '?storageScope=two';
    first.dispose();
    await pending;

    const other = await open(location);
    assert.deepEqual(await other.loadChatState(), {});
    assert.deepEqual(await other.loadStoredValues(), {});

    location.search = '?storageScope=one';
    const reopened = await open(location);
    assert.deepEqual(await reopened.loadChatState(), { [draft]: 'last edit' });
    assert.deepEqual(await reopened.loadStoredValues(), { page: 8 });
  });

  it('shares action ordering across remounts and keeps the original store alive through the last write', async (t) => {
    const { open, chatId } = createChatBrowser(t);
    const location = new URL('/apps/chat?storageScope=one', scope.origin);
    const first = await open(location);
    const signal = new AbortController().signal;
    await first.runStorageAction(signal, async (older) => {
      first.dispose();
      const remounted = await open(location);
      await remounted.runStorageAction(signal, (newer) => newer({ page: 8 }));
      await older({ page: 5, chapter: 2 });
      await first.saveResponseTrace(chatId, makeResponseTrace('late'));
    });
    const reader = await open(location);
    assert.deepEqual(await reader.loadStoredValues(), { page: 8, chapter: 2 });
    assert.equal((await reader.loadResponseTrace(chatId, 'late'))?.traceId, 'late');
  });

  it('reads edits already queued by this renderer before a refresh or action', async (t) => {
    const { open, chatId } = createChatBrowser(t);
    const app = await open(new URL('/apps/chat?storageScope=one', scope.origin));
    const draft = getUiGraphChatDraftStateKey(chatId);
    await app.saveChatState({ [draft]: 'before' });
    await app.applyStoredValuePatch({ page: 1 });
    const [, , chat, page, snapshot] = await Promise.all([
      app.saveChatState({ [draft]: 'after' }),
      app.applyStoredValuePatch({ page: 2 }),
      app.loadChatState(),
      app.loadStoredValue('page'),
      app.loadStoredValues(),
    ]);
    assert.equal(chat[draft], 'after');
    assert.equal(page, 2);
    assert.deepEqual(snapshot, { page: 2 });
  });

  it('isolates Chat, traces and Stored Values through fallback, migration and reload', async (t) => {
    const { open, chatId } = createChatBrowser(t);
    const state = {
      [getUiGraphChatDraftStateKey(chatId)]: 'draft',
      [getUiGraphChatMessagesStateKey(chatId)]: [
        { role: 'user', content: 'Question' },
        { role: 'assistant', content: 'Answer', responseTraceId: 'trace' },
      ],
      [getUiGraphChatPinsStateKey(chatId)]: [1],
    };
    const url = new URL('/apps/chat/?storageScope=book%2F1', scope.origin);
    const fallback = await open(url, null);
    url.search = '?storageScope=book/2';
    await fallback.saveChatState(state);
    await fallback.saveResponseTrace(chatId, makeResponseTrace('trace'));
    await fallback.applyStoredValuePatch({ page: 5 });

    const other = await open(url);
    assert.deepEqual(await other.loadChatState(), {});
    assert.equal(await other.loadResponseTrace(chatId, 'trace'), undefined);
    assert.deepEqual(await other.loadStoredValues(), {});
    await other.applyStoredValuePatch({ page: 9 });

    const first = await open(new URL('/apps/chat?lang=en&storageScope=book/1', scope.origin));
    assert.deepEqual(await first.loadChatState(), state);
    await first.pruneResponseTraces(state);
    assert.equal((await first.loadResponseTrace(chatId, 'trace'))?.traceId, 'trace');
    assert.equal(await first.loadStoredValue('page'), 5);
    const reloaded = await open(url);
    assert.deepEqual(await reloaded.loadStoredValues(), { page: 9 });

    const unscoped = await open(new URL('/apps/chat', scope.origin));
    assert.deepEqual(await unscoped.loadChatState(), {});
    assert.equal(await unscoped.loadStoredValue('page'), undefined);
    assert.equal(await unscoped.loadResponseTrace(chatId, 'trace'), undefined);
    await first.pruneResponseTraces({});
    assert.equal(await first.loadResponseTrace(chatId, 'trace'), undefined);
  });
});

describe('UiGraphBrowserPersistence legacy migration', () => {
  it('imports exact Rivet-owned keys once and retains the frozen rollback copy for 30 days', async () => {
    const databaseName = uniqueDatabaseName();
    const uiGraph = makeChatGraph();
    const location = { origin: scope.origin, pathname: scope.pathname };
    const legacy = createMemoryStorage();
    const chatKey = getUiGraphChatStorageKey(uiGraph, location)!;
    const valuesKey = getUiGraphWebAppStorageKey(uiGraph, location)!;
    const draftKey = getUiGraphChatDraftStateKey('chat');
    const messagesKey = getUiGraphChatMessagesStateKey('chat');
    legacy.setItem(chatKey, JSON.stringify({ [draftKey]: 'draft', [messagesKey]: [{ role: 'user', content: 'Hi' }] }));
    legacy.setItem(valuesKey, JSON.stringify({ profile: { name: 'Ada' } }));
    legacy.setItem('host-site-data', 'keep me');

    const first = new UiGraphBrowserPersistence(uiGraph, {
      databaseName,
      indexedDB,
      legacyStorage: legacy,
      location,
      now: () => 1_000,
    });
    assert.deepEqual(await first.initialize(), { durable: true });
    assert.equal((await first.loadChatState())[draftKey], 'draft');
    assert.deepEqual(await first.loadStoredValues(), { profile: { name: 'Ada' } });
    assert.ok(legacy.getItem(chatKey));
    assert.ok(legacy.getItem(valuesKey));
    first.dispose();

    legacy.setItem(chatKey, JSON.stringify({ [draftKey]: 'older rollback value' }));
    const afterDeadline = new UiGraphBrowserPersistence(uiGraph, {
      databaseName,
      indexedDB,
      legacyStorage: legacy,
      location,
      now: () => 1_001 + RIVET_WEB_APP_LEGACY_RETENTION_MS,
    });
    await afterDeadline.initialize();
    assert.equal((await afterDeadline.loadChatState())[draftKey], 'draft');
    assert.equal(legacy.getItem(chatKey), null);
    assert.equal(legacy.getItem(valuesKey), null);
    assert.equal(legacy.getItem('host-site-data'), 'keep me');
    afterDeadline.dispose();
  });

  it('recovers an unrecorded legacy Chat and Stored Value once, then keeps IndexedDB authoritative', async () => {
    const databaseName = uniqueDatabaseName();
    const uiGraph = makeChatGraph();
    const location = { origin: scope.origin, pathname: '/apps/recover-pending-legacy' };
    const legacy = createMemoryStorage();
    const chatKey = getUiGraphChatStorageKey(uiGraph, location)!;
    const valuesKey = getUiGraphWebAppStorageKey(uiGraph, location)!;
    const draftKey = getUiGraphChatDraftStateKey('chat');
    const persistence = new UiGraphBrowserPersistence(uiGraph, {
      databaseName,
      indexedDB,
      legacyStorage: legacy,
      location,
    });
    await persistence.initialize();

    legacy.setItem(chatKey, JSON.stringify({ [draftKey]: 'legacy draft' }));
    legacy.setItem(valuesKey, JSON.stringify({ profile: { name: 'Ada' } }));
    assert.equal((await persistence.loadChatState())[draftKey], 'legacy draft');
    assert.deepEqual(await persistence.loadStoredValue('profile'), { name: 'Ada' });

    legacy.setItem(chatKey, JSON.stringify({ [draftKey]: 'stale legacy draft' }));
    legacy.setItem(valuesKey, JSON.stringify({ profile: { name: 'Legacy value' } }));
    await persistence.applyStoredValuePatch({ profile: { name: 'Grace' } });

    assert.equal((await persistence.loadChatState())[draftKey], 'legacy draft');
    assert.deepEqual(await persistence.loadStoredValue('profile'), { name: 'Grace' });
    assert.deepEqual(JSON.parse(legacy.getItem(valuesKey)!), { profile: { name: 'Legacy value' } });
    persistence.dispose();
  });
  it('keeps deletions authoritative when a legacy draft and snapshot appear later', async (t) => {
    const { open, uiGraph, chatId, legacyStorage, databaseName } = createChatBrowser(t);
    const location = new URL('/apps/chat', scope.origin);
    const store = new IndexedDbWebAppBrowserStorage({ databaseName });
    await store.initialize(scope);
    await store.delete('stored-values', 'cleared');
    store.dispose();
    const app = await open(location);
    const draft = getUiGraphChatDraftStateKey(chatId);
    await app.saveChatState({ [draft]: 'new draft' });
    await app.saveChatState({});
    legacyStorage.setItem(getUiGraphChatStorageKey(uiGraph, location)!, JSON.stringify({ [draft]: 'old draft' }));
    legacyStorage.setItem(getUiGraphWebAppStorageKey(uiGraph, location)!, JSON.stringify({ cleared: 'old', page: 8 }));
    assert.deepEqual(await app.loadChatState(), {});
    assert.deepEqual(await app.loadStoredValues(), { page: 8 });
    const reopened = await open(location);
    assert.deepEqual(await reopened.loadChatState(), {});
    assert.equal(await reopened.loadStoredValue('cleared'), undefined);
  });

  it('preserves a concurrent edit in another tab while importing an old draft', async (t) => {
    const { open, uiGraph, chatId, legacyStorage } = createChatBrowser(t);
    const location = new URL('/apps/chat?storageScope=one', scope.origin);
    const writer = await open(location);
    const chatKey = getUiGraphChatStorageKey(uiGraph, location)!;
    const draft = getUiGraphChatDraftStateKey(chatId);
    legacyStorage.setItem(chatKey, JSON.stringify({ [draft]: 'old draft' }));
    const getItem = legacyStorage.getItem;
    let pending: Promise<void> | undefined;
    legacyStorage.getItem = (key) => {
      if (key === chatKey) pending ??= writer.saveChatState({ [draft]: 'new edit' });
      return getItem(key);
    };
    const importing = await open(location);
    assert.ok(pending);
    await pending;
    assert.equal((await importing.loadChatState())[draft], 'new edit');
    const reopened = await open(location);
    assert.equal((await reopened.loadChatState())[draft], 'new edit');
  });

  it('discards an action cancelled after IndexedDB staging and before publication', async (t) => {
    const { open } = createChatBrowser(t);
    const location = new URL('/apps/chat', scope.origin);
    const app = await open(location);
    await app.applyStoredValuePatch({ page: 1 });
    const controller = new AbortController();
    const put = IDBObjectStore.prototype.put;
    t.mock.method(IDBObjectStore.prototype, 'put', function (this: IDBObjectStore, value: unknown) {
      if (this.name === 'staging') {
        this.transaction.addEventListener('complete', () => controller.abort(), { once: true });
      }
      return put.call(this, value);
    });
    await assert.rejects(
      app.runStorageAction(controller.signal, (commit) => commit({ page: 2, title: 'cancelled' })),
      { name: 'AbortError' },
    );
    assert.equal(app.warning, undefined);
    assert.deepEqual(await app.loadStoredValues(), { page: 1 });
    assert.deepEqual(await (await open(location)).loadStoredValues(), { page: 1 });
  });

  it('keeps failed action writes out of the memory mirror and releases ordering to older successful writes', async (t) => {
    const { open } = createChatBrowser(t);
    const location = new URL('/apps/chat?storageScope=one', scope.origin);
    const app = await open(location);
    const signal = new AbortController().signal;
    await app.applyStoredValuePatch({ chapter: 1 });
    await app.runStorageAction(signal, async (older) => {
      const put = t.mock.method(IDBObjectStore.prototype, 'put', () => {
        throw new DOMException('Full', 'QuotaExceededError');
      });
      await assert.rejects(
        app.runStorageAction(signal, (commit) => commit({ chapter: 3 })),
        /storage is full/i,
      );
      assert.equal(await app.loadStoredValue('chapter'), 1);
      put.mock.restore();
      await older({ chapter: 2 });
    });
    assert.equal(await (await open(location)).loadStoredValue('chapter'), 2);
  });

  it('opens readable IndexedDB history even when the browser refuses writes', async (t) => {
    const { open, chatId } = createChatBrowser(t);
    const location = new URL('/apps/chat?storageScope=one', scope.origin);
    const draft = getUiGraphChatDraftStateKey(chatId);
    const app = await open(location);
    await app.saveChatState({ [draft]: 'saved' });
    t.mock.method(IDBObjectStore.prototype, 'put', () => {
      throw new DOMException('Full', 'QuotaExceededError');
    });
    const reader = await open(location);
    assert.equal((await reader.loadChatState())[draft], 'saved');
    await reader.saveChatState({ [draft]: 'unsaved' });
    assert.equal(reader.warning?.code, 'quota-exhausted');
    assert.equal((await reader.loadChatState())[draft], 'unsaved');
    const reopened = await open(location);
    assert.equal((await reopened.loadChatState())[draft], 'saved');
  });

  it('clears a migration warning after a later import succeeds', async () => {
    const uiGraph = makeChatGraph();
    const location = { origin: scope.origin, pathname: '/apps/recovered-migration' };
    const legacy = createMemoryStorage();
    const valuesKey = getUiGraphWebAppStorageKey(uiGraph, location)!;
    legacy.setItem(valuesKey, '{not-json');
    const persistence = new UiGraphBrowserPersistence(uiGraph, {
      databaseName: uniqueDatabaseName(),
      indexedDB,
      legacyStorage: legacy,
      location,
    });

    await persistence.initialize();
    assert.equal(persistence.warning?.code, 'migration-failed');

    legacy.setItem(valuesKey, JSON.stringify({ restored: true }));
    await persistence.applyStoredValuePatch({ newer: true });

    assert.equal(persistence.warning, undefined);
    assert.deepEqual(await persistence.loadStoredValues(), { newer: true, restored: true });
    persistence.dispose();
  });
  it('serializes concurrent response-trace saves without dropping an earlier trace', async () => {
    const uiGraph = makeChatGraph();
    const persistence = new UiGraphBrowserPersistence(uiGraph, {
      databaseName: uniqueDatabaseName(),
      indexedDB,
      legacyStorage: createMemoryStorage(),
      location: { origin: scope.origin, pathname: '/apps/concurrent-traces' },
    });
    await persistence.initialize();

    await Promise.all([
      persistence.saveResponseTrace('chat', makeResponseTrace('trace-first')),
      persistence.saveResponseTrace('chat', makeResponseTrace('trace-second')),
    ]);

    assert.equal((await persistence.loadResponseTrace('chat', 'trace-first'))?.traceId, 'trace-first');
    assert.equal((await persistence.loadResponseTrace('chat', 'trace-second'))?.traceId, 'trace-second');
    persistence.dispose();
  });
  it('leaves corrupt legacy data untouched and reports a migration warning', async () => {
    const uiGraph = makeChatGraph();
    const location = { origin: scope.origin, pathname: '/apps/corrupt' };
    const legacy = createMemoryStorage();
    const chatKey = getUiGraphChatStorageKey(uiGraph, location)!;
    const valuesKey = getUiGraphWebAppStorageKey(uiGraph, location)!;
    const draftKey = getUiGraphChatDraftStateKey('chat');
    legacy.setItem(chatKey, JSON.stringify({ [draftKey]: 'valid draft' }));
    legacy.setItem(valuesKey, '{not-json');
    const persistence = new UiGraphBrowserPersistence(uiGraph, {
      databaseName: uniqueDatabaseName(),
      indexedDB,
      legacyStorage: legacy,
      location,
    });

    await persistence.initialize();
    assert.equal(persistence.warning?.code, 'migration-failed');
    assert.equal((await persistence.loadChatState())[draftKey], 'valid draft');
    assert.equal(legacy.getItem(valuesKey), '{not-json');
    persistence.dispose();
  });

  it('keeps scoped IndexedDB usable when legacy reads are denied', async (t) => {
    const { open, legacyStorage } = createChatBrowser(t);
    legacyStorage.getItem = () => {
      throw new DOMException('Blocked by browser', 'SecurityError');
    };
    const app = await open(new URL('/apps/chat?storageScope=one', scope.origin));
    assert.deepEqual(await app.loadChatState(), {});
    assert.deepEqual(await app.loadStoredValues(), {});
    assert.equal(await app.loadStoredValue('page'), undefined);
    assert.equal(app.warning?.code, 'migration-failed');
    await app.applyStoredValuePatch({ page: 7 }, { requireDurable: true });
    assert.deepEqual(await app.loadStoredValues(), { page: 7 });
  });

  it('merges concurrent fallback patches and preserves an unreadable snapshot', async (t) => {
    const { open, legacyStorage, uiGraph } = createChatBrowser(t);
    const location = new URL('/apps/no-indexeddb?storageScope=one', scope.origin);
    const persistence = await open(location, null);
    await Promise.all([
      persistence.applyStoredValuePatch({ theme: 'dark' }),
      persistence.applyStoredValuePatch({ page: 3 }),
    ]);

    assert.deepEqual(await persistence.loadStoredValues(), { theme: 'dark', page: 3 });
    const key = getUiGraphWebAppStorageKey(uiGraph, location)!;
    legacyStorage.setItem(key, '{invalid');
    await assert.rejects(persistence.applyStoredValuePatch({ page: 4 }), /could not be read safely/);
    assert.equal(legacyStorage.getItem(key), '{invalid');
  });

  it('keeps optional response details in the current story when fallback writes are blocked', async (t) => {
    const { open, legacyStorage, chatId } = createChatBrowser(t);
    legacyStorage.setItem = () => {
      throw new DOMException('Full', 'QuotaExceededError');
    };
    const first = await open(new URL('/apps/chat?storageScope=one', scope.origin), null);
    const other = await open(new URL('/apps/chat?storageScope=two', scope.origin), null);
    const trace = makeResponseTrace('in-memory');
    await first.saveResponseTrace(chatId, trace);
    assert.deepEqual(await first.loadResponseTrace(chatId, trace.traceId), trace);
    assert.equal(await other.loadResponseTrace(chatId, trace.traceId), undefined);
  });

  it('does not mark schema-invalid Chat or trace payloads as migrated', async () => {
    const uiGraph = makeChatGraph();
    const location = { origin: scope.origin, pathname: '/apps/invalid-owned-data' };
    const legacy = createMemoryStorage();
    const chatKey = getUiGraphChatStorageKey(uiGraph, location)!;
    const traceKey = getUiGraphResponseTraceStorageKey(uiGraph, 'chat', location)!;
    legacy.setItem(chatKey, JSON.stringify({ [getUiGraphChatMessagesStateKey('chat')]: [{ role: 'user' }] }));
    legacy.setItem(traceKey, JSON.stringify([{ schemaVersion: 1, traceId: 'incomplete' }]));
    const databaseName = uniqueDatabaseName();
    const first = new UiGraphBrowserPersistence(uiGraph, {
      databaseName,
      indexedDB,
      legacyStorage: legacy,
      location,
    });
    await first.initialize();
    assert.equal(first.warning?.code, 'migration-failed');
    assert.ok(legacy.getItem(chatKey));
    assert.ok(legacy.getItem(traceKey));
    first.dispose();

    legacy.setItem(chatKey, JSON.stringify({}));
    const second = new UiGraphBrowserPersistence(uiGraph, {
      databaseName,
      indexedDB,
      legacyStorage: legacy,
      location,
    });
    await second.initialize();
    assert.equal(second.warning?.code, 'migration-failed');
    assert.ok(legacy.getItem(traceKey));
    second.dispose();
  });
});

function makeResponseTrace(traceId: string): AgentResponseTrace {
  return {
    schemaVersion: 1,
    traceId,
    scope: 'response',
    rootRunId: traceId,
    graphRunId: `graph-${traceId}`,
    graphId: 'main-graph',
    startedAt: 1,
    responseReadyAt: 2,
    status: 'completed',
    summary: {
      modelCallCount: 0,
      toolCallCount: 0,
      retryCount: 0,
      fallbackCount: 0,
      knownCostUsd: 0,
      costStatus: 'unknown',
    },
    modelCalls: [],
    toolCalls: [],
    omittedModelCallCount: 0,
    omittedToolCallCount: 0,
  } as AgentResponseTrace;
}
it('cancellation while a Stored Value write is queued leaves the durable value intact', async (t) => {
  const { open } = createChatBrowser(t);
  const app = await open(new URL('https://example.test/apps/cancel'));
  const controller = new AbortController();
  const initial = app.applyStoredValuePatch({ shared: 'first' });
  const cancelled = app.applyStoredValuePatch({ shared: 'second' }, { signal: controller.signal });
  controller.abort();
  await assert.rejects(cancelled, { name: 'AbortError' });
  await initial;
  assert.deepEqual(await app.loadStoredValues(), { shared: 'first' });
});

function createChatBrowser(t: TestContext) {
  const uiGraph = makeChatGraph();
  const legacyStorage = createMemoryStorage();
  const databaseName = uniqueDatabaseName();
  const open = async (location: URL, factory: IDBFactory | null = indexedDB) => {
    const app = new UiGraphBrowserPersistence(uiGraph, { databaseName, indexedDB: factory, legacyStorage, location });
    t.after(() => app.dispose());
    assert.equal((await app.initialize()).durable, factory !== null);
    return app;
  };
  return { open, chatId: uiGraph.components[0]!.id, legacyStorage, uiGraph, databaseName };
}

function makeChatGraph(): UiGraph {
  return {
    components: [
      {
        action: { type: 'runGraph' },
        allowResponseInspection: true,
        id: 'chat' as UiComponentId,
        type: 'chat',
      },
    ],
    id: 'chat-app' as UiGraphId,
    name: 'Chat app',
  };
}

function createMemoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => void values.delete(key),
    setItem: (key, value) => values.set(key, value),
  };
}

function uniqueDatabaseName(): string {
  return `rivet-web-app-storage-test-${crypto.randomUUID()}`;
}

async function waitFor(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  assert.fail('Timed out waiting for cross-tab storage invalidation.');
}

class FakeBroadcastChannel {
  static readonly channels = new Map<string, Set<FakeBroadcastChannel>>();
  onmessage: ((event: MessageEvent<unknown>) => void) | null = null;

  constructor(readonly name: string) {
    const channels = FakeBroadcastChannel.channels.get(name) ?? new Set();
    channels.add(this);
    FakeBroadcastChannel.channels.set(name, channels);
  }

  close(): void {
    FakeBroadcastChannel.channels.get(this.name)?.delete(this);
  }

  postMessage(value: unknown): void {
    for (const channel of FakeBroadcastChannel.channels.get(this.name) ?? []) {
      if (channel === this) continue;
      queueMicrotask(() => channel.onmessage?.({ data: value } as MessageEvent<unknown>));
    }
  }

  static reset(): void {
    FakeBroadcastChannel.channels.clear();
  }
}
