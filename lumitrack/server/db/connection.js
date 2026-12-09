// Conexión única a SQLite (node:sqlite integrado en Node/Electron).
import { mkdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { DATA_DIR, DB_FILE } from "./paths.js";
import { runMigrations } from "./migrations/index.js";

let db = null;
/** @type {WeakMap<DatabaseSync, Map<string, ReturnType<DatabaseSync["prepare"]>>>} */
const statementCaches = new WeakMap();

/** Abre la DB la primera vez (crea la carpeta y migra) y reutiliza la conexión. */
export function getDb() {
  if (db) return db;

  mkdirSync(DATA_DIR, { recursive: true });
  const conn = new DatabaseSync(DB_FILE);
  try {
    conn.exec("PRAGMA journal_mode = WAL");
    conn.exec("PRAGMA foreign_keys = ON");
    conn.exec("PRAGMA busy_timeout = 3000");
    runMigrations(conn);
  } catch (err) {
    conn.close();
    throw err;
  }
  db = conn;
  return db;
}

/** Devuelve un statement preparado y cacheado para la conexión activa. */
export function prepareCached(sql) {
  const conn = getDb();
  let cache = statementCaches.get(conn);
  if (!cache) {
    cache = new Map();
    statementCaches.set(conn, cache);
  }
  let stmt = cache.get(sql);
  if (!stmt) {
    stmt = conn.prepare(sql);
    cache.set(sql, stmt);
  }
  return stmt;
}

export function closeDb() {
  if (!db) return;
  try {
    statementCaches.delete(db);
    db.close();
  } finally {
    db = null;
  }
}
