// Busca metadata con ytmusic-api; yt-dlp se reserva para el streaming.
import YTMusic from "ytmusic-api";

const VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;

/** Cliente reutilizable; se inicializa una vez por proceso. */
let clientPromise = null;

export function getClient() {
  if (!clientPromise) {
    clientPromise = (async () => {
      const ytmusic = new YTMusic();
      await ytmusic.initialize();
      return ytmusic;
    })().catch((err) => {
      clientPromise = null;
      throw err;
    });
  }
  return clientPromise;
}

/** Busca un tipo de resultado y devuelve metadata normalizada para el frontend. */
export async function searchTracks(query, maxResults = 12, filter = "song") {
  const q = (query || "").trim();
  if (!q) return [];

  const ytmusic = await getClient();
  let matches;
  switch (filter) {
    case "artist":
      matches = await ytmusic.searchArtists(q);
      break;
    case "album":
      matches = await ytmusic.searchAlbums(q);
      break;
    case "playlist":
      matches = await ytmusic.searchPlaylists(q);
      break;
    case "video":
      matches = await ytmusic.searchVideos(q);
      break;
    case "song":
      matches = await ytmusic.searchSongs(q);
      break;
    default:
      throw new Error(`Filtro de búsqueda no soportado: ${filter}`);
  }

  const seen = new Set();
  const results = [];

  for (const match of matches) {
    let result;
    let identity;
    if (filter === "artist") {
      result = normalizeArtist(match);
      identity = result.artistId;
    } else if (filter === "album") {
      result = normalizeAlbum(match);
      identity = result.albumId;
    } else if (filter === "playlist") {
      result = normalizePlaylist(match);
      identity = result.playlistId;
    } else if (filter === "video") {
      result = normalizeVideo(match);
      identity = result.videoId;
      if (!VIDEO_ID_RE.test(identity)) continue;
    } else {
      result = normalizeSong(match);
      identity = result.videoId;
      if (!VIDEO_ID_RE.test(identity)) continue;
    }

    if (identity && seen.has(identity)) continue;
    if (identity) seen.add(identity);
    results.push(result);
    if (results.length >= maxResults) break;
  }

  return results;
}

/** Devuelve una playlist completa con las pistas normalizadas para el cliente. */
export async function getPlaylistDetails(playlistId, creatorFallback = "") {
  const id = typeof playlistId === "string" ? playlistId.trim() : "";
  if (!id) throw new Error("playlistId inválido");

  const ytmusic = await getClient();
  const [playlist, playlistVideos] = await Promise.all([
    ytmusic.getPlaylist(id),
    ytmusic.getPlaylistVideos(id),
  ]);
  if (!playlist) throw new Error("No se encontró la playlist.");

  const sourceTracks = Array.isArray(playlistVideos)
    ? playlistVideos
    : Array.isArray(playlist.tracks)
      ? playlist.tracks
      : Array.isArray(playlist.songs)
        ? playlist.songs
        : [];
  const tracks = [];

  for (const [index, song] of sourceTracks.entries()) {
    const track = normalizeSong(song);
    if (!VIDEO_ID_RE.test(track.videoId)) continue;
    track.playlistEntryId = `${index}:${track.videoId}`;
    tracks.push(track);
  }
  const totalDuration = getTotalDuration(tracks);

  const playlistCreator = pickPlaylistCreator(playlist);
  return {
    type: "playlist",
    playlistId: playlist.playlistId || id,
    title: playlist.name || "Sin título",
    creator:
      playlistCreator !== "Desconocido"
        ? playlistCreator
        : (typeof creatorFallback === "string" && creatorFallback.trim()) ||
          "Desconocido",
    totalDuration,
    tracks,
  };
}

/** Devuelve los datos del álbum, sus canciones y la duración si está completa. */
export async function getAlbumDetails(albumId) {
  const id = typeof albumId === "string" ? albumId.trim() : "";
  if (!id) throw new Error("albumId inválido");

  const ytmusic = await getClient();
  const album = await ytmusic.getAlbum(id);
  if (!album) throw new Error("No se encontró el álbum.");

  const sourceTracks = Array.isArray(album.songs) ? album.songs : [];
  const tracks = sourceTracks
    .map(normalizeSong)
    .filter((track) => VIDEO_ID_RE.test(track.videoId));
  const hasCompleteDuration =
    sourceTracks.length > 0 &&
    sourceTracks.every(
      (song) => Number.isFinite(song.duration) && song.duration >= 0,
    );

  return {
    type: "album",
    albumId: album.albumId || id,
    title: album.name || "Sin título",
    creator: pickArtist(album),
    year: album.year || null,
    totalDuration: hasCompleteDuration
      ? sourceTracks.reduce((total, song) => total + song.duration, 0)
      : null,
    tracks,
  };
}

/**
 * Tope de canciones del artista para armar la playlist.
 * La playlist "Top songs" de YTM suele devolver ~100 en un solo browse.
 */
const ARTIST_PLAYLIST_LIMIT = 100;

/**
 * Extrae nombre y thumbnails del header de una respuesta browse de artista,
 * evitando una segunda llamada a ytmusic.getArtist(id).
 */
function parseArtistHeaderFromBrowse(artistData, artistId) {
  const header =
    artistData?.header?.musicImmersiveHeaderRenderer ||
    artistData?.header?.musicVisualHeaderRenderer ||
    artistData?.header?.musicDetailHeaderRenderer ||
    null;
  if (!header) return null;

  const name =
    header.title?.runs?.map((r) => r?.text || "").join("").trim() || "";
  if (!name) return null;

  const thumbnails = collectThumbnails(header);
  return {
    artistId,
    name,
    thumbnails,
  };
}

/**
 * ytmusic-api.getArtistSongs() está roto: pide una continuation inválida y
 * responde 400, descartando la primera página. En su lugar abrimos el
 * browseId de la playlist "Top songs" del artista (mismo orden de
 * popularidad que el preview) sin continuation, reutilizando `artistData`.
 */
async function fetchArtistPopularSongsFromBrowse(
  ytmusic,
  artistData,
  artistId,
  artistName,
) {
  const endpoint = findArtistSongsBrowseEndpoint(artistData);
  if (!endpoint?.browseId) return [];

  const body = { browseId: endpoint.browseId };
  if (endpoint.params) body.params = endpoint.params;
  const songsData = await ytmusic.constructRequest("browse", body);
  return parseArtistPlaylistSongItems(songsData, {
    artistId,
    name: artistName || "",
  });
}

/** Localiza el browseEndpoint de la shelf Top songs / Songs del artista. */
function findArtistSongsBrowseEndpoint(data) {
  const shelves = collectByKey(data, "musicShelfRenderer");
  for (const shelf of shelves) {
    const fromTitle = shelf.title?.runs?.find(
      (run) => run?.navigationEndpoint?.browseEndpoint?.browseId,
    )?.navigationEndpoint?.browseEndpoint;
    const fromBottom = shelf.bottomEndpoint?.browseEndpoint;
    const endpoint = fromTitle || fromBottom;
    if (endpoint?.browseId) return endpoint;
  }
  return null;
}

/** Extrae canciones de la respuesta browse de la playlist Top songs. */
function parseArtistPlaylistSongItems(data, artistBasic) {
  const renderers = collectByKey(data, "musicResponsiveListItemRenderer");
  const songs = [];
  for (const item of renderers) {
    const videoId =
      item.playlistItemData?.videoId ||
      findWatchVideoId(item) ||
      "";
    if (!VIDEO_ID_RE.test(videoId)) continue;

    const flexRuns = flattenRuns(item.flexColumns);
    const titleRun =
      flexRuns.find((run) => run?.navigationEndpoint?.watchEndpoint?.videoId) ||
      flexRuns[0];
    const albumRun = flexRuns.find((run) =>
      String(run?.navigationEndpoint?.browseEndpoint?.browseId || "").startsWith(
        "MPRE",
      ),
    );
    const durationRun = flattenRuns(item.fixedColumns).find((run) =>
      /^\d+:\d+/.test(String(run?.text || "").trim()),
    );

    songs.push({
      videoId,
      name: typeof titleRun?.text === "string" ? titleRun.text : "Sin título",
      artist: {
        artistId: artistBasic.artistId || null,
        name: artistBasic.name || "",
      },
      album: albumRun?.text
        ? {
            name: albumRun.text,
            albumId: albumRun.navigationEndpoint?.browseEndpoint?.browseId || "",
          }
        : null,
      duration: parseDurationText(durationRun?.text),
      thumbnails: collectThumbnails(item),
    });
  }
  return songs;
}

function collectByKey(node, key, out = []) {
  if (!node || typeof node !== "object") return out;
  if (Object.prototype.hasOwnProperty.call(node, key)) {
    out.push(node[key]);
  }
  if (Array.isArray(node)) {
    for (const value of node) collectByKey(value, key, out);
  } else {
    for (const value of Object.values(node)) collectByKey(value, key, out);
  }
  return out;
}

function flattenRuns(node, out = []) {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node.runs)) out.push(...node.runs);
  if (Array.isArray(node)) {
    for (const value of node) flattenRuns(value, out);
  } else {
    for (const value of Object.values(node)) flattenRuns(value, out);
  }
  return out;
}

function findWatchVideoId(node) {
  if (!node || typeof node !== "object") return "";
  const direct = node.watchEndpoint?.videoId;
  if (typeof direct === "string" && VIDEO_ID_RE.test(direct)) return direct;
  if (Array.isArray(node)) {
    for (const value of node) {
      const found = findWatchVideoId(value);
      if (found) return found;
    }
    return "";
  }
  for (const value of Object.values(node)) {
    const found = findWatchVideoId(value);
    if (found) return found;
  }
  return "";
}

function collectThumbnails(node) {
  const buckets = collectByKey(node, "thumbnails");
  for (const bucket of buckets) {
    if (
      Array.isArray(bucket) &&
      bucket.some((thumb) => typeof thumb?.url === "string")
    ) {
      return bucket;
    }
  }
  return [];
}

function parseDurationText(text) {
  if (typeof text !== "string") return null;
  const parts = text
    .trim()
    .split(":")
    .map((part) => Number(part));
  if (!parts.length || parts.some((part) => !Number.isFinite(part))) return null;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return null;
}

/** Devuelve el perfil del artista y su playlist por popularidad (como YTM). */
export async function getArtistDetails(artistId) {
  const id = typeof artistId === "string" ? artistId.trim() : "";
  if (!id) throw new Error("artistId inválido");

  const ytmusic = await getClient();
  // Una sola petición browse para el perfil del artista y su shelf Top songs.
  const artistData = await ytmusic.constructRequest("browse", {
    browseId: id,
  });
  let artist = parseArtistHeaderFromBrowse(artistData, id);
  if (!artist) {
    artist = await ytmusic.getArtist(id);
  }
  if (!artist) throw new Error("No se encontró el artista.");

  let artistSongs = [];
  try {
    artistSongs = await fetchArtistPopularSongsFromBrowse(
      ytmusic,
      artistData,
      id,
      artist.name || "",
    );
  } catch (err) {
    console.error(
      "No se pudo abrir la playlist Top songs del artista:",
      err.message,
    );
  }

  // Fuente primaria: playlist Top songs (~100, orden popularidad).
  // Fallback: canciones embebidas en el mismo browse (o artist.topSongs).
  const sourceTracks = artistSongs.length
    ? artistSongs
    : Array.isArray(artist.topSongs) && artist.topSongs.length
      ? artist.topSongs
      : parseArtistPlaylistSongItems(artistData, {
          artistId: id,
          name: artist.name || "",
        });

  const tracks = [];
  const seen = new Set();
  for (const song of sourceTracks) {
    const track = {
      ...normalizeSong(song),
      album: song.album?.name || "",
      artistId: pickArtistId(song) || id,
      source: "artist",
    };
    if (!VIDEO_ID_RE.test(track.videoId) || seen.has(track.videoId)) continue;
    seen.add(track.videoId);
    tracks.push(track);
    if (tracks.length >= ARTIST_PLAYLIST_LIMIT) break;
  }

  return {
    type: "artist",
    artistId: artist.artistId || id,
    title: artist.name || "Sin nombre",
    thumbnail: pickBestThumbnail(artist),
    thumbnailCandidates: pickThumbnailCandidates(artist),
    tracks,
  };
}

/**
 * Canciones similares / siguientes (radio de YouTube Music).
 * Fuente de candidatos; el ranking local vive en recommendationService (Fase B).
 */
export async function getRelatedTracks(videoId, { limit = 12, excludeIds = [] } = {}) {
  if (!VIDEO_ID_RE.test(videoId)) return [];

  const exclude = new Set(excludeIds.filter((id) => VIDEO_ID_RE.test(id)));
  exclude.add(videoId);

  const ytmusic = await getClient();
  let related = [];

  try {
    related = await ytmusic.getUpNexts(videoId);
  } catch (err) {
    console.error("getUpNexts falló, fallback a búsqueda:", err.message);
  }

  const results = [];
  const seen = new Set(exclude);

  for (const item of related || []) {
    const track = normalizeUpNext(item);
    if (!VIDEO_ID_RE.test(track.videoId)) continue;
    if (seen.has(track.videoId)) continue;
    seen.add(track.videoId);
    results.push(track);
    if (results.length >= limit) return results;
  }

  // Fallback: buscar por artista/título de la canción actual si up-nexts vino vacío.
  if (results.length < limit) {
    try {
      const song = await ytmusic.getSong(videoId);
      const artistName = song?.artist?.name || "";
      const query = [artistName, song?.name].filter(Boolean).join(" ").trim();
      if (query) {
        const more = await searchTracks(query, limit + 4);
        for (const track of more) {
          if (seen.has(track.videoId)) continue;
          seen.add(track.videoId);
          results.push(track);
          if (results.length >= limit) break;
        }
      }
    } catch (err) {
      console.error("Fallback de relacionadas falló:", err.message);
    }
  }

  return results;
}

/** Las playlists "RD…" (mixes/radios autogenerados) no se pueden abrir. */
export function isOpenablePlaylistId(playlistId) {
  return typeof playlistId === "string" && playlistId !== "" && !playlistId.startsWith("RD");
}

/**
 * Portada de YouTube Music normalizada (tendencias, mixes, etc.).
 * Se usa como respaldo del acceso rápido cuando no hay historial local.
 * Los álbumes se derivan de las canciones (la portada rara vez trae álbumes).
 */
export async function getHomeFeed() {
  const ytmusic = await getClient();
  const sections = await ytmusic.getHomeSections();

  const songs = [];
  const videos = [];
  const playlists = [];
  const albums = [];
  const seen = new Set();
  const remember = (kind, id) => {
    const key = `${kind}:${id}`;
    if (!id || seen.has(key)) return false;
    seen.add(key);
    return true;
  };

  for (const section of sections || []) {
    for (const item of section?.contents || []) {
      switch (item?.type) {
        case "SONG": {
          const track = normalizeSong(item);
          if (VIDEO_ID_RE.test(track.videoId) && remember("song", track.videoId)) {
            songs.push(track);
          }
          const albumId = item.album?.albumId;
          if (albumId && remember("album", albumId)) {
            albums.push({
              type: "album",
              albumId,
              playlistId: "",
              title: item.album.name || "Sin título",
              artist: track.artist,
              year: null,
              subtitle: track.artist !== "Desconocido" ? track.artist : "Álbum",
              thumbnail: pickThumbnailCandidates(item)[0] || "",
            });
          }
          break;
        }
        case "VIDEO": {
          const video = normalizeVideo(item);
          if (VIDEO_ID_RE.test(video.videoId) && remember("video", video.videoId)) {
            videos.push(video);
          }
          break;
        }
        case "PLAYLIST": {
          const playlist = normalizePlaylist(item);
          // Los mixes/radios de YT ("RD…") no se pueden abrir con getPlaylist (400).
          if (isOpenablePlaylistId(playlist.playlistId) && remember("playlist", playlist.playlistId)) {
            playlists.push(playlist);
          }
          break;
        }
        case "ALBUM": {
          const album = normalizeAlbum(item);
          if (remember("album", album.albumId)) albums.push(album);
          break;
        }
        default:
          break;
      }
    }
  }

  return { songs, videos, playlists, albums };
}

function normalizeSong(song) {
  const videoId = song.videoId || "";
  return {
    type: "song",
    videoId,
    title: song.name || "Sin título",
    artist: pickArtist(song),
    artistId: pickArtistId(song),
    genre: pickGenre(song),
    album: song.album?.name || null,
    thumbnail: pickBestThumbnail(song, videoId),
    publishedAt: null,
    duration: typeof song.duration === "number" ? song.duration : null,
  };
}

function getTotalDuration(tracks) {
  if (
    !tracks.length ||
    tracks.some(
      (track) => !Number.isFinite(track.duration) || track.duration < 0,
    )
  ) {
    return null;
  }
  return tracks.reduce((total, track) => total + track.duration, 0);
}

function normalizeVideo(video) {
  const videoId = video.videoId || "";
  return {
    type: "video",
    videoId,
    title: video.name || "Sin título",
    artist: pickArtist(video),
    artistId: pickArtistId(video),
    genre: pickGenre(video),
    thumbnail: pickBestThumbnail(video, videoId),
    publishedAt: null,
    duration: typeof video.duration === "number" ? video.duration : null,
  };
}

function normalizeArtist(artist) {
  return {
    type: "artist",
    artistId: artist.artistId || "",
    title: artist.name || "Sin nombre",
    subtitle: "Artista",
    thumbnail: pickBestThumbnail(artist),
  };
}

function normalizeAlbum(album) {
  const artist = pickArtist(album);
  const details = [artist, album.year].filter(Boolean).join(" • ");
  return {
    type: "album",
    albumId: album.albumId || "",
    playlistId: album.playlistId || "",
    title: album.name || "Sin título",
    artist,
    year: album.year || null,
    subtitle: details || "Álbum",
    thumbnail: pickBestThumbnail(album),
  };
}

function normalizePlaylist(playlist) {
  const creator = pickPlaylistCreator(playlist);
  return {
    type: "playlist",
    playlistId: playlist.playlistId || "",
    title: playlist.name || "Sin título",
    creator,
    subtitle: creator === "Desconocido" ? "Playlist" : `Playlist • ${creator}`,
    thumbnail: pickBestThumbnail(playlist),
    thumbnailCandidates: pickThumbnailCandidates(playlist),
  };
}

function pickPlaylistCreator(playlist) {
  const artist = pickArtist(playlist);
  if (artist !== "Desconocido") return artist;

  for (const candidate of [playlist.author, playlist.owner]) {
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
    if (typeof candidate?.name === "string" && candidate.name.trim()) {
      return candidate.name.trim();
    }
  }
  return "Desconocido";
}

function normalizeUpNext(item) {
  const videoId = item?.videoId || "";
  const artist =
    typeof item?.artists === "string"
      ? item.artists
      : item?.artists?.name || pickArtist(item);

  let duration = null;
  if (typeof item?.duration === "number") {
    duration = item.duration;
  } else if (typeof item?.duration === "string" && /^\d+:\d+/.test(item.duration)) {
    const parts = item.duration.split(":").map(Number);
    if (parts.length === 2 && parts.every((n) => Number.isFinite(n))) {
      duration = parts[0] * 60 + parts[1];
    } else if (parts.length === 3 && parts.every((n) => Number.isFinite(n))) {
      duration = parts[0] * 3600 + parts[1] * 60 + parts[2];
    }
  }

  const thumb =
    typeof item?.thumbnail === "string" && item.thumbnail.startsWith("http")
      ? item.thumbnail
      : pickBestThumbnail(item, videoId);

  return {
    videoId,
    title: item?.title || item?.name || "Sin título",
    artist: (artist || "Desconocido").toString(),
    artistId: pickArtistId(item),
    genre: pickGenre(item),
    thumbnail: thumb,
    publishedAt: null,
    duration,
    source: "related_ytm",
  };
}

function pickArtistId(song) {
  if (typeof song?.artistId === "string" && song.artistId.trim()) {
    return song.artistId.trim();
  }
  if (typeof song?.artist?.artistId === "string" && song.artist.artistId.trim()) {
    return song.artist.artistId.trim();
  }
  if (Array.isArray(song?.artists) && song.artists[0]?.artistId) {
    return String(song.artists[0].artistId).trim() || null;
  }
  return null;
}

function pickGenre(song) {
  if (typeof song?.genre === "string" && song.genre.trim()) {
    return song.genre.trim();
  }
  if (Array.isArray(song?.genres) && song.genres.length) {
    const first = song.genres.find((g) => typeof g === "string" && g.trim());
    if (first) return first.trim();
  }
  if (Array.isArray(song?.tags) && song.tags.length) {
    const first = song.tags.find(
      (tag) => typeof tag === "string" && tag.trim().length >= 3,
    );
    if (first) return first.trim();
  }
  return null;
}

function pickArtist(song) {
  if (typeof song.artist === "string" && song.artist.trim()) {
    return song.artist.trim();
  }
  if (song.artist && typeof song.artist.name === "string" && song.artist.name.trim()) {
    return song.artist.name.trim();
  }
  if (Array.isArray(song.artists) && song.artists.length) {
    const names = song.artists
      .map((a) => (typeof a === "string" ? a : a?.name))
      .map((n) => (typeof n === "string" ? n.trim() : ""))
      .filter(Boolean);
    if (names.length) return names.join(", ");
  }
  return "Desconocido";
}

function pickBestThumbnail(song, videoId = "") {
  if (videoId) {
    return `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  }
  const candidates = pickThumbnailCandidates(song);
  if (candidates.length) return candidates[0];
  if (song.thumbnail) return normalizeImageUrl(song.thumbnail);
  return "";
}

function pickThumbnailCandidates(song) {
  if (Array.isArray(song.thumbnails) && song.thumbnails.length) {
    const sorted = [...song.thumbnails].sort(
      (a, b) => (a.width || 0) - (b.width || 0)
    );
    return [...new Set(sorted.reverse().map((thumbnail) => normalizeImageUrl(thumbnail?.url)).filter(Boolean))];
  }
  const thumbnail = normalizeImageUrl(song.thumbnail);
  return thumbnail ? [thumbnail] : [];
}

function normalizeImageUrl(url) {
  if (typeof url !== "string" || !url.trim()) return "";
  const value = url.trim();
  if (value.startsWith("//")) return `https:${value}`;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" || parsed.protocol === "http:"
      ? parsed.href
      : "";
  } catch {
    return "";
  }
}
