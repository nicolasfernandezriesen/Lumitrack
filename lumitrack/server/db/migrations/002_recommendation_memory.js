// Memoria local para recomendación: catálogo de pistas + eventos de escucha.
export default {
  version: 2,
  name: "recommendation_memory",
  up(db) {
    db.exec(`
      CREATE TABLE tracks (
        video_id       TEXT PRIMARY KEY,
        title          TEXT NOT NULL,
        artist         TEXT,
        artist_id      TEXT,
        genre          TEXT,
        duration_ms    INTEGER,
        thumbnail_url  TEXT,
        first_seen_at  INTEGER NOT NULL,
        last_seen_at   INTEGER NOT NULL
      ) STRICT;

      CREATE INDEX idx_tracks_artist ON tracks(artist);
      CREATE INDEX idx_tracks_artist_id ON tracks(artist_id);
      CREATE INDEX idx_tracks_genre ON tracks(genre);

      CREATE TABLE play_events (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        video_id      TEXT NOT NULL REFERENCES tracks(video_id),
        started_at    INTEGER NOT NULL,
        ended_at      INTEGER,
        listened_ms   INTEGER NOT NULL DEFAULT 0,
        completed     INTEGER NOT NULL DEFAULT 0 CHECK (completed IN (0, 1)),
        skipped       INTEGER NOT NULL DEFAULT 0 CHECK (skipped IN (0, 1)),
        source        TEXT NOT NULL,
        signal        TEXT NOT NULL CHECK (
          signal IN ('positive', 'negative', 'soft_negative', 'neutral')
        ),
        created_at    INTEGER NOT NULL
      ) STRICT;

      CREATE INDEX idx_play_events_video_id ON play_events(video_id);
      CREATE INDEX idx_play_events_started_at ON play_events(started_at);
      CREATE INDEX idx_play_events_source ON play_events(source);
      CREATE INDEX idx_play_events_signal ON play_events(signal);
    `);
  },
};
