// Acceso rápido: arma el contenido del modal inicial (canciones, artistas,
// álbumes, playlists y videos) con el historial local y el ranking existente.
//
// - Lo "más escuchado" se calcula fresco desde SQLite (barato).
// - Lo "recomendado" usa la red (YT Music) + rankCandidates; se cachea con TTL
//   y stale-while-revalidate para que abrir el modal sea instantáneo.
// - Sin historial, cada sección cae a la portada de YT Music ("trending").
import * as playEventsRepo from "../db/repositories/playEventsRepository.js";
import * as collectionPlaysRepo from "../db/repositories/collectionPlaysRepository.js";
import * as artistProfilesRepo from "../db/repositories/artistProfilesRepository.js";
import {
  getHomeFeed,
  getRelatedTracks,
  isOpenablePlaylistId,
  searchTracks,
} from "./searchService.js";
import { rankCandidates } from "./recommendationService.js";

export const SECTION_SIZE = 5;
export const LIST_SIZE = 20;
export const TOP_SLOTS = 3;

const REMOTE_TTL_MS = 10 * 60 * 1000;
const HOME_TTL_MS = 30 * 60 * 1000;
const SEED_COUNT = 4;
const RECENT_EXCLUDE = 60;
const CHANNEL_ID_RE = /^UC[\w-]{10,}$/;

const EMPTY_HOME = Object.freeze({
  songs: [],
  videos: [],
  playlists: [],
  albums: [],
});

const EMPTY_REMOTE = Object.freeze({
  tracks: [],
  artists: [],
  albums: [],
  playlists: [],
  videos: [],
  homeArtists: [],
  fallbackVideos: [],
});

// ───────────────────────── utilidades ─────────────────────────

async function safe(task, fallback, label) {
  try {
    return await task();
  } catch (err) {
    console.warn(`[quick-access] ${label} falló:`, err?.message || err);
    return fallback;
  }
}

function nameKey(value) {
  return artistProfilesRepo.nameKey(value);
}

/** "A, B" / "A & B" / "A feat. B" → "A". */
export function primaryArtistName(artist) {
  if (typeof artist !== "string") return "";
  return artist.split(/\s*(?:,|&|\bfeat\.?|\bft\.?)\s*/i)[0].trim();
}

/**
 * Rellena `size` items recorriendo grupos en orden, con tope por grupo y
 * sin repetir identidad. Cada item recibe el `badge` de su grupo.
 */
export function fillSection(size, groups, keyOf) {
  const out = [];
  const seen = new Set();
  for (const { items, badge, max = size } of groups) {
    let taken = 0;
    for (const item of items || []) {
      if (out.length >= size || taken >= max) break;
      const key = keyOf(item);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push({ ...item, badge });
      taken += 1;
    }
    if (out.length >= size) break;
  }
  return out;
}

// ───────────────────────── datos locales ─────────────────────────

function trackFromRow(row) {
  return {
    type: "song",
    videoId: row.video_id,
    title: row.title,
    artist: row.artist || "Desconocido",
    artistId: row.artist_id || null,
    genre: row.genre || null,
    album: null,
    thumbnail:
      row.thumbnail_url || `https://i.ytimg.com/vi/${row.video_id}/hqdefault.jpg`,
    duration: row.duration_ms ? Math.round(row.duration_ms / 1000) : null,
    // Elegida explícitamente por el usuario: pesa como escucha manual.
    source: "manual",
  };
}

function playlistFromRow(row) {
  const creator = row.creator || "Desconocido";
  return {
    type: "playlist",
    playlistId: row.collection_id,
    title: row.title,
    creator,
    subtitle: creator === "Desconocido" ? "Playlist" : `Playlist • ${creator}`,
    thumbnail: row.thumbnail_url || "",
  };
}

function albumFromRow(row) {
  return {
    type: "album",
    albumId: row.collection_id,
    playlistId: "",
    title: row.title,
    artist: row.creator || "",
    year: null,
    subtitle: row.creator || "Álbum",
    thumbnail: row.thumbnail_url || "",
  };
}

/** Negativos de sesión: nombres que no se pudieron resolver a un artista. */
const unresolvedArtists = new Set();

/**
 * Resuelve nombre → artista de YT Music con foto, cacheando en SQLite.
 * @returns {Promise<object | null>}
 */
export async function resolveArtist({ name, artistId = null }) {
  const cleanName = primaryArtistName(name);
  if (!cleanName && !artistId) return null;
  const known = CHANNEL_ID_RE.test(artistId || "") ? artistId : null;

  const toItem = (id, title, thumbnail) => ({
    type: "artist",
    artistId: id,
    title,
    subtitle: "Artista",
    thumbnail: thumbnail || "",
  });

  try {
    // Por nombre primero: el artist_id de una canción (canal del tema) no
    // siempre coincide con el ID que devuelve la búsqueda de artistas.
    const cached =
      (cleanName && artistProfilesRepo.getByName(cleanName)) ||
      (known && artistProfilesRepo.getById(known));
    if (cached?.thumbnail_url) {
      return toItem(cached.artist_id, cached.name, cached.thumbnail_url);
    }
  } catch (err) {
    console.warn("[quick-access] caché de artistas no disponible:", err.message);
  }

  const missKey = known || nameKey(cleanName);
  if (unresolvedArtists.has(missKey)) {
    return known ? toItem(known, cleanName, "") : null;
  }

  let matches = [];
  try {
    matches = await searchTracks(cleanName, 5, "artist");
  } catch (err) {
    console.warn("[quick-access] búsqueda de artista falló:", err.message);
    return known ? toItem(known, cleanName, "") : null;
  }

  const lower = nameKey(cleanName);
  const found =
    (known && matches.find((match) => match.artistId === known)) ||
    matches.find((match) => nameKey(match.title) === lower) ||
    matches.find(
      (match) =>
        nameKey(match.title).includes(lower) ||
        (lower && lower.includes(nameKey(match.title)) && nameKey(match.title)),
    );

  if (!found?.artistId) {
    unresolvedArtists.add(missKey);
    return known ? toItem(known, cleanName, "") : null;
  }

  try {
    artistProfilesRepo.upsert({
      artistId: found.artistId,
      name: found.title,
      thumbnailUrl: found.thumbnail || null,
    });
  } catch {
    // La caché es opcional.
  }
  return toItem(found.artistId, found.title, found.thumbnail);
}

/** Lee historial local; nunca lanza (DB caída ⇒ historial vacío). */
async function readLocal() {
  const empty = {
    topTracks: [],
    topArtists: [],
    topAlbums: [],
    topPlaylists: [],
    seeds: [],
    recent: [],
    hasHistory: false,
  };

  let rows;
  try {
    rows = {
      tracks: playEventsRepo.getTopTracks(LIST_SIZE),
      artists: playEventsRepo.getTopArtists(TOP_SLOTS),
      albums: collectionPlaysRepo.getTop("album", TOP_SLOTS),
      playlists: collectionPlaysRepo.getTop("playlist", TOP_SLOTS),
      seeds: playEventsRepo.getRecentPositiveSeeds(SEED_COUNT),
      recent: playEventsRepo.getRecentVideoIds(RECENT_EXCLUDE),
    };
  } catch (err) {
    console.warn("[quick-access] historial local no disponible:", err.message);
    return empty;
  }

  const topArtists = (
    await Promise.all(
      rows.artists.map((row) =>
        safe(
          () => resolveArtist({ name: row.artist, artistId: row.artist_id }),
          null,
          "resolver artista",
        ),
      ),
    )
  ).filter(Boolean);

  const topTracks = rows.tracks.map(trackFromRow);
  return {
    topTracks,
    topArtists,
    topAlbums: rows.albums.map(albumFromRow),
    topPlaylists: rows.playlists.map(playlistFromRow),
    seeds: rows.seeds.map((row) => row.video_id),
    recent: rows.recent,
    hasHistory: topTracks.length > 0,
  };
}

// ───────────────────────── recomendaciones remotas ─────────────────────────

/** Mezcla listas intercalando para que ninguna semilla domine. */
export function interleave(lists, exclude = new Set()) {
  const seen = new Set(exclude);
  const out = [];
  const longest = Math.max(0, ...lists.map((list) => list.length));
  for (let i = 0; i < longest; i += 1) {
    for (const list of lists) {
      const track = list[i];
      if (!track?.videoId || seen.has(track.videoId)) continue;
      seen.add(track.videoId);
      out.push(track);
    }
  }
  return out;
}

async function buildRecommendedTracks(local) {
  if (!local.seeds.length) return [];

  const settled = await Promise.allSettled(
    local.seeds.map((videoId) =>
      getRelatedTracks(videoId, { limit: 25, excludeIds: local.recent }),
    ),
  );
  const lists = settled
    .filter((result) => result.status === "fulfilled")
    .map((result) => result.value);
  const merged = interleave(lists, new Set(local.recent));
  if (!merged.length) return [];

  try {
    const ranked = rankCandidates(merged, {}, local.recent, { limit: 40 });
    return ranked.map((track) => {
      const {
        recommendationScore: _score,
        recommendation: _breakdown,
        explorationPick: _pick,
        ...publicTrack
      } = track;
      return publicTrack;
    });
  } catch (err) {
    console.warn("[quick-access] ranking falló, uso orden de YT:", err.message);
    return merged.slice(0, 40).map((track) => ({ ...track, source: "recommender" }));
  }
}

/** Artistas de las canciones mejor rankeadas, sin repetir los del top. */
export function artistCandidatesFromTracks(tracks, excludeKeys = new Set()) {
  const scores = new Map();
  tracks.forEach((track, index) => {
    const name = primaryArtistName(track.artist);
    const key = nameKey(name);
    if (!key || key === "desconocido" || excludeKeys.has(key)) return;
    const entry = scores.get(key) || {
      name,
      artistId: track.artistId || null,
      score: 0,
    };
    entry.score += tracks.length - index;
    if (!entry.artistId && track.artistId) entry.artistId = track.artistId;
    scores.set(key, entry);
  });
  return [...scores.values()].sort((a, b) => b.score - a.score);
}

function createHomeCache() {
  return { value: null, at: 0, promise: null };
}

let homeCache = createHomeCache();

async function getHome() {
  const now = Date.now();
  const cache = homeCache;
  if (cache.value && now - cache.at < HOME_TTL_MS) return cache.value;
  if (!cache.promise) {
    cache.promise = getHomeFeed()
      .then((value) => {
        cache.value = value;
        cache.at = Date.now();
        return value;
      })
      .catch((err) => {
        console.warn("[quick-access] portada de YT no disponible:", err.message);
        return cache.value || EMPTY_HOME;
      })
      .finally(() => {
        cache.promise = null;
      });
  }
  return cache.promise;
}

async function buildRemote(local) {
  // La portada de YT Music no depende de las semillas: arranca en paralelo.
  const homePromise = getHome();
  const tracks = await safe(() => buildRecommendedTracks(local), [], "recomendadas");

  const topArtistKeys = new Set(
    local.topArtists.map((artist) => nameKey(artist.title)),
  );
  const artistCandidates = artistCandidatesFromTracks(tracks, topArtistKeys);

  // Nombres base para consultas personalizadas (top primero, luego recomendados).
  const affinityNames = [
    ...local.topArtists.map((artist) => artist.title),
    ...artistCandidates.map((candidate) => candidate.name),
  ].filter((name, i, all) => all.indexOf(name) === i);

  // Artistas, álbumes, playlists, videos y portada corren en paralelo.
  const [resolvedArtists, albums, playlists, videos, home] = await Promise.all([
    Promise.all(
      artistCandidates
        .slice(0, 6)
        .map((candidate) =>
          safe(() => resolveArtist(candidate), null, "artista recomendado"),
        ),
    ),
    collectAlbums(affinityNames.slice(0, 3)),
    collectPlaylists(affinityNames.slice(0, 2)),
    collectVideos(affinityNames.slice(0, 3)),
    homePromise,
  ]);
  const artists = resolvedArtists.filter(Boolean);

  // Respaldo sin historial: artistas de la portada y videos genéricos en paralelo.
  const needHomeArtists = artists.length + local.topArtists.length < SECTION_SIZE;
  const needFallbackVideos = videos.length + home.videos.length < SECTION_SIZE;
  const [homeArtists, fallbackVideos] = await Promise.all([
    needHomeArtists ? resolveHomeArtists(home, topArtistKeys) : Promise.resolve([]),
    needFallbackVideos
      ? safe(
          () => searchTracks("top music videos", 10, "video"),
          [],
          "videos de respaldo",
        )
      : Promise.resolve([]),
  ]);

  return {
    tracks,
    artists,
    albums,
    playlists,
    videos,
    homeArtists,
    fallbackVideos,
  };
}

async function collectAlbums(names) {
  const lists = await Promise.all(
    names.map((name) =>
      safe(
        async () => {
          const matches = await searchTracks(name, 8, "album");
          const key = nameKey(name);
          return matches
            .filter((album) => nameKey(album.artist).includes(key))
            .slice(0, 2);
        },
        [],
        "álbumes",
      ),
    ),
  );
  return interleaveBy(lists, (album) => album.albumId);
}

async function collectPlaylists(names) {
  const lists = await Promise.all(
    names.map((name) =>
      safe(
        async () =>
          (await searchTracks(`${name} mix`, 6, "playlist"))
            .filter((playlist) => isOpenablePlaylistId(playlist.playlistId))
            .slice(0, 4),
        [],
        "playlists",
      ),
    ),
  );
  return interleaveBy(lists, (playlist) => playlist.playlistId);
}

async function collectVideos(names) {
  const lists = await Promise.all(
    names.map((name) =>
      safe(
        () => searchTracks(`${name} official video`, 4, "video"),
        [],
        "videos",
      ),
    ),
  );
  return interleaveBy(lists, (video) => video.videoId);
}

function interleaveBy(lists, keyOf) {
  const seen = new Set();
  const out = [];
  const longest = Math.max(0, ...lists.map((list) => list.length));
  for (let i = 0; i < longest; i += 1) {
    for (const list of lists) {
      const item = list[i];
      const key = item ? keyOf(item) : "";
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push(item);
    }
  }
  return out;
}

async function resolveHomeArtists(home, excludeKeys) {
  const seen = new Set(excludeKeys);
  const candidates = [];
  for (const track of [...home.songs, ...home.videos]) {
    const name = primaryArtistName(track.artist);
    const key = nameKey(name);
    if (!key || key === "desconocido" || seen.has(key)) continue;
    seen.add(key);
    candidates.push({ name, artistId: track.artistId || null });
    if (candidates.length >= 6) break;
  }
  const resolved = await Promise.all(
    candidates.map((candidate) =>
      safe(() => resolveArtist(candidate), null, "artista de portada"),
    ),
  );
  return resolved.filter(Boolean);
}

function createRemoteCache() {
  return {
    value: null,
    at: 0,
    signature: "",
    personalized: false,
    promise: null,
  };
}

let remoteCache = createRemoteCache();

/**
 * Descarta las recomendaciones personalizadas cacheadas (reinicio del
 * algoritmo). Un refresco en curso escribe sobre el objeto viejo, no sobre el nuevo.
 */
export function clearQuickAccessCache() {
  remoteCache = createRemoteCache();
}

/** Stale-while-revalidate: devuelve lo cacheado y refresca en segundo plano. */
async function getRemote(local) {
  const signature = [
    local.seeds.join(","),
    local.topArtists.map((artist) => artist.artistId).join(","),
  ].join("|");
  const now = Date.now();
  const cache = remoteCache;
  const fresh =
    cache.value &&
    cache.signature === signature &&
    now - cache.at < REMOTE_TTL_MS;
  if (fresh) return cache.value;

  if (!cache.promise) {
    cache.promise = buildRemote(local)
      .then((value) => {
        cache.value = value;
        cache.at = Date.now();
        cache.signature = signature;
        cache.personalized = local.seeds.length > 0;
        return value;
      })
      .catch((err) => {
        console.warn("[quick-access] recomendaciones fallaron:", err?.message || err);
        return null;
      })
      .finally(() => {
        cache.promise = null;
      });
  }

  // Caché vieja pero personalizada ⇒ se sirve mientras se refresca. Si la
  // caché era de un usuario sin historial y ya hay semillas, se espera: servir
  // tendencias a quien ya escuchó música se ve como si el algoritmo no anduviera.
  const staleIsUsable =
    cache.value && (cache.personalized || local.seeds.length === 0);
  if (staleIsUsable) return cache.value;
  return (await cache.promise) || cache.value || EMPTY_REMOTE;
}

// ───────────────────────── ensamblado ─────────────────────────

/**
 * Combina historial local + recomendaciones + portada en las 6 secciones.
 * Pura: no toca red ni DB (testeable).
 */
export function assembleQuickAccess({ local, remote, home }) {
  const topTrackIds = new Set(local.topTracks.map((track) => track.videoId));

  const recommendedTracks = fillSection(
    LIST_SIZE,
    [
      {
        items: remote.tracks.filter((track) => !topTrackIds.has(track.videoId)),
        badge: "recommended",
      },
      {
        items: home.songs.filter((track) => !topTrackIds.has(track.videoId)),
        badge: "trending",
      },
    ],
    (track) => track.videoId,
  );
  const recommendedIds = new Set(recommendedTracks.map((track) => track.videoId));

  const topTracks = fillSection(
    LIST_SIZE,
    [
      { items: local.topTracks, badge: "top" },
      {
        items: home.songs.filter((track) => !recommendedIds.has(track.videoId)),
        badge: "trending",
      },
    ],
    (track) => track.videoId,
  );

  const artists = fillSection(
    SECTION_SIZE,
    [
      { items: local.topArtists, badge: "top", max: TOP_SLOTS },
      { items: remote.artists, badge: "recommended" },
      { items: remote.homeArtists, badge: "trending" },
    ],
    (artist) => artist.artistId,
  );

  const albums = fillSection(
    SECTION_SIZE,
    [
      { items: local.topAlbums, badge: "top", max: TOP_SLOTS },
      { items: remote.albums, badge: "recommended" },
      { items: home.albums, badge: "trending" },
    ],
    (album) => album.albumId,
  );

  const playlists = fillSection(
    SECTION_SIZE,
    [
      { items: local.topPlaylists, badge: "top", max: TOP_SLOTS },
      { items: remote.playlists, badge: "recommended" },
      { items: home.playlists, badge: "trending" },
    ],
    (playlist) => playlist.playlistId,
  );

  const videos = fillSection(
    SECTION_SIZE,
    [
      { items: remote.videos, badge: "recommended" },
      { items: home.videos, badge: "trending" },
      { items: remote.fallbackVideos, badge: "trending" },
    ],
    (video) => video.videoId,
  );

  return { recommendedTracks, topTracks, artists, albums, playlists, videos };
}

/**
 * Contenido completo del modal de acceso rápido.
 * Con `refresh`, descarta la caché de recomendaciones y de portada para
 * reconstruir cada sección (un refresco en curso escribe en el objeto viejo).
 * @returns {Promise<{ generatedAt: number, personalized: boolean, sections: object }>}
 */
export async function getQuickAccess({ refresh = false } = {}) {
  if (refresh) {
    remoteCache = createRemoteCache();
    homeCache = createHomeCache();
  }
  const local = await readLocal();
  const [remote, home] = await Promise.all([getRemote(local), getHome()]);
  const sections = assembleQuickAccess({ local, remote, home });
  return {
    generatedAt: Date.now(),
    personalized: local.hasHistory,
    sections,
  };
}

/** Precalienta cachés al arrancar (el modal se abre solo al iniciar la app). */
export function warmQuickAccess() {
  void getQuickAccess().catch((err) => {
    console.warn("[quick-access] precalentado falló:", err?.message || err);
  });
}

/**
 * Registra una playlist/álbum reproducido para el ranking de "más escuchados".
 * @param {{ type: string, id: string, title: string, creator?: string, thumbnail?: string }} input
 */
export function recordCollectionPlay(input) {
  const type = input?.type;
  if (!collectionPlaysRepo.COLLECTION_TYPES.includes(type)) {
    throw Object.assign(new Error("Tipo de colección inválido."), { status: 400 });
  }
  const id = typeof input.id === "string" ? input.id.trim() : "";
  if (!id || id.length > 120) {
    throw Object.assign(new Error("ID de colección inválido."), { status: 400 });
  }
  const title =
    typeof input.title === "string" && input.title.trim()
      ? input.title.trim().slice(0, 200)
      : "Sin título";
  const creator =
    typeof input.creator === "string" && input.creator.trim()
      ? input.creator.trim().slice(0, 200)
      : null;
  const thumbnail =
    typeof input.thumbnail === "string" && /^https?:\/\//.test(input.thumbnail)
      ? input.thumbnail.slice(0, 500)
      : null;

  collectionPlaysRepo.insert({
    type,
    collectionId: id,
    title,
    creator,
    thumbnailUrl: thumbnail,
  });
}
