// Migraciones versionadas. Para un nuevo uso de la DB (perfiles de rendimiento,
// historial, etc.) crear 00N_nombre.js con { version, name, up(db) } y
// agregarlo al final de la lista. Nunca editar migraciones ya publicadas.
import m001 from "./001_settings.js";
import m002 from "./002_recommendation_memory.js";
import m003 from "./003_track_features.js";
import m004 from "./004_state_window.js";
import m005 from "./005_quick_access.js";

export const migrations = [m001, m002, m003, m004, m005];

/** Aplica las migraciones pendientes; el progreso queda en PRAGMA user_version. */
export function runMigrations(db) {
  const current = db.prepare("PRAGMA user_version").get().user_version;

  const ordered = [...migrations].sort((a, b) => a.version - b.version);
  for (const migration of ordered) {
    if (migration.version <= current) continue;
    db.exec("BEGIN");
    try {
      migration.up(db);
      db.exec(`PRAGMA user_version = ${Number(migration.version)}`);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw new Error(
        `Migración ${migration.version} (${migration.name}) falló: ${err.message}`,
      );
    }
  }
}
