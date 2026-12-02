import { getDb } from "../connection.js";

export function nameKey(name) {
  return typeof name === "string" ? name.trim().toLowerCase() : "";
}

/** @param {string} artistId */
export function getById(artistId) {
  return getDb()
    .prepare("SELECT * FROM artist_profiles WHERE artist_id = ?")
    .get(artistId);
}

/** @param {string} name */
export function getByName(name) {
  const key = nameKey(name);
  if (!key) return undefined;
  return getDb()
    .prepare(
      `SELECT * FROM artist_profiles
       WHERE name_key = ?
       ORDER BY updated_at DESC
       LIMIT 1`,
    )
    .get(key);
}

/**
 * @param {{ artistId: string, name: string, thumbnailUrl?: string | null }} profile
 */
export function upsert(profile) {
  getDb()
    .prepare(
      `INSERT INTO artist_profiles (
         artist_id, name, name_key, thumbnail_url, updated_at
       ) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(artist_id) DO UPDATE SET
         name = excluded.name,
         name_key = excluded.name_key,
         thumbnail_url = COALESCE(excluded.thumbnail_url, artist_profiles.thumbnail_url),
         updated_at = excluded.updated_at`,
    )
    .run(
      profile.artistId,
      profile.name,
      nameKey(profile.name),
      profile.thumbnailUrl ?? null,
      Date.now(),
    );
}
