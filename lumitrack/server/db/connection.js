// Conexión única a SQLite (node:sqlite integrado en Node/Electron).
import { mkdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { DATA_DIR, DB_FILE } from "./paths.js";
import { runMigrations } from "./migrations/index.js";

let db = null;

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

export function closeDb() {
  if (!db) return;
  try {
    db.close();
  } finally {
    db = null;
  }
}
