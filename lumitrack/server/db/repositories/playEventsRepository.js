import { getDb } from "../connection.js";

/**
 * @param {{
 *   videoId: string,
 *   startedAt: number,
 *   endedAt?: number | null,
 *   listenedMs: number,
 *   completed: boolean,
 *   skipped: boolean,
 *   source: string,
 *   signal: string,
 * }} event
 */
export function insert(event) {
  const now = Date.now();
  const result = getDb()
    .prepare(
      `INSERT INTO play_events (
         video_id, started_at, ended_at, listened_ms, completed, skipped,
         source, signal, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      event.videoId,
      event.startedAt,
      event.endedAt ?? now,
      Math.max(0, Math.round(event.listenedMs || 0)),
      event.completed ? 1 : 0,
      event.skipped ? 1 : 0,
      event.source,
      event.signal,
      now,
    );

  return {
    id: Number(result.lastInsertRowid),
    ...event,
    endedAt: event.endedAt ?? now,
    createdAt: now,
  };
}

/** @param {number} [limit] */
export function listRecent(limit = 50) {
  return getDb()
    .prepare(
      `SELECT pe.*, t.title, t.artist, t.genre
       FROM play_events pe
       JOIN tracks t ON t.video_id = pe.video_id
       ORDER BY pe.started_at DESC
       LIMIT ?`,
    )
    .all(Math.max(1, Math.min(500, limit)));
}

/**
 * @param {Array<{ signal?: string, source?: string, artist?: string, artist_id?: string, genre?: string }>} rows
 */
function affinityFromRows(rows) {
  /** @type {Map<string, number>} */
  const artists = new Map();
  /** @type {Map<string, number>} */
  const artistIds = new Map();
  /** @type {Map<string, number>} */
  const genres = new Map();

  for (const row of rows) {
    let weight = 0;
    if (row.signal === "positive") {
      weight =
        row.source === "manual" || row.source === "search" ? 2 : 1;
    } else if (row.signal === "negative") {
      weight = -1;
    } else if (row.signal === "soft_negative") {
      weight = -0.5;
    } else {
      continue;
    }

    const artistKey =
      typeof row.artist === "string" && row.artist.trim()
        ? row.artist.trim().toLowerCase()
        : null;
    if (artistKey) {
      artists.set(artistKey, (artists.get(artistKey) || 0) + weight);
    }

    const artistId =
      typeof row.artist_id === "string" && row.artist_id.trim()
        ? row.artist_id.trim()
        : null;
    if (artistId) {
      artistIds.set(artistId, (artistIds.get(artistId) || 0) + weight);
    }

    const genreKey =
      typeof row.genre === "string" && row.genre.trim()
        ? row.genre.trim().toLowerCase()
        : null;
    if (genreKey) {
      genres.set(genreKey, (genres.get(genreKey) || 0) + weight);
    }
  }

  return { artists, artistIds, genres };
}

/**
 * Agrega afinidad por artista/género a partir del historial de señales.
 * @param {number} [limitEvents]
 */
export function getPreferenceAffinity(limitEvents = 400) {
  const rows = getDb()
    .prepare(
      `SELECT pe.signal, pe.source, t.artist, t.artist_id, t.genre
       FROM play_events pe
       JOIN tracks t ON t.video_id = pe.video_id
       ORDER BY pe.started_at DESC
       LIMIT ?`,
    )
    .all(Math.max(1, Math.min(2000, limitEvents)));

  return affinityFromRows(rows);
}

/**
 * Afinidad corto plazo (ventana reciente) y largo plazo (historial amplio).
 * @param {{ shortLimit?: number, longLimit?: number }} [options]
 */
export function getShortAndLongAffinity({
  shortLimit = 25,
  longLimit = 400,
} = {}) {
  const short = getPreferenceAffinity(shortLimit);
  const long = getPreferenceAffinity(longLimit);
  return { short, long };
}

/**
 * Eventos recientes con artista/source para métricas de exploración.
 * @param {number} [limit]
 */
export function listRecentForExploration(limit = 40) {
  return getDb()
    .prepare(
      `SELECT pe.signal, pe.source, t.artist
       FROM play_events pe
       JOIN tracks t ON t.video_id = pe.video_id
       ORDER BY pe.started_at DESC
       LIMIT ?`,
    )
    .all(Math.max(1, Math.min(500, limit)));
}
