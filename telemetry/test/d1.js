// A stand-in for Cloudflare D1 over Node's built-in SQLite (D1 is SQLite),
// covering the calls the Worker makes: prepare().bind().first/all/run, batch.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const MIGRATIONS = new URL('../migrations/', import.meta.url).pathname;

export function memoryD1() {
  const db = new DatabaseSync(':memory:');
  for (const f of readdirSync(MIGRATIONS).filter((n) => n.endsWith('.sql')).sort()) {
    db.exec(readFileSync(join(MIGRATIONS, f), 'utf8'));
  }
  const plain = (row) => (row == null ? null : { ...row });
  const statement = (sql, args = []) => ({
    bind: (...a) => statement(sql, a),
    first: async (col) => {
      const row = plain(db.prepare(sql).get(...args));
      return row && col ? row[col] : row;
    },
    all: async () => ({ results: db.prepare(sql).all(...args).map(plain), success: true }),
    run: async () => { db.prepare(sql).run(...args); return { success: true }; },
    exec: () => db.prepare(sql).run(...args),
  });
  return {
    sqlite: db,
    prepare: (sql) => statement(sql),
    batch: async (list) => {
      db.exec('BEGIN');
      try {
        for (const s of list) s.exec();
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      return list.map(() => ({ success: true }));
    },
  };
}
