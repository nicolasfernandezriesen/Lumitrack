import { clearQuickAccessCache } from "./quickAccessApi.js";

/**
 * Elimina todo el historial y las features del algoritmo (irreversible) y
 * descarta lo que el cliente tenía cacheado a partir de ese historial.
 */
export async function resetAlgorithm() {
  const res = await fetch("/api/algorithm/reset", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ confirm: true }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || "No se pudo reiniciar el algoritmo");
  }
  clearQuickAccessCache();
}
