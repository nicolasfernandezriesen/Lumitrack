import { getDb } from "../connection.js";

export const COLLECTION_TYPES = Object.freeze(["playlist", "album"]);

/**
 * Registra que el usuario empezó a reproducir una playlist o un álbum.
 * @param {{
 *   type: "playlist" | "album",
 *   collectionId: string,
 *   title: string,
 *   creator?: string | null,
 *   thumbnailUrl?: string | null,
 * }} play
 */
export function insert(play) {
  const now = Date.now();
  getDb()
    .prepare(
      `INSERT INTO collection_plays (
         type, collection_id, title, creator, thumbnail_url, played_at
       ) VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      play.type,
      play.collectionId,
      play.title,
      play.creator ?? null,
      play.thumbnailUrl ?? null,
      now,
    );
}

/**
 * Colecciones más reproducidas (desempate: la más reciente).
 * @param {"playlist" | "album"} type
 * @param {number} [limit]
 */
export function getTop(type, limit = 5) {
  return getDb()
    .prepare(
      // title/creator/thumbnail: el último valor no nulo (una reproducción
      // desde el detalle puede venir sin portada y no debe borrar la anterior).
      `SELECT c.collection_id,
              COUNT(*) AS plays,
              MAX(c.played_at) AS last_played,
              (SELECT title FROM collection_plays t
                 WHERE t.type = c.type AND t.collection_id = c.collection_id
                 ORDER BY t.played_at DESC, t.id DESC LIMIT 1) AS title,
              (SELECT creator FROM collection_plays t
                 WHERE t.type = c.type AND t.collection_id = c.collection_id
                   AND t.creator IS NOT NULL
                 ORDER BY t.played_at DESC, t.id DESC LIMIT 1) AS creator,
              (SELECT thumbnail_url FROM collection_plays t
                 WHERE t.type = c.type AND t.collection_id = c.collection_id
                   AND t.thumbnail_url IS NOT NULL
                 ORDER BY t.played_at DESC, t.id DESC LIMIT 1) AS thumbnail_url
       FROM collection_plays c
       WHERE c.type = ?
       GROUP BY c.collection_id
       ORDER BY plays DESC, last_played DESC
       LIMIT ?`,
    )
    .all(type, Math.max(1, Math.min(50, limit)));
}
