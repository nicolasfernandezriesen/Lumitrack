import { getDb } from "../connection.js";

/** @returns {object | undefined} única fila de state_window */
export function get() {
  return getDb().prepare("SELECT * FROM state_window WHERE id = 1").get();
}

/** Upsert de la fila única (un solo statement, sin transacción explícita). */
export function save(s) {
  getDb()
    .prepare(
      `INSERT INTO state_window
         (id, x, y, width, height, mode, display_id, display_x, display_y,
          display_w, display_h, scale_factor, updated_at)
       VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         x = excluded.x, y = excluded.y, width = excluded.width,
         height = excluded.height, mode = excluded.mode,
         display_id = excluded.display_id, display_x = excluded.display_x,
         display_y = excluded.display_y, display_w = excluded.display_w,
         display_h = excluded.display_h, scale_factor = excluded.scale_factor,
         updated_at = excluded.updated_at`,
    )
    .run(
      s.x,
      s.y,
      s.width,
      s.height,
      s.mode,
      s.displayId,
      s.displayX,
      s.displayY,
      s.displayW,
      s.displayH,
      s.scaleFactor,
      Date.now(),
    );
}
