// Estado de la ventana principal: una sola fila (id = 1), solo enteros/texto corto.
// Se guarda la geometría "normal" (restaurada) + el modo, para reabrir igual.
export default {
  version: 4,
  name: "state_window",
  up(db) {
    db.exec(`
      CREATE TABLE state_window (
        id            INTEGER PRIMARY KEY CHECK (id = 1),
        x             INTEGER NOT NULL,
        y             INTEGER NOT NULL,
        width         INTEGER NOT NULL,
        height        INTEGER NOT NULL,
        mode          TEXT NOT NULL CHECK (
          mode IN ('normal', 'maximized', 'minimized', 'fullscreen')
        ),
        display_id    INTEGER NOT NULL,
        display_x     INTEGER NOT NULL,
        display_y     INTEGER NOT NULL,
        display_w     INTEGER NOT NULL,
        display_h     INTEGER NOT NULL,
        scale_factor  REAL NOT NULL,
        updated_at    INTEGER NOT NULL
      ) STRICT;
    `);
  },
};
