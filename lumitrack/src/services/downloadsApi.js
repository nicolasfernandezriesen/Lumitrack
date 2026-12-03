/** Canciones descargadas ("Tu biblioteca"), la más reciente primero. */
export async function fetchDownloads() {
  const res = await fetch("/api/downloads");
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || "No se pudo cargar la biblioteca.");
  }
  return data.items || [];
}

/** Quita una canción descargada (borra el archivo del dispositivo). */
export async function removeDownload(videoId) {
  const res = await fetch(`/api/downloads/${encodeURIComponent(videoId)}`, {
    method: "DELETE",
  });
  const data = await res.json().catch(() => ({}));
  // 404: ya no estaba; el resultado buscado (no descargada) se cumple igual.
  if (!res.ok && res.status !== 404) {
    throw new Error(data.error || "No se pudo quitar la descarga.");
  }
}

/**
 * Descarga una canción (audio + metadatos). Responde al terminar.
 * @returns {Promise<{ status: "downloaded" | "exists", item: object }>}
 */
export async function downloadSong(track) {
  const res = await fetch("/api/downloads", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      track: {
        videoId: track.videoId,
        title: track.title,
        artist: track.artist,
        artistId: track.artistId,
        album: track.album,
        genre: track.genre,
        duration: track.duration,
        thumbnail: track.thumbnail,
      },
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || "No se pudo descargar la canción.");
  }
  return data;
}
