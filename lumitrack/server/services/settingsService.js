// Catálogo de settings conocidos + validación. Si la DB falla, la app sigue
// funcionando con los defaults y los cambios quedan solo en memoria.
import * as repo from "../db/repositories/settingsRepository.js";

/** Para agregar un setting nuevo basta con sumar una entrada acá. */
export const SETTINGS_SCHEMA = {
  showFps: { type: "boolean", default: false },
};

/** Valores de la sesión cuando la DB no está disponible. */
const memoryFallback = new Map();

function isValid(type, value) {
  return typeof value === type;
}

function defaults() {
  const result = {};
  for (const [key, def] of Object.entries(SETTINGS_SCHEMA)) {
    result[key] = def.default;
  }
  return result;
}

export function isKnownSetting(key) {
  return Object.hasOwn(SETTINGS_SCHEMA, key);
}

export function getSettings() {
  const result = defaults();
  let stored = {};
  try {
    stored = repo.getAll();
  } catch (err) {
    console.error("[settings] No se pudo leer la DB:", err.message);
  }
  for (const [key, def] of Object.entries(SETTINGS_SCHEMA)) {
    if (memoryFallback.has(key)) result[key] = memoryFallback.get(key);
    else if (isValid(def.type, stored[key])) result[key] = stored[key];
  }
  return result;
}

/** @throws {Error & { status: number }} si la clave o el tipo no son válidos */
export function updateSetting(key, value) {
  if (!isKnownSetting(key)) {
    throw httpError(404, "Configuración desconocida.");
  }
  const { type } = SETTINGS_SCHEMA[key];
  if (!isValid(type, value)) {
    throw httpError(400, `El valor de "${key}" debe ser de tipo ${type}.`);
  }

  try {
    repo.set(key, value);
    memoryFallback.delete(key);
  } catch (err) {
    console.error("[settings] No se pudo guardar en la DB:", err.message);
    memoryFallback.set(key, value);
  }
  return value;
}

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}
