import { computed, shallowRef } from "vue";
import {
  downloadSong,
  fetchDownloads,
  removeDownload,
} from "../services/downloadsApi.js";

// Estado compartido: la biblioteca la muestra el acceso rápido y los menús
// la consultan para ofrecer "Descargar" o "Quitar descarga" según corresponda.
const library = shallowRef([]);
const downloadedIds = computed(
  () => new Set(library.value.map((track) => track.videoId)),
);
const pending = new Set();

async function refreshLibrary() {
  try {
    library.value = await fetchDownloads();
  } catch (err) {
    // Sin servidor/biblioteca se conserva lo último que se mostró.
    console.warn("No se pudo actualizar la biblioteca:", err.message || err);
  }
}

function label(track) {
  return `“${track?.title?.trim() || "La canción"}”`;
}

/**
 * Descargas de canciones y biblioteca local.
 * @param {{ notify?: (text: string) => void }} [options] avisos al usuario
 */
export function useDownloads({ notify } = {}) {
  async function downloadTrack(track) {
    if (!track?.videoId) return;
    if (pending.has(track.videoId)) {
      notify?.(`${label(track)} ya se está descargando.`);
      return;
    }
    pending.add(track.videoId);
    notify?.(`Descargando ${label(track)}…`);
    try {
      const { status } = await downloadSong(track);
      await refreshLibrary();
      notify?.(
        status === "exists"
          ? `${label(track)} ya está en tu biblioteca.`
          : `${label(track)} se descargó en tu biblioteca.`,
      );
    } catch (err) {
      console.error(err);
      notify?.(err.message || `No se pudo descargar ${label(track)}.`);
    } finally {
      pending.delete(track.videoId);
    }
  }

  async function removeTrackDownload(track) {
    if (!track?.videoId) return;
    try {
      await removeDownload(track.videoId);
      await refreshLibrary();
      notify?.(`${label(track)} se quitó de tu biblioteca.`);
    } catch (err) {
      console.error(err);
      notify?.(err.message || `No se pudo quitar ${label(track)}.`);
    }
  }

  return {
    library,
    downloadedIds,
    refreshLibrary,
    downloadTrack,
    removeTrackDownload,
  };
}
