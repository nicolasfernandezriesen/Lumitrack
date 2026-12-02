import assert from "node:assert/strict";
import YTMusic from "ytmusic-api";
import * as audioCache from "../server/infrastructure/audioCache.js";
import * as playlistUrlCache from "../server/infrastructure/playlistUrlCache.js";
import {
  getArtistDetails,
  getPlaylistDetails,
  searchTracks,
} from "../server/services/searchService.js";
import { createPlaylistController } from "../src/services/playlist.js";

function buf(label) {
  return Buffer.from(label);
}

audioCache.clear();
playlistUrlCache.clear();

const originalInitialize = YTMusic.prototype.initialize;
const originalGetPlaylist = YTMusic.prototype.getPlaylist;
const originalGetPlaylistVideos = YTMusic.prototype.getPlaylistVideos;
const originalSearchPlaylists = YTMusic.prototype.searchPlaylists;
const originalGetArtist = YTMusic.prototype.getArtist;
const originalConstructRequest = YTMusic.prototype.constructRequest;
try {
  YTMusic.prototype.initialize = async function initialize() {};
  YTMusic.prototype.getPlaylist = async (playlistId) => ({
    playlistId,
    name: "Playlist de prueba",
  });
  YTMusic.prototype.getPlaylistVideos = async () =>
    Array.from({ length: 62 }, (_, index) => ({
      videoId: index === 61 ? "pl000000000" : `pl${String(index).padStart(9, "0")}`,
      name: `Canción ${index + 1}`,
      artist: { name: "Artista" },
      duration: 180,
    }));

  YTMusic.prototype.searchPlaylists = async () => [
    {
      playlistId: "PLtestplaylist",
      name: "Playlist de prueba",
      artist: { name: "Creador de prueba" },
      thumbnails: [
        { url: "https://images.example/cover-small", width: 60, height: 60 },
        { url: "https://images.example/cover-large", width: 544, height: 544 },
      ],
    },
  ];

  YTMusic.prototype.getArtist = async (artistId) => ({
    artistId,
    name: "Artista de prueba",
    thumbnails: [
      { url: "https://images.example/artist-small", width: 60, height: 60 },
      { url: "https://images.example/artist-large", width: 544, height: 544 },
    ],
    // Preview realista del shelf (~5). No debe limitar la playlist.
    topSongs: Array.from({ length: 5 }, (_, index) => ({
      videoId: `tp${String(index).padStart(9, "0")}`,
      name: `Preview ${index + 1}`,
      artist: { name: "Artista de prueba", artistId },
      album: { name: "Álbum preview" },
      duration: 180,
    })),
  });
  YTMusic.prototype.constructRequest = async (_endpoint, body = {}) => {
    const browseId = body.browseId || "";
    if (browseId === "UCemptycatalog") {
      return { contents: {} };
    }
    if (browseId.startsWith("UC")) {
      return {
        contents: {
          musicShelfRenderer: {
            title: {
              runs: [
                {
                  text: "Top songs",
                  navigationEndpoint: {
                    browseEndpoint: { browseId: "VLtestsongs" },
                  },
                },
              ],
            },
          },
        },
      };
    }
    if (browseId === "VLtestsongs") {
      return {
        contents: {
          musicPlaylistShelfRenderer: {
            contents: Array.from({ length: 45 }, (_, index) => ({
              musicResponsiveListItemRenderer: {
                playlistItemData: {
                  videoId: `ar${String(index).padStart(9, "0")}`,
                },
                flexColumns: [
                  {
                    musicResponsiveListItemFlexColumnRenderer: {
                      text: {
                        runs: [
                          {
                            text: `Éxito ${index + 1}`,
                            navigationEndpoint: {
                              watchEndpoint: {
                                videoId: `ar${String(index).padStart(9, "0")}`,
                              },
                            },
                          },
                          {
                            text: "Álbum de prueba",
                            navigationEndpoint: {
                              browseEndpoint: {
                                browseId: "MPREb_testalbum",
                              },
                            },
                          },
                        ],
                      },
                    },
                  },
                ],
                fixedColumns: [
                  {
                    musicResponsiveListItemFixedColumnRenderer: {
                      text: { runs: [{ text: "3:00" }] },
                    },
                  },
                ],
                thumbnail: {
                  musicThumbnailRenderer: {
                    thumbnail: {
                      thumbnails: [
                        {
                          url: "https://images.example/song",
                          width: 60,
                          height: 60,
                        },
                      ],
                    },
                  },
                },
              },
            })),
          },
        },
      };
    }
    return {};
  };

  const searchResults = await searchTracks("prueba", 12, "playlist");
  assert.equal(searchResults[0].creator, "Creador de prueba");
  assert.equal(
    searchResults[0].thumbnail,
    "https://images.example/cover-large",
    "usa la miniatura original de mayor resolución",
  );
  assert.deepEqual(searchResults[0].thumbnailCandidates, [
    "https://images.example/cover-large",
    "https://images.example/cover-small",
  ]);

  const artistDetails = await getArtistDetails("UCtestartist");
  assert.equal(artistDetails.title, "Artista de prueba");
  assert.equal(
    artistDetails.thumbnail,
    "https://images.example/artist-large",
    "usa la miniatura original de mayor resolución",
  );
  assert.equal(
    artistDetails.tracks.length,
    45,
    "usa la playlist Top songs expandida, no el preview de 5",
  );
  assert.equal(artistDetails.tracks[0].title, "Éxito 1");
  assert.equal(artistDetails.tracks[19].title, "Éxito 20");
  assert.equal(artistDetails.tracks[44].title, "Éxito 45");
  assert.equal(artistDetails.tracks[0].album, "Álbum de prueba");
  assert.equal(artistDetails.tracks[0].artistId, "UCtestartist");

  const artistFallback = await getArtistDetails("UCemptycatalog");
  assert.equal(artistFallback.tracks.length, 5);
  assert.equal(
    artistFallback.tracks[0].title,
    "Preview 1",
    "usa topSongs solo si no hay playlist Top songs",
  );

  const playlistDetails = await getPlaylistDetails(
    "PLtestplaylist",
    searchResults[0].creator,
  );
  assert.equal(playlistDetails.title, "Playlist de prueba");
  assert.equal(playlistDetails.creator, "Creador de prueba");
  assert.equal(
    playlistDetails.tracks.length,
    62,
    "carga todas las canciones de la playlist",
  );
  assert.equal(
    playlistDetails.tracks[0].videoId,
    playlistDetails.tracks[61].videoId,
    "preserva canciones repetidas dentro de la playlist",
  );
  assert.notEqual(
    playlistDetails.tracks[0].playlistEntryId,
    playlistDetails.tracks[61].playlistEntryId,
    "identifica de forma única cada aparición de una canción",
  );
} finally {
  YTMusic.prototype.initialize = originalInitialize;
  YTMusic.prototype.getPlaylist = originalGetPlaylist;
  YTMusic.prototype.getPlaylistVideos = originalGetPlaylistVideos;
  YTMusic.prototype.searchPlaylists = originalSearchPlaylists;
  YTMusic.prototype.getArtist = originalGetArtist;
  YTMusic.prototype.constructRequest = originalConstructRequest;
}

// --- audioCache: historial + actual + next (defaults = preset alto: hist 4, prefetch 2) ---
audioCache.clear();
audioCache.markCurrent("aaa11111111");
audioCache.set("aaa11111111", buf("a"), "audio/webm", "current");
assert.equal(audioCache.has("aaa11111111"), true);

audioCache.markCurrent("bbb22222222");
audioCache.set("bbb22222222", buf("b"), "audio/webm", "current");
assert.equal(
  audioCache.has("aaa11111111"),
  true,
  "historial conserva la anterior",
);
assert.equal(audioCache.has("bbb22222222"), true);

audioCache.markNext("ccc33333333");
audioCache.set("ccc33333333", buf("c"), "audio/webm", "next");
assert.equal(audioCache.has("ccc33333333"), true);

for (const id of ["ddd44444444", "eee55555555", "fff66666666", "ggg77777777"]) {
  audioCache.markCurrent(id);
  audioCache.set(id, buf(id), "audio/webm", "current");
}

// tope = history(4) + prefetch(2) + current(1)
assert.ok(
  audioCache.size() <= 7,
  `size=${audioCache.size()} no debe crecer sin límite`,
);
assert.equal(
  audioCache.has("aaa11111111"),
  false,
  "el historial más viejo se recorta",
);
assert.equal(audioCache.has("ggg77777777"), true);

audioCache.markNext(["hhh88888888", "iii99999999"]);
audioCache.set("hhh88888888", buf("old next"), "audio/webm", "next");
audioCache.discardNext("hhh88888888");
assert.equal(
  audioCache.has("hhh88888888"),
  false,
  "la siguiente reemplazada sale de caché",
);
assert.equal(audioCache.getNextIds().includes("hhh88888888"), false);

globalThis.fetch = async () => ({
  ok: true,
  json: async () => ({ results: [] }),
});
const playlist = createPlaylistController();
const current = { videoId: "cur00000001", title: "Actual" };
const generatedNext = { videoId: "gen00000001", title: "Generada" };
const selectedNext = { videoId: "sel00000001", title: "Elegida" };
await playlist.playFromSelection(current);
playlist.playNext(generatedNext);
playlist.playNext(selectedNext);
assert.deepEqual(
  playlist.snapshot().upcoming.map((track) => track.videoId),
  [selectedNext.videoId, generatedNext.videoId],
  "la elegida pasa al frente sin perder la cola generada",
);
assert.equal((await playlist.goNext()).videoId, selectedNext.videoId);
assert.equal(playlist.peekNext().videoId, generatedNext.videoId);
playlist.removeTrack(generatedNext.videoId);
assert.equal(
  playlist.snapshot().upcoming.length,
  0,
  "la canción se quita de la cola",
);

const queueSelection = createPlaylistController();
await queueSelection.playFromSelection(current);
const queuedTracks = Array.from({ length: 5 }, (_, index) => ({
  videoId: `queue${String(index + 1).padStart(7, "0")}`,
  title: `En cola ${index + 1}`,
}));
for (const track of queuedTracks.slice().reverse()) {
  queueSelection.playNext(track);
}
await queueSelection.playFromSelection(queuedTracks[3]);
assert.equal(
  queueSelection.snapshot().current.videoId,
  queuedTracks[3].videoId,
  "la canción seleccionada de la cola pasa a reproducirse",
);
assert.deepEqual(
  queueSelection.snapshot().upcoming.map((track) => track.videoId),
  [queuedTracks[0], queuedTracks[1], queuedTracks[2], queuedTracks[4]].map(
    (track) => track.videoId,
  ),
  "al seleccionar una canción de la cola, las demás conservan su orden",
);

const longPlaylist = createPlaylistController();
for (let index = 0; index < 12; index += 1) {
  const videoId = `old${String(index).padStart(8, "0")}`;
  await longPlaylist.playFromSelection({
    videoId,
    title: `Escuchada ${index}`,
  });
}
assert.equal(
  longPlaylist.snapshot().history.length,
  11,
  "conserva el historial dentro del límite (default alto=15)",
);
assert.equal(longPlaylist.snapshot().history[0].videoId, "old00000010");

const historySelection = createPlaylistController();
for (let index = 0; index < 12; index += 1) {
  await historySelection.playFromSelection({
    videoId: `heard${String(index).padStart(6, "0")}`,
    title: `Escuchada ${index}`,
  });
}
const historyBeforeSelection = historySelection.snapshot().history;
const selectedFromHistory = historyBeforeSelection[7];
const existingUpcoming = {
  videoId: "existing_queue",
  title: "Ya en cola",
};
historySelection.playNext(existingUpcoming);
await historySelection.playFromSelection(selectedFromHistory);
assert.equal(
  historySelection.snapshot().current.videoId,
  selectedFromHistory.videoId,
  "la canción elegida de escuchadas pasa a reproducirse",
);
assert.deepEqual(
  historySelection.snapshot().history.map((track) => track.videoId),
  historyBeforeSelection.slice(8).map((track) => track.videoId),
  "al repetir una canción, el historial conserva solo las más antiguas",
);
assert.deepEqual(
  historySelection.snapshot().upcoming.map((track) => track.videoId),
  [
    ...historyBeforeSelection
      .slice(0, 7)
      .reverse()
      .map((track) => track.videoId),
    existingUpcoming.videoId,
  ],
  "las más recientes vuelven a la cola en orden antes de las existentes",
);

longPlaylist.removeTrack("old00000010");
assert.equal(
  longPlaylist.snapshot().history.length,
  10,
  "permite quitar una canción escuchada",
);
assert.equal(
  longPlaylist
    .snapshot()
    .history.some((track) => track.videoId === "old00000010"),
  false,
);
const replayedTrack = longPlaylist.snapshot().history[0];
await longPlaylist.playFromSelection(replayedTrack);
assert.equal(
  longPlaylist.snapshot().current.videoId,
  replayedTrack.videoId,
  "permite reproducir una canción ya escuchada",
);
assert.equal(
  longPlaylist
    .snapshot()
    .history.some((track) => track.videoId === replayedTrack.videoId),
  false,
  "la canción reproducida sale del historial",
);

for (let index = 0; index < 22; index += 1) {
  longPlaylist.playNext({
    videoId: `next${String(index).padStart(7, "0")}`,
    title: `Próxima ${index}`,
  });
}
assert.equal(
  longPlaylist.snapshot().upcoming.length,
  22,
  "conserva más de veinte próximas al agregar canciones manualmente",
);

const originalFetch = globalThis.fetch;
const relatedCatalog = Array.from({ length: 60 }, (_, index) => ({
  videoId: `rel${String(index).padStart(8, "0")}`,
  title: `Relacionada ${index}`,
}));
globalThis.fetch = async (input) => {
  const url = new URL(input, "http://localhost");
  const excluded = new Set((url.searchParams.get("exclude") || "").split(","));
  return {
    ok: true,
    json: async () => ({
      results: relatedCatalog
        .filter((track) => !excluded.has(track.videoId))
        .slice(0, 40),
    }),
  };
};

const playlistTracks = Array.from({ length: 62 }, (_, index) => ({
  videoId: `pl${String(index + 1).padStart(9, "0")}`,
  title: `Canción de playlist ${index + 1}`,
}));
const fullPlaylist = createPlaylistController();
await fullPlaylist.playPlaylist(playlistTracks, 3);
assert.equal(
  fullPlaylist.snapshot().current.videoId,
  playlistTracks[3].videoId,
  "inicia la playlist desde la canción seleccionada",
);
assert.deepEqual(
  fullPlaylist.snapshot().upcoming.map((track) => track.videoId),
  playlistTracks.slice(4).map((track) => track.videoId),
  "mantiene todas las canciones restantes de una playlist de 62 canciones",
);
assert.equal((await fullPlaylist.goNext()).videoId, playlistTracks[4].videoId);
assert.equal(
  fullPlaylist.snapshot().upcoming.length,
  57,
  "no agrega canciones dinámicas mientras quedan canciones de la playlist",
);

const duplicateVideoId = "dup00000001";
const duplicatePlaylist = createPlaylistController();
await duplicatePlaylist.playPlaylist(
  [
    { videoId: duplicateVideoId, title: "Repetida 1" },
    { videoId: "unique000001", title: "Única" },
    { videoId: duplicateVideoId, title: "Repetida 2" },
  ],
  0,
);
const secondOccurrence = duplicatePlaylist.snapshot().upcoming[1];
await duplicatePlaylist.playFromSelection(secondOccurrence);
assert.equal(
  duplicatePlaylist.snapshot().current.playlistEntryId,
  secondOccurrence.playlistEntryId,
  "permite seleccionar una aparición concreta de una canción repetida",
);
assert.deepEqual(
  duplicatePlaylist.snapshot().upcoming.map((track) => track.title),
  ["Única"],
  "al seleccionar una aparición, conserva las demás pistas en cola",
);

const refillPlaylist = createPlaylistController();
await refillPlaylist.playFromSelection({
  videoId: "refill_cur1",
  title: "Actual para rellenar",
});
assert.equal(
  refillPlaylist.snapshot().upcoming.length,
  30,
  "la cola inicia con el límite de próximas (default alto=30)",
);

const firstRelated = refillPlaylist.peekNext();
assert.equal((await refillPlaylist.goNext()).videoId, firstRelated.videoId);
await new Promise((resolve) => setTimeout(resolve, 0));
assert.equal(
  refillPlaylist.snapshot().upcoming.length,
  30,
  "al avanzar, rellena para mantener el límite de próximas",
);

const removedRelated = refillPlaylist.snapshot().upcoming[5];
refillPlaylist.removeTrack(removedRelated.videoId);
await new Promise((resolve) => setTimeout(resolve, 0));
assert.equal(
  refillPlaylist.snapshot().upcoming.length,
  30,
  "al quitar una próxima, agrega una canción de reemplazo",
);
assert.equal(
  refillPlaylist.snapshot().upcoming.some(
    (track) => track.videoId === removedRelated.videoId,
  ),
  false,
  "la canción quitada no se vuelve a agregar inmediatamente",
);
globalThis.fetch = originalFetch;

// --- playlistUrlCache: actual + hist(4 alto) + 20 próximas ---
const fake = (id) => ({
  url: `https://example.com/${id}`,
  contentType: "audio/webm",
  expiresAt: Date.now() + 60_000,
});

playlistUrlCache.clear();
playlistUrlCache.setWindow({
  current: "cur000000001",
  history: [
    "h1________1",
    "h2________2",
    "h3________3",
    "h4________4",
    "h5________5",
    "h6________6",
    "h7________7",
    "h8________8",
    "h9________9",
    "h10_______0",
  ],
  upcoming: Array.from(
    { length: 22 },
    (_, index) => `u${String(index + 1).padStart(10, "0")}`,
  ),
});

const windowIds = playlistUrlCache.windowIds();
assert.equal(windowIds.length, 25);
assert.ok(windowIds.includes("cur000000001"));
assert.ok(windowIds.includes("h4________4"));
assert.ok(!windowIds.includes("h5________5"));
assert.ok(windowIds.includes("u0000000001"));
assert.ok(windowIds.includes("u0000000020"));
assert.ok(!windowIds.includes("u0000000021"));

for (const id of windowIds) playlistUrlCache.set(id, fake(id));
playlistUrlCache.set("outsider001", fake("outsider001"));
assert.equal(
  playlistUrlCache.get("outsider001"),
  null,
  "fuera de ventana se evicta",
);
assert.ok(playlistUrlCache.get("cur000000001"));

console.log("cache tests ok");
