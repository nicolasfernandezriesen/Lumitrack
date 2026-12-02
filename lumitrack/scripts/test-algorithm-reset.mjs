// Verifica el reinicio del algoritmo contra una DB temporal (no toca datos reales).
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const dataDir = mkdtempSync(path.join(tmpdir(), "lumitrack-reset-"));
process.env.LUMITRACK_DATA_DIR = dataDir;

const { getDb, closeDb } = await import("../server/db/connection.js");
const { resetAlgorithm } = await import(
  "../server/services/algorithmResetService.js"
);
const { ALGORITHM_TABLES } = await import(
  "../server/db/repositories/algorithmRepository.js"
);
const settings = await import("../server/services/settingsService.js");

try {
  const db = getDb();
  const now = Date.now();
  const id = "abcdefghijk";

  settings.updateSetting("fpsCap", 60);
  db.prepare(
    `INSERT INTO tracks (video_id, title, first_seen_at, last_seen_at)
     VALUES (?, 'T', ?, ?)`,
  ).run(id, now, now);
  db.prepare(
    `INSERT INTO play_events (video_id, started_at, source, signal, created_at)
     VALUES (?, ?, 'manual', 'positive', ?)`,
  ).run(id, now, now);
  db.prepare(
    `INSERT INTO track_features (video_id, bpm, status, analyzed_at)
     VALUES (?, 120, 'ready', ?)`,
  ).run(id, now);
  db.prepare(
    `INSERT INTO artist_profiles (artist_id, name, name_key, updated_at)
     VALUES ('UCx', 'A', 'a', ?)`,
  ).run(now);
  db.prepare(
    `INSERT INTO collection_plays (type, collection_id, title, played_at)
     VALUES ('album', 'x', 'X', ?)`,
  ).run(now);

  const deleted = resetAlgorithm();
  assert.deepEqual(Object.keys(deleted).sort(), [...ALGORITHM_TABLES].sort());

  for (const table of ALGORITHM_TABLES) {
    const { n } = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get();
    assert.equal(n, 0, `${table} debería quedar vacía`);
  }
  assert.equal(settings.getSettings().fpsCap, 60, "settings se conservan");

  // AUTOINCREMENT reiniciado: el próximo evento vuelve a tener id 1.
  db.prepare(
    `INSERT INTO tracks (video_id, title, first_seen_at, last_seen_at)
     VALUES (?, 'T', ?, ?)`,
  ).run(id, now, now);
  const ev = db
    .prepare(
      `INSERT INTO play_events (video_id, started_at, source, signal, created_at)
       VALUES (?, ?, 'manual', 'neutral', ?)`,
    )
    .run(id, now, now);
  assert.equal(Number(ev.lastInsertRowid), 1);

  console.log("OK: reinicio del algoritmo", deleted);
} finally {
  closeDb();
  rmSync(dataDir, { recursive: true, force: true });
}
