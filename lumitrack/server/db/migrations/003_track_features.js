// Features musicales derivadas de análisis diferido (ffmpeg). Sin blobs en SQLite.
export default {
  version: 3,
  name: "track_features",
  up(db) {
    db.exec(`
      CREATE TABLE track_features (
        video_id      TEXT PRIMARY KEY REFERENCES tracks(video_id),
        bpm           REAL,
        energy        REAL,
        bass          REAL,
        mids          REAL,
        treble        REAL,
        lufs_i        REAL,
        status        TEXT NOT NULL CHECK (
          status IN ('pending', 'ready', 'error')
        ),
        error         TEXT,
        analyzed_at   INTEGER NOT NULL
      ) STRICT;

      CREATE INDEX idx_track_features_status ON track_features(status);
    `);
  },
};
