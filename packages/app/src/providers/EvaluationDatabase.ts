import { openDB, type DBSchema, type IDBPDatabase, type IDBPObjectStore } from 'idb';
import { preserveIndexedDbRequestTiming } from '../utils/indexedDb.js';

export const LIBRARY_KEY = 'rivet-evaluation-library:v1';

export interface EvaluationRunDatabase extends DBSchema {
  values: { key: string; value: string };
}

export type EvaluationDatabase = { db: IDBPDatabase<EvaluationRunDatabase>; prefix: string };

type Values = IDBPObjectStore<EvaluationRunDatabase, ['values'], 'values', 'readwrite'>;

// IndexedDB aborts failed requests, but a synchronous exception (including a
// failed structured clone) can otherwise commit the earlier writes in a batch.
export async function writeEvaluationValues<T>(
  db: IDBPDatabase<EvaluationRunDatabase>,
  write: (values: Values) => Promise<T>,
  options?: IDBTransactionOptions,
): Promise<T> {
  const tx = preserveIndexedDbRequestTiming(db.transaction('values', 'readwrite', options));
  try {
    const result = await write(tx.store);
    await tx.done;
    return result;
  } catch (error) {
    try {
      tx.abort();
    } catch {
      // The transaction already aborted.
    }
    throw error;
  }
}

export async function openEvaluationDatabase(
  onUnavailable: () => void,
  read: ReadLegacyEvaluations | undefined,
  validateLibrary: (serialized: string) => void,
): Promise<EvaluationDatabase> {
  const db = await openDB<EvaluationRunDatabase>('rivet_evaluation_history', 1, {
    upgrade(database) {
      database.createObjectStore('values');
    },
    blocking() {
      db.close();
      onUnavailable();
    },
    terminated: onUnavailable,
  });
  try {
    const prefix = read ? await prepareDesktopEvaluations(db, read, validateLibrary) : '';
    return { db, prefix };
  } catch (error) {
    db.close();
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Could not import desktop evaluations. Keep the original files, close older Rivet windows, check free space and retry. ${detail}`,
    );
  }
}

export type LegacyEvaluationPage = {
  version: string;
  total: number;
  entries: [string, string][];
  // A native cursor is scoped to this WebView. All non-final pages share it.
  next: number | null;
};

export type ReadLegacyEvaluations = (after: number | null) => Promise<LegacyEvaluationPage | null>;

// The old browser-to-desktop migration left all browser keys in place. Even a
// missing key in the desktop snapshot can represent a deliberate deletion.
const SOURCE = 'desktop-evaluation-source:v1';
const IMPORT_PREFIX = 'desktop-v1:';
const PENDING = 'importing:';

function activePrefix(source: string | undefined): string | undefined {
  if (source === 'webview') return '';
  if (source === 'imported') return IMPORT_PREFIX;
  if (source !== undefined && !source.startsWith(PENDING)) {
    throw new Error('Unknown desktop evaluation migration state.');
  }
}

/**
 * A page is staged and verified in one transaction. Only the final transaction
 * makes it visible. A retry can replay verified pages, and every writer checks
 * the marker under the same lock so it cannot overwrite a completed import.
 */
async function prepareDesktopEvaluations(
  db: IDBPDatabase<EvaluationRunDatabase>,
  read: ReadLegacyEvaluations,
  validateLibrary: (serialized: string) => void,
): Promise<string> {
  const active = activePrefix(await db.get('values', SOURCE));
  if (active !== undefined) return active;

  const range = IDBKeyRange.bound(IMPORT_PREFIX, IMPORT_PREFIX + '\uffff');
  const copied = new Set<string>();
  let after: number | null = null;
  let pending: string | undefined;
  let total = 0;

  for (;;) {
    // Never wait for native I/O inside an IndexedDB transaction.
    const page: LegacyEvaluationPage | null = await read(after);
    const prefix = await writeEvaluationValues(
      db,
      async (store) => {
        const source = await store.get(SOURCE);
        const winner = activePrefix(source);
        if (winner !== undefined) return winner;
        if (source === undefined && (await store.count(range)) !== 0) {
          throw new Error('Existing desktop evaluation data has no migration marker.');
        }
        if (page === null) {
          if (source !== undefined || pending) throw new Error('The original evaluation database is missing.');
          await store.put('webview', SOURCE);
          return '';
        }

        const snapshot = PENDING + page.version;
        if (pending === undefined) {
          if (!page.version || !Number.isSafeInteger(page.total) || page.total < 0) {
            throw new Error('Invalid desktop evaluation snapshot.');
          }
          total = page.total;
          pending = snapshot;
          // Only an unpublished partial copy may be discarded on a new attempt.
          if (source !== undefined && source !== pending) await store.delete(range);
          await store.put(pending, SOURCE);
        } else if (pending !== snapshot || source !== pending || total !== page.total) {
          throw new Error('The evaluation database changed during import. Close other Rivet windows and retry.');
        }

        if (
          copied.size + page.entries.length > total ||
          (page.next !== null &&
            (!Number.isInteger(page.next) || page.entries.length === 0 || (after !== null && page.next !== after)))
        ) {
          throw new Error('Invalid desktop evaluation page.');
        }
        for (const [key, value] of page.entries) {
          if (typeof key !== 'string' || typeof value !== 'string' || copied.has(key)) {
            throw new Error('Could not verify the imported evaluation record.');
          }
          if (key === LIBRARY_KEY) validateLibrary(value);
          const destination = IMPORT_PREFIX + key;
          let stored = await store.get(destination);
          if (stored === undefined) {
            await store.add(value, destination);
            stored = await store.get(destination);
          }
          if (stored !== value) throw new Error('Could not verify the imported evaluation data.');
          copied.add(key);
        }
        if (page.next !== null) return undefined;
        if (copied.size !== total || (await store.count(range)) !== total) {
          throw new Error('The imported evaluation snapshot is incomplete.');
        }
        await store.put('imported', SOURCE);
        return IMPORT_PREFIX;
      },
      { durability: 'strict' },
    );

    if (prefix !== undefined) return prefix;
    if (page?.next == null) throw new Error('Missing desktop evaluation cursor.');
    after = page.next;
  }
}
