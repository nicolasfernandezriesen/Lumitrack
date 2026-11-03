// Caché RAM de audio para la playlist: historial + actual + prefetch(s).
import { getLimits } from "../services/performanceLimits.js";

/** @type {Map<string, { buffer: Buffer, contentType: string }>} */
const entries = new Map();

/** @type {string | null} */
let currentVideoId = null;
/** @type {string[]} ids de prefetch (orden de prioridad) */
let nextVideoIds = [];
/** @type {string[]} ids escuchados más recientes primero */
let historyIds = [];

function historyLimit() {
  return getLimits().audioCacheHistory;
}

function prefetchLimit() {
  return getLimits().audioCachePrefetch;
}

function maxEntries() {
  return historyLimit() + prefetchLimit() + 1;
}

/** Devuelve la entrada cacheada para el videoId, o null. */
export function get(videoId) {
  const entry = entries.get(videoId);
  if (!entry) return null;
  return { buffer: entry.buffer, contentType: entry.contentType };
}

/**
 * Guarda audio en caché.
 * @param {"current" | "next" | "history"} [role]
 */
export function set(videoId, buffer, contentType, role = "current") {
  if (!videoId || !buffer) return;

  entries.set(videoId, { buffer, contentType });

  if (role === "next") {
    if (!nextVideoIds.includes(videoId)) {
      nextVideoIds = [...nextVideoIds, videoId];
    }
    prune();
    return;
  }

  if (role === "history") {
    rememberHistory(videoId);
    prune();
    return;
  }

  // role === "current"
  if (currentVideoId && currentVideoId !== videoId) {
    rememberHistory(currentVideoId);
  }
  nextVideoIds = nextVideoIds.filter((id) => id !== videoId);
  currentVideoId = videoId;
  historyIds = historyIds.filter((id) => id !== videoId);
  prune();
}

export function has(videoId) {
  return entries.has(videoId);
}

export function clear() {
  entries.clear();
  currentVideoId = null;
  nextVideoIds = [];
  historyIds = [];
}

/** Marca qué pista es la actual al cambiar de canción (antes de cachear bytes). */
export function markCurrent(videoId) {
  if (!videoId || videoId === currentVideoId) return;
  if (currentVideoId) rememberHistory(currentVideoId);
  nextVideoIds = nextVideoIds.filter((id) => id !== videoId);
  currentVideoId = videoId;
  historyIds = historyIds.filter((id) => id !== videoId);
  prune();
}

/**
 * Declara las pistas a prefetchear (lista priorizada).
 * @param {string | string[] | null | undefined} ids
 */
export function markNext(ids) {
  if (ids == null || ids === "") {
    nextVideoIds = [];
  } else if (Array.isArray(ids)) {
    nextVideoIds = unique(ids);
  } else {
    nextVideoIds = [ids];
  }
  nextVideoIds = nextVideoIds.slice(0, prefetchLimit());
  prune();
}

/** Descarta una pista que dejó de ser prefetch de la playlist. */
export function discardNext(videoId) {
  if (!videoId || !nextVideoIds.includes(videoId)) return;
  nextVideoIds = nextVideoIds.filter((id) => id !== videoId);
  entries.delete(videoId);
  prune();
}

/** Ids que deben permanecer en caché (actual + historial + nexts). */
export function retainIds() {
  const ids = [];
  if (currentVideoId) ids.push(currentVideoId);
  for (const id of nextVideoIds) {
    if (id && !ids.includes(id)) ids.push(id);
  }
  for (const id of historyIds) {
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

export function getCurrentId() {
  return currentVideoId;
}

/** @returns {string[]} */
export function getNextIds() {
  return nextVideoIds.slice();
}

/** Primera pista de prefetch (compat / depuración). */
export function getNextId() {
  return nextVideoIds[0] || null;
}

export function size() {
  return entries.size;
}

/** Reaplica recorte cuando cambian los límites de settings. */
export function applyLimits() {
  prune();
}

function rememberHistory(videoId) {
  if (!videoId) return;
  historyIds = [videoId, ...historyIds.filter((id) => id !== videoId)].slice(
    0,
    historyLimit(),
  );
}

function prune() {
  historyIds = historyIds.slice(0, historyLimit());
  nextVideoIds = nextVideoIds.slice(0, prefetchLimit());

  const keep = new Set(retainIds());
  for (const id of [...entries.keys()]) {
    if (!keep.has(id)) entries.delete(id);
  }

  const nextSet = new Set(nextVideoIds);
  while (entries.size > maxEntries()) {
    const oldest = historyIds[historyIds.length - 1];
    if (!oldest) break;
    historyIds.pop();
    if (oldest !== currentVideoId && !nextSet.has(oldest)) {
      entries.delete(oldest);
    }
  }
}

function unique(ids) {
  const seen = new Set();
  const out = [];
  for (const id of ids || []) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}
