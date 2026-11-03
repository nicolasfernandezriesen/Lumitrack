// URLs directas para historial + actual + próximas (límites desde settings).
import { getLimits } from "../services/performanceLimits.js";

/** @type {Map<string, { url: string, contentType: string, expiresAt: number }>} */
const entries = new Map();

/** @type {string | null} */
let currentVideoId = null;
/** @type {string[]} */
let historyIds = [];
/** @type {string[]} */
let upcomingIds = [];

function historyLimit() {
  return getLimits().urlWindowHistory;
}

function upcomingLimit() {
  return getLimits().urlWindowUpcoming;
}

function maxEntries() {
  return historyLimit() + upcomingLimit() + 1;
}

export function get(videoId) {
  const entry = entries.get(videoId);
  if (!entry) return null;
  if (Date.now() >= entry.expiresAt) {
    entries.delete(videoId);
    return null;
  }
  return entry;
}

export function set(videoId, entry) {
  if (!videoId || !entry) return;
  entries.delete(videoId);
  entries.set(videoId, entry);
  pruneToWindow();
}

export function remove(videoId) {
  entries.delete(videoId);
}

export function clear() {
  entries.clear();
  currentVideoId = null;
  historyIds = [];
  upcomingIds = [];
}

/**
 * Define la ventana de playlist que debe mantenerse en caché de URLs.
 * @param {{ current?: string | null, history?: string[], upcoming?: string[] }} window
 */
export function setWindow({
  current = null,
  history = [],
  upcoming = [],
} = {}) {
  currentVideoId = current || null;
  historyIds = unique(history).slice(0, historyLimit());
  upcomingIds = unique(upcoming).slice(0, upcomingLimit());
  pruneToWindow();
}

/** Ids de la ventana actual (actual + historial + próximas). */
export function windowIds() {
  const ids = [];
  if (currentVideoId) ids.push(currentVideoId);
  for (const id of historyIds) {
    if (!ids.includes(id)) ids.push(id);
  }
  for (const id of upcomingIds) {
    if (!ids.includes(id)) ids.push(id);
  }
  return ids.slice(0, maxEntries());
}

export function size() {
  return entries.size;
}

/** Reaplica recorte cuando cambian los límites. */
export function applyLimits() {
  historyIds = historyIds.slice(0, historyLimit());
  upcomingIds = upcomingIds.slice(0, upcomingLimit());
  pruneToWindow();
}

function pruneToWindow() {
  const keep = new Set(windowIds());
  if (keep.size === 0) {
    for (const [id, entry] of entries) {
      if (Date.now() >= entry.expiresAt) entries.delete(id);
    }
    return;
  }

  for (const [id, entry] of entries) {
    if (Date.now() >= entry.expiresAt || !keep.has(id)) {
      entries.delete(id);
    }
  }

  const limit = maxEntries();
  while (entries.size > limit) {
    const oldest = entries.keys().next().value;
    if (!oldest || keep.has(oldest)) {
      let removed = false;
      for (const id of entries.keys()) {
        if (!keep.has(id)) {
          entries.delete(id);
          removed = true;
          break;
        }
      }
      if (!removed) break;
      continue;
    }
    entries.delete(oldest);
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
