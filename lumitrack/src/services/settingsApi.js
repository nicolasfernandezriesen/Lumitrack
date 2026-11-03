/** Lee todos los ajustes persistidos (/api/settings). */
export async function fetchSettings() {
  const res = await fetch("/api/settings");
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || "No se pudieron cargar los ajustes");
  }
  return data.settings || {};
}

/** Guarda un ajuste y devuelve el valor confirmado por el servidor. */
export async function saveSetting(key, value) {
  const res = await fetch(`/api/settings/${encodeURIComponent(key)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ value }),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || "No se pudo guardar el ajuste");
  }
  return data.value;
}
