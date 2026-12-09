// Streaming local: URL directa ya resuelta, o yt-dlp si todavía no está.
// Caché RAM multi-slot: historial + actual + prefetch(s) según settings.

import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { ytDlpPath, ffmpegDir, hasLocalFfmpeg } from "../infrastructure/binaries.js";
import * as audioCache from "../infrastructure/audioCache.js";
import { openCdnAudio } from "../infrastructure/cdnDownload.js";
import { createByteAccumulator } from "../infrastructure/byteAccumulator.js";
import * as playlistUrlCache from "../infrastructure/playlistUrlCache.js";
import * as urlCache from "../infrastructure/urlCache.js";
import { AUDIO_FORMAT, VIDEO_ID_RE, normalizeAudioContentType, watchUrl } from "../infrastructure/youtubeAudio.js";
import * as directUrlService from "./directUrlService.js";
import * as downloadService from "./downloadService.js";
import { getLimits, onLimitsChanged } from "./performanceLimits.js";

const CONTENT_TYPE = "audio/webm";
/** Tras acumular este tamaño de la pista actual, arranca el prefetch (si earlyPrefetch). */
const EARLY_PREFETCH_BYTES = 256 * 1024;
const PARTIAL_WAIT_MS = 30_000;

/** Descargas en curso: videoId → { promise, abort, role }. */
const inflight = new Map();

/**
 * Buffers en construcción (permite Range parcial mientras descarga).
 * @type {Map<string, { acc: ReturnType<typeof createByteAccumulator>, expectedLength: number | null, contentType: string }>}
 */
const assembling = new Map();
/** Waiters por videoId despertados al llegar nuevos bytes o terminar la descarga. */
/** @type {Map<string, Set<() => void>>} */
const assemblingWaiters = new Map();

function notifyAssembling(videoId) {
  const waiters = assemblingWaiters.get(videoId);
  if (!waiters || waiters.size === 0) return;
  assemblingWaiters.delete(videoId);
  for (const wake of waiters) wake();
}

function waitForAssemblyUpdate(videoId, maxMs) {
  return new Promise((resolve) => {
    let settled = false;
    let timer = null;
    const wake = () => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      const set = assemblingWaiters.get(videoId);
      if (set) {
        set.delete(wake);
        if (set.size === 0) assemblingWaiters.delete(videoId);
      }
      resolve();
    };
    let set = assemblingWaiters.get(videoId);
    if (!set) {
      set = new Set();
      assemblingWaiters.set(videoId, set);
    }
    set.add(wake);
    timer = setTimeout(wake, Math.max(1, maxMs));
  });
}
/** @type {Map<string, { start: number, end: number, buffer: Buffer }>} */
const sectionCache = new Map();
let sectionCacheBytes = 0;

/** @type {string[]} primeras N de upcoming según audioCachePrefetch */
let prefetchTargetIds = [];
/** @type {{ current?: string | null, history?: string[], upcoming?: string[] } | null} */
let lastPlaylistWindow = null;
/** Prefetch fallidos en la ventana actual (evita reintentos infinitos). */
const prefetchFailedIds = new Set();

function sectionCacheMaxBytes() {
  return getLimits().sectionCacheMb * 1024 * 1024;
}

function sectionCacheMaxEntries() {
  return getLimits().sectionCacheEntries;
}

function evictSectionCacheToLimits() {
  const maxBytes = sectionCacheMaxBytes();
  const maxEntries = sectionCacheMaxEntries();
  while (
    sectionCache.size > 0 &&
    (sectionCache.size > maxEntries || sectionCacheBytes > maxBytes)
  ) {
    const oldestId = sectionCache.keys().next().value;
    sectionCacheBytes -= sectionCache.get(oldestId).buffer.length;
    sectionCache.delete(oldestId);
  }
}

onLimitsChanged(() => {
  evictSectionCacheToLimits();
  audioCache.applyLimits();
  playlistUrlCache.applyLimits();
  directUrlService.applyConcurrencyLimit();
  if (lastPlaylistWindow) setPlaylistWindow(lastPlaylistWindow);
});

/** Sirve audio desde caché, desde una URL ya resuelta, o mediante yt-dlp. */
export function streamAudio(videoId, req, res) {
  if (!VIDEO_ID_RE.test(videoId)) {
    res.status(400).json({ error: "videoId inválido" });
    return;
  }

  const previousId = audioCache.getCurrentId();
  audioCache.markCurrent(videoId);
  // Si la que sonaba tenía su descarga pendiente de quitar, ya terminó de sonar.
  if (previousId && previousId !== videoId) {
    void downloadService.finishPlayback(previousId);
  }

  if (req.query.start !== undefined || req.query.end !== undefined) {
    const startValue = req.query.start;
    const endValue = req.query.end;
    const start = typeof startValue === "string" ? Number(startValue) : NaN;
    const end = typeof endValue === "string" ? Number(endValue) : NaN;
    if (
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      start < 0 ||
      end <= start
    ) {
      res.status(400).json({ error: "Rango de seek inválido." });
      return;
    }

    streamSection(videoId, start, end, res);
    return;
  }

  const cached = audioCache.get(videoId);
  if (cached) {
    serveFromCache(cached, req, res);
    maybePrefetchNext();
    return;
  }

  // Canción descargada por el usuario: suena desde disco, sin red.
  const localPath = downloadService.localAudioPath(videoId);
  if (localPath) {
    void serveFromDownload(videoId, localPath, req, res);
    return;
  }

  streamUncached(videoId, req, res);
}

/** Carga la canción descargada en la caché RAM y la sirve desde ahí (admite Range). */
async function serveFromDownload(videoId, localPath, req, res) {
  let buffer = null;
  try {
    buffer = await readFile(localPath);
  } catch (err) {
    console.warn("[downloads] no se pudo leer la descarga local:", err.message);
  }
  if (res.destroyed || res.writableEnded) return;
  if (!buffer?.length) {
    streamUncached(videoId, req, res);
    return;
  }
  audioCache.set(videoId, buffer, "audio/mp4", "current");
  serveFromCache({ buffer, contentType: "audio/mp4" }, req, res);
  maybePrefetchNext();
}

/** Audio que no está en la caché RAM ni en disco: descarga en curso, CDN o yt-dlp. */
function streamUncached(videoId, req, res) {
  // Reutiliza descarga en curso (prefetch u otra petición) en vez de abrir un segundo fetch.
  if (assembling.has(videoId) || inflight.has(videoId)) {
    void serveFromAssembling(videoId, req, res);
    return;
  }

  streamAudioFresh(videoId, req, res);
}

/** Pide a yt-dlp/ffmpeg un stream nuevo que comienza en la posición solicitada. */
function streamSection(videoId, start, end, res) {
  const cachedSection = sectionCache.get(videoId);
  if (cachedSection && cachedSection.start === start && cachedSection.end === end) {
    sectionCache.delete(videoId);
    sectionCache.set(videoId, cachedSection);
    res.setHeader("Content-Type", CONTENT_TYPE);
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Length", cachedSection.buffer.length);
    res.end(cachedSection.buffer);
    return;
  }

  const args = [
    "-f",
    AUDIO_FORMAT,
    "--download-sections",
    `*${start}-${end}`,
    "--force-keyframes-at-cuts",
    "-o",
    "-",
    "--no-playlist",
    "--quiet",
    "--no-warnings",
  ];

  if (hasLocalFfmpeg()) {
    args.push("--ffmpeg-location", ffmpegDir());
  }
  args.push(watchUrl(videoId));

  let proc;
  try {
    proc = spawn(ytDlpPath(), args, {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
  } catch (err) {
    console.error("No se pudo iniciar seek de audio:", err.message);
    res.status(500).json({ error: "No se pudo iniciar el adelanto del audio." });
    return;
  }

  let stderrBuf = "";
  let acc = createByteAccumulator();
  let cacheable = true;
  let clientAborted = false;
  proc.stderr.on("data", (chunk) => {
    stderrBuf = (stderrBuf + chunk.toString()).slice(-2_000);
  });

  res.setHeader("Content-Type", CONTENT_TYPE);
  res.setHeader("Cache-Control", "no-store");
  proc.stdout.on("data", (chunk) => {
    if (clientAborted) return;
    if (cacheable) {
      if (acc.length + chunk.length <= sectionCacheMaxBytes()) {
        acc.push(chunk);
      } else {
        acc = null;
        cacheable = false;
      }
    }
    // No pausar yt-dlp por la contrapresión del reproductor: continuar llenando la caché.
    res.write(chunk);
  });

  proc.on("error", (err) => {
    console.error("No se pudo iniciar yt-dlp para seek:", err.message);
    if (!res.headersSent) {
      res.status(500).json({
        error: "No se pudo iniciar yt-dlp para adelantar el audio.",
      });
    } else if (!res.destroyed) {
      res.destroy(err);
    }
  });

  proc.on("close", (code) => {
    if (clientAborted || res.destroyed || res.writableEnded) return;
    if (code === 0) {
      if (cacheable && acc.length > 0) {
        cacheSection(videoId, start, end, acc.take());
      }
      if (!res.writableEnded) res.end();
      return;
    }

    console.error("yt-dlp no pudo generar el segmento de audio:", stderrBuf.slice(-500));
    if (!res.headersSent) {
      res.status(502).json({
        error: "No se pudo cargar el audio desde la posición solicitada.",
        detail: stderrBuf.slice(-500),
      });
    } else {
      res.destroy();
    }
  });

  res.on("close", () => {
    if (!res.writableEnded) {
      clientAborted = true;
      acc = null;
      if (!proc.killed) proc.kill("SIGKILL");
    }
  });
}

function cacheSection(videoId, start, end, buffer) {
  const previous = sectionCache.get(videoId);
  if (previous) {
    sectionCacheBytes -= previous.buffer.length;
    sectionCache.delete(videoId);
  }
  const maxBytes = sectionCacheMaxBytes();
  const maxEntries = sectionCacheMaxEntries();
  while (
    sectionCache.size > 0 &&
    (sectionCache.size >= maxEntries ||
      sectionCacheBytes + buffer.length > maxBytes)
  ) {
    const oldestId = sectionCache.keys().next().value;
    sectionCacheBytes -= sectionCache.get(oldestId).buffer.length;
    sectionCache.delete(oldestId);
  }
  if (buffer.length > maxBytes) return;
  sectionCache.set(videoId, { start, end, buffer });
  sectionCacheBytes += buffer.length;
}

/**
 * Declara la ventana de playlist y las pistas a prefetchear tras la actual.
 * @param {{ current?: string | null, history?: string[], upcoming?: string[] }} window
 */
export function setPlaylistWindow(window) {
  lastPlaylistWindow = window || null;
  prefetchFailedIds.clear();
  directUrlService.setPlaylistWindow(window);

  const upcoming = Array.isArray(window?.upcoming) ? window.upcoming : [];
  const current = window?.current || null;
  const prefetchCount = getLimits().audioCachePrefetch;
  const nextIds = [];
  for (const id of upcoming) {
    if (!id || !VIDEO_ID_RE.test(id) || id === current) continue;
    nextIds.push(id);
    if (nextIds.length >= prefetchCount) break;
  }

  const previousNextIds = audioCache.getNextIds();
  prefetchTargetIds = nextIds;
  for (const id of previousNextIds) {
    if (!prefetchTargetIds.includes(id)) cancelPrefetch(id);
  }
  audioCache.markNext(prefetchTargetIds);
  maybePrefetchNext();
}

/**
 * Verdadero si el audio completo está disponible sin red: en la caché RAM o
 * descargado en el dispositivo (el cliente puede entonces buscar posiciones
 * con Range en vez de pedir tramos nuevos).
 */
export function isCached(videoId) {
  return (
    VIDEO_ID_RE.test(videoId) &&
    (audioCache.has(videoId) || !!downloadService.localAudioPath(videoId))
  );
}

/** Devuelve el segmento cacheado que cubre una posición absoluta de la pista. */
export function getCachedSection(videoId, seconds) {
  if (!VIDEO_ID_RE.test(videoId) || !Number.isFinite(seconds)) return null;
  const section = sectionCache.get(videoId);
  if (!section || seconds < section.start || seconds > section.end) return null;
  sectionCache.delete(videoId);
  sectionCache.set(videoId, section);
  return { start: section.start, end: section.end };
}

/** Espera la caché en curso (inflight o assembling) y devuelve si quedó disponible. */
export function waitUntilCached(videoId, { timeoutMs = 120_000 } = {}) {
  if (!VIDEO_ID_RE.test(videoId)) {
    return Promise.resolve(false);
  }
  if (audioCache.has(videoId) || downloadService.localAudioPath(videoId)) {
    return Promise.resolve(true);
  }

  const pending = inflight.get(videoId);
  if (!pending && !assembling.has(videoId)) {
    return Promise.resolve(false);
  }

  const downloadPromise = pending
    ? pending.promise.then(() => audioCache.has(videoId))
    : waitForAssembledBytes(videoId, Number.MAX_SAFE_INTEGER, timeoutMs).then(() => audioCache.has(videoId));

  return Promise.race([
    downloadPromise,
    new Promise((resolve) => setTimeout(() => resolve(audioCache.has(videoId)), timeoutMs)),
  ]);
}

/** Sirve un buffer ya cacheado, respetando el header Range si viene (para seek). */
function serveFromCache({ buffer, contentType }, req, res) {
  const total = buffer.length;
  const range = req.headers.range;

  res.setHeader("Content-Type", contentType);
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("Cache-Control", "no-store");

  if (!range) {
    res.setHeader("Content-Length", total);
    res.status(200).end(buffer);
    return;
  }

  const match = /bytes=(\d*)-(\d*)/.exec(range);
  const start = match && match[1] ? parseInt(match[1], 10) : 0;
  const end = match && match[2] ? parseInt(match[2], 10) : total - 1;
  const chunkStart = Math.max(0, start);
  const chunkEnd = Math.min(total - 1, end);

  res.status(206);
  res.setHeader("Content-Range", `bytes ${chunkStart}-${chunkEnd}/${total}`);
  res.setHeader("Content-Length", chunkEnd - chunkStart + 1);
  res.end(buffer.subarray(chunkStart, chunkEnd + 1));
}

/** Espera a que el acumulador tenga al menos `need` bytes o se complete la caché. */
async function waitForAssembledBytes(videoId, need, timeoutMs = PARTIAL_WAIT_MS) {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    if (audioCache.has(videoId)) return true;
    const entry = assembling.get(videoId);
    // Sin buffer pero inflight: el CDN todavía no respondió.
    if (!entry && !inflight.has(videoId)) return false;
    if (entry && entry.acc.length >= need) return true;
    const remaining = deadline - Date.now();
    if (remaining <= 0) return false;
    await waitForAssemblyUpdate(videoId, remaining);
  }
}

/** Posiciones pedidas por el header Range, o null si no viene. */
function parseRange(req) {
  const match = /bytes=(\d*)-(\d*)/.exec(req.headers.range || "");
  if (!match) return null;
  return {
    start: match[1] ? parseInt(match[1], 10) : 0,
    end: match[2] ? parseInt(match[2], 10) : null,
  };
}

/**
 * Adjunta un GET (completo o Range) a una descarga ya en curso (p. ej. prefetch → play).
 * Evita duplicar CDN/yt-dlp y sirve bytes a medida que llegan.
 */
async function serveFromAssembling(videoId, req, res) {
  let clientGone = false;
  res.on("close", () => {
    if (!res.writableEnded) {
      clientGone = true;
      notifyAssembling(videoId);
    }
  });

  const pending = inflight.get(videoId);
  if (pending) pending.role = "current";

  const ready = await waitForAssembledBytes(videoId, 1);
  if (clientGone || res.writableEnded || res.destroyed) return;

  const cachedNow = audioCache.get(videoId);
  if (cachedNow) {
    serveFromCache(cachedNow, req, res);
    maybePrefetchNext();
    return;
  }

  const entry = assembling.get(videoId);
  if (!ready || !entry) {
    if (!inflight.has(videoId) && !entry) streamAudioFresh(videoId, req, res);
    else res.destroy();
    return;
  }

  const range = parseRange(req);
  const total = entry.expectedLength;
  const start = range?.start ?? 0;

  // Sin tamaño total (yt-dlp) no se puede responder un tramo: se espera la pista entera.
  if (!total && start > 0) {
    await waitForAssembledBytes(videoId, Number.MAX_SAFE_INTEGER, 120_000);
    if (clientGone || res.destroyed) return;
    const done = audioCache.get(videoId);
    if (done) serveFromCache(done, req, res);
    else res.destroy();
    return;
  }

  if (total && start >= total) {
    res.status(416);
    res.setHeader("Content-Range", `bytes */${total}`);
    res.end();
    return;
  }

  const stop = total ? Math.min(total, (range?.end ?? total - 1) + 1) : Infinity;
  res.status(range && total ? 206 : 200);
  res.setHeader("Content-Type", entry.contentType);
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Accept-Ranges", "bytes");
  if (total) {
    if (range) res.setHeader("Content-Range", `bytes ${start}-${stop - 1}/${total}`);
    res.setHeader("Content-Length", stop - start);
  }

  let sent = start;
  while (!clientGone && !res.writableEnded && !res.destroyed) {
    const done = audioCache.get(videoId);
    if (done) {
      res.end(done.buffer.subarray(sent, Math.min(stop, done.buffer.length)));
      maybePrefetchNext();
      return;
    }

    const cur = assembling.get(videoId);
    if (!cur) {
      // La descarga falló: cortar la conexión para que el audio no parezca completo.
      res.destroy();
      return;
    }

    const available = Math.min(stop, cur.acc.length);
    if (available > sent) {
      const slice = Buffer.from(cur.acc.view().subarray(sent, available));
      sent = available;
      if (sent >= stop) {
        res.end(slice);
        return;
      }
      if (!res.write(slice)) await waitForDrain(res);
      continue;
    }

    await waitForAssemblyUpdate(videoId, 5_000);
  }
}

function waitForDrain(res) {
  return new Promise((resolve) => {
    const done = () => {
      res.off("drain", done);
      res.off("close", done);
      resolve();
    };
    res.on("drain", done);
    res.on("close", done);
  });
}

/** Continúa el arranque de stream cuando no hay assemble reutilizable. */
function streamAudioFresh(videoId, req, res) {
  let clientGone = false;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    directUrlService.releaseDownload();
  };

  res.on("close", () => {
    if (!res.writableEnded) clientGone = true;
    release();
  });

  maybePrefetchNext();

  directUrlService.resolveForPlayback(videoId).then(async (entry) => {
    if (clientGone || res.writableEnded || res.destroyed) return;

    if (entry) {
      const outcome = await proxyDirect(videoId, entry, req, res, "current");
      if (outcome === "done") maybePrefetchNext();
      if (outcome !== "fallback" || clientGone || res.headersSent) return;
    }

    if (!clientGone && !res.headersSent) {
      streamFromYtDlp(videoId, res, "current", () => maybePrefetchNext());
    }
  }).catch((err) => {
    console.error("No se pudo preparar el audio:", err);
    if (!clientGone && !res.headersSent) {
      res.status(500).json({ error: "No se pudo preparar el audio." });
    }
  });
}

/**
 * Tras cachear la actual (o al conocer siguientes), descarga en serie.
 * Con earlyPrefetch=false solo arranca cuando la actual está completa en caché.
 */
function maybePrefetchNext() {
  if (!prefetchTargetIds.length) return;

  if (!getLimits().earlyPrefetch) {
    const currentId = audioCache.getCurrentId();
    if (currentId && !audioCache.has(currentId)) return;
  }

  const prefetchInflight = [...inflight.values()].some((e) => e.role === "next");
  if (prefetchInflight) return;

  for (const nextId of prefetchTargetIds) {
    if (!nextId || !VIDEO_ID_RE.test(nextId)) continue;
    if (prefetchFailedIds.has(nextId)) continue;
    if (audioCache.has(nextId) || inflight.has(nextId) || assembling.has(nextId)) {
      continue;
    }

    audioCache.markNext(prefetchTargetIds);
    void prefetchAudio(nextId).then((ok) => {
      if (!ok && !audioCache.has(nextId)) prefetchFailedIds.add(nextId);
      maybePrefetchNext();
    });
    return;
  }
}

function cancelPrefetch(videoId) {
  const pending = inflight.get(videoId);
  if (pending?.role === "next") {
    pending.abort();
    if (inflight.get(videoId) === pending) inflight.delete(videoId);
  }
  assembling.delete(videoId);
  notifyAssembling(videoId);
  audioCache.discardNext(videoId);
}

/** Descarga silenciosa a caché (sin respuesta HTTP al cliente). @returns {Promise<boolean>} */
async function prefetchAudio(videoId) {
  if (!prefetchTargetIds.includes(videoId) || inflight.has(videoId) || audioCache.has(videoId)) {
    return false;
  }

  // Descargada por el usuario: se precarga desde disco, sin red.
  const localPath = downloadService.localAudioPath(videoId);
  if (localPath) {
    try {
      const buffer = await readFile(localPath);
      if (buffer.length && prefetchTargetIds.includes(videoId) && !audioCache.has(videoId)) {
        audioCache.set(videoId, buffer, "audio/mp4", "next");
      }
      return audioCache.has(videoId);
    } catch {
      // Cae al camino remoto.
    }
  }

  let entry = urlCache.get(videoId);
  if (!entry) {
    try {
      entry = await directUrlService.resolveUrl(videoId);
    } catch {
      entry = null;
    }
  }
  if (!prefetchTargetIds.includes(videoId) || audioCache.has(videoId)) {
    return audioCache.has(videoId);
  }

  if (!entry) {
    return prefetchFromYtDlp(videoId);
  }

  return prefetchFromDirect(videoId, entry);
}

async function prefetchFromDirect(videoId, entry) {
  if (inflight.has(videoId) || audioCache.has(videoId)) return false;

  const controller = new AbortController();
  let settle = null;
  const donePromise = new Promise((resolve) => {
    settle = resolve;
  });

  const dropInflight = () => {
    const current = inflight.get(videoId);
    if (current && current.promise === donePromise) inflight.delete(videoId);
  };

  inflight.set(videoId, {
    role: "next",
    promise: donePromise,
    abort: () => controller.abort(),
  });

  let upstream;
  try {
    upstream = await openCdnAudio(entry.url, {
      signal: controller.signal,
      refreshUrl: () => refreshDirectUrl(videoId),
    });
  } catch (err) {
    dropInflight();
    settle?.(false);
    notifyAssembling(videoId);
    if (!isAbortError(err)) {
      console.error("Prefetch CDN falló:", err.message);
      urlCache.remove(videoId);
    }
    return false;
  }

  if (!upstream) {
    dropInflight();
    settle?.(false);
    notifyAssembling(videoId);
    urlCache.remove(videoId);
    return false;
  }

  const contentType = normalizeAudioContentType(upstream.contentType) || entry.contentType;
  const { expectedLength } = upstream;
  const acc = createByteAccumulator(expectedLength || undefined);
  const assembly = { acc, expectedLength, contentType };
  assembling.set(videoId, assembly);

  let completed = false;
  try {
    for await (const chunk of upstream.chunks) {
      if (!prefetchTargetIds.includes(videoId) && audioCache.getCurrentId() !== videoId) {
        controller.abort();
        break;
      }
      acc.push(chunk);
      notifyAssembling(videoId);
    }
    completed = !controller.signal.aborted;
  } catch (err) {
    if (!isAbortError(err)) {
      console.error("Error en prefetch de audio:", err.message);
      urlCache.remove(videoId);
    }
  }

  dropInflight();
  if (assembling.get(videoId) === assembly) assembling.delete(videoId);
  if (completed && acc.length > 0 && (prefetchTargetIds.includes(videoId) || audioCache.getCurrentId() === videoId)) {
    const role = audioCache.getCurrentId() === videoId ? "current" : "next";
    audioCache.set(videoId, acc.take(), contentType, role);
    notifyAssembling(videoId);
    settle?.(true);
    return true;
  }
  notifyAssembling(videoId);
  settle?.(false);
  return false;
}

/** Descarta la URL vencida y resuelve una nueva. */
async function refreshDirectUrl(videoId) {
  urlCache.remove(videoId);
  const entry = await directUrlService.resolveUrl(videoId);
  return entry?.url;
}

function prefetchFromYtDlp(videoId) {
  return new Promise((resolve) => {
    if (inflight.has(videoId) || audioCache.has(videoId)) {
      resolve(false);
      return;
    }

    const args = ["-f", AUDIO_FORMAT, "-o", "-", "--no-playlist", "--quiet", "--no-warnings"];
    if (hasLocalFfmpeg()) args.push("--ffmpeg-location", ffmpegDir());
    args.push(watchUrl(videoId));

    const proc = spawn(ytDlpPath(), args, {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    const acc = createByteAccumulator();
    const assembly = { acc, expectedLength: null, contentType: CONTENT_TYPE };
    assembling.set(videoId, assembly);
    let settle = null;
    const donePromise = new Promise((r) => {
      settle = r;
    });

    inflight.set(videoId, {
      role: "next",
      promise: donePromise,
      abort: () => {
        if (!proc.killed) proc.kill("SIGKILL");
      },
    });

    proc.stdout.on("data", (chunk) => {
      acc.push(chunk);
      notifyAssembling(videoId);
    });
    proc.on("error", () => {
      const current = inflight.get(videoId);
      if (current && current.promise === donePromise) inflight.delete(videoId);
      if (assembling.get(videoId) === assembly) assembling.delete(videoId);
      notifyAssembling(videoId);
      settle?.(false);
      resolve(false);
    });
    proc.on("close", (code) => {
      const current = inflight.get(videoId);
      if (current && current.promise === donePromise) inflight.delete(videoId);
      if (assembling.get(videoId) === assembly) assembling.delete(videoId);

      if (code === 0 && acc.length > 0 && (prefetchTargetIds.includes(videoId) || audioCache.getCurrentId() === videoId)) {
        const role = audioCache.getCurrentId() === videoId ? "current" : "next";
        audioCache.set(videoId, acc.take(), CONTENT_TYPE, role);
        notifyAssembling(videoId);
        settle?.(true);
        resolve(true);
        return;
      }
      notifyAssembling(videoId);
      settle?.(false);
      resolve(false);
    });
  });
}

/** Reenvía el audio del CDN a medida que llega y lo cachea al completar. */
async function proxyDirect(videoId, entry, req, res, role = "current") {
  abortInflightExcept(videoId, { keepPrefetch: prefetchTargetIds });

  const controller = new AbortController();
  let clientAborted = false;
  let settle = null;
  const donePromise = new Promise((resolve) => {
    settle = resolve;
  });

  const dropInflight = () => {
    const current = inflight.get(videoId);
    if (current && current.promise === donePromise) inflight.delete(videoId);
  };

  inflight.set(videoId, {
    role,
    promise: donePromise,
    abort: () => {
      clientAborted = true;
      controller.abort();
    },
  });

  res.on("close", () => {
    if (!res.writableEnded) {
      clientAborted = true;
      controller.abort();
    }
  });

  let upstream;
  try {
    upstream = await openCdnAudio(entry.url, {
      signal: controller.signal,
      refreshUrl: () => refreshDirectUrl(videoId),
    });
  } catch (err) {
    dropInflight();
    settle?.(false);
    notifyAssembling(videoId);
    if (clientAborted || isAbortError(err)) return "aborted";
    console.error("No se pudo conectar al CDN:", err.message);
    urlCache.remove(videoId);
    return "fallback";
  }

  if (!upstream) {
    dropInflight();
    settle?.(false);
    notifyAssembling(videoId);
    if (!clientAborted) urlCache.remove(videoId);
    return clientAborted ? "aborted" : "fallback";
  }

  const contentType = normalizeAudioContentType(upstream.contentType) || entry.contentType;
  const { expectedLength } = upstream;
  const acc = createByteAccumulator(expectedLength || undefined);
  assembling.set(videoId, { acc, expectedLength, contentType });

  // Range a mitad de pista (el reproductor retoma): se baja todo, se envía desde `start`.
  const start = expectedLength ? (parseRange(req)?.start ?? 0) : 0;
  if (start > 0 && start >= expectedLength) {
    controller.abort();
    dropInflight();
    assembling.delete(videoId);
    settle?.(false);
    notifyAssembling(videoId);
    res.status(416);
    res.setHeader("Content-Range", `bytes */${expectedLength}`);
    res.end();
    return "done";
  }

  res.status(start > 0 ? 206 : 200);
  res.setHeader("Content-Type", contentType);
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Accept-Ranges", "bytes");
  if (start > 0) {
    res.setHeader("Content-Range", `bytes ${start}-${expectedLength - 1}/${expectedLength}`);
  }
  if (expectedLength) res.setHeader("Content-Length", expectedLength - start);

  let earlyPrefetchArmed = false;
  const collect = new Transform({
    transform(chunk, _encoding, callback) {
      acc.push(chunk);
      notifyAssembling(videoId);
      if (!earlyPrefetchArmed && acc.length >= EARLY_PREFETCH_BYTES) {
        earlyPrefetchArmed = true;
        if (getLimits().earlyPrefetch) maybePrefetchNext();
      }
      const skip = Math.max(0, start - (acc.length - chunk.length));
      if (skip >= chunk.length) callback();
      else callback(null, chunk.subarray(skip));
    },
  });

  let completed = false;
  try {
    await pipeline(Readable.from(upstream.chunks), collect, res);
    completed = !clientAborted;
  } catch (err) {
    // Premature close / abort = el reproductor se fue; lo demás es fallo del CDN.
    if (!isAbortError(err) && err?.code !== "ERR_STREAM_PREMATURE_CLOSE") {
      console.error("Error reenviando el audio:", err.message);
      urlCache.remove(videoId);
    }
  }

  dropInflight();
  assembling.delete(videoId);
  if (completed && acc.length > 0 && res.writableEnded) {
    audioCache.set(videoId, acc.take(), contentType, role);
    notifyAssembling(videoId);
    settle?.(true);
    return "done";
  }

  notifyAssembling(videoId);
  settle?.(false);
  if (!clientAborted && !res.headersSent && acc.length === 0) {
    urlCache.remove(videoId);
    return "fallback";
  }
  return "done";
}

/** Transmite yt-dlp y acumula chunks para cachearlos al finalizar. */
function streamFromYtDlp(videoId, res, role = "current", onCached) {
  abortInflightExcept(videoId, { keepPrefetch: prefetchTargetIds });

  const args = [
    "-f",
    AUDIO_FORMAT,
    "-o",
    "-",
    "--no-playlist",
    "--quiet",
    "--no-warnings",
  ];

  if (hasLocalFfmpeg()) {
    args.push("--ffmpeg-location", ffmpegDir());
  }

  args.push(watchUrl(videoId));

  const proc = spawn(ytDlpPath(), args, {
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });

  let stderrBuf = "";
  proc.stderr.on("data", (chunk) => {
    stderrBuf = (stderrBuf + chunk.toString()).slice(-2_000);
  });

  const acc = createByteAccumulator();
  assembling.set(videoId, { acc, expectedLength: null, contentType: CONTENT_TYPE });

  res.setHeader("Content-Type", CONTENT_TYPE);
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Accept-Ranges", "bytes");

  let clientAborted = false;
  let earlyPrefetchArmed = false;
  let settle = null;
  const donePromise = new Promise((resolve) => {
    settle = resolve;
  });

  inflight.set(videoId, {
    role,
    promise: donePromise,
    abort: () => {
      clientAborted = true;
      if (!proc.killed) proc.kill("SIGKILL");
    },
  });

  proc.stdout.on("data", (chunk) => {
    acc.push(chunk);
    notifyAssembling(videoId);
    if (!earlyPrefetchArmed && acc.length >= EARLY_PREFETCH_BYTES) {
      earlyPrefetchArmed = true;
      if (getLimits().earlyPrefetch) maybePrefetchNext();
    }
  });
  proc.stdout.pipe(res, { end: false });

  proc.on("error", (err) => {
    clientAborted = true;
    console.error("No se pudo iniciar yt-dlp:", err.message);
    if (!res.headersSent) {
      res.status(500).json({
        error:
          "yt-dlp no está instalado o no se encuentra. Cerrá la app y volvé a abrirla para reintentar la descarga.",
      });
    }
  });

  proc.on("close", (code) => {
    const current = inflight.get(videoId);
    if (current && current.promise === donePromise) {
      inflight.delete(videoId);
    }
    assembling.delete(videoId);

    if (code !== 0 || clientAborted) {
      if (code !== 0 && !clientAborted && !res.headersSent) {
        res.status(502).json({
          error: "yt-dlp falló al extraer el audio.",
          detail: stderrBuf.slice(-500),
        });
      } else if (!res.writableEnded) {
        res.destroy();
      }
      notifyAssembling(videoId);
      settle?.(false);
      return;
    }

    if (!res.writableEnded) res.end();
    if (acc.length > 0) {
      audioCache.set(videoId, acc.take(), CONTENT_TYPE, role);
      notifyAssembling(videoId);
      settle?.(true);
      onCached?.();
      return;
    }

    notifyAssembling(videoId);
    settle?.(false);
  });

  // No abortar después de enviar toda la respuesta: la descarga debe cachearse.
  res.on("close", () => {
    if (!res.writableEnded) {
      clientAborted = true;
      if (!proc.killed) proc.kill("SIGKILL");
    }
  });
}

/**
 * Cancela descargas en curso de otras canciones.
 * Conserva la actual y, si aplica, los prefetch marcados.
 */
function abortInflightExcept(videoId, { keepPrefetch = [] } = {}) {
  const keep = new Set(
    Array.isArray(keepPrefetch) ? keepPrefetch : keepPrefetch ? [keepPrefetch] : [],
  );
  for (const [id, entry] of inflight) {
    if (id === videoId) continue;
    if (keep.has(id) && entry.role === "next") continue;
    entry.abort();
    inflight.delete(id);
  }
}

function isAbortError(err) {
  return err?.name === "AbortError" || err?.code === "ABORT_ERR";
}

/** Mata cualquier descarga que siga en curso, por ejemplo al cerrar la ventana. */
export function abortAllStreams() {
  prefetchTargetIds = [];
  prefetchFailedIds.clear();
  lastPlaylistWindow = null;
  for (const entry of inflight.values()) {
    entry.abort();
  }
  inflight.clear();
  assembling.clear();
  for (const waiters of assemblingWaiters.values()) {
    for (const wake of waiters) wake();
  }
  assemblingWaiters.clear();
  directUrlService.abortAll();
}
