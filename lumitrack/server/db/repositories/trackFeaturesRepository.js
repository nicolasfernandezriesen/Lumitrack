import { getDb } from "../connection.js";

/** @param {string} videoId */
export function getByVideoId(videoId) {
  return getDb()
    .prepare("SELECT * FROM track_features WHERE video_id = ?")
    .get(videoId);
}

/** @param {string[]} videoIds */
export function getMany(videoIds) {
  const ids = (videoIds || []).filter((id) => typeof id === "string" && id);
  if (!ids.length) return new Map();

  const placeholders = ids.map(() => "?").join(",");
  const rows = getDb()
    .prepare(
      `SELECT * FROM track_features
       WHERE video_id IN (${placeholders}) AND status = 'ready'`,
    )
    .all(...ids);

  /** @type {Map<string, object>} */
  const map = new Map();
  for (const row of rows) map.set(row.video_id, row);
  return map;
}

/** Marca pending si no existe o si falló antes (permite reintento). */
export function markPending(videoId) {
  const now = Date.now();
  getDb()
    .prepare(
      `INSERT INTO track_features (
         video_id, bpm, energy, bass, mids, treble, lufs_i,
         status, error, analyzed_at
       ) VALUES (?, NULL, NULL, NULL, NULL, NULL, NULL, 'pending', NULL, ?)
       ON CONFLICT(video_id) DO UPDATE SET
         status = CASE
           WHEN track_features.status = 'ready' THEN track_features.status
           ELSE 'pending'
         END,
         error = CASE
           WHEN track_features.status = 'ready' THEN track_features.error
           ELSE NULL
         END,
         analyzed_at = CASE
           WHEN track_features.status = 'ready' THEN track_features.analyzed_at
           ELSE excluded.analyzed_at
         END`,
    )
    .run(videoId, now);
}

/**
 * @param {{
 *   videoId: string,
 *   bpm?: number | null,
 *   energy?: number | null,
 *   bass?: number | null,
 *   mids?: number | null,
 *   treble?: number | null,
 *   lufsI?: number | null,
 * }} features
 */
export function markReady(features) {
  const now = Date.now();
  getDb()
    .prepare(
      `INSERT INTO track_features (
         video_id, bpm, energy, bass, mids, treble, lufs_i,
         status, error, analyzed_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 'ready', NULL, ?)
       ON CONFLICT(video_id) DO UPDATE SET
         bpm = excluded.bpm,
         energy = excluded.energy,
         bass = excluded.bass,
         mids = excluded.mids,
         treble = excluded.treble,
         lufs_i = excluded.lufs_i,
         status = 'ready',
         error = NULL,
         analyzed_at = excluded.analyzed_at`,
    )
    .run(
      features.videoId,
      features.bpm ?? null,
      features.energy ?? null,
      features.bass ?? null,
      features.mids ?? null,
      features.treble ?? null,
      features.lufsI ?? null,
      now,
    );
}

/** @param {string} videoId @param {string} message */
export function markError(videoId, message) {
  const now = Date.now();
  getDb()
    .prepare(
      `INSERT INTO track_features (
         video_id, bpm, energy, bass, mids, treble, lufs_i,
         status, error, analyzed_at
       ) VALUES (?, NULL, NULL, NULL, NULL, NULL, NULL, 'error', ?, ?)
       ON CONFLICT(video_id) DO UPDATE SET
         status = 'error',
         error = excluded.error,
         analyzed_at = excluded.analyzed_at`,
    )
    .run(videoId, String(message || "analysis failed").slice(0, 500), now);
}

/**
 * Perfil musical del usuario: promedio de features en escuchas positivas recientes.
 * @param {number} [limitEvents]
 */
export function getUserFeatureProfile(limitEvents = 80) {
  const rows = getDb()
    .prepare(
      `SELECT tf.bpm, tf.energy, tf.bass, tf.mids, tf.treble, tf.lufs_i
       FROM play_events pe
       JOIN track_features tf ON tf.video_id = pe.video_id
       WHERE pe.signal = 'positive' AND tf.status = 'ready'
       ORDER BY pe.started_at DESC
       LIMIT ?`,
    )
    .all(Math.max(1, Math.min(500, limitEvents)));

  if (!rows.length) return null;

  const sum = {
    bpm: 0,
    energy: 0,
    bass: 0,
    mids: 0,
    treble: 0,
    lufs_i: 0,
    nBpm: 0,
    nEnergy: 0,
    nBass: 0,
    nMids: 0,
    nTreble: 0,
    nLufs: 0,
  };

  for (const row of rows) {
    if (Number.isFinite(row.bpm)) {
      sum.bpm += row.bpm;
      sum.nBpm += 1;
    }
    if (Number.isFinite(row.energy)) {
      sum.energy += row.energy;
      sum.nEnergy += 1;
    }
    if (Number.isFinite(row.bass)) {
      sum.bass += row.bass;
      sum.nBass += 1;
    }
    if (Number.isFinite(row.mids)) {
      sum.mids += row.mids;
      sum.nMids += 1;
    }
    if (Number.isFinite(row.treble)) {
      sum.treble += row.treble;
      sum.nTreble += 1;
    }
    if (Number.isFinite(row.lufs_i)) {
      sum.lufs_i += row.lufs_i;
      sum.nLufs += 1;
    }
  }

  return {
    bpm: sum.nBpm ? sum.bpm / sum.nBpm : null,
    energy: sum.nEnergy ? sum.energy / sum.nEnergy : null,
    bass: sum.nBass ? sum.bass / sum.nBass : null,
    mids: sum.nMids ? sum.mids / sum.nMids : null,
    treble: sum.nTreble ? sum.treble / sum.nTreble : null,
    lufs_i: sum.nLufs ? sum.lufs_i / sum.nLufs : null,
  };
}
