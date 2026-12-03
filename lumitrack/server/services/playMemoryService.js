// Instrumentación de señales de escucha (Fase A) + dispara análisis (Fase C).
import * as tracksRepo from "../db/repositories/tracksRepository.js";
import * as playEventsRepo from "../db/repositories/playEventsRepository.js";
import { getClient } from "./searchService.js";
import { enqueueFeatureAnalysis } from "./featureExtractionService.js";

export const COMPLETED_RATIO = 0.9;
/** Skip negativo si se escuchó menos de este ratio (y no completed). */
export const SKIP_NEGATIVE_RATIO = 0.2;

export const PLAY_SOURCES = Object.freeze([
  "manual",
  "search",
  "related_ytm",
  "playlist",
  "play_next",
  "recommender",
  "queue_remove",
]);

const VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;

const GENERIC_TAG_RE =
  /^(official|music|video|audio|lyrics|lyric|hd|hq|4k|vevo|topic|records?|entertainment|song|mv)$/i;

/**
 * @param {{
 *   videoId: string,
 *   title?: string,
 *   artist?: string | null,
 *   artistId?: string | null,
 *   genre?: string | null,
 *   duration?: number | null,
 *   durationMs?: number | null,
 *   thumbnail?: string | null,
 *   thumbnailUrl?: string | null,
 * }} input
 */
function normalizeTrackInput(input) {
  const rawId =
    typeof input?.videoId === "string"
      ? input.videoId
      : typeof input?.video_id === "string"
        ? input.video_id
        : "";
  const videoId = rawId.trim();
  if (!VIDEO_ID_RE.test(videoId)) {
    const err = new Error("videoId inválido");
    err.status = 400;
    throw err;
  }

  const durationMs = Number.isFinite(input.durationMs)
    ? input.durationMs
    : Number.isFinite(input.duration_ms)
      ? input.duration_ms
      : Number.isFinite(input.duration)
        ? input.duration * 1000
        : null;

  // Solo URLs remotas: la portada de una canción descargada es una ruta local
  // (/api/downloads/…) que dejaría de existir si se borran las descargas.
  const rawThumbnail =
    input.thumbnailUrl || input.thumbnail_url || input.thumbnail || null;
  const thumbnailUrl =
    typeof rawThumbnail === "string" && /^https?:\/\//i.test(rawThumbnail)
      ? rawThumbnail
      : null;

  return {
    videoId,
    title: input.title,
    artist: input.artist,
    artistId: input.artistId || input.artist_id || null,
    genre: input.genre,
    durationMs,
    thumbnailUrl,
  };
}

/**
 * Clasifica la señal a partir de lo escuchado.
 * completed >= 90%; skip negativo si listened < 20% y no completed.
 * Sin duración conocida: solo completed si terminó natural; si no, neutral.
 */
export function classifyPlaySignal({
  listenedMs,
  durationMs,
  endedNaturally = false,
  reason = "replaced",
} = {}) {
  if (reason === "queue_remove") {
    return {
      completed: false,
      skipped: true,
      signal: "soft_negative",
      sourceOverride: "queue_remove",
    };
  }

  const listened = Math.max(0, Number(listenedMs) || 0);
  const duration =
    Number.isFinite(durationMs) && durationMs > 0 ? durationMs : null;
  const ratio = duration ? listened / duration : null;
  const completed =
    Boolean(endedNaturally) ||
    (ratio != null && ratio >= COMPLETED_RATIO);
  const skipped =
    !completed && ratio != null && ratio < SKIP_NEGATIVE_RATIO;

  let signal = "neutral";
  if (completed) signal = "positive";
  else if (skipped) signal = "negative";

  return { completed, skipped, signal, sourceOverride: null };
}

function pickGenreFromTags(tags) {
  if (!Array.isArray(tags)) return null;
  for (const tag of tags) {
    if (typeof tag !== "string") continue;
    const cleaned = tag.trim();
    if (!cleaned || cleaned.length < 3 || cleaned.length > 40) continue;
    if (GENERIC_TAG_RE.test(cleaned)) continue;
    if (/^\d+$/.test(cleaned)) continue;
    return cleaned;
  }
  return null;
}

/** Cambia en cada reinicio del algoritmo: invalida los enriquecimientos en curso. */
let resetEpoch = 0;

/** Descarta los enriquecimientos de metadata pendientes (reinicio del algoritmo). */
export function invalidatePendingEnrichment() {
  resetEpoch += 1;
}

/** Enriquece genre/artistId en background sin bloquear la respuesta. */
async function enrichTrackMetadata(videoId) {
  const startedEpoch = resetEpoch;
  try {
    const existing = tracksRepo.getByVideoId(videoId);
    if (existing?.genre && existing?.artist_id) return;

    const ytmusic = await getClient();
    let genre = existing?.genre || null;
    let artistId = existing?.artist_id || null;
    let title = existing?.title;
    let artist = existing?.artist;
    let durationMs = existing?.duration_ms;
    let thumbnailUrl = existing?.thumbnail_url;

    if (!artistId || !title) {
      try {
        const song = await ytmusic.getSong(videoId);
        artistId = artistId || song?.artist?.artistId || null;
        title = title || song?.name || undefined;
        artist = artist || song?.artist?.name || undefined;
        if (Number.isFinite(song?.duration) && song.duration > 0) {
          durationMs = Math.round(song.duration * 1000);
        }
      } catch {
        // getSong puede fallar en videos; se intenta getVideo abajo.
      }
    }

    if (!genre) {
      try {
        const video = await ytmusic.getVideo(videoId);
        genre = pickGenreFromTags(video?.tags);
        title = title || video?.name || undefined;
        artist = artist || video?.artist?.name || undefined;
        artistId = artistId || video?.artist?.artistId || null;
        if (Number.isFinite(video?.duration) && video.duration > 0) {
          durationMs = durationMs || Math.round(video.duration * 1000);
        }
      } catch {
        // Sin metadata extra: se deja genre null.
      }
    }

    if (startedEpoch !== resetEpoch) return;
    tracksRepo.upsert({
      videoId,
      title,
      artist,
      artistId,
      genre,
      durationMs,
      thumbnailUrl,
    });
  } catch (err) {
    console.warn("enrichTrackMetadata falló:", err.message || err);
  }
}

/**
 * Registra un evento de reproducción o de quitar de cola.
 * @param {{
 *   track: object,
 *   startedAt?: number,
 *   listenedMs?: number,
 *   source?: string,
 *   endedNaturally?: boolean,
 *   reason?: string,
 * }} payload
 */
export function recordPlayEvent(payload) {
  const track = normalizeTrackInput(payload.track || payload);
  const sourceRaw =
    typeof payload.source === "string" ? payload.source.trim() : "manual";
  const source = PLAY_SOURCES.includes(sourceRaw) ? sourceRaw : "manual";
  const reason =
    typeof payload.reason === "string" ? payload.reason : "replaced";
  const startedAt = Number.isFinite(payload.startedAt)
    ? payload.startedAt
    : Date.now();
  const listenedMs = Math.max(0, Number(payload.listenedMs) || 0);
  const durationMs =
    track.durationMs ||
    tracksRepo.getByVideoId(track.videoId)?.duration_ms ||
    null;

  const classified = classifyPlaySignal({
    listenedMs,
    durationMs,
    endedNaturally: Boolean(payload.endedNaturally),
    reason,
  });

  const finalSource = classified.sourceOverride || source;
  tracksRepo.upsert(track);

  const saved = playEventsRepo.insert({
    videoId: track.videoId,
    startedAt,
    endedAt: Date.now(),
    listenedMs,
    completed: classified.completed,
    skipped: classified.skipped,
    source: finalSource,
    signal: classified.signal,
  });

  // Metadata de género/artista: best-effort, no bloquea.
  void enrichTrackMetadata(track.videoId);

  // Análisis musical diferido (Fase C), excepto quitar de cola.
  if (finalSource !== "queue_remove") {
    enqueueFeatureAnalysis(track.videoId);
  }

  return {
    event: saved,
    track: tracksRepo.getByVideoId(track.videoId),
  };
}

export function listRecentPlayEvents(limit = 50) {
  return playEventsRepo.listRecent(limit);
}
