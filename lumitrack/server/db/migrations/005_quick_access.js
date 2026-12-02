// Acceso rápido: caché de perfiles de artista (foto/ID) e historial de
// playlists/álbumes reproducidos (las canciones ya viven en play_events).
export default {
  version: 5,
  name: "quick_access",
  up(db) {
    db.exec(`
      CREATE TABLE artist_profiles (
        artist_id      TEXT PRIMARY KEY,
        name           TEXT NOT NULL,
        name_key       TEXT NOT NULL,
        thumbnail_url  TEXT,
        updated_at     INTEGER NOT NULL
      ) STRICT;

      CREATE INDEX idx_artist_profiles_name_key ON artist_profiles(name_key);

      CREATE TABLE collection_plays (
        id             INTEGER PRIMARY KEY AUTOINCREMENT,
        type           TEXT NOT NULL CHECK (type IN ('playlist', 'album')),
        collection_id  TEXT NOT NULL,
        title          TEXT NOT NULL,
        creator        TEXT,
        thumbnail_url  TEXT,
        played_at      INTEGER NOT NULL
      ) STRICT;

      CREATE INDEX idx_collection_plays_type_id
        ON collection_plays(type, collection_id);
      CREATE INDEX idx_collection_plays_played_at
        ON collection_plays(played_at);
    `);
  },
};
