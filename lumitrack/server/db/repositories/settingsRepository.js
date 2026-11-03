import { getDb } from "../connection.js";

/** @returns {Record<string, unknown>} todos los settings guardados, ya parseados */
export function getAll() {
  const rows = getDb().prepare("SELECT key, value FROM settings").all();
  const result = {};
  for (const row of rows) {
    try {
      result[row.key] = JSON.parse(row.value);
    } catch {
      // Valor corrupto: se ignora y el servicio usa el default.
    }
  }
  return result;
}

/** @returns {unknown | undefined} valor parseado, o undefined si no existe */
export function get(key) {
  const row = getDb().prepare("SELECT value FROM settings WHERE key = ?").get(key);
  if (!row) return undefined;
  try {
    return JSON.parse(row.value);
  } catch {
    return undefined;
  }
}

/** @returns {boolean} true si la clave existe en la tabla (aunque el JSON esté corrupto) */
export function isStored(key) {
  const row = getDb().prepare("SELECT 1 AS ok FROM settings WHERE key = ?").get(key);
  return Boolean(row);
}

export function set(key, value) {
  getDb()
    .prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .run(key, JSON.stringify(value), Date.now());
}

/**
 * Escribe varias claves en una sola transacción.
 * @param {Array<[string, unknown]>} entries
 */
export function setMany(entries) {
  const db = getDb();
  const stmt = db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  );
  const now = Date.now();
  db.exec("BEGIN");
  try {
    for (const [key, value] of entries) {
      stmt.run(key, JSON.stringify(value), now);
    }
    db.exec("COMMIT");
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // Si BEGIN falló, ROLLBACK puede fallar también.
    }
    throw err;
  }
}
