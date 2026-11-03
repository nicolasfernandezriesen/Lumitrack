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

export function set(key, value) {
  getDb()
    .prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .run(key, JSON.stringify(value), Date.now());
}
