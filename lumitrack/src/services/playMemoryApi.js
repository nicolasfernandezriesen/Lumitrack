/** Envía señales de escucha al backend local (Fase A). Fire-and-forget seguro. */

/**
 * @param {{
 *   track: object,
 *   startedAt?: number,
 *   listenedMs?: number,
 *   source?: string,
 *   endedNaturally?: boolean,
 *   reason?: string,
 * }} payload
 */
export async function recordPlayEvent(payload) {
  const track = payload?.track;
  if (!track?.videoId) return null;

  const res = await fetch("/api/play-events", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      track: {
        videoId: track.videoId,
        title: track.title,
        artist: track.artist,
        artistId: track.artistId || null,
        genre: track.genre || null,
        duration: track.duration,
        thumbnail: track.thumbnail,
      },
      startedAt: payload.startedAt,
      listenedMs: payload.listenedMs,
      source: payload.source || track.source || "manual",
      endedNaturally: Boolean(payload.endedNaturally),
      reason: payload.reason || "replaced",
    }),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || "Error al registrar play event");
  }
  return data;
}

/** No lanza: la instrumentación no debe romper la reproducción. */
export function recordPlayEventSafe(payload) {
  void recordPlayEvent(payload).catch((err) => {
    console.warn("No se pudo registrar play event:", err.message || err);
  });
}
