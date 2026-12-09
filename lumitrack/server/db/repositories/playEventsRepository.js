import { prepareCached } from "../connection.js";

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
  const result = prepareCached(
    `INSERT INTO play_events (
         video_id, started_at, ended_at, listened_ms, completed, skipped,
         source, signal, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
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
  return prepareCached(
    `SELECT pe.*, t.title, t.artist, t.genre
       FROM play_events pe
       JOIN tracks t ON t.video_id = pe.video_id
       ORDER BY pe.started_at DESC
       LIMIT ?`,
  ).all(Math.max(1, Math.min(500, limit)));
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

const PREFERENCE_ROWS_SQL = `SELECT pe.signal, pe.source, t.artist, t.artist_id, t.genre
       FROM play_events pe
       JOIN tracks t ON t.video_id = pe.video_id
       ORDER BY pe.started_at DESC
       LIMIT ?`;

/**
 * Agrega afinidad por artista/género a partir del historial de señales.
 * @param {number} [limitEvents]
 */
export function getPreferenceAffinity(limitEvents = 400) {
  const rows = prepareCached(PREFERENCE_ROWS_SQL).all(
    Math.max(1, Math.min(2000, limitEvents)),
  );
  return affinityFromRows(rows);
}

/**
 * Afinidad corto plazo (ventana reciente) y largo plazo (historial amplio)
 * en una sola consulta SQL.
 * @param {{ shortLimit?: number, longLimit?: number }} [options]
 */
export function getShortAndLongAffinity({
  shortLimit = 25,
  longLimit = 400,
} = {}) {
  const maxLimit = Math.max(1, Math.min(2000, Math.max(shortLimit, longLimit)));
  const rows = prepareCached(PREFERENCE_ROWS_SQL).all(maxLimit);
  return {
    short: affinityFromRows(rows.slice(0, shortLimit)),
    long: affinityFromRows(rows.slice(0, longLimit)),
  };
}

/**
 * Lee afinidad corto/largo plazo + eventos recientes de exploración en 1 query.
 * @param {{ shortLimit?: number, longLimit?: number, explorationLimit?: number }} [options]
 */
export function getRecommendationContext({
  shortLimit = 25,
  longLimit = 400,
  explorationLimit = 40,
} = {}) {
  const maxLimit = Math.max(
    1,
    Math.min(2000, Math.max(shortLimit, longLimit, explorationLimit)),
  );
  const rows = prepareCached(PREFERENCE_ROWS_SQL).all(maxLimit);
  return {
    short: affinityFromRows(rows.slice(0, shortLimit)),
    long: affinityFromRows(rows.slice(0, longLimit)),
    explorationEvents: rows.slice(0, explorationLimit),
  };
}

/**
 * Eventos recientes con artista/source para métricas de exploración.
 * @param {number} [limit]
 */
export function listRecentForExploration(limit = 40) {
  return prepareCached(
    `SELECT pe.signal, pe.source, t.artist
       FROM play_events pe
       JOIN tracks t ON t.video_id = pe.video_id
       ORDER BY pe.started_at DESC
       LIMIT ?`,
  ).all(Math.max(1, Math.min(500, limit)));
}

/** Reproducción "válida" para rankings: completa o ≥30 s, y no quitada de cola. */
const VALID_PLAY_SQL = `(pe.completed = 1 OR pe.listened_ms >= 30000)
  AND pe.source != 'queue_remove'`;

/**
 * Canciones más escuchadas (reproducciones válidas; desempate: más reciente).
 * @param {number} [limit]
 */
export function getTopTracks(limit = 20) {
  return prepareCached(
    `SELECT t.video_id, t.title, t.artist, t.artist_id, t.genre,
              t.duration_ms, t.thumbnail_url,
              COUNT(*) AS plays, MAX(pe.started_at) AS last_played
       FROM play_events pe
       JOIN tracks t ON t.video_id = pe.video_id
       WHERE ${VALID_PLAY_SQL}
       GROUP BY pe.video_id
       ORDER BY plays DESC, last_played DESC
       LIMIT ?`,
  ).all(Math.max(1, Math.min(100, limit)));
}

/**
 * Artistas más escuchados (agrupados por nombre; artist_id si se conoce).
 * @param {number} [limit]
 */
export function getTopArtists(limit = 5) {
  return prepareCached(
    `SELECT MAX(t.artist) AS artist, MAX(t.artist_id) AS artist_id,
              COUNT(*) AS plays, MAX(pe.started_at) AS last_played
       FROM play_events pe
       JOIN tracks t ON t.video_id = pe.video_id
       WHERE ${VALID_PLAY_SQL}
         AND t.artist IS NOT NULL
         AND TRIM(t.artist) != ''
         AND LOWER(t.artist) != 'desconocido'
       GROUP BY LOWER(TRIM(t.artist))
       ORDER BY plays DESC, last_played DESC
       LIMIT ?`,
  ).all(Math.max(1, Math.min(50, limit)));
}

/**
 * Semillas para recomendar: últimas escuchas positivas distintas.
 * @param {number} [limit]
 */
export function getRecentPositiveSeeds(limit = 5) {
  return prepareCached(
    `SELECT pe.video_id, MAX(pe.started_at) AS last_played
       FROM play_events pe
       WHERE pe.signal = 'positive' AND pe.source != 'queue_remove'
       GROUP BY pe.video_id
       ORDER BY last_played DESC
       LIMIT ?`,
  ).all(Math.max(1, Math.min(50, limit)));
}

/**
 * videoIds reproducidos recientemente (para no recomendar lo ya escuchado).
 * @param {number} [limit]
 */
export function getRecentVideoIds(limit = 60) {
  return prepareCached(
    `SELECT video_id FROM play_events
       GROUP BY video_id
       ORDER BY MAX(started_at) DESC
       LIMIT ?`,
  )
    .all(Math.max(1, Math.min(500, limit)))
    .map((row) => row.video_id);
}
