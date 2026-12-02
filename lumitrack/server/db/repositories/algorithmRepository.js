import { getDb } from "../connection.js";

/**
 * Tablas que alimentan al algoritmo, en orden de borrado: las que referencian
 * a `tracks` (FK) van antes. `settings` y `state_window` NO forman parte.
 */
export const ALGORITHM_TABLES = Object.freeze([
  "track_features",
  "play_events",
  "collection_plays",
  "artist_profiles",
  "tracks",
]);

/**
 * Borra todo el historial y las features del algoritmo en una sola transacción:
 * o se borra todo o no se borra nada.
 * @returns {Record<string, number>} filas eliminadas por tabla
 */
export function deleteAll() {
  const db = getDb();
  /** @type {Record<string, number>} */
  const deleted = {};
  db.exec("BEGIN");
  try {
    for (const table of ALGORITHM_TABLES) {
      deleted[table] = Number(db.prepare(`DELETE FROM ${table}`).run().changes);
    }
    // Reinicia los AUTOINCREMENT (play_events, collection_plays).
    db.exec(
      `DELETE FROM sqlite_sequence WHERE name IN ('play_events', 'collection_plays')`,
    );
    db.exec("COMMIT");
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // Si BEGIN falló, ROLLBACK puede fallar también.
    }
    throw err;
  }
  return deleted;
}
