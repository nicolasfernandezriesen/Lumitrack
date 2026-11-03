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

/** Presets de rendimiento (fuente de verdad del servidor). */
export async function fetchPresets() {
  const res = await fetch("/api/settings/presets");
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || "No se pudieron cargar los presets");
  }
  return data.presets || {};
}

/** Aplica un perfil completo y devuelve el settings resultante. */
export async function applyPerfProfile(profile) {
  const res = await fetch("/api/settings/profile", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ profile }),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || "No se pudo aplicar el perfil");
  }
  return data.settings || {};
}
