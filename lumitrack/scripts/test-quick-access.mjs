/**
 * Verifica el acceso rápido: rankings desde SQLite, registro de playlists/álbumes
 * y ensamblado de secciones (top + recomendados + respaldo de portada).
 * No usa red. Uso: node scripts/test-quick-access.mjs
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const dataDir = mkdtempSync(path.join(tmpdir(), "lumitrack-quick-access-"));
process.env.LUMITRACK_DATA_DIR = dataDir;

const { closeDb } = await import("../server/db/connection.js");
const tracksRepo = await import("../server/db/repositories/tracksRepository.js");
const playEventsRepo = await import(
  "../server/db/repositories/playEventsRepository.js"
);
const collectionRepo = await import(
  "../server/db/repositories/collectionPlaysRepository.js"
);
const artistProfilesRepo = await import(
  "../server/db/repositories/artistProfilesRepository.js"
);
const {
  LIST_SIZE,
  SECTION_SIZE,
  TOP_SLOTS,
  artistCandidatesFromTracks,
  assembleQuickAccess,
  fillSection,
  interleave,
  primaryArtistName,
  recordCollectionPlay,
} = await import("../server/services/quickAccessService.js");

const ID = (n) => String(n).padStart(11, "0");

function seedTrack(n, artist) {
  tracksRepo.upsert({
    videoId: ID(n),
    title: `Track ${n}`,
    artist,
    durationMs: 200_000,
  });
}

function play(n, { listenedMs = 200_000, completed = true, source = "manual" } = {}) {
  playEventsRepo.insert({
    videoId: ID(n),
    startedAt: Date.now(),
    listenedMs,
    completed,
    skipped: false,
    source,
    signal: completed ? "positive" : "neutral",
  });
}

const track = (n, extra = {}) => ({
  type: "song",
  videoId: ID(n),
  title: `Track ${n}`,
  artist: `Artist ${n}`,
  ...extra,
});
const artist = (n) => ({ type: "artist", artistId: `UC${String(n).padStart(12, "0")}`, title: `A${n}` });
const album = (n) => ({ type: "album", albumId: `MPRE${n}`, title: `Album ${n}` });
const playlist = (n) => ({ type: "playlist", playlistId: `PL${n}`, title: `Playlist ${n}` });

try {
  // ── utilidades puras ──
  assert.equal(primaryArtistName("Daft Punk, Pharrell Williams"), "Daft Punk");
  assert.equal(primaryArtistName("A & B"), "A");
  assert.equal(primaryArtistName("Dua Lipa feat. Elton John"), "Dua Lipa");
  assert.equal(primaryArtistName("  Gorillaz "), "Gorillaz");
  assert.equal(primaryArtistName(null), "");

  const filled = fillSection(
    5,
    [
      { items: [artist(1), artist(2), artist(3), artist(4)], badge: "top", max: 3 },
      { items: [artist(3), artist(5), artist(6), artist(7)], badge: "recommended" },
    ],
    (item) => item.artistId,
  );
  assert.deepEqual(
    filled.map((item) => `${item.badge}:${item.title}`),
    ["top:A1", "top:A2", "top:A3", "recommended:A5", "recommended:A6"],
    "3 top + resto recomendado, sin duplicados",
  );

  assert.deepEqual(
    interleave([[track(1), track(2)], [track(3), track(1), track(4)]]).map((t) => t.videoId),
    [ID(1), ID(3), ID(2), ID(4)],
    "intercala y deduplica",
  );
  assert.deepEqual(
    interleave([[track(1)], [track(2)]], new Set([ID(1)])).map((t) => t.videoId),
    [ID(2)],
    "respeta exclusiones",
  );

  const candidates = artistCandidatesFromTracks(
    [
      track(1, { artist: "Foo" }),
      track(2, { artist: "Bar" }),
      track(3, { artist: "Foo, Baz" }),
      track(4, { artist: "Desconocido" }),
      track(5, { artist: "Skip" }),
    ],
    new Set(["skip"]),
  );
  assert.deepEqual(
    candidates.map((c) => c.name),
    ["Foo", "Bar"],
    "agrupa por artista principal, descarta excluidos y desconocidos",
  );

  // ── rankings desde SQLite ──
  seedTrack(1, "Alpha");
  seedTrack(2, "alpha");
  seedTrack(3, "Beta");
  seedTrack(4, "Gamma");
  seedTrack(5, "Delta");
  seedTrack(6, "Desconocido");

  for (let i = 0; i < 3; i += 1) play(1);
  play(2); // mismo artista que 1 (distinto casing)
  for (let i = 0; i < 2; i += 1) play(3);
  play(4, { listenedMs: 5_000, completed: false }); // muy corta: no cuenta
  play(5, { source: "queue_remove" }); // quitada de cola: no cuenta
  play(6, { listenedMs: 45_000, completed: false }); // ≥30 s: cuenta (artista desconocido)

  const topTracks = playEventsRepo.getTopTracks(10);
  assert.deepEqual(
    topTracks.map((row) => [row.video_id, row.plays]),
    // Empate 2 vs 6 (1 reproducción): gana la más reciente (la 6).
    [
      [ID(1), 3],
      [ID(3), 2],
      [ID(6), 1],
      [ID(2), 1],
    ],
    "top canciones: solo escuchas válidas, por reproducciones y luego recencia",
  );
  assert.ok(!topTracks.some((row) => row.video_id === ID(4)), "excluye escuchas <30 s");
  assert.ok(!topTracks.some((row) => row.video_id === ID(5)), "excluye queue_remove");

  const topArtists = playEventsRepo.getTopArtists(5);
  assert.deepEqual(
    topArtists.map((row) => [row.artist.toLowerCase(), row.plays]),
    [["alpha", 4], ["beta", 2]],
    "top artistas: agrupa por nombre sin distinguir mayúsculas y omite desconocido",
  );

  assert.equal(playEventsRepo.getRecentPositiveSeeds(10).length, 3);
  assert.ok(playEventsRepo.getRecentVideoIds(10).includes(ID(4)), "recientes incluye todo lo reproducido");

  // ── playlists/álbumes ──
  recordCollectionPlay({ type: "playlist", id: "PLaaa", title: "Mix A", creator: "X", thumbnail: "https://img/a.jpg" });
  recordCollectionPlay({ type: "playlist", id: "PLbbb", title: "Mix B" });
  recordCollectionPlay({ type: "playlist", id: "PLaaa", title: "Mix A" });
  recordCollectionPlay({ type: "album", id: "MPREx", title: "Álbum X", creator: "Alpha", thumbnail: "javascript:alert(1)" });

  const topPlaylists = collectionRepo.getTop("playlist", 5);
  assert.deepEqual(topPlaylists.map((row) => [row.collection_id, row.plays]), [["PLaaa", 2], ["PLbbb", 1]]);
  assert.equal(topPlaylists[0].thumbnail_url, "https://img/a.jpg");
  const topAlbums = collectionRepo.getTop("album", 5);
  assert.equal(topAlbums.length, 1);
  assert.equal(topAlbums[0].thumbnail_url, null, "descarta thumbnails que no son http(s)");

  assert.throws(() => recordCollectionPlay({ type: "artist", id: "x", title: "t" }), /Tipo de colección/);
  assert.throws(() => recordCollectionPlay({ type: "album", id: "", title: "t" }), /ID de colección/);
  assert.throws(() => recordCollectionPlay({ type: "album", id: "x".repeat(200), title: "t" }), /ID de colección/);

  // ── caché de artistas ──
  artistProfilesRepo.upsert({ artistId: "UCabc", name: "Daft Punk", thumbnailUrl: "https://img/dp.jpg" });
  assert.equal(artistProfilesRepo.getByName("  DAFT punk ").artist_id, "UCabc");
  artistProfilesRepo.upsert({ artistId: "UCabc", name: "Daft Punk", thumbnailUrl: null });
  assert.equal(
    artistProfilesRepo.getById("UCabc").thumbnail_url,
    "https://img/dp.jpg",
    "no pisa la foto con null",
  );

  // ── ensamblado ──
  const homeSongs = Array.from({ length: 30 }, (_, i) => track(100 + i));
  const home = {
    songs: homeSongs,
    videos: [track(200), track(201)],
    playlists: [playlist(1), playlist(2), playlist(3), playlist(4), playlist(5), playlist(6)],
    albums: [album(1), album(2), album(3), album(4), album(5), album(6)],
  };
  const emptyRemote = {
    tracks: [],
    artists: [],
    albums: [],
    playlists: [],
    videos: [],
    homeArtists: [artist(90), artist(91), artist(92), artist(93), artist(94), artist(95)],
    fallbackVideos: [track(300), track(301), track(302), track(303)],
  };
  const emptyLocal = {
    topTracks: [],
    topArtists: [],
    topAlbums: [],
    topPlaylists: [],
    seeds: [],
    recent: [],
    hasHistory: false,
  };

  // Sin historial: todo sale de la portada y se marca "trending".
  const cold = assembleQuickAccess({ local: emptyLocal, remote: emptyRemote, home });
  assert.equal(cold.recommendedTracks.length, LIST_SIZE);
  assert.equal(cold.topTracks.length, 10, "el respaldo de top no repite lo ya recomendado");
  assert.equal(cold.artists.length, SECTION_SIZE);
  assert.equal(cold.albums.length, SECTION_SIZE);
  assert.equal(cold.playlists.length, SECTION_SIZE);
  assert.equal(cold.videos.length, SECTION_SIZE);
  for (const key of ["artists", "albums", "playlists", "videos"]) {
    assert.ok(cold[key].every((item) => item.badge === "trending"), `${key}: todo trending`);
  }
  const coldIds = new Set([...cold.recommendedTracks, ...cold.topTracks].map((t) => t.videoId));
  assert.equal(coldIds.size, cold.recommendedTracks.length + cold.topTracks.length, "sin repetidos entre listas");

  // Con historial completo: 3 top + 2 recomendados por sección.
  const localFull = {
    ...emptyLocal,
    hasHistory: true,
    topTracks: Array.from({ length: 6 }, (_, i) => track(i + 1, { source: "manual" })),
    topArtists: [artist(1), artist(2), artist(3)],
    topAlbums: [album(10), album(11), album(12)],
    topPlaylists: [playlist(10), playlist(11), playlist(12)],
  };
  const remoteFull = {
    ...emptyRemote,
    tracks: [track(1), track(2), ...Array.from({ length: 25 }, (_, i) => track(500 + i, { source: "recommender" }))],
    artists: [artist(1), artist(7), artist(8), artist(9)],
    albums: [album(20), album(21), album(22)],
    playlists: [playlist(20), playlist(21), playlist(22)],
    videos: [track(400), track(401), track(402), track(403), track(404), track(405)],
  };
  const full = assembleQuickAccess({ local: localFull, remote: remoteFull, home });

  assert.deepEqual(
    full.artists.map((a) => `${a.badge}:${a.title}`),
    ["top:A1", "top:A2", "top:A3", "recommended:A7", "recommended:A8"],
  );
  assert.deepEqual(
    full.albums.map((a) => `${a.badge}:${a.title}`),
    ["top:Album 10", "top:Album 11", "top:Album 12", "recommended:Album 20", "recommended:Album 21"],
  );
  assert.deepEqual(
    full.playlists.map((p) => `${p.badge}:${p.title}`),
    ["top:Playlist 10", "top:Playlist 11", "top:Playlist 12", "recommended:Playlist 20", "recommended:Playlist 21"],
  );
  assert.equal(full.videos.length, SECTION_SIZE);
  assert.ok(full.videos.every((v) => v.badge === "recommended"));

  const topIds = new Set(localFull.topTracks.map((t) => t.videoId));
  assert.ok(
    full.recommendedTracks.every((t) => !topIds.has(t.videoId)),
    "las recomendadas no repiten lo que ya está en 'más escuchadas'",
  );
  assert.equal(full.recommendedTracks.length, LIST_SIZE);
  assert.deepEqual(
    full.topTracks.slice(0, 6).map((t) => t.badge),
    Array(6).fill("top"),
  );
  assert.equal(full.topTracks.length, LIST_SIZE, "top se completa con tendencias hasta 20");

  // Con poco historial: los slots "top" faltantes se completan con recomendados.
  const localFew = { ...localFull, topArtists: [artist(1)], topAlbums: [], topPlaylists: [] };
  const few = assembleQuickAccess({ local: localFew, remote: remoteFull, home });
  assert.deepEqual(
    few.artists.map((a) => a.badge),
    ["top", "recommended", "recommended", "recommended", "trending"],
    "1 top + recomendados + respaldo hasta llegar a 5",
  );
  assert.equal(few.albums.length, SECTION_SIZE);
  assert.equal(few.playlists.length, SECTION_SIZE);
  assert.equal(TOP_SLOTS, 3);

  console.log("test-quick-access: OK");
} finally {
  closeDb();
  rmSync(dataDir, { recursive: true, force: true });
}
