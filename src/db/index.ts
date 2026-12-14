import fs from "node:fs";
import path from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

export type DB = DatabaseSync;

export function openDatabase(file: string): DB {
  if (file !== ":memory:") {
    fs.mkdirSync(path.dirname(file), { recursive: true });
  }
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec("PRAGMA busy_timeout = 2000");
  return db;
}

/**
 * Executa fn em uma transacao de escrita (BEGIN IMMEDIATE).
 * O lock e adquirido na entrada, serializando reservas de estoque entre
 * processos/instancias que compartilhem o mesmo banco.
 */
export function transaction<T>(db: DB, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // transacao ja encerrada
    }
    throw err;
  }
}

export function get<T = Record<string, unknown>>(
  db: DB,
  sql: string,
  ...params: SQLInputValue[]
): T | undefined {
  const stmt = db.prepare(sql);
  return stmt.get(...params) as T | undefined;
}

export function all<T = Record<string, unknown>>(
  db: DB,
  sql: string,
  ...params: SQLInputValue[]
): T[] {
  const stmt = db.prepare(sql);
  return stmt.all(...params) as T[];
}

export function run(
  db: DB,
  sql: string,
  ...params: SQLInputValue[]
): { changes: number; lastInsertRowid: number } {
  const stmt = db.prepare(sql);
  const r = stmt.run(...params);
  return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) };
}
