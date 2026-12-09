import { prepareCached } from "../connection.js";

/** @param {string} videoId */
export function getByVideoId(videoId) {
  return prepareCached("SELECT * FROM tracks WHERE video_id = ?").get(
    videoId,
  );
}

/**
 * Inserta o actualiza metadata de una pista en una sola consulta SQL.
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
  const title =
    track.title != null && String(track.title).trim()
      ? String(track.title)
      : null;
  const artist =
    track.artist != null && String(track.artist).trim()
      ? String(track.artist).trim()
      : null;
  const artistId =
    track.artistId != null && String(track.artistId).trim()
      ? String(track.artistId).trim()
      : null;
  const genre =
    track.genre != null && String(track.genre).trim()
      ? String(track.genre).trim()
      : null;
  const durationMs =
    Number.isFinite(track.durationMs) && track.durationMs > 0
      ? Math.round(track.durationMs)
      : null;
  const thumbnailUrl =
    track.thumbnailUrl != null && String(track.thumbnailUrl).trim()
      ? String(track.thumbnailUrl).trim()
      : null;

  return prepareCached(
    `INSERT INTO tracks (
       video_id, title, artist, artist_id, genre, duration_ms,
       thumbnail_url, first_seen_at, last_seen_at
     ) VALUES (?, COALESCE(?, 'Sin título'), ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(video_id) DO UPDATE SET
       title = COALESCE(?, tracks.title),
       artist = COALESCE(excluded.artist, tracks.artist),
       artist_id = COALESCE(excluded.artist_id, tracks.artist_id),
       genre = COALESCE(excluded.genre, tracks.genre),
       duration_ms = COALESCE(excluded.duration_ms, tracks.duration_ms),
       thumbnail_url = COALESCE(excluded.thumbnail_url, tracks.thumbnail_url),
       last_seen_at = excluded.last_seen_at
     RETURNING *`,
  ).get(
    track.videoId,
    title,
    artist,
    artistId,
    genre,
    durationMs,
    thumbnailUrl,
    now,
    now,
    title,
  );
}

/** @param {string} videoId @param {string} genre */
export function setGenre(videoId, genre) {
  if (!videoId || !genre) return;
  prepareCached(
    `UPDATE tracks SET genre = ?, last_seen_at = ? WHERE video_id = ?`,
  ).run(String(genre).trim(), Date.now(), videoId);
}
