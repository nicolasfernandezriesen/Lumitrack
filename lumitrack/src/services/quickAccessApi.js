/** Última respuesta: al reabrir el modal se muestra al instante y se refresca. */
let cachedQuickAccess = null;
/** Cambia al limpiar la caché: una respuesta en vuelo anterior no la repuebla. */
let cacheEpoch = 0;

export function getCachedQuickAccess() {
  return cachedQuickAccess;
}

/** Descarta la última respuesta (p. ej. tras reiniciar el algoritmo). */
export function clearQuickAccessCache() {
  cachedQuickAccess = null;
  cacheEpoch += 1;
}

/**
 * Contenido del modal de acceso rápido (canciones, artistas, álbumes…).
 * `refresh` pide al servidor reconstruir cada sección, sin usar la caché.
 */
export async function fetchQuickAccess({ refresh = false } = {}) {
  const epoch = cacheEpoch;
  const url = refresh ? "/api/quick-access?refresh=1" : "/api/quick-access";
  const res = await fetch(url);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || "No se pudo cargar el acceso rápido");
  }
  if (epoch === cacheEpoch) cachedQuickAccess = data;
  return data;
}

/**
 * Registra una playlist/álbum reproducido (alimenta "más escuchados").
 * No lanza: no debe interferir con la reproducción.
 * @param {{ type: "playlist" | "album", id?: string, title?: string, creator?: string, thumbnail?: string }} item
 */
export function recordCollectionPlaySafe(item) {
  if (!item?.id) return;
  void fetch("/api/collection-plays", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      type: item.type,
      id: item.id,
      title: item.title,
      creator: item.creator,
      thumbnail: item.thumbnail,
    }),
  }).catch((err) => {
    console.warn("No se pudo registrar la colección:", err.message || err);
  });
}
