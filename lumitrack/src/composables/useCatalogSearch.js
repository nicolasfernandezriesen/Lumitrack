import { onUnmounted, ref } from "vue";
import { searchTracks } from "../services/searchApi.js";

const DEBOUNCE_MS = 450;

export const SEARCH_FILTERS = [
  { id: "artist", label: "Artista" },
  { id: "album", label: "Álbum" },
  { id: "playlist", label: "Playlist" },
  { id: "video", label: "Video" },
];

/**
 * Lógica de búsqueda en el catálogo (input con debounce + filtros toggle).
 * La comparten el panel flotante y el modal de acceso rápido; cada uno tiene
 * su propia instancia (estado independiente).
 * @param {{ onStatus?: (text: string) => void }} [options]
 */
export function useCatalogSearch({ onStatus } = {}) {
  const query = ref("");
  const results = ref([]);
  const activeFilter = ref(null);
  const localStatus = ref("");

  let debounceTimer = null;
  let searchSequence = 0;

  function setStatus(text) {
    localStatus.value = text || "";
    onStatus?.(text || "");
  }

  async function runSearch(q) {
    const sequence = ++searchSequence;
    const filter = activeFilter.value || "song";
    try {
      const next = await searchTracks(q, filter);
      if (sequence !== searchSequence) return;
      results.value = next;
      setStatus(next.length ? "" : "Sin resultados.");
    } catch (err) {
      if (sequence !== searchSequence) return;
      setStatus("Error: " + err.message);
      results.value = [];
    }
  }

  function clearResults() {
    searchSequence += 1;
    results.value = [];
    setStatus("");
  }

  function handleInput() {
    clearTimeout(debounceTimer);
    const q = query.value.trim();
    if (!q) {
      clearResults();
      return;
    }
    setStatus("Buscando…");
    debounceTimer = setTimeout(() => runSearch(q), DEBOUNCE_MS);
  }

  function toggleFilter(filterId) {
    activeFilter.value = activeFilter.value === filterId ? null : filterId;
    clearTimeout(debounceTimer);
    const q = query.value.trim();
    if (q) {
      setStatus("Buscando…");
      void runSearch(q);
    } else {
      clearResults();
    }
  }

  /** Vuelve al estado inicial (sin texto, sin filtro, sin resultados). */
  function reset() {
    clearTimeout(debounceTimer);
    query.value = "";
    activeFilter.value = null;
    clearResults();
  }

  onUnmounted(() => clearTimeout(debounceTimer));

  return {
    query,
    results,
    activeFilter,
    localStatus,
    setStatus,
    handleInput,
    toggleFilter,
    reset,
  };
}
