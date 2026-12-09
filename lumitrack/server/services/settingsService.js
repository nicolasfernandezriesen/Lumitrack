// Catálogo de settings conocidos + validación. Si la DB falla, la app sigue
// funcionando con los defaults y los cambios quedan solo en memoria.
import * as repo from "../db/repositories/settingsRepository.js";
import { PRESETS, PRESET_KEYS, isPresetName } from "./performancePresets.js";

/** Para agregar un setting nuevo basta con sumar una entrada acá (+ valor en cada preset si aplica). */
export const SETTINGS_SCHEMA = {
  showFps: { type: "boolean", default: false },
  perfProfile: {
    type: "string",
    oneOf: ["alto", "medio", "bajo", "personalizado"],
    default: "alto",
  },
  perfProfileSource: {
    type: "string",
    oneOf: ["default", "auto", "user"],
    default: "default",
  },
  // Defaults = preset "alto"
  // fpsCap: 0 = sin límite (sigue el refresco de pantalla)
  fpsCap: { type: "number", default: 30, oneOf: [15, 20, 30, 60, 0] },
  barCount: { type: "number", default: 100, oneOf: [60, 80, 100] },
  fftSize: { type: "number", default: 4096, min: 32, max: 32768 },
  analyserSmoothing: { type: "number", default: 0.75, min: 0, max: 1 },
  visualFx: { type: "string", oneOf: ["full", "reduced", "minimal"], default: "full" },
  // Brillo de las barras: "full" = sombra difusa por barra, "low" = sprite pre-desenfocado (barato en GPU)
  barGlow: { type: "string", oneOf: ["full", "low"], default: "full" },
  // Desenfoque del fondo de paneles y modales (false = fondo semitransparente liso)
  backdropBlur: { type: "boolean", default: true },
  queueHistory: { type: "number", default: 15, min: 0, max: 100 },
  queueUpcoming: { type: "number", default: 30, min: 1, max: 100 },
  audioCacheHistory: { type: "number", default: 4, min: 0, max: 20 },
  audioCachePrefetch: { type: "number", default: 2, min: 0, max: 10 },
  earlyPrefetch: { type: "boolean", default: true },
  urlWindowHistory: { type: "number", default: 4, min: 0, max: 50 },
  urlWindowUpcoming: { type: "number", default: 20, min: 1, max: 100 },
  urlConcurrency: { type: "number", default: 3, min: 1, max: 10 },
  sectionCacheMb: { type: "number", default: 128, min: 1, max: 1024 },
  sectionCacheEntries: { type: "number", default: 5, min: 1, max: 50 },
};

/** Valores de la sesión cuando la DB no está disponible. */
const memoryFallback = new Map();

/** @type {Set<(changed: Record<string, unknown>) => void>} */
const listeners = new Set();

function isValid(def, value) {
  if (typeof value !== def.type) return false;
  if (def.oneOf && !def.oneOf.includes(value)) return false;
  if (def.type === "number") {
    if (def.min !== undefined && value < def.min) return false;
    if (def.max !== undefined && value > def.max) return false;
  }
  return true;
}

/** @throws {Error & { status: number }} */
function assertValid(key, value) {
  const def = SETTINGS_SCHEMA[key];
  if (typeof value !== def.type) {
    throw httpError(400, `El valor de "${key}" debe ser de tipo ${def.type}.`);
  }
  if (def.oneOf && !def.oneOf.includes(value)) {
    throw httpError(
      400,
      `El valor de "${key}" debe ser uno de: ${def.oneOf.join(", ")}.`,
    );
  }
  if (def.type === "number") {
    if (def.min !== undefined && value < def.min) {
      throw httpError(400, `El valor de "${key}" debe ser >= ${def.min}.`);
    }
    if (def.max !== undefined && value > def.max) {
      throw httpError(400, `El valor de "${key}" debe ser <= ${def.max}.`);
    }
  }
}

function defaults() {
  const result = {};
  for (const [key, def] of Object.entries(SETTINGS_SCHEMA)) {
    result[key] = def.default;
  }
  return result;
}

function notifyChanged(changed) {
  for (const cb of listeners) {
    try {
      cb(changed);
    } catch (err) {
      console.error("[settings] Error en listener:", err.message);
    }
  }
}

function persistEntries(entries) {
  try {
    if (entries.length === 1) repo.set(entries[0][0], entries[0][1]);
    else repo.setMany(entries);
    for (const [key] of entries) memoryFallback.delete(key);
  } catch (err) {
    console.error("[settings] No se pudo guardar en la DB:", err.message);
    for (const [key, value] of entries) memoryFallback.set(key, value);
  }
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
    else if (isValid(def, stored[key])) result[key] = stored[key];
  }
  return result;
}

/** True si la clave existe en la DB (no cuenta el fallback en memoria). */
export function hasStored(key) {
  try {
    return repo.isStored(key);
  } catch (err) {
    console.error("[settings] No se pudo consultar la DB:", err.message);
    return false;
  }
}

/**
 * Suscripción in-process a cambios de settings.
 * @param {(changed: Record<string, unknown>) => void} callback
 * @returns {() => void} unsubscribe
 */
export function onSettingsChanged(callback) {
  listeners.add(callback);
  return () => listeners.delete(callback);
}

/**
 * Aplica un preset completo (todas sus claves + perfProfile + perfProfileSource).
 * @param {"alto"|"medio"|"bajo"} name
 * @param {"default"|"auto"|"user"} source
 */
export function applyProfile(name, source) {
  if (!isPresetName(name)) {
    throw httpError(400, `Perfil inválido: "${name}". Use alto, medio o bajo.`);
  }
  if (!["default", "auto", "user"].includes(source)) {
    throw httpError(400, `Origen de perfil inválido: "${source}".`);
  }

  const preset = PRESETS[name];
  const entries = [
    ...Object.entries(preset),
    ["perfProfile", name],
    ["perfProfileSource", source],
  ];
  persistEntries(entries);
  notifyChanged(Object.fromEntries(entries));
  return getSettings();
}

/** @throws {Error & { status: number }} si la clave o el valor no son válidos */
export function updateSetting(key, value) {
  if (!isKnownSetting(key)) {
    throw httpError(404, "Configuración desconocida.");
  }
  assertValid(key, value);

  const current = getSettings();
  /** @type {Array<[string, unknown]>} */
  const entries = [[key, value]];
  if (PRESET_KEYS.includes(key) && current[key] !== value) {
    entries.push(["perfProfile", "personalizado"]);
    entries.push(["perfProfileSource", "user"]);
  }

  persistEntries(entries);
  notifyChanged(Object.fromEntries(entries));
  return value;
}

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

export { PRESETS, PRESET_KEYS, isPresetName };
