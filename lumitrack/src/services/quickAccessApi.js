/** Contenido del modal de acceso rápido (canciones, artistas, álbumes…). */
export async function fetchQuickAccess() {
  const res = await fetch("/api/quick-access");
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || "No se pudo cargar el acceso rápido");
  }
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
