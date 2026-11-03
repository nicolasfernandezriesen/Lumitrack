// Configuración del usuario en formato clave-valor (valor serializado como JSON).
// Agregar un setting nuevo no requiere migración: solo una entrada en
// SETTINGS_SCHEMA (server/services/settingsService.js).
export default {
  version: 1,
  name: "settings",
  up(db) {
    db.exec(`
      CREATE TABLE settings (
        key        TEXT PRIMARY KEY,
        value      TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      ) STRICT;

      INSERT OR IGNORE INTO settings (key, value, updated_at)
      VALUES ('showFps', 'false', CAST(unixepoch('subsec') * 1000 AS INTEGER));
    `);
  },
};
