import { getDb } from "../connection.js";

/** @param {string} videoId */
export function getByVideoId(videoId) {
  return getDb()
    .prepare("SELECT * FROM tracks WHERE video_id = ?")
    .get(videoId);
}

/**
 * Inserta o actualiza metadata de una pista.
 * No pisa genre/artist_id/duration con null si ya había valor.
 * @param {{
 *   videoId: string,
 *   title?: string,
 *   artist?: string | null,
 *   artistId?: string | null,
 *   genre?: string | null,
 *   durationMs?: number | null,
 *   thumbnailUrl?: string | null,
 * }} track
 */
export function upsert(track) {
  const now = Date.now();
  const existing = getByVideoId(track.videoId);
  const title = (track.title || existing?.title || "Sin título").toString();
  const artist =
    track.artist != null && String(track.artist).trim()
      ? String(track.artist).trim()
      : existing?.artist ?? null;
  const artistId =
    track.artistId != null && String(track.artistId).trim()
      ? String(track.artistId).trim()
      : existing?.artist_id ?? null;
  const genre =
    track.genre != null && String(track.genre).trim()
      ? String(track.genre).trim()
      : existing?.genre ?? null;
  const durationMs =
    Number.isFinite(track.durationMs) && track.durationMs > 0
      ? Math.round(track.durationMs)
      : existing?.duration_ms ?? null;
  const thumbnailUrl =
    track.thumbnailUrl != null && String(track.thumbnailUrl).trim()
      ? String(track.thumbnailUrl).trim()
      : existing?.thumbnail_url ?? null;

  getDb()
    .prepare(
      `INSERT INTO tracks (
         video_id, title, artist, artist_id, genre, duration_ms,
         thumbnail_url, first_seen_at, last_seen_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(video_id) DO UPDATE SET
         title = excluded.title,
         artist = excluded.artist,
         artist_id = excluded.artist_id,
         genre = excluded.genre,
         duration_ms = excluded.duration_ms,
         thumbnail_url = excluded.thumbnail_url,
         last_seen_at = excluded.last_seen_at`,
    )
    .run(
      track.videoId,
      title,
      artist,
      artistId,
      genre,
      durationMs,
      thumbnailUrl,
      existing?.first_seen_at ?? now,
      now,
    );

  return getByVideoId(track.videoId);
}

/** @param {string} videoId @param {string} genre */
export function setGenre(videoId, genre) {
  if (!videoId || !genre) return;
  getDb()
    .prepare(
      `UPDATE tracks SET genre = ?, last_seen_at = ? WHERE video_id = ?`,
    )
    .run(String(genre).trim(), Date.now(), videoId);
}
