import { chmodSync, existsSync, lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  assertLocalOperationalSchema,
  LOCAL_SCHEDULE_SCHEMA_VERSION,
} from '../../local-metadata/operational-schema.js';
import { SCHEDULE_SCHEMA_SQL } from '../../scheduled-runs/schema.js';
import { ScheduledRunStore } from '../../scheduled-runs/store.js';
type Row = Record<string, any>;
type Query = (sql: string, parameters?: unknown[]) => Promise<Row[]>;
type Tx = <T>(operation: (query: Query, now: number) => Promise<T>) => Promise<T>;
const sqliteQueues = new Map<string, { tail: Promise<unknown>; references: number }>();
/** Build legacy input or exercise queue rules; never a serving backend. */
export function createLegacyScheduleFixture(file: string, clock = Date.now): ScheduledRunStore {
  const existing = existsSync(file);
  if (existing && (!lstatSync(file).isFile() || lstatSync(file).isSymbolicLink()))
    throw new Error('Invalid scheduled run database.');
  const db = new DatabaseSync(file);
  try {
    if (existing) assertLocalOperationalSchema(db, 'schedules');
    db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; BEGIN IMMEDIATE');
    try {
      // Recheck under the write lock: another process may have upgraded while
      // this connection was waiting. DDL and its version marker commit together.
      if (existing) assertLocalOperationalSchema(db, 'schedules');
      db.exec(`${SCHEDULE_SCHEMA_SQL}\nPRAGMA user_version=${LOCAL_SCHEDULE_SCHEMA_VERSION};`);
      assertLocalOperationalSchema(db, 'schedules');
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    if (process.platform !== 'win32') chmodSync(file, 0o600);
  } catch (error) {
    db.close();
    throw error;
  }
  const canonical = realpathSync(path.resolve(file));
  const key = process.platform === 'win32' ? canonical.toLowerCase() : canonical;
  const queue = sqliteQueues.get(key) ?? { tail: Promise.resolve(), references: 0 };
  sqliteQueues.set(key, queue);
  queue.references++;
  let closed = false;
  const tx: Tx = (operation) => {
    if (closed) return Promise.reject(new Error('Scheduled run store is closed.'));
    const run = queue.tail.then(async () => {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = await operation(
          async (sql, args = []) => db.prepare(sql.replace(/\$\d+/g, '?')).all(...(args as any[])),
          clock(),
        );
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    });
    queue.tail = run.catch(() => {});
    return run;
  };
  return new ScheduledRunStore(
    tx,
    async () => {
      if (closed) return;
      closed = true;
      await queue.tail;
      db.close();
      if (--queue.references === 0) sqliteQueues.delete(key);
    },
    'sqlite',
  );
}
